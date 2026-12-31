import { describe, expect, test } from "bun:test";
import {
  linkTaskMentions,
  TASK_LINK_INSTRUCTIONS,
  taskLinkFromHref,
  taskMentionAt,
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

describe("taskLinkFromHref（#363）", () => {
  test("画面内リンクからタスク ID を取り出す（安全化で付く user-content- も受け付ける）", () => {
    expect(taskLinkFromHref("#task-t1")).toEqual({ taskId: "t1" });
    expect(taskLinkFromHref("#user-content-task-a%2Fb")).toEqual({
      taskId: "a/b",
    });
    expect(taskLinkFromHref("#wiki-t1")).toBeUndefined();
    expect(taskLinkFromHref("/t/t1")).toBeUndefined();
    expect(taskLinkFromHref(undefined)).toBeUndefined();
    expect(taskLinkFromHref("#task-%E0%A4")).toBeUndefined();
  });
});

test("システムプロンプトの指示は、書き方と ID の出どころを伝える", () => {
  expect(TASK_LINK_INSTRUCTIONS).toContain("[タスク名](task:<タスクID>)");
  expect(TASK_LINK_INSTRUCTIONS).toContain("推測で作らない");
});

describe("会話を指すリンクと、リンクの周りの文", () => {
  const near = (text: string, index: number) =>
    taskMentionAt(text, index)?.near[0];

  test("会話の ID を付けたリンクも、これまでと同じタスクへのリンクになる", () => {
    const text =
      "[A](task:t1?chat=c1) と [B](task:t1) と [C](task:gone?chat=c1)";
    expect(linkTaskMentions(text, known)).toBe(
      "[A](#task-t1) と [B](#task-t1) と C",
    );
    expect(linkTaskMentions(text, known, true)).toBe(
      "[A](#task-t1/0) と [B](#task-t1/1) と C",
    );
    expect(taskLinkFromHref("#user-content-task-t1/1")).toEqual({
      taskId: "t1",
      index: 1,
    });
    expect(taskMentionAt(text, 0)?.chatId).toBe("c1");
    expect(taskMentionAt(text, 1)?.chatId).toBeUndefined();
  });

  test("コードの中のリンクは数えない", () => {
    const text = "`[a](task:t1?chat=x)` の例。[b](task:t1?chat=y)";
    expect(linkTaskMentions(text, known, true)).toContain("[b](#task-t1/0)");
    expect(taskMentionAt(text, 0)?.chatId).toBe("y");
    expect(taskMentionAt(text, 1)).toBeUndefined();
  });

  test("1 文に複数のリンクがあれば、それぞれについて述べた節に分ける", () => {
    const topicFirst = "公開は[T](task:t1)で完了、検証は[T](task:t1)で進行中。";
    expect(near(topicFirst, 0)).toBe("公開はTで完了");
    expect(near(topicFirst, 1)).toBe("で完了、検証はTで進行中");
    for (const lead of ["", "- ", "進行中は"]) {
      const topicLast = `${lead}[T](task:t1)の公開と[T](task:t1)の検証です`;
      expect(near(topicLast, 0)).toBe("Tの公開と");
      expect(near(topicLast, 1)).toBe("Tの検証です");
    }
  });

  test("見出し・親子の項目・前置きを、近い文と分けて返す", () => {
    const text = [
      "## 公開",
      "先に進めた分です。",
      "- 画面",
      "  - [T](task:t1): 完了",
      "    - 画像を付けた",
      "  - [T](task:t1): 別件",
      "## 検証",
      "[T](task:t1)",
    ].join("\n");
    expect(taskMentionAt(text, 0)).toEqual({
      taskId: "t1",
      near: ["T: 完了", "- T: 完了"],
      around: ["- 画像を付けた", "- 画面", "## 公開", "先に進めた分です。"],
    });
    expect(taskMentionAt(text, 2)?.around).toEqual(["## 検証"]);
  });
});
