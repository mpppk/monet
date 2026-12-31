import { describe, expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { createChatRepository } from "../../src/db/chat-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import { createTaskRepository } from "../../src/db/task-repository.ts";
import {
  TASK_READ_TOOL_NAMES,
  TASK_TOOL_NAMES,
  taskToolLabel,
} from "../../src/task/tool-names.ts";
import {
  createTaskToolHandlers,
  TASK_TOOL_INSTRUCTIONS,
  TaskToolInputError,
  toTaskToolResult,
} from "../../src/task/tools.ts";

const setup = () => {
  const opened = openDatabase(":memory:");
  if (Result.isFailure(opened)) throw opened.error;
  const tasks = createTaskRepository(opened.value.db);
  const create = (name: string) => {
    const task = tasks.createTask({ name, directories: ["/work"] });
    if (Result.isFailure(task)) throw task.error;
    return task.value;
  };
  const task = create("認可基盤");
  const other = create("監査ログ");
  return {
    tasks,
    task,
    other,
    handlers: createTaskToolHandlers({ tasks }, task.id),
  };
};

const unwrap = <T>(result: Result.Result<T, unknown>): T => {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
};

const reason = (result: Result.Result<unknown, unknown>): string => {
  if (Result.isSuccess(result)) throw new Error("成功してしまった");
  expect(result.error).toBeInstanceOf(TaskToolInputError);
  return (result.error as TaskToolInputError).message;
};

describe("タスクのツール（#187）", () => {
  test("所属タスクの関連リンクを10件ずつ取得し、表示名・URL・説明を横断して検索する", () => {
    const { tasks, task, other, handlers } = setup();
    for (let i = 0; i < 300; i++)
      unwrap(
        tasks.createLink({
          taskId: task.id,
          url: `https://example.com/docs/${i}`,
          label: `設計${i}`,
          description: i < 11 ? "API仕様" : null,
        }),
      );
    unwrap(
      tasks.createLink({
        taskId: other.id,
        url: "https://example.com/docs/private",
        label: "設計",
        description: "API仕様",
      }),
    );
    const first = unwrap(handlers.searchLinks({}));
    expect(first).toContain("該当300件");
    expect(first.match(/URL: /g)).toHaveLength(10);
    expect(first).toContain("次は search_links の page: 2");
    const last = unwrap(handlers.searchLinks({ page: 30 }));
    expect(last).toContain("docs/299");
    expect(last).not.toContain("次は");
    const result = unwrap(
      handlers.searchLinks({ query: "設計　DOCS api", page: 2 }),
    );
    expect(result).toContain("該当11件");
    expect(result).toContain("docs/10");
    expect(result).not.toContain("private");
    expect(result.match(/URL: /g)).toHaveLength(1);
    expect(unwrap(handlers.searchLinks({ query: "該当なし" }))).toContain(
      "該当0件",
    );
  });

  test("get_task は会話に添える上限を超える進捗メモも全文を返す", () => {
    const { tasks, task, handlers } = setup();
    const progressNote = "進".repeat(2000) + "末尾";
    unwrap(tasks.updateProgress(task.id, { progressNote }));
    expect(unwrap(handlers.getTask())).toContain(progressNote);
  });

  test("指定した項目だけを更新し、変更内容を返す", () => {
    const { tasks, task, handlers } = setup();
    unwrap(
      tasks.updateProgress(task.id, {
        progressNote: "設計を進めた",
      }),
    );
    const text = unwrap(
      handlers.updateTask({
        status: "in_progress",
      }),
    );
    expect(text).toContain("状態: 未着手 → 進行中");
    expect(text).not.toContain("進捗メモ");
    const updated = unwrap(tasks.getTask(task.id));
    expect(updated).toMatchObject({
      name: "認可基盤",
      status: "in_progress",
      progressNote: "設計を進めた",
    });

    expect(unwrap(handlers.updateTask({ name: " 認可基盤 v2 " }))).toContain(
      "タスク名: 認可基盤 → 認可基盤 v2",
    );
    expect(unwrap(tasks.getTask(task.id)).status).toBe("in_progress");
  });

  test("画面と同じ検証をかけ、変えずに理由を返す", () => {
    const { tasks, task, handlers } = setup();
    expect(reason(handlers.updateTask({}))).toContain("変える項目がありません");
    expect(reason(handlers.updateTask({ name: "  " }))).toContain("name:");
    expect(
      reason(handlers.updateTask({ progress_note: "あ".repeat(20_001) })),
    ).toContain("進捗:");
    expect(unwrap(tasks.getTask(task.id))).toMatchObject({
      name: "認可基盤",
      progressNote: "",
    });
  });

  test("会話のタスクの完了期限だけを更新し、日付をそのまま返す（#305）", () => {
    const { tasks, task, other, handlers } = setup();
    expect(unwrap(handlers.getTask())).toContain("完了期限: （なし）");
    expect(reason(handlers.updateTask({ due_date: "2027-02-29" }))).toContain(
      "YYYY-MM-DD",
    );
    expect(unwrap(handlers.updateTask({ due_date: "2028-02-29" }))).toContain(
      "完了期限: （なし） → 2028-02-29",
    );
    expect(unwrap(handlers.getTask())).toContain("完了期限: 2028-02-29");
    expect(unwrap(tasks.getTask(task.id)).progressUpdatedAt).toBeNull();
    expect(unwrap(tasks.getTask(other.id)).dueDate).toBeNull();
    expect(unwrap(handlers.updateTask({ due_date: null }))).toContain(
      "完了期限: 2028-02-29 → （なし）",
    );
  });

  test("関連リンクを追加・編集し、一覧と id を読める", () => {
    const { tasks, task, handlers } = setup();
    expect(
      unwrap(
        handlers.addLink({
          url: " https://example.com/design ",
          label: "設計資料",
        }),
      ),
    ).toContain("表示名: 設計資料 / URL: https://example.com/design");
    const [link] = unwrap(tasks.listLinks(task.id));
    if (link === undefined) throw new Error("リンクが無い");
    expect(unwrap(handlers.getTask())).toContain(
      `- id: ${link.id} / 表示名: 設計資料 / URL: https://example.com/design`,
    );

    // 指定しなかった項目はそのまま。表示名を空にすると URL を表示する
    expect(
      unwrap(
        handlers.updateLink({ id: link.id, url: "https://example.com/v2" }),
      ),
    ).toContain("変更後: 表示名: 設計資料 / URL: https://example.com/v2");
    unwrap(handlers.updateLink({ id: link.id, label: "" }));
    expect(unwrap(tasks.listLinks(task.id))).toMatchObject([
      { id: link.id, url: "https://example.com/v2", label: null },
    ]);
  });

  test("不正な URL や、ほかのタスクのリンクは変えずに理由を返す", () => {
    const { tasks, task, other, handlers } = setup();
    expect(reason(handlers.addLink({ url: "javascript:alert(1)" }))).toContain(
      "http または https",
    );
    expect(unwrap(tasks.listLinks(task.id))).toEqual([]);

    const foreign = unwrap(
      tasks.createLink({
        taskId: other.id,
        url: "https://example.com/other",
        label: "別タスク",
      }),
    );
    expect(
      reason(
        handlers.updateLink({ id: foreign.id, url: "https://evil.example" }),
      ),
    ).toContain("このタスクにありません");
    expect(unwrap(tasks.listLinks(other.id))).toMatchObject([
      { url: "https://example.com/other", label: "別タスク" },
    ]);
    const mine = unwrap(handlers.addLink({ url: "https://example.com/mine" }));
    expect(mine).toContain("URL: https://example.com/mine");
    const link = unwrap(tasks.listLinks(task.id))[0];
    expect(
      reason(handlers.updateLink({ id: link?.id ?? "", url: "ftp://x" })),
    ).toContain("http または https");
  });

  test("属するタスクの関連リンクを消し、消したリンクの表示名と URL を返す。ない id・ほかのタスクのリンクは消せない（#540）", () => {
    const { tasks, task, other, handlers } = setup();
    const link = unwrap(
      tasks.createLink({
        taskId: task.id,
        url: "https://calendar.example.com/event/1",
        label: "別件の予定",
      }),
    );
    const kept = unwrap(
      tasks.createLink({
        taskId: task.id,
        url: "https://example.com/spec",
        label: null,
      }),
    );
    const foreign = unwrap(
      tasks.createLink({
        taskId: other.id,
        url: "https://example.com/other",
        label: "別タスク",
      }),
    );

    const removed = unwrap(handlers.removeLink({ id: link.id }));
    expect(removed).toContain("関連リンクを消しました。");
    expect(removed).toContain(
      "表示名: 別件の予定 / URL: https://calendar.example.com/event/1",
    );
    expect(unwrap(tasks.listLinks(task.id))).toMatchObject([{ id: kept.id }]);

    // 表示名の無いリンクは「（なし）」と返す
    expect(unwrap(handlers.removeLink({ id: kept.id }))).toContain(
      "表示名: （なし） / URL: https://example.com/spec",
    );
    expect(unwrap(tasks.listLinks(task.id))).toEqual([]);

    // ない id（消したものを含む）・ほかのタスクのリンクは消さずに理由を返す
    expect(reason(handlers.removeLink({ id: link.id }))).toContain(
      "このタスクにありません",
    );
    expect(reason(handlers.removeLink({ id: "missing" }))).toContain(
      "get_task で id を確かめてください",
    );
    expect(reason(handlers.removeLink({ id: foreign.id }))).toContain(
      "このタスクにありません",
    );
    expect(unwrap(tasks.listLinks(other.id))).toMatchObject([
      { id: foreign.id },
    ]);
  });

  test("属するタスクをアーカイブ・復元でき、ほかのタスクには影響しない（#415）", () => {
    const { tasks, task, other, handlers } = setup();
    expect(unwrap(handlers.archiveTask({}))).toContain("アーカイブしました");
    expect(unwrap(tasks.getTask(task.id)).archivedAt).not.toBeNull();
    expect(unwrap(tasks.getTask(other.id)).archivedAt).toBeNull();
    expect(unwrap(handlers.getTask())).toContain("アーカイブ: アーカイブ済み");

    // すでにアーカイブ済みならそのまま伝える
    expect(unwrap(handlers.archiveTask({ archived: true }))).toContain(
      "すでにアーカイブされています",
    );

    // 復元できる
    expect(unwrap(handlers.archiveTask({ archived: false }))).toContain(
      "アーカイブから復元しました",
    );
    expect(unwrap(tasks.getTask(task.id)).archivedAt).toBeNull();
    expect(unwrap(handlers.archiveTask({ archived: false }))).toContain(
      "アーカイブされていません",
    );
  });

  test("属するタスクを削除でき、所属していた会話は未所属に戻る。削除後のツール呼び出しはタスク不在エラーになる（#415）", () => {
    const opened = openDatabase(":memory:");
    if (Result.isFailure(opened)) throw opened.error;
    const tasks = createTaskRepository(opened.value.db);
    const chats = createChatRepository(opened.value.db);
    const task = unwrap(
      tasks.createTask({ name: "重複タスク", directories: ["/work"] }),
    );
    const other = unwrap(
      tasks.createTask({ name: "残すタスク", directories: ["/work"] }),
    );
    const chat = unwrap(chats.createChat({ cwd: "/work", taskId: task.id }));
    const link = unwrap(
      tasks.createLink({
        taskId: task.id,
        url: "https://example.com/spec",
        label: "仕様",
      }),
    );
    const handlers = createTaskToolHandlers({ tasks }, task.id);

    expect(unwrap(handlers.deleteTask())).toContain("削除しました");
    // タスクは消え、ほかのタスクは残る。所属していた会話は未所属に戻る
    expect(Result.isFailure(tasks.getTask(task.id))).toBe(true);
    expect(unwrap(tasks.getTask(other.id)).name).toBe("残すタスク");
    expect(unwrap(chats.getChat(chat.id)).chat.taskId).toBeNull();

    // 削除後に同じ会話のタスクツールを呼ぶと、タスクが無いことを分かるエラーになる
    for (const result of [
      handlers.getTask(),
      handlers.updateTask({ status: "done" }),
      handlers.addLink({ url: "https://example.com/new" }),
      handlers.updateLink({ id: link.id, label: "更新" }),
      handlers.removeLink({ id: link.id }),
      handlers.archiveTask({ archived: true }),
      handlers.deleteTask(),
    ]) {
      expect(Result.isFailure(result)).toBe(true);
      const mcp = toTaskToolResult(result);
      expect(mcp.isError).toBe(true);
      expect(mcp.content[0]?.text).toContain("タスクが見つかりません");
    }
  });

  test("archive_task と delete_task は承認必須で、表示名と説明を持つ（#415）", () => {
    expect(TASK_READ_TOOL_NAMES).not.toContain(TASK_TOOL_NAMES.archiveTask);
    expect(TASK_READ_TOOL_NAMES).not.toContain(TASK_TOOL_NAMES.deleteTask);
    expect(taskToolLabel(TASK_TOOL_NAMES.archiveTask)).toBe(
      "タスク: アーカイブ",
    );
    expect(taskToolLabel(TASK_TOOL_NAMES.deleteTask)).toBe("タスク: 削除");
    expect(TASK_TOOL_INSTRUCTIONS).toContain("archive_task");
    expect(TASK_TOOL_INSTRUCTIONS).toContain("delete_task");
    expect(TASK_TOOL_INSTRUCTIONS).toContain("利用者が明示的に求めたときだけ");
  });
});

describe("スヌーズのツール（#458）", () => {
  /** 2026-12-03 10:00（UTC）に呼んでいる。 */
  const NOW = new Date("2026-12-03T10:00:00Z");
  const setupSnooze = () => {
    const opened = openDatabase(":memory:");
    if (Result.isFailure(opened)) throw opened.error;
    const events: { before: string; after: string; source: string }[] = [];
    const tasks = createTaskRepository(opened.value.db, {
      onProgressSaved: (before, after, origin) =>
        events.push({
          before: before.status,
          after: after.status,
          source: origin.source,
        }),
    });
    const task = unwrap(
      tasks.createTask({ name: "最終面接", directories: ["/work"] }),
    );
    unwrap(tasks.updateProgress(task.id, { status: "in_progress" }));
    events.length = 0;
    const handlers = createTaskToolHandlers(
      { tasks, now: () => NOW },
      task.id,
      { source: "chat", chatId: "chat-1" },
    );
    return { tasks, task, handlers, events };
  };

  test("終了日時まで保留にし、終了後の状態を省くとスヌーズ前の状態に戻す。会話からの変更として通知する", () => {
    const { tasks, task, handlers, events } = setupSnooze();
    const text = unwrap(handlers.snoozeTask({ until: "2026-12-11T03:00:00Z" }));
    expect(text).toContain("タスクをスヌーズしました。");
    expect(text).toContain("終了後の状態: 進行中（in_progress）");
    const saved = unwrap(tasks.getTask(task.id));
    expect(saved).toMatchObject({
      status: "on_hold",
      snoozeTarget: "in_progress",
    });
    expect(saved.snoozedUntil?.toISOString()).toBe("2026-12-11T03:00:00.000Z");
    expect(events).toEqual([
      { before: "in_progress", after: "on_hold", source: "chat" },
    ]);
    // get_task でスヌーズと現在日時を読める
    const info = unwrap(handlers.getTask());
    expect(info).toMatch(
      /スヌーズ: \S+ まで（終了後の状態: 進行中（in_progress））/,
    );
    expect(info).toContain("現在日時: ");
  });

  test("スヌーズ中に変更すると予約を差し替え、終了後の状態は前の予約を引き継ぐ。解除すると保留のまま予約だけ消す", () => {
    const { tasks, task, handlers } = setupSnooze();
    unwrap(
      handlers.snoozeTask({
        until: "2026-12-11T03:00:00Z",
        resume_status: "needs_review",
      }),
    );
    const changed = unwrap(
      handlers.snoozeTask({ until: "2026-12-11T12:00:00+09:00" }),
    );
    expect(changed).toContain("スヌーズを変更しました。");
    expect(unwrap(tasks.getTask(task.id))).toMatchObject({
      status: "on_hold",
      snoozeTarget: "needs_review",
    });
    expect(unwrap(tasks.getTask(task.id)).snoozedUntil?.toISOString()).toBe(
      "2026-12-11T03:00:00.000Z",
    );

    expect(unwrap(handlers.snoozeTask({ cancel: true }))).toContain(
      "スヌーズを解除しました。状態は 保留（on_hold） のままです。",
    );
    expect(unwrap(tasks.getTask(task.id))).toMatchObject({
      status: "on_hold",
      snoozedUntil: null,
      snoozeTarget: null,
    });
    expect(unwrap(handlers.getTask())).toContain("スヌーズ: （なし）");
    expect(unwrap(handlers.snoozeTask({ cancel: true }))).toContain(
      "スヌーズは設定されていません",
    );
    // 予約の無い保留からは、戻す状態を指定しないとスヌーズできない
    expect(
      reason(handlers.snoozeTask({ until: "2026-12-12T00:00:00Z" })),
    ).toContain("resume_status");
  });

  test("タイムゾーンの無い日時・過去の日時・矛盾する指定は、変えずに理由を返す", () => {
    const { tasks, task, handlers, events } = setupSnooze();
    expect(
      reason(handlers.snoozeTask({ until: "2026-12-11T12:00:00" })),
    ).toContain("タイムゾーン付き");
    expect(
      reason(handlers.snoozeTask({ until: "2026-12-03T09:59:00Z" })),
    ).toContain("現在");
    expect(reason(handlers.snoozeTask({}))).toContain("until");
    expect(
      reason(
        handlers.snoozeTask({ cancel: true, until: "2026-12-11T03:00:00Z" }),
      ),
    ).toContain("cancel");
    expect(unwrap(tasks.getTask(task.id)).status).toBe("in_progress");
    expect(events).toEqual([]);
  });

  test("承認が必要で、表示名と使い方の説明を持つ", () => {
    expect(TASK_READ_TOOL_NAMES).not.toContain(TASK_TOOL_NAMES.snoozeTask);
    expect(taskToolLabel(TASK_TOOL_NAMES.snoozeTask)).toBe("タスク: スヌーズ");
    expect(TASK_TOOL_INSTRUCTIONS).toContain("snooze_task");
    expect(TASK_TOOL_INSTRUCTIONS).toContain("タイムゾーン付き");
    expect(TASK_TOOL_INSTRUCTIONS).toContain(
      "利用者がスヌーズを求めたときだけ",
    );
  });
});

describe("チェックリストのツール（#501）", () => {
  test("get_task に項目を含め、追加・チェック・本文の変更ができる。全部チェックしても状態は変えない", () => {
    const { tasks, task, handlers } = setup();
    expect(unwrap(handlers.getTask())).toContain("チェックリスト: （なし）");
    unwrap(tasks.updateProgress(task.id, { status: "in_progress" }));

    const added = unwrap(
      handlers.addChecklistItems({
        items: [" レポートの URL を参加者に送る ", "観点のレポートを頼む"],
      }),
    );
    expect(added).toContain("チェック項目を 2 件追加しました。");
    const [first, second] = unwrap(tasks.listChecklistItems(task.id));
    if (first === undefined || second === undefined) {
      throw new Error("項目がない");
    }
    expect(first.body).toBe("レポートの URL を参加者に送る");

    const text = unwrap(handlers.getTask());
    expect(text).toContain("チェックリスト（完了 0/2）:");
    expect(text).toContain(
      `- [ ] id: ${first.id} / レポートの URL を参加者に送る`,
    );

    expect(
      unwrap(handlers.updateChecklistItem({ id: first.id, done: true })),
    ).toContain("チェックを付けました。");
    const renamed = unwrap(
      handlers.updateChecklistItem({
        id: second.id,
        done: true,
        text: "田中さんに観点のレポートを頼む",
      }),
    );
    expect(renamed).toContain(
      "本文: 観点のレポートを頼む → 田中さんに観点のレポートを頼む",
    );
    expect(renamed).toContain("チェックリストは完了 2/2 です。");
    expect(unwrap(handlers.getTask())).toContain(
      `- [x] id: ${first.id} / レポートの URL を参加者に送る`,
    );
    expect(unwrap(tasks.getTask(task.id)).status).toBe("in_progress");
  });

  test("ほかのタスクの項目・空の本文・変える項目なしは、変えずに理由を返す", () => {
    const { tasks, other, handlers } = setup();
    const [foreign] = unwrap(tasks.addChecklistItems(other.id, ["ほか"]));
    if (foreign === undefined) throw new Error("項目がない");
    expect(
      reason(handlers.updateChecklistItem({ id: foreign.id, done: true })),
    ).toContain("このタスクにありません");
    expect(unwrap(tasks.listChecklistItems(other.id))[0]?.done).toBe(false);
    expect(reason(handlers.addChecklistItems({ items: [] }))).toContain(
      "items",
    );
    expect(reason(handlers.addChecklistItems({ items: ["  "] }))).toContain(
      "本文を入力",
    );
    expect(reason(handlers.updateChecklistItem({ id: foreign.id }))).toContain(
      "変える項目がありません",
    );
  });

  test("承認が必要で、表示名と使い方の説明を持つ", () => {
    for (const name of [
      TASK_TOOL_NAMES.addChecklistItems,
      TASK_TOOL_NAMES.updateChecklistItem,
    ]) {
      expect(TASK_READ_TOOL_NAMES).not.toContain(name);
    }
    expect(taskToolLabel(TASK_TOOL_NAMES.addChecklistItems)).toBe(
      "タスク: チェック項目を追加",
    );
    expect(TASK_TOOL_INSTRUCTIONS).toContain("update_checklist_item");
    expect(TASK_TOOL_INSTRUCTIONS).toContain("タスクの状態は変えない");
  });
});
