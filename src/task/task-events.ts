/**
 * タスクの更新イベント（#313）。タスクの状態・進捗メモ・ゴールが実際に保存されて変わったら、
 * 設定で有効にした「タスク管理スレッド」へ、Claude Code の入力として自動で送る。
 *
 * - イベントは、そのスレッドの予約（queued_messages）として積む。予約の id をイベント ID にするので、
 *   同じイベントを二度送らない（送信済みの発話があれば予約を消す）。生成中なら終わるのを待って順に送り、
 *   サーバを再起動しても未送信のものは残る
 * - Claude Desktop の MCP（別のプロセス）からの更新も、同じ DB に予約として積む。サーバは定期的に
 *   予約を確かめて送る
 * - タスク管理スレッド自身のイベント処理による更新は、そのスレッドに送り返さない
 *   （スレッドのツールからの更新と、スレッドが生成中に MCP から来た更新）
 */
import { Result } from "@praha/byethrow";
import { eq } from "drizzle-orm";
import { DatabaseError } from "../db/chat-repository.ts";
import type { Db } from "../db/index.ts";
import {
  appState,
  chats,
  type TaskRow,
  type TaskStatus,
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
] as const;
export type TaskEventSource = (typeof TASK_EVENT_SOURCES)[number];

/** 更新の出どころ（経路と、会話のツールからの更新ならその会話）。 */
export type TaskUpdateOrigin = {
  source: TaskEventSource;
  chatId?: string | undefined;
};

/** タスク管理スレッドの設定（app_state の `task_events`）。 */
export type TaskEventSettings = {
  /** 自動送信するか。 */
  enabled: boolean;
  /** タスク管理スレッド（会話の id）。まだ作っていなければ null。 */
  chatId: string | null;
  /** イベントを渡して呼び出すスキルの名前（`/<名前>` で呼ぶ）。指定しなければ null。 */
  skill: string | null;
  /**
   * 画面からの進捗の状態の変更を、タスク管理スレッドの AI への依頼にするか（#372）。
   * 自動送信が有効なときだけ効く。オフ・無効なら、今までどおりすぐ変える。
   */
  requestStatusChanges: boolean;
};

export const DEFAULT_TASK_EVENT_SETTINGS: TaskEventSettings = {
  enabled: false,
  chatId: null,
  skill: null,
  requestStatusChanges: true,
};

const SETTINGS_KEY = "task_events";

/** スキル名に使える文字（`/` で呼べる名前。plugin:skill の形も許す）。 */
export const SKILL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;

