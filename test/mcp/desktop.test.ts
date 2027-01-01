import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { Result } from "@praha/byethrow";
import { cosChatId } from "../../src/chat/cos.ts";
import { threadNoteOf } from "../../src/chat/thread-note.ts";
import { createThreadWorkSummaries } from "../../src/chat/thread-work-summary.ts";
import {
  createChatRepository,
  type DatabaseError,
} from "../../src/db/chat-repository.ts";
import { createEnvironmentRepository } from "../../src/db/environment-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import { findUnknownMigrations } from "../../src/db/migrate.ts";
import { createPreferencesRepository } from "../../src/db/preferences-repository.ts";
import { createTagRepository } from "../../src/db/tag-repository.ts";
import { createTaskAutoStartRepository } from "../../src/db/task-auto-start-repository.ts";
import { createTaskRepository } from "../../src/db/task-repository.ts";
import { createWikiHistoryRepository } from "../../src/db/wiki-history-repository.ts";
import { createWikiRepository } from "../../src/db/wiki-repository.ts";
import { monetMcpServer } from "../../src/mcp/command.ts";
import {
  createDesktopMcpServer,
  runDesktopMcpServer,
} from "../../src/mcp/desktop-server.ts";
import { createRelationGraphService } from "../../src/wiki/relation-graph-service.ts";

const unwrap = <T>(result: Result.Result<T, unknown>): T => {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
};

const reposOf = (dbPath: string) => {
  const { db, sqlite } = unwrap(openDatabase(dbPath));
  return {
    sqlite,
    tasks: createTaskRepository(db),
    environments: createEnvironmentRepository(db),
    wiki: createWikiRepository(db),
    history: createWikiHistoryRepository(db),
    tags: createTagRepository(db),
  };
};

type CallResult = {
  content: { type: string; text: string }[];
  isError?: boolean;
};

const connect = async (repos: ReturnType<typeof reposOf>, home: string) => {
  const server = createDesktopMcpServer({ ...repos, defaultDirectory: home });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(clientTransport);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = (await client.callTool({
      name,
      arguments: args,
    })) as CallResult;
    return {
      text: result.content.map((c) => c.text).join("\n"),
      isError: result.isError === true,
    };
  };
  return { client, call };
};

const temps: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "monet-mcp-"));
  temps.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true });
});

const idOf = (text: string, key: string) =>
  new RegExp(`${key}: ([\\w-]+)`).exec(text)?.[1] ?? "";

test("会話から起動した stdio MCP には作業サマリとスレッド操作のツールがある（#581）", async () => {
  const dbPath = path.join(tempDir(), "monet.sqlite");
  const { db, sqlite } = unwrap(openDatabase(dbPath));
  const chats = createChatRepository(db);
  const task = unwrap(
    createTaskRepository(db).createTask({ name: "作業を共有するタスク" }),
  );
  const source = unwrap(chats.createChat({ cwd: "/e2e", taskId: task.id }));
  const viewer = unwrap(chats.createChat({ cwd: "/e2e", taskId: task.id }));
  unwrap(chats.setGroupTitle(source.groupId, "CI の確認"));
  unwrap(
    chats.saveMessage(source.id, {
      id: crypto.randomUUID(),
      role: "assistant",
      parts: [{ type: "text", text: "CI が通過" }],
    }),
  );
  const summaries = createThreadWorkSummaries({
    db,
    chats,
    origin: () => "",
    summarize: async () => "CI を確認した。",
  });
  await summaries.refresh(source.id);
  const transport = new StdioClientTransport(
    monetMcpServer(dbPath, {
      argv: [
        process.execPath,
        path.resolve(import.meta.dir, "../../src/binary.ts"),
      ],
      taskThreads: { chatId: viewer.id, origin: "http://127.0.0.1:4321" },
    }),
  );
  const client = new Client({ name: "test", version: "1.0.0" });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    expect(
      tools.map(({ name, annotations }) => [name, annotations?.readOnlyHint]),
    ).toEqual([
      ["list_task_threads", true],
      ["start_thread", false],
      ["send_to_thread", false],
      ["list_side_chats", true],
      ["read_thread", true],
      ["wait_thread", true],
      ["get_task", true],
      ["search_links", true],
    ]);
    unwrap(
      createTaskRepository(db).createLink({
        taskId: task.id,
        label: "確認用",
        url: "https://example.com/stdio",
      }),
    );
    const description = "環".repeat(1500) + "末尾";
    unwrap(
      createEnvironmentRepository(db).updateEnvironment(
        task.environmentId ?? "",
        { description },
      ),
    );
    const detail = (await client.callTool({
      name: "get_task",
      arguments: { include_environment_description: true },
    })) as CallResult;
    expect(detail.content[0]?.text).toContain(description);
    const page = (await client.callTool({
      name: "search_links",
      arguments: { query: "確認用" },
    })) as CallResult;
    expect(page.content[0]?.text).toContain("https://example.com/stdio");
    const result = (await client.callTool({
      name: "list_task_threads",
      arguments: {},
    })) as CallResult;
    expect(result.isError).not.toBe(true);
    expect(JSON.parse(result.content[0]?.text ?? "{}")).toMatchObject({
      conversations: [
        {
          title: "CI の確認",
          summary: "CI を確認した。",
          url: `http://127.0.0.1:4321/c/${source.id}`,
        },
      ],
    });
    unwrap(chats.setTask(viewer.id, null));
    const moved = (await client.callTool({
      name: "get_task",
      arguments: { include_environment_description: true },
    })) as CallResult;
    expect(moved.isError).toBe(true);
    expect(moved.content[0]?.text).not.toContain(description);
  } finally {
    await client.close();
    sqlite.close();
  }
});

