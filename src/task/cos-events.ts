/**
 * 利用者の対応が要りそうな出来事で、環境の CoS の AI を起動する（#1244）。
 *
 * - 起動する: CoS から委任・送信した依頼の回答の終了・エラー・質問や承認待ち、利用者以外の操作による「要確認」
 * - 記録だけ: 利用者が担当と直接やり取りした回答の終了、利用者による停止、自動の報告がオフの間と上限を超えた分
 * - どちらも、起きたときにタスクイベントとして会話に 1 回だけ記録する。起動するものは、その記録を知らせに移して出す
 * - 予約には入れない。CoS が生成中でなく、予約も無いときにだけ、独立した質問として送る。利用者の質問と
 *   同じ回答に混ざらず、利用者の予約が先に送られる
 * - 決めた時刻に、前回の報告のあとに変化があった環境の CoS だけを、1 日 1 回、1 つずつ起動する（#1261。材料は
 *   cos-daily.ts）。上の回数の上限には数えず、上限に達していても送る
 * - 送った質問には利用者の印を付けないので、その回答ではタスクの変更も担当への送信もできない（isUserTurn）
 */
import { Result } from "@praha/byethrow";
import { and, asc, desc, eq, gt, inArray, like, lt } from "drizzle-orm";
import type { ApprovalBroker } from "../chat/approval-broker.ts";
import { ASK_USER_QUESTION_TOOL } from "../chat/ask-user-question.ts";
import type { ChatService, RunnerOutcome } from "../chat/chat-service.ts";
import { cosChatId } from "../chat/cos.ts";
import { isWriteToolName } from "../chat/event-turn.ts";
import {
  type MessageSender,
  senderOf,
  withSender,
} from "../chat/message-sender.ts";
import type { RunnerRegistry } from "../chat/runner-registry.ts";
import {
  TASK_EVENT_TITLE,
  type ThreadNoteEntry,
  threadNoteOf,
} from "../chat/thread-note.ts";
import type { Db } from "../db/index.ts";
import {
  type ChatRow,
  chats,
  cosDelegations,
  messages,
  queuedMessages,
  tasks,
} from "../db/schema.ts";
import { readAuto } from "./cos-auto-entries.ts";
import {
  dailyReportOf,
  dueDailyRun,
  environmentsToReport,
  finishDailyReport,
  isSameLocalDay,
  markToldByEvents,
  readCosDailyReport,
  seenByEvents,
  startDailyRun,
} from "./cos-daily.ts";
import { tidyCandidates } from "./cos-delegations.ts";
import {
  activeCosOf,
  type CosEvent,
  type CosEventOwner,
  type CosEventState,
  changeCosEventOwner,
  changeCosEvents,
  listCosEventStates,
  putCosEvent,
  readCosEventOwner,
} from "./cos-event-store.ts";
import { oneLine } from "./one-line.ts";
import { amendThreadNoteEntry, appendThreadNote } from "./thread-notes.ts";
import { TASK_MCP_SERVER_NAME } from "./tool-names.ts";

const MINUTE = 60_000;
export const COS_EVENT_TIMING = {
  /** 最後の出来事からこの時間、次が起きなければ送る。担当の終了と状態の変更は、数秒ずれて続けて起きる。 */
  quietMs: 15_000,
  /** 出来事が続いても、最初の出来事からこれ以上は待たせない。 */
  maxWaitMs: MINUTE,
  /** この時間に、環境ごとに起動できる回数。超えた分は記録だけにする。 */
  limit: 6,
  limitWindowMs: 60 * MINUTE,
};
/** 再起動で途切れた報告を送り直す回数。 */
const MAX_RETRIES = 1;
const POLL_MS = 1000;
/** 担当のサーバが、動いていることを書き残す間隔（確認の回数）。 */
const BEAT_POLLS = 30;
/** この回数続けて確認しても書き残しが変わらなければ、担当のサーバはもう無いとみなす（pid の使い回し対策）。 */
const OWNER_LOST_POLLS = 4 * BEAT_POLLS;

/** この回数続けて、答えていないのに報告中・見守り中のままなら、後始末に失敗したとみなして片付ける。 */
const STUCK_POLLS = 3;
/**
 * 会話の状態だけが生成中のまま残ったとみなす回数（約 10 分）。別の monet が答えていることもあり、
 * ここからは見分けられないので、長めに待つ。承認待ちは、利用者を待っていることがあるので割り込まない。
 */
const STUCK_STATUS_POLLS = 600;

const processExists = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
};

type Outcome = RunnerOutcome;

const LABELS: Record<CosEvent["kind"], string> = {
  finished: "回答が終わりました",
  failed: "エラーで止まりました",
  interrupted: "monet の終了で、回答が途中で止まりました",
  question: "質問への答えを待っています",
  approval: "ツール実行の承認を待っています",
  review: "「要確認」になりました",
};

