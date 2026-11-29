import { describe, expect, test } from "bun:test";
import {
  activateAnswerToggle,
  answerToggleAvailability,
  currentAnswerToggle,
  registerAnswerToggle,
} from "../../src/web/lib/answer-toggle.ts";

const target = (name: string, total = 2, openCount = 1) => ({
  name,
  total,
  openCount,
  setAll: () => {},
});

describe("回答の一括開閉の対象（#285）", () => {
  test("メインを開いた直後はメインを対象にし、選んだサイドチャットに移り、閉じるとメインに戻る", () => {
    const main = target("main");
    const side = target("side");
    const offMain = registerAnswerToggle("main", true, () => main);
    const offSide = registerAnswerToggle("side", false, () => side);
    expect(currentAnswerToggle()).toBe(main);
    activateAnswerToggle("side");
    expect(currentAnswerToggle()).toBe(side);
    activateAnswerToggle("main");
    expect(currentAnswerToggle()).toBe(main);
    activateAnswerToggle("side");
    offSide();
    expect(currentAnswerToggle()).toBe(main);
    offMain();
    expect(currentAnswerToggle()).toBeUndefined();
  });

  test("登録していない会話は選べない", () => {
    const main = target("main");
    const off = registerAnswerToggle("main", true, () => main);
    activateAnswerToggle("unknown");
    expect(currentAnswerToggle()).toBe(main);
    off();
  });

  test("開閉の状態で、実行できる操作を決める", () => {
    expect(answerToggleAvailability(undefined)).toEqual({
      expand: false,
      collapse: false,
    });
    expect(answerToggleAvailability({ total: 0, openCount: 0 })).toEqual({
      expand: false,
      collapse: false,
    });
    expect(answerToggleAvailability({ total: 3, openCount: 1 })).toEqual({
      expand: true,
      collapse: true,
    });
    expect(answerToggleAvailability({ total: 3, openCount: 3 })).toEqual({
      expand: false,
      collapse: true,
    });
    expect(answerToggleAvailability({ total: 3, openCount: 0 })).toEqual({
      expand: true,
      collapse: false,
    });
  });
});
