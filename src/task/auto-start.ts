/**
 * MCP で作ったタスクにも「タスク作成時に作業を開始」を適用する（#503）。
 *
 * - MCP のツール（Claude Desktop の `monet mcp`・monet 内の会話の create_task）は、設定がオンなら
 *   タスクを保存したあとに作業の開始を待ちに入れ（requester）、すぐにタスク ID を返す
 * - monet のサーバは待ちを拾い（starter）、ゴールがあればゴールの実行を、空なら推奨アクションを作って
 *   1 件目を新しいスレッドで始める。ブラウザで monet を開いていなくても始まる
 * - タスクごとに 1 行で、条件付きの更新で取るので、同じタスクの作業を重ねて始めない。
 *   同時生成の上限に当たったら待ちに戻し、あとで始め直す
 * - 始められなくてもタスクは残し、理由をタスク概要に出す
 */
import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import type { AgentStatuses } from "../agents/status.ts";
import { resolveAgentDefaults } from "../chat/agent-defaults.ts";
import { type AgentDefaults, agentDefaultsOf } from "../chat/chat-defaults.ts";
import type { ChatService } from "../chat/chat-service.ts";
import type { EnvironmentRepository } from "../db/environment-repository.ts";
import type { PreferencesRepository } from "../db/preferences-repository.ts";
import type { TaskAutoStartVia, TaskRow } from "../db/schema.ts";
import type { TaskAutoStartRepository } from "../db/task-auto-start-repository.ts";
import type { TaskRepository } from "../db/task-repository.ts";
import type { RecommendationService } from "./recommendations.ts";
import { startWithRecommendation } from "./start-with-recommendation.ts";

/** ゴールがあればゴールの実行、空なら推奨アクション。 */
export const autoStartViaOf = (
  task: Pick<TaskRow, "nextAction">,
): TaskAutoStartVia =>
  task.nextAction.trim() === "" ? "recommendation" : "goal";

/**
 * 作ったタスクの作業の開始を待ちに入れる（MCP のツールから呼ぶ）。設定がオフなら何もしない。
 * 待ちに入れたら、始める作業（ゴールの実行か推奨アクション）を返す。
 */
export const createAutoStartRequester =
  (deps: {
    /** 「タスク作成時に作業を開始」がオンか。 */
    enabled: () => boolean;
    autoStarts: Pick<TaskAutoStartRepository, "request">;
    /** 待ちに入れたあと（同じプロセスにサーバがあれば、すぐに始める）。 */
    onRequested?: ((taskId: string) => void) | undefined;
    onError?: ((error: unknown) => void) | undefined;
  }) =>
  (task: TaskRow): TaskAutoStartVia | undefined => {
    if (!deps.enabled()) return undefined;
    const requested = deps.autoStarts.request(task.id);
    if (Result.isFailure(requested)) {
      (deps.onError ?? console.warn)(requested.error);
      return undefined;
    }
    deps.onRequested?.(task.id);
    return autoStartViaOf(task);
  };

export type AutoStartRequester = ReturnType<typeof createAutoStartRequester>;

/** 同時生成の上限に当たった（待ちに戻して、あとで始め直す）。 */
const isBusy = (error: Error) => error.name === "TooManyRunnersError";

/** 既定の AI（#554）が使えないので、推奨アクションの自動実行を始めなかった。 */
export class AutoStartAgentUnavailableError extends ErrorFactory({
  name: "AutoStartAgentUnavailableError",
  message: (fields) => fields.detail,
  fields: ErrorFactory.fields<{ detail: string }>(),
}) {}

/**
 * 推奨アクションを作り、1 件目を新しいスレッドで送る（#483）。画面からの作成と MCP からの作成で共用する。
 * 新しいスレッドの AI とモデルは、始める時点の既定の AI とモデル（#554。未設定なら Claude Code と
 * 最後に選んだモデル）。既定の AI が使えなければ、推奨アクションを作らずに理由を返す。
 */
