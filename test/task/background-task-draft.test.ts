import { beforeEach, describe, expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { createEnvironmentRepository } from "../../src/db/environment-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import {
  createTaskRepository,
  type TaskRepository,
} from "../../src/db/task-repository.ts";
import {
  createBackgroundTaskDraftService,
  initialTaskNameFromUrl,
} from "../../src/task/background-task-draft.ts";
import {
  type TaskDraft,
  type TaskDrafter,
  TaskDraftUnavailableError,
} from "../../src/task/task-draft.ts";

const unwrap = <T>(result: Result.Result<T, unknown>): T => {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
};

let tasks: TaskRepository;
let defaultEnvId: string;
let suggestedEnvId: string;

beforeEach(() => {
  const opened = unwrap(openDatabase(":memory:"));
  tasks = createTaskRepository(opened.db);
  const environments = createEnvironmentRepository(opened.db);
  defaultEnvId = unwrap(
    environments.createEnvironment({
      name: "既定の環境",
      directories: ["/repo/default"],
    }),
  ).id;
  suggestedEnvId = unwrap(
    environments.createEnvironment({
      name: "ログイン基盤",
      directories: ["/repo/auth"],
    }),
  ).id;
});

const createInitialUrlTask = (
  url: string,
  options?: {
    description?: string;
    goal?: string;
    environmentId?: string;
  },
) =>
  unwrap(
    tasks.createTask({
      name: initialTaskNameFromUrl(url),
      environmentId: options?.environmentId ?? defaultEnvId,
      ...(options?.description ? { description: options.description } : {}),
      ...(options?.goal ? { progress: { nextAction: options.goal } } : {}),
      links: [{ url, label: null }],
    }),
  );

