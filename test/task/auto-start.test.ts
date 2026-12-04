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
  const goalStarts: string[] = [];
  const recommendationStarts: string[] = [];
  let capacity = true;
  let goalResult: () => Result.Result<{ chatId: string }, Error> = () =>
    Result.succeed({ chatId: `goal-chat-${goalStarts.length}` });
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
    startGoal: (taskId) => {
      goalStarts.push(taskId);
      return goalResult();
    },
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
  const create = (name: string, goal = "") =>
    unwrap(
      tasks.createTask({
        name,
        directories: ["/work"],
        progress: goal === "" ? {} : { nextAction: goal },
      }),
    );
  return {
    tasks,
    autoStarts,
    request,
    requested,
    starter,
    goalStarts,
    recommendationStarts,
    create,
    setEnabled: (value: boolean) => {
      enabled = value;
    },
    setCapacity: (value: boolean) => {
      capacity = value;
    },
    setGoalResult: (fn: typeof goalResult) => {
      goalResult = fn;
    },
    setRecommendationResult: (fn: typeof recommendationResult) => {
      recommendationResult = fn;
    },
  };
};

describe("MCP で作ったタスクの、作成時の作業の開始（#503）", () => {
  test("設定がオフなら待ちに入れない。オンならゴールの有無で始める作業を決める", () => {
    const { request, requested, autoStarts, create, setEnabled } = setup();
    setEnabled(false);
    const off = create("オフ");
    expect(request(off)).toBeUndefined();
    expect(unwrap(autoStarts.get(off.id))).toBeUndefined();

    setEnabled(true);
    const withGoal = create("ゴールあり", "API 仕様をまとめる");
    const withoutGoal = create("ゴールなし");
    expect(request(withGoal)).toBe("goal");
    expect(request(withoutGoal)).toBe("recommendation");
    expect(requested).toEqual([withGoal.id, withoutGoal.id]);
    expect(unwrap(autoStarts.listPending())).toEqual([
      withGoal.id,
      withoutGoal.id,
    ]);
  });

  test("ゴールがあればゴールの実行、空なら推奨アクションの 1 件目を始め、結果を残す", async () => {
    const { request, starter, autoStarts, create, goalStarts } = setup();
    const withGoal = create("ゴールあり", "API 仕様をまとめる");
    const withoutGoal = create("ゴールなし");
    request(withGoal);
    request(withoutGoal);
    await starter.poll();
    expect(goalStarts).toEqual([withGoal.id]);
    expect(unwrap(autoStarts.get(withGoal.id))).toMatchObject({
      state: "started",
      via: "goal",
      chatId: "goal-chat-1",
    });
    expect(unwrap(autoStarts.get(withoutGoal.id))).toMatchObject({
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
    const task = create("ゴールなし");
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
      goalStarts,
      setCapacity,
      setGoalResult,
    } = setup();
    const task = create("ゴールあり", "まとめる");
    request(task);
    setCapacity(false);
    await starter.poll();
    expect(goalStarts).toEqual([]);
    expect(unwrap(autoStarts.get(task.id))?.state).toBe("pending");

    // 始める直前に上限に当たったときも、待ちに戻す
    setCapacity(true);
    setGoalResult(() => Result.fail(new TooManyRunnersError()));
    await starter.poll();
    expect(unwrap(autoStarts.get(task.id))?.state).toBe("pending");

    setGoalResult(() => Result.succeed({ chatId: "goal-chat" }));
    await starter.poll();
    expect(unwrap(autoStarts.get(task.id))).toMatchObject({
      state: "started",
      chatId: "goal-chat",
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
    const other = create("ほか", "まとめる");
    setRecommendationResult(async () => Result.fail(new StartError()));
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