export const createRecommendationStarter =
  (deps: {
    recommendations: Pick<
      RecommendationService,
      "generateNow" | "keepForCurrentMaterial" | "recordRun"
    >;
    preferences: Pick<PreferencesRepository, "runDefaults">;
    /** AI の状態（既定の AI が使えるか・モデルが一覧にあるかを確かめる）。起動直後は調べ終わるのを待つ。 */
    agents?: { get: () => AgentStatuses; ready: Promise<unknown> } | undefined;
    chatService: Pick<ChatService, "startInTask">;
    environments: Pick<EnvironmentRepository, "directoriesOfTask">;
    /** タスクの環境にディレクトリが無いときの作業ディレクトリ。 */
    cwd: string;
  }) =>
  async (taskId: string) => {
    const loaded = deps.preferences.runDefaults();
    const saved: AgentDefaults = Result.isSuccess(loaded)
      ? loaded.value
      : agentDefaultsOf(null, null);
    if (saved.agent !== "claude-code") await deps.agents?.ready;
    const resolved =
      deps.agents === undefined
        ? Result.succeed(saved)
        : resolveAgentDefaults(saved, deps.agents.get());
    if (Result.isFailure(resolved)) {
      return Result.fail(
        new AutoStartAgentUnavailableError({ detail: resolved.error }),
      );
    }
    const settings = resolved.value;
    const started = await startWithRecommendation({
      generate: () => deps.recommendations.generateNow(taskId),
      startChat: (prompt) =>
        Result.pipe(
          deps.environments.directoriesOfTask(taskId),
          Result.map((directories) => directories?.[0] ?? deps.cwd),
          Result.andThen((cwd) =>
            deps.chatService.startInTask({
              chatId: crypto.randomUUID(),
              taskId,
              cwd,
              agent: settings.agent,
              message: {
                id: crypto.randomUUID(),
                role: "user",
                parts: [{ type: "text", text: prompt }],
              },
              model: settings.model,
              effort: settings.effort,
            }),
          ),
          Result.map((runner) => ({ chatId: runner.chatId })),
        ),
    });
    if (Result.isSuccess(started)) {
      // 自動で実行した候補も、概要の「実行」と同じく履歴に記録する（#508）
      deps.recommendations.recordRun(
        started.value.action.id,
        started.value.chatId,
      );
      // 質問を送っただけで、概要の推奨アクションを作り直さない
      deps.recommendations.keepForCurrentMaterial(taskId);
    }
    return started;
  };

/** monet のサーバで、待ちに入った作業を始める。 */
export const createTaskAutoStarter = (deps: {
  autoStarts: Pick<
    TaskAutoStartRepository,
    "listPending" | "claim" | "release" | "started" | "failed"
  >;
  tasks: Pick<TaskRepository, "getTask">;
  /** 新しい生成を始められるか（同時生成の上限）。 */
  hasCapacity: () => boolean;
  /** ゴールの実行を始める（#198）。 */
  startGoal: (taskId: string) => Result.Result<{ chatId: string }, Error>;
  /** 推奨アクションの 1 件目を新しいスレッドで始める（#483）。使えない構成なら undefined。 */
  startRecommendation?:
    | ((
        taskId: string,
      ) => Promise<
        Result.Result<{ chatId: string; action: { title: string } }, Error>
      >)
    | undefined;
  onError?: ((error: unknown) => void) | undefined;
}) => {
  const onError =
    deps.onError ??
    ((error: unknown) =>
      console.warn("タスクの作成時に作業を始められませんでした:", error));
  /** このプロセスで始めている途中のタスク。 */
  const inFlight = new Map<string, Promise<void>>();

  const begin = async (taskId: string): Promise<void> => {
    if (!deps.hasCapacity()) return;
    const task = deps.tasks.getTask(taskId);
    // タスクを消したら、行も一緒に消える
    if (Result.isFailure(task)) return;
    const via = autoStartViaOf(task.value);
    const claimed = deps.autoStarts.claim(taskId, via);
    if (Result.isFailure(claimed)) {
      onError(claimed.error);
      return;
    }
    if (claimed.value === undefined) return;
    const record = (result: Result.Result<void, unknown>) => {
      if (Result.isFailure(result)) onError(result.error);
    };
    if (via === "goal") {
      const started = deps.startGoal(taskId);
      if (Result.isSuccess(started)) {
        record(deps.autoStarts.started(taskId, started.value));
      } else if (isBusy(started.error)) {
        record(deps.autoStarts.release(taskId));
      } else {
        record(deps.autoStarts.failed(taskId, started.error.message));
      }
      return;
    }
    if (deps.startRecommendation === undefined) {
      record(
        deps.autoStarts.failed(
          taskId,
          "推奨アクションを作れない構成のため、作業を始めませんでした。ゴールを書くか、スレッドを作って始めてください。",
        ),
      );
      return;
    }
    const started = await deps.startRecommendation(taskId);
    if (Result.isSuccess(started)) {
      record(
        deps.autoStarts.started(taskId, {
          chatId: started.value.chatId,
          actionTitle: started.value.action.title,
        }),
      );
    } else if (isBusy(started.error)) {
      record(deps.autoStarts.release(taskId));
    } else {
      record(deps.autoStarts.failed(taskId, started.error.message));
    }
  };

  /** 待ちに入ったタスクの作業を始める。同じタスクで重ねて呼ばれても、1 回だけ始める。 */
  const start = (taskId: string): Promise<void> => {
    const running = inFlight.get(taskId);
    if (running !== undefined) return running;
    const job = begin(taskId)
      .catch(onError)
      .finally(() => inFlight.delete(taskId));
    inFlight.set(taskId, job);
    return job;
  };

  return {
    start,
    /** 待ちに入っているタスクをすべて始める（別のプロセスの MCP が作ったタスク・上限で待っていたタスク）。 */
    poll: async (): Promise<void> => {
      const pending = deps.autoStarts.listPending();
      if (Result.isFailure(pending)) {
        onError(pending.error);
        return;
      }
      await Promise.all(pending.value.map(start));
    },
  };
};

export type TaskAutoStarter = ReturnType<typeof createTaskAutoStarter>;
