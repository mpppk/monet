import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRouterClient } from "@orpc/server";
import {
  BRANCH_SUMMARY_PART,
  type BranchSummaryData,
  branchSummaryOf,
  sideReceiptKey,
} from "../../src/chat/branch-summary.ts";
import type { ChatMessageMetadata } from "../../src/chat/chat-service.ts";
import { router } from "../../src/router.ts";
import { createScriptedQuery } from "../e2e/scripted-query.ts";
import { createTestContext } from "../helpers/context.ts";
import { waitFor } from "../helpers/wait-for.ts";

/** 要約に渡したやり取り（タグの中だけ）。 */
const transcriptOf = (prompt: string | undefined) =>
  /<branch-transcript>\n([\s\S]*?)\n<\/branch-transcript>/.exec(
    prompt ?? "",
  )?.[1] ?? "";

const setup = (summarizeBranch?: (prompt: string) => Promise<string>) => {
  const prompts: string[] = [];
  const ctx = createTestContext({
    query: createScriptedQuery(),
    summarizeBranch:
      summarizeBranch ??
      (async (prompt) => {
        prompts.push(prompt);
        return "### 結論\n\n- 非同期で進める";
      }),
  });
  const client = createRouterClient(router, { context: ctx.context });
  return { ...ctx, client, prompts };
};

type Client = ReturnType<typeof setup>["client"];

const drain = async (iterable: AsyncIterable<unknown>) => {
  for await (const _ of iterable) {
    // 読み切る
  }
};

const userMessage = (text: string) => ({
  id: crypto.randomUUID(),
  role: "user" as const,
  parts: [{ type: "text" as const, text }],
});

const send = async (client: Client, chatId: string, text: string) =>
  drain(await client.chat.send({ chatId, message: userMessage(text) }));

/** 会話のメッセージを、本文か「[要約] <要約>」にして並べる。 */
const historyOf = async (client: Client, chatId: string) =>
  (await client.chats.get({ id: chatId })).messages.map((m) => {
    const parts = m.parts as { type: string; text?: string; data?: unknown }[];
    if (parts.some((p) => p.type === "data-merge-receipt"))
      return "[マージ記録]";
    const merged = parts.find((p) => p.type === BRANCH_SUMMARY_PART);
    return merged === undefined
      ? parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("")
      : `[要約] ${(merged.data as BranchSummaryData).summary}`;
  });

const branchFrom = async (
  client: Client,
  parentId: string,
  messageIndex: number,
  text: string,
) => {
  const { messages } = await client.chats.get({ id: parentId });
  const branchId = crypto.randomUUID();
  await client.chat.branch({
    parentId,
    messageId: messages[messageIndex]?.id ?? "",
    branchId,
    message: userMessage(text),
  });
  await drain(await client.chat.reconnect({ chatId: branchId }));
  await waitFor(
    async () =>
      (await client.chats.get({ id: branchId })).chat.status === "idle",
  );
  return branchId;
};

/** 元の会話が A → B、分岐が A → C → D のスレッド。 */
const thread = async (client: Client) => {
  const root = await client.chats.create({});
  await send(client, root.id, "A: 設計案は？");
  await send(client, root.id, "B: 同期で進めて");
  const side = await branchFrom(client, root.id, 1, "C: 非同期だと？");
  await send(client, side, "D: 決めて");
  return { root: root.id, side };
};

const merge = async (
  client: Client,
  sourceChatId: string,
  targetChatId: string,
  edit?: (summary: string) => string,
) => {
  const draft = await client.chat.summarizeBranch({
    sourceChatId,
    targetChatId,
  });
  return client.chat.mergeBranch({
    sourceChatId,
    targetChatId,
    fromMessageId: draft.fromMessageId,
    untilMessageId: draft.untilMessageId,
    summary: edit === undefined ? draft.summary : edit(draft.summary),
  });
};

