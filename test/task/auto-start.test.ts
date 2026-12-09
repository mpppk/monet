import { describe, expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import { openDatabase } from "../../src/db/index.ts";
import { createTaskAutoStartRepository } from "../../src/db/task-auto-start-repository.ts";
import { createTaskRepository } from "../../src/db/task-repository.ts";
import {
  createAutoStartRequester,
  createTaskAutoStarter,
} from "../../src/task/auto-start.ts";

class TooManyRunnersError extends ErrorFactory({
  name: "TooManyRunnersError",
  message: "同時に生成できる数の上限です。",
}) {}

class StartError extends ErrorFactory({
  name: "StartError",
  message: "送れませんでした。",
}) {}

const unwrap = <T>(result: Result.Result<T, unknown>): T => {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
};

const setup = () => {
  const { db } = unwrap(openDatabase(":memory:"));
  const tasks = createTaskRepository(db);
  const autoStarts = createTaskAutoStartRepository(db);
  let enabled = true;
  const requested: string[] = [];
  const request = createAutoStartRequester({
    enabled: () => enabled,
    autoStarts,
    onRequested: (taskId) => requested.push(taskId),
  });
  const recommendationStarts: string[] = [];
  let capacity = true;
  let recommendationResult: () => Promise<
    Result.Result<{ chatId: string; action: { title: string } }, Error>
  > = async () =>
    Result.succeed({
      chatId: `rec-chat-${recommendationStarts.length}`,
      action: { title: "参加者に URL を送る" },
    });
  const starter = createTaskAutoStarter({
    autoStarts,
    tasks,
    hasCapacity: () => capacity,
    startRecommendation: async (taskId) => {
      recommendationStarts.push(taskId);
      // 推奨アクションを作っている間を模す
      await new Promise((resolve) => setTimeout(resolve, 5));
      return recommendationResult();
    },
    onError: (error) => {
      throw error;
    },
  });
  const create = (name: string) =>
    unwrap(
      tasks.createTask({
        name,
        directories: ["/work"],
      }),
    );
  return {
    tasks,
    autoStarts,
    request,
    requested,
    starter,
    recommendationStarts,
    create,
    setEnabled: (value: boolean) => {
      enabled = value;
    },
    setCapacity: (value: boolean) => {
      capacity = value;
    },
    setRecommendationResult: (fn: typeof recommendationResult) => {
      recommendationResult = fn;
    },
  };
};

describe("MCP で作ったタスクの、作成時の作業の開始（#503・#607）", () => {
  test("設定がオフなら待ちに入れない。オンなら推奨アクションの待ちに入れる", () => {
    const { request, requested, autoStarts, create, setEnabled } = setup();
    setEnabled(false);
    const off = create("オフ");
    expect(request(off)).toBeUndefined();
    expect(unwrap(autoStarts.get(off.id))).toBeUndefined();

    setEnabled(true);
    const first = create("タスク 1");
    const second = create("タスク 2");
    expect(request(first)).toBe("recommendation");
    expect(request(second)).toBe("recommendation");
    expect(requested).toEqual([first.id, second.id]);
    expect(unwrap(autoStarts.listPending())).toEqual([first.id, second.id]);
  });

  test("startWork を指定すると、タスクごとに設定を上書きできる（#660）", () => {
    const { request, requested, autoStarts, create, setEnabled } = setup();

    // 設定がオンでも startWork: false なら待ちに入れない
    setEnabled(true);
    const skipped = create("起票だけ");
    expect(request(skipped, { startWork: false })).toBeUndefined();
    expect(unwrap(autoStarts.get(skipped.id))).toBeUndefined();
    expect(requested).toEqual([]);

    // 設定がオフでも startWork: true なら待ちに入れる
    setEnabled(false);
    const forced = create("すぐ始める");
    expect(request(forced, { startWork: true })).toBe("recommendation");
    expect(requested).toEqual([forced.id]);
    expect(unwrap(autoStarts.listPending())).toEqual([forced.id]);
  });

  test("推奨アクションの 1 件目を始め、結果を残す", async () => {
    const { request, starter, autoStarts, create, recommendationStarts } =
      setup();
    const task = create("タスク 1");
    request(task);
    await starter.poll();
    expect(recommendationStarts).toEqual([task.id]);
    expect(unwrap(autoStarts.get(task.id))).toMatchObject({
      state: "started",
      via: "recommendation",
      chatId: "rec-chat-1",
      actionTitle: "参加者に URL を送る",
    });
    expect(unwrap(autoStarts.listPending())).toEqual([]);
  });

  test("同じタスクで開始が重ねて呼ばれても、待ちに入れ直されても、スレッドは 1 つだけ作る", async () => {
    const { request, starter, create, recommendationStarts, autoStarts } =
      setup();
    const task = create("タスク");
    request(task);
    // 送り直し・再試行で、もう一度待ちに入れても行は増えない
    expect(request(task)).toBe("recommendation");
    await Promise.all([
      starter.start(task.id),
      starter.start(task.id),
      starter.poll(),
    ]);
    // 始めたあとに呼ばれても始めない
    request(task);
    await starter.poll();
    expect(recommendationStarts).toEqual([task.id]);
    expect(unwrap(autoStarts.get(task.id))?.state).toBe("started");
  });

  test("同時生成の上限に当たったら待ちに戻し、空いたら始める", async () => {
    const {
      request,
      starter,
      create,
      autoStarts,
      recommendationStarts,
      setCapacity,
      setRecommendationResult,
    } = setup();
    const task = create("タスク");
    request(task);
    setCapacity(false);
    await starter.poll();
    expect(recommendationStarts).toEqual([]);
    expect(unwrap(autoStarts.get(task.id))?.state).toBe("pending");

    // 始める直前に上限に当たったときも、待ちに戻す
    setCapacity(true);
    setRecommendationResult(async () => Result.fail(new TooManyRunnersError()));
    await starter.poll();
    expect(unwrap(autoStarts.get(task.id))?.state).toBe("pending");

    setRecommendationResult(async () =>
      Result.succeed({
        chatId: "rec-chat",
        action: { title: "調査する" },
      }),
    );
    await starter.poll();
    expect(unwrap(autoStarts.get(task.id))).toMatchObject({
      state: "started",
      chatId: "rec-chat",
      actionTitle: "調査する",
    });
  });

  test("候補が無い・始められないときは、タスクを残して理由を記録する。ほかのタスクは始める", async () => {
    const {
      request,
      starter,
      create,
      autoStarts,
      tasks,
      setRecommendationResult,
    } = setup();
    const failing = create("失敗する");
    const other = create("ほか");
    let count = 0;
    setRecommendationResult(async () => {
      count += 1;
      return count === 1
        ? Result.fail(new StartError())
        : Result.succeed({ chatId: "rec-other", action: { title: "進める" } });
    });
    request(failing);
    request(other);
    await starter.poll();
    expect(unwrap(autoStarts.get(failing.id))).toMatchObject({
      state: "failed",
      via: "recommendation",
      reason: "送れませんでした。",
    });
    expect(unwrap(tasks.getTask(failing.id)).name).toBe("失敗する");
    expect(unwrap(autoStarts.get(other.id))?.state).toBe("started");

    // 知らせを閉じると消える。待ち・始めている行は消さない
    unwrap(autoStarts.dismiss(failing.id));
    expect(unwrap(autoStarts.get(failing.id))).toBeUndefined();
  });

  test("サーバが始めている途中で止まった行は、起動時に待ちに戻す。タスクを消すと行も消える", () => {
    const { request, create, autoStarts, tasks } = setup();
    const task = create("途中");
    request(task);
    expect(unwrap(autoStarts.claim(task.id, "recommendation"))?.state).toBe(
      "starting",
    );
    // ほかが取っていたら取れない
    expect(unwrap(autoStarts.claim(task.id, "recommendation"))).toBeUndefined();
    unwrap(autoStarts.resetStarting());
    expect(unwrap(autoStarts.listPending())).toEqual([task.id]);
    unwrap(autoStarts.dismiss(task.id));
    expect(unwrap(autoStarts.get(task.id))?.state).toBe("pending");

    unwrap(tasks.deleteTask(task.id));
    expect(unwrap(autoStarts.get(task.id))).toBeUndefined();
  });
});
