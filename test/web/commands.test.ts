import { describe, expect, test } from "bun:test";
import {
  filterCommands,
  type PaletteCommand,
  paletteStep,
} from "../../src/web/lib/commands.ts";

const command = (label: string, keywords: string[]): PaletteCommand => ({
  id: label,
  label,
  keywords,
  run: () => {},
});

const commands = [
  command("新しいスレッド", ["会話", "new", "thread"]),
  command("スレッドを検索", ["探す", "search"]),
  command("タスク一覧", ["カンバン", "tasks"]),
  command("新しいタスク", ["作成", "new", "task"]),
];
const labels = (query: string) =>
  filterCommands(commands, query).map((c) => c.label);

describe("filterCommands（#243）", () => {
  test("空ならすべてを元の順で返す", () => {
    expect(labels("  ")).toEqual(commands.map((c) => c.label));
  });

  test("操作名で絞り込む", () => {
    expect(labels("タスク")).toEqual(["タスク一覧", "新しいタスク"]);
    expect(labels("検索")).toEqual(["スレッドを検索"]);
  });

  test("別の言い方にも当て、操作名に当たるものを先にする", () => {
    expect(labels("カンバン")).toEqual(["タスク一覧"]);
    expect(labels("new")).toEqual(["新しいスレッド", "新しいタスク"]);
    expect(labels("新しい")).toEqual(["新しいスレッド", "新しいタスク"]);
  });

  test("空白で区切った語句はすべてを含むものだけ。大文字・全角も同じに扱う", () => {
    expect(labels("新しい タスク")).toEqual(["新しいタスク"]);
    expect(labels("ＴＡＳＫＳ")).toEqual(["タスク一覧"]);
    expect(labels("存在しない")).toEqual([]);
  });
});

describe("コマンドパレットの候補の移動（#396）", () => {
  const key = (
    k: string,
    mods: Partial<{
      ctrlKey: boolean;
      metaKey: boolean;
      altKey: boolean;
      shiftKey: boolean;
      isComposing: boolean;
    }> = {},
  ) => ({
    key: k,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    isComposing: false,
    ...mods,
  });

  test("上下矢印キーはどの OS でも動かす", () => {
    for (const mac of [true, false]) {
      expect(paletteStep(key("ArrowDown"), mac)).toBe(1);
      expect(paletteStep(key("ArrowUp"), mac)).toBe(-1);
    }
  });

  test("macOS では Ctrl+N で次、Ctrl+P で前", () => {
    expect(paletteStep(key("n", { ctrlKey: true }), true)).toBe(1);
    expect(paletteStep(key("p", { ctrlKey: true }), true)).toBe(-1);
    // Caps Lock などで大文字になっても同じ
    expect(paletteStep(key("N", { ctrlKey: true }), true)).toBe(1);
  });

  test("macOS 以外の Ctrl+P／Ctrl+N、ほかの修飾キー付き、修飾キーなしの p・n は動かさない", () => {
    expect(paletteStep(key("n", { ctrlKey: true }), false)).toBeUndefined();
    expect(paletteStep(key("p", { ctrlKey: true }), false)).toBeUndefined();
    expect(
      paletteStep(key("n", { ctrlKey: true, metaKey: true }), true),
    ).toBeUndefined();
    expect(
      paletteStep(key("p", { ctrlKey: true, shiftKey: true }), true),
    ).toBeUndefined();
    expect(
      paletteStep(key("n", { ctrlKey: true, altKey: true }), true),
    ).toBeUndefined();
    expect(paletteStep(key("n"), true)).toBeUndefined();
    expect(paletteStep(key("p", { metaKey: true }), true)).toBeUndefined();
  });

  test("日本語入力の変換中は IME に任せる", () => {
    expect(
      paletteStep(key("n", { ctrlKey: true, isComposing: true }), true),
    ).toBeUndefined();
    expect(
      paletteStep(key("ArrowDown", { isComposing: true }), true),
    ).toBeUndefined();
  });
});