describe("分岐のマージ（#481）", () => {
  test("共有している A を除いて C・D だけを要約し、B の後ろに足す。分岐はそのまま", async () => {
    const { client, prompts } = setup();
    const { root, side } = await thread(client);

    const draft = await client.chat.summarizeBranch({
      sourceChatId: side,
      targetChatId: root,
    });
    expect(draft.summary).toBe("### 結論\n\n- 非同期で進める");
    expect(draft.questionCount).toBe(2);
    const prompt = transcriptOf(prompts[0]);
    expect(prompt).toContain("C: 非同期だと？");
    expect(prompt).toContain("了解: D: 決めて");
    expect(prompt).not.toContain("A: 設計案は？");
    expect(prompt).not.toContain("B: 同期で進めて");

    // 要約を作っただけでは、取り込み先は変わらない
    expect(await historyOf(client, root)).toHaveLength(4);

    const result = await client.chat.mergeBranch({
      sourceChatId: side,
      targetChatId: root,
      fromMessageId: draft.fromMessageId,
      untilMessageId: draft.untilMessageId,
      summary: "### 結論\n\n- 非同期で進める（直した）",
    });
    expect(result.created).toBe(true);
    expect(await historyOf(client, root)).toEqual([
      "A: 設計案は？",
      "了解: A: 設計案は？",
      "B: 同期で進めて",
      "了解: B: 同期で進めて",
      "[要約] ### 結論\n\n- 非同期で進める（直した）",
    ]);
    const { messages } = await client.chats.get({ id: root });
    const last = messages.at(-1);
    expect(last?.role).toBe("assistant");
    expect(
      (last?.parts as { data: BranchSummaryData }[] | undefined)?.[0]?.data,
    ).toMatchObject({
      sourceChatId: side,
      sourceLabel: "C: 非同期だと？",
      questionCount: 2,
    });
    // 取り込み元の履歴にはマージ記録を足す
    expect(await historyOf(client, side)).toEqual([
      "A: 設計案は？",
      "了解: A: 設計案は？",
      "C: 非同期だと？",
      "了解: C: 非同期だと？",
      "D: 決めて",
      "了解: D: 決めて",
      "[マージ記録]",
    ]);
    // マージでは回答の生成を始めない
    expect((await client.chats.get({ id: root })).chat.status).toBe("idle");
  });

  test("取り込み先から次に送ると、要約を質問とは別のブロックで一度だけ渡す", async () => {
    const { client } = setup();
    const { root, side } = await thread(client);
    await merge(client, side, root, () => "非同期で進めると決めた");

    await send(client, root, "E: 続けて");
    const answer = (await historyOf(client, root)).at(-1) ?? "";
    expect(answer).toContain(
      "<branch-summary>\n非同期で進めると決めた\n</branch-summary>",
    );
    expect(answer).toContain("利用者の新しい指示ではありません");
    expect(answer).toContain("分岐「C: 非同期だと？」");
    expect(answer.endsWith("E: 続けて")).toBe(true);

    // 渡したあとは、もう渡さない
    await send(client, root, "F: さらに");
    expect((await historyOf(client, root)).at(-1)).toBe("了解: F: さらに");
  });

  test("要約を渡した質問を作り直すときも、もう一度渡す", async () => {
    const { client } = setup();
    const { root, side } = await thread(client);
    await merge(client, side, root, () => "非同期で進めると決めた");
    await send(client, root, "E: 続けて");

    await drain(await client.chat.regenerate({ chatId: root }));
    const history = await historyOf(client, root);
    expect(history.at(-2)).toBe("E: 続けて");
    expect(history.at(-1)).toContain("非同期で進めると決めた");
  });

  test("入れ子の分岐や兄弟の枝でも、実際に共有している履歴を除く", async () => {
    const { client, prompts } = setup();
    const { root, side } = await thread(client);
    // side の C から分岐した孫（A → C → G）
    const nested = await branchFrom(client, side, 3, "G: 別案は？");
    // 元の会話の B から分岐した兄弟の枝（A → B → H）
    const sibling = await branchFrom(client, root, 3, "H: テストは？");

    await client.chat.summarizeBranch({
      sourceChatId: nested,
      targetChatId: sibling,
    });
    // 共有しているのは A だけ。C と G を要約する
    expect(transcriptOf(prompts[0])).toContain("C: 非同期だと？");
    expect(transcriptOf(prompts[0])).toContain("G: 別案は？");
    expect(transcriptOf(prompts[0])).not.toContain("A: 設計案は？");
    expect(transcriptOf(prompts[0])).not.toContain("D: 決めて");

    await client.chat.summarizeBranch({
      sourceChatId: nested,
      targetChatId: side,
    });
    // 分岐元とは A・C を共有している。G だけを要約する
    expect(transcriptOf(prompts[1])).toContain("G: 別案は？");
    expect(transcriptOf(prompts[1])).not.toContain("C: 非同期だと？");
  });

  test("取り込める内容が無ければ、そう返す（前に取り込んだ範囲も除く）", async () => {
    const { client } = setup();
    const { root, side } = await thread(client);
    const nested = await branchFrom(client, side, 5, "G: まとめて");
    // 孫の分岐（side の続き）に、side を取り込む: side の履歴はすべて共有している
    await expect(
      client.chat.summarizeBranch({ sourceChatId: side, targetChatId: nested }),
    ).rejects.toThrow("取り込める内容がありません");

    await merge(client, side, root);
    await expect(
      client.chat.summarizeBranch({ sourceChatId: side, targetChatId: root }),
    ).rejects.toThrow("取り込める内容がありません");
    // 分岐で続けたら、その分だけ取り込める
    await send(client, side, "I: 追加で");
    const draft = await client.chat.summarizeBranch({
      sourceChatId: side,
      targetChatId: root,
    });
    expect(draft.questionCount).toBe(1);
  });

  test("確定を繰り返しても、同じ要約は 1 つだけ", async () => {
    const { client } = setup();
    const { root, side } = await thread(client);
    const draft = await client.chat.summarizeBranch({
      sourceChatId: side,
      targetChatId: root,
    });
    const input = {
      sourceChatId: side,
      targetChatId: root,
      fromMessageId: draft.fromMessageId,
      untilMessageId: draft.untilMessageId,
      summary: draft.summary,
    };
    const [first, second] = await Promise.all([
      client.chat.mergeBranch(input),
      client.chat.mergeBranch(input),
    ]);
    expect(
      (await historyOf(client, side)).filter((t) => t === "[マージ記録]"),
    ).toHaveLength(1);
    expect(first.messageId).toBe(second.messageId);
    expect([first.created, second.created].sort()).toEqual([false, true]);
    expect(
      (await historyOf(client, root)).filter((t) => t.startsWith("[要約]")),
    ).toHaveLength(1);
  });

  test("要約に失敗したら、取り込み先に何も足さない", async () => {
    const { client } = setup(async () => {
      throw new Error("boom");
    });
    const { root, side } = await thread(client);
    await expect(
      client.chat.summarizeBranch({ sourceChatId: side, targetChatId: root }),
    ).rejects.toThrow("要約できませんでした");
    expect(await historyOf(client, root)).toHaveLength(4);
  });

  test("別のスレッドや自分自身には取り込めない。生成中の会話にも取り込まない", async () => {
    const { client } = setup();
    const { root, side } = await thread(client);
    const other = await client.chats.create({});
    await send(client, other.id, "別の話");
    await expect(
      client.chat.summarizeBranch({
        sourceChatId: side,
        targetChatId: other.id,
      }),
    ).rejects.toThrow("同じスレッドの別の会話");
    await expect(
      client.chat.summarizeBranch({ sourceChatId: side, targetChatId: side }),
    ).rejects.toThrow("同じスレッドの別の会話");

    const draft = await client.chat.summarizeBranch({
      sourceChatId: side,
      targetChatId: root,
    });
    const running = await client.chat.send({
      chatId: root,
      message: userMessage("ゆっくり"),
    });
    await expect(
      client.chat.mergeBranch({
        sourceChatId: side,
        targetChatId: root,
        fromMessageId: draft.fromMessageId,
        untilMessageId: draft.untilMessageId,
        summary: draft.summary,
      }),
    ).rejects.toThrow("生成中");
    await client.chat.stop({ chatId: root });
    await drain(running);
  });

  test("同じスレッドの会話を作った順に返す", async () => {
    const { client } = setup();
    const { root, side } = await thread(client);
    expect((await client.chats.group({ id: side })).map((c) => c.id)).toEqual([
      root,
      side,
    ]);
  });
});

