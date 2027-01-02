import { beforeEach, expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import {
  VISUALIZATION_OK,
  VISUALIZATION_WIRE_NAME,
} from "../../src/chat/visualization.ts";
import {
  type ChatRepository,
  createChatRepository,
} from "../../src/db/chat-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import {
  createTaskRepository,
  type TaskRepository,
} from "../../src/db/task-repository.ts";

const unwrap = <T>(result: Result.Result<T, unknown>): T => {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
};

let chats: ChatRepository;
let tasks: TaskRepository;
beforeEach(() => {
  const { db } = unwrap(openDatabase(":memory:"));
  chats = createChatRepository(db);
  tasks = createTaskRepository(db);
});

const figure = (title: string, output: string = VISUALIZATION_OK) => ({
  type: "dynamic-tool",
  toolCallId: `call-${title}`,
  toolName: VISUALIZATION_WIRE_NAME,
  state: "output-available",
  input: {
    kind: "bar",
    title,
    categories: ["A"],
    series: [{ name: "系列", values: [1] }],
  },
  output,
});
const answer = (chatId: string, ...parts: unknown[]) =>
  unwrap(
    chats.saveMessage(chatId, {
      id: crypto.randomUUID(),
      role: "assistant",
      parts,
      sdkUuid: crypto.randomUUID(),
    }),
  );
const branchOf = (parentId: string, at: { id: string; seq: number }) =>
  unwrap(
    chats.createBranch({
      id: crypto.randomUUID(),
      parent: unwrap(chats.getChat(parentId)).chat,
      forkMessageId: at.id,
      upToSeq: at.seq,
      branchTitle: "分岐",
      forkSessionId: "s",
      forkFromUuid: "u",
      model: "default",
      effort: null,
      selectBranch: false,
    }),
  );
const list = (taskId: string) => unwrap(chats.listTaskVisualizations(taskId));
/** 同じミリ秒に作ると順番が決まらないので、並べて比べる。 */
const sources = (taskId: string) =>
  list(taskId)
    .map((row) => `${row.data.title}@${row.chatId}`)
    .sort();
const task = (name: string) => unwrap(tasks.createTask({ name })).id;

test("複数のスレッドと分岐の図を、継承した写しを除いて作成元とともに返す", () => {
  const taskId = task("対象");
  const root = unwrap(chats.createChat({ cwd: "/w", taskId }));
  const first = answer(
    root.id,
    { type: "text", text: "説明" },
    figure("図1"),
    figure("図2"),
  );
  const branch = branchOf(root.id, first);
  const own = answer(branch.id, figure("図3"));
  // 分岐の分岐は、2 段分の写しを持つ
  const nested = branchOf(branch.id, own);
  answer(nested.id, figure("図4"));
  const archived = unwrap(chats.createChat({ cwd: "/w", taskId }));
  answer(archived.id, figure("図5"));
  unwrap(chats.setGroupArchived(archived.groupId, true));

  expect(sources(taskId)).toEqual([
    `図1@${root.id}`,
    `図2@${root.id}`,
    `図3@${branch.id}`,
    `図4@${nested.id}`,
    `図5@${archived.id}`,
  ]);
  const rows = list(taskId);
  expect(rows.find((row) => row.data.title === "図1")?.messageId).toBe(
    first.id,
  );
  const usages = (title: string) =>
    rows
      .find((row) => row.data.title === title)
      ?.usages.map((usage) => [usage.chatId, usage.inherited]);
  // 作成した会話が先頭。引き継いだ会話は同じミリ秒に作ると順番が決まらない
  expect(usages("図1")?.[0]).toEqual([root.id, false]);
  expect(usages("図1")?.slice(1).sort()).toEqual(
    [
      [branch.id, true],
      [nested.id, true],
    ].sort(),
  );
  expect(usages("図3")).toEqual([
    [branch.id, false],
    [nested.id, true],
  ]);
  expect(usages("図4")).toEqual([[nested.id, false]]);
  // 会話ごとに、その会話の中の回答を指す
  for (const row of rows)
    for (const usage of row.usages)
      expect(
        unwrap(chats.getChat(usage.chatId)).messages.map(({ id }) => id),
      ).toContain(usage.messageId);
});

test("元の回答が消えた図は、分岐に残る写しを 1 件だけ返す", () => {
  const taskId = task("対象");
  const root = unwrap(chats.createChat({ cwd: "/w", taskId }));
  const first = answer(root.id, figure("過去の図"));
  const a = branchOf(root.id, first);
  const b = branchOf(root.id, first);
  unwrap(chats.deleteMessagesFrom(root.id, 0));
  answer(root.id, figure("作り直した図"));

  const rows = list(taskId);
  expect(rows.map((row) => row.data.title).sort()).toEqual([
    "作り直した図",
    "過去の図",
  ]);
  const kept = rows.find((row) => row.data.title === "過去の図");
  expect([a.id, b.id]).toContain(kept?.chatId ?? "");
  expect(kept?.usages.map((usage) => usage.chatId).sort()).toEqual(
    [a.id, b.id].sort(),
  );
  expect(kept?.usages.every((usage) => usage.inherited)).toBe(true);
});

test("ほかのタスク・未所属の図と、失敗した図は混ぜない。移したスレッドの図は移動先に出る", () => {
  const taskId = task("対象");
  const other = task("別のタスク");
  const mine = unwrap(chats.createChat({ cwd: "/w", taskId }));
  answer(mine.id, figure("失敗", "error"), {
    type: "text",
    text: VISUALIZATION_WIRE_NAME,
  });
  expect(list(taskId)).toEqual([]);

  const theirs = unwrap(chats.createChat({ cwd: "/w", taskId: other }));
  answer(theirs.id, figure("別の図"));
  const unassigned = unwrap(chats.createChat({ cwd: "/w" }));
  answer(unassigned.id, figure("未所属の図"));
  expect(list(taskId)).toEqual([]);
  expect(sources(other)).toEqual([`別の図@${theirs.id}`]);
  expect(list(other)[0]?.usages.map((usage) => usage.chatId)).toEqual([
    theirs.id,
  ]);

  unwrap(chats.setGroupTask(theirs.groupId, taskId));
  expect(sources(taskId)).toEqual([`別の図@${theirs.id}`]);
  expect(list(other)).toEqual([]);
});
