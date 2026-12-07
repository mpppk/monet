/**
 * タスクの更新イベント（#313・#391）。タスクの状態・進捗メモ・ゴールが実際に保存されて変わったら、
 * 設定で有効にしたとき、そのタスクの「タスク管理スレッド」へ、Claude Code の入力として自動で送る。
 *
 * - タスク管理スレッドはタスクごとに 1 本（chats.manages_task_id）。最初のイベントのときに作り、以後は使い回す
 * - 保存はイベントの処理と独立している。保存してから積むので、AI の応答待ちや後処理の失敗は保存に影響しない
 * - イベントは、そのスレッドの予約（queued_messages）として積む。予約の id をイベント ID にするので、
 *   同じイベントを二度送らない（送信済みの発話があれば予約を消す）。生成中なら終わるのを待って順に送り、
 *   サーバを再起動しても未送信のものは残る
 * - Claude Desktop の MCP（別のプロセス）からの更新も、同じ DB に予約として積む。サーバは定期的に
 *   予約を確かめて送る
 * - タスク管理スレッド自身のイベント処理による更新は、タスク管理スレッドに送り返さない
 *   （スレッドのツールからの更新と、スレッドが生成中に MCP から来た更新）
 */
import { Result } from "@praha/byethrow";
import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import type { AgentDefaults } from "../chat/chat-defaults.ts";
import {
  type ChatRepository,
  createChatRepository,
  DatabaseError,
} from "../db/chat-repository.ts";
import { createEnvironmentRepository } from "../db/environment-repository.ts";
import type { Db } from "../db/index.ts";
import {
  appState,
  chats,
  queuedMessages,
  type TaskRow,
  type TaskStatus,
  taskStatusRequests,
} from "../db/schema.ts";

/** 更新の経路。 */
export const TASK_EVENT_SOURCES = [
  "task_screen",
  "kanban",
  /** コマンドパレットの「進捗の状態を変更…」（#372）。 */
  "command_palette",
  "mcp",
  "goal_run",
  "chat",
  "snooze",
  "auto",
] as const;
export type TaskEventSource = (typeof TASK_EVENT_SOURCES)[number];

/** 更新の出どころ（経路と、会話のツールからの更新ならその会話）。 */
export type TaskUpdateOrigin = {
  source: TaskEventSource;
  editedBy?: string | undefined;
  chatId?: string | undefined;
  /** 変更の理由（コマンドパレットで入力したとき。#391）。イベントにも載せる。 */
  reason?: string | undefined;
};

/** タスク管理スレッドの設定（app_state の `task_events`）。 */
export type TaskEventSettings = {
  /** 自動送信するか。 */
  enabled: boolean;
  /** イベントを渡して呼び出すスキルの名前（`/<名前>` で呼ぶ）。指定しなければ null。 */
  skill: string | null;
};

export const DEFAULT_TASK_EVENT_SETTINGS: TaskEventSettings = {
  enabled: false,
  skill: null,
};

const SETTINGS_KEY = "task_events";

/** スキル名に使える文字（`/` で呼べる名前。plugin:skill の形も許す）。 */
export const SKILL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;

/**
 * 保存した設定を読む。以前（#313）の全タスク共通のタスク管理スレッドの id（`chatId`）や、
 * 以前の依頼の設定が残っていても読み捨てる（#475）。
 */
const parseSettings = (value: unknown): TaskEventSettings => {
  if (typeof value !== "object" || value === null) {
    return DEFAULT_TASK_EVENT_SETTINGS;
  }
  const record = value as Record<string, unknown>;
  return {
    enabled: record.enabled === true,
    skill:
      typeof record.skill === "string" && SKILL_NAME_PATTERN.test(record.skill)
        ? record.skill
        : null,
  };
};