test("サイドチャットの開始と完了だけを親に記録して、次のAI入力へ選択的に渡す", async () => {
  const { client, context } = setup();
  const parent = await client.chats.create({});
  await send(client, parent.id, "親の設計案");
  const fork = (await client.chats.get({ id: parent.id })).messages.at(-1);
  if (fork === undefined) throw new Error("分岐点がありません");
  const branchId = crypto.randomUUID();
  const firstQuestion = userMessage("サイドだけで確認");
  await client.chat.branch({
    parentId: parent.id,
    messageId: fork.id,
    branchId,
    message: firstQuestion,
    selectBranch: false,
    sideDelivery: true,
  });
  await drain(await client.chat.reconnect({ chatId: branchId }));
  const receipts = async (id: string) =>
    (await client.chats.get({ id })).messages.flatMap((message) => {
      const data = branchSummaryOf(message.parts);
      return data?.sideChat ? [{ id: message.id, data }] : [];
    });
  await waitFor(async () => (await receipts(parent.id)).length === 2);
  const [started, result] = await receipts(parent.id);
  if (started === undefined || result === undefined)
    throw new Error("実行記録がありません");
  expect(started.data).toMatchObject({
    sideChat: "started",
    sourceChatId: branchId,
    fromMessageId: firstQuestion.id,
  });
  expect(result.data).toMatchObject({
    sideChat: "completed",
    sourceChatId: branchId,
    summary: "了解: サイドだけで確認",
    questionText: "サイドだけで確認",
  });
  expect((await client.chats.get({ id: parent.id })).chat.status).toBe("idle");
  expect(await receipts(branchId)).toEqual([]);
  context.chats.saveSideChatReceipt(parent.id, "別IDでも同じ回答", result.data);
  expect(await receipts(parent.id)).toHaveLength(2);
  await client.chats.setSideChatReceiptIncluded({
    id: parent.id,
    messageId: started.id,
    includeInContext: true,
  });
  await client.chats.setSideChatReceiptIncluded({
    id: parent.id,
    messageId: result.id,
    includeInContext: false,
  });
  expect((await receipts(parent.id))[1]?.data.includeInContext).toBe(false);
  await send(client, parent.id, "結果を除外して続けて");
  const answer = (await historyOf(client, parent.id)).at(-1);
  expect(answer).toContain("開始記録");
  expect(answer).not.toContain("了解: サイドだけで確認");
  const excludedResponse = (
    await client.chats.get({ id: parent.id })
  ).messages.at(-1);
  expect(
    (excludedResponse?.metadata as ChatMessageMetadata | undefined)
      ?.sideContextReceiptKeys,
  ).toEqual([sideReceiptKey(started.data) ?? "missing"]);
  expect(
    (excludedResponse?.metadata as ChatMessageMetadata | undefined)
      ?.sideContextReceiptKeys,
  ).not.toContain(sideReceiptKey(result.data) ?? "missing");
  await send(client, branchId, "サイドの次の調査");
  await waitFor(async () => (await receipts(parent.id)).length === 3);
  const latestReceipt = (await receipts(parent.id)).at(-1);
  if (latestReceipt === undefined) throw new Error("結果がありません");
  await client.chats.setSideChatReceiptIncluded({
    id: parent.id,
    messageId: latestReceipt.id,
    includeInContext: true,
  });
  await send(client, parent.id, "結果を含めて続けて");
  expect((await historyOf(client, parent.id)).at(-1)).toContain(
    "<branch-summary>\n了解: サイドの次の調査\n</branch-summary>",
  );
  const deliveredResponse = (
    await client.chats.get({ id: parent.id })
  ).messages.at(-1);
  expect(
    (deliveredResponse?.metadata as ChatMessageMetadata | undefined)
      ?.sideContextReceiptKeys,
  ).toEqual([sideReceiptKey(latestReceipt.data) ?? "missing"]);
  await client.chats.setSideChatReceiptIncluded({
    id: parent.id,
    messageId: latestReceipt.id,
    includeInContext: false,
  });
  await send(client, parent.id, "もう一度");
  expect((await historyOf(client, parent.id)).at(-1)).toBe("了解: もう一度");
  const nextResponse = (await client.chats.get({ id: parent.id })).messages.at(
    -1,
  );
  expect(
    (nextResponse?.metadata as ChatMessageMetadata | undefined)
      ?.sideContextReceiptKeys,
  ).toEqual([]);
});

