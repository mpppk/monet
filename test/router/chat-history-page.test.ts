import { beforeEach, describe, expect, test } from "bun:test";
import { createRouterClient, type RouterClient } from "@orpc/server";
import { Result } from "@praha/byethrow";
import {
  HISTORY_PAGE_EXTRA,
  HISTORY_PAGE_SIZE,
} from "../../src/chat/history-page.ts";
import type { ChatRepository } from "../../src/db/chat-repository.ts";
import { type Router, router } from "../../src/router.ts";
import { createTestContext } from "../helpers/context.ts";

let client: RouterClient<Router>;
let repo: ChatRepository;
let cosId: string;

beforeEach(async () => {
  const { context, chats } = createTestContext();
  repo = chats;
  client = createRouterClient(router, { context });
  const environment = await client.environments.create({
    name: "環境",
    directories: [process.cwd()],
  });
  cosId = (await client.environments.openCos({ id: environment.id })).id;
});

const user = (chatId: string, id: string, event = false) =>
  Result.unwrap(
    repo.saveMessage(chatId, {
      id,
      role: "user",
      parts: [
        {
          type: "data-sender",
          data: event ? { by: "event", targets: [] } : { by: "user" },
        },
        { type: "text", text: id },
      ],
    }),
  );
const answer = (chatId: string, id: string, costUsd = 1) =>
  Result.unwrap(
    repo.saveMessage(chatId, {
      id,
      role: "assistant",
      parts: [{ type: "text", text: id }],
      metadata: { claudeCode: { costUsd, durationMs: 10 } },
      sdkUuid: `uuid-${id}`,
    }),
  );
const note = (chatId: string, id: string) =>
  Result.unwrap(
    repo.saveMessage(chatId, {
      id,
      role: "assistant",
      parts: [
        {
          type: "data-thread-note",
          data: {
            kind: "note",
            title: "記録",
            body: id,
            createdAt: new Date(0).toISOString(),
          },
        },
      ],
    }),
  );
const talk = (chatId: string, turns: number) => {
  for (let n = 1; n <= turns; n++) {
    user(chatId, `q${n}`);
    answer(chatId, `a${n}`);
  }
};
const idsOf = (result: { messages: { id: string }[] }) =>
  result.messages.map(({ id }) => id);

