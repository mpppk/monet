/**
 * 進捗の状態の変更の依頼（#372）。画面からの状態の変更を、タスク管理スレッドの AI に頼む。
 *
 * - 依頼すると、タスク管理スレッドの予約に入力（自然文の依頼と JSON）を積んで、すぐに送る。
 *   予約の id を依頼の id にするので、送った発話から依頼が分かる
 * - AI がツールで状態を依頼した値にしたら（経路は問わない）、依頼を完了（applied）にする
 * - 依頼を送ったターンが終わっても状態が変わっていなければ、失敗（failed）にする
 * - 送る前（予約の間）なら取り消せる
 * - タスク管理スレッドが無効・設定がオフなら、依頼にせず今までどおりすぐ変える
 */
import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import type { DatabaseError } from "../db/chat-repository.ts";
import type { Db } from "../db/index.ts";
import { createQueueRepository } from "../db/queue-repository.ts";
import type {
  TaskRow,
  TaskStatus,
  TaskStatusRequestRow,
} from "../db/schema.ts";
import type {
  TaskNotFoundError,
  TaskRepository,
} from "../db/task-repository.ts";
import {
  ACTIVE_STATUS_REQUEST_STATES,
  createTaskStatusRequestRepository,
  type TaskStatusRequestNotFoundError,
  TaskStatusRequestPendingError,
  type TaskStatusRequestRepository,
} from "../db/task-status-request-repository.ts";
import { isTaskStatus, TASK_STATUS_LABELS } from "../web/lib/task-status.ts";
import type {
  TaskEventSettings,
  TaskEventSource,
  TaskUpdateOrigin,
} from "./task-events.ts";
import { TASK_MANAGER_TOOL_NAMES } from "./tool-names.ts";

/** 取り消せない（もう送った・結果が出た）依頼。 */
export class TaskStatusRequestNotCancellableError extends ErrorFactory({
  name: "TaskStatusRequestNotCancellableError",
  message:
    "この依頼は取り消せません（タスク管理スレッドに送ったあとか、結果が出ています）。",
}) {}

/** 依頼の入力（Claude Code に渡す JSON）。 */
export type TaskStatusChangeRequest = {
  type: "task.status_change_requested";
  request_id: string;
  task: { id: string; name: string };
  from: TaskStatus;
  to: TaskStatus;
  reason: string;
  /** 依頼した日時（ISO 8601）。 */
  requested_at: string;
  source: TaskEventSource;
};

/** 依頼の目印。UserPromptSubmit フックやスキルはこの行やタグで見分けられる。 */
export const TASK_REQUEST_MARKER = "[monet:task-request]";

/**
 * 依頼を、Claude Code に送る入力にする。更新イベント（taskEventPrompt）と同じ形で、
 * スキルの指定があれば `/<スキル名>` で始める。
 */
export const taskStatusRequestPrompt = (
  request: TaskStatusChangeRequest,
  skill: string | null,
): string => {
  const from = TASK_STATUS_LABELS[request.from];
  const to = TASK_STATUS_LABELS[request.to];
  const reason = request.reason.trim();
  return [
    ...(skill === null ? [] : [`/${skill}`]),
    `${TASK_REQUEST_MARKER} monet からの依頼: タスク「${request.task.name}」の進捗状況を「${from}」から「${to}」に変更してください。${reason === "" ? "" : `理由：${reason.includes("\n") ? `\n${reason}` : reason}`}`,
    `状態は monet のタスクのツール（${TASK_MANAGER_TOOL_NAMES.updateTask}）で、task_id と status（${request.to}）を指定して変えてください。変更の前後に必要な処理があれば、あわせて行ってください。変えないと判断したときは、状態を変えずに理由を答えてください。`,
    "<monet-task-request>",
    JSON.stringify(request, null, 2),
    "</monet-task-request>",
  ].join("\n");
};

/** 依頼の結果（すぐ変えたか、依頼したか）。 */
export type StatusChangeOutcome =
  | { mode: "applied"; task: TaskRow }
  | { mode: "requested"; task: TaskRow; request: TaskStatusRequestRow };

