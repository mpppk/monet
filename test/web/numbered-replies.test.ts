import { expect, test } from "bun:test";
import { numberedReplies } from "../../src/web/lib/numbered-replies.ts";

test("番号で宛先を分け、回答中の読点を残す", () => {
  expect(numberedReplies("１は段階移行、翌週開始、3は見送り")).toEqual(
    new Map([
      [1, "段階移行、翌週開始"],
      [3, "見送り"],
    ]),
  );
});
test("番号の指定漏れ・重複・空欄を送信しない", () => {
  for (const s of [
    "見送り",
    "1はA、1はB",
    "2は",
    "1はA 3は見送り",
    "1はA、3番はB",
  ])
    expect(numberedReplies(s)).toBeUndefined();
});
test("回答中の時刻・全角数字を変えない", () =>
  expect(numberedReplies("１は１２個、2は10:30")?.get(1)).toBe("１２個"));
