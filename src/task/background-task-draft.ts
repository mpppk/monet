/**
 * URL からのタスク項目のバックグラウンド自動入力（#465）。
 *
 * 「新しいタスク」ダイアログでタイトル欄に URL を入れて「作成」を押したとき、
 * 先に元の URL を関連リンクに持つタスクを保存してダイアログを閉じ、リンク先の読み取りと
 * 項目（タイトル・説明・ゴール・関連リンク・環境）の提案をバックグラウンドで続けて反映する。
 *
 * - 作成時に指定した項目・生成中に手動で編集した項目は上書きしない
 * - 元の URL と手動で追加した関連リンクは保持する
 * - 失敗しても作成済みタスクと元の URL を残し、同じタスクに対して再試行できる
 * - 「タスク作成時に作業を開始」がオンなら、環境とゴールを反映したあとで 1 回だけゴールを実行する
 */
import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import type {
  TaskNotFoundError,
  TaskRepository,
} from "../db/task-repository.ts";
import type { GoalRuns } from "./goal-runs.ts";
import { MAX_TASK_NAME_LENGTH } from "./inputs.ts";
import type { TaskDrafter } from "./task-draft.ts";

/** タスクのバックグラウンド自動入力の状態（実行中か失敗。完了したら undefined）。 */
export type TaskUrlDraftStatus =
  | { status: "running"; url: string }
  | { status: "failed"; url: string; reason: string };

/** 再試行できる URL が無いとき。 */
export class TaskUrlDraftRetryUnavailableError extends ErrorFactory({
  name: "TaskUrlDraftRetryUnavailableError",
  message: (fields) => fields.reason,
  fields: ErrorFactory.fields<{ reason: string }>(),
}) {}

/** 自動入力の起点となるタスクの初期値（手動編集された項目を見分けるため）。 */
export type TaskDraftBaseline = {
  name: string;
  description: string;
  goal: string;
  environmentId: string | null;
};

/** 作成時点で利用者が指定済みだった項目（上書きしない）。 */
export type TaskDraftLockedFields = {
  description: boolean;
  goal: boolean;
  environment: boolean;
};

type Entry = {
  url: string;
  status: "running" | "failed";
  reason?: string | undefined;
  baseline: TaskDraftBaseline;
  locked: TaskDraftLockedFields;
  goalStarted: boolean;
};

const clipTaskName = (value: string): string => {
  const trimmed = value.trim();
  const chars = [...trimmed];
  return chars.length <= MAX_TASK_NAME_LENGTH
    ? trimmed
    : `${chars.slice(0, MAX_TASK_NAME_LENGTH - 1).join("")}…`;
};

/** URL から作成直後の仮のタスク名を作る（100 文字以内に収める）。 */
export const initialTaskNameFromUrl = (url: string): string =>
  clipTaskName(url);