export type StatusRequestError =
  | TaskNotFoundError
  | TaskStatusRequestPendingError
  | DatabaseError;

export const createTaskStatusRequests = (deps: {
  requests: TaskStatusRequestRepository;
  tasks: Pick<TaskRepository, "getTask" | "updateProgress">;
  settings: () => Result.Result<TaskEventSettings, unknown>;
  queue: {
    add: (input: {
      id: string;
      chatId: string;
      parts: unknown[];
    }) => Result.Result<unknown, unknown>;
    get: (id: string) => Result.Result<{ status: string }, unknown>;
    remove: (id: string) => Result.Result<unknown, unknown>;
  };
  /** その id の発話が会話にもう保存されているか（送ったか）。 */
  isSent: (chatId: string, id: string) => boolean;
  /** 予約を送る（すぐ送るため）。 */
  dispatch?: (chatId: string) => void;
  onError?: (error: unknown) => void;
  now?: () => Date;
  newId?: () => string;
}) => {
  const { requests } = deps;
  const now = deps.now ?? (() => new Date());
  const newId = deps.newId ?? (() => crypto.randomUUID());
  const onError =
    deps.onError ??
    ((error: unknown) =>
      console.warn("進捗の状態の変更の依頼を処理できませんでした:", error));

  /** 依頼に使うタスク管理スレッドと、呼び出すスキル。依頼にしないなら undefined。 */
  const delegation = () => {
    const settings = deps.settings();
    if (Result.isFailure(settings)) return undefined;
    const { enabled, chatId, skill, requestStatusChanges } = settings.value;
    return enabled && chatId !== null && requestStatusChanges
      ? { chatId, skill }
      : undefined;
  };

  /** 予約から送った依頼を「送信済み」にする。 */
  const markSent = (chatId: string) => {
    const queued = requests.listForChat(chatId, ["queued"]);
    if (Result.isFailure(queued)) {
      onError(queued.error);
      return;
    }
    for (const request of queued.value) {
      if (deps.isSent(chatId, request.id)) {
        requests.transition(request.id, ["queued"], "sent", now());
      }
    }
  };

  return {
    /** 依頼を使うか（タスク管理スレッドが有効で、設定がオン）。 */
    delegates: (): boolean => delegation() !== undefined,

    /**
     * 進捗の状態の変更を依頼する。依頼を使わない設定なら、すぐ変える。
     * 今の状態と同じなら、何もせずに今のタスクを返す。
     */
    request: (input: {
      taskId: string;
      status: TaskStatus;
      reason?: string | undefined;
      source: TaskEventSource;
    }): Result.Result<StatusChangeOutcome, StatusRequestError> =>
      Result.pipe(
        deps.tasks.getTask(input.taskId),
        Result.andThen(
          (task): Result.Result<StatusChangeOutcome, StatusRequestError> => {
            const target = delegation();
            if (target === undefined) {
              return Result.pipe(
                deps.tasks.updateProgress(
                  task.id,
                  { status: input.status },
                  { source: input.source },
                ),
                Result.map((saved) => ({
                  mode: "applied" as const,
                  task: saved,
                })),
              );
            }
            const active = requests.activeForTask(task.id);
            if (Result.isFailure(active)) return active;
            if (active.value !== undefined) {
              return Result.fail(new TaskStatusRequestPendingError());
            }
            if (task.status === input.status) {
              return Result.succeed({ mode: "applied" as const, task });
            }
            const requestedAt = now();
            const id = newId();
            const reason = (input.reason ?? "").trim();
            return Result.pipe(
              requests.create({
                id,
                taskId: task.id,
                fromStatus: task.status,
                toStatus: input.status,
                reason,
                chatId: target.chatId,
                now: requestedAt,
              }),
              Result.inspect((request) => {
                const prompt = taskStatusRequestPrompt(
                  {
                    type: "task.status_change_requested",
                    request_id: request.id,
                    task: { id: task.id, name: task.name },
                    from: task.status,
                    to: input.status,
                    reason,
                    requested_at: requestedAt.toISOString(),
                    source: input.source,
                  },
                  target.skill,
                );
                const added = deps.queue.add({
                  id: request.id,
                  chatId: target.chatId,
                  parts: [{ type: "text", text: prompt }],
                });
                if (Result.isFailure(added)) {
                  onError(added.error);
                  requests.transition(request.id, ["queued"], "failed", now());
                  return;
                }
                deps.dispatch?.(target.chatId);
              }),
              Result.andThen((request) =>
                Result.pipe(
                  requests.get(request.id),
                  Result.orElse(() => Result.succeed(request)),
                ),
              ),
              Result.map((request) => ({
                mode: "requested" as const,
                task,
                request,
              })),
            );
          },
        ),
      ),

    /** 送る前（予約の間）の依頼を取り消す。予約も消す。 */
    cancel: (
      requestId: string,
    ): Result.Result<
      TaskStatusRequestRow,
      | TaskStatusRequestNotFoundError
      | TaskStatusRequestNotCancellableError
      | DatabaseError
    > =>
      Result.pipe(
        requests.get(requestId),
        Result.andThen((request) => {
          if (request.state !== "queued") {
            return Result.fail(new TaskStatusRequestNotCancellableError());
          }
          // 送っている最中の予約は取り消さない
          const item = deps.queue.get(request.id);
          if (Result.isSuccess(item) && item.value.status === "sending") {
            return Result.fail(new TaskStatusRequestNotCancellableError());
          }
          return Result.pipe(
            requests.transition(request.id, ["queued"], "cancelled", now()),
            Result.andThen((cancelled) =>
              cancelled === undefined
                ? Result.fail(new TaskStatusRequestNotCancellableError())
                : Result.succeed(cancelled),
            ),
            Result.inspect(() => {
              deps.queue.remove(request.id);
            }),
          );
        }),
      ),

    /** 失敗の表示を閉じる。 */
    dismiss: (requestId: string) => requests.dismiss(requestId, now()),

    /** 画面に出す依頼（処理中か、閉じていない失敗）を、タスクごとに。 */
    shownByTask: (): Map<string, TaskStatusRequestRow> => {
      const shown = requests.listShown();
      if (Result.isFailure(shown)) {
        onError(shown.error);
        return new Map();
      }
      const byTask = new Map<string, TaskStatusRequestRow>();
      for (const request of shown.value) {
        if (!byTask.has(request.taskId)) byTask.set(request.taskId, request);
      }
      return byTask;
    },

    /**
     * 進捗の保存のたびに呼ぶ。依頼中（または失敗した）タスクの状態が依頼した値になったら、
     * 経路を問わず完了にする（利用者が「直接変更する」を選んだ場合も含む）。
     * 送る前の依頼が完了したら、予約を消す。失敗の表示は、状態がほかの値に変わったら閉じる。
     */
    onProgressSaved: (
      before: TaskRow,
      after: TaskRow,
      _origin?: TaskUpdateOrigin,
    ) => {
      if (before.status === after.status) return;
      const shown = requests.listShown();
      if (Result.isFailure(shown)) {
        onError(shown.error);
        return;
      }
      for (const request of shown.value) {
        if (request.taskId !== after.id) continue;
        if (request.toStatus === after.status) {
          const applied = requests.transition(
            request.id,
            ["queued", "sent", "failed"],
            "applied",
            now(),
          );
          if (
            request.state === "queued" &&
            Result.isSuccess(applied) &&
            applied.value !== undefined
          ) {
            deps.queue.remove(request.id);
          }
        } else if (request.state === "failed") {
          requests.dismiss(request.id, now());
        }
      }
    },

    /** タスク管理スレッドの生成が始まったとき。予約から送った依頼を「送信済み」にする。 */
    onRunnerStart: (chatId: string) => markSent(chatId),

    /**
     * タスク管理スレッドのターンが終わったとき。送った依頼のうち、状態が依頼した値に
     * なっていないものを失敗にする（回答がエラー・中断で終わったときも）。
     * 次の予約を送る前に呼ぶ（次の依頼を、このターンの結果で判定しないため）。
     */
    onRunnerFinish: (chatId: string) => {
      markSent(chatId);
      const sent = requests.listForChat(chatId, ["sent"]);
      if (Result.isFailure(sent)) {
        onError(sent.error);
        return;
      }
      for (const request of sent.value) {
        const task = deps.tasks.getTask(request.taskId);
        const applied =
          Result.isSuccess(task) && task.value.status === request.toStatus;
        requests.transition(
          request.id,
          ["sent"],
          applied ? "applied" : "failed",
          now(),
        );
      }
    },

    /**
     * サーバの起動時。前回の終了時に送ったままの依頼は、回答が途中で止まったので、
     * 状態が依頼した値になっていなければ失敗にする。
     */
    recover: () => {
      const queued = requests.listByState(["queued"]);
      if (Result.isSuccess(queued)) {
        for (const request of queued.value) {
          if (deps.isSent(request.chatId, request.id)) {
            requests.transition(request.id, ["queued"], "sent", now());
          }
        }
      }
      const sent = requests.listByState(["sent"]);
      if (Result.isFailure(sent)) {
        onError(sent.error);
        return;
      }
      for (const request of sent.value) {
        const task = deps.tasks.getTask(request.taskId);
        const applied =
          Result.isSuccess(task) && task.value.status === request.toStatus;
        requests.transition(
          request.id,
          ["sent"],
          applied ? "applied" : "failed",
          now(),
        );
      }
    },

    /**
     * タスク管理スレッドで、Claude がツールで変えようとしている状態が、送った依頼どおりか。
     * 依頼どおりなら、承認を求めずに変えさせる（利用者がすでに画面で頼んでいるため）。
     */
    isRequestedChange: (
      chatId: string,
      taskId: string,
      status: TaskStatus,
    ): boolean => {
      const active = requests.activeForTask(taskId);
      return (
        Result.isSuccess(active) &&
        active.value !== undefined &&
        ACTIVE_STATUS_REQUEST_STATES.includes(active.value.state) &&
        active.value.chatId === chatId &&
        active.value.toStatus === status
      );
    },
  };
};

