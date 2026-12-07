import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { createChatRepository } from "../../src/db/chat-repository.ts";
import { createEnvironmentRepository } from "../../src/db/environment-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import { MIGRATIONS, runMigrations } from "../../src/db/migrate.ts";
import { createSearchRepository } from "../../src/db/search-repository.ts";
import {
  activeWikiIdsOf,
  createTaskRepository,
  wikiIdOf,
} from "../../src/db/task-repository.ts";
import { createWikiRepository } from "../../src/db/wiki-repository.ts";
import { summarizeToolInput } from "../../src/web/lib/tool-display.ts";
import { createTermPageWriter } from "../../src/wiki/auto-terms.ts";
import {
  createWikiContextBuilder,
  createWikiPageReader,
} from "../../src/wiki/context.ts";
import { WIKI_TOOL_NAMES } from "../../src/wiki/tool-names.ts";
import {
  createWikiToolHandlers,
  wikiToolInstructions,
} from "../../src/wiki/tools.ts";

const unwrap = <T>(result: Result.Result<T, unknown>): T => {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
};

describe("環境の Wiki とタスク限定 Wiki の併用（#550）", () => {
  test("移行: 既存タスクの use_task_wiki が wiki_mode（environment / task）へ移行される", () => {
    const sqlite = new Database(":memory:");
    sqlite.exec("PRAGMA foreign_keys = ON;");
    const before = MIGRATIONS.filter((m) => m.name < "0042");
    runMigrations(sqlite, before);
    sqlite.exec(
      "INSERT INTO wikis (id, name, task_private) VALUES ('w-env', '共通', 0), ('w-priv', '個別', 1)",
    );
    sqlite.exec(
      "INSERT INTO environments (id, name, wiki_id) VALUES ('e1', '環境1', 'w-env')",
    );
    sqlite.exec(
      "INSERT INTO tasks (id, name, environment_id, wiki_id, task_wiki_id, use_task_wiki) VALUES ('t-env', '環境利用', 'e1', 'w-env', NULL, 0), ('t-priv', '限定利用', 'e1', 'w-env', 'w-priv', 1)",
    );

    runMigrations(sqlite);
    const rows = sqlite
      .query<{ id: string; wiki_mode: string }, []>(
        "SELECT id, wiki_mode FROM tasks ORDER BY id",
      )
      .all();
    expect(rows).toEqual([
      { id: "t-env", wiki_mode: "environment" },
      { id: "t-priv", wiki_mode: "task" },
    ]);
    sqlite.close();
  });

  test("both モードでは環境の Wiki とタスク限定 Wiki の両方を利用でき、環境移動や Wiki 無し環境にも対応する", () => {
    const { db, sqlite } = unwrap(openDatabase(":memory:"));
    try {
      const tasks = createTaskRepository(db);
      const environments = createEnvironmentRepository(db);
      const wiki = createWikiRepository(db);
      const search = createSearchRepository(db);

      const t1 = unwrap(tasks.createTask({ name: "調査タスク" }));
      const t2 = unwrap(
        tasks.createTask({
          name: "同じ環境の別タスク",
          environmentId: t1.environmentId ?? "",
        }),
      );
      const both = unwrap(tasks.setWikiMode(t1.id, "both"));
      expect(both.wikiMode).toBe("both");
      expect(both.taskWikiId).not.toBeNull();
      expect(both.wikiId).not.toBeNull();
      expect(both.taskWikiId).not.toBe(both.wikiId);
      expect(activeWikiIdsOf(both)).toEqual([
        both.taskWikiId as string,
        both.wikiId as string,
      ]);
      // listWikis の参照タスク数には both のタスクも含まれる
      const envWiki = unwrap(tasks.listWikis()).find(
        (w) => w.id === both.wikiId,
      );
      expect(envWiki?.taskCount).toBe(2);

      // 両方にページを作ると検索に両方ヒットする
      const envPage = unwrap(
        wiki.createPage({
          wikiId: both.wikiId as string,
          title: "共通設計",
          aliases: [],
          body: "環境で共有する仕様",
        }),
      );
      const taskPage = unwrap(
        wiki.createPage({
          wikiId: both.taskWikiId as string,
          title: "個別メモ",
          aliases: [],
          body: "このタスクだけの判断",
        }),
      );
      expect(unwrap(search.search("共通設計")).pages[0]?.pageId).toBe(
        envPage.id,
      );
      expect(unwrap(search.search("個別メモ")).pages[0]?.pageId).toBe(
        taskPage.id,
      );

      // 別タスクからは環境 Wiki のみ参照でき、タスク限定 Wiki は参照できない
      expect(activeWikiIdsOf(t2)).toEqual([t2.wikiId as string]);
      const reader = createWikiPageReader(wiki, tasks);
      expect(Result.isSuccess(reader(t2.id, envPage.id))).toBe(true);
      expect(Result.isFailure(reader(t2.id, taskPage.id))).toBe(true);

      // Wiki 無しの環境へ移しても、タスク限定 Wiki をそのまま利用できる
      const noWikiEnv = unwrap(
        environments.createEnvironment({
          name: "Wiki無し環境",
          directories: [],
          wikiId: null,
        }),
      );
      const moved = unwrap(tasks.setEnvironment(t1.id, noWikiEnv.id));
      expect(moved.wikiId).toBeNull();
      expect(moved.taskWikiId).toBe(both.taskWikiId);
      expect(activeWikiIdsOf(moved)).toEqual([both.taskWikiId as string]);
      expect(wikiIdOf(moved)).toBe(both.taskWikiId);
    } finally {
      sqlite.close();
    }
  });

  test("参照資料と Wiki ツールで両方の Wiki の同名ノートを所属ごと見分けて参照・編集・作成できる", () => {
    const { db, sqlite } = unwrap(openDatabase(":memory:"));
    try {
      const tasks = createTaskRepository(db);
      const wiki = createWikiRepository(db);

      const t1 = unwrap(tasks.createTask({ name: "移行タスク" }));
      const t2 = unwrap(
        tasks.createTask({
          name: "別タスク",
          environmentId: t1.environmentId ?? "",
        }),
      );
      const both = unwrap(tasks.setWikiMode(t1.id, "both"));
      const envWikiId = both.wikiId as string;
      const taskWikiId = both.taskWikiId as string;

      // 両方の Wiki に同名のノート「デプロイ手順」を作成
      const envSame = unwrap(
        wiki.createPage({
          wikiId: envWikiId,
          title: "デプロイ手順",
          aliases: [],
          body: "チーム標準のデプロイ手順です。",
        }),
      );
      const taskSame = unwrap(
        wiki.createPage({
          wikiId: taskWikiId,
          title: "デプロイ手順",
          aliases: [],
          body: "このタスク限定の暫定手順です。",
        }),
      );

      // 参照資料には両方の同名ノートが所属ラベル付きで含まれる
      const buildContext = createWikiContextBuilder(wiki, tasks);
      const context = buildContext(
        { groupId: "g1", taskId: t1.id },
        "デプロイ手順を教えて",
      );
      expect(context).toBeDefined();
      expect(context?.pages.map((p) => p.id)).toContain(envSame.id);
      expect(context?.pages.map((p) => p.id)).toContain(taskSame.id);
      expect(context?.text).toContain(
        `id="${envSame.id}" title="デプロイ手順" wiki="環境の Wiki"`,
      );
      expect(context?.text).toContain(
        `id="${taskSame.id}" title="デプロイ手順" wiki="タスク限定 Wiki"`,
      );

      // Wiki ツール: list_pages / read_page / create_page / update_page
      const handlers = createWikiToolHandlers(
        { wiki, tasks },
        { taskId: t1.id },
      );
      const listed = unwrap(handlers.listPages());
      expect(listed).toContain("環境の Wiki のページ");
      expect(listed).toContain(`デプロイ手順（id: ${envSame.id}）`);
      expect(listed).toContain("タスク限定 Wiki のページ");
      expect(listed).toContain(`デプロイ手順（id: ${taskSame.id}）`);

      expect(unwrap(handlers.readPage({ id: envSame.id }))).toContain(
        "置き場所: 環境の Wiki のページ",
      );
      expect(unwrap(handlers.readPage({ id: taskSame.id }))).toContain(
        "置き場所: タスク限定 Wiki のページ",
      );

      // 文脈に応じた作成先指定: 環境の Wiki / タスク限定 Wiki / 省略時（安全側: タスク限定 Wiki）
      const envCreated = unwrap(
        handlers.createPage({
          title: "共通規約",
          body: "チーム共通のルール",
          scope: "environment_wiki",
        }),
      );
      expect(envCreated).toContain(
        "環境の Wiki のページ「共通規約」を作成しました",
      );
      const taskCreated = unwrap(
        handlers.createPage({
          title: "調査メモ",
          body: "このタスク限りのメモ",
          scope: "task_wiki",
        }),
      );
      expect(taskCreated).toContain(
        "タスク限定 Wiki のページ「調査メモ」を作成しました",
      );
      const defaultCreated = unwrap(
        handlers.createPage({
          title: "迷うメモ",
          body: "共有するか迷う内容",
        }),
      );
      expect(defaultCreated).toContain(
        "タスク限定 Wiki のページ「迷うメモ」を作成しました",
      );

      expect(unwrap(wiki.listPages(envWikiId)).map((p) => p.title)).toContain(
        "共通規約",
      );
      expect(unwrap(wiki.listPages(taskWikiId)).map((p) => p.title)).toEqual(
        expect.arrayContaining(["調査メモ", "迷うメモ"]),
      );

      // 同じ環境の別タスクからは共通規約は見えるが、タスク限定 Wiki は読めない
      const otherHandlers = createWikiToolHandlers(
        { wiki, tasks },
        { taskId: t2.id },
      );
      const otherListed = unwrap(otherHandlers.listPages());
      expect(otherListed).toContain("共通規約");
      expect(otherListed).not.toContain("調査メモ");
      expect(
        Result.isFailure(otherHandlers.readPage({ id: taskSame.id })),
      ).toBe(true);
      // 環境 Wiki のみモードでは task_wiki 指定を拒否する
      expect(
        Result.isFailure(
          otherHandlers.createPage({
            title: "不可",
            body: "x",
            scope: "task_wiki",
          }),
        ),
      ).toBe(true);

      // ツール説明と承認カード表示
      const instructions = wikiToolInstructions(undefined, {
        hasWiki: true,
        wikiMode: "both",
        hasEnvironmentWiki: true,
      });
      expect(instructions).toContain('"environment_wiki"');
      expect(instructions).toContain('"task_wiki"');
      expect(instructions).toContain("共有すべきか迷う内容");
      expect(
        summarizeToolInput(WIKI_TOOL_NAMES.createPage, {
          title: "共通規約",
          scope: "environment_wiki",
        }),
      ).toBe("共通規約（環境の Wiki）");
      expect(
        summarizeToolInput(WIKI_TOOL_NAMES.createPage, {
          title: "調査メモ",
          scope: "task_wiki",
        }),
      ).toBe("調査メモ（タスク限定 Wiki）");
    } finally {
      sqlite.close();
    }
  });

  test("用語ノートの自動作成で、both モードのときは文脈ごとに環境の Wiki とタスク限定 Wiki へ振り分ける", async () => {
    const { db, sqlite } = unwrap(openDatabase(":memory:"));
    try {
      const tasks = createTaskRepository(db);
      const chats = createChatRepository(db);
      const wiki = createWikiRepository(db);

      const t1 = unwrap(tasks.createTask({ name: "認証移行" }));
      const both = unwrap(tasks.setWikiMode(t1.id, "both"));
      const chat = unwrap(chats.createChat({ cwd: "/tmp", taskId: t1.id }));
      const envWikiId = both.wikiId as string;
      const taskWikiId = both.taskWikiId as string;

      let capturedPrompt = "";
      const writer = createTermPageWriter({
        tasks,
        wiki,
        extract: async (prompt) => {
          capturedPrompt = prompt;
          return JSON.stringify([
            {
              term: "OIDC共通手順",
              aliases: [],
              summary: "チームで共通の OIDC 設定手順。",
              destination: "environment",
            },
            {
              term: "暫定回避策A",
              aliases: [],
              summary: "今回の認証移行タスクだけの回避策。",
              destination: "task",
            },
            {
              term: "未分類メモ",
              aliases: [],
              summary: "作成先が省略された場合は安全側へ。",
            },
          ]);
        },
      });

      const created = await writer({
        chatId: chat.id,
        taskId: t1.id,
        messageId: "m1",
        question: "OIDC について整理して",
        answer:
          "OIDC共通手順に従いつつ、暫定回避策Aと未分類メモを残しておきます。",
      });

      expect(capturedPrompt).toContain('"destination"');
      expect(capturedPrompt).toContain("<task-context>");
      expect(created).toHaveLength(3);

      const envTitles = unwrap(wiki.listPages(envWikiId)).map((p) => p.title);
      const taskTitles = unwrap(wiki.listPages(taskWikiId)).map((p) => p.title);
      expect(envTitles).toEqual(["OIDC共通手順"]);
      expect(taskTitles).toEqual(["暫定回避策A", "未分類メモ"]);
    } finally {
      sqlite.close();
    }
  });
});