/** タスク管理スレッドの設定の読み書き。 */
export const createTaskEventSettingsRepository = (db: Db) => ({
  get: (): Result.Result<TaskEventSettings, DatabaseError> =>
    Result.try({
      try: () =>
        parseSettings(
          db.select().from(appState).where(eq(appState.key, SETTINGS_KEY)).get()
            ?.value,
        ),
      catch: (cause) => new DatabaseError({ cause }),
    }),
  save: (settings: TaskEventSettings): Result.Result<void, DatabaseError> =>
    Result.try({
      try: () => {
        const updatedAt = new Date();
        const value = { ...settings };
        db.insert(appState)
          .values({ key: SETTINGS_KEY, value, updatedAt })
          .onConflictDoUpdate({
            target: appState.key,
            set: { value, updatedAt },
          })
          .run();
      },
      catch: (cause) => new DatabaseError({ cause }),
    }),
});

export type TaskEventSettingsRepository = ReturnType<
  typeof createTaskEventSettingsRepository
>;

type Change<T> = { before: T; after: T };

/** タスクの更新イベント（Claude Code に渡す JSON）。 */
export type TaskUpdatedEvent = {
  type: "task.updated";
  event_id: string;
  task: { id: string; name: string };
  /** 保存した日時（ISO 8601）。 */
  occurred_at: string;
  source: TaskEventSource;
  /** 変更の理由（コマンドパレットで入力したとき）。無ければ省く。 */
  reason?: string;
  changes: {
    status?: Change<TaskStatus>;
    progress_note?: Change<string>;
    goal?: Change<string>;
  };
};

/** 保存の前後で変わった、対象の項目（状態・進捗メモ・ゴール）。 */
export const changesOf = (
  before: TaskRow,
  after: TaskRow,
): TaskUpdatedEvent["changes"] => ({
  ...(before.status === after.status
    ? {}
    : { status: { before: before.status, after: after.status } }),
  ...(before.progressNote === after.progressNote
    ? {}
    : {
        progress_note: {
          before: before.progressNote,
          after: after.progressNote,
        },
      }),
  ...(before.nextAction === after.nextAction
    ? {}
    : { goal: { before: before.nextAction, after: after.nextAction } }),
});

/** 自動送信の目印。UserPromptSubmit フックはこの行やタグで見分けられる。 */
export const TASK_EVENT_MARKER = "[monet:task-event]";

/**
 * イベントを、Claude Code に送る入力にする。スキルの指定があれば `/<スキル名>` で始め、
 * Agent SDK の名前指定でそのスキルを呼ぶ（続く文字列はスキルへの引数になる）。
 */
export const taskEventPrompt = (
  event: TaskUpdatedEvent,
  skill: string | null,
): string =>
  [
    ...(skill === null ? [] : [`/${skill}`]),
    `${TASK_EVENT_MARKER} monet からの自動送信: タスク「${event.task.name}」が更新されました。`,
    "<monet-task-event>",
    JSON.stringify(event, null, 2),
    "</monet-task-event>",
  ].join("\n");

/** タスク管理スレッドの名前（#391）。タスクごとに作るので、タスクの名前を添える。 */
export const taskManagerThreadTitle = (taskName: string) =>
  `タスク管理スレッド（${taskName}）`;

/**
 * 進捗の保存のたびに呼ぶ。対象の項目が変わっていて、自動送信が有効なら、
 * そのタスクのタスク管理スレッド（無ければ作る）の予約にイベントを積む。積んだら onQueued を呼ぶ（すぐ送るため）。
 * 送れなくてもタスクの保存には影響させない。
 */