describe("Claude Desktop 向けの MCP サーバ（#212）", () => {
  test("ツールの一覧に、読むツールは readOnlyHint を付けて出す", async () => {
    const { client } = await connect(reposOf(":memory:"), tempDir());
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      [
        "add_checklist_items",
        "add_link",
        "create_page",
        "create_task",
        "create_tasks",
        "edit_page",
        "get_task",
        "list_environments",
        "list_pages",
        "list_tasks",
        "read_page",
        "read_tasks",
        "remove_link",
        "update_checklist_item",
        "update_link",
        "update_page",
        "update_task",
        "update_tasks",
      ].sort(),
    );
    const readOnly = tools
      .filter((t) => t.annotations?.readOnlyHint === true)
      .map((t) => t.name)
      .sort();
    expect(readOnly).toEqual(
      [
        "get_task",
        "list_environments",
        "list_pages",
        "list_tasks",
        "read_page",
        "read_tasks",
      ].sort(),
    );
    expect(client.getInstructions()).toContain("確認してから書き込む");
  });

  test("タスクを指定しないと、選び方の分かるエラーを返す", async () => {
    const { call } = await connect(reposOf(":memory:"), tempDir());
    for (const name of ["get_task", "list_pages", "update_task"]) {
      const result = await call(name, { name: "x" });
      expect(result.isError).toBe(true);
      expect(result.text).toContain("list_tasks");
    }
    const missing = await call("get_task", { task_id: "missing" });
    expect(missing.isError).toBe(true);
    expect(missing.text).toContain("タスクが見つかりません");
  });

  test("タスクを新しい環境・既存の環境に作り、探して、指定した項目だけを編集できる", async () => {
    const repos = reposOf(":memory:");
    const home = tempDir();
    const { call } = await connect(repos, home);

    // 新しい環境（タスクと同じ名前の環境と Wiki）
    const created = await call("create_task", { name: "個人情報管理" });
    expect(created.isError).toBe(false);
    expect(created.text).toContain("タスクを作成しました。");
    expect(created.text).toContain("環境: 個人情報管理");
    expect(created.text).toContain("Wiki: 個人情報管理");
    const taskId = idOf(created.text, "task_id");
    const environmentId = idOf(created.text, "environment_id");
    const environment = unwrap(
      repos.environments.getEnvironment(environmentId),
    );
    expect(environment.directories).toEqual([home]);

    // 既存の環境
    const shared = await call("create_task", {
      name: "委託先の管理",
      environment_id: environmentId,
    });
    expect(shared.text).toContain("環境: 個人情報管理");
    const sharedId = idOf(shared.text, "task_id");
    expect(unwrap(repos.tasks.getTask(sharedId)).environmentId).toBe(
      environmentId,
    );
    expect(
      (await call("create_task", { name: "x", environment_id: "missing" }))
        .text,
    ).toContain("list_environments");

    // 探す
    const found = await call("list_tasks", { query: "委託" });
    expect(found.text).toContain(`委託先の管理（task_id: ${sharedId}`);
    expect(found.text).not.toContain(`task_id: ${taskId}`);
    expect((await call("list_environments")).text).toContain(
      "個人情報管理（environment_id:",
    );

    // 指定した項目だけを変える
    const updated = await call("update_task", {
      task_id: taskId,
      progress_note: "棚卸しを始めた",
    });
    expect(updated.text).toContain("進捗メモ: （なし） → 棚卸しを始めた");
    const after = unwrap(repos.tasks.getTask(taskId));
    expect(after).toMatchObject({
      name: "個人情報管理",
      status: "not_started",
      progressNote: "棚卸しを始めた",
    });
    await call("update_task", {
      task_id: taskId,
      status: "in_progress",
    });
    expect(unwrap(repos.tasks.getTask(taskId))).toMatchObject({
      status: "in_progress",
      progressNote: "棚卸しを始めた",
    });

    // 環境を移すと、移った先の Wiki を参照する
    const other = await call("create_task", { name: "別件" });
    const otherEnvironment = idOf(other.text, "environment_id");
    const moved = await call("update_task", {
      task_id: sharedId,
      environment_id: otherEnvironment,
    });
    expect(moved.text).toContain("参照する Wiki は「別件」になります。");
    expect((await call("get_task", { task_id: sharedId })).text).toContain(
      "Wiki: 別件",
    );
  });

  test("Wiki のノートを読み書きし、Claude Desktop からの変更として版に残す", async () => {
    const repos = reposOf(":memory:");
    const { call } = await connect(repos, tempDir());
    const taskId = idOf(
      (await call("create_task", { name: "用語集" })).text,
      "task_id",
    );
    const created = await call("create_page", {
      task_id: taskId,
      title: "第三者提供",
      body: "本人以外に渡すこと。",
    });
    expect(created.text).toContain("ページ「第三者提供」を作成しました");
    const pageId = idOf(created.text, "id");
    await call("edit_page", {
      task_id: taskId,
      id: pageId,
      old_string: "本人以外",
      new_string: "本人以外の第三者",
    });
    expect(
      (await call("read_page", { task_id: taskId, id: pageId })).text,
    ).toContain("本人以外の第三者に渡すこと。");
    expect((await call("list_pages", { task_id: taskId })).text).toContain(
      `第三者提供（id: ${pageId}）`,
    );
    const versions = unwrap(repos.history.listPageVersions(pageId));
    expect(versions.map((v) => v.actor)).toEqual([
      "claude_desktop",
      "claude_desktop",
    ]);

    // scope: task でタスク限定ノートに作れる（#456）
    const note = await call("create_page", {
      task_id: taskId,
      title: "個人情報の扱い",
      body: "このタスクだけのメモ",
      scope: "task",
    });
    expect(note.text).toContain(
      "タスク限定ノート「個人情報の扱い」を作成しました",
    );
    expect(
      unwrap(repos.wiki.listTaskScopePages(taskId)).map((p) => p.title),
    ).toEqual(["個人情報の扱い"]);
    expect((await call("list_pages", { task_id: taskId })).text).toContain(
      `タスク限定ノート（このタスクだけのノート。1 件）:\n- 個人情報の扱い（id: ${idOf(note.text, "id")}）`,
    );

    const first = await call("list_pages", { task_id: taskId, limit: 1 });
    expect(first.text).toContain("offset: 1");
    expect(first.text).not.toContain("個人情報の扱い");
    const next = await call("list_pages", {
      task_id: taskId,
      limit: 1,
      offset: 1,
    });
    expect(next.text).toContain("個人情報の扱い");
    expect(next.text).not.toContain(pageId);
    expect(
      (await call("list_pages", { task_id: taskId, query: "個人" })).text,
    ).not.toContain(pageId);
    expect(
      (await call("list_pages", { task_id: taskId, limit: 51 })).isError,
    ).toBe(true);

    // ほかのタスクの Wiki のノートは扱わない
    const other = idOf(
      (await call("create_task", { name: "別の Wiki" })).text,
      "task_id",
    );
    expect(
      (await call("read_page", { task_id: other, id: pageId })).isError,
    ).toBe(true);
  });

  test("関連リンクを追加・更新できる", async () => {
    const repos = reposOf(":memory:");
    const { call } = await connect(repos, tempDir());
    const taskId = idOf(
      (await call("create_task", { name: "リンク" })).text,
      "task_id",
    );
    const added = await call("add_link", {
      task_id: taskId,
      url: "https://example.com/a",
      label: "設計",
    });
    expect(added.text).toContain("関連リンクを追加しました。");
    const linkId = idOf(added.text, "id");
    await call("update_link", {
      task_id: taskId,
      id: linkId,
      url: "https://example.com/b",
    });
    expect(unwrap(repos.tasks.listLinks(taskId))).toMatchObject([
      { url: "https://example.com/b", label: "設計" },
    ]);

    // 消すと、消したリンクの表示名と URL を返す。ほかのタスクのリンクは消せない（#540）
    const otherId = idOf(
      (await call("create_task", { name: "別のタスク" })).text,
      "task_id",
    );
    const foreign = await call("remove_link", { task_id: otherId, id: linkId });
    expect(foreign.isError).toBe(true);
    expect(foreign.text).toContain("このタスクにありません");
    expect(unwrap(repos.tasks.listLinks(taskId))).toHaveLength(1);
    const removed = await call("remove_link", { task_id: taskId, id: linkId });
    expect(removed.isError).toBeFalsy();
    expect(removed.text).toContain("関連リンクを消しました。");
    expect(removed.text).toContain("表示名: 設計 / URL: https://example.com/b");
    expect(unwrap(repos.tasks.listLinks(taskId))).toEqual([]);
  });

  test("関連リンクを消すツールは、破壊的な操作として出す（#540）", async () => {
    const { client } = await connect(reposOf(":memory:"), tempDir());
    const { tools } = await client.listTools();
    expect(
      tools.find((t) => t.name === "remove_link")?.annotations,
    ).toMatchObject({ readOnlyHint: false, destructiveHint: true });
  });

  test("標準入力が閉じたら（Claude Desktop が終了したら）`monet mcp` も終了する", async () => {
    const dir = tempDir();
    const child = Bun.spawn(
      [
        process.execPath,
        path.join(import.meta.dir, "../../src/binary.ts"),
        "mcp",
      ],
      {
        env: { ...process.env, MONET_DB: path.join(dir, "db.sqlite") },
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "test", version: "1.0.0" },
        },
      })}\n`,
    );
    // 応答を読んでから標準入力を閉じる（閉じた時点で応答前のリクエストは捨てられる）
    const reader = child.stdout.getReader();
    const decoder = new TextDecoder();
    let stdout = "";
    while (!stdout.includes("\n")) {
      const { done, value } = await reader.read();
      if (done) break;
      stdout += decoder.decode(value, { stream: true });
    }
    await child.stdin.end();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      stdout += decoder.decode(value, { stream: true });
    }
    expect(await child.exited).toBe(0);
    // 標準出力は MCP のメッセージだけ
    expect(
      stdout
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line).id),
    ).toEqual([1]);
  }, 20_000);

  test("`monet mcp` を stdio で起動し、起動中の monet と同じ DB を読み書きできる", async () => {
    const dir = tempDir();
    const dbPath = path.join(dir, "db.sqlite");
    // monet が起動していて、同じ DB を開いている
    const running = reposOf(dbPath);
    const task = unwrap(
      running.tasks.createTask({ name: "起動中のタスク", directories: [dir] }),
    );

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [path.join(import.meta.dir, "../../src/binary.ts"), "mcp"],
      env: { ...process.env, MONET_DB: dbPath } as Record<string, string>,
      stderr: "pipe",
    });
    const client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(transport);
    try {
      const listed = (await client.callTool({
        name: "list_tasks",
        arguments: {},
      })) as CallResult;
      expect(listed.content[0]?.text).toContain(
        `起動中のタスク（task_id: ${task.id}`,
      );
      const created = (await client.callTool({
        name: "create_page",
        arguments: { task_id: task.id, title: "共有", body: "本文" },
      })) as CallResult;
      expect(created.isError).toBeFalsy();
      // monet 側から、Claude Desktop が書いたノートが見える
      expect(
        unwrap(running.wiki.listPages(task.wikiId ?? task.id)).map(
          (p) => p.title,
        ),
      ).toEqual(["共有"]);
    } finally {
      await client.close();
      running.sqlite.close();
    }
  }, 20_000);
});

describe("状態の変更の記録（#1243）", () => {
  test("`monet mcp`（別のプロセス）からの変更も、環境の CoS の会話に記録する", async () => {
    const dir = tempDir();
    const dbPath = path.join(dir, "db.sqlite");
    const { db, sqlite } = unwrap(openDatabase(dbPath));
    const tasks = createTaskRepository(db);
    const task = unwrap(
      tasks.createTask({ name: "外から変える", directories: [dir] }),
    );
    const chats = createChatRepository(db);
    const environmentId = task.environmentId ?? "";
    const cosId = cosChatId(environmentId);
    unwrap(
      chats.openCos({
        id: cosId,
        cwd: dir,
        environmentId,
      }),
    );

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [path.join(import.meta.dir, "../../src/binary.ts"), "mcp"],
      env: { ...process.env, MONET_DB: dbPath } as Record<string, string>,
      stderr: "pipe",
    });
    const client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(transport);
    try {
      const updated = (await client.callTool({
        name: "update_task",
        arguments: { task_id: task.id, status: "in_progress" },
      })) as CallResult;
      expect(updated.isError).toBeFalsy();
      const cos = unwrap(chats.getChat(cosId));
      expect(cos.messages).toHaveLength(1);
      const note = threadNoteOf(cos.messages[0]?.parts ?? []);
      expect(note?.entries?.map((entry) => entry.text)).toEqual([
        "「外から変える」 未着手 → 進行中（MCP）",
      ]);
      expect(cos.chat.unreadToken).not.toBeNull();
    } finally {
      await client.close();
      sqlite.close();
    }
  }, 20_000);
});

describe("create_task で進捗と関連リンクも指定する（#309）", () => {
  test("1 回の呼び出しで、状態・進捗メモ・関連リンクを持つタスクを作る", async () => {
    const repos = reposOf(":memory:");
    const { call } = await connect(repos, tempDir());
    const created = await call("create_task", {
      name: "外部の同期",
      status: "in_progress",
      progress_note: "初回の同期を始めた",
      links: [
        { url: "https://example.com/board", label: "ボード" },
        { url: "https://example.com/doc" },
      ],
    });
    expect(created.isError).toBe(false);
    const taskId = idOf(created.text, "task_id");
    expect(created.text).toContain("関連リンクを 2 件追加しました");
    const task = unwrap(repos.tasks.getTask(taskId));
    expect(task).toMatchObject({
      status: "in_progress",
      progressNote: "初回の同期を始めた",
    });
    expect(task.progressUpdatedAt).not.toBeNull();
    const links = unwrap(repos.tasks.listLinks(taskId));
    expect(links.map((link) => [link.url, link.label])).toEqual([
      ["https://example.com/board", "ボード"],
      ["https://example.com/doc", null],
    ]);
    // 結果に、追加した関連リンクの id を返す
    for (const link of links) expect(created.text).toContain(link.id);
  });

  test("不正な値があれば、タスクも環境も作らず、どの値が不正かを返す", async () => {
    const repos = reposOf(":memory:");
    const { call } = await connect(repos, tempDir());
    const counts = () => ({
      tasks: unwrap(repos.tasks.listTasks()).length,
      environments: unwrap(repos.environments.listEnvironments()).length,
    });
    const before = counts();
    const invalid = await call("create_task", {
      name: "あ".repeat(101),
      links: [
        { url: "https://example.com/ok" },
        { url: "ftp://example.com/file" },
      ],
    });
    expect(invalid.isError).toBe(true);
    expect(invalid.text).toContain("タスクは作成していません");
    expect(invalid.text).toContain("name:");
    expect(invalid.text).toContain("links[1]");
    expect(invalid.text).not.toContain("links[0]");
    expect(counts()).toEqual(before);

    const badStatus = await call("create_task", {
      name: "状態が不正",
      status: "finished",
    });
    expect(badStatus.isError).toBe(true);
    expect(badStatus.text).toContain("status");
    expect(counts()).toEqual(before);

    const tooMany = await call("create_task", {
      name: "リンクが多すぎる",
      links: Array.from({ length: 21 }, (_, i) => ({
        url: `https://example.com/${i}`,
      })),
    });
    expect(tooMany.isError).toBe(true);
    expect(tooMany.text).toContain("20 件まで");
    expect(counts()).toEqual(before);
  });

  test("新しい項目を指定しなければ、今までどおり初期値で作る", async () => {
    const repos = reposOf(":memory:");
    const { call, client } = await connect(repos, tempDir());
    const created = await call("create_task", { name: "ふつうのタスク" });
    const task = unwrap(repos.tasks.getTask(idOf(created.text, "task_id")));
    expect(task).toMatchObject({
      status: "not_started",
      progressNote: "",
      progressUpdatedAt: null,
    });
    expect(unwrap(repos.tasks.listLinks(task.id))).toEqual([]);
    // ツールの説明に、名前の上限を書く
    const { tools } = await client.listTools();
    for (const name of ["create_task", "update_task"]) {
      const tool = tools.find((t) => t.name === name);
      expect(JSON.stringify(tool?.inputSchema)).toContain("100 文字まで");
    }
  });
});

