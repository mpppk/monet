import { describe, expect, test } from "bun:test";
import {
  linkTaskMentions,
  TASK_LINK_INSTRUCTIONS,
  taskIdFromHref,
} from "../../src/task/task-links.ts";

const known = new Set(["t1"]);

describe("linkTaskMentions（#363）", () => {
  test("知っているタスクへのリンクを、画面内リンクに書き換える", () => {
    expect(
      linkTaskMentions(
        "次は [認可の設計](task:t1) と [調査]( task:t1 ) を進める。",
        known,
      ),
    ).toBe("次は [認可の設計](#task-t1) と [調査](#task-t1) を進める。");
  });

  test("知らない（削除した・推測した）タスク ID は、リンクにせず文字だけ残す", () => {
    expect(linkTaskMentions("[消したタスク](task:gone) を参照", known)).toBe(
      "消したタスク を参照",
    );
  });

  test("書きかけの印は、書き終わるまでそのまま", () => {
    expect(linkTaskMentions("[認可の設計](task:t", known)).toBe(
      "[認可の設計](task:t",
    );
    expect(linkTaskMentions("[認可の設計](task:t1", known)).toBe(
      "[認可の設計](task:t1",
    );
  });

  test("コードの中は書き換えない", () => {
    const text = [
      "`[a](task:t1)` は書き方の例。",
      "```md",
      "[b](task:t1)",
      "```",
      "[c](task:t1)",
    ].join("\n");
    expect(linkTaskMentions(text, known)).toBe(
      [
        "`[a](task:t1)` は書き方の例。",
        "```md",
        "[b](task:t1)",
        "```",
        "[c](#task-t1)",
      ].join("\n"),
    );
    // 書きかけのフェンスの中も書き換えない
    expect(linkTaskMentions("```\n[d](task:t1)", known)).toBe(
      "```\n[d](task:t1)",
    );
  });

  test("タスクへのリンクが無ければ、そのまま返す", () => {
    const text = "[Wiki](wiki:p1) と [外部](https://example.com)";
    expect(linkTaskMentions(text, known)).toBe(text);
  });
});

describe("taskIdFromHref（#363）", () => {
  test("画面内リンクからタスク ID を取り出す（安全化で付く user-content- も受け付ける）", () => {
    expect(taskIdFromHref("#task-t1")).toBe("t1");
    expect(taskIdFromHref("#user-content-task-a%2Fb")).toBe("a/b");
    expect(taskIdFromHref("#wiki-t1")).toBeUndefined();
    expect(taskIdFromHref("/t/t1")).toBeUndefined();
    expect(taskIdFromHref(undefined)).toBeUndefined();
    expect(taskIdFromHref("#task-%E0%A4")).toBeUndefined();
  });
});

test("システムプロンプトの指示は、書き方と ID の出どころを伝える", () => {
  expect(TASK_LINK_INSTRUCTIONS).toContain("[タスク名](task:<タスクID>)");
  expect(TASK_LINK_INSTRUCTIONS).toContain("推測で作らない");
});
