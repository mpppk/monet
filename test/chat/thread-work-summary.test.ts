import { expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { createThreadWorkSummaries } from "../../src/chat/thread-work-summary.ts";
import { createChatRepository } from "../../src/db/chat-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import { createTaskRepository } from "../../src/db/task-repository.ts";

import { listTaskThreads } from "../../src/mcp/thread-work-summary-tools.ts";

const unwrap = <T>(result: Result.Result<T, unknown>): T => {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
};

const setup = () => {
  const { db } = unwrap(openDatabase(":memory:"));
  const chats = createChatRepository(db);
  const tasks = createTaskRepository(db);
  const task = unwrap(tasks.createTask({ name: "配信経路" }));
  const foreignTask = unwrap(tasks.createTask({ name: "ほかのタスク" }));
  const newChat = (name: string, taskId = task.id) => {
    const chat = unwrap(chats.createChat({ cwd: "/e2e", taskId }));
    unwrap(chats.setGroupTitle(chat.groupId, name));
    return chat;
  };
  const turn = (chatId: string, question: string, answer: string) => {
    unwrap(
      chats.saveMessage(chatId, {
        id: crypto.randomUUID(),
        role: "user",
        parts: [{ type: "text", text: question }],
      }),
    );
    return unwrap(
      chats.saveMessage(chatId, {
        id: crypto.randomUUID(),
        role: "assistant",
        parts: [{ type: "text", text: answer }],
      }),
    );
  };
  const source = newChat("経緯");
  const reader = newChat("振り返り");
  return { db, chats, task, foreignTask, newChat, turn, source, reader };
};

const unpack = (prompt: string) =>
  JSON.parse(prompt.split("\n")[1] ?? "{}") as {
    previousSummary: string | null;
    transcript: string;
  };

test("作業サマリの初回取得と差分更新、生成中の既存サマリ、別タスクとの分離（#581）", async () => {
  const { db, chats, newChat, turn, foreignTask, source, reader } = setup();
  const inputs: ReturnType<typeof unpack>[] = [];
  const summaries = createThreadWorkSummaries({
    db,
    chats,
    origin: () => "http://127.0.0.1:4321",
    summarize: async (prompt) => {
      const input = unpack(prompt);
      inputs.push(input);
      return inputs.length === 1
        ? "CI のエラーを調査しました。"
        : "修正して CI が通過しました。";
    },
  });
  const foreign = newChat("別タスクの会話", foreignTask.id);
  turn(foreign.id, "別タスクの質問", "別タスクの回答");
  turn(source.id, "CI のエラーを調査", "失敗箇所を特定した");
  expect(await summaries.list(reader.id, 0, 6)).toMatchObject({
    conversations: [
      {
        title: "経緯",
        status: "idle",
        summary: "CI のエラーを調査しました。",
        url: `http://127.0.0.1:4321/c/${source.id}`,
      },
    ],
  });
  expect(inputs).toHaveLength(1);
  expect(inputs[0]?.previousSummary).toBeNull();

  unwrap(chats.setStatus(source.id, "running"));
  expect(await summaries.list(reader.id, 0, 6)).toMatchObject({
    conversations: [
      { status: "running", summary: "CI のエラーを調査しました。" },
    ],
  });
  expect(inputs).toHaveLength(1);
  turn(
    source.id,
    "変更して再確認",
    "CI が通った https://github.com/example/project/pull/42",
  );
  expect((await summaries.refresh(source.id))?.summary).toBe(
    "修正して CI が通過しました。",
  );
  expect(inputs[1]?.previousSummary).toBe("CI のエラーを調査しました。");
  expect(inputs[1]?.transcript).toContain(
    "https://github.com/example/project/pull/42",
  );
  expect(inputs[1]?.transcript).not.toContain("失敗箇所を特定した");
});

test("古い履歴の編集と分岐を区別し、遅れて終わった生成で上書きしない（#581）", async () => {
  const { db, chats, turn, source, reader } = setup();
  const waiting = Promise.withResolvers<string>();
  const sourceAnswer = turn(source.id, "方式 A を調査", "方式 A で進める");
  const branch = unwrap(
    chats.createBranch({
      id: crypto.randomUUID(),
      parent: source,
      forkMessageId: sourceAnswer.id,
      upToSeq: sourceAnswer.seq,
      forkSessionId: "session",
      forkFromUuid: "message",
      branchTitle: "別案を検討",
      model: "default",
      effort: null,
      selectBranch: false,
    }),
  );
  turn(branch.id, "方式 C を調査", "方式 C に変更する");
  const inputs: ReturnType<typeof unpack>[] = [];
  const summaries = createThreadWorkSummaries({
    db,
    chats,
    origin: () => "",
    summarize: (prompt) => {
      const input = unpack(prompt);
      inputs.push(input);
      if (input.transcript.includes("方式 C"))
        return Promise.resolve("分岐では方式 C を採用。");
      if (input.transcript.includes("方式 B"))
        return Promise.resolve("元の会話では方式 B を採用。");
      return waiting.promise;
    },
  });
  const old = summaries.refresh(source.id);
  unwrap(chats.deleteMessagesFrom(source.id, 0));
  turn(source.id, "方式 B を調査", "方式 B を採用する");
  await summaries.refresh(source.id);
  await summaries.refresh(branch.id);
  waiting.resolve("古い方式 A の要約");
  await old;
  const result = await summaries.list(reader.id, 0, 6);
  expect(result?.conversations).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        conversation: "元の会話",
        summary: "元の会話では方式 B を採用。",
      }),
      expect.objectContaining({
        conversation: "別案を検討",
        summary: "分岐では方式 C を採用。",
      }),
    ]),
  );
  expect(inputs[1]).toMatchObject({ previousSummary: null });
  expect(inputs[2]?.transcript).toContain("方式 A で進める");
  expect(inputs[2]?.transcript).toContain("方式 C に変更する");
});