describe("list_tasks の絞り込み（#311）", () => {
  test("状態・環境・query を組み合わせて絞り込み、先頭に件数を書く", async () => {
    const repos = reposOf(":memory:");
    const { call } = await connect(repos, tempDir());
    const create = async (args: Record<string, unknown>) =>
      idOf((await call("create_task", args)).text, "task_id");
    const a = await create({ name: "台帳を作る" });
    const environmentId = unwrap(repos.tasks.getTask(a)).environmentId;
    const b = await create({
      name: "委託先の確認",
      environment_id: environmentId,
    });
    const c = await create({ name: "別環境のタスク" });
    const d = await create({
      name: "終わったタスク",
      environment_id: environmentId,
    });
    await call("update_task", { task_id: b, status: "in_progress" });
    await call("update_task", { task_id: c, status: "on_hold" });
    await call("update_task", { task_id: d, status: "done" });

    // 絞り込みなしは全件
    const all = await call("list_tasks");
    expect(all.text.split("\n")[0]).toBe("タスク（4 件）:");

    // 完了以外の 4 つの状態
    const open = await call("list_tasks", {
      status: ["not_started", "in_progress", "needs_review", "on_hold"],
    });
    expect(open.isError).toBe(false);
    expect(open.text.split("\n")[0]).toMatch(/^タスク（3 件。状態: /);
    expect(open.text).not.toContain(`task_id: ${d}`);
    for (const id of [a, b, c]) expect(open.text).toContain(`task_id: ${id}`);

    // 環境
    const inEnvironment = await call("list_tasks", {
      environment_id: environmentId,
    });
    expect(inEnvironment.text.split("\n")[0]).toMatch(/^タスク（3 件。環境: /);
    expect(inEnvironment.text).not.toContain(`task_id: ${c}`);

    // すべての条件を満たすものだけ
    const both = await call("list_tasks", {
      environment_id: environmentId,
      status: ["not_started", "in_progress"],
      query: "委託",
    });
    expect(both.text.split("\n")).toHaveLength(2);
    expect(both.text).toContain(`task_id: ${b}`);

    // 一致しない・存在しない環境・存在しない状態
    expect(
      (await call("list_tasks", { status: ["needs_review"] })).text,
    ).toContain("条件に一致するタスクはありません");
    const missing = await call("list_tasks", { environment_id: "missing" });
    expect(missing.isError).toBe(true);
    expect(missing.text).toContain("list_environments");
    expect((await call("list_tasks", { status: ["unknown"] })).isError).toBe(
      true,
    );
  });
});

