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
  test("指定した項目だけを更新し、変更内容を返す", () => {
    const { tasks, task, handlers } = setup();
    unwrap(
      tasks.updateProgress(task.id, {
        progressNote: "設計を進めた",
        nextAction: "調査する",
      }),
    );
    const text = unwrap(
      handlers.updateTask({
        status: "in_progress",
        goal: " API 仕様をレビューする ",
      }),
    );
    expect(text).toContain("状態: 未着手 → 進行中");
    expect(text).toContain("ゴール: 調査する → API 仕様をレビューする");
    expect(text).not.toContain("進捗メモ");
    const updated = unwrap(tasks.getTask(task.id));
    expect(updated).toMatchObject({
      name: "認可基盤",
      status: "in_progress",
      progressNote: "設計を進めた",
      nextAction: "API 仕様をレビューする",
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
    expect(reason(handlers.updateTask({ goal: "あ".repeat(4001) }))).toContain(
      "進捗:",
    );
    expect(unwrap(tasks.getTask(task.id))).toMatchObject({
      name: "認可基盤",
      nextAction: "",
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