export const createCosEvents = (deps: {
  db: Db;
  registry: Pick<RunnerRegistry, "get" | "canStart">;
  approvals: Pick<ApprovalBroker, "pendingFor">;
  send: ChatService["send"];
  now?: () => number;
  /** 1 日 1 回の報告の時刻を数えるタイムゾーン。省くと、この Mac の設定。 */
  timeZone?: () => string;
  timing?: Partial<typeof COS_EVENT_TIMING>;
  /** テストで、別のプロセスのサーバを模擬する。 */
  pid?: number;
  onError?: (error: unknown) => void;
}) => {
  const { db, registry, approvals } = deps;
  const now = deps.now ?? Date.now;
  const timeZone = deps.timeZone ?? (() => Temporal.Now.timeZoneId());
  const timing = { ...COS_EVENT_TIMING, ...deps.timing };
  const onError =
    deps.onError ??
    ((error: unknown) =>
      console.warn(
        "依頼先の会話の状況を CoS に知らせられませんでした:",
        error,
      ));
  const self = { id: crypto.randomUUID(), pid: deps.pid ?? process.pid };
  let closing = false;
  /** 利用者が再生成・書き換えた、CoS の依頼への回答。利用者とのやり取りとして扱う。 */
  const restarted = new Set<string>();

  const lastQuestion = (chatId: string, tx: Db = db) =>
    tx
      .select()
      .from(messages)
      .where(and(eq(messages.chatId, chatId), eq(messages.role, "user")))
      .orderBy(desc(messages.seq))
      .get();

  /** 質問に対する回答（会話の記録は除く）。次の質問への回答は含めない。 */
  const answersTo = (question: { chatId: string; seq: number }) => {
    const next = db
      .select({ seq: messages.seq })
      .from(messages)
      .where(
        and(
          eq(messages.chatId, question.chatId),
          eq(messages.role, "user"),
          gt(messages.seq, question.seq),
        ),
      )
      .orderBy(asc(messages.seq))
      .get();
    return db
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.chatId, question.chatId),
          eq(messages.role, "assistant"),
          gt(messages.seq, question.seq),
          next === undefined ? undefined : lt(messages.seq, next.seq),
        ),
      )
      .orderBy(asc(messages.seq))
      .all()
      .filter(({ parts }) => threadNoteOf(parts) === undefined);
  };

  /** 担当の会話と、そのタスク・環境。CoS から扱えない会話なら undefined。 */
  const workerOf = (chatId: string, tx: Db = db) => {
    const chat = tx.select().from(chats).where(eq(chats.id, chatId)).get();
    if (
      !chat?.taskId ||
      chat.managesTaskId ||
      chat.wikiPageId ||
      chat.archivedAt ||
      chat.branchArchivedAt
    )
      return undefined;
    const task = tx.select().from(tasks).where(eq(tasks.id, chat.taskId)).get();
    return task?.environmentId && !task.archivedAt
      ? { chat, task, env: task.environmentId }
      : undefined;
  };

  const delegationsOf = (env: string, chatId: string) =>
    db
      .select({ proposal: cosDelegations.proposal })
      .from(cosDelegations)
      .where(
        and(
          eq(cosDelegations.environmentId, env),
          eq(cosDelegations.chatId, chatId),
        ),
      )
      .all();

  /** CoS からの依頼（委任の開始、または直接の送信）に答えている回答か。 */
  const isRequestedByCos = (
    env: string,
    question: typeof messages.$inferSelect,
  ): boolean => {
    if (restarted.has(question.chatId)) return false;
    if (senderOf(question.parts)?.by === "cos") return true;
    const steered = answersTo(question).some(({ parts }) =>
      (parts as { type?: unknown; data?: { sender?: MessageSender } }[]).some(
        (part) =>
          part?.type === "data-steer" && part.data?.sender?.by === "cos",
      ),
    );
    if (steered) return true;
    return delegationsOf(env, question.chatId).some(({ proposal }) =>
      proposal.messageId === undefined
        ? // 質問の id を残す前（#1244 より前）の委任。新しい会話なら、最初の質問が依頼
          proposal.chat_id === undefined &&
          db
            .select({ id: messages.id })
            .from(messages)
            .where(
              and(
                eq(messages.chatId, question.chatId),
                eq(messages.role, "user"),
              ),
            )
            .orderBy(asc(messages.seq))
            .get()?.id === question.id
        : proposal.messageId === question.id,
    );
  };

  const lineOf = (
    event: Pick<CosEvent, "taskId" | "chatId">,
    tx: Db,
    label: string,
  ) => {
    const task = tx
      .select()
      .from(tasks)
      .where(eq(tasks.id, event.taskId))
      .get();
    const chat =
      event.chatId === undefined
        ? undefined
        : tx.select().from(chats).where(eq(chats.id, event.chatId)).get();
    const name = `「${oneLine(task?.name ?? "削除されたタスク", 100)}」`;
    return `${name}${chat ? `の会話「${oneLine(chat.title || "新しいスレッド", 60)}」` : ""}: ${label}`;
  };

  /**
   * 出来事を CoS の会話に記録し、書いた 1 件を返す。AI は起動しない。起動するかは呼び出し側が決め、
   * 起動するときは、返した 1 件をイベントに持たせて、同じ出来事を 2 回出さない（task-events.ts）。
   */
  const record = (
    env: string,
    event: Pick<CosEvent, "taskId" | "chatId">,
    label: string,
    unread: boolean,
    tx: Db = db,
    key = `worker:${event.chatId ?? event.taskId}:${crypto.randomUUID()}`,
  ): ThreadNoteEntry | undefined => {
    const cos = activeCosOf(tx, env);
    if (cos === undefined) return undefined;
    const entry: ThreadNoteEntry = {
      key,
      text: lineOf(event, tx, label),
      taskId: event.taskId,
      ...(event.chatId === undefined ? {} : { chatId: event.chatId }),
    };
    return append(tx, cos.id, entry, unread) ? entry : undefined;
  };
  const append = (
    tx: Db,
    cosId: string,
    entry: ThreadNoteEntry,
    unread: boolean,
  ): boolean => {
    const written = appendThreadNote(
      tx,
      cosId,
      {
        kind: "note",
        title: TASK_EVENT_TITLE,
        entries: [entry],
        createdAt: new Date(now()).toISOString(),
      },
      { unread },
    );
    if (Result.isFailure(written)) onError(written.error);
    return Result.isSuccess(written) && written.value.written;
  };
  /**
   * 報告しない出来事の key。利用者とのやり取りは担当ごと、質問・承認の待ちは依頼への回答ごとに、
   * 続けて起きたら最新の 1 件にまとめる。CoS の依頼の結果はまとめずに残す。
   */
  const directKey = (chatId: string) => `worker:${chatId}`;
  const waitKey = (chatId: string, questionId: string, kind: string) =>
    `worker:${chatId}:${questionId}:${kind}`;
  const isWait = ({ kind }: Pick<CosEvent, "kind">) =>
    kind === "question" || kind === "approval";

  /** 起動しないことにした出来事の記録に、理由を書き足す。記録が無いか、もう知らせていれば 1 件足す。 */
  const recordSkipped = (
    env: string,
    events: readonly CosEvent[],
    reason: string,
    unread: boolean,
    tx: Db,
  ) => {
    const cos = activeCosOf(tx, env);
    if (cos === undefined) return;
    for (const [index, event] of events.entries()) {
      // 同じ担当の同時に待っている承認は、1 件の記録を共有する
      if (
        event.entry !== undefined &&
        events.findIndex((other) => other.entry?.key === event.entry?.key) !==
          index
      )
        continue;
      const { key, text, ...rest } = event.entry ?? newEntryOf(event, tx);
      const next: ThreadNoteEntry = {
        ...rest,
        key:
          isWait(event) && event.chatId && event.questionId
            ? waitKey(event.chatId, event.questionId, event.kind)
            : key,
        text:
          event.kind === "review"
            ? `${text} / ${reason}`
            : `${text}（${reason}）`,
      };
      const amended = amendThreadNoteEntry(tx, cos.id, key, next, { unread });
      if (Result.isFailure(amended)) onError(amended.error);
      else if (!amended.value) append(tx, cos.id, next, unread);
    }
  };
  const newEntryOf = (event: CosEvent, tx: Db): ThreadNoteEntry => ({
    key: `worker:${event.chatId ?? event.taskId}:${crypto.randomUUID()}`,
    text: lineOf(event, tx, LABELS[event.kind]),
    taskId: event.taskId,
    ...(event.chatId === undefined ? {} : { chatId: event.chatId }),
  });

  const RESOLVED = "その後に対応が進みました";
  /** 送る前に別の出来事に代わった担当の状況を、済んだものとして記録する。残っている待ちと共有する記録は変えない。 */
  const recordResolved = (
    env: string,
    state: CosEventState,
    events: readonly CosEvent[],
    tx: Db,
  ) =>
    recordSkipped(
      env,
      events.filter(
        ({ kind, entry }) =>
          // 「要確認」は、状態の変更としてそのまま残す
          kind !== "review" &&
          !(
            entry !== undefined &&
            state.pending.some((other) => other.entry?.key === entry.key)
          ),
      ),
      RESOLVED,
      false,
      tx,
    );

  /** 出来事を記録し、CoS の AI に知らせる順番に入れる。 */
  const enqueue = (
    env: string,
    state: CosEventState,
    event: Omit<CosEvent, "at" | "retries" | "entry">,
    tx: Db,
  ) => {
    const shared = isWait(event)
      ? state.pending.find(
          (other) =>
            other.kind === event.kind &&
            other.chatId === event.chatId &&
            other.questionId === event.questionId,
        )?.entry
      : undefined;
    const next: CosEvent = { ...event, at: now(), retries: 0, entry: shared };
    recordResolved(env, state, putCosEvent(state, next), tx);
    // 知らせるまでは未読にしない。報告が終わったときか、知らせないと決めたときに未読にする
    next.entry ??= record(env, event, LABELS[event.kind], false, tx);
  };

  const guard = <T>(run: () => T): T | undefined => {
    try {
      return run();
    } catch (error) {
      onError(error);
      return undefined;
    }
  };

  /** 担当の回答が始まった・CoS の送信が差し込まれた。再起動しても結果を知らせられるように覚えておく。 */
  const watch = (chatId: string) =>
    guard(() => {
      if (!owns()) return;
      const worker = workerOf(chatId);
      const question = worker && lastQuestion(chatId);
      if (
        !worker ||
        !question ||
        activeCosOf(db, worker.env) === undefined ||
        !isRequestedByCos(worker.env, question)
      )
        return;
      changeCosEvents(db, worker.env, (state) => {
        state.watching[chatId] = { questionId: question.id, approvals: [] };
      });
    });

  const finishWorker = (chatId: string, outcome: Outcome) => {
    const worker = workerOf(chatId);
    const question = worker && lastQuestion(chatId);
    const requested =
      worker !== undefined &&
      question !== undefined &&
      isRequestedByCos(worker.env, question);
    restarted.delete(chatId);
    if (!worker || !question || activeCosOf(db, worker.env) === undefined)
      return;
    const { env, task } = worker;
    if (!requested && delegationsOf(env, chatId).length === 0) {
      changeCosEvents(db, env, (state) => {
        delete state.watching[chatId];
      });
      return;
    }
    const kind =
      outcome === "error" || outcome === "unsaved" ? "failed" : "finished";
    changeCosEvents(db, env, (state, tx) => {
      delete state.watching[chatId];
      // 承認や質問は、この回答の終わりで無くなった
      const ended = (event: CosEvent) =>
        event.kind !== "review" && event.chatId === chatId;
      const dropped = state.pending.filter(ended);
      state.pending = state.pending.filter((event) => !ended(event));
      recordResolved(env, state, dropped, tx);
      const event = { taskId: task.id, chatId };
      if (outcome === "aborted")
        record(
          env,
          event,
          "利用者が回答を止めました",
          false,
          tx,
          requested ? undefined : directKey(chatId),
        );
      else if (!requested)
        record(env, event, LABELS[kind], false, tx, directKey(chatId));
      else if (!readAuto(tx, env).events)
        record(env, event, LABELS[kind], true, tx);
      else enqueue(env, state, { ...event, kind, questionId: question.id }, tx);
    });
  };

  /** 自動の報告が、画面の会話の外（利用者が登録した MCP サーバなど）からタスクを変えたか。 */
  const changedBy = (questionId: string, taskId: string, tx: Db) => {
    const question = tx
      .select()
      .from(messages)
      .where(eq(messages.id, questionId))
      .get();
    return (
      question !== undefined &&
      answersTo(question).some(({ parts }) =>
        (
          parts as {
            type: string;
            toolName?: string;
            state?: string;
            input?: unknown;
          }[]
        ).some((part) => {
          const name = part.toolName ?? part.type;
          return (
            part.state === "output-available" &&
            isWriteToolName(name) &&
            !name.includes(`mcp__${TASK_MCP_SERVER_NAME}__`) &&
            JSON.stringify(part.input ?? null).includes(taskId)
          );
        }),
      )
    );
  };

  /** イベントがまだ CoS に知らせる必要があるか。later は、続きを待ってまとめて送る。 */
  const check = (
    env: string,
    event: CosEvent,
    tx: Db,
  ): "ready" | "later" | "stale" => {
    const busy =
      event.chatId !== undefined && registry.get(event.chatId) !== undefined;
    const waiting =
      event.chatId === undefined ? [] : approvals.pendingFor(event.chatId);
    if (event.kind === "review") {
      const task = tx
        .select()
        .from(tasks)
        .where(eq(tasks.id, event.taskId))
        .get();
      if (
        task?.environmentId !== env ||
        task.archivedAt !== null ||
        task.status !== "needs_review" ||
        (event.during !== undefined && changedBy(event.during, task.id, tx))
      )
        return "stale";
      // 状態を変えた会話がまだ答えている間は、回答が終わるのを待つ
      return busy && waiting.length === 0 ? "later" : "ready";
    }
    if (event.chatId === undefined) return "stale";
    const worker = workerOf(event.chatId, tx);
    if (worker?.env !== env || worker.task.id !== event.taskId) return "stale";
    if (event.approvalId !== undefined)
      return waiting.some(({ approvalId }) => approvalId === event.approvalId)
        ? "ready"
        : "stale";
    // もう次の質問に進んでいる
    if (lastQuestion(event.chatId, tx)?.id !== event.questionId) return "stale";
    // 同じ質問のまま動いているのは、自動コンパクションなど
    return busy ? "later" : "ready";
  };

  /** 答え終えた会話があれば、その結果と照合する提案を添える（#1347）。 */
  const tidyOf = (cosId: string, events: readonly CosEvent[], tx: Db) => {
    const chatIds = [
      ...new Set(
        events.flatMap(({ kind, chatId }) =>
          kind === "finished" && chatId !== undefined ? [chatId] : [],
        ),
      ),
    ];
    const proposals = chatIds.length ? tidyCandidates(tx, cosId) : [];
    return proposals.length ? { tidy: { chatIds, proposals } } : {};
  };

  const messageOf = (cosId: string, events: readonly CosEvent[], tx: Db) => {
    const entries = events
      .map((event) => event.entry ?? newEntryOf(event, tx))
      // 同じ担当が複数の承認を待っていても 1 件にする
      .filter(
        ({ key }, index, all) =>
          all.findIndex((other) => other.key === key) === index,
      );
    return withSender(
      [
        {
          type: "text" as const,
          text: [
            "依頼先の会話とタスクの状況が変わりました。",
            ...entries.map(({ text }) => `- ${text}`),
          ].join("\n"),
        },
      ],
      {
        by: "event",
        targets: events
          .filter(
            ({ taskId, chatId }, index) =>
              events.findIndex(
                (other) => other.taskId === taskId && other.chatId === chatId,
              ) === index,
          )
          .map(({ taskId, chatId }) => ({
            taskId,
            ...(chatId === undefined ? {} : { chatId }),
          })),
        entries,
        ...tidyOf(cosId, events, tx),
      },
    );
  };

  /** 今送るイベントを取り出す。すぐに続きが来そうで、まだ送らないときは "wait"。 */
  const takeEvents = (
    env: string,
    state: CosEventState,
    tx: Db,
  ): CosEvent[] | "wait" | undefined => {
    if (!readAuto(tx, env).events) {
      recordSkipped(env, state.pending, "自動の報告はオフ", true, tx);
      state.pending = [];
      return undefined;
    }
    const checked = state.pending.map((event) => ({
      event,
      result: check(env, event, tx),
    }));
    const pick = (result: ReturnType<typeof check>) =>
      checked.flatMap((item) => (item.result === result ? [item.event] : []));
    const stale = pick("stale").filter(
      ({ chatId }) => chatId !== undefined && workerOf(chatId, tx)?.env === env,
    );
    const ready = pick("ready");
    const later = pick("later");
    state.pending = [...ready, ...later];
    recordResolved(env, state, stale, tx);
    if (ready.length === 0) return undefined;
    const at = now();
    const times = ready.map((event) => event.at);
    if (
      at - Math.max(...times) < timing.quietMs &&
      at - Math.min(...times) < timing.maxWaitMs
    )
      return "wait";
    state.starts = state.starts.filter(
      (start) => at - start < timing.limitWindowMs,
    );
    if (state.starts.length >= timing.limit) {
      recordSkipped(env, ready, "自動の報告の上限に達しました", true, tx);
      state.pending = later;
      return undefined;
    }
    state.pending = later;
    state.starts.push(at);
    return ready;
  };

  /** 順番を待っていた 1 日 1 回の報告を取り出す。待つ間に変化が無くなっていれば送らない。 */
  const takeDaily = (env: string, state: CosEventState, tx: Db) => {
    const retries = state.daily?.retries ?? 0;
    state.daily = null;
    const report = dailyReportOf(tx, env, timeZone());
    if (report === undefined) return undefined;
    state.dailyAt = now();
    return {
      daily: { told: report.told, retries },
      parts: withSender(
        [
          {
            type: "text" as const,
            text: `1 日 1 回の報告です。前回の報告のあとに、${report.count} 件のタスクが変わりました。`,
          },
        ],
        { by: "event", targets: [], daily: report.text },
      ),
    };
  };

  /** 送る分を取り出し、答えている間のイベントとして覚えてから返す。 */
  const take = (env: string, cos: ChatRow, dailyTurn: boolean) =>
    changeCosEvents(db, env, (state, tx) => {
      // 前の報告の後始末がまだ済んでいない
      if (state.inflight !== null) return undefined;
      const events = takeEvents(env, state, tx);
      if (events === "wait") return undefined;
      const daily =
        events === undefined && dailyTurn && state.daily !== null
          ? takeDaily(env, state, tx)
          : undefined;
      const parts =
        events === undefined ? daily?.parts : messageOf(cos.id, events, tx);
      if (parts === undefined) return undefined;
      const message = { id: crypto.randomUUID(), role: "user" as const, parts };
      state.inflight = {
        messageId: message.id,
        events: events ?? [],
        ...(events === undefined ? {} : { seen: seenByEvents(tx, events) }),
        ...(daily === undefined ? {} : { daily: daily.daily }),
      };
      state.unfinished = null;
      return { chatId: cos.id, message };
    });

  type Inflight = NonNullable<CosEventState["inflight"]>;
  /** 報告が最後まで終わった。伝えた分を、次の 1 日 1 回の報告で繰り返さない。 */
  const markReported = (env: string, inflight: Inflight, tx: Db) => {
    if (inflight.daily) finishDailyReport(tx, env, inflight.daily.told);
    markToldByEvents(tx, env, inflight.events, inflight.seen ?? {}, now());
  };
  /** 途切れた 1 日 1 回の報告を送り直す。回数を超えた分は、記録に残っているので次の日に報告する。 */
  const retryDaily = (
    state: CosEventState,
    inflight: Inflight,
    sent = true,
  ) => {
    const retries = (inflight.daily?.retries ?? 0) + (sent ? 1 : 0);
    if (inflight.daily && retries <= MAX_RETRIES) state.daily = { retries };
  };

  /** 決めた時刻を過ぎていたら、変化があった環境を 1 日 1 回の報告の順番に入れる。 */
  const planDaily = () => {
    const { enabled, time } = readCosDailyReport(db);
    const at = now();
    const zone = timeZone();
    const day = enabled ? dueDailyRun(db, time, at, zone) : undefined;
    if (day === undefined) return;
    db.transaction(
      (tx) => {
        startDailyRun(tx, day);
        for (const env of environmentsToReport(tx))
          changeCosEvents(tx, env, (state) => {
            // 遅れて報告した日は、その日の時刻が来ても繰り返さない。変化は次の日まで残る
            if (
              state.dailyAt === null ||
              !isSameLocalDay(state.dailyAt, at, zone)
            )
              state.daily ??= { retries: 0 };
          });
      },
      { behavior: "immediate" },
    );
  };

  const deliver = (env: string, dailyTurn: boolean) => {
    const cos = activeCosOf(db, env);
    if (cos === undefined) {
      changeCosEvents(db, env, (state) => {
        state.pending = [];
        state.daily = null;
      });
      return;
    }
    // 利用者の予約（一時停止中のものを含む）があれば、それが先に送られるのを待つ
    const queued = db
      .select({ id: queuedMessages.id })
      .from(queuedMessages)
      .where(eq(queuedMessages.chatId, cos.id))
      .get();
    if (queued !== undefined || Result.isFailure(registry.canStart(cos.id)))
      return;
    if (cos.status === "running" || cos.status === "awaiting_approval") {
      // 同じ DB で動く別の monet が答えているか、強制終了で状態だけが残っている
      const polls = (blocked.get(env) ?? 0) + 1;
      blocked.set(env, polls);
      if (cos.status === "awaiting_approval" || polls < STUCK_STATUS_POLLS)
        return;
      db.update(chats)
        .set({ status: "idle" })
        .where(eq(chats.id, cos.id))
        .run();
    }
    blocked.delete(env);
    // 予約が無いのに残った一時停止で、報告の間に利用者が送るメッセージを止めない
    if (cos.queuePaused)
      db.update(chats)
        .set({ queuePaused: false })
        .where(eq(chats.id, cos.id))
        .run();
    const taken = take(env, cos, dailyTurn);
    if (taken === undefined) return;
    const sent = Result.try({
      try: () => deps.send(taken),
      catch: (error) => error,
    });
    if (Result.isSuccess(sent) && Result.isSuccess(sent.value)) return;
    onError(
      Result.isFailure(sent)
        ? sent.error
        : Result.isFailure(sent.value) && sent.value.error,
    );
    changeCosEvents(db, env, (state, tx) => {
      const { inflight } = state;
      state.inflight = null;
      if (inflight === null) return;
      const reason = "自動の報告を始められませんでした";
      recordSkipped(env, inflight.events, reason, true, tx);
      retryDaily(state, inflight);
    });
  };

  /** 環境ごとの、続けて確認した回数。 */
  const unfinished = new Map<string, number>();
  const blocked = new Map<string, number>();
  const poll = () => {
    if (closing || !guard(owns)) return;
    guard(planDaily);
    const dailyRunning = () =>
      listCosEventStates(db).some(({ state }) => state.inflight?.daily);
    for (const { env, state } of guard(() => listCosEventStates(db)) ?? []) {
      const left =
        (state.inflight !== null &&
          registry.get(cosChatId(env)) === undefined) ||
        Object.keys(state.watching).some(
          (chatId) => registry.get(chatId) === undefined,
        );
      if (!left) unfinished.delete(env);
      else {
        const polls = (unfinished.get(env) ?? 0) + 1;
        unfinished.set(env, polls);
        if (polls >= STUCK_POLLS && guard(() => settle(env)))
          unfinished.delete(env);
      }
      guard(() => {
        // 1 日 1 回の報告は、ほかの環境の分が終わってから始める。待っている環境は飛ばして進める
        const dailyTurn = state.daily !== null && !dailyRunning();
        if (state.pending.length > 0 || dailyTurn) deliver(env, dailyTurn);
      });
    }
  };

  /** 質問への回答が、どう終わったか。 */
  const outcomeOf = (questionId: string) => {
    const question = db
      .select()
      .from(messages)
      .where(eq(messages.id, questionId))
      .get();
    if (question === undefined) return { sent: false } as const;
    // 回答は終わっていて、保存だけができなかった。途切れた報告として送り直さない
    if (
      (question.metadata as { answerSaveFailure?: unknown } | null)
        ?.answerSaveFailure !== undefined
    )
      return { sent: true, kind: "failed" } as const;
    const metadata = answersTo(question).at(-1)?.metadata as
      | { aborted?: boolean; failed?: boolean }
      | null
      | undefined;
    return {
      sent: true,
      kind:
        metadata === undefined || metadata?.aborted === true
          ? ("interrupted" as const)
          : metadata?.failed === true
            ? ("failed" as const)
            : ("finished" as const),
    };
  };
  const restore = (env: string, state: CosEventState, tx: Db) => {
    const { inflight, watching } = state;
    // 強制終了で「生成中」のまま残った状態を戻す。CoS が担当の状況を読み違えないようにする
    for (const chatId of Object.keys(watching).filter(
      (chatId) => registry.get(chatId) === undefined,
    ))
      tx.update(chats)
        .set({ status: "idle" })
        .where(
          and(
            eq(chats.id, chatId),
            inArray(chats.status, ["running", "awaiting_approval"]),
          ),
        )
        .run();
    // 今このサーバで報告を生成している
    const reporting =
      inflight !== null &&
      registry.get(cosChatId(env)) !== undefined &&
      lastQuestion(cosChatId(env), tx)?.id === inflight.messageId;
    if (!reporting) state.inflight = null;
    state.watching = Object.fromEntries(
      Object.entries(watching).filter(
        ([chatId]) => registry.get(chatId) !== undefined,
      ),
    );
    if (inflight !== null && !reporting) {
      const outcome = outcomeOf(inflight.messageId);
      if (outcome.sent && outcome.kind === "finished")
        markReported(env, inflight, tx);
      else if (outcome.sent) state.unfinished = inflight;
      if (!outcome.sent || outcome.kind === "interrupted") {
        retryDaily(state, inflight, outcome.sent);
        for (const event of inflight.events) {
          const retries = event.retries + (outcome.sent ? 1 : 0);
          if (retries > MAX_RETRIES)
            recordSkipped(env, [event], "自動の報告が途切れました", true, tx);
          // 途切れている間に起きた、同じ担当の新しい出来事があれば、それを残す
          else if (
            !state.pending.some(
              (other) =>
                other.taskId === event.taskId && other.chatId === event.chatId,
            )
          )
            putCosEvent(state, { ...event, retries });
        }
      }
    }
    for (const [chatId, { questionId }] of Object.entries(watching)) {
      // 今このサーバで答えている
      if (registry.get(chatId) !== undefined) continue;
      const worker = workerOf(chatId, tx);
      const outcome = outcomeOf(questionId);
      if (worker?.env === env && outcome.sent)
        enqueue(
          env,
          state,
          { kind: outcome.kind, taskId: worker.task.id, chatId, questionId },
          tx,
        );
    }
  };
  /** 途切れた報告と、見守っていた担当の結果を、送り直せるように戻す。 */
  const settle = (env: string) => {
    changeCosEvents(db, env, (state, tx) => restore(env, state, tx));
    return true;
  };

  /** 前の担当のサーバの終了で途切れた分を戻す。担当になったときに 1 回呼ぶ。 */
  const recover = () => {
    const stuck = db
      .select({ id: chats.id })
      .from(chats)
      .where(
        and(
          like(chats.id, "cos-%"),
          inArray(chats.status, ["running", "awaiting_approval"]),
        ),
      )
      .all()
      .filter(({ id }) => registry.get(id) === undefined);
    for (const { id } of stuck)
      db.update(chats).set({ status: "idle" }).where(eq(chats.id, id)).run();
    for (const { env } of listCosEventStates(db)) settle(env);
  };

  let owning = false;
  let recovered = false;
  let ownPolls = 0;
  let seen = { id: "", beat: -1, polls: 0 };
  /** 担当のサーバがまだ動いているか。 */
  const isAlive = (owner: CosEventOwner) => {
    if (seen.id !== owner.id || seen.beat !== owner.beat)
      seen = { id: owner.id, beat: owner.beat, polls: 0 };
    return (
      owner.pid !== self.pid &&
      processExists(owner.pid) &&
      seen.polls < OWNER_LOST_POLLS
    );
  };
  /**
   * このサーバが自動の報告を担当しているか。担当が居なければ引き受け、前の担当が残した分を復元する。
   * 担当でない間は、終わった回答を保存するだけにして、送信と復元は担当に任せる。
   */
  const owns = (): boolean => {
    const owner = readCosEventOwner(db);
    owning = owner?.id === self.id;
    if (!owning && (owner === undefined || !isAlive(owner))) {
      changeCosEventOwner(db, (latest) => {
        // 読んだあとに、別のサーバが引き受けた
        if (latest?.id !== owner?.id) return undefined;
        owning = true;
        return { ...self, beat: 0 };
      });
      recovered = false;
    }
    if (owning && !recovered) {
      // 復元の途中で呼ばれても繰り返さない。失敗したら、次の確認でやり直す
      recovered = true;
      try {
        recover();
        adopt();
      } catch (error) {
        recovered = false;
        throw error;
      }
    }
    return owning;
  };
  /** 引き受ける前からこのサーバで答えている担当を見守り、待っている質問・承認を知らせる。 */
  const adopt = () => {
    const running = db
      .select({ id: chats.id })
      .from(chats)
      .where(inArray(chats.status, ["running", "awaiting_approval"]))
      .all();
    for (const { id } of running)
      if (registry.get(id) !== undefined) {
        watch(id);
        onPendingChange(id);
      }
  };
  /** 1 回の確認ごとに呼ぶ。担当なら動いていることを書き残し、担当でなければ書き残しを見張る。 */
  const beat = () => {
    if (!owning) seen.polls++;
    else if (++ownPolls % BEAT_POLLS === 0)
      changeCosEventOwner(db, (owner) =>
        owner?.id === self.id ? { ...owner, beat: owner.beat + 1 } : undefined,
      );
  };

  /** 担当の承認・質問の待ちが変わった。 */
  const onPendingChange = (chatId: string) => {
    guard(() => {
      const waiting = approvals.pendingFor(chatId);
      const worker = waiting.length > 0 ? workerOf(chatId) : undefined;
      if (!worker || activeCosOf(db, worker.env) === undefined) return;
      const { env, task } = worker;
      const kindOf = (toolName: string) =>
        toolName === ASK_USER_QUESTION_TOOL ? "question" : "approval";
      if (!owns()) {
        // 待ちはこのサーバにしか無く、担当のサーバからは確かめられないので、記録だけにする
        const question = lastQuestion(chatId);
        const latest = waiting.at(-1);
        if (question && latest && isRequestedByCos(env, question))
          record(
            env,
            { taskId: task.id, chatId },
            LABELS[kindOf(latest.toolName)],
            true,
            db,
            waitKey(chatId, question.id, kindOf(latest.toolName)),
          );
        return;
      }
      // 始まってすぐの待ちでは、まだ見守りを始めていないことがある
      if (
        listCosEventStates(db).find((item) => item.env === env)?.state.watching[
          chatId
        ] === undefined
      )
        watch(chatId);
      changeCosEvents(db, env, (state, tx) => {
        const watched = state.watching[chatId];
        if (!watched) return;
        for (const { approvalId, toolName } of waiting) {
          if (watched.approvals.includes(approvalId)) continue;
          watched.approvals.push(approvalId);
          const kind = kindOf(toolName);
          const event = { taskId: task.id, chatId };
          if (!readAuto(tx, env).events)
            record(
              env,
              event,
              LABELS[kind],
              true,
              tx,
              waitKey(chatId, watched.questionId, kind),
            );
          else
            enqueue(
              env,
              state,
              { ...event, kind, questionId: watched.questionId, approvalId },
              tx,
            );
        }
      });
    });
  };

  return {
    /** 回答の生成が始まった。委任では、始めたあとで会話と委任が結び付くので、少し遅らせる。 */
    onRunnerStart: (chatId: string) => {
      setTimeout(() => {
        if (!closing) watch(chatId);
      }, 0);
    },
    /** CoS の送信が、生成中の担当の回答に差し込まれた。 */
    onSteer: (chatId: string, sender: MessageSender | undefined) => {
      if (sender?.by !== "cos") return;
      restarted.delete(chatId);
      guard(() => {
        if (!owns()) return;
        const worker = workerOf(chatId);
        const question = worker && lastQuestion(chatId);
        if (worker && question && activeCosOf(db, worker.env) !== undefined)
          changeCosEvents(db, worker.env, (state) => {
            state.watching[chatId] = { questionId: question.id, approvals: [] };
          });
      });
    },
    /** 利用者が、最後の質問への回答を再生成した・質問を書き換えた。 */
    onRestart: (chatId: string) => {
      restarted.add(chatId);
    },
    /**
     * 回答の生成が終わった。次の予約を送る前に呼ぶ。イベントで始まった回答なら true を返す
     * （止まっても、利用者の予約は一時停止にしない）。
     */
    onRunnerFinish: (chatId: string, outcome: Outcome): boolean => {
      // 終了処理で止めた回答は、次の起動時に recover で扱う
      if (closing) return false;
      return (
        guard(() => {
          const reporting = listCosEventStates(db).find(
            ({ env, state }) =>
              cosChatId(env) === chatId && state.inflight !== null,
          );
          if (reporting !== undefined && owns()) {
            changeCosEvents(db, reporting.env, (state, tx) => {
              if (state.inflight !== null && outcome === "success")
                markReported(reporting.env, state.inflight, tx);
              else state.unfinished = state.inflight;
              state.inflight = null;
            });
            return true;
          }
          // 利用者が、自動の報告を再生成したとき
          const question = lastQuestion(chatId);
          if (senderOf(question?.parts ?? [])?.by === "event") {
            const env = listCosEventStates(db).find(
              (item) =>
                cosChatId(item.env) === chatId &&
                item.state.unfinished?.messageId === question?.id,
            )?.env;
            if (env !== undefined && outcome === "success")
              changeCosEvents(db, env, (state, tx) => {
                if (state.unfinished) markReported(env, state.unfinished, tx);
                state.unfinished = null;
              });
            return true;
          }
          finishWorker(chatId, outcome);
          return false;
        }) ?? false
      );
    },
    onPendingChange,
    poll,
    recover,
    begin: () => {
      const tick = () => {
        if (closing) return;
        guard(beat);
        poll();
      };
      const timer = setInterval(tick, POLL_MS);
      timer.unref();
      return () => {
        closing = true;
        clearInterval(timer);
      };
    },
  };
};

export type CosEvents = ReturnType<typeof createCosEvents>;