test("外部 MCP で説明を進捗メモと一緒に更新し、テキストと JSON で取得できる", async () => {
  const { call } = await connect(reposOf(":memory:"), tempDir());
  const task_id = idOf(
    (await call("create_task", { name: "外部 MCP" })).text,
    "task_id",
  );
  const description = "調査の背景\n実装の範囲";
  expect(
    await call("update_task", {
      task_id,
      description,
      progress_note: "調査済み",
    }),
  ).toMatchObject({ isError: false });

  const detail = await call("get_task", { task_id });
  expect(detail.text).toContain(`説明:\n${description}\n進捗メモ:\n調査済み`);
  expect(
    JSON.parse((await call("get_task", { task_id, format: "json" })).text),
  ).toMatchObject({ description, progress_note: "調査済み" });

  expect(
    (await call("update_task", { task_id, description: "" })).isError,
  ).toBe(false);
  expect(
    JSON.parse((await call("get_task", { task_id, format: "json" })).text),
  ).toMatchObject({ description: "", progress_note: "調査済み" });
});

describe("list_tasks・get_task の JSON（#308）", () => {
  test("format: json なら、そのまま JSON.parse できる結果を返し、省略すると今までの文章を返す", async () => {
    const repos = reposOf(":memory:");
    const { call } = await connect(repos, tempDir());
    const created = await call("create_task", {
      name: "同期するタスク",
      status: "in_progress",
      progress_note: "メモ",
      links: [{ url: "https://example.com/a", label: "A" }],
    });
    const taskId = idOf(created.text, "task_id");
    const task = unwrap(repos.tasks.getTask(taskId));
    const environment = unwrap(repos.environments.listEnvironments()).find(
      (e) => e.id === task.environmentId,
    );
    const [link] = unwrap(repos.tasks.listLinks(taskId));

    const list = await call("list_tasks", { format: "json" });
    expect(JSON.parse(list.text)).toEqual({
      count: 1,
      tasks: [
        {
          task_id: taskId,
          name: "同期するタスク",
          status: "in_progress",
          archived: false,
          due_date: null,
          environment: {
            environment_id: task.environmentId,
            name: environment?.name,
          },
        },
      ],
    });
    // 絞り込みと組み合わせられ、0 件でも JSON
    expect(
      JSON.parse(
        (await call("list_tasks", { format: "json", status: ["done"] })).text,
      ),
    ).toEqual({ count: 0, tasks: [] });

    const detail = await call("get_task", { task_id: taskId, format: "json" });
    expect(JSON.parse(detail.text)).toEqual({
      task_id: taskId,
      name: "同期するタスク",
      status: "in_progress",
      archived: false,
      due_date: null,
      environment: {
        environment_id: task.environmentId,
        name: environment?.name,
      },
      description: "",
      progress_note: "メモ",
      field_edits: {
        description: null,
        progress_note: {
          source: "mcp",
          edited_by: null,
          edited_at: expect.any(String),
        },
        status: {
          source: "mcp",
          edited_by: null,
          edited_at: expect.any(String),
        },
      },
      tags: [],
      links: [{ id: link?.id, label: "A", url: "https://example.com/a" }],
      checklist: [],
      wiki: { wiki_id: task.wikiId, name: environment?.wikiName },
    });

    // 指定しなければ、今までと同じ文章
    const text = await call("list_tasks");
    expect(text.text.split("\n")[0]).toBe("タスク（1 件）:");
    expect((await call("get_task", { task_id: taskId })).text).toContain(
      `task_id: ${taskId}`,
    );
    expect((await call("list_tasks", { format: "xml" })).isError).toBe(true);
  });
});

