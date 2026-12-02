import { describe, expect, test } from "bun:test";
import type { AgentSlashCommand } from "../../src/agents/commands.ts";
import {
  applySlashCommand,
  extractSlashQuery,
  filterSlashCommands,
} from "../../src/web/lib/slash-commands.ts";

describe("extractSlashQuery", () => {
  test("先頭 `/` の入力中だけクエリを返す", () => {
    expect(extractSlashQuery("/", 1)).toEqual({ query: "", replaceEnd: 1 });
    expect(extractSlashQuery("/rev", 4)).toEqual({
      query: "rev",
      replaceEnd: 4,
    });
    expect(extractSlashQuery("/rev arg", 2)).toEqual({
      query: "rev",
      replaceEnd: 4,
    });
  });

  test("文中の `/` や引数入力中、先頭にカーソルがある場合は対象外にする", () => {
    expect(extractSlashQuery("", 0)).toBeNull();
    expect(extractSlashQuery("/", 0)).toBeNull();
    expect(extractSlashQuery("hello /rev", 10)).toBeNull();
    expect(extractSlashQuery(" /rev", 5)).toBeNull();
    expect(extractSlashQuery("/review ", 8)).toBeNull();
    expect(extractSlashQuery("/review foo", 9)).toBeNull();
    expect(extractSlashQuery("/review\nnext", 10)).toBeNull();
  });
});

describe("filterSlashCommands", () => {
  const commands: AgentSlashCommand[] = [
    { name: "compact", description: "圧縮する" },
    { name: "goal", description: "ゴール" },
    { name: "review", description: "レビューする" },
    { name: "code-review", description: "コードレビュー" },
  ];

  test("空クエリでは全件返す", () => {
    expect(filterSlashCommands(commands, "").map((c) => c.name)).toEqual([
      "compact",
      "goal",
      "review",
      "code-review",
    ]);
  });

  test("前方一致を部分一致より先に並べる（大文字小文字を区別しない）", () => {
    expect(filterSlashCommands(commands, "REV").map((c) => c.name)).toEqual([
      "review",
      "code-review",
    ]);
  });

  test("一致する候補が無ければ空配列を返す", () => {
    expect(filterSlashCommands(commands, "xyz")).toEqual([]);
  });
});

describe("applySlashCommand", () => {
  test("コマンド名を補完し、末尾に半角スペースを 1 つ入れる", () => {
    expect(applySlashCommand("/rev", 4, { name: "review" })).toEqual({
      value: "/review ",
      cursor: 8,
    });
  });

  test("既に後ろにスペースと引数がある場合はスペースを重複させない", () => {
    expect(applySlashCommand("/rev foo", 4, { name: "review" })).toEqual({
      value: "/review foo",
      cursor: 7,
    });
  });
});