test("保存済みの履歴を編集すると全体を要約し直し、失敗時は前回の保存内容を使う（#581）", async () => {
  const { db, chats, turn, source, reader } = setup();
  let fail = false;
  const inputs: ReturnType<typeof unpack>[] = [];
  const summaries = createThreadWorkSummaries({
    db,
    chats,
    origin: () => "",
    summarize: async (prompt) => {
      const input = unpack(prompt);
      inputs.push(input);
      if (fail) throw new Error("作業サマリの生成に失敗");
      return input.transcript.includes("修正後")
        ? "修正後の作業サマリ"
        : "最初の作業サマリ";
    },
  });
  turn(source.id, "最初の質問", "最初の回答");
  const original = await summaries.refresh(source.id);
  expect(original?.summary).toBe("最初の作業サマリ");

  unwrap(chats.deleteMessagesFrom(source.id, 0));
  turn(source.id, "修正後の質問", "修正後の回答");
  fail = true;
  await summaries.refresh(source.id);
  expect(await summaries.list(reader.id, 0, 6)).toMatchObject({
    conversations: [
      {
        summary: original?.summary,
        summaryUpdatedAt: original?.updatedAt.toISOString(),
      },
    ],
  });
  await summaries.refresh(source.id);
  fail = false;
  expect((await summaries.refresh(source.id))?.summary).toBe(
    "修正後の作業サマリ",
  );
  expect(inputs.at(-1)).toMatchObject({ previousSummary: null });
  expect(inputs.at(-1)?.transcript).not.toContain("最初の回答");
});

test("一覧は500文字までで、同じタスクの別スレッドだけ全文を指定できる（#1219）", async () => {
  const { db, chats, source, reader, turn, newChat, foreignTask } = setup();
  const foreign = newChat("別タスク", foreignTask.id);
  const other = newChat("次のスレッド");
  const text = "📘".repeat(500);
  turn(source.id, "質問", "回答");
  turn(other.id, "別の質問", "別の回答");
  const summaries = createThreadWorkSummaries({
    db,
    chats,
    origin: () => "",
    summarize: async (prompt) =>
      unpack(prompt).transcript.includes("別の質問") ? text : `${text}続き`,
  });
  const list = listTaskThreads(summaries, reader.id);
  const read = async (args: Parameters<typeof list>[0]) =>
    JSON.parse((await list(args)).content[0]?.text ?? "{}");
  const first = await read({ limit: 1 });
  expect(first).toMatchObject({ total: 2, nextOffset: 1 });
  expect(first.next).toContain("offset");
  const last = await read({ limit: 1, offset: first.nextOffset });
  expect(last.nextOffset).toBeNull();
  const entries = [...first.conversations, ...last.conversations];
  expect(entries).toContainEqual(
    expect.objectContaining({
      conversationId: source.id,
      summary: text,
      summaryTruncated: true,
    }),
  );
  expect(entries).toContainEqual(
    expect.objectContaining({ conversationId: other.id, summary: text }),
  );
  expect(
    entries.find((e) => e.conversationId === other.id).summaryTruncated,
  ).toBeUndefined();
  expect(
    (await read({ conversation_id: source.id, offset: 1 })).conversations[0]
      .summary,
  ).toBe(`${text}続き`);
  for (const id of [foreign.id, reader.id])
    expect((await read({ conversation_id: id })).conversations).toEqual([]);
});