test("MCP でタグを付けてタスクを作り、タグを置き換え・外せる。無いタグは何も変えずにエラーにする（#361）", async () => {
  const repos = reposOf(":memory:");
  const { call } = await connect(repos, tempDir());
  const research = unwrap(repos.tags.createTag({ title: "調査" }));
  unwrap(repos.tags.createTag({ title: "ドキュメント" }));

  const missing = await call("create_task", {
    name: "認可方式の比較",
    tags: ["調査", "存在しない"],
  });
  expect(missing.isError).toBe(true);
  expect(missing.text).toContain("「存在しない」というタグはありません");
  expect(missing.text).toContain("使えるタグ: ドキュメント、調査");
  expect(unwrap(repos.tasks.listTasks())).toHaveLength(0);

  const created = await call("create_task", {
    name: "認可方式の比較",
    tags: ["調査"],
  });
  expect(created.isError).toBe(false);
  expect(created.text).toContain("タグ: 調査");
  const task = unwrap(repos.tasks.listTasks())[0];
  if (task === undefined) throw new Error("no task");
  expect(unwrap(repos.tags.tagsOfTask(task.id))).toEqual([
    { id: research.id, title: "調査", origin: "user" },
  ]);

  // 自動で付いたタグは印を付けて読める
  unwrap(repos.tags.setTaskTags(task.id, []));
  const docs = unwrap(repos.tags.listTags()).find(
    (tag) => tag.title === "ドキュメント",
  );
  unwrap(repos.tags.setTaskTags(task.id, [docs?.id ?? ""], "auto"));
  expect((await call("get_task", { task_id: task.id })).text).toContain(
    "タグ: ドキュメント（自動）",
  );

  const updated = await call("update_task", {
    task_id: task.id,
    tags: ["調査", "ドキュメント"],
  });
  expect(updated.text).toContain("タグ: ドキュメント（自動）、調査");
  const json = JSON.parse(
    (await call("get_task", { task_id: task.id, format: "json" })).text,
  ) as { tags: unknown };
  expect(json.tags).toEqual([
    { title: "ドキュメント", origin: "auto" },
    { title: "調査", origin: "user" },
  ]);
  expect(
    (await call("update_task", { task_id: task.id, tags: ["無い"] })).isError,
  ).toBe(true);
  expect(unwrap(repos.tags.tagsOfTask(task.id))).toHaveLength(2);
  expect(
    (await call("update_task", { task_id: task.id, tags: [] })).text,
  ).toContain("タグ: （なし）");
});

test("MCP で完了期限を設定・変更・解除できる（#305）", async () => {
  const repos = reposOf(":memory:");
  const { call } = await connect(repos, tempDir());
  const taskId = idOf(
    (
      await call("create_task", {
        name: "期限つきのタスク",
        due_date: "2028-02-29",
      })
    ).text,
    "task_id",
  );
  const detail = async () =>
    JSON.parse(
      (
        await call("get_task", {
          task_id: taskId,
          format: "json",
        })
      ).text,
    );

  expect((await call("list_tasks")).text).toContain("完了期限: 2028-02-29");
  expect((await detail()).due_date).toBe("2028-02-29");
  expect(
    (
      await call("update_task", {
        task_id: taskId,
        name: "変えてはいけない名前",
        due_date: "2027-02-29",
      })
    ).isError,
  ).toBe(true);
  expect(await detail()).toMatchObject({
    name: "期限つきのタスク",
    due_date: "2028-02-29",
  });

  const batch = await call("update_tasks", {
    tasks: [
      { task_id: taskId, due_date: "2028-02-30" },
      { task_id: taskId, due_date: "2028-03-01" },
    ],
  });
  expect(batch.text).toContain("2 件中 1 件を更新しました");
  expect((await detail()).due_date).toBe("2028-03-01");
  await call("update_task", { task_id: taskId, status: "done" });
  expect((await detail()).due_date).toBe("2028-03-01");
  await call("update_task", { task_id: taskId, due_date: null });
  expect((await detail()).due_date).toBeNull();
});

describe("create_tasks・update_tasks で複数のタスクを一度に扱う（#310）", () => {
  test("複数のタスクを 1 回で作り、要素ごとの task_id を返す。失敗した要素だけを作らない", async () => {
    const repos = reposOf(":memory:");
    const { call } = await connect(repos, tempDir());
    const existing = await call("create_task", { name: "既存の環境" });
    const environmentId = idOf(existing.text, "environment_id");

    const result = await call("create_tasks", {
      tasks: [
        {
          name: "同期A",
          status: "in_progress",
          progress_note: "取り込み済み",
          links: [{ url: "https://example.com/a", label: "A" }],
        },
        { name: "あ".repeat(101) },
        {
          name: "同期C",
          environment_id: environmentId,
          description: "テストが通る",
        },
        { name: "状態が不正", status: "finished" },
        { name: "環境が無い", environment_id: "missing" },
      ],
    });
    expect(result.isError).toBe(false);
    const lines = result.text.split("\n");
    expect(lines[0]).toBe(
      "5 件中 2 件を作成しました（失敗 3 件。失敗した要素は作成していません）。",
    );
    expect(lines[1]).toMatch(/^- \[0\] 成功（task_id: [\w-]+）: 「同期A」/);
    expect(lines[2]).toMatch(/^- \[1\] 失敗: .*name:/);
    expect(lines[3]).toMatch(/^- \[2\] 成功（task_id: [\w-]+）: 「同期C」/);
    expect(lines[4]).toMatch(/^- \[3\] 失敗: .*status/);
    expect(lines[5]).toContain("- [4] 失敗: ");
    expect(lines[5]).toContain("環境が見つかりません");

    const a = unwrap(repos.tasks.getTask(idOf(lines[1] ?? "", "task_id")));
    expect(a).toMatchObject({
      name: "同期A",
      status: "in_progress",
      progressNote: "取り込み済み",
    });
    expect(unwrap(repos.tasks.listLinks(a.id))).toHaveLength(1);
    const c = unwrap(repos.tasks.getTask(idOf(lines[3] ?? "", "task_id")));
    expect(c).toMatchObject({ environmentId, description: "テストが通る" });
    expect(
      unwrap(repos.tasks.listTasks())
        .map((task) => task.name)
        .sort(),
    ).toEqual(["同期A", "同期C", "既存の環境"].sort());
  });

  test("複数のタスクの状態・進捗メモなどを 1 回で更新し、失敗した要素と理由を返す", async () => {
    const repos = reposOf(":memory:");
    const { call } = await connect(repos, tempDir());
    const created = await call("create_tasks", {
      tasks: [{ name: "更新A" }, { name: "更新B" }],
    });
    const [a = "", b = ""] = [
      ...created.text.matchAll(/task_id: ([\w-]+)/g),
    ].map((m) => m[1]);

    const result = await call("update_tasks", {
      tasks: [
        { task_id: a, status: "done", progress_note: "終わった" },
        { task_id: "missing", status: "done" },
        { task_id: b, progress_note: "レビューを通す", status: "needs_review" },
        { task_id: b, status: "later" },
        { task_id: a },
        { status: "done" },
      ],
    });
    expect(result.isError).toBe(false);
    const lines = result.text.split("\n");
    expect(lines[0]).toBe(
      "6 件中 2 件を更新しました（失敗 4 件。失敗した要素は更新していません）。",
    );
    expect(lines[1]).toContain(`- [0] 成功（task_id: ${a}）`);
    expect(lines[2]).toContain(
      "- [1] 失敗（task_id: missing）: タスクが見つかりません",
    );
    expect(lines[3]).toContain(`- [2] 成功（task_id: ${b}）`);
    expect(lines[4]).toContain(`- [3] 失敗（task_id: ${b}）: status:`);
    expect(lines[5]).toContain("- [4] 失敗");
    expect(lines[5]).toContain("変える項目がありません");
    expect(lines[6]).toContain("- [5] 失敗: 対象のタスクが指定されていません");

    expect(unwrap(repos.tasks.getTask(a))).toMatchObject({
      status: "done",
      progressNote: "終わった",
    });
    // 失敗した要素（[3]）は、成功した [2] の変更を上書きしない
    expect(unwrap(repos.tasks.getTask(b))).toMatchObject({
      status: "needs_review",
      progressNote: "レビューを通す",
    });
  });

  test(`上限（50 件）を超えたり空だったりしたら、何もせずにエラーを返す`, async () => {
    const repos = reposOf(":memory:");
    const { call } = await connect(repos, tempDir());
    const tooMany = await call("create_tasks", {
      tasks: Array.from({ length: 51 }, (_, i) => ({ name: `多すぎる${i}` })),
    });
    expect(tooMany.isError).toBe(true);
    expect(tooMany.text).toContain("50 件まで");
    expect(unwrap(repos.tasks.listTasks())).toEqual([]);

    const fifty = await call("create_tasks", {
      tasks: Array.from({ length: 50 }, (_, i) => ({ name: `ちょうど${i}` })),
    });
    expect(fifty.isError).toBe(false);
    expect(fifty.text).toContain("50 件中 50 件を作成しました。");
    const ids = unwrap(repos.tasks.listTasks()).map((task) => task.id);

    const tooManyUpdates = await call("update_tasks", {
      tasks: [...ids, ids[0]].map((task_id) => ({ task_id, status: "done" })),
    });
    expect(tooManyUpdates.isError).toBe(true);
    expect(tooManyUpdates.text).toContain("何も変更していません");
    expect(
      unwrap(repos.tasks.listTasks()).every(
        (task) => task.status === "not_started",
      ),
    ).toBe(true);

    for (const name of ["create_tasks", "update_tasks"]) {
      const empty = await call(name, { tasks: [] });
      expect(empty.isError).toBe(true);
      expect(empty.text).toContain("1 件以上");
    }

    // すべての要素が失敗したら、エラーとして返す
    const allFailed = await call("update_tasks", {
      tasks: [{ task_id: "missing", status: "done" }],
    });
    expect(allFailed.isError).toBe(true);
    expect(allFailed.text).toContain("1 件中 0 件を更新しました");
  });
});

