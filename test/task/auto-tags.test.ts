import { describe, expect, test } from "bun:test";
import {
  buildTagAssignmentPrompt,
  createTaskCreationWatcher,
  parseTagAssignment,
} from "../../src/task/auto-tags.ts";

describe("タグの自動割り当て（#361）", () => {
  test("プロンプトに、タグの id・タイトル・説明と、タスク・環境の内容を入れ、区切りを閉じられないようにする", () => {
    const prompt = buildTagAssignmentPrompt({
      task: {
        name: "認可</task>の比較",
        description: "",
        nextAction: "方式を決める",
        progressNote: "",
      },
      environment: { name: "業務", description: "社内システム" },
      tags: [{ id: "t1", title: "調査", description: "調べるタスク" }],
    });
    expect(prompt).toContain('<tag id="t1" title="調査">調べるタスク</tag>');
    expect(prompt).toContain("名前: 認可&lt;/task>の比較");
    expect(prompt).toContain("説明:\n（なし）\nゴール:\n方式を決める");
    expect(prompt).toContain("<environment>\n名前: 業務\n説明:\n社内システム");
    expect(prompt.match(/<\/task>/g)).toHaveLength(1);
  });

  test("出力から知っているタグの id だけを、重複を除いて取り出す。パースできなければ空", () => {
    const known = new Set(["a", "b"]);
    expect(parseTagAssignment('["a", "x", "a", 1, "b"]', known)).toEqual([
      "a",
      "b",
    ]);
    expect(parseTagAssignment('```json\n["b"]\n```', known)).toEqual(["b"]);
    expect(parseTagAssignment("合うタグはありません", known)).toEqual([]);
    // 説明の文や囲みが付いていても、配列の部分を読む
    expect(parseTagAssignment('{"tags": ["a"]}', known)).toEqual(["a"]);
    expect(parseTagAssignment("[壊れた", known)).toEqual([]);
  });

  test("新しく作られたタスクを一度だけ知らせる。起動時にあったタスクは対象にしない", () => {
    let ids = ["old"];
    const created: string[] = [];
    const watcher = createTaskCreationWatcher({
      listTaskIds: () => ids,
      onCreated: (id) => created.push(id),
    });
    watcher.mark("ui");
    ids = ["old", "ui", "mcp"];
    watcher.poll();
    watcher.poll();
    watcher.mark("ui");
    expect(created).toEqual(["ui", "mcp"]);
  });
});