const parseSettings = (value: unknown): TaskEventSettings => {
  if (typeof value !== "object" || value === null) {
    return DEFAULT_TASK_EVENT_SETTINGS;
  }
  const record = value as Record<string, unknown>;
  return {
    enabled: record.enabled === true,
    chatId: typeof record.chatId === "string" ? record.chatId : null,
    skill:
      typeof record.skill === "string" && SKILL_NAME_PATTERN.test(record.skill)
        ? record.skill
        : null,
    // 既定はオン（#372 より前に保存した設定にも、オンとして読む）
    requestStatusChanges: record.requestStatusChanges !== false,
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

/**
 * 進捗の保存のたびに呼ぶ。対象の項目が変わっていて、自動送信が有効なら、
 * タスク管理スレッドの予約にイベントを積む。積んだら onQueued を呼ぶ（すぐ送るため）。
 * 送れなくてもタスクの保存には影響させない。
 */
export const createTaskEventPublisher = (deps: {
  settings: () => Result.Result<TaskEventSettings, unknown>;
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
    const { enabled, chatId, skill } = settings.value;
    if (!enabled || chatId === null) return;
    // タスク管理スレッドのイベント処理による更新は送り返さない
    if (origin.chatId === chatId) return;
    if (origin.source === "mcp" && deps.isGenerating(chatId)) return;
    const event: TaskUpdatedEvent = {
      type: "task.updated",
      event_id: newId(),
      task: { id: after.id, name: after.name },
      occurred_at: (after.progressUpdatedAt ?? now()).toISOString(),
      source: origin.source,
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

/** タスク管理スレッドの名前。 */
export const TASK_EVENT_THREAD_TITLE = "タスク管理スレッド";

/**
 * タスク管理スレッドの設定を変える。有効にするとき、スレッドがまだ無い（消された）なら 1 本作る。
 * 以後は同じスレッドへ送る。無効にしても、スレッドと送り終えていない予約は残す。
 */
export const createTaskEventService = (deps: {
  settings: TaskEventSettingsRepository;
  chats: {
    getChat: (chatId: string) => Result.Result<unknown, unknown>;
    createChat: (input: {
      cwd: string;
      title: string;
    }) => Result.Result<{ id: string }, DatabaseError>;
  };
  /** スレッドの作業ディレクトリ（起動したディレクトリ）。 */
  cwd: string;
  /** 送り始める（有効にしたとき、予約を送る）。 */
  onEnabled?: (chatId: string) => void;
}) => ({
  get: deps.settings.get,
  update: (input: {
    enabled?: boolean | undefined;
    /** null・空文字ならスキルを呼ばない。 */
    skill?: string | null | undefined;
    /** 進捗の状態の変更を AI に依頼するか（#372）。 */
    requestStatusChanges?: boolean | undefined;
  }): Result.Result<TaskEventSettings, DatabaseError> =>
    Result.pipe(
      deps.settings.get(),
      Result.andThen((current) => {
        const enabled = input.enabled ?? current.enabled;
        const skill =
          input.skill === undefined
            ? current.skill
            : input.skill === null || input.skill.trim() === ""
              ? null
              : input.skill.trim();
        const existing =
          current.chatId !== null &&
          Result.isSuccess(deps.chats.getChat(current.chatId))
            ? current.chatId
            : null;
        const chatId =
          enabled && existing === null
            ? Result.pipe(
                deps.chats.createChat({
                  cwd: deps.cwd,
                  title: TASK_EVENT_THREAD_TITLE,
                }),
                Result.map((chat) => chat.id),
              )
            : Result.succeed(existing);
        return Result.pipe(
          chatId,
          Result.map((id) => ({
            enabled,
            chatId: id,
            skill,
            requestStatusChanges:
              input.requestStatusChanges ?? current.requestStatusChanges,
          })),
          Result.andThrough((next) => deps.settings.save(next)),
          Result.inspect((next) => {
            if (next.enabled && next.chatId !== null) {
              deps.onEnabled?.(next.chatId);
            }
          }),
        );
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
 * サーバでの送信（#313）。起動時に、前回送れなかったイベントを送り直せるようにし（予約の一時停止を解き、
 * 送ったか分からないものも送信待ちに戻す。同じ id の発話があれば送信済みとして消える）、
 * 以後は定期的に予約を確かめて送る（monet mcp が別のプロセスで積んだイベントのため）。返した関数で止める。
 */
export const startTaskEventDelivery = (deps: {
  settings: () => Result.Result<TaskEventSettings, unknown>;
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
  };
  dispatch: (chatId: string) => void;
  intervalMs?: number;
}): (() => void) => {
  const current = () => {
    const settings = deps.settings();
    return Result.isSuccess(settings) &&
      settings.value.enabled &&
      settings.value.chatId !== null
      ? settings.value.chatId
      : undefined;
  };
  const chatId = current();
  if (chatId !== undefined) {
    const items = deps.queue.list(chatId);
    if (Result.isSuccess(items)) {
      for (const item of items.value) {
        if (item.status === "held") deps.queue.setStatus(item.id, "pending");
      }
    }
    deps.queue.setPaused(chatId, false);
    deps.dispatch(chatId);
  }
  const timer = setInterval(() => {
    const id = current();
    if (id !== undefined) deps.dispatch(id);
  }, deps.intervalMs ?? 3000);
  return () => clearInterval(timer);
};