describe("「タスク作成時に作業を開始」を MCP で作ったタスクにも適用する（#503）", () => {
  /** `monet mcp` の本体を、DB ファイルと InMemoryTransport で動かす。 */
  const runMcp = async (dbPath: string) => {
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    const done = runDesktopMcpServer({ dbPath, transport: serverTransport });
    const client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(clientTransport);
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = (await client.callTool({
        name,
        arguments: args,
      })) as CallResult;
      return result.content.map((c) => c.text).join("\n");
    };
    return {
      call,
      close: async () => {
        await client.close();
        await done;
      },
    };
  };

  test("設定がオンなら、作成に成功したタスクだけ作業の開始を待ちに入れ、受け付けたことを返す。オフなら保存だけ", async () => {
    const dbPath = path.join(tempDir(), "db.sqlite");
    const { db, sqlite } = unwrap(openDatabase(dbPath));
    const preferences = createPreferencesRepository(db);
    const autoStarts = createTaskAutoStartRepository(db);
    unwrap(preferences.setStartGoalOnCreate(true));

    const mcp = await runMcp(dbPath);
    const one = await mcp.call("create_task", {
      name: "タスク1",
      directory: tempDir(),
    });
    expect(one).toContain(
      "推奨アクションを作り、1 件目を新しいスレッドで始めます",
    );
    const batch = await mcp.call("create_tasks", {
      tasks: [
        {
          name: "タスク2",
          description: "仕様をまとめる",
          directory: tempDir(),
        },
        { name: "不正", status: "unknown", directory: tempDir() },
      ],
    });
    expect(batch).toContain(
      "推奨アクションを作り、1 件目を新しいスレッドで始めます",
    );
    const tasks = createTaskRepository(db);
    const byName = new Map(
      unwrap(tasks.listTasks()).map((task) => [task.name, task.id]),
    );
    expect([...byName.keys()].sort()).toEqual(["タスク1", "タスク2"]);
    expect(unwrap(autoStarts.listPending()).sort()).toEqual(
      [byName.get("タスク1") ?? "", byName.get("タスク2") ?? ""].sort(),
    );

    // オフならタスクを保存するだけ
    unwrap(preferences.setStartGoalOnCreate(false));
    const off = await mcp.call("create_task", {
      name: "オフ",
      description: "まとめる",
      directory: tempDir(),
    });
    expect(off).not.toContain("受け付けました");
    expect(unwrap(autoStarts.listPending())).toHaveLength(2);
    await mcp.close();
    sqlite.close();
  });

  test("start_work でタスクごとに自動開始を上書きできる（#660）", async () => {
    const dbPath = path.join(tempDir(), "db.sqlite");
    const { db, sqlite } = unwrap(openDatabase(dbPath));
    const preferences = createPreferencesRepository(db);
    const autoStarts = createTaskAutoStartRepository(db);
    const tasks = createTaskRepository(db);
    const mcp = await runMcp(dbPath);

    // 設定オン: start_work: false で止められる（create_task・create_tasks）
    unwrap(preferences.setStartGoalOnCreate(true));
    const skipped = await mcp.call("create_task", {
      name: "マージ待ちタスク",
      directory: tempDir(),
      start_work: false,
    });
    expect(skipped).toContain(
      "start_work: false の指定により、作成時の作業開始は行っていません。",
    );
    expect(skipped).not.toContain("受け付けました");

    const batchOn = await mcp.call("create_tasks", {
      tasks: [
        { name: "設定どおり開始", directory: tempDir() },
        { name: "一括で起票だけ", directory: tempDir(), start_work: false },
      ],
    });
    expect(batchOn).toContain("「タスク作成時に作業を開始」がオンなので");
    expect(batchOn).toContain(
      "start_work: false の指定により、作成時の作業開始は行っていません。",
    );

    // 設定オフ: start_work: true で開始できる（create_task・create_tasks）
    unwrap(preferences.setStartGoalOnCreate(false));
    const forced = await mcp.call("create_task", {
      name: "オフでも開始",
      directory: tempDir(),
      start_work: true,
    });
    expect(forced).toContain(
      "start_work: true の指定により、作業の開始を受け付けました",
    );
    expect(forced).not.toContain("「タスク作成時に作業を開始」がオンなので");

    const batchOff = await mcp.call("create_tasks", {
      tasks: [
        { name: "オフで省略", directory: tempDir() },
        { name: "オフで強制開始", directory: tempDir(), start_work: true },
        { name: "オフで明示停止", directory: tempDir(), start_work: false },
      ],
    });
    expect(batchOff).toContain(
      "start_work: true の指定により、作業の開始を受け付けました",
    );
    expect(batchOff).toContain(
      "start_work: false の指定により、作成時の作業開始は行っていません。",
    );

    const byName = new Map(
      unwrap(tasks.listTasks()).map((task) => [task.name, task.id]),
    );
    expect(unwrap(autoStarts.listPending()).sort()).toEqual(
      [
        byName.get("設定どおり開始") ?? "",
        byName.get("オフでも開始") ?? "",
        byName.get("オフで強制開始") ?? "",
      ].sort(),
    );
    await mcp.close();
    sqlite.close();
  });
});