test("自動記録は既定で渡さず、手動マージで全質問を一度だけ取り込む（#1147）", async () => {
  const { client } = setup();
  const parent = await client.chats.create({});
  await send(client, parent.id, "親");
  const fork = (await client.chats.get({ id: parent.id })).messages.at(-1);
  if (!fork) throw Error("分岐点なし");
  const branchId = crypto.randomUUID();
  await client.chat.branch({
    parentId: parent.id,
    messageId: fork.id,
    branchId,
    message: userMessage("調査1"),
    selectBranch: false,
    sideDelivery: true,
  });
  await drain(await client.chat.reconnect({ chatId: branchId }));
  await send(client, branchId, "調査2");
  await waitFor(
    async () =>
      (await client.chats.get({ id: parent.id })).messages.filter(
        (m) => branchSummaryOf(m.parts)?.sideChat === "completed",
      ).length === 2,
  );
  await send(client, parent.id, "続き");
  expect((await historyOf(client, parent.id)).at(-1)).toBe("了解: 続き");
  const pair = { sourceChatId: branchId, targetChatId: parent.id };
  const draft = await client.chat.summarizeBranch(pair);
  expect(draft.questionCount).toBe(2);
  const input = {
    ...pair,
    fromMessageId: draft.fromMessageId,
    untilMessageId: draft.untilMessageId,
    summary: "調査の結論",
  };
  expect((await client.chat.mergeBranch(input)).created).toBe(true);
  expect((await client.chat.mergeBranch(input)).created).toBe(false);
  await send(client, parent.id, "確認");
  expect((await historyOf(client, parent.id)).at(-1)).toContain("調査の結論");
});

