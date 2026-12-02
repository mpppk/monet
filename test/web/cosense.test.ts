import { describe, expect, test } from "bun:test";
import { parseCosense, parseCosenseInline } from "../../src/web/lib/cosense.ts";

describe("parseCosenseInline（#410）", () => {
  test("[* 太字] と [[太字]] を太字として解釈する", () => {
    expect(parseCosenseInline("[* リリース準備]")).toEqual([
      { kind: "bold", text: "リリース準備" },
    ]);
    expect(parseCosenseInline("[[テスト]]を実行する")).toEqual([
      { kind: "bold", text: "テスト" },
      { kind: "text", text: "を実行する" },
    ]);
    expect(parseCosenseInline("前 [* A] 中 [[B]] 後")).toEqual([
      { kind: "text", text: "前 " },
      { kind: "bold", text: "A" },
      { kind: "text", text: " 中 " },
      { kind: "bold", text: "B" },
      { kind: "text", text: " 後" },
    ]);
  });

  test("対応していない記法や空の括弧はそのまま文字として残す", () => {
    expect(
      parseCosenseInline("[/ 斜体] [- 打ち消し] [ページ名] [*] [* ] [[]]"),
    ).toEqual([
      { kind: "text", text: "[/ 斜体] [- 打ち消し] [ページ名] [*] [* ] [[]]" },
    ]);
    expect(parseCosenseInline("[*閉じない")).toEqual([
      { kind: "text", text: "[*閉じない" },
    ]);
    expect(parseCosenseInline("[*スペースなし]")).toEqual([
      { kind: "text", text: "[*スペースなし]" },
    ]);
  });
});

describe("parseCosense（#410）", () => {
  test("Issue の入力例を通常行と階層付き箇条書きに分解する", () => {
    const source = [
      "[* リリース準備]",
      " 変更点を確認する",
      "  [[テスト]]を実行する",
      " リリースノートを書く",
      "",
    ].join("\n");

    expect(parseCosense(source)).toEqual([
      { kind: "line", inlines: [{ kind: "bold", text: "リリース準備" }] },
      {
        kind: "list",
        items: [
          {
            depth: 1,
            inlines: [{ kind: "text", text: "変更点を確認する" }],
            children: [
              {
                depth: 2,
                inlines: [
                  { kind: "bold", text: "テスト" },
                  { kind: "text", text: "を実行する" },
                ],
                children: [],
              },
            ],
          },
          {
            depth: 1,
            inlines: [{ kind: "text", text: "リリースノートを書く" }],
            children: [],
          },
        ],
      },
    ]);
  });

  test("タブや全角スペースのインデントも階層に反映し、通常行と空行の順序を保つ", () => {
    const source = [
      "導入文",
      "",
      "\t親項目",
      "\t\t子項目",
      "\t\t\t孫項目",
      "\u3000同階層",
      "",
      "結びの行",
    ].join("\n");

    expect(parseCosense(source)).toEqual([
      { kind: "line", inlines: [{ kind: "text", text: "導入文" }] },
      { kind: "blank" },
      {
        kind: "list",
        items: [
          {
            depth: 1,
            inlines: [{ kind: "text", text: "親項目" }],
            children: [
              {
                depth: 2,
                inlines: [{ kind: "text", text: "子項目" }],
                children: [
                  {
                    depth: 3,
                    inlines: [{ kind: "text", text: "孫項目" }],
                    children: [],
                  },
                ],
              },
            ],
          },
          {
            depth: 1,
            inlines: [{ kind: "text", text: "同階層" }],
            children: [],
          },
        ],
      },
      { kind: "blank" },
      { kind: "line", inlines: [{ kind: "text", text: "結びの行" }] },
    ]);
  });

  test("空白だけの行は空行として扱い、空文字列は空配列を返す", () => {
    expect(parseCosense("")).toEqual([]);
    expect(parseCosense("\n")).toEqual([]);
    expect(parseCosense("A\n   \nB")).toEqual([
      { kind: "line", inlines: [{ kind: "text", text: "A" }] },
      { kind: "blank" },
      { kind: "line", inlines: [{ kind: "text", text: "B" }] },
    ]);
  });
});
