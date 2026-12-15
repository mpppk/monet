import { Database } from "bun:sqlite";
import { beforeEach, describe, expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { drizzle } from "drizzle-orm/bun-sqlite";
import {
  type ChatRepository,
  createChatRepository,
} from "../../src/db/chat-repository.ts";
import { createEnvironmentRepository } from "../../src/db/environment-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import { MIGRATIONS, runMigrations } from "../../src/db/migrate.ts";
import { resolveDbPath } from "../../src/db/path.ts";
import * as schema from "../../src/db/schema.ts";
import { createTaskRepository } from "../../src/db/task-repository.ts";
import { createWikiRepository } from "../../src/db/wiki-repository.ts";

const unwrap = <T>(result: Result.Result<T, unknown>): T => {
  if (Result.isFailure(result)) {
    throw result.error;
  }
  return result.value;
};

let repo: ChatRepository;

beforeEach(() => {
  const { db } = unwrap(openDatabase(":memory:"));
  repo = createChatRepository(db);
});

describe("resolveDbPath", () => {
  const none = () => false;
  test("MONET_DB を優先し、改名前の CC_MANABU_DB も読む（両方あれば新しい名前）", () => {
    expect(resolveDbPath({ MONET_DB: "/x/db.sqlite", HOME: "/h" }, none)).toBe(
      "/x/db.sqlite",
    );
    expect(
      resolveDbPath({ CC_MANABU_DB: "/old/db.sqlite", HOME: "/h" }, none),
    ).toBe("/old/db.sqlite");
    expect(
      resolveDbPath(
        { MONET_DB: "/new/db.sqlite", CC_MANABU_DB: "/old/db.sqlite" },
        none,
      ),
    ).toBe("/new/db.sqlite");
  });
  test("XDG_DATA_HOME（絶対パスのみ）", () => {
    expect(resolveDbPath({ XDG_DATA_HOME: "/data", HOME: "/h" }, none)).toBe(
      "/data/monet/db.sqlite",
    );
    expect(resolveDbPath({ XDG_DATA_HOME: "rel", HOME: "/h" }, none)).toBe(
      "/h/.local/share/monet/db.sqlite",
    );
  });
  test("新しい場所に DB が無く、改名前の場所にあれば、そちらを引き継ぐ（#188）", () => {
    const only = (file: string) => (path: string) => path === file;
    expect(
      resolveDbPath(
        { HOME: "/h" },
        only("/h/.local/share/cc-manabu/db.sqlite"),
      ),
    ).toBe("/h/.local/share/cc-manabu/db.sqlite");
    // 新しい場所にもあれば新しいほう
    expect(resolveDbPath({ HOME: "/h" }, () => true)).toBe(
      "/h/.local/share/monet/db.sqlite",
    );
  });
});

describe("migrations", () => {
  test("2 回目は何も適用しない", () => {
    const { sqlite } = unwrap(openDatabase(":memory:"));
    expect(runMigrations(sqlite)).toEqual([]);
  });

  test("ノートの既存の会話を残したまま同じノートに会話を追加できる（#699）", () => {
    using sqlite = new Database(":memory:");
    runMigrations(
      sqlite,
      MIGRATIONS.filter(({ name }) => name !== "0055_wiki_conversations"),
    );
    const db = drizzle(sqlite, { schema });
    const task = unwrap(createTaskRepository(db).createTask({ name: "調査" }));
    const wiki = createWikiRepository(db);
    const wikiId = unwrap(wiki.ensureTaskScopeWiki(task.id));
    const page = unwrap(
      wiki.createPage({ wikiId, title: "資料", body: "", aliases: [] }),
    );
    const chats = createChatRepository(db);
    const input = {
      taskId: task.id,
      wikiPageId: page.id,
      title: page.title,
      cwd: "/work",
    };
    const existing = unwrap(chats.createWikiChat({ id: "existing", ...input }));
    unwrap(
      chats.saveMessage(existing.id, {
        id: "question",
        role: "user",
        parts: [{ type: "text", text: "以前の質問" }],
      }),
    );
    expect(
      Result.isFailure(chats.createWikiChat({ id: "duplicate", ...input })),
    ).toBe(true);

    expect(runMigrations(sqlite)).toEqual(["0055_wiki_conversations"]);
    unwrap(chats.createWikiChat({ id: "another", ...input }));
    expect(
      unwrap(chats.listWikiChats(task.id, page.id))
        .map((chat) => chat.id)
        .sort(),
    ).toEqual(["another", existing.id]);
    expect(unwrap(chats.getChat(existing.id)).messages[0]?.id).toBe("question");
  });
});

describe("chats", () => {
  test("作成・一覧・名前変更・削除", async () => {
    const a = unwrap(repo.createChat({ cwd: "/work" }));
    expect(a).toMatchObject({
      cwd: "/work",
      model: "default",
      status: "idle",
      title: "",
      sessionId: null,
    });
    const b = unwrap(repo.createChat({ cwd: "/work", model: "sonnet" }));
    // updatedAt はミリ秒単位なので、b の作成と同じ時刻にならないようにする
    await Bun.sleep(5);
    unwrap(repo.updateChat(a.id, { title: "最初の会話" }));
    // 更新した a が先頭に来る
    expect(unwrap(repo.listChats()).map((c) => c.id)).toEqual([a.id, b.id]);
    expect(unwrap(repo.deleteChat(b.id)).id).toBe(b.id);
    expect(unwrap(repo.listChats()).map((c) => c.title)).toEqual([
      "最初の会話",
    ]);
  });

  test("未所属スレッドの環境は変更でき、送信済みなら作業ディレクトリを保つ", () => {
    const { db } = unwrap(openDatabase(":memory:"));
    const chats = createChatRepository(db);
    const environments = createEnvironmentRepository(db);
    const first = unwrap(
      environments.createEnvironment({
        name: "設計",
        directories: ["/design"],
      }),
    );
    const second = unwrap(
      environments.createEnvironment({ name: "検証", directories: ["/test"] }),
    );
    const chat = unwrap(chats.createChat({ cwd: "/work" }));

    expect(
      unwrap(chats.setGroupEnvironment(chat.id, first.id, "/design")),
    ).toMatchObject({
      environmentId: first.id,
      cwd: "/design",
    });
    unwrap(
      chats.saveMessage(chat.id, {
        id: "first-message",
        role: "user",
        parts: [],
      }),
    );
    expect(
      unwrap(chats.setGroupEnvironment(chat.id, second.id, "/test")),
    ).toMatchObject({
      environmentId: second.id,
      cwd: "/design",
    });
    unwrap(environments.deleteEnvironment(second.id));
    expect(unwrap(chats.getChatRow(chat.id))).toMatchObject({
      environmentId: null,
      cwd: "/design",
    });
  });

  test("存在しない会話は ChatNotFoundError", () => {
    for (const result of [
      repo.getChat("missing"),
      repo.updateChat("missing", { title: "x" }),
      repo.deleteChat("missing"),
    ]) {
      expect(Result.isFailure(result)).toBe(true);
      if (Result.isFailure(result)) {
        expect(result.error.name).toBe("ChatNotFoundError");
      }
    }
  });

  test("セッション ID と状態を更新できる", () => {
    const chat = unwrap(repo.createChat({ cwd: "/work" }));
    unwrap(repo.updateChat(chat.id, { sessionId: "s1" }));
    unwrap(repo.setStatus(chat.id, "running"));
    expect(unwrap(repo.getChat(chat.id)).chat).toMatchObject({
      sessionId: "s1",
      status: "running",
    });
  });
});

describe("messages", () => {
  test("順番に追加され、同じ id なら更新する", () => {
    const chat = unwrap(repo.createChat({ cwd: "/work" }));
    unwrap(
      repo.saveMessage(chat.id, {
        id: "u1",
        role: "user",
        parts: [{ type: "text", text: "hi" }],
      }),
    );
    unwrap(
      repo.saveMessage(chat.id, { id: "a1", role: "assistant", parts: [] }),
    );
    unwrap(
      repo.saveMessage(chat.id, {
        id: "a1",
        role: "assistant",
        parts: [{ type: "text", text: "hello" }],
        metadata: { costUsd: 0.01 },
        sdkUuid: "uuid-1",
      }),
    );
    const { messages } = unwrap(repo.getChat(chat.id));
    expect(messages.map((m) => [m.id, m.seq])).toEqual([
      ["u1", 0],
      ["a1", 1],
    ]);
    expect(messages[1]).toMatchObject({
      parts: [{ type: "text", text: "hello" }],
      metadata: { costUsd: 0.01 },
      sdkUuid: "uuid-1",
    });
  });

  test("指定した seq 以降を消せる", () => {
    const chat = unwrap(repo.createChat({ cwd: "/work" }));
    for (const id of ["u1", "a1", "u2", "a2"]) {
      unwrap(
        repo.saveMessage(chat.id, {
          id,
          role: id.startsWith("u") ? "user" : "assistant",
          parts: [],
        }),
      );
    }
    expect(unwrap(repo.deleteMessagesFrom(chat.id, 2))).toBe(2);
    expect(unwrap(repo.getChat(chat.id)).messages.map((m) => m.id)).toEqual([
      "u1",
      "a1",
    ]);
    // 消したあとに追加すると seq は詰めて振られる
    unwrap(repo.saveMessage(chat.id, { id: "u3", role: "user", parts: [] }));
    expect(unwrap(repo.getChat(chat.id)).messages.at(-1)?.seq).toBe(2);
  });

  test("会話を消すとメッセージも消える", () => {
    const { db, sqlite } = unwrap(openDatabase(":memory:"));
    const r = createChatRepository(db);
    const chat = unwrap(r.createChat({ cwd: "/work" }));
    unwrap(r.saveMessage(chat.id, { id: "u1", role: "user", parts: [] }));
    unwrap(r.deleteChat(chat.id));
    expect(sqlite.query("SELECT COUNT(*) AS n FROM messages").get()).toEqual({
      n: 0,
    });
  });
});

describe("未所属のスレッドのディレクトリ（#509）", () => {
  test("追加のディレクトリはスレッドのすべての会話で共有し、分岐した会話にも引き継ぐ", () => {
    const root = unwrap(repo.createChat({ cwd: "/w" }));
    expect(root.additionalDirectories).toEqual([]);
    unwrap(repo.setGroupDirectories(root.groupId, ["/a", "/b"]));
    const branch = unwrap(
      repo.createBranch({
        id: crypto.randomUUID(),
        parent: unwrap(repo.getChat(root.id)).chat,
        forkMessageId: "m",
        upToSeq: -1,
        branchTitle: "分岐",
        forkSessionId: "s",
        forkFromUuid: "u",
        model: "default",
        effort: null,
        selectBranch: false,
      }),
    );
    expect(branch.additionalDirectories).toEqual(["/a", "/b"]);
    unwrap(repo.setGroupDirectories(root.groupId, ["/b"]));
    expect(unwrap(repo.getChat(branch.id)).chat.additionalDirectories).toEqual([
      "/b",
    ]);
    unwrap(repo.setGroupCwd(root.groupId, "/x"));
    expect(unwrap(repo.getChat(root.id)).chat.cwd).toBe("/x");
  });
});

test("途中の状態変更は未読にせず、前の回答の既読通知は次の未読を消さない", () => {
  const { id } = unwrap(repo.createChat({ cwd: "/work" }));
  const token = () => unwrap(repo.getChat(id)).chat.unreadToken;
  unwrap(repo.setStatus(id, "running"));
  unwrap(repo.setStatus(id, "awaiting_approval"));
  expect(token()).toBeNull();
  unwrap(repo.setStatus(id, "error"));
  const first = token();
  if (!first) throw new Error("未読の印がありません");
  unwrap(repo.setStatus(id, "running"));
  unwrap(repo.setStatus(id, "idle"));
  const second = token();
  if (!second) throw new Error("未読の印がありません");
  unwrap(repo.markRead(id, first));
  expect(token()).toBe(second);
  unwrap(repo.markRead(id, second));
  expect(token()).toBeNull();
});
