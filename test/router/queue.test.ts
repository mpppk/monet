import { describe, expect, test } from "bun:test";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { createRouterClient } from "@orpc/server";
import type { QueueRepository } from "../../src/db/queue-repository.ts";
import type { QueryFunction } from "../../src/provider/index.ts";
import { router } from "../../src/router.ts";
import { createScriptedQuery } from "../e2e/scripted-query.ts";
import { createTestContext } from "../helpers/context.ts";
import { waitFor } from "../helpers/wait-for.ts";
import { loadFixture } from "../provider/fake-query.ts";

const setup = (
  options: {
    query?: QueryFunction;
    maxConcurrent?: number;
    steering?: boolean;
  } = {},
) => {
  const ctx = createTestContext({
    query: options.query ?? createScriptedQuery(),
    ...(options.steering === true ? { steering: true } : {}),
    ...(options.maxConcurrent === undefined
      ? {}
      : { maxConcurrent: options.maxConcurrent }),
  });
  const client = createRouterClient(router, { context: ctx.context });
  return { ...ctx, client };
};

type Client = ReturnType<typeof setup>["client"];

const message = (text: string, id: string = crypto.randomUUID()) => ({
  id,
  role: "user" as const,
  parts: [{ type: "text" as const, text }],
});

const textsOf = async (client: Client, chatId: string) =>
  (await client.chats.get({ id: chatId })).messages.map((m) =>
    (m.parts as { type: string; text?: string }[])
      .flatMap((p) => (p.type === "text" ? [p.text] : []))
      .join(""),
  );

/** ゆっくり流れる生成を始め、生成中になるまで待つ。 */
const startSlow = async (client: Client, chatId: string) => {
  const stream = await client.chat.send({
    chatId,
    message: message("ゆっくり数えて"),
  });
  const reading = (async () => {
    for await (const _ of stream) {
      // 読み切る
    }
  })();
  await waitFor(
    async () =>
      (await client.chats.get({ id: chatId })).chat.status === "running",
  );
  // Promise をそのまま返すと await で完了まで待ってしまうので、包んで返す
  return { reading };
};

const idle = (client: Client, chatId: string) =>
  waitFor(async () => {
    const { chat, messages } = await client.chats.get({ id: chatId });
    const { items } = await client.queue.list({ chatId });
    return (
      chat.status !== "running" &&
      items.length === 0 &&
      messages.at(-1)?.role === "assistant"
    );
  }, 15_000);

