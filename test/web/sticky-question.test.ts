import { describe, expect, test } from "bun:test";
import {
  parseLineHeightPx,
  shouldStickLastQuestion,
} from "../../src/web/lib/sticky-question.ts";

describe("parseLineHeightPx（#853）", () => {
  test("px 値をそのまま返し、normal は fontSize の 1.5 倍を使う", () => {
    expect(parseLineHeightPx("24px", "16px")).toBe(24);
    expect(parseLineHeightPx("normal", "16px")).toBe(24);
    expect(parseLineHeightPx("normal", "14px")).toBe(21);
  });
});

describe("shouldStickLastQuestion（#853）", () => {
  test("本文が 3 行以内かつ固定領域がチャット表示領域の 20% 以内なら固定する", () => {
    expect(
      shouldStickLastQuestion({
        stickyContainerHeight: 100,
        viewportHeight: 600,
        bodyContentHeight: 72,
        lineHeight: 24,
      }),
    ).toBe(true);
    // ちょうど 20% と 3 行も含める
    expect(
      shouldStickLastQuestion({
        stickyContainerHeight: 120,
        viewportHeight: 600,
        bodyContentHeight: 72,
        lineHeight: 24,
      }),
    ).toBe(true);
  });

  test("本文が 4 行相当を超えたら固定しない", () => {
    expect(
      shouldStickLastQuestion({
        stickyContainerHeight: 112,
        viewportHeight: 800,
        bodyContentHeight: 96,
        lineHeight: 24,
      }),
    ).toBe(false);
  });

  test("本文が 3 行以内でも固定領域がチャット表示領域の 20% を超えたら固定しない", () => {
    expect(
      shouldStickLastQuestion({
        stickyContainerHeight: 105,
        viewportHeight: 500,
        bodyContentHeight: 48,
        lineHeight: 24,
      }),
    ).toBe(false);
  });

  test("編集中や表示領域の高さが 0 のときは固定しない", () => {
    expect(
      shouldStickLastQuestion({
        stickyContainerHeight: 56,
        viewportHeight: 600,
        bodyContentHeight: 24,
        lineHeight: 24,
        editing: true,
      }),
    ).toBe(false);
    expect(
      shouldStickLastQuestion({
        stickyContainerHeight: 56,
        viewportHeight: 0,
        bodyContentHeight: 24,
        lineHeight: 24,
      }),
    ).toBe(false);
  });
});
