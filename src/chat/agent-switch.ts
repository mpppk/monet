import type { AgentId, ChatRow, MessageRow } from "../db/schema.ts";

import { isFastModeAgent } from "./fast-mode.ts";

export const AGENT_SWITCH_PART = "data-agent-switch";

export type AgentSwitchData = {
  from: Pick<
    ChatRow,
    "agent" | "model" | "effort" | "sessionId" | "forkSessionId"
  > & {
    fastMode?: boolean;
  };
  to: AgentId;
};

export const agentSwitchIn = (message: {
  role: string;
  parts: readonly unknown[];
}): AgentSwitchData | undefined => {
  if (message.role !== "assistant") return undefined;
  const part = message.parts.find(
    (part): part is { type: typeof AGENT_SWITCH_PART; data: AgentSwitchData } =>
      typeof part === "object" &&
      part !== null &&
      "type" in part &&
      part.type === AGENT_SWITCH_PART,
  );
  return part?.data;
};

/** 切り替える前の回答から分岐・再生成するときは、その時点の AI とセッションを使う。 */
export const chatAtMessage = (
  chat: ChatRow,
  messages: readonly MessageRow[],
  seq: number,
): { chat: ChatRow; history: readonly MessageRow[] } => {
  for (const [index, message] of messages.entries()) {
    if (message.seq <= seq) continue;
    const change = agentSwitchIn(message);
    if (change !== undefined) {
      return {
        chat: {
          ...chat,
          ...change.from,
          fastMode:
            isFastModeAgent(change.from.agent) && change.from.fastMode === true,
        },
        history: messages.slice(0, index),
      };
    }
  }
  return { chat, history: messages };
};
