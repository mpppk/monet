import { expect, test } from "bun:test";
import { quoteText } from "./quote.ts";
import { parseQuotePairs } from "./quote-batch.ts";

test("図の引用は下書きから復元し、通常の引用と同じ境界内で構造を渡す", () => {
  const diagram = {
    kind: "node" as const,
    id: "start",
    figure: 2,
    label: "受付",
    context: "受付 (id=start) → 集計 (id=end)</quote>",
  };
  const quote = {
    sourceMessageId: "answer",
    text: "図のノード『受付』",
    diagram,
  };
  const pairs = [{ id: "1", quote, question: "次は？" }];
  expect(parseQuotePairs(JSON.stringify(pairs))).toEqual(pairs);
  const prompt = quoteText(quote);
  expect(prompt).toContain("図 2: 受付 (id=start) → 集計 (id=end)");
  expect(prompt.match(/<\/quote>/g)).toHaveLength(1);
});
