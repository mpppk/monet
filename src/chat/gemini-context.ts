/** 本文だけを取り出す。引用・画像・ツール結果・思考などは外部に渡さない。 */
export const geminiTurns = (
  messages: readonly { role: string; parts: unknown }[],
) =>
  messages.flatMap(({ role, parts }) => {
    if ((role !== "user" && role !== "assistant") || !Array.isArray(parts))
      return [];
    const text = parts
      .flatMap((part) =>
        part?.type === "text" && typeof part.text === "string"
          ? [part.text]
          : [],
      )
      .join("\n\n");
    return text.trim() ? [{ role, text }] : [];
  });

export const geminiHistory = (messages: Parameters<typeof geminiTurns>[0]) =>
  geminiTurns(messages)
    .map(
      ({ role, text }) => `## ${role === "user" ? "質問" : "回答"}\n\n${text}`,
    )
    .join("\n\n");