test("サイドチャット開始記録を個別に除外・再有効化できる（#1027）", async () => {
  const { client } = setup();
  const parent = await client.chats.create({});
  await send(client, parent.id, "親の設計案");
  const fork = (await client.chats.get({ id: parent.id })).messages.at(-1);
  if (fork === undefined) throw new Error("分岐点がありません");
  const branchId = crypto.randomUUID();
  await client.chat.branch({
    parentId: parent.id,
    messageId: fork.id,
    branchId,
    message: userMessage("開始記録の依頼"),
    selectBranch: false,
    sideDelivery: true,
  });
  await drain(await client.chat.reconnect({ chatId: branchId }));
  const receipts = async () =>
    (await client.chats.get({ id: parent.id })).messages.flatMap((message) => {
      const data = branchSummaryOf(message.parts);
      return data?.sideChat ? [{ id: message.id, data }] : [];
    });
  await waitFor(async () => (await receipts()).length === 2);
  const [started, result] = await receipts();
  if (started === undefined || result === undefined)
    throw new Error("実行記録がありません");
  const setStart = (includeInContext: boolean) =>
    client.chats.setSideChatReceiptIncluded({
      id: parent.id,
      messageId: started.id,
      includeInContext,
    });
  await setStart(false);
  expect((await receipts())[0]?.data).toMatchObject({
    includeInContext: false,
    sideChat: "started",
    sourceChatId: branchId,
    summary: started.data.summary,
  });
  await setStart(true);
  expect((await receipts())[0]?.data.includeInContext).toBe(true);
  await setStart(false);
  await client.chats.setSideChatReceiptIncluded({
    id: parent.id,
    messageId: result.id,
    includeInContext: true,
  });
  await send(client, parent.id, "結果だけを含める");
  const answer = (await historyOf(client, parent.id)).at(-1);
  expect(answer).not.toContain("開始記録です");
  expect(answer).toContain("了解: 開始記録の依頼");
  const response = (await client.chats.get({ id: parent.id })).messages.at(-1);
  expect(
    (response?.metadata as ChatMessageMetadata | undefined)
      ?.sideContextReceiptKeys,
  ).toEqual([sideReceiptKey(result.data) ?? "missing"]);
  expect((await receipts())[0]?.data.includeInContext).toBe(false);
});

