import { expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { eq } from "drizzle-orm";
import { cosChatId } from "../../src/chat/cos.ts";
import { createRoutineRepository } from "../../src/db/routine-repository.ts";
import {
  chats as chatTable,
  cosDelegations,
  messages,
  queuedMessages,
  routineRuns,
  routines,
  type TaskRow,
  tasks as taskTable,
} from "../../src/db/schema.ts";
import { createCosDelegations } from "../../src/task/cos-delegations.ts";
import {
  graphDelegations,
  splitCosRows,
} from "../../src/web/lib/cos-delegations.ts";
import { createScriptedQuery } from "../e2e/scripted-query.ts";
import { createTestContext } from "../helpers/context.ts";

const unwrap = <T>(result: Result.Result<T, unknown>): T => {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
};

const REQUEST = "request-1";

/** CoS の依頼に担当が答えた状態を作る。架空の内容だけを使う。 */
const setup = () => {
  const ctx = createTestContext({ query: createScriptedQuery() });
  const { db, chats, tasks, environments } = ctx;
  const env = unwrap(
    environments.createEnvironment({ name: "仕事", directories: ["/tmp"] }),
  );
  const cos = unwrap(
    chats.openCos({
      id: cosChatId(env.id),
      environmentId: env.id,
      cwd: "/tmp",
    }),
  );
  const task = unwrap(
    tasks.createTask({ name: "公開", environmentId: env.id }),
  );
  const worker = unwrap(chats.createChat({ taskId: task.id, cwd: "/tmp" }));
  const repository = createRoutineRepository(db);
  const service = createCosDelegations(db, tasks, () => {
    throw new Error("送信しません");
  });
  let seq = 0;
  const say = (role: "user" | "assistant", parts: object[], id?: string) =>
    db
      .insert(messages)
      .values({
        id: id ?? crypto.randomUUID(),
        chatId: worker.id,
        seq: seq++,
        role,
        parts: parts as never,
      })
      .run();
  const answer = (text: string, ...parts: object[]) =>
    say("assistant", [...parts, { type: "text", text }]);
  const delegate = (messageId = REQUEST) =>
    db
      .insert(cosDelegations)
      .values({
        id: crypto.randomUUID(),
        sourceId: cos.id,
        questionId: crypto.randomUUID(),
        environmentId: env.id,
        proposal: {
          title: "次の版を公開",
          prompt: "条件がそろったら公開",
          background: "-",
          sources: "-",
          completion: "-",
          exclusions: "-",
          messageId,
        },
        taskId: task.id,
        threadId: worker.groupId,
        chatId: worker.id,
        queued: false,
        createdAt: seq,
      })
      .run();
  const setTask = (status: TaskRow["status"]) =>
    db.update(taskTable).set({ status }).where(eq(taskTable.id, task.id)).run();
  const setChat = (set: Partial<typeof chatTable.$inferInsert>) =>
    db.update(chatTable).set(set).where(eq(chatTable.id, worker.id)).run();
  const routine = (
    input: Partial<Parameters<typeof repository.create>[0]> = {},
  ) =>
    unwrap(
      repository.create(
        {
          name: "15分ごとの確認",
          prompt: "確認する",
          frequency: "interval",
          intervalMinutes: 15,
          localStart: "2026-01-01T09:00",
          timeZone: "Asia/Tokyo",
          environmentId: env.id,
          model: "default",
          targetChatId: worker.id,
          ...input,
        },
        Date.now(),
      ),
    );
  /** ルーティンを作ったツールの結果。 */
  const created = (id: string, output?: unknown) => ({
    type: "dynamic-tool",
    toolName: "mcp__task__create_routine",
    toolCallId: crypto.randomUUID(),
    state: "output-available",
    input: {},
    output: output ?? [
      { type: "text", text: JSON.stringify({ routine_id: id }) },
    ],
  });
  /** ルーティンの確認を会話に送る。質問の id は実行の id になる（scheduler.ts）。 */
  const check = (routineId: string) => {
    const id = crypto.randomUUID();
    db.insert(routineRuns)
      .values({
        id,
        routineId,
        chatId: worker.id,
        scheduledAt: seq,
        createdAt: seq,
        manual: false,
        status: "succeeded",
        settings: {} as never,
      })
      .run();
    say("user", [{ type: "text", text: "確認する" }], id);
  };
  setTask("in_progress");
  delegate();
  say("user", [{ type: "text", text: "条件がそろったら公開" }], REQUEST);
  return {
    db,
    env,
    worker,
    repository,
    say,
    answer,
    delegate,
    setTask,
    setChat,
    routine,
    created,
    check,
    rows: () => service.list(cos.id),
    row: () => {
      const row = service.list(cos.id)[0];
      if (!row) throw new Error("依頼がありません");
      return row;
    },
  };
};

test("条件の確認が終わるたびに開始待ちのままで、担当の状態そのものは変えない", () => {
  const s = setup();
  const routine = s.routine();
  s.answer("15分ごとに確認します。", s.created(routine.id));
  for (let i = 0; i < 3; i++) {
    expect(s.row()).toMatchObject({
      routineWait: {
        routineId: routine.id,
        name: "15分ごとの確認",
        nextRunAt: routine.nextRunAt,
      },
      // 保存・再送などの判定に使う状態はそのまま
      report: { state: "回答終了", queued: false },
      taskStatus: "in_progress",
    });
    s.check(routine.id);
    s.answer("まだです。");
  }
  const { counts, delegated, active } = splitCosRows(s.rows() as never);
  expect(counts).toEqual([{ label: "開始待ち", count: 1 }]);
  expect(delegated).toHaveLength(1);
  expect(active).toBe(0);
  expect(graphDelegations(s.rows() as never)[0]?.state).toBe("開始待ち");
});

test("監視モードは、会話に確認が出なくても開始待ちにし、達成・上限・期限で終える", () => {
  const s = setup();
  const routine = s.routine({ mode: "watch" });
  s.answer("監視します。", s.created(routine.id));
  expect(s.row().routineWait).not.toBeNull();
  const set = (values: Partial<typeof routines.$inferInsert>) =>
    s.db.update(routines).set(values).where(eq(routines.id, routine.id)).run();
  set({ runCount: 50 });
  expect(s.row().routineWait).toBeNull();
  set({ runCount: 1, expiresAt: Date.now() - 1 });
  expect(s.row().routineWait).toBeNull();
  set({ expiresAt: Date.now() + 60_000 });
  expect(s.row().routineWait).not.toBeNull();
  unwrap(s.repository.disable(routine.id));
  expect(s.row().routineWait).toBeNull();
});

test("条件がそろって作業を始めたら実行中を示し、終わったあとも開始待ちに戻さない", () => {
  const s = setup();
  const routine = s.routine();
  s.answer("待ちます。", s.created(routine.id));
  s.check(routine.id);
  s.setChat({ status: "running" });
  expect(s.row()).toMatchObject({
    routineWait: null,
    report: { state: "生成中" },
  });
  s.setChat({ status: "awaiting_approval" });
  expect(s.row().routineWait).toBeNull();
  // 途中で失敗・中断したら、待ちより先に知らせる
  s.setChat({ status: "error" });
  expect(s.row()).toMatchObject({
    routineWait: null,
    report: { state: "エラー" },
  });
  s.setChat({ status: "idle" });
  expect(s.row()).toMatchObject({
    routineWait: null,
    report: { state: "中断" },
  });
  // 作業が終わり、担当がルーティンを止めた
  unwrap(s.repository.disable(routine.id));
  s.answer("公開しました。");
  expect(s.row()).toMatchObject({
    routineWait: null,
    report: { state: "回答終了" },
  });
});

test("タスクの完了・要確認・保留、ルーティンの停止・削除で開始待ちを出さない", () => {
  const s = setup();
  const routine = s.routine();
  s.answer("待ちます。", s.created(routine.id));
  for (const status of [
    "done",
    "needs_review",
    "on_hold",
    "not_started",
  ] as const) {
    s.setTask(status);
    expect(s.row().routineWait).toBeNull();
  }
  s.setTask("in_progress");
  expect(s.row().routineWait).not.toBeNull();
  s.db
    .update(routines)
    .set({ enabled: false })
    .where(eq(routines.id, routine.id))
    .run();
  expect(s.row().routineWait).toBeNull();
  // 有効でも、次の確認の予定が無ければ待っていない（1 回だけの実行のあと）
  s.db
    .update(routines)
    .set({ enabled: true, nextRunAt: null })
    .where(eq(routines.id, routine.id))
    .run();
  expect(s.row().routineWait).toBeNull();
  unwrap(s.repository.delete(routine.id));
  expect(s.row().routineWait).toBeNull();
});

test("ルーティンの無い通常の回答終了は、文面が待機に見えても回答終了のまま", () => {
  const s = setup();
  s.answer("条件を満たすまで開始待ちです。15分ごとのルーティンで確認します。");
  expect(s.row()).toMatchObject({
    routineWait: null,
    report: { state: "回答終了" },
  });
  expect(splitCosRows(s.rows() as never).counts).toEqual([
    { label: "回答終了", count: 1 },
  ]);
});

test("この依頼の回答で作っていない、または別の会話で動くルーティンは区別する", () => {
  const s = setup();
  // 名前や指示文が同じでも、作った記録が無い
  s.routine();
  s.answer("終わりました。");
  expect(s.row().routineWait).toBeNull();
  // 別の会話・毎回新しいスレッドで動く
  s.say("user", [{ type: "text", text: "別の質問" }], "other");
  const elsewhere = s.routine({ targetChatId: null });
  s.answer("作りました。", s.created(elsewhere.id));
  expect(s.row().routineWait).toBeNull();
  // 利用者のほかの質問への回答で作った
  const later = s.routine();
  s.answer("作りました。", s.created(later.id));
  s.check(later.id);
  s.answer("確認しました。");
  expect(s.row().routineWait).toBeNull();
});

test("毎日などの通常の定期実行は、依頼の回答で作っても開始待ちにしない", () => {
  const s = setup();
  const daily = s.routine({ frequency: "daily" });
  s.answer("毎日まとめます。", s.created(daily.id));
  expect(s.row().routineWait).toBeNull();
});

test("無関係なルーティンの実行や、ほかの指示への回答が終わったあとは回答終了とし、次の確認で戻す", () => {
  const s = setup();
  const routine = s.routine();
  s.answer("待ちます。", s.created(routine.id));
  const other = s.routine({ name: "15分ごとの確認" });
  s.check(other.id);
  s.answer("別の件です。");
  expect(s.row().routineWait).toBeNull();
  s.say("user", [{ type: "text", text: "先に始めて" }]);
  s.answer("始めました。");
  expect(s.row().routineWait).toBeNull();
  s.check(routine.id);
  s.answer("まだです。");
  expect(s.row().routineWait?.routineId).toBe(routine.id);
});

test("予約が残っている間は開始待ちにせず、作成に失敗した記録も使わない", () => {
  const s = setup();
  const routine = s.routine();
  s.answer("待ちます。", {
    ...s.created(routine.id),
    state: "output-error",
  });
  expect(s.row().routineWait).toBeNull();
  s.db.delete(messages).where(eq(messages.role, "assistant")).run();
  s.answer("待ちます。", s.created(routine.id));
  expect(s.row().routineWait).not.toBeNull();
  s.db
    .insert(queuedMessages)
    .values({
      id: crypto.randomUUID(),
      chatId: s.worker.id,
      position: 0,
      parts: [{ type: "text", text: "追加" }],
    } as never)
    .run();
  expect(s.row().routineWait).toBeNull();
});

test("ツールの結果の形が AI によって違っても、同じ ID を読む", () => {
  for (const wrap of [
    (json: string) => json,
    (json: string) => JSON.parse(json),
    (json: string) => ({ content: [{ type: "text", text: json }] }),
  ]) {
    const s = setup();
    const routine = s.routine();
    s.answer(
      "待ちます。",
      s.created(routine.id, wrap(JSON.stringify({ routine_id: routine.id }))),
    );
    expect(s.row().routineWait?.routineId).toBe(routine.id);
  }
});

test("同じ担当への追加の依頼があっても、待っている依頼に開始待ちを出し、担当は 1 件と数える", () => {
  const s = setup();
  const routine = s.routine();
  s.answer("待ちます。", s.created(routine.id));
  s.delegate("request-2");
  s.say("user", [{ type: "text", text: "追加" }], "request-2");
  s.answer("追加分は終わりました。");
  expect(s.rows().map((row) => row.routineWait)).toEqual([null, null]);
  s.check(routine.id);
  s.answer("まだです。");
  expect(s.rows().map((row) => !!row.routineWait)).toEqual([false, true]);
  expect(splitCosRows(s.rows() as never).counts).toEqual([
    { label: "開始待ち", count: 1 },
  ]);
});