describe("URL からのバックグラウンド自動入力（#465）", () => {
  test("長い URL を 100 文字以内の仮のタスク名に収める", () => {
    const longUrl = `https://example.com/${"a".repeat(120)}`;
    const name = initialTaskNameFromUrl(longUrl);
    expect([...name].length).toBe(100);
    expect(name.endsWith("…")).toBe(true);
  });

  test("完了時にタイトル・説明・ゴール・環境・関連リンクを反映し、元の URL を保持する", async () => {
    const URL = "https://slack.example.com/archives/C1/p1";
    const created = createInitialUrlTask(URL);
    const updatedTasks: string[] = [];
    const unlabeledLinks: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const draftTask: TaskDrafter = async () => {
      await gate;
      return Result.succeed<TaskDraft>({
        title: "ログイン失敗時の 500 エラーを直す",
        description: "パスワードを間違えると 500 エラーになる。",
        goal: "エラーメッセージが表示される",
        links: [
          { url: URL, label: null },
          { url: "https://example.com/issues/42", label: "再現手順" },
          { url: "https://example.com/docs/auth", label: null },
        ],
        environmentId: suggestedEnvId,
      });
    };
    const service = createBackgroundTaskDraftService({
      tasks,
      draftTask,
      onTaskUpdated: (id) => updatedTasks.push(id),
      onUnlabeledLink: (link) => unlabeledLinks.push(link.url),
    });

    service.start({
      taskId: created.id,
      url: URL,
      baseline: {
        name: created.name,
        description: created.description,
        goal: created.nextAction,
        environmentId: created.environmentId,
      },
      locked: { description: false, goal: false, environment: false },
      goalStarted: false,
    });
    expect(service.statusOf(created.id)).toEqual({
      status: "running",
      url: URL,
    });

    release();
    await service.settled();

    expect(service.statusOf(created.id)).toBeUndefined();
    const after = unwrap(tasks.getTask(created.id));
    expect(after.name).toBe("ログイン失敗時の 500 エラーを直す");
    expect(after.description).toBe("パスワードを間違えると 500 エラーになる。");
    expect(after.nextAction).toBe("エラーメッセージが表示される");
    expect(after.environmentId).toBe(suggestedEnvId);
    const links = unwrap(tasks.listLinks(created.id));
    expect(links.map((link) => [link.url, link.label])).toEqual([
      [URL, null],
      ["https://example.com/issues/42", "再現手順"],
      ["https://example.com/docs/auth", null],
    ]);
    expect(updatedTasks).toEqual([created.id]);
    expect(unlabeledLinks).toEqual(["https://example.com/docs/auth"]);
  });

  test("作成時に指定した項目・生成中に手動で編集した項目と手動追加リンクは上書きしない", async () => {
    const URL = "https://slack.example.com/archives/C1/slow";
    const created = createInitialUrlTask(URL, {
      description: "作成時に入れた説明",
      environmentId: defaultEnvId,
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const service = createBackgroundTaskDraftService({
      tasks,
      draftTask: async () => {
        await gate;
        return Result.succeed<TaskDraft>({
          title: "AI が提案したタイトル",
          description: "AI が提案した説明",
          goal: "AI が提案したゴール",
          links: [
            { url: URL, label: null },
            { url: "https://example.com/issues/42", label: "再現手順" },
          ],
          environmentId: suggestedEnvId,
        });
      },
    });

    service.start({
      taskId: created.id,
      url: URL,
      baseline: {
        name: created.name,
        description: created.description,
        goal: created.nextAction,
        environmentId: created.environmentId,
      },
      locked: { description: true, goal: false, environment: true },
      goalStarted: false,
    });

    // 生成中に利用者がタイトル・ゴール・関連リンクを手動で編集する
    unwrap(tasks.renameTask(created.id, "手動で決めたタイトル"));
    unwrap(tasks.updateProgress(created.id, { nextAction: "手動のゴール" }));
    unwrap(
      tasks.createLink({
        taskId: created.id,
        url: "https://example.com/manual",
        label: "手動リンク",
      }),
    );

    release();
    await service.settled();

    const after = unwrap(tasks.getTask(created.id));
    expect(after.name).toBe("手動で決めたタイトル");
    expect(after.description).toBe("作成時に入れた説明");
    expect(after.nextAction).toBe("手動のゴール");
    expect(after.environmentId).toBe(defaultEnvId);
    const links = unwrap(tasks.listLinks(created.id));
    expect(links.map((link) => link.url)).toEqual([
      URL,
      "https://example.com/manual",
      "https://example.com/issues/42",
    ]);
  });

  test("失敗してもタスクと元の URL を残し、同じタスクに対して再試行できる", async () => {
    const URL = "https://slack.example.com/archives/C1/flaky";
    const created = createInitialUrlTask(URL);
    let attempts = 0;
    const service = createBackgroundTaskDraftService({
      tasks,
      draftTask: async () => {
        attempts += 1;
        if (attempts === 1) {
          return Result.fail(
            new TaskDraftUnavailableError({ reason: "一時的なエラー" }),
          );
        }
        return Result.succeed<TaskDraft>({
          title: "再試行で埋まったタイトル",
          description: "再試行で埋まった説明",
          goal: "再試行で埋まったゴール",
          links: [
            { url: URL, label: null },
            { url: "https://example.com/issues/42", label: "再現手順" },
          ],
          environmentId: suggestedEnvId,
        });
      },
      onError: () => {},
    });

    service.start({
      taskId: created.id,
      url: URL,
      baseline: {
        name: created.name,
        description: created.description,
        goal: created.nextAction,
        environmentId: created.environmentId,
      },
      locked: { description: false, goal: false, environment: false },
      goalStarted: false,
    });
    await service.settled();

    expect(service.statusOf(created.id)).toEqual({
      status: "failed",
      url: URL,
      reason: "一時的なエラー",
    });
    expect(unwrap(tasks.listTasks())).toHaveLength(1);
    expect(unwrap(tasks.listLinks(created.id)).map((l) => l.url)).toEqual([
      URL,
    ]);

    // 同じタスクに対して再試行してもタスクは増えず、項目が反映される
    unwrap(service.retry(created.id));
    await service.settled();

    expect(service.statusOf(created.id)).toBeUndefined();
    expect(unwrap(tasks.listTasks())).toHaveLength(1);
    const after = unwrap(tasks.getTask(created.id));
    expect(after.name).toBe("再試行で埋まったタイトル");
    expect(after.description).toBe("再試行で埋まった説明");
    expect(after.nextAction).toBe("再試行で埋まったゴール");
    expect(after.environmentId).toBe(suggestedEnvId);
  });

  test("自動開始がオンなら、環境とゴールを保存したあとでゴールを 1 回だけ実行する", async () => {
    const URL = "https://slack.example.com/archives/C1/p1";
    const created = createInitialUrlTask(URL);
    const startedSnapshots: {
      taskId: string;
      environmentId: string | null;
      goal: string;
    }[] = [];
    const service = createBackgroundTaskDraftService({
      tasks,
      draftTask: async () =>
        Result.succeed<TaskDraft>({
          title: "自動実行するタスク",
          description: "説明",
          goal: "保存したゴールで実行する",
          links: [{ url: URL, label: null }],
          environmentId: suggestedEnvId,
        }),
      startGoalOnCreate: () => true,
      goalRuns: {
        start: (taskId) => {
          const latest = unwrap(tasks.getTask(taskId));
          startedSnapshots.push({
            taskId,
            environmentId: latest.environmentId,
            goal: latest.nextAction,
          });
          return Result.succeed({
            chatId: "chat-1",
            run: {
              id: "run-1",
              taskId,
              chatId: "chat-1",
              goal: latest.nextAction,
              clearedSessionId: null,
              state: "running",
              reason: "",
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          });
        },
      },
    });

    service.start({
      taskId: created.id,
      url: URL,
      baseline: {
        name: created.name,
        description: created.description,
        goal: created.nextAction,
        environmentId: created.environmentId,
      },
      locked: { description: false, goal: false, environment: false },
      goalStarted: false,
    });
    await service.settled();

    expect(startedSnapshots).toEqual([
      {
        taskId: created.id,
        environmentId: suggestedEnvId,
        goal: "保存したゴールで実行する",
      },
    ]);
  });
});
