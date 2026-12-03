import { describe, expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { createEnvironmentRepository } from "../../src/db/environment-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import { createTaskRepository } from "../../src/db/task-repository.ts";
import { createWikiHistoryRepository } from "../../src/db/wiki-history-repository.ts";
import { createWikiRepository } from "../../src/db/wiki-repository.ts";
import { summarizeToolInput } from "../../src/web/lib/tool-display.ts";
import { WIKI_TOOL_NAMES } from "../../src/wiki/tool-names.ts";
import {
  createWikiToolHandlers,
  createWikiToolServers,
  WikiToolInputError,
  wikiToolInstructions,
} from "../../src/wiki/tools.ts";

const unwrap = <T>(result: Result.Result<T, unknown>): T => {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
};

const errorOf = (result: Result.Result<string, unknown>) => {
  expect(Result.isFailure(result)).toBe(true);
  return Result.isFailure(result) ? result.error : undefined;
};

const idIn = (text: string): string => {
  const id = /id: ([0-9a-f-]+)）/.exec(text)?.[1];
  if (id === undefined) throw new Error(`id がない: ${text}`);
  return id;
};

const setup = () => {
  const { db } = unwrap(openDatabase(":memory:"));
  const tasks = createTaskRepository(db);
  const wiki = createWikiRepository(db);
  const history = createWikiHistoryRepository(db);
  const environments = createEnvironmentRepository(db);
  const task = unwrap(tasks.createTask({ name: "採用" }));
  const other = unwrap(tasks.createTask({ name: "経費精算" }));
  const wikiId = task.wikiId ?? "";
  const handlersOf = (taskId: string, batchId = "run-1") =>
    createWikiToolHandlers(
      { wiki, tasks, history },
      { taskId, chatId: "chat-1", batchId, question: "まとめて" },
    );
  return {
    tasks,
    wiki,
    history,
    environments,
    task,
    other,
    wikiId,
    handlers: handlersOf(task.id),
    handlersOf,
  };
};

describe("会話の Wiki ツールでタスク限定ノートを扱う（#456）", () => {
  test("scope: task でタスク限定ノートに作り、版とチェックポイントを残す。省略すれば Wiki に作る", () => {
    const { wiki, history, task, wikiId, handlers } = setup();
    const created = unwrap(
      handlers.createPage({
        title: "候補者 A さん",
        aliases: ["Aさん"],
        body: "一次面接: 合格",
        scope: "task",
      }),
    );
    expect(created).toContain(
      "タスク限定ノート「候補者 A さん」を作成しました",
    );
    const notes = unwrap(wiki.listTaskScopePages(task.id));
    expect(notes.map((p) => p.title)).toEqual(["候補者 A さん"]);
    // Wiki には作らない
    expect(unwrap(wiki.listPages(wikiId))).toEqual([]);

    const noteWikiId = notes[0]?.wikiId ?? "";
    expect(
      unwrap(history.listPageVersions(notes[0]?.id ?? ""))[0],
    ).toMatchObject({ actor: "claude", tool: "create_page", batchId: "run-1" });
    expect(
      unwrap(history.listCheckpoints(noteWikiId)).map((cp) => cp.auto),
    ).toEqual([true]);

    const inWiki = unwrap(
      handlers.createPage({ title: "面接の進め方", body: "手順" }),
    );
    expect(inWiki).toContain("ページ「面接の進め方」を作成しました");
    expect(unwrap(wiki.listPages(wikiId)).map((p) => p.title)).toEqual([
      "面接の進め方",
    ]);
    // 置き場所ごとに 1 回ずつチェックポイントを作る
    expect(unwrap(history.listCheckpoints(wikiId))).toHaveLength(1);
    expect(unwrap(history.listCheckpoints(noteWikiId))).toHaveLength(1);
  });

  test("list_pages は置き場所ごとに分けて返し、read_page は置き場所を返す", () => {
    const { handlers } = setup();
    expect(unwrap(handlers.listPages())).toBe(
      "Wiki にページはまだありません。\n\nタスク限定ノートはまだありません。",
    );
    const page = idIn(
      unwrap(handlers.createPage({ title: "面接の進め方", body: "手順" })),
    );
    const note = idIn(
      unwrap(
        handlers.createPage({
          title: "候補者 A さん",
          body: "メモ",
          scope: "task",
        }),
      ),
    );
    const list = unwrap(handlers.listPages());
    expect(list).toContain(
      `Wiki のページ（1 件）:\n- 面接の進め方（id: ${page}）`,
    );
    expect(list).toContain(
      `タスク限定ノート（このタスクだけのノート。1 件）:\n- 候補者 A さん（id: ${note}）`,
    );
    expect(unwrap(handlers.readPage({ id: note }))).toContain(
      "置き場所: タスク限定ノート（このタスクだけ）",
    );
    expect(unwrap(handlers.readPage({ id: page }))).toContain(
      "置き場所: Wiki のページ",
    );
  });

  test("タスク限定ノートを update_page・edit_page で書き換えられる。別のタスクのタスク限定ノートは扱えない", () => {
    const { wiki, other, handlers, handlersOf } = setup();
    const note = idIn(
      unwrap(
        handlers.createPage({
          title: "候補者 A さん",
          body: "一次面接: 未定",
          scope: "task",
        }),
      ),
    );
    expect(
      unwrap(
        handlers.editPage({
          id: note,
          old_string: "未定",
          new_string: "合格",
        }),
      ),
    ).toContain("タスク限定ノート「候補者 A さん」の本文を編集しました");
    expect(
      unwrap(handlers.updatePage({ id: note, aliases: ["Aさん"] })),
    ).toContain("タスク限定ノート「候補者 A さん」を更新しました");
    expect(unwrap(wiki.getPage(note))).toMatchObject({
      body: "一次面接: 合格",
      aliases: ["Aさん"],
    });

    // 別のタスクの会話からは、id を指定しても読めない・書けない・一覧に出ない
    const foreign = handlersOf(other.id);
    expect(errorOf(foreign.readPage({ id: note }))).toBeInstanceOf(
      WikiToolInputError,
    );
    expect(
      errorOf(foreign.updatePage({ id: note, body: "上書き" })),
    ).toBeInstanceOf(WikiToolInputError);
    expect(unwrap(foreign.listPages())).not.toContain(note);
    expect(unwrap(wiki.getPage(note)).body).toBe("一次面接: 合格");
  });

  test("同じ名前は作成先の中でだけ重複として断る。Wiki と同じ名前のタスク限定ノートは作れ、優先されることを伝える", () => {
    const { handlers } = setup();
    const page = idIn(
      unwrap(handlers.createPage({ title: "評価基準", body: "全体の基準" })),
    );
    const shadow = unwrap(
      handlers.createPage({
        title: "評価基準",
        body: "このポジションの基準",
        scope: "task",
      }),
    );
    expect(shadow).toContain("タスク限定ノート「評価基準」を作成しました");
    expect(shadow).toContain(
      `Wiki にも同じ名前のページ「評価基準」（id: ${page}）があります。このタスクでは、タスク限定ノートが優先されます。`,
    );
    const duplicate = errorOf(
      handlers.createPage({ title: "評価基準", body: "x", scope: "task" }),
    );
    expect(duplicate).toBeInstanceOf(WikiToolInputError);
    expect((duplicate as Error).message).toContain(
      "同じ名前のタスク限定ノート「評価基準」",
    );
  });

  test("Wiki を使わないタスクでも、タスク限定ノートは作れる。Wiki には作れない", () => {
    const { tasks, wiki, environments, handlersOf } = setup();
    const environment = unwrap(
      environments.createEnvironment({
        name: "Wiki なし",
        directories: ["/repo"],
        wikiId: null,
      }),
    );
    const task = unwrap(
      tasks.createTask({ name: "調査", environmentId: environment.id }),
    );
    expect(task.wikiId).toBeNull();
    const handlers = handlersOf(task.id);
    expect(unwrap(handlers.listPages())).toContain(
      "このタスクは Wiki を使っていません（タスク限定ノートだけを扱えます）。",
    );
    const refused = errorOf(handlers.createPage({ title: "用語", body: "" }));
    expect(refused).toBeInstanceOf(WikiToolInputError);
    expect((refused as Error).message).toContain('scope に "task"');
    const note = idIn(
      unwrap(handlers.createPage({ title: "用語", body: "", scope: "task" })),
    );
    expect(unwrap(wiki.listTaskScopePages(task.id)).map((p) => p.id)).toEqual([
      note,
    ]);
    expect(unwrap(handlers.readPage({ id: note }))).toContain("タイトル: 用語");

    // 会話にも Wiki のツールを渡し、タスク限定ノートだけを扱えると伝える
    const servers = createWikiToolServers({ wiki, tasks })({
      taskId: task.id,
      pageId: note,
    });
    expect(Object.keys(servers)).toEqual(["wiki"]);
    const instructions = wikiToolInstructions(undefined, { hasWiki: false });
    expect(instructions).toContain("扱えるのはタスク限定ノートだけです");
    expect(wikiToolInstructions(undefined)).not.toContain(
      "扱えるのはタスク限定ノートだけです",
    );
  });

  test("ツールの使い方に作成先の選び方を書き、承認カードにはタスク限定ノートと出す", () => {
    const instructions = wikiToolInstructions(undefined);
    expect(instructions).toContain("create_page の作成先（scope）");
    expect(instructions).toContain('"task" にしてタスク限定ノートに作る');
    expect(
      summarizeToolInput(WIKI_TOOL_NAMES.createPage, {
        title: "候補者 A さん",
        scope: "task",
      }),
    ).toBe("候補者 A さん（タスク限定ノート）");
    expect(
      summarizeToolInput(WIKI_TOOL_NAMES.createPage, { title: "評価基準" }),
    ).toBe("評価基準");
  });
});