export const createTaskEventPublisher = (deps: {
  settings: () => Result.Result<TaskEventSettings, unknown>;
  /** タスクのタスク管理スレッド。無ければ作る。 */
  managerChat: (task: TaskRow) => Result.Result<{ id: string }, unknown>;
  /** 会話がタスク管理スレッド（どれかのタスクの）か。 */
  isManagerChat: (chatId: string) => boolean;
  queue: {
    add: (input: {
      id: string;
      chatId: string;
      parts: unknown[];
    }) => Result.Result<unknown, unknown>;
  };
  /** 会話が生成中か（MCP からの更新が、タスク管理スレッドのイベント処理によるものか見分ける）。 */
  isGenerating: (chatId: string) => boolean;
  onQueued?: (chatId: string) => void;
  onError?: (error: unknown) => void;
  now?: () => Date;
  newId?: () => string;
}) => {
  const now = deps.now ?? (() => new Date());
  const newId = deps.newId ?? (() => crypto.randomUUID());
  const onError =
    deps.onError ??
    ((error: unknown) =>
      console.warn("タスクの更新イベントを積めませんでした:", error));

  return (before: TaskRow, after: TaskRow, origin: TaskUpdateOrigin) => {
    const changes = changesOf(before, after);
    if (Object.keys(changes).length === 0) return;
    const settings = deps.settings();
    if (Result.isFailure(settings)) {
      onError(settings.error);
      return;
    }
    const { enabled, skill } = settings.value;
    if (!enabled) return;
    // タスク管理スレッドのイベント処理による更新は送り返さない（ほかのタスクのスレッドからの更新も、
    // スレッドどうしで送り合い続けないよう送らない）
    if (origin.chatId !== undefined && deps.isManagerChat(origin.chatId)) {
      return;
    }
    const chat = deps.managerChat(after);
    if (Result.isFailure(chat)) {
      onError(chat.error);
      return;
    }
    const chatId = chat.value.id;
    if (origin.source === "mcp" && deps.isGenerating(chatId)) return;
    const reason = origin.reason?.trim() ?? "";
    const event: TaskUpdatedEvent = {
      type: "task.updated",
      event_id: newId(),
      task: { id: after.id, name: after.name },
      occurred_at: (after.progressUpdatedAt ?? now()).toISOString(),
      source: origin.source,
      ...(reason === "" ? {} : { reason }),
      changes,
    };
    const added = deps.queue.add({
      id: event.event_id,
      chatId,
      parts: [{ type: "text", text: taskEventPrompt(event, skill) }],
    });
    if (Result.isFailure(added)) {
      onError(added.error);
      return;
    }
    deps.onQueued?.(chatId);
  };
};

export type TaskEventPublisher = ReturnType<typeof createTaskEventPublisher>;

/**
 * タスク管理スレッドで自動で送る（イベント・変更の依頼）直前に、会話の AI とモデルを、その時点の既定の AI と
 * モデル（#554）に合わせる。生成中には呼ばないので、実行中の処理は始めたときの設定で終わる。
 * - 同じ AI ならモデルと effort だけ変える（セッションはそのまま続ける）
 * - AI が変わったら、新しい AI の新しいセッションで始める（スレッドのやり取りはそのまま残す）。
 *   タスクの情報は送るたびに渡し、管理の操作は AI ごとのツールで使えるようにする
 * - 既定の AI が使えなければ、いまの AI とモデルのまま送る（理由は onUnavailable に渡す）
 */
export const createManagerChatDefaults = (deps: {
  chats: Pick<ChatRepository, "getChatRow" | "updateChat">;
  /** 実行に使う AI とモデル（既定の AI とモデル。未設定なら Claude Code と最後に選んだモデル）。 */
  defaults: () => Result.Result<AgentDefaults, unknown>;
  /** 既定の AI が使えるか確かめ、モデルを一覧に合わせる。 */
  resolve: (defaults: AgentDefaults) => Result.Result<AgentDefaults, string>;
  onUnavailable?: (chatId: string, reason: string) => void;
  onError?: (error: unknown) => void;
}) => {
  const onError =
    deps.onError ??
    ((error: unknown) =>
      console.warn(
        "タスク管理スレッドに既定の AI とモデルを当てられませんでした:",
        error,
      ));
  return (chatId: string): void => {
    const chat = deps.chats.getChatRow(chatId);
    if (Result.isFailure(chat)) {
      onError(chat.error);
      return;
    }
    if (chat.value.managesTaskId === null) return;
    const defaults = deps.defaults();
    if (Result.isFailure(defaults)) {
      onError(defaults.error);
      return;
    }
    const resolved = deps.resolve(defaults.value);
    if (Result.isFailure(resolved)) {
      deps.onUnavailable?.(chatId, resolved.error);
      return;
    }
    const next = resolved.value;
    const { agent, model, effort } = chat.value;
    if (agent === next.agent && model === next.model && effort === next.effort)
      return;
    const updated = deps.chats.updateChat(chatId, {
      agent: next.agent,
      model: next.model,
      effort: next.effort,
      // AI のセッションは AI ごとなので、AI が変わったら新しいセッションで始める
      ...(agent === next.agent ? {} : { sessionId: null }),
    });
    if (Result.isFailure(updated)) onError(updated.error);
  };
};