test("MCP でチェック項目を読み、追加・チェックできる。全部チェックしてもタスクの状態は変えない（#501）", async () => {
  const repos = reposOf(":memory:");
  const { call } = await connect(repos, tempDir());
  const taskId = idOf(
    (
      await call("create_task", {
        name: "12/4 の領域レポートの宿題",
        status: "in_progress",
      })
    ).text,
    "task_id",
  );
  const added = await call("add_checklist_items", {
    task_id: taskId,
    items: ["レポートの URL を参加者に送る", "観点のレポートを頼む"],
  });
  expect(added.isError).toBeFalsy();
  expect(added.text).toContain("チェック項目を 2 件追加しました。");
  const [first, second] = unwrap(repos.tasks.listChecklistItems(taskId));
  if (first === undefined || second === undefined)
    throw new Error("項目がない");

  const detail = await call("get_task", { task_id: taskId, format: "json" });
  expect(JSON.parse(detail.text).checklist).toEqual([
    { id: first.id, text: "レポートの URL を参加者に送る", done: false },
    { id: second.id, text: "観点のレポートを頼む", done: false },
  ]);
  expect((await call("get_task", { task_id: taskId })).text).toContain(
    `- [ ] id: ${first.id} / レポートの URL を参加者に送る`,
  );

  for (const item of [first, second]) {
    const checked = await call("update_checklist_item", {
      task_id: taskId,
      id: item.id,
      done: true,
    });
    expect(checked.text).toContain("チェックを付けました。");
  }
  expect(unwrap(repos.tasks.getTask(taskId)).status).toBe("in_progress");
  expect(
    unwrap(repos.tasks.listChecklistItems(taskId)).map((item) => item.done),
  ).toEqual([true, true]);

  // ほかのタスクの項目は見つからないものとして扱う
  const otherId = idOf(
    (await call("create_task", { name: "ほか" })).text,
    "task_id",
  );
  const wrong = await call("update_checklist_item", {
    task_id: otherId,
    id: first.id,
    done: false,
  });
  expect(wrong.isError).toBe(true);
  expect(unwrap(repos.tasks.listChecklistItems(taskId))[0]?.done).toBe(true);
});

test("MCP の単件・一括作成と更新で、複数行の説明と欄ごとの書き手を保存する（#589、#593）", async () => {
  const dbPath = path.join(tempDir(), "monet.sqlite");
  const repos = reposOf(dbPath);
  const client = new Client({ name: "test", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(import.meta.dir, "../../src/binary.ts"), "mcp"],
    env: { MONET_DB: dbPath },
  });
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = (await client.callTool({
      name,
      arguments: args,
    })) as CallResult;
    return {
      text: result.content.map((content) => content.text).join("\n"),
      isError: result.isError === true,
    };
  };
  try {
    await client.connect(transport);
    const description =
      "切り戻しの背景を整理する。\n運用担当の手順を確認する。";
    const created = await call("create_task", {
      name: "切り戻しの確認",
      description,
      edited_by: "todo-sync",
    });
    expect(created.isError).toBe(false);
    const batch = await call("create_tasks", {
      tasks: [
        {
          name: "リリースの確認",
          description,
          progress_note: "リリース前",
          edited_by: "batch-sync",
        },
        { name: "担当の確認" },
      ],
    });
    expect(batch.isError).toBe(false);
    const names = unwrap(repos.tasks.listTasks());
    expect(names).toHaveLength(3);
    for (const { id, name } of names) {
      const result = await call("get_task", { task_id: id, format: "json" });
      expect(JSON.parse(result.text)).toMatchObject({
        description: name === "担当の確認" ? "" : description,
      });
    }
    const single = names.find((item) => item.name === "切り戻しの確認");
    const multiple = names.find((item) => item.name === "リリースの確認");
    const blank = names.find((item) => item.name === "担当の確認");
    if (!single || !multiple || !blank)
      throw new Error("タスクが見つかりません");
    const getEdits = async (id: string) =>
      JSON.parse((await call("get_task", { task_id: id, format: "json" })).text)
        .field_edits;
    const first = await getEdits(single.id);
    expect(first).toEqual({
      description: {
        source: "mcp",
        edited_by: "todo-sync",
        edited_at: expect.any(String),
      },
      progress_note: null,
      status: null,
    });
    expect(await getEdits(blank.id)).toEqual({
      description: null,
      progress_note: null,
      status: null,
    });

    await call("update_task", {
      task_id: single.id,
      description,
      progress_note: "同期済み",
      edited_by: "second-sync",
    });
    await call("update_tasks", {
      tasks: [
        {
          task_id: multiple.id,
          progress_note: "リリースを検証する",
          edited_by: "new-batch",
        },
        { task_id: blank.id, description: "担当者を確認する" },
      ],
    });
    expect(await getEdits(single.id)).toEqual({
      description: first.description,
      progress_note: {
        source: "mcp",
        edited_by: "second-sync",
        edited_at: expect.any(String),
      },
      status: null,
    });
    expect(await getEdits(multiple.id)).toMatchObject({
      description: { source: "mcp", edited_by: "batch-sync" },
      progress_note: { source: "mcp", edited_by: "new-batch" },
    });
    expect(await getEdits(blank.id)).toMatchObject({
      description: {
        source: "mcp",
        edited_by: null,
        edited_at: expect.any(String),
      },
      progress_note: null,
    });
  } finally {
    await client.close();
    repos.sqlite.close();
  }
});