describe("CoS のスレッドの履歴の分割", () => {
  test("最新の一部から最古まで、重複も欠落もなくさかのぼれる", async () => {
    talk(cosId, 50);
    const all = idsOf(await client.chats.get({ id: cosId }));
    expect(all).toHaveLength(100);

    let result = await client.chats.get({ id: cosId, page: {} });
    expect(result.messages).toHaveLength(HISTORY_PAGE_SIZE);
    expect(result.page?.older).toMatchObject({
      count: 100 - HISTORY_PAGE_SIZE,
      usage: { costUsd: 30, durationMs: 300 },
    });
    let loaded = idsOf(result);
    while ((result.page?.older.count ?? 0) > 0) {
      result = await client.chats.get({
        id: cosId,
        page: { before: loaded[0] },
      });
      expect(result.messages.length).toBeLessThanOrEqual(HISTORY_PAGE_SIZE);
      expect(result.messages[0]?.role).toBe("user");
      loaded = [...idsOf(result), ...loaded];
    }
    expect(loaded).toEqual(all);
    expect(result.page?.older.usage.costUsd).toBeUndefined();
  });

  test("質問の途中で切らず、直前の質問から渡す", async () => {
    talk(cosId, 5);
    user(cosId, "q6");
    for (let n = 1; n <= HISTORY_PAGE_SIZE - 1; n++) note(cosId, `n${n}`);
    answer(cosId, "a6");
    answer(cosId, "a6-2");
    const result = await client.chats.get({ id: cosId, page: {} });
    expect(result.messages[0]?.id).toBe("q6");
  });

  test("自動通知が続いても、直近のやり取りを含める。際限なくはさかのぼらない", async () => {
    talk(cosId, 5);
    for (let n = 1; n <= 50; n++) user(cosId, `e${n}`, true);
    const ids = idsOf(await client.chats.get({ id: cosId, page: {} }));
    expect(ids).toContain("a5");
    expect(ids).toContain("e50");

    for (let n = 51; n <= 500; n++) user(cosId, `e${n}`, true);
    const capped = await client.chats.get({ id: cosId, page: {} });
    expect(capped.messages.length).toBeLessThanOrEqual(
      HISTORY_PAGE_EXTRA + HISTORY_PAGE_SIZE,
    );
  });

  test("指定した発言までさかのぼる。無い発言なら最新の一部だけを渡す", async () => {
    talk(cosId, 100);
    const found = await client.chats.get({
      id: cosId,
      page: { through: "a20" },
    });
    expect(found.page?.target).toBe("a20");
    expect(idsOf(found)[0]).toBe("q15");
    expect(idsOf(found).at(-1)).toBe("a100");
    // 画面にある範囲の前から、指定した発言までだけを渡す
    const between = await client.chats.get({
      id: cosId,
      page: { before: "q90", through: "a20" },
    });
    expect(between.page?.target).toBe("a20");
    expect(idsOf(between)[0]).toBe("q15");
    expect(idsOf(between).at(-1)).toBe("a89");
    const missing = await client.chats.get({
      id: cosId,
      page: { through: "missing" },
    });
    expect(missing.page?.target).toBeUndefined();
    expect(missing.messages).toHaveLength(HISTORY_PAGE_SIZE);
  });

  test("画面にある範囲を読み直す。範囲の先頭が消えていたら、最新の一部を渡す", async () => {
    talk(cosId, 50);
    const kept = await client.chats.get({ id: cosId, page: { from: "q10" } });
    expect(idsOf(kept)[0]).toBe("q10");
    expect(kept.page?.older.count).toBe(18);
    const gone = await client.chats.get({ id: cosId, page: { from: "gone" } });
    expect(gone.messages).toHaveLength(HISTORY_PAGE_SIZE);
    // 前の履歴として足すと重なるので、何も渡さない
    const stale = await client.chats.get({
      id: cosId,
      page: { before: "gone" },
    });
    expect(stale.messages).toEqual([]);
  });

  test("CoS のスレッドの分岐では、引き継いだ範囲を件数に含め、分岐元の回答も探せる", async () => {
    talk(cosId, 50);
    const { chat, messages } = Result.unwrap(repo.getChat(cosId));
    const fork = messages.at(-1);
    if (fork === undefined) throw new Error("回答がありません");
    const branch = Result.unwrap(
      repo.createBranch({
        id: "branch",
        parent: chat,
        forkMessageId: fork.id,
        upToSeq: fork.seq,
        branchTitle: "分岐",
        forkSessionId: "session",
        forkFromUuid: "uuid",
        model: "sonnet",
        effort: null,
        selectBranch: false,
      }),
    );
    user(branch.id, "own");
    const result = await client.chats.get({
      id: branch.id,
      page: { through: fork.id },
    });
    expect(result.messages.length).toBeLessThan(HISTORY_PAGE_SIZE + 2);
    expect(result.page?.firstQuestion?.id).toBe("own");
    expect(result.page?.target).toBe(result.messages.at(-2)?.id);
    expect((result.page?.older.count ?? 0) + result.messages.length).toBe(101);
  });

  test("CoS 以外の会話と、範囲を指定しない取得は、全件を渡す", async () => {
    const chat = await client.chats.create({});
    talk(chat.id, 50);
    const paged = await client.chats.get({ id: chat.id, page: {} });
    expect(paged.messages).toHaveLength(100);
    expect(paged.page).toBeUndefined();
  });

  test("空の会話でも取得できる", async () => {
    const empty = await client.chats.get({ id: cosId, page: {} });
    expect(empty.messages).toEqual([]);
    expect(empty.page?.older.count).toBe(0);
  });
});
