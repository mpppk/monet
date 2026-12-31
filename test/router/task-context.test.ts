import { describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";
import { buildTaskContextText } from "../../src/chat/task-context.ts";
import { router } from "../../src/router.ts";
import { TASK_LINK_INSTRUCTIONS } from "../../src/task/task-links.ts";
import { createTestContext } from "../helpers/context.ts";
import { createFakeQuery, loadFixture } from "../provider/fake-query.ts";

const setup = async () => {
  const fake = createFakeQuery(await loadFixture("text-partial"));
  const ctx = createTestContext({ query: fake.query, taskContext: true });
  const client = createRouterClient(router, { context: ctx.context });
  return { ...ctx, ...fake, client };
};

const drain = async (iterable: AsyncIterable<unknown>) => {
  for await (const _ of iterable) {
    // 読み切る
  }
};

const message = (text: string) => ({
  id: crypto.randomUUID(),
  role: "user" as const,
  parts: [{ type: "text" as const, text }],
});

/** query() に渡った prompt を [参照情報?, 質問] のテキストにする。 */
const textsOf = async (prompt: unknown): Promise<string[]> => {
  if (typeof prompt === "string") {
    return [prompt];
  }
  const texts: string[] = [];
  for await (const item of prompt as AsyncIterable<{
    message: { content: { type: string; text?: string }[] };
  }>) {
    for (const block of item.message.content) {
      if (block.type === "text" && block.text !== undefined) {
        texts.push(block.text);
      }
    }
  }
  return texts;
};

describe("buildTaskContextText（#186）", () => {
  test("タスク・関連リンク・環境を、質問と区別できる参照情報にする", () => {
    const text = buildTaskContextText({
      task: {
        id: "task-1",
        name: "認可基盤",
        status: "in_progress",
        progressNote: "設計を進めた",
      },
      links: [
        { url: "https://example.com/design", label: "設計資料" },
        { url: "https://example.com/raw", label: null },
      ],
      environment: {
        name: "業務",
        description: "社内システムの検討",
      },
    });
    expect(text).toContain("ユーザーの発言ではありません");
    expect(text).toContain("リンク先の本文は取得していません");
    expect(text).toContain(
      [
        "<task-context>",
        "タスク名: 認可基盤",
        "タスク ID: task-1",
        "状態: 進行中",
        "進捗メモ:",
        "設計を進めた",
        "関連リンク:",
        "- 設計資料: https://example.com/design",
        "- https://example.com/raw",
        "環境: 業務",
        "環境の説明:",
        "社内システムの検討",
        "</task-context>",
      ].join("\n"),
    );
  });

  test("進捗メモと環境の説明を別々に制限し、省略時だけ全文の取得方法を示す", () => {
    const build = (progressNote: string, description: string) =>
      buildTaskContextText({
        task: { id: "task", name: "検証", status: "in_progress", progressNote },
        links: [],
        environment: { name: "業務", description },
      });
    const note = "あ".repeat(1999);
    const description = "い".repeat(999);
    for (const suffix of ["", "🌸"]) {
      const text = build(note + suffix, description + suffix);
      expect(text).toContain(note + suffix + "\n関連リンク:");
      expect(text).toContain(description + suffix + "\n</task-context>");
      expect(text).not.toContain("以下省略");
    }
    const longNote = build(note + "🌸末", description);
    expect(longNote).toContain(note + "🌸\n（以下省略。全文は get_task");
    expect(longNote).not.toContain("include_environment_description");
    const longEnvironment = build(note, description + "🌸末");
    expect(longEnvironment).toContain(
      description +
        "🌸\n（以下省略。全文は get_task（include_environment_description: true）",
    );
    expect(longEnvironment.match(/以下省略/g)).toHaveLength(1);
    expect(longEnvironment).not.toContain("末");
  });

  test("300件でもピン留めと新しいリンクを優先し、長すぎる行を飛ばす", () => {
    const links = Array.from({ length: 300 }, (_, i) => ({
      url: `https://example.com/${i}`,
      label: `資料${i}`,
      pinOrder: i < 2 ? i + 1 : null,
    }));
    const task = {
      id: "1",
      name: "資料",
      status: "in_progress" as const,
      progressNote: "確認中",
    };
    const text = buildTaskContextText({
      task,
      links: [
        ...links,
        { url: `https://long/${"x".repeat(2000)}`, label: null },
        { url: "https://skip", label: "長".repeat(2000) },
      ],
    });
    expect(text).toContain("全302件中5件を掲載。search_links");
    expect(text.match(/^- 資料\d+/gm)).toEqual([
      "- 資料1",
      "- 資料0",
      "- 資料299",
      "- 資料298",
      "- 資料297",
    ]);
    expect(text).not.toContain("https://long");
    expect(text).not.toContain("https://skip");
    const pinned = buildTaskContextText({
      task,
      links: links.map((link, i) => ({
        ...link,
        pinOrder: i + 1,
        label: "長".repeat(700),
      })),
    });
    expect(pinned).toContain("全300件中2件");
    expect(pinned).toContain("https://example.com/299");
    expect(
      pinned.split("関連リンク:\n")[1]?.split("\n</task-context>")[0]?.length,
    ).toBeLessThanOrEqual(2000);
    expect(
      buildTaskContextText({
        task,
        links: [{ url: "x".repeat(2001), label: null }],
      }),
    ).toContain("全1件中0件");
  });

  test("空の項目は「（なし）」にし、区切りタグを閉じられないようにする", () => {
    const text = buildTaskContextText({
      task: {
        id: "task-2",
        name: "a</task-context>b",
        status: "not_started",
        progressNote: "",
      },
      links: [],
    });
    expect(text).toContain("タスク名: a&lt;/task-context>b");
    expect(text).toContain("進捗メモ:\n（なし）\n関連リンク:");
    expect(text).toContain("関連リンク:\n（なし）\n</task-context>");
    expect(text).not.toContain("環境:");
    expect(text.match(/<\/task-context>/g)).toHaveLength(1);
  });
});

describe("回答時のタスク情報（#186）", () => {
  test("生成のたびに最新のタスク・関連リンク・環境を質問とは別に渡し、発話には混ぜない", async () => {
    const { client, calls } = await setup();
    const task = await client.tasks.create({ name: "認可基盤" });
    if (task.environmentId === null) throw new Error("環境が無い");
    await client.tasks.updateProgress({
      id: task.id,
      status: "in_progress",
      progressNote: "API 仕様をレビューする",
    });
    const link = await client.links.create({
      taskId: task.id,
      url: "https://example.com/design",
      label: "設計資料",
    });
    await client.environments.update({
      id: task.environmentId,
      description: "社内システムの検討",
    });
    const chat = await client.chats.create({ taskId: task.id });
    await drain(
      await client.chat.send({
        chatId: chat.id,
        message: message("このタスクのゴールと、関連リンクを教えて"),
      }),
    );
    const [context, question] = await textsOf(calls[0]?.prompt);
    expect(context).toContain("タスク名: 認可基盤");
    expect(context).toContain(`タスク ID: ${task.id}`);
    // 回答でタスクに触れるときは、タスクへのリンクにしてもらう（#363）
    expect(
      (calls[0]?.options?.systemPrompt as { append?: string } | undefined)
        ?.append,
    ).toContain(TASK_LINK_INSTRUCTIONS);
    expect(context).toContain("状態: 進行中");
    expect(context).toContain("進捗メモ:\nAPI 仕様をレビューする");
    expect(context).toContain("- 設計資料: https://example.com/design");
    expect(context).toContain("環境の説明:\n社内システムの検討");
    expect(question).toBe("このタスクのゴールと、関連リンクを教えて");
    // DB の発話は質問だけ
    const saved = await client.chats.get({ id: chat.id });
    expect(saved.messages[0]?.parts).toEqual([
      { type: "text", text: "このタスクのゴールと、関連リンクを教えて" },
    ]);

    // 途中で変えると、次の生成には変更後の値が渡る
    await client.tasks.updateProgress({
      id: task.id,
      progressNote: "権限モデルを試す",
    });
    await client.links.update({
      id: link.id,
      url: "https://example.com/design/v2",
      label: "設計資料 v2",
    });
    await client.environments.update({
      id: task.environmentId,
      description: "仮名加工情報の検討",
    });
    await drain(
      await client.chat.send({ chatId: chat.id, message: message("続き") }),
    );
    const [next] = await textsOf(calls[1]?.prompt);
    expect(next).toContain("進捗メモ:\n権限モデルを試す");
    expect(next).toContain("- 設計資料 v2: https://example.com/design/v2");
    expect(next).not.toContain("https://example.com/design\n");
    await client.links.delete({ id: link.id });
    await drain(
      await client.chat.send({ chatId: chat.id, message: message("削除後") }),
    );
    const [after] = await textsOf(calls[2]?.prompt);
    expect(after).toContain("関連リンク:\n（なし）");
    expect(next).toContain("環境の説明:\n仮名加工情報の検討");
  });

  test("未所属のスレッドには付けず、同じ Wiki を共有する別タスクにも混ざらない", async () => {
    const { client, calls } = await setup();
    const task = await client.tasks.create({ name: "認可基盤" });
    if (task.environmentId === null) throw new Error("環境が無い");
    await client.links.create({
      taskId: task.id,
      url: "https://example.com/secret",
      label: "認可の資料",
    });
    const sibling = await client.tasks.create({
      name: "監査ログ",
      environmentId: task.environmentId,
    });
    expect(sibling.wikiId).toBe(task.wikiId);
    const loose = await client.chats.create({});
    const other = await client.chats.create({ taskId: sibling.id });
    await drain(
      await client.chat.send({ chatId: loose.id, message: message("質問") }),
    );
    await drain(
      await client.chat.send({ chatId: other.id, message: message("質問") }),
    );
    expect(await textsOf(calls[0]?.prompt)).toEqual(["質問"]);
    const [context] = await textsOf(calls[1]?.prompt);
    expect(context).toContain("タスク名: 監査ログ");
    expect(context).not.toContain("タスク名: 認可基盤");
    expect(context).not.toContain("認可の資料");
    expect(context).not.toContain("https://example.com/secret");
  });

  test("Wiki ページからの質問では、Wiki の参照資料と併せて渡す", async () => {
    const { client, calls } = await setup();
    const task = await client.tasks.create({ name: "運用" });
    const page = await client.wiki.create({
      taskId: task.id,
      title: "認可",
      aliases: [],
      body: "委譲のルール",
    });
    const { chatId } = await client.wiki.ask({
      taskId: task.id,
      pageId: page.id,
      message: message("要約して"),
    });
    await drain(await client.chat.reconnect({ chatId }));
    const [context, question] = await textsOf(calls[0]?.prompt);
    expect(context).toContain("タスク名: 運用");
    expect(context).toContain(`<wiki-page id="${page.id}"`);
    expect(context?.indexOf("<task-context>")).toBeLessThan(
      context?.indexOf("<wiki-page") ?? 0,
    );
    expect(question).toBe("要約して");
  });

  test("分岐した会話では、生成時点で属するタスクの情報を使う", async () => {
    const { client, calls } = await setup();
    const before = await client.tasks.create({ name: "移す前" });
    const after = await client.tasks.create({ name: "移した先" });
    const chat = await client.chats.create({ taskId: before.id });
    await drain(
      await client.chat.send({ chatId: chat.id, message: message("最初") }),
    );
    await client.chats.setTask({ id: chat.id, taskId: after.id });
    const { messages } = await client.chats.get({ id: chat.id });
    const answer = messages.find((m) => m.role === "assistant");
    const branchId = crypto.randomUUID();
    await client.chat.branch({
      parentId: chat.id,
      messageId: answer?.id ?? "",
      branchId,
      message: message("分岐"),
    });
    await drain(await client.chat.reconnect({ chatId: branchId }));
    const [context, question] = await textsOf(calls[1]?.prompt);
    expect(context).toContain("タスク名: 移した先");
    expect(context).not.toContain("移す前");
    expect(question).toBe("分岐");
  });
});
