import { query } from "@anthropic-ai/claude-agent-sdk";
import { Result } from "@praha/byethrow";
import type { GoalRunRepository } from "../db/goal-run-repository.ts";

export type GoalClearContext = {
  chatId: string;
  sessionId: string;
  cwd: string;
  model: string;
  signal: AbortSignal;
};

/** /goal clear は CLI 内で完結し、SDK の result にだけ確認が届く。 */
export const createClaudeGoalClearCommand =
  (pathToClaudeCodeExecutable?: string) =>
  async ({
    cwd,
    model,
    sessionId,
    signal,
  }: GoalClearContext): Promise<string> => {
    const abortController = new AbortController();
    const stop = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
    const abort = () => abortController.abort(stop.reason);
    stop.throwIfAborted();
    stop.addEventListener("abort", abort, { once: true });
    try {
      for await (const message of query({
        prompt: "/goal clear",
        options: {
          cwd,
          ...(model === "default" ? {} : { model }),
          ...(pathToClaudeCodeExecutable === undefined
            ? {}
            : { pathToClaudeCodeExecutable }),
          resume: sessionId,
          abortController,
          tools: [],
          settingSources: [],
          persistSession: true,
          maxTurns: 1,
        },
      })) {
        if (
          message.type === "result" &&
          message.subtype === "success" &&
          message.session_id === sessionId
        )
          return message.result;
      }
      return "";
    } finally {
      stop.removeEventListener("abort", abort);
    }
  };

/** Claude Code のセッションを再開するとき、停止したタスクのゴールだけを先に解除する（#584）。 */
export const createStoppedGoalClearer =
  ({
    runs,
    clear,
  }: {
    runs: Pick<GoalRunRepository, "latestForChat" | "recordClearedSession">;
    clear: (context: GoalClearContext) => Promise<string>;
  }) =>
  async (context: GoalClearContext) => {
    const found = runs.latestForChat(context.chatId);
    if (Result.isFailure(found)) throw found.error;
    const run = found.value;
    if (run?.state !== "stopped" || run.clearedSessionId === context.sessionId)
      return;

    const output = (await clear(context)).trim();
    if (
      !output.startsWith("Goal cleared:") &&
      !output.startsWith("No goal set")
    ) {
      throw new Error("Claude Code のゴールの解除を確認できませんでした。");
    }
    const saved = runs.recordClearedSession(run.id, context.sessionId);
    if (Result.isFailure(saved)) throw saved.error;
  };