describe("MCP の DB エラーで原因と対処方法を返す（#634）", () => {
  test("DB がロックされているときはロックと再試行可能であることを返し、フックへ通知する", async () => {
    const dbPath = path.join(tempDir(), "locked.sqlite");
    const locker = unwrap(openDatabase(dbPath));
    const repos = reposOf(dbPath);
    repos.sqlite.exec("PRAGMA busy_timeout = 30;");
    const recorded: DatabaseError[] = [];
    const server = createDesktopMcpServer({
      ...repos,
      defaultDirectory: tempDir(),
      unknownMigrations: () => findUnknownMigrations(repos.sqlite),
      onDatabaseError: (error) => recorded.push(error),
    });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(clientTransport);
    try {
      const seed = unwrap(
        createTaskRepository(locker.db).createTask({ name: "既存のタスク" }),
      );
      locker.sqlite.exec("BEGIN IMMEDIATE;");
      locker.sqlite.exec(
        `UPDATE tasks SET updated_at = ${Date.now()} WHERE id = '${seed.id}';`,
      );
      const single = (await client.callTool({
        name: "create_task",
        arguments: {
          name: "ロック中の作成",
          environment_id: seed.environmentId ?? "",
        },
      })) as CallResult;
      expect(single.isError).toBe(true);
      const singleText = single.content.map((c) => c.text).join("\n");
      expect(singleText).toContain("ロック");
      expect(singleText).toContain("SQLITE_BUSY");
      expect(singleText).toContain("再試行");
      expect(singleText).not.toContain("A database error occurred");
      expect(recorded).toHaveLength(1);

      const batch = (await client.callTool({
        name: "create_tasks",
        arguments: {
          tasks: [
            {
              name: "一括ロック中の作成",
              environment_id: seed.environmentId ?? "",
            },
          ],
        },
      })) as CallResult;
      expect(batch.isError).toBe(true);
      const batchText = batch.content.map((c) => c.text).join("\n");
      expect(batchText).toContain("SQLITE_BUSY");
      expect(batchText).toContain("再試行");
      expect(recorded).toHaveLength(2);
    } finally {
      locker.sqlite.exec("ROLLBACK;");
      await client.close();
      repos.sqlite.close();
      locker.sqlite.close();
    }
  });

  test("DB に未対応のマイグレーションがありスキーマ不整合が起きたら、再起動の案内を返す", async () => {
    const dbPath = path.join(tempDir(), "stale.sqlite");
    const repos = reposOf(dbPath);
    const server = createDesktopMcpServer({
      ...repos,
      defaultDirectory: tempDir(),
      unknownMigrations: () => findUnknownMigrations(repos.sqlite),
    });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(clientTransport);
    try {
      const env = unwrap(
        repos.environments.createEnvironment({ name: "仕事", directories: [] }),
      );
      repos.sqlite
        .query("INSERT INTO __migrations (name, applied_at) VALUES (?, ?)")
        .run("9999_drop_due_date", Date.now());
      repos.sqlite.exec(
        "DROP VIEW IF EXISTS v_tasks; ALTER TABLE tasks DROP COLUMN due_date;",
      );

      const result = (await client.callTool({
        name: "create_task",
        arguments: { name: "新タスク", environment_id: env.id },
      })) as CallResult;
      expect(result.isError).toBe(true);
      const text = result.content.map((c) => c.text).join("\n");
      expect(text).toContain("9999_drop_due_date");
      expect(text).toContain("table tasks has no column named due_date");
      expect(text).toContain("再起動");
      expect(text).not.toContain("A database error occurred");
    } finally {
      await client.close();
      repos.sqlite.close();
    }
  });
});

test("read_tasks は順序と個別エラーを保ち、リンクだけの変更も差分に含む", async () => {
  const repos = reposOf(":memory:");
  const { client, call } = await connect(repos, tempDir());
  const first = unwrap(
    repos.tasks.createTask({
      name: "対象",
      description: "説明",
      progress: { progressNote: "進捗" },
    }),
  );
  const second = unwrap(repos.tasks.createTask({ name: "比較" }));
  const since = second.updatedAt.toISOString();
  const list = async (updated_since: string) =>
    JSON.parse(
      (await call("list_tasks", { format: "json", updated_since })).text,
    );
  expect((await list(since)).count).toBe(0);
  await Bun.sleep(5);
  const link = unwrap(
    repos.tasks.createLink({
      taskId: first.id,
      url: "https://example.com",
      label: null,
    }),
  );
  expect(
    (await list(since)).tasks.map((t: { task_id: string }) => t.task_id),
  ).toEqual([first.id]);
  const read = await call("read_tasks", {
    task_ids: [first.id, "missing", second.id],
  });
  const detail = async (task_id: string) =>
    JSON.parse((await call("get_task", { task_id, format: "json" })).text);
  expect(JSON.parse(read.text)).toEqual([
    await detail(first.id),
    { task_id: "missing", error: expect.any(String) },
    await detail(second.id),
  ]);
  const before = unwrap(repos.tasks.getTask(first.id)).updatedAt.toISOString();
  await Bun.sleep(5);
  unwrap(repos.tasks.deleteLink(link.id));
  expect((await list(before)).count).toBe(1);
  expect(
    (await call("list_tasks", { updated_since: "2026-01-01T00:00:00" }))
      .isError,
  ).toBe(true);
  for (const n of [0, 51])
    expect(
      (await call("read_tasks", { task_ids: Array(n).fill(first.id) })).isError,
    ).toBe(true);
  await client.close();
  repos.sqlite.close();
});

test("Desktop の関係図ツールの削除は利用者への確認を通る", async () => {
  const { db, sqlite } = unwrap(openDatabase(":memory:"));
  const tasks = createTaskRepository(db);
  const wiki = createWikiRepository(db);
  const task = unwrap(tasks.createTask({ name: "確認のテスト" }));
  if (!task.wikiId) throw new Error("Wiki が作られていません");
  const note = unwrap(
    wiki.createPage({
      wikiId: task.wikiId,
      title: "対象ノート",
      body: "根拠",
      aliases: [],
    }),
  );
  const server = createDesktopMcpServer({
    tasks,
    wiki,
    environments: createEnvironmentRepository(db),
    tags: createTagRepository(db),
    relationGraphs: createRelationGraphService(db, async () => {
      throw new Error("別途生成しない");
    }),
  });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client(
    { name: "test", version: "1.0.0" },
    {
      capabilities: { elicitation: { form: {} } },
    },
  );
  let accept = false;
  let prompts = 0;
  client.setRequestHandler("elicitation/create", ({ params }) => {
    expect(params).toMatchObject({
      message: "図「対象図」を削除します。元に戻せません。",
    });
    prompts++;
    return accept
      ? { action: "accept", content: { confirm: true } }
      : { action: "decline" };
  });
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const { tools } = await client.listTools();
    expect(
      tools.find(({ name }) => name === "delete_visualization")?.annotations
        ?.destructiveHint,
    ).toBe(true);
    const created = (await client.callTool({
      name: "create_visualization",
      arguments: {
        task_id: task.id,
        noteId: note.id,
        sources: [{ noteId: note.id }],
        data: {
          kind: "relation",
          title: "対象図",
          nodes: [
            {
              id: "n",
              label: "手元で決めたノード",
              evidence: [{ noteId: note.id, quote: "根拠" }],
              inferred: false,
            },
          ],
          edges: [],
        },
      },
    })) as CallResult;
    expect(created.isError).not.toBe(true);
    const row = JSON.parse(created.content[0]?.text ?? "{}");
    expect(row.data?.nodes?.[0]?.label).toBe("手元で決めたノード");
    const remove = () =>
      client.callTool({
        name: "delete_visualization",
        arguments: {
          task_id: task.id,
          noteId: note.id,
          id: row.id,
          title: row.title,
          expectedRevision: row.revision,
        },
      });
    expect(await remove()).toHaveProperty("isError", true);
    expect(prompts).toBe(1);
    accept = true;
    expect(await remove()).not.toHaveProperty("isError", true);
    expect(prompts).toBe(2);
    expect(unwrap(wiki.getPage(note.id)).body).toBe("根拠");
  } finally {
    await client.close();
    sqlite.close();
  }
});
