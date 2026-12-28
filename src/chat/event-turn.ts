import type { HookCallback, Options } from "@anthropic-ai/claude-agent-sdk";

/** monet が知らせた出来事で始まった回答（#1244）では、利用者の操作を待たない。 */
export const EVENT_TURN_NO_WAIT =
  "この回答は monet の自動の知らせで始まったため、承認や回答を待てません。読み取りと提案だけを行い、必要なことは回答で利用者に伝えてください。";

const WRITE_VERBS =
  "add|archive|create|delete|edit|remove|retry|run|send|snooze|start|update";
/** 変更・送信・実行をするツールの名前か（MCP サーバの名前は問わない）。 */
export const isWriteToolName = (name: string) =>
  new RegExp(`(?:^|[^a-z])(?:${WRITE_VERBS})_\\w+$`, "i").test(name);

/** 利用者が Claude Code に登録した `monet mcp` の、変更・送信・実行をするツール。 */
const EXTERNAL_MONET_WRITE = new RegExp(
  `^mcp__\\S*monet\\S*__(?:${WRITE_VERBS})_\\w+$`,
  "i",
);

/**
 * 自動の報告では、利用者が「常に許可」にしていても、`monet mcp` からの変更と送信を断る。
 * 許可済みのツールは canUseTool に届かないので、フックで止める。
 */
export const withEventTurnHooks = (
  hooks: Options["hooks"] | undefined,
): NonNullable<Options["hooks"]> => {
  const refuse: HookCallback = async (input) =>
    input.hook_event_name === "PreToolUse" &&
    EXTERNAL_MONET_WRITE.test(input.tool_name)
      ? {
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            permissionDecision: "deny",
            permissionDecisionReason: EVENT_TURN_NO_WAIT,
          },
        }
      : {};
  return {
    ...hooks,
    PreToolUse: [...(hooks?.PreToolUse ?? []), { hooks: [refuse] }],
  };
};
