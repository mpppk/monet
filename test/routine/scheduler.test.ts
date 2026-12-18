import { expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import type { UIMessageChunk } from "ai";
import { ChatRunner } from "../../src/chat/chat-runner.ts";
import type { ChatService } from "../../src/chat/chat-service.ts";
import {
  createChatRepository,
  DatabaseError,
} from "../../src/db/chat-repository.ts";
import { createEnvironmentRepository } from "../../src/db/environment-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import { createRoutineRepository } from "../../src/db/routine-repository.ts";
import {
  nextRoutineOccurrence,
  type RoutineSchedule,
} from "../../src/routine/schedule.ts";
import { createRoutineScheduler } from "../../src/routine/scheduler.ts";

const FIRST = Date.parse("2026-01-01T00:01:00Z");
const DAY = 86_400_000;

const unwrap = <T>(result: Result.Result<T, unknown>): T => {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
};

const setup = (frequency: RoutineSchedule["frequency"] = "daily") => {
  const { db } = unwrap(openDatabase(":memory:"));
  const repository = createRoutineRepository(db);
  const chats = createChatRepository(db);
  const environments = createEnvironmentRepository(db);
  const environment = unwrap(
    environments.createEnvironment({
      name: "社内 Wiki",
      directories: ["/root", "/notes"],
    }),
  );
  let time = FIRST - 60_000;
  const requests: Parameters<ChatService["send"]>[0][] = [];
  let active:
    | {
        runner: ChatRunner;
        stream: ReadableStreamDefaultController<UIMessageChunk>;
      }
    | undefined;
  const chatService: Pick<ChatService, "send"> = {
    send: (input) => {
      let output: ReadableStreamDefaultController<UIMessageChunk> | undefined;
      const runner = new ChatRunner(
        input.chatId,
        (signal) =>
          new ReadableStream<UIMessageChunk>({
            start(controller) {
              output = controller;
              signal.addEventListener("abort", () => controller.close(), {
                once: true,
              });
            },
          }),
      );
      if (output === undefined) throw new Error("ストリームがありません");
      active = { runner, stream: output };
      requests.push(input);
      return Result.succeed(runner);
    },
  };
  const newScheduler = (ownerPid: number, ownerAlive = () => false) =>
    createRoutineScheduler({
      repository,
      chats,
      chatService,
      environments,
      cwd: "/default",
      now: () => time,
      ownerPid,
      processExists: ownerAlive,
    });
  const scheduler = newScheduler(123);
  const input = {
    name: "朝会",
    prompt: "昨日の作業を整理",
    frequency,
    localStart: "2026-01-01T09:01",
    timeZone: "Asia/Tokyo",
    environmentId: environment.id,
    model: "sonnet",
  };
  const routine = unwrap(repository.create(input, time));
  return {
    routine,
    input,
    requests,
    repository,
    chats,
    scheduler,
    newScheduler,
    active: () => {
      if (active === undefined) throw new Error("実行がありません");
      return active;
    },
    history: () => unwrap(repository.history(routine.id)),
    at: (next: number) => {
      time = next;
    },
  };
};

test("今すぐ実行しても次の予定を移さず、同じルーティンを二重に起動しない", () => {
  const { routine, repository, chats, scheduler, history, requests } = setup();
  const entry = unwrap(scheduler.runNow(routine.id));
  expect(entry.manual).toBe(true);
  expect(requests[0]?.chatId).toBe(entry.id);
  expect(unwrap(chats.getChatRow(entry.id)).title).toBe(routine.name);
  expect(unwrap(repository.hasRun(entry.id))).toBe(true);
  expect(unwrap(repository.list())[0]?.nextRunAt).toBe(routine.nextRunAt);
  expect(Result.isFailure(scheduler.runNow(routine.id))).toBe(true);
  expect(history()).toHaveLength(1);
});

test("日次・週次は夏時間が変わっても同じ現地時刻を使う", () => {
  const localStart = "2026-03-07T09:00";
  const timeZone = "America/New_York";
  const first = Date.parse("2026-03-07T14:00Z");
  expect(
    nextRoutineOccurrence({ frequency: "daily", localStart, timeZone }, first),
  ).toBe(Date.parse("2026-03-08T13:00Z"));
  expect(
    nextRoutineOccurrence({ frequency: "weekly", localStart, timeZone }, first),
  ).toBe(Date.parse("2026-03-14T13:00Z"));
});

test.each([
  ["hourly", "09:00", ["00:00", "01:00", "02:00"]],
  ["half_hourly", "09:00", ["00:00", "00:30", "01:00"]],
  ["half_hourly", "09:15", ["00:15", "00:45", "01:15"]],
] as const)(
  "%s は開始時刻 %s に合わせて繰り返す",
  (frequency, start, times) => {
    const date = "2026-01-01";
    const schedule = {
      frequency,
      localStart: `${date}T${start}`,
      timeZone: "Asia/Tokyo",
    };
    let after = Date.parse("2025-12-31T23:59:59Z");
    for (const time of times) {
      const expected = Date.parse(`${date}T${time}Z`);
      expect(nextRoutineOccurrence(schedule, after)).toBe(expected);
      after = expected;
    }
  },
);

test("30分おきの予定も承認待ちと停止中の古い回はスキップし、再起動で二重に実行しない", async () => {
  const state = setup("half_hourly");
  const { scheduler, newScheduler, history, chats, at, requests, repository } =
    state;
  const interval = 30 * 60_000;
  at(FIRST + 100);
  scheduler.poll();
  const first = history()[0]?.run;
  if (first === undefined) throw new Error("実行がありません");
  unwrap(chats.setStatus(first.id, "awaiting_approval"));
  at(FIRST + interval + 100);
  scheduler.poll();
  expect(history()[0]?.run.detail).toContain("前回の実行");
  state.active().stream.close();
  await state.active().runner.done;

  at(FIRST + 3 * interval + 500);
  const restarted = newScheduler(456);
  restarted.poll();
  restarted.poll();
  expect(history().map(({ run }) => [run.scheduledAt, run.status])).toEqual([
    [FIRST + 3 * interval, "running"],
    [FIRST + 2 * interval, "skipped"],
    [FIRST + interval, "skipped"],
    [FIRST, "succeeded"],
  ]);
  expect(requests).toHaveLength(2);
  state.active().stream.close();
  await state.active().runner.done;
  expect(unwrap(repository.list())[0]?.nextRunAt).toBe(FIRST + 4 * interval);
});

test("同じ予定は一度だけ起動し、前回の実行が残っている次回分はスキップする", async () => {
  const testState = setup();
  const {
    routine,
    repository,
    scheduler,
    newScheduler,
    requests,
    chats,
    history,
    at,
  } = testState;
  const another = newScheduler(456, () => true);
  expect(routine.nextRunAt).toBe(FIRST);

  at(FIRST + 100);
  scheduler.poll();
  another.poll();
  expect(requests).toHaveLength(1);
  expect(requests[0]?.message.parts).toEqual([
    { type: "text", text: "昨日の作業を整理" },
  ]);
  expect(requests[0]?.model).toBe("sonnet");
  const firstRun = history()[0]?.run;
  expect(firstRun?.status).toBe("running");
  expect(unwrap(chats.getChatRow(firstRun?.id ?? ""))).toMatchObject({
    cwd: "/root",
    environmentId: routine.environmentId,
  });

  at(FIRST + DAY + 100);
  another.poll();
  scheduler.poll();
  expect(requests).toHaveLength(1);
  expect(history().map(({ run }) => run.status)).toEqual([
    "skipped",
    "running",
  ]);
  expect(history()[0]?.run.detail).toContain("前回の実行");
  const { runner, stream } = testState.active();
  stream.close();
  await runner.done;
  expect(history().map(({ run }) => run.status)).toEqual([
    "skipped",
    "succeeded",
  ]);
  expect(unwrap(repository.list())[0]?.nextRunAt).toBe(FIRST + 2 * DAY);
});

test("再起動で最後の予定を実行し、それより古い回は保存済みの設定で手動再実行できる", async () => {
  const testState = setup();
  const { repository, routine, input, newScheduler, history, at, requests } =
    testState;
  at(FIRST + DAY + 500);
  const restarted = newScheduler(456);
  restarted.poll();
  expect(requests).toHaveLength(1);
  expect(history().map(({ run }) => run.status)).toEqual([
    "running",
    "skipped",
  ]);
  expect(history()[0]?.run.settings.catchUp).toBe(true);
  testState.active().stream.close();
  await testState.active().runner.done;
  const skipped = history()[1]?.run;
  unwrap(
    repository.update(
      routine.id,
      { ...input, prompt: "更新したプロンプト" },
      FIRST + DAY + 500,
    ),
  );
  unwrap(repository.update(routine.id, { enabled: false }, FIRST + DAY + 500));
  unwrap(restarted.retry(skipped?.id ?? ""));
  expect(requests[1]?.message.parts).toEqual([
    { type: "text", text: input.prompt },
  ]);
  const { runner } = testState.active();
  runner.stop();
  await runner.done;
  expect(
    history()
      .filter(({ run }) => run.manual)
      .map(({ run }) => run.status),
  ).toEqual(["interrupted"]);
});

test("終了したプロセスの実行を再開時に中断として記録する", () => {
  const { scheduler, newScheduler, history, at, chats } = setup();
  at(FIRST + 100);
  scheduler.poll();
  expect(history()[0]?.run.status).toBe("running");
  unwrap(chats.setStatus(history()[0]?.run.id ?? "", "awaiting_approval"));
  newScheduler(456).poll();
  expect(history()[0]).toMatchObject({
    run: { status: "interrupted" },
    chatStatus: "idle",
  });
});

test("1時間おきのルーティンは選んだ時にだけ実行し、外した時の履歴を残さない", async () => {
  const state = setup("hourly");
  const { scheduler, history, requests, repository, routine, input, at } =
    state;
  const times = [0, 3, 6, 8, 9];
  const moment = (hour: number) =>
    Date.parse(`2026-01-02T${String(hour).padStart(2, "0")}:00:00+09:00`);
  const updated = unwrap(
    repository.update(
      routine.id,
      {
        ...input,
        localStart: "2026-01-02T00:00",
        activeHours: times,
      },
      moment(0) - 1,
    ),
  );
  expect(updated?.nextRunAt).toBe(moment(0));
  for (let hour = 0; hour <= 9; hour++) {
    at(moment(hour) + 50);
    scheduler.poll();
    if (times.includes(hour)) {
      const { stream, runner } = state.active();
      stream.close();
      await runner.done;
    }
  }
  expect(requests).toHaveLength(times.length);
  expect(history().map(({ run }) => [run.scheduledAt, run.status])).toEqual(
    times.toReversed().map((hour) => [moment(hour), "succeeded"]),
  );
  expect(unwrap(repository.list())[0]?.nextRunAt).toBe(moment(0) + DAY);
});

test("30分おきは分を保って選ばなかった時を飛ばす", () => {
  const schedule: RoutineSchedule = {
    frequency: "half_hourly",
    localStart: "2026-01-01T09:15",
    timeZone: "Asia/Tokyo",
    activeHours: [9, 11],
  };
  expect(
    nextRoutineOccurrence(schedule, Date.parse("2026-01-01T09:45:00+09:00")),
  ).toBe(Date.parse("2026-01-01T11:15:00+09:00"));
});

test("実行中は削除を拒否し、終了後の削除では履歴と予定を消して会話を残す", () => {
  const { routine, repository, chats, scheduler, history, at, requests } =
    setup();
  const run = unwrap(scheduler.runNow(routine.id));
  const blocked = repository.delete(routine.id);
  if (Result.isSuccess(blocked)) throw Error("実行中に削除された");
  expect(blocked.error.message).toBe(
    "実行中のルーティンは削除できません。実行が終わってから削除してください。",
  );
  expect(history()).toHaveLength(1);
  unwrap(repository.finish(run.id, 123, "succeeded", null));
  unwrap(repository.delete(routine.id));
  expect(unwrap(repository.hasRun(run.id))).toBe(false);
  expect(history()).toEqual([]);
  expect(unwrap(chats.getChatRow(run.id)).title).toBe(routine.name);
  at(FIRST);
  scheduler.poll();
  expect(requests).toHaveLength(1);
  expect(Result.isFailure(repository.delete(routine.id))).toBe(true);
});

test("予約に失敗しても同じ回でほかの予定を実行する", () => {
  const { repository, scheduler, input, routine, at, requests } = setup();
  const other = unwrap(
    repository.create({ ...input, name: "別の予定" }, FIRST - 60000),
  );
  const reserve = repository.reserve;
  repository.reserve = (row, ...args) =>
    row.id === routine.id
      ? Result.fail(new DatabaseError({ cause: "競合" }))
      : reserve(row, ...args);
  at(FIRST);
  scheduler.poll();
  expect(requests).toHaveLength(1);
  expect(unwrap(repository.history(other.id))).toHaveLength(1);
});

test("MCP が予約した手動実行を一度だけ取得し、古い予約は実行しない", () => {
  const { scheduler, repository, requests, at, routine, history } = setup();
  const pending = unwrap(repository.runNow(routine.id, FIRST - 60_000, null));
  scheduler.poll();
  expect(requests.map((r) => r.chatId)).toEqual([pending.id]);
  expect(unwrap(repository.claimManual(pending.id, 234))).toBeUndefined();
  expect(unwrap(repository.cancelPending(pending.id))).toBeUndefined();
  unwrap(repository.finish(pending.id, 123, "failed", "中断"));
  const retry = unwrap(repository.retry(pending.id, FIRST - 60_000, null));
  at(FIRST - 20_000);
  scheduler.poll();
  expect(requests).toHaveLength(1);
  expect(history().find((entry) => entry.run.id === retry.id)?.run.status).toBe(
    "interrupted",
  );
});

test("復帰時に5回分の最後だけを予定時刻付きで実行し、再度の確認でも重複させない", async () => {
  const state = setup("hourly");
  const hour = 3600000;
  state.at(FIRST + 4.5 * hour);
  state.scheduler.poll();
  state.scheduler.poll();
  state.newScheduler(456, () => true).poll();
  expect(
    state.history().map(({ run }) => [run.scheduledAt, run.status]),
  ).toEqual(
    [4, 3, 2, 1, 0].map((i) => [
      FIRST + i * hour,
      i === 4 ? "running" : "skipped",
    ]),
  );
  expect(state.requests).toHaveLength(1);
  expect(state.requests[0]?.message.parts).toEqual([
    {
      type: "text",
      text: expect.stringMatching(
        /13:01 の予定を .*13:31 .*Asia\/Tokyo.*\n昨日の作業を整理$/,
      ),
    },
  ]);
  state.active().stream.close();
  await state.active().runner.done;
});
test("一度だけの予定も復帰時に実行し、完了後に再起動しても増えない", async () => {
  const state = setup("once");
  state.at(FIRST + DAY);
  state.scheduler.poll();
  expect(state.history()[0]?.run.settings.catchUp).toBe(true);
  state.active().stream.close();
  await state.active().runner.done;
  state.newScheduler(456).poll();
  expect(state.requests).toHaveLength(1);
  expect(unwrap(state.repository.list())[0]?.nextRunAt).toBeNull();
});

test("実行する時から外した予定と、無効にしていた期間は復帰時にも数えない", async () => {
  const state = setup("hourly");
  const { repository, routine, scheduler, at, requests, history } = state;
  const hour = 3600000;
  unwrap(
    repository.update(routine.id, { activeHours: [9, 11, 15] }, FIRST - 100),
  );
  at(FIRST + 4 * hour);
  scheduler.poll();
  expect(history().map(({ run }) => run.scheduledAt)).toEqual([
    FIRST + 2 * hour,
    FIRST,
  ]);
  expect(requests).toHaveLength(1);
  state.active().stream.close();
  await state.active().runner.done;
  unwrap(repository.update(routine.id, { enabled: false }, FIRST + 4 * hour));
  at(FIRST + 7 * hour);
  scheduler.poll();
  unwrap(repository.update(routine.id, { enabled: true }, FIRST + 7 * hour));
  scheduler.poll();
  expect(history()).toHaveLength(2);
  expect(unwrap(repository.list())[0]?.nextRunAt).toBe(FIRST + DAY);
});

test("復帰時にも前の回が実行中なら重ねずにスキップする", async () => {
  const state = setup("hourly");
  state.at(FIRST);
  state.scheduler.poll();
  state.at(FIRST + 90 * 60000);
  state.scheduler.poll();
  expect(state.requests).toHaveLength(1);
  expect(state.history()[0]?.run).toMatchObject({
    status: "skipped",
    detail: "前回の実行が終わっていません。",
  });
  state.active().stream.close();
  await state.active().runner.done;
});

test("同じスレッドを再起動後にも使い、実行ごとの質問を区別する", async () => {
  const s = setup();
  unwrap(
    s.repository.update(s.routine.id, { continueThread: true }, FIRST - 1),
  );
  const first = unwrap(s.scheduler.runNow(s.routine.id));
  s.active().stream.close();
  await s.active().runner.done;
  s.at(FIRST + 100);
  const next = s.newScheduler(456);
  next.poll();
  expect(s.requests.map((r) => r.chatId)).toEqual([first.id, first.id]);
  expect(s.requests.map((r) => r.message.id)).toEqual(
    s
      .history()
      .reverse()
      .map((h) => h.run.id),
  );
  expect(s.history().map((h) => h.chatId)).toEqual([first.id, first.id]);
  expect(unwrap(s.chats.listChats()).map((c) => c.routineId)).toEqual([
    s.routine.id,
  ]);
  expect(unwrap(s.repository.hasRun(first.id))).toBe(true);
  s.active().stream.close();
  await s.active().runner.done;
});
test.each(["running", "awaiting_approval"] as const)(
  "実行先が %s のときはスキップして次回は同じ会話に戻る",
  async (status) => {
    const s = setup();
    unwrap(
      s.repository.update(s.routine.id, { continueThread: true }, FIRST - 1),
    );
    const first = unwrap(s.scheduler.runNow(s.routine.id));
    s.active().stream.close();
    await s.active().runner.done;
    unwrap(s.chats.setStatus(first.id, status));
    s.at(FIRST);
    s.scheduler.poll();
    expect(s.requests).toHaveLength(1);
    expect(s.history()[0]?.run).toMatchObject({
      status: "skipped",
      detail: expect.stringContaining(
        status === "running" ? "生成中" : "承認待ち",
      ),
    });
    unwrap(s.chats.setStatus(first.id, "idle"));
    s.at(FIRST + DAY);
    s.scheduler.poll();
    expect(s.requests[1]?.chatId).toBe(first.id);
    s.active().stream.close();
    await s.active().runner.done;
  },
);
test.each(["削除", "アーカイブ"])(
  "実行先を%sしたら、新しいスレッドで続ける",
  async (action) => {
    const s = setup();
    unwrap(
      s.repository.update(s.routine.id, { continueThread: true }, FIRST - 1),
    );
    const first = unwrap(s.scheduler.runNow(s.routine.id));
    s.active().stream.close();
    await s.active().runner.done;
    if (action === "削除") unwrap(s.chats.deleteChat(first.id));
    else unwrap(s.chats.setGroupArchived(first.id, true));
    s.at(FIRST);
    s.scheduler.poll();
    s.active().stream.close();
    await s.active().runner.done;
    expect(s.history()[0]?.run.detail).toContain(action);
    s.at(FIRST + DAY);
    s.scheduler.poll();
    expect(s.requests[1]?.chatId).not.toBe(first.id);
    expect(s.requests[2]?.chatId).toBe(s.requests[1]?.chatId);
    s.active().stream.close();
    await s.active().runner.done;
  },
);

test("曜日と時間帯をルーティンの現地時刻で判定し、週末を飛ばす（#893）", () => {
  const common = { timeZone: "Asia/Tokyo", weekdays: [1, 2, 3, 4, 5] };
  const hourly = {
    ...common,
    frequency: "hourly",
    localStart: "2026-01-01T00:00",
    activeHours: [9, 10, 11, 12, 13, 14, 15, 16, 17],
  } as const;
  expect(
    nextRoutineOccurrence(hourly, Date.parse("2026-01-02T17:00+09:00")),
  ).toBe(Date.parse("2026-01-05T09:00+09:00"));
  const daily = {
    ...common,
    frequency: "daily",
    localStart: "2026-01-03T09:15",
  } as const;
  expect(nextRoutineOccurrence(daily, FIRST)).toBe(
    Date.parse("2026-01-05T09:15+09:00"),
  );
  expect(
    nextRoutineOccurrence(
      { ...daily, frequency: "interval", intervalMinutes: 45 },
      FIRST,
    ),
  ).toBe(Date.parse("2026-01-05T00:15+09:00"));
});

test("土曜日に復帰しても金曜分を実行せず、除外日は履歴にも残さない（#893）", () => {
  const { repository, routine, at, scheduler, history, requests } =
    setup("daily");
  unwrap(
    repository.update(routine.id, { weekdays: [1, 2, 3, 4, 5] }, FIRST - 100),
  );
  at(FIRST + 2 * DAY);
  scheduler.poll();
  expect(requests).toHaveLength(0);
  expect(history().map(({ run }) => run.scheduledAt)).toEqual([
    FIRST + DAY,
    FIRST,
  ]);
  expect(unwrap(repository.list())[0]?.nextRunAt).toBe(FIRST + 4 * DAY);
});