describe("予約したメッセージ（#102）", () => {
  test("生成中に 2 件予約すると、割り込まずに回答のあと順に送る（会話を引き継ぐ）", async () => {
    const { client } = setup();
    const chat = await client.chats.create({});
    const { reading } = await startSlow(client, chat.id);
    await client.queue.add({ chatId: chat.id, message: message("予約1") });
    await client.queue.add({ chatId: chat.id, message: message("予約2") });
    expect(
      (await client.queue.list({ chatId: chat.id })).items.map((i) => i.status),
    ).toEqual(["pending", "pending"]);
    // 生成中は送らない
    expect(await textsOf(client, chat.id)).toEqual(["ゆっくり数えて"]);

    await reading;
    await idle(client, chat.id);
    const texts = await textsOf(client, chat.id);
    expect(texts.slice(2)).toEqual([
      "予約1",
      "了解: 予約1",
      "予約2",
      "了解: 予約2",
    ]);
  }, 20_000);

  /** 未読の印が付いた回答の質問と印。 */
  const unreadAnswers = async (client: Client, chatId: string) =>
    (await client.chats.get({ id: chatId })).messages.flatMap((m) => {
      const token = (m.metadata as { unreadAnswerToken?: string } | undefined)
        ?.unreadAnswerToken;
      return token === undefined ? [] : [{ questionId: m.id, token }];
    });

  test("予約の自動送信で折りたたまれる回答ごとに未読の印を残し、開いた回答だけ既読にする", async () => {
    const { client } = setup();
    const chat = await client.chats.create({});
    const { reading } = await startSlow(client, chat.id);
    await client.queue.add({
      chatId: chat.id,
      message: message("予約1", "q1"),
    });
    await client.queue.add({
      chatId: chat.id,
      message: message("予約2", "q2"),
    });
    await reading;
    await idle(client, chat.id);

    const [first, second, ...rest] = await unreadAnswers(client, chat.id);
    const slow = (await client.chats.get({ id: chat.id })).messages[0];
    expect(first?.questionId).toBe(slow?.id ?? "");
    expect(second?.questionId).toBe("q1");
    expect(rest).toEqual([]);
    if (first === undefined || second === undefined) throw new Error("no mark");

    // 会話を既読にしても、回答ごとの印は残る。回答を既読にしても、会話の印は変えない
    const before = (await client.chats.get({ id: chat.id })).chat.unreadToken;
    expect(before).toBeString();
    await client.chats.markAnswerRead({ id: chat.id, ...first });
    expect((await client.chats.get({ id: chat.id })).chat.unreadToken).toBe(
      before as string,
    );
    await client.chats.markRead({ id: chat.id, token: before as string });
    expect(await unreadAnswers(client, chat.id)).toEqual([second]);
    // 古い印では消さない
    await client.chats.markAnswerRead({
      id: chat.id,
      questionId: "q1",
      token: first.token,
    });
    expect(await unreadAnswers(client, chat.id)).toEqual([second]);

    // 分岐した会話には、分岐元の印を引き継がない
    const last = (await client.chats.get({ id: chat.id })).messages.at(-1);
    const branchId = crypto.randomUUID();
    await client.chat.branch({
      parentId: chat.id,
      messageId: last?.id ?? "",
      branchId,
      message: message("分岐"),
    });
    await idle(client, branchId);
    expect(await unreadAnswers(client, branchId)).toEqual([]);
  }, 20_000);

  test("通常の送信と、今の回答を止めて「すぐに送る」では未読の印を付けない", async () => {
    const { client } = setup();
    const chat = await client.chats.create({});
    for (const text of ["1つ目", "2つ目"]) {
      const stream = await client.chat.send({
        chatId: chat.id,
        message: message(text),
      });
      for await (const _ of stream) {
        // 読み切る
      }
      await idle(client, chat.id);
    }
    const { reading } = await startSlow(client, chat.id);
    await client.queue.sendNow({ chatId: chat.id, message: message("急ぎ") });
    await reading;
    await idle(client, chat.id);
    expect(await unreadAnswers(client, chat.id)).toEqual([]);
  }, 20_000);

  test("上限で待つ間に既読になった回答には、未読の印を付けない", async () => {
    const { client } = setup({ maxConcurrent: 1 });
    const a = await client.chats.create({});
    const b = await client.chats.create({});
    await client.queue.add({ chatId: b.id, message: message("B の質問") });
    await idle(client, b.id);
    const { reading } = await startSlow(client, a.id);
    const { unreadToken } = (await client.chats.get({ id: b.id })).chat;
    await client.chats.markRead({ id: b.id, token: unreadToken as string });
    await client.queue.add({ chatId: b.id, message: message("B の予約") });
    await reading;
    await idle(client, b.id);
    expect(await textsOf(client, b.id)).toContain("了解: B の予約");
    expect(await unreadAnswers(client, b.id)).toEqual([]);
  }, 20_000);

  test("「再開」した予約は、上限で待ってから送っても、直前の回答に未読の印を付けない", async () => {
    const { client } = setup({ maxConcurrent: 1 });
    const a = await client.chats.create({});
    const b = await client.chats.create({});
    const stopped = await startSlow(client, b.id);
    await client.queue.add({ chatId: b.id, message: message("B の予約") });
    await client.chat.stop({ chatId: b.id });
    await stopped.reading;
    await waitFor(
      async () => (await client.queue.list({ chatId: b.id })).paused,
    );
    const { reading } = await startSlow(client, a.id);
    await client.queue.resume({ chatId: b.id });
    expect((await client.queue.list({ chatId: b.id })).items).toHaveLength(1);
    await reading;
    await idle(client, b.id);
    expect(await textsOf(client, b.id)).toContain("了解: B の予約");
    expect(await unreadAnswers(client, b.id)).toEqual([]);
  }, 20_000);

  test("生成中でなければ、予約はすぐ送る", async () => {
    const { client } = setup();
    const chat = await client.chats.create({});
    await client.queue.add({ chatId: chat.id, message: message("すぐ") });
    await idle(client, chat.id);
    expect(await textsOf(client, chat.id)).toEqual(["すぐ", "了解: すぐ"]);
  }, 20_000);

  test("承認待ちの間は送らない", async () => {
    const { client, approvals } = setup();
    const chat = await client.chats.create({});
    const stream = await client.chat.send({
      chatId: chat.id,
      message: message("承認して"),
    });
    const chunks: unknown[] = [];
    const reading = (async () => {
      for await (const chunk of stream) chunks.push(chunk);
    })();
    await waitFor(
      async () =>
        (await client.chats.get({ id: chat.id })).chat.status ===
        "awaiting_approval",
    );
    await client.queue.add({ chatId: chat.id, message: message("許可の次") });
    await Bun.sleep(100);
    expect(await textsOf(client, chat.id)).toEqual(["承認して"]);

    const pending = chunks.find(
      (c) => (c as { type?: string }).type === "data-approval",
    ) as { data: { approvalId: string } };
    await client.approvals.respond({
      chatId: chat.id,
      approvalId: pending.data.approvalId,
      behavior: "allow",
    });
    await reading;
    await idle(client, chat.id);
    expect((await textsOf(client, chat.id)).slice(-2)).toEqual([
      "許可の次",
      "了解: 許可の次",
    ]);
    expect(approvals).toBeDefined();
  }, 20_000);

  test("停止すると一時停止し、残りを編集・取り消しして再開できる", async () => {
    const { client } = setup();
    const chat = await client.chats.create({});
    const { reading } = await startSlow(client, chat.id);
    const a = await client.queue.add({
      chatId: chat.id,
      message: message("A"),
    });
    const b = await client.queue.add({
      chatId: chat.id,
      message: message("B"),
    });
    await client.chat.stop({ chatId: chat.id });
    await reading;
    await waitFor(
      async () => (await client.queue.list({ chatId: chat.id })).paused,
    );
    await Bun.sleep(50);
    expect(await textsOf(client, chat.id)).not.toContain("A");

    await client.queue.update({ id: a.id, text: "A を書き換え" });
    await client.queue.remove({ id: b.id });
    await client.queue.resume({ chatId: chat.id });
    await idle(client, chat.id);
    const texts = await textsOf(client, chat.id);
    expect(texts.slice(-2)).toEqual(["A を書き換え", "了解: A を書き換え"]);
    expect(texts).not.toContain("B");
    expect((await client.queue.list({ chatId: chat.id })).paused).toBe(false);
  }, 20_000);

  test("エラーで終わると一時停止する", async () => {
    let fail = false;
    const scripted = createScriptedQuery();
    const { client } = setup({
      query: (params) => {
        if (fail) throw new Error("boom");
        return scripted(params);
      },
    });
    const chat = await client.chats.create({});
    fail = true;
    const stream = await client.chat.send({
      chatId: chat.id,
      message: message("失敗する"),
    });
    await client.queue.add({ chatId: chat.id, message: message("あと") });
    for await (const _ of stream) {
      // 読み切る
    }
    await waitFor(
      async () => (await client.queue.list({ chatId: chat.id })).paused,
    );
    fail = false;
    await client.queue.resume({ chatId: chat.id });
    await idle(client, chat.id);
    expect((await textsOf(client, chat.id)).slice(-2)).toEqual([
      "あと",
      "了解: あと",
    ]);
  }, 20_000);

  test("同時生成の上限に当たったら待ち、空きが出たら送る", async () => {
    const { client } = setup({ maxConcurrent: 1 });
    const a = await client.chats.create({});
    const b = await client.chats.create({});
    const { reading } = await startSlow(client, a.id);
    await client.queue.add({ chatId: b.id, message: message("B の予約") });
    await Bun.sleep(50);
    expect(
      (await client.queue.list({ chatId: b.id })).items.map((i) => i.status),
    ).toEqual(["pending"]);
    await reading;
    await idle(client, b.id);
    expect(await textsOf(client, b.id)).toEqual(["B の予約", "了解: B の予約"]);
  }, 20_000);

  test("サーバ再起動では、送信済みの予約は消し、分からないものは保留にして一時停止する", async () => {
    const { client, queue, context } = setup();
    const chat = await client.chats.create({});
    for await (const _ of await client.chat.send({
      chatId: chat.id,
      message: message("送った", "sent-id"),
    })) {
      // 読み切る
    }
    const q = queue as QueueRepository;
    q.add({ id: "sent-id", chatId: chat.id, parts: [] });
    q.setStatus("sent-id", "sending");
    context.chats.saveMessage(chat.id, {
      id: "steered-answer",
      role: "assistant",
      parts: [
        {
          type: "data-steer",
          id: "steered-id",
          data: { id: "steered-id", text: "取り込み済み" },
        },
      ],
    });
    q.add({
      id: "steered-id",
      chatId: chat.id,
      parts: message("取り込み済み").parts,
    });
    q.setStatus("steered-id", "sending");
    q.add({ id: "unknown-id", chatId: chat.id, parts: message("不明").parts });
    q.setStatus("unknown-id", "sending");
    q.add({ id: "pending-id", chatId: chat.id, parts: message("待ち").parts });
    q.recover();

    const after = await client.queue.list({ chatId: chat.id });
    expect(after.paused).toBe(true);
    expect(after.items.map((i) => [i.id, i.status])).toEqual([
      ["unknown-id", "held"],
      ["pending-id", "pending"],
    ]);

    // 保留を確かめて送信待ちに戻し、再開すると順に送る（重複しない）
    await client.queue.release({ id: "unknown-id" });
    await client.queue.resume({ chatId: chat.id });
    await idle(client, chat.id);
    const texts = await textsOf(client, chat.id);
    expect(texts.filter((t) => t === "送った")).toHaveLength(1);
    expect(texts.slice(-4)).toEqual([
      "不明",
      "了解: 不明",
      "待ち",
      "了解: 待ち",
    ]);
  });
});