export const createBackgroundTaskDraftService = (deps: {
  tasks: Pick<
    TaskRepository,
    | "getTask"
    | "renameTask"
    | "updateDescription"
    | "updateProgress"
    | "setEnvironment"
    | "listLinks"
    | "createLink"
  >;
  draftTask: TaskDrafter | undefined;
  goalRuns?: Pick<GoalRuns, "start"> | undefined;
  startGoalOnCreate?: (() => boolean) | undefined;
  onTaskUpdated?: ((taskId: string) => void) | undefined;
  onUnlabeledLink?:
    | ((link: { id: string; taskId: string; url: string }) => void)
    | undefined;
  onError?: ((error: unknown) => void) | undefined;
}) => {
  const onError =
    deps.onError ??
    ((error: unknown) =>
      console.warn("URL からのタスク自動入力に失敗しました:", error));
  const entries = new Map<string, Entry>();
  const running = new Map<string, Promise<void>>();

  const failEntry = (taskId: string, entry: Entry, reason: string) => {
    const exists = deps.tasks.getTask(taskId);
    if (Result.isFailure(exists)) {
      entries.delete(taskId);
      return;
    }
    entries.set(taskId, { ...entry, status: "failed", reason });
  };

  const execute = async (taskId: string, entry: Entry) => {
    if (deps.draftTask === undefined) {
      failEntry(taskId, entry, "下書きを作る機能が使えません。");
      return;
    }
    let result: Awaited<ReturnType<TaskDrafter>>;
    try {
      result = await deps.draftTask(entry.url);
    } catch (error) {
      onError(error);
      failEntry(
        taskId,
        entry,
        error instanceof Error ? error.message : String(error),
      );
      return;
    }
    if (Result.isFailure(result)) {
      failEntry(taskId, entry, result.error.reason);
      return;
    }

    const currentResult = deps.tasks.getTask(taskId);
    if (Result.isFailure(currentResult)) {
      entries.delete(taskId);
      return;
    }
    const current = currentResult.value;
    const draft = result.value;

    // 作成時に指定した項目や、生成中に手動で編集された項目は上書きしない
    const nextName = clipTaskName(draft.title);
    if (current.name === entry.baseline.name && nextName !== "") {
      const renamed = deps.tasks.renameTask(taskId, nextName);
      if (Result.isFailure(renamed)) onError(renamed.error);
    }
    const nextDescription = draft.description.trim();
    if (
      !entry.locked.description &&
      current.description === entry.baseline.description &&
      nextDescription !== ""
    ) {
      const updated = deps.tasks.updateDescription(taskId, nextDescription, {
        source: "auto",
      });
      if (Result.isFailure(updated)) onError(updated.error);
    }
    const nextGoal = draft.goal.trim();
    if (
      !entry.locked.goal &&
      current.nextAction === entry.baseline.goal &&
      nextGoal !== ""
    ) {
      const updated = deps.tasks.updateProgress(
        taskId,
        { nextAction: nextGoal },
        { source: "auto" },
      );
      if (Result.isFailure(updated)) onError(updated.error);
    }
    if (
      !entry.locked.environment &&
      current.environmentId === entry.baseline.environmentId &&
      draft.environmentId !== null &&
      draft.environmentId !== current.environmentId
    ) {
      const moved = deps.tasks.setEnvironment(taskId, draft.environmentId);
      if (Result.isFailure(moved)) onError(moved.error);
    }

    // 元の URL や手動で追加した関連リンクは残し、未登録の候補リンクだけを足す
    const existingLinks = deps.tasks.listLinks(taskId);
    const knownUrls = new Set(
      Result.isSuccess(existingLinks)
        ? existingLinks.value.map((link) => link.url)
        : [entry.url],
    );
    for (const candidate of draft.links) {
      if (knownUrls.has(candidate.url)) continue;
      knownUrls.add(candidate.url);
      const created = deps.tasks.createLink({
        taskId,
        url: candidate.url,
        label: candidate.label,
      });
      if (Result.isSuccess(created) && created.value.label === null) {
        deps.onUnlabeledLink?.(created.value);
      }
    }

    deps.onTaskUpdated?.(taskId);

    // 「タスク作成時に作業を開始」がオンなら、環境とゴールを反映したあとで 1 回だけ実行する
    if (
      !entry.goalStarted &&
      deps.goalRuns !== undefined &&
      deps.startGoalOnCreate?.() === true
    ) {
      const latest = deps.tasks.getTask(taskId);
      if (Result.isSuccess(latest) && latest.value.nextAction.trim() !== "") {
        entry.goalStarted = true;
        const started = deps.goalRuns.start(taskId);
        if (Result.isFailure(started)) onError(started.error);
      }
    }

    entries.delete(taskId);
  };

  const launch = (taskId: string, entry: Entry) => {
    entries.set(taskId, entry);
    const job = execute(taskId, entry).finally(() => {
      if (running.get(taskId) === job) running.delete(taskId);
    });
    running.set(taskId, job);
  };

  return {
    /** 作成済みタスクに対して、URL からの自動入力をバックグラウンドで始める。 */
    start: (input: {
      taskId: string;
      url: string;
      baseline: TaskDraftBaseline;
      locked: TaskDraftLockedFields;
      goalStarted: boolean;
    }) => {
      if (running.has(input.taskId)) return;
      launch(input.taskId, {
        url: input.url,
        status: "running",
        baseline: input.baseline,
        locked: input.locked,
        goalStarted: input.goalStarted,
      });
    },

    /** 失敗した自動入力を同じタスクに対して再試行する（新しいタスクは作らない）。 */
    retry: (
      taskId: string,
    ): Result.Result<
      TaskUrlDraftStatus,
      TaskNotFoundError | TaskUrlDraftRetryUnavailableError
    > => {
      const existingTask = deps.tasks.getTask(taskId);
      if (Result.isFailure(existingTask)) {
        return Result.fail(existingTask.error as TaskNotFoundError);
      }
      const current = entries.get(taskId);
      if (current?.status === "running") {
        return Result.succeed({ status: "running", url: current.url });
      }
      if (current !== undefined) {
        const next: Entry = {
          ...current,
          status: "running",
          reason: undefined,
        };
        launch(taskId, next);
        return Result.succeed({ status: "running", url: next.url });
      }
      // サーバ再起動後などで履歴が無い場合も、関連リンクに URL があればそれを使って再試行できる
      const links = deps.tasks.listLinks(taskId);
      const fallbackUrl = Result.isSuccess(links)
        ? links.value[0]?.url
        : undefined;
      if (fallbackUrl === undefined) {
        return Result.fail(
          new TaskUrlDraftRetryUnavailableError({
            reason: "再試行できる URL が見つかりません。",
          }),
        );
      }
      const task = existingTask.value;
      const next: Entry = {
        url: fallbackUrl,
        status: "running",
        baseline: {
          name: task.name,
          description: task.description,
          goal: task.nextAction,
          environmentId: task.environmentId,
        },
        locked: {
          description: task.description.trim() !== "",
          goal: task.nextAction.trim() !== "",
          environment: false,
        },
        goalStarted: false,
      };
      launch(taskId, next);
      return Result.succeed({ status: "running", url: next.url });
    },

    /** タスクの現在の自動入力の状態。完了済み・対象外は undefined。 */
    statusOf: (taskId: string): TaskUrlDraftStatus | undefined => {
      const entry = entries.get(taskId);
      if (entry === undefined) return undefined;
      return entry.status === "running"
        ? { status: "running", url: entry.url }
        : {
            status: "failed",
            url: entry.url,
            reason: entry.reason ?? "リンク先を読み取れませんでした。",
          };
    },

    /** 実行中の処理を待つ（テスト用）。 */
    settled: async () => {
      await Promise.all(running.values());
    },
  };
};

export type BackgroundTaskDraftService = ReturnType<
  typeof createBackgroundTaskDraftService
>;