test("長文の抜粋を残し、再起動後に要約を再開する。失敗後の再作成は除外設定を保持する", async () => {
  const dir = mkdtempSync(join(tmpdir(), "monet-side-"));
  try {
    const databasePath = join(dir, "snapshot.db");
    const { client, sqlite } = setup(async () => new Promise<string>(() => {}));
    const { id } = await client.chats.create({});
    await send(client, id, "リリース手順の確認");
    const fork = (await client.chats.get({ id })).messages.at(-1);
    if (!fork) throw new Error("分岐点なし");
    const branchId = crypto.randomUUID();
    await client.chat.branch({
      parentId: id,
      messageId: fork.id,
      branchId,
      message: userMessage(`${"確認項目を整理します。".repeat(110)}回答の末尾`),
      selectBranch: false,
      sideDelivery: true,
    });
    await drain(await client.chat.reconnect({ chatId: branchId }));
    const card = async (c: Client) =>
      (await c.chats.get({ id })).messages.flatMap((m) => {
        const data = branchSummaryOf(m.parts);
        return data?.sideChat === "completed"
          ? [{ messageId: m.id, ...data }]
          : [];
      });
    await waitFor(
      async () => (await card(client))[0]?.summaryState === "pending",
    );
    const original = (await card(client))[0];
    if (!original) throw new Error("結果なし");
    expect(original.summary.endsWith("…")).toBe(true);
    sqlite.run("VACUUM INTO ?", [databasePath]);
    const prompts: string[] = [];
    const retry = Promise.withResolvers<string>();
    const restarted = createTestContext({
      databasePath,
      query: createScriptedQuery(),
      summarizeBranch: async (prompt) => {
        prompts.push(prompt);
        if (prompts.length === 1) throw new Error("一時的な失敗");
        return retry.promise;
      },
    });
    const next = createRouterClient(router, { context: restarted.context });
    await waitFor(async () => (await card(next))[0]?.summaryState === "failed");
    expect(await card(next)).toEqual([{ ...original, summaryState: "failed" }]);
    expect(prompts[0]).toContain("回答の末尾");
    const input = { id, messageId: original.messageId };
    await expect(
      next.chats.retrySideSummary({ ...input, id: branchId }),
    ).rejects.toThrow();
    await next.chats.retrySideSummary(input);
    await expect(next.chats.retrySideSummary(input)).rejects.toThrow();
    await next.chats.setSideChatReceiptIncluded({
      ...input,
      includeInContext: false,
    });
    retry.resolve("手順を確認しました");
    await waitFor(
      async () => (await card(next))[0]?.summary === "手順を確認しました",
    );
    expect(await card(next)).toEqual([
      expect.objectContaining({
        messageId: original.messageId,
        includeInContext: false,
      }),
    ]);
    expect((await card(next))[0]?.summaryState).toBeUndefined();
    await expect(next.chats.retrySideSummary(input)).rejects.toThrow();
    expect(prompts).toHaveLength(2);
    restarted.sqlite.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ノート起点のサイドチャットは別スレッドのまま明示した会話にだけ開始・完了を記録する (#1100)", async () => {
  const { client, context } = setup();
  const task = await client.tasks.create({ name: "ノートと会話" });
  const unrelatedTask = await client.tasks.create({ name: "別タスク" });
  const parent = await client.chats.create({ taskId: task.id });
  const other = await client.chats.create({ taskId: task.id });
  const foreign = await client.chats.create({ taskId: unrelatedTask.id });
  const page = await client.wiki.create({
    taskId: task.id,
    title: "共有資料",
    body: "資料の内容",
    aliases: [],
  });
  await expect(
    client.wiki.ask({
      taskId: task.id,
      pageId: page.id,
      originChatId: foreign.id,
      message: userMessage("別タスクの親は指定できない"),
    }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  const first = userMessage("ノートについて確認");
  const { chatId } = await client.wiki.ask({
    taskId: task.id,
    pageId: page.id,
    originChatId: parent.id,
    message: first,
  });
  await drain(await client.chat.reconnect({ chatId }));
  const receipts = async (id: string) =>
    (await client.chats.get({ id })).messages.flatMap((message) => {
      const data = branchSummaryOf(message.parts);
      return data?.sideChat ? [{ id: message.id, data }] : [];
    });
  const source = await client.chats.get({ id: chatId });
  expect(source.chat.parentId).toBeNull();
  expect(source.chat.groupId).not.toBe(parent.groupId);
  await waitFor(async () => (await receipts(parent.id)).length === 2);
  const [start, result] = await receipts(parent.id);
  expect(start?.data).toMatchObject({
    sideChat: "started",
    sourceChatId: chatId,
    fromMessageId: first.id,
  });
  expect(result?.data).toMatchObject({
    sideChat: "completed",
    sourceChatId: chatId,
    questionText: "ノートについて確認",
  });
  expect(await receipts(other.id)).toEqual([]);
  expect(await receipts(chatId)).toEqual([]);
  if (!result) throw Error("結果記録がありません");
  context.chats.saveSideChatReceipt(parent.id, "duplicate", result.data);
  context.chats.saveSideChatReceipt(other.id, "wrong-parent", result.data);
  expect(await receipts(parent.id)).toHaveLength(2);
  expect(await receipts(other.id)).toHaveLength(0);
  await client.chats.setSideChatReceiptIncluded({
    id: parent.id,
    messageId: result.id,
    includeInContext: false,
  });
  expect((await receipts(parent.id))[1]?.data.includeInContext).toBe(false);
  const independent = await client.wiki.ask({
    taskId: task.id,
    pageId: page.id,
    message: userMessage("独立ノートから質問"),
  });
  await drain(await client.chat.reconnect(independent));
  expect(await receipts(parent.id)).toHaveLength(2);
  expect(await receipts(other.id)).toHaveLength(0);
  expect(await receipts(independent.chatId)).toHaveLength(0);
});

test("表示専用の結論は通常の要約を再利用し、長い回答の末尾も読み、引き継ぎと分ける（#1130）", async () => {
  const prompts: string[] = [];
  const ctx = createTestContext({
    query: createScriptedQuery(),
    summarize: async () => "通常の回答要約です。",
    summarizeBranch: async (prompt) => {
      prompts.push(prompt);
      return prompt.includes("回答全体を読み")
        ? "末尾の結論です。"
        : "引き継ぎ用の詳細です。";
    },
  });
  const client = createRouterClient(router, { context: ctx.context });
  const { id } = await client.chats.create({});
  await send(client, id, "リリースの確認");
  const fork = (await client.chats.get({ id })).messages.at(-1);
  if (!fork) throw new Error("分岐点なし");
  const branchId = crypto.randomUUID();
  const message = userMessage(
    `CIの失敗を調査してください。${"ログを確認しました。".repeat(910)}末尾で原因判明。`,
  );
  await client.chat.branch({
    parentId: id,
    messageId: fork.id,
    branchId,
    message,
    selectBranch: false,
    sideDelivery: true,
  });
  await drain(await client.chat.reconnect({ chatId: branchId }));
  const results = async () =>
    (await client.chats.get({ id })).messages.flatMap((m) => {
      const data = branchSummaryOf(m.parts);
      return data?.sideChat === "completed" ? [data] : [];
    });
  await waitFor(
    async () =>
      (await results())[0]?.preview?.state === "ready" &&
      !(await results())[0]?.summaryState,
  );
  expect((await results())[0]).toMatchObject({
    summary: "引き継ぎ用の詳細です。",
    preview: { state: "ready", text: "末尾の結論です。" },
  });
  expect(prompts.find((p) => p.includes("回答全体を読み"))).toContain(
    "末尾で原因判明。",
  );
  await send(
    client,
    branchId,
    "調査中です。追加で確認しました。問題は解消しました。",
  );
  await waitFor(async () => (await results())[1]?.preview?.state === "ready");
  expect((await results())[1]?.preview).toEqual({
    state: "ready",
    text: "通常の回答要約です。",
  });
  expect(prompts).toHaveLength(2);
  const firstResult = (await client.chats.get({ id })).messages.find(
    (m) => branchSummaryOf(m.parts)?.sideChat === "completed",
  );
  if (!firstResult) throw new Error("結果なし");
  await client.chats.setSideChatReceiptIncluded({
    id,
    messageId: firstResult.id,
    includeInContext: true,
  });
  await send(client, id, "続き");
  const answer = (await historyOf(client, id)).at(-1);
  expect(answer).toContain("引き継ぎ用の詳細です。");
  expect(answer).not.toContain("末尾の結論です。");
});
