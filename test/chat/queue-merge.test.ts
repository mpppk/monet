import { expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { MAX_IMAGES_PER_MESSAGE } from "../../src/chat/attachments.ts";
import { mergeQueuedParts } from "../../src/chat/queue-merge.ts";

const image = (name: string) => ({
  type: "file",
  mediaType: "image/png",
  filename: name,
  url: "data:image/png;base64,AAAA",
});
const quote = (text: string) => ({
  type: "data-quote",
  data: { text, sourceMessageId: "m1" },
});

test("本文は送る順に空行でつなぎ、画像・引用はすべて順に引き継ぐ（#444）", () => {
  const merged = mergeQueuedParts([
    [quote("引用A"), image("a.png"), { type: "text", text: "A" }],
    [{ type: "text", text: "B" }],
    [image("c.png")],
    [quote("引用D"), { type: "text", text: "  D  " }],
  ]);
  expect(merged).toEqual(
    Result.succeed([
      quote("引用A"),
      image("a.png"),
      image("c.png"),
      quote("引用D"),
      { type: "text", text: "A\n\nB\n\nD" },
    ]),
  );
});

test("本文が無い予約どうしなら、本文のパートを作らない", () => {
  expect(mergeQueuedParts([[image("a.png")], [image("b.png")]])).toEqual(
    Result.succeed([image("a.png"), image("b.png")]),
  );
});

test("画像が上限を超えるならマージしない", () => {
  const half = Math.ceil((MAX_IMAGES_PER_MESSAGE + 1) / 2);
  const many = (prefix: string) =>
    Array.from({ length: half }, (_, i) => image(`${prefix}${i}.png`));
  const result = mergeQueuedParts([many("a"), many("b")]);
  expect(Result.isFailure(result)).toBe(true);
  if (Result.isFailure(result)) {
    expect(result.error.name).toBe("QueueMergeError");
    expect(result.error.message).toContain(`${MAX_IMAGES_PER_MESSAGE} 枚まで`);
  }
});
