/** Monet の回答に対応する、Codex の完了済みターン。 */
export type CodexTurnAnchor = { threadId: string; turnId: string };

export const codexTurnAnchorOf = (
  value: unknown,
): CodexTurnAnchor | undefined => {
  if (value === null || typeof value !== "object") return undefined;
  const { threadId, turnId } = value as Partial<CodexTurnAnchor>;
  return typeof threadId === "string" &&
    threadId !== "" &&
    typeof turnId === "string" &&
    turnId !== ""
    ? { threadId, turnId }
    : undefined;
};
