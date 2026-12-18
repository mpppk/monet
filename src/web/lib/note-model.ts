import type { AgentId } from "../../db/schema.ts";

/** 入力欄で選び、まだ送信していないモデルを同じ会話から開いたノートでも使う。 */
const choices = new Map<string, { agent: AgentId; model: string }>();
export const registerNoteModel = (
  id: string,
  agent: AgentId,
  model: string,
) => {
  const choice = { agent, model };
  choices.set(id, choice);
  return () => {
    if (choices.get(id) === choice) choices.delete(id);
  };
};
export const noteModelFor = (id: string | undefined) =>
  id ? choices.get(id) : undefined;