describe("すぐに送る・予約のマージ（#444）", () => {
  test("生成中に「すぐに送る」と、今の回答を止めて先に送り、ほかの予約はそのあとに順に送る", async () => {
    const { client } = setup();
    const chat = await client.chats.create({});
    const { reading } = await startSlow(client, chat.id);
    await client.queue.add({ chatId: chat.id, message: message("A") });
    await client.queue.add({ chatId: chat.id, message: message("B") });
    await client.queue.sendNow({ chatId: chat.id, message: message("急ぎ") });
    await reading;
    await idle(client, chat.id);
    const texts = await textsOf(client, chat.id);
    const urgent = texts.indexOf("急ぎ");
    // 止めた回答（途中まで）の次に、急ぎ・A・B の順に送る
    expect(urgent).toBe(2);
    expect(texts[1]).not.toContain("40");
    expect(texts.slice(urgent)).toEqual([
      "急ぎ",
      "了解: 急ぎ",
      "A",
      "了解: A",
      "B",
      "了解: B",
    ]);
    // 止めても一時停止しない
    expect((await client.queue.list({ chatId: chat.id })).paused).toBe(false);
  }, 20_000);

  test("一時停止中でも「すぐに送る」はそのメッセージだけ送り、残りの予約は一時停止のまま", async () => {
    const { client } = setup();
    const chat = await client.chats.create({});
    const { reading } = await startSlow(client, chat.id);
    await client.queue.add({ chatId: chat.id, message: message("A") });
    await client.chat.stop({ chatId: chat.id });
    await reading;
    await waitFor(
      async () => (await client.queue.list({ chatId: chat.id })).paused,
    );
    await client.queue.sendNow({ chatId: chat.id, message: message("急ぎ") });
    await waitFor(async () => {
      const texts = await textsOf(client, chat.id);
      return texts.at(-1) === "了解: 急ぎ";
    }, 15_000);
    await Bun.sleep(100);
    const after = await client.queue.list({ chatId: chat.id });
    expect(after.paused).toBe(true);
    expect(after.items).toHaveLength(1);
    expect(await textsOf(client, chat.id)).not.toContain("A");
  }, 20_000);

  test("送信待ちの予約だけを指定して一時停止中に送れる", async () => {
    const { client, queue } = setup();
    const chat = await client.chats.create({});
    const q = queue as QueueRepository;
    q.setPaused(chat.id, true);
    const add = (text: string) =>
      client.queue.add({ chatId: chat.id, message: message(text) });
    const first = await add("待ち");
    const urgent = await add("急ぎ");
    const held = await add("保留");
    const sending = await add("送信中");
    q.setStatus(held.id, "held");
    q.setStatus(sending.id, "sending");

    for (const id of [held.id, sending.id]) {
      await expect(client.queue.sendItemNow({ id })).rejects.toMatchObject({
        code: "CONFLICT",
      });
    }
    await client.queue.sendItemNow({ id: urgent.id });
    await waitFor(
      async () => (await textsOf(client, chat.id)).at(-1) === "了解: 急ぎ",
    );
    const after = await client.queue.list({ chatId: chat.id });
    expect(after.paused).toBe(true);
    expect(after.items.map((item) => [item.id, item.status])).toEqual([
      [first.id, "pending"],
      [held.id, "held"],
      [sending.id, "sending"],
    ]);
  });

  test("予約 A・B・C の A と B をマージすると「A＋B」「C」になり、1 つの質問として送ってから C を送る", async () => {
    const { client } = setup();
    const chat = await client.chats.create({});
    const { reading } = await startSlow(client, chat.id);
    const a = await client.queue.add({
      chatId: chat.id,
      message: message("A"),
    });
    const b = await client.queue.add({
      chatId: chat.id,
      message: message("B"),
    });
    const c = await client.queue.add({
      chatId: chat.id,
      message: message("C"),
    });
    // 選んだ順によらず、送る順でつなぎ、最初の予約の位置に置く
    const merged = await client.queue.merge({
      chatId: chat.id,
      ids: [b.id, a.id],
    });
    expect(merged.id).toBe(a.id);
    const listed = await client.queue.list({ chatId: chat.id });
    expect(listed.items.map((item) => [item.id, item.parts])).toEqual([
      [a.id, [{ type: "text", text: "A\n\nB" }]],
      [c.id, [{ type: "text", text: "C" }]],
    ]);

    await reading;
    await idle(client, chat.id);
    expect((await textsOf(client, chat.id)).slice(2)).toEqual([
      "A\n\nB",
      "了解: A\n\nB",
      "C",
      "了解: C",
    ]);
  }, 20_000);

  test("送信中・保留の予約や、ほかの会話の予約はマージできない", async () => {
    const { client, queue } = setup();
    const chat = await client.chats.create({});
    const other = await client.chats.create({});
    const q = queue as QueueRepository;
    await client.queue.add({ chatId: chat.id, message: message("最初") });
    await idle(client, chat.id);
    const { reading } = await startSlow(client, chat.id);
    const a = await client.queue.add({
      chatId: chat.id,
      message: message("A"),
    });
    const b = await client.queue.add({
      chatId: chat.id,
      message: message("B"),
    });
    q.add({ id: "other-id", chatId: other.id, parts: message("別").parts });
    await expect(
      client.queue.merge({ chatId: chat.id, ids: [a.id, "other-id"] }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    q.setStatus(b.id, "held");
    await expect(
      client.queue.merge({ chatId: chat.id, ids: [a.id, b.id] }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      client.queue.merge({ chatId: chat.id, ids: [a.id] }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(
      (await client.queue.list({ chatId: chat.id })).items.map((i) => i.id),
    ).toEqual([a.id, b.id]);
    await client.chat.stop({ chatId: chat.id });
    await reading;
  }, 20_000);
});

describe("予約を差し込む（#761）", () => {
  const setupSteering = async (accept: boolean) => {
    const events = await loadFixture("text-partial");
    const scripted = createScriptedQuery();
    let first = true;
    return setup({
      steering: true,
      query: (params) => {
        if (!first) return scripted(params);
        first = false;
        return (async function* () {
          if (typeof params.prompt === "string")
            throw new Error("入力が開いていません");
          const messages = params.prompt[Symbol.asyncIterator]();
          const initial = await messages.next();
          yield {
            type: "command_lifecycle",
            state: "started",
            command_uuid: initial.value?.uuid,
          } as unknown as SDKMessage;
          const inserted = await messages.next();
          if (accept) {
            yield {
              type: "command_lifecycle",
              state: "started",
              command_uuid: inserted.value?.uuid,
            } as unknown as SDKMessage;
          }
          for (const event of events)
            if (event.type !== "__error__") yield event;
        })();
      },
    });
  };

  test("取り込まれた予約は回答の一部として保存し、同じ質問を送り直さない", async () => {
    const { client } = await setupSteering(true);
    const chat = await client.chats.create({});
    const { reading } = await startSlow(client, chat.id);
    const slash = await client.queue.add({
      chatId: chat.id,
      message: message("/compact"),
    });
    await expect(client.queue.steer({ id: slash.id })).rejects.toThrow();
    await client.queue.remove({ id: slash.id });
    const queued = await client.queue.add({
      chatId: chat.id,
      message: message("続きを確認"),
    });
    await client.queue.steer({ id: queued.id });
    await reading;
    await idle(client, chat.id);
    const messages = (await client.chats.get({ id: chat.id })).messages;
    expect(messages.map((item) => item.role)).toEqual(["user", "assistant"]);
    await expect(client.chat.regenerate({ chatId: chat.id })).rejects.toThrow(
      "差し込んだメッセージを含む回答は再生成できません。",
    );
    expect(messages.at(-1)?.parts).toContainEqual(
      expect.objectContaining({
        type: "data-steer",
        data: { id: queued.id, text: "続きを確認" },
      }),
    );
  });

  test("受領されたか確認できなかった予約は次の質問として送る", async () => {
    const { client } = await setupSteering(false);
    const chat = await client.chats.create({});
    const { reading } = await startSlow(client, chat.id);
    const queued = await client.queue.add({
      chatId: chat.id,
      message: message("次の質問"),
    });
    await client.queue.steer({ id: queued.id });
    await reading;
    await idle(client, chat.id);
    expect((await textsOf(client, chat.id)).slice(-2)).toEqual([
      "次の質問",
      "了解: 次の質問",
    ]);
  });
});
