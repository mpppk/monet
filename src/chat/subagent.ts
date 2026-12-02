import type {
  SDKMessage,
  SDKTaskNotificationMessage,
  SDKTaskProgressMessage,
  SDKTaskStartedMessage,
} from "@anthropic-ai/claude-agent-sdk";

export type SubagentStatus = "running" | "completed" | "failed" | "stopped";

/**
 * 回答の「作業の経過」に表示するサブエージェント 1 回の実行状態（#416）。
 * UIMessage の `data-subagent` パートの data にそのまま入れ、SQLite にも保存する。
 */
export type SubagentData = {
  /** 1 回の実行を一意に識別する ID（`data-subagent` パートの id にも使う）。 */
  id: string;
  /** Agent SDK の task_id。 */
  taskId: string;
  /** Agent SDK の run_id（同じサブエージェントを再開したときは新しい値になる）。 */
  runId?: string;
  /** 起動元の tool_use_id。 */
  toolUseId?: string;
  /** 担当内容。 */
  description: string;
  /** サブエージェントの名前・種別（取得できたときだけ）。 */
  agentName?: string;
  /** 実行状態。 */
  status: SubagentStatus;
  /** 最新の進捗要約または終了時の要約（取得できたときだけ）。 */
  summary?: string;
  /** 最後に使ったツール名（進捗で取得できたときだけ）。 */
  lastToolName?: string;
};

export type SubagentSdkEvent =
  | SDKTaskStartedMessage
  | SDKTaskProgressMessage
  | SDKTaskNotificationMessage;

export const isSubagentSdkEvent = (
  message: SDKMessage,
): message is SubagentSdkEvent =>
  message.type === "system" &&
  (message.subtype === "task_started" ||
    message.subtype === "task_progress" ||
    message.subtype === "task_notification");

const isTerminal = (status: SubagentStatus): boolean => status !== "running";

const nonEmpty = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
};

/**
 * 1 ターン内のサブエージェント開始・進捗・終了イベントを追跡し、
 * 並行実行や同じサブエージェントの再開を混同せずに最新の `SubagentData` を返す（#416）。
 */
export class SubagentTracker {
  private readonly entries = new Map<string, SubagentData>();
  /** task_id ごとに確認した最新の run_id（文字列比較で古いフレームを捨てる）。 */
  private readonly latestRunId = new Map<string, string>();
  /** run_id・tool_use_id が無い場合の task_id ごとの起動回数。 */
  private readonly runSeq = new Map<string, number>();
  /** task_id ごとに現在進行中の（最後に起動した）実行 ID。 */
  private readonly activeKeyByTask = new Map<string, string>();
  /** サブエージェント以外（local_bash など）として無視する実行キー。 */
  private readonly ignoredKeys = new Set<string>();

  apply(event: SubagentSdkEvent): SubagentData | undefined {
    const taskId = event.task_id;
    const runId = nonEmpty(event.run_id);
    const toolUseId = nonEmpty(event.tool_use_id);

    // 同じ task_id でより新しい run_id をすでに受け取っているなら、古い実行の遅延イベントは捨てる
    if (runId !== undefined) {
      const latest = this.latestRunId.get(taskId);
      if (latest !== undefined && runId < latest) {
        return undefined;
      }
      if (latest === undefined || runId > latest) {
        this.latestRunId.set(taskId, runId);
      }
    }

    if (event.subtype === "task_started") {
      const key = this.keyForStart(taskId, runId, toolUseId);
      // local_bash はサブエージェントではなくシェル実行なので除外する
      if (event.task_type === "local_bash") {
        this.ignoredKeys.add(key);
        return undefined;
      }
      const description = nonEmpty(event.description) ?? "サブエージェント";
      const agentName = nonEmpty(event.subagent_type);
      const next: SubagentData = {
        id: key,
        taskId,
        ...(runId === undefined ? {} : { runId }),
        ...(toolUseId === undefined ? {} : { toolUseId }),
        description,
        ...(agentName === undefined ? {} : { agentName }),
        status: "running",
      };
      this.entries.set(key, next);
      this.activeKeyByTask.set(taskId, key);
      return next;
    }

    const key = this.keyForUpdate(taskId, runId, toolUseId);
    if (this.ignoredKeys.has(key)) {
      return undefined;
    }

    const existing = this.entries.get(key);

    if (event.subtype === "task_progress") {
      // すでに終了した実行へ遅れて届いた進捗で状態を戻さない
      if (existing !== undefined && isTerminal(existing.status)) {
        return undefined;
      }
      const description =
        nonEmpty(event.description) ??
        existing?.description ??
        "サブエージェント";
      const agentName = nonEmpty(event.subagent_type) ?? existing?.agentName;
      const summary = nonEmpty(event.summary) ?? existing?.summary;
      const lastToolName =
        nonEmpty(event.last_tool_name) ?? existing?.lastToolName;
      const next: SubagentData = {
        id: key,
        taskId,
        ...(runId !== undefined
          ? { runId }
          : existing?.runId === undefined
            ? {}
            : { runId: existing.runId }),
        ...(toolUseId !== undefined
          ? { toolUseId }
          : existing?.toolUseId === undefined
            ? {}
            : { toolUseId: existing.toolUseId }),
        description,
        ...(agentName === undefined ? {} : { agentName }),
        status: "running",
        ...(summary === undefined ? {} : { summary }),
        ...(lastToolName === undefined ? {} : { lastToolName }),
      };
      this.entries.set(key, next);
      this.activeKeyByTask.set(taskId, key);
      return next;
    }

    // task_notification（completed / failed / stopped）
    // run_id も tool_use_id も無い古い完了イベントが、すでに再開済みの実行を上書きしないようにする
    if (
      runId === undefined &&
      toolUseId === undefined &&
      existing !== undefined &&
      isTerminal(existing.status)
    ) {
      return undefined;
    }
    const summary = nonEmpty(event.summary) ?? existing?.summary;
    const description = existing?.description ?? summary ?? "サブエージェント";
    const next: SubagentData = {
      id: key,
      taskId,
      ...(runId !== undefined
        ? { runId }
        : existing?.runId === undefined
          ? {}
          : { runId: existing.runId }),
      ...(toolUseId !== undefined
        ? { toolUseId }
        : existing?.toolUseId === undefined
          ? {}
          : { toolUseId: existing.toolUseId }),
      description,
      ...(existing?.agentName === undefined
        ? {}
        : { agentName: existing.agentName }),
      status: event.status,
      ...(summary === undefined ? {} : { summary }),
      ...(existing?.lastToolName === undefined
        ? {}
        : { lastToolName: existing.lastToolName }),
    };
    this.entries.set(key, next);
    return next;
  }

  private keyForStart(
    taskId: string,
    runId: string | undefined,
    toolUseId: string | undefined,
  ): string {
    if (runId !== undefined) return `${taskId}:run:${runId}`;
    if (toolUseId !== undefined) return `${taskId}:tool:${toolUseId}`;
    const seq = (this.runSeq.get(taskId) ?? 0) + 1;
    this.runSeq.set(taskId, seq);
    return `${taskId}#${seq}`;
  }

  private keyForUpdate(
    taskId: string,
    runId: string | undefined,
    toolUseId: string | undefined,
  ): string {
    if (runId !== undefined) return `${taskId}:run:${runId}`;
    if (toolUseId !== undefined) return `${taskId}:tool:${toolUseId}`;
    const active = this.activeKeyByTask.get(taskId);
    if (active !== undefined) return active;
    const seq = this.runSeq.get(taskId) ?? 1;
    this.runSeq.set(taskId, seq);
    return `${taskId}#${seq}`;
  }
}