/** タスク管理スレッドの会話の id（すべてのタスクの）。 */
export const listManagerChatIds =
  (db: Db) => (): Result.Result<string[], DatabaseError> =>
    Result.try({
      try: () =>
        db
          .select({ id: chats.id })
          .from(chats)
          .where(isNotNull(chats.managesTaskId))
          .all()
          .map((row) => row.id),
      catch: (cause) => new DatabaseError({ cause }),
    });

/** 会話がタスク管理スレッドか。DB で見るので、別のプロセス（monet mcp）からも使える。 */
export const chatIsManager =
  (db: Db) =>
  (chatId: string): boolean => {
    try {
      return (
        db
          .select({ id: chats.id })
          .from(chats)
          .where(and(eq(chats.id, chatId), isNotNull(chats.managesTaskId)))
          .get() !== undefined
      );
    } catch {
      return false;
    }
  };

/**
 * DB の上に更新イベントの送り手を作る（サーバと monet mcp で共通）。タスク管理スレッドは、
 * タスクの環境の最初のディレクトリ（無ければ cwd）を作業ディレクトリにして作る。
 */
export const createTaskEventPublisherForDb = (
  db: Db,
  options: {
    settings: () => Result.Result<TaskEventSettings, unknown>;
    queue: Parameters<typeof createTaskEventPublisher>[0]["queue"];
    /** タスクの環境にディレクトリが無いときの作業ディレクトリ。 */
    cwd: string;
    onQueued?: (chatId: string) => void;
  },
): TaskEventPublisher => {
  const chatRepository = createChatRepository(db);
  const environments = createEnvironmentRepository(db);
  return createTaskEventPublisher({
    settings: options.settings,
    managerChat: (task) => {
      const directories = environments.directoriesOfTask(task.id);
      return chatRepository.getOrCreateManagerChat({
        taskId: task.id,
        title: taskManagerThreadTitle(task.name),
        cwd:
          (Result.isSuccess(directories)
            ? directories.value?.[0]
            : undefined) ?? options.cwd,
      });
    },
    isManagerChat: chatIsManager(db),
    queue: options.queue,
    isGenerating: chatIsGenerating(db),
    ...(options.onQueued === undefined ? {} : { onQueued: options.onQueued }),
  });
};

/**
 * 自動送信の設定を変える。タスク管理スレッドはイベントを送るときにタスクごとに作るので、ここでは作らない。
 * 無効にしても、スレッドと送り終えていない予約は残す。
 */
export const createTaskEventService = (deps: {
  settings: TaskEventSettingsRepository;
  /** 送り始める（有効にしたとき、送り終えていない予約を送る）。 */
  onEnabled?: () => void;
}) => ({
  get: deps.settings.get,
  update: (input: {
    enabled?: boolean | undefined;
    /** null・空文字ならスキルを呼ばない。 */
    skill?: string | null | undefined;
  }): Result.Result<TaskEventSettings, DatabaseError> =>
    Result.pipe(
      deps.settings.get(),
      Result.map((current) => ({
        ...current,
        enabled: input.enabled ?? current.enabled,
        skill:
          input.skill === undefined
            ? current.skill
            : input.skill === null || input.skill.trim() === ""
              ? null
              : input.skill.trim(),
      })),
      Result.andThrough((next) => deps.settings.save(next)),
      Result.inspect((next) => {
        if (next.enabled) deps.onEnabled?.();
      }),
    ),
});

export type TaskEventService = ReturnType<typeof createTaskEventService>;