export type TaskStatusRequests = ReturnType<typeof createTaskStatusRequests>;

/**
 * DB の上に依頼の処理を作る。タスクのリポジトリは進捗の保存でこの処理を呼ぶので、
 * 後から渡せるよう関数で受け取る。
 */
export const createTaskStatusRequestsForDb = (
  db: Db,
  options: {
    tasks: () => Pick<TaskRepository, "getTask" | "updateProgress">;
    settings: () => Result.Result<TaskEventSettings, unknown>;
    dispatch?: (chatId: string) => void;
  },
): TaskStatusRequests => {
  const queue = createQueueRepository(db);
  return createTaskStatusRequests({
    requests: createTaskStatusRequestRepository(db),
    tasks: {
      getTask: (id) => options.tasks().getTask(id),
      updateProgress: (...args) => options.tasks().updateProgress(...args),
    },
    settings: options.settings,
    queue,
    isSent: (chatId, id) => {
      const sent = queue.isSent(chatId, id);
      return Result.isSuccess(sent) && sent.value;
    },
    ...(options.dispatch === undefined ? {} : { dispatch: options.dispatch }),
  });
};

/**
 * 承認の自動許可（#372）。タスク管理スレッドで、Claude が送った依頼どおりに状態を変える
 * update_task は、承認を求めない（利用者がすでに画面で頼んでいるため）。進捗メモを一緒に書くのも許す。
 * それ以外の変更（ゴール・ほかの状態・ほかのタスク）は承認を求める。
 */
export const allowRequestedStatusChange =
  (requests: () => TaskStatusRequests | undefined) =>
  (chatId: string, toolName: string, input: Record<string, unknown>) => {
    if (toolName !== TASK_MANAGER_TOOL_NAMES.updateTask) return false;
    const { task_id: taskId, status, progress_note: note, ...rest } = input;
    if (typeof taskId !== "string" || typeof status !== "string") return false;
    // 進捗メモの記録は、状態の変更に添える処理として一緒に許す（ゴールなどほかの項目は承認を求める）
    if (note !== undefined && typeof note !== "string") return false;
    if (Object.values(rest).some((value) => value !== undefined)) return false;
    return (
      isTaskStatus(status) &&
      (requests()?.isRequestedChange(chatId, taskId.trim(), status) ?? false)
    );
  };