/** 会話が生成中（回答中・承認待ち）か。DB の状態で見るので、別のプロセス（monet mcp）からも使える。 */
export const chatIsGenerating =
  (db: Db) =>
  (chatId: string): boolean => {
    try {
      const status = db
        .select({ status: chats.status })
        .from(chats)
        .where(eq(chats.id, chatId))
        .get()?.status;
      return status === "running" || status === "awaiting_approval";
    } catch {
      return false;
    }
  };

/**
 * サーバでの送信（#313・#391）。起動時に、前回送れなかったイベントを送り直せるようにし（予約の一時停止を解き、
 * 送ったか分からないものも送信待ちに戻す。同じ id の発話があれば送信済みとして消える）、
 * 以後は定期的に、送信待ちの予約があるタスク管理スレッドへ送る（monet mcp が別のプロセスで積んだイベントのため）。
 * 返した関数で止める。
 */
export const startTaskEventDelivery = (deps: {
  settings: () => Result.Result<TaskEventSettings, unknown>;
  managerChatIds: () => Result.Result<readonly string[], unknown>;
  queue: {
    list: (
      chatId: string,
    ) => Result.Result<readonly { id: string; status: string }[], unknown>;
    setStatus: (
      id: string,
      status: "pending",
    ) => Result.Result<unknown, unknown>;
    setPaused: (
      chatId: string,
      paused: boolean,
    ) => Result.Result<unknown, unknown>;
    chatsWithPending: () => Result.Result<readonly string[], unknown>;
  };
  dispatch: (chatId: string) => void;
  intervalMs?: number;
}): (() => void) => {
  const enabled = () => {
    const settings = deps.settings();
    return Result.isSuccess(settings) && settings.value.enabled;
  };
  const managerChats = () => {
    const ids = deps.managerChatIds();
    return Result.isSuccess(ids) ? ids.value : [];
  };
  if (enabled()) {
    for (const chatId of managerChats()) {
      const items = deps.queue.list(chatId);
      if (Result.isSuccess(items)) {
        for (const item of items.value) {
          if (item.status === "held") deps.queue.setStatus(item.id, "pending");
        }
      }
      deps.queue.setPaused(chatId, false);
      deps.dispatch(chatId);
    }
  }
  const timer = setInterval(() => {
    if (!enabled()) return;
    const pending = deps.queue.chatsWithPending();
    if (Result.isFailure(pending)) return;
    const managers = new Set(managerChats());
    for (const chatId of pending.value) {
      if (managers.has(chatId)) deps.dispatch(chatId);
    }
  }, deps.intervalMs ?? 3000);
  return () => clearInterval(timer);
};

/**
 * 以前（#372）の「進捗の状態の変更を AI に依頼する」の、結果が出ていない依頼を、以後の送信対象から外す（#391）。
 * 送る前の依頼は予約ごと消し、処理中・失敗の依頼は取り消し済みにして画面に出さない。依頼の記録は残す。
 */
export const retireTaskStatusRequests = (
  db: Db,
  now: Date = new Date(),
): Result.Result<number, DatabaseError> =>
  Result.try({
    try: () =>
      db.transaction((tx) => {
        const active = tx
          .select({ id: taskStatusRequests.id })
          .from(taskStatusRequests)
          .where(inArray(taskStatusRequests.state, ["queued", "sent"]))
          .all()
          .map((row) => row.id);
        if (active.length > 0) {
          tx.delete(queuedMessages)
            .where(inArray(queuedMessages.id, active))
            .run();
          tx.update(taskStatusRequests)
            .set({ state: "cancelled", resolvedAt: now })
            .where(inArray(taskStatusRequests.id, active))
            .run();
        }
        tx.update(taskStatusRequests)
          .set({ dismissedAt: now })
          .where(
            and(
              eq(taskStatusRequests.state, "failed"),
              isNull(taskStatusRequests.dismissedAt),
            ),
          )
          .run();
        return active.length;
      }),
    catch: (cause) => new DatabaseError({ cause }),
  });
