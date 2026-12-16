import { describe, expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { eq } from "drizzle-orm";
import { ChatAlreadyRunningError } from "../../src/chat/runner-registry.ts";
import { threadNoteOf } from "../../src/chat/thread-note.ts";
import { createChatRepository } from "../../src/db/chat-repository.ts";
import { createEnvironmentRepository } from "../../src/db/environment-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import { createQueueRepository } from "../../src/db/queue-repository.ts";
import { createRoutineRepository } from "../../src/db/routine-repository.ts";
import { type ChatRow, chats, type MessageRow } from "../../src/db/schema.ts";
import { createTaskRepository } from "../../src/db/task-repository.ts";
import { registerRoutineTools } from "../../src/mcp/desktop-server.ts";
import {
  DEFAULT_WATCH_DURATION_MINUTES,
  DEFAULT_WATCH_MAX_RUNS,
  localStartAfterMinutes,
  nextRoutineOccurrence,
  parseExpiresAt,
} from "../../src/routine/schedule.ts";
import { createRoutineScheduler } from "../../src/routine/scheduler.ts";
import {
  buildWatchCheckPrompt,
  createWatchCanUseTool,
  FINISH_WATCH_CHECK_TOOL,
  parseWatchFallbackJson,
  type WatchCheckOutcome,
} from "../../src/routine/watch.ts";
import { describeTaskToolApproval } from "../../src/task/chat-tools.ts";
import { appendThreadNote } from "../../src/task/thread-notes.ts";
import { TASK_TOOL_NAMES } from "../../src/task/tool-names.ts";

const openTestDb = () => {
  const opened = openDatabase(":memory:");
  if (Result.isFailure(opened)) throw opened.error;
  return opened.value;
};

describe("短い間隔スケジュールと監視モード（#852）", () => {
  test("interval は 5 分以上の短い間隔で次回予定を計算し、activeHours も反映する", () => {
    const start = Date.parse("2026-05-01T00:00:00Z");
    const next5 = nextRoutineOccurrence(
      {
        frequency: "interval",
        localStart: "2026-05-01T09:00",
        timeZone: "Asia/Tokyo",
        intervalMinutes: 5,
      },
      start,
    );
    expect(next5).toBe(Date.parse("2026-05-01T00:05:00Z"));

    const nextActive = nextRoutineOccurrence(
      {
        frequency: "interval",
        localStart: "2026-05-01T09:55",
        timeZone: "Asia/Tokyo",
        intervalMinutes: 10,
        activeHours: [9, 11],
      },
      Date.parse("2026-05-01T00:55:00Z"),
    );
    expect(nextActive).toBe(Date.parse("2026-05-01T02:05:00Z"));

    // 5 分未満は無効
    expect(
      nextRoutineOccurrence(
        {
          frequency: "interval",
          localStart: "2026-05-01T09:00",
          timeZone: "Asia/Tokyo",
          intervalMinutes: 4,
        },
        start,
      ),
    ).toBeNull();
  });

  test("localStartAfterMinutes と parseExpiresAt が正しく変換する", () => {
    const now = Date.parse("2026-05-01T00:00:30Z"); // 09:00:30 JST
    const localStart = localStartAfterMinutes(now, 5, "Asia/Tokyo");
    expect(localStart).toBe("2026-05-01T09:06");
    expect(parseExpiresAt("2026-05-01T12:00", "Asia/Tokyo")).toBe(
      Date.parse("2026-05-01T03:00:00Z"),
    );
    expect(parseExpiresAt("2026-05-01T03:00:00Z", "Asia/Tokyo")).toBe(
      Date.parse("2026-05-01T03:00:00Z"),
    );
  });

  test("create_routine ツールで target_thread: current の遅延実行・監視ルーティンを作成でき、承認カードに設定が出る", async () => {
    const { db } = openTestDb();
    const chatsRepo = createChatRepository(db);
    const tasksRepo = createTaskRepository(db);
    const envRepo = createEnvironmentRepository(db);
    const routineRepo = createRoutineRepository(db);

    const chat = Result.unwrap(
      chatsRepo.createChat({
        id: "chat-1",
        title: "Slack返信待ちスレッド",
        cwd: "/tmp/work",
        environmentId: null,
        agent: "claude-code",
        model: "default",
      }),
    );

    const handlers = new Map<
      string,
      (args: Record<string, unknown>) => Promise<{
        isError?: boolean;
        content: Array<{ type: string; text: string }>;
      }>
    >();
    registerRoutineTools(
      routineRepo,
      (name, config, handler) => {
        handlers.set(name, async (args) =>
          handler(config.inputSchema.parse(args) as never),
        );
      },
      { tasks: tasksRepo, environments: envRepo, chats: chatsRepo },
      null,
      chat.id,
    );

    const createHandler = handlers.get("create_routine");
    expect(createHandler).toBeDefined();

    // 1. N分後に1回実行
    const delayedRes = await createHandler?.({
      name: "5分後に確認",
      prompt: "返信が来たか確認して",
      target_thread: "current",
      delay_minutes: 5,
    });
    expect(delayedRes?.isError).not.toBe(true);
    const delayed = JSON.parse(delayedRes?.content[0]?.text ?? "{}");
    expect(delayed.targetChatId).toBe(chat.id);
    expect(delayed.mode).toBe("normal");

    // 2. 監視モード（上限省略時は既定の 50 回 / 24 時間が入る）
    const before = Date.now();
    const watchRes = await createHandler?.({
      name: "Slack返信監視",
      prompt: "返信が来たら教えて",
      target_thread: "current",
      mode: "watch",
      interval_minutes: 5,
    });
    expect(watchRes?.isError).not.toBe(true);
    const watch = JSON.parse(watchRes?.content[0]?.text ?? "{}");
    expect(watch.targetChatId).toBe(chat.id);
    expect(watch.mode).toBe("watch");
    expect(watch.intervalMinutes).toBe(5);
    expect(watch.maxRuns).toBe(DEFAULT_WATCH_MAX_RUNS);
    expect(watch.expiresAt).toBeGreaterThanOrEqual(
      before + DEFAULT_WATCH_DURATION_MINUTES * 60_000 - 1000,
    );

    // 3. 監視モードで target_thread: new はエラー
    const invalidWatch = await createHandler?.({
      name: "不正な監視",
      prompt: "test",
      target_thread: "new",
      mode: "watch",
      interval_minutes: 5,
    });
    expect(invalidWatch?.isError).toBe(true);

    // 4. 承認カードの説明文
    const describeApproval = describeTaskToolApproval({
      tasks: tasksRepo,
      environments: envRepo,
      chats: chatsRepo,
      routines: routineRepo,
    });
    const detail = describeApproval(
      TASK_TOOL_NAMES.createRoutine,
      {
        name: "Slack返信監視",
        prompt: "返信が来たら教えて",
        target_thread: "current",
        mode: "watch",
        interval_minutes: 5,
        max_runs: 10,
        duration_minutes: 120,
      },
      chat.id,
    );
    expect(detail).toContain("Slack返信待ちスレッド");
    expect(detail).toContain("監視モード");
    expect(detail).toContain("5分おき");
    expect(detail).toContain("最大 10 回");
    expect(detail).toContain("120分後");
  });

  test("通常モードの紐づけ遅延実行は、待機中なら直接送り、生成中なら予約に積む。また元スレッドの所属元と isRoutineChat を変えない", () => {
    const { db, sqlite } = openTestDb();
    const chatsRepo = createChatRepository(db);
    const envRepo = createEnvironmentRepository(db);
    const routineRepo = createRoutineRepository(db);
    const queueRepo = createQueueRepository(db);

    const target = Result.unwrap(
      chatsRepo.createChat({
        id: "regular-chat",
        title: "通常スレッド",
        cwd: "/tmp/work",
        environmentId: null,
        agent: "claude-code",
        model: "sonnet",
      }),
    );

    let now = Date.parse("2026-05-01T00:00:00Z");
    const sent: Array<{ chatId: string; text: string; model?: string }> = [];
    const dispatched: string[] = [];
    let failBusy = false;

    const scheduler = createRoutineScheduler({
      repository: routineRepo,
      chats: chatsRepo,
      environments: envRepo,
      cwd: "/tmp",
      queue: queueRepo,
      dispatch: (chatId) => dispatched.push(chatId),
      now: () => now,
      chatService: {
        send: ({ chatId, model, message }) => {
          if (failBusy) {
            return Result.fail(new ChatAlreadyRunningError({ chatId }));
          }
          const text = message.parts
            .map((p) => (p.type === "text" ? p.text : ""))
            .join("");
          sent.push({ chatId, text, model });
          return Result.succeed({
            aborted: false,
            snapshot: () => [],
            onFinish: (cb: () => void) => cb(),
          } as never);
        },
      },
    });

    const routine = Result.unwrap(
      routineRepo.create(
        {
          name: "5分後に確認",
          prompt: "ビルド結果を確認して",
          frequency: "once",
          localStart: "2026-05-01T09:05",
          timeZone: "Asia/Tokyo",
          environmentId: null,
          model: "default",
          targetChatId: target.id,
          mode: "normal",
        },
        now,
      ),
    );

    now = Date.parse("2026-05-01T00:05:00Z");
    scheduler.poll();

    expect(sent).toEqual([
      {
        chatId: target.id,
        text: "ビルド結果を確認して",
        model: "sonnet",
      },
    ]);

    // 元スレッドの所属元（routineId）や isRoutineChat（hasRun）が上書きされないこと
    expect(Result.unwrap(routineRepo.hasRun(target.id))).toBe(false);
    const listed = Result.unwrap(chatsRepo.listChats());
    expect(listed.find((c) => c.id === target.id)?.routineId).toBeNull();
    const viewRow = sqlite
      .query<{ routine_id: string | null }, [string]>(
        "SELECT routine_id FROM v_threads WHERE thread_id = ?",
      )
      .get(target.id);
    expect(viewRow?.routine_id).toBeNull();

    // 生成中の場合は予約に積まれる
    failBusy = true;
    Result.unwrap(scheduler.runNow(routine.id));
    expect(dispatched).toEqual([target.id]);
    const queued = Result.unwrap(queueRepo.list(target.id));
    expect(queued).toHaveLength(1);
    expect(queued[0]?.parts[0]).toEqual({
      type: "text",
      text: "ビルド結果を確認して",
    });
  });

  test("監視モード: 未達成時は元スレッドを汚さず、達成時に自動停止＋記録カード追記＋未読化する", async () => {
    const { db } = openTestDb();
    const chatsRepo = createChatRepository(db);
    const envRepo = createEnvironmentRepository(db);
    const routineRepo = createRoutineRepository(db);

    const target = Result.unwrap(
      chatsRepo.createChat({
        id: "watch-target",
        title: "返信待ち案件",
        cwd: "/tmp/work",
        environmentId: null,
        agent: "claude-code",
        model: "default",
      }),
    );
    // 既読にしておく
    db.update(chats)
      .set({ unreadToken: null })
      .where(eq(chats.id, target.id))
      .run();

    let now = Date.parse("2026-05-01T00:00:00Z");
    const outcomes: WatchCheckOutcome[] = [
      { met: false, summary: "まだ返信なし" },
      {
        met: true,
        summary: "承認の返信が届きました",
        evidence: "Slack #dev 10:10",
      },
    ];
    let callIndex = 0;

    const scheduler = createRoutineScheduler({
      repository: routineRepo,
      chats: chatsRepo,
      environments: envRepo,
      cwd: "/tmp",
      appendNote: (chatId, data) => appendThreadNote(db, chatId, data),
      now: () => now,
      chatService: {
        send: () => {
          throw new Error("watch mode should not call chatService.send");
        },
      },
      runWatchCheck: async () => {
        const outcome = outcomes[callIndex++];
        if (!outcome) throw new Error("unexpected call");
        return Result.succeed(outcome);
      },
    });

    const routine = Result.unwrap(
      routineRepo.create(
        {
          name: "Slack返信監視",
          prompt: "承認の返信が来たか確認",
          frequency: "interval",
          intervalMinutes: 5,
          localStart: "2026-05-01T09:05",
          timeZone: "Asia/Tokyo",
          environmentId: null,
          model: "default",
          targetChatId: target.id,
          mode: "watch",
          maxRuns: 5,
          expiresAt: Date.parse("2026-05-01T01:00:00Z"),
        },
        now,
      ),
    );

    // 1回目: 未達成
    now = Date.parse("2026-05-01T00:05:00Z");
    scheduler.poll();
    await Bun.sleep(20);

    const after1Routine = Result.unwrap(routineRepo.get(routine.id));
    expect(after1Routine?.enabled).toBe(true);
    expect(after1Routine?.runCount).toBe(1);
    const after1Chat = Result.unwrap(chatsRepo.getChat(target.id));
    expect(after1Chat.messages).toHaveLength(0);
    expect(after1Chat.chat.unreadToken).toBeNull();
    const hist1 = Result.unwrap(routineRepo.history(routine.id));
    expect(hist1[0]?.run.status).toBe("succeeded");
    expect(hist1[0]?.run.detail).toContain("条件未達成");

    // 2回目: 達成
    now = Date.parse("2026-05-01T00:10:00Z");
    scheduler.poll();
    await Bun.sleep(20);

    const after2Routine = Result.unwrap(routineRepo.get(routine.id));
    expect(after2Routine?.enabled).toBe(false);
    expect(after2Routine?.nextRunAt).toBeNull();
    expect(after2Routine?.runCount).toBe(2);

    const after2Chat = Result.unwrap(chatsRepo.getChat(target.id));
    expect(after2Chat.messages).toHaveLength(1);
    expect(after2Chat.chat.unreadToken).not.toBeNull();
    const note = threadNoteOf(after2Chat.messages[0]?.parts ?? []);
    expect(note?.kind).toBe("watch_routine");
    expect(note?.title).toContain("監視の条件を達成しました");
    expect(note?.body).toContain("承認の返信が届きました");
    expect(note?.body).toContain("Slack #dev 10:10");
    // 元スレッドの所属元・isRoutineChat が変わらないこと
    expect(Result.unwrap(routineRepo.hasRun(target.id))).toBe(false);
  });

  test("監視モード: 最大回数到達・期限到達で自動停止し、終了の記録カードを残す", async () => {
    const { db } = openTestDb();
    const chatsRepo = createChatRepository(db);
    const envRepo = createEnvironmentRepository(db);
    const routineRepo = createRoutineRepository(db);

    const target1 = Result.unwrap(
      chatsRepo.createChat({
        id: "limit-max-runs",
        title: "上限回数テスト",
        cwd: "/tmp/work",
        environmentId: null,
        agent: "claude-code",
        model: "default",
      }),
    );
    const target2 = Result.unwrap(
      chatsRepo.createChat({
        id: "limit-expiry",
        title: "期限テスト",
        cwd: "/tmp/work",
        environmentId: null,
        agent: "claude-code",
        model: "default",
      }),
    );

    let now = Date.parse("2026-05-01T00:00:00Z");
    const scheduler = createRoutineScheduler({
      repository: routineRepo,
      chats: chatsRepo,
      environments: envRepo,
      cwd: "/tmp",
      appendNote: (chatId, data) => appendThreadNote(db, chatId, data),
      now: () => now,
      chatService: {
        send: () => {
          throw new Error("unexpected send");
        },
      },
      runWatchCheck: async () =>
        Result.succeed({ met: false, summary: "まだ未達" }),
    });

    const maxRunsRoutine = Result.unwrap(
      routineRepo.create(
        {
          name: "回数上限監視",
          prompt: "確認",
          frequency: "interval",
          intervalMinutes: 5,
          localStart: "2026-05-01T09:05",
          timeZone: "Asia/Tokyo",
          environmentId: null,
          model: "default",
          targetChatId: target1.id,
          mode: "watch",
          maxRuns: 2,
          expiresAt: Date.parse("2026-05-01T05:00:00Z"),
        },
        now,
      ),
    );
    const expiryRoutine = Result.unwrap(
      routineRepo.create(
        {
          name: "期限上限監視",
          prompt: "確認",
          frequency: "interval",
          intervalMinutes: 30,
          localStart: "2026-05-01T09:30",
          timeZone: "Asia/Tokyo",
          environmentId: null,
          model: "default",
          targetChatId: target2.id,
          mode: "watch",
          maxRuns: 10,
          expiresAt: Date.parse("2026-05-01T00:15:00Z"),
        },
        now,
      ),
    );

    // 1回目（未達成・継続）
    now = Date.parse("2026-05-01T00:05:00Z");
    scheduler.poll();
    await Bun.sleep(20);
    expect(Result.unwrap(routineRepo.get(maxRunsRoutine.id))?.enabled).toBe(
      true,
    );
    expect(Result.unwrap(chatsRepo.getChat(target1.id)).messages).toHaveLength(
      0,
    );

    // 2回目（上限 2 回到達で自動停止 + 記録カード）
    now = Date.parse("2026-05-01T00:10:00Z");
    scheduler.poll();
    await Bun.sleep(20);
    const stoppedMax = Result.unwrap(routineRepo.get(maxRunsRoutine.id));
    expect(stoppedMax?.enabled).toBe(false);
    expect(stoppedMax?.nextRunAt).toBeNull();
    const maxNotes = Result.unwrap(chatsRepo.getChat(target1.id)).messages;
    expect(maxNotes).toHaveLength(1);
    expect(threadNoteOf(maxNotes[0]?.parts ?? [])?.title).toContain(
      "上限回数到達",
    );

    // 期限到達（00:15:00Z に poll すると即時停止 + 記録カード）
    now = Date.parse("2026-05-01T00:15:00Z");
    scheduler.poll();
    const stoppedExp = Result.unwrap(routineRepo.get(expiryRoutine.id));
    expect(stoppedExp?.enabled).toBe(false);
    expect(stoppedExp?.nextRunAt).toBeNull();
    const expNotes = Result.unwrap(chatsRepo.getChat(target2.id)).messages;
    expect(expNotes).toHaveLength(1);
    expect(threadNoteOf(expNotes[0]?.parts ?? [])?.title).toContain("期限到達");
  });

  test("紐づけ先スレッドが削除・アーカイブされたらルーティンを自動停止する", () => {
    const { db } = openTestDb();
    const chatsRepo = createChatRepository(db);
    const envRepo = createEnvironmentRepository(db);
    const routineRepo = createRoutineRepository(db);

    const target = Result.unwrap(
      chatsRepo.createChat({
        id: "archived-target",
        title: "アーカイブ予定",
        cwd: "/tmp/work",
        environmentId: null,
        agent: "claude-code",
        model: "default",
      }),
    );

    let now = Date.parse("2026-05-01T00:00:00Z");
    const routine = Result.unwrap(
      routineRepo.create(
        {
          name: "アーカイブ検証",
          prompt: "確認",
          frequency: "interval",
          intervalMinutes: 5,
          localStart: "2026-05-01T09:05",
          timeZone: "Asia/Tokyo",
          environmentId: null,
          model: "default",
          targetChatId: target.id,
          mode: "watch",
        },
        now,
      ),
    );

    Result.unwrap(chatsRepo.setGroupArchived(target.id, true));

    const scheduler = createRoutineScheduler({
      repository: routineRepo,
      chats: chatsRepo,
      environments: envRepo,
      cwd: "/tmp",
      now: () => now,
      chatService: {
        send: () => {
          throw new Error("unexpected send");
        },
      },
    });

    now = Date.parse("2026-05-01T00:05:00Z");
    scheduler.poll();

    const updated = Result.unwrap(routineRepo.get(routine.id));
    expect(updated?.enabled).toBe(false);
    expect(updated?.nextRunAt).toBeNull();
    const hist = Result.unwrap(routineRepo.history(routine.id));
    expect(hist[0]?.run.status).toBe("skipped");
    expect(hist[0]?.run.detail).toContain("削除またはアーカイブ");
  });

  test("watchCanUseTool・プロンプト構築・フォールバック JSON 解析が仕様どおりに動く", async () => {
    const guard = createWatchCanUseTool({
      cwd: "/tmp/workspace",
      additionalDirectories: [],
    });
    const opts = {
      signal: new AbortController().signal,
      toolUseID: "t1",
      requestId: "r1",
    };

    expect(
      (await guard(FINISH_WATCH_CHECK_TOOL, { met: false, summary: "x" }, opts))
        ?.behavior,
    ).toBe("allow");
    expect(
      (
        await guard(
          "Read",
          { file_path: "/tmp/workspace/inbox/reply.md" },
          opts,
        )
      )?.behavior,
    ).toBe("allow");
    expect(
      (await guard("Read", { file_path: "/etc/passwd" }, opts))?.behavior,
    ).toBe("deny");
    expect(
      (await guard("Write", { file_path: "/tmp/workspace/a.txt" }, opts))
        ?.behavior,
    ).toBe("deny");
    expect((await guard("Bash", { command: "rm -rf /" }, opts))?.behavior).toBe(
      "deny",
    );
    expect(
      (await guard("mcp__slack__search_messages", { query: "test" }, opts))
        ?.behavior,
    ).toBe("allow");
    expect(
      (await guard("mcp__slack__post_message", { text: "hi" }, opts))?.behavior,
    ).toBe("deny");
    expect(
      (await guard(TASK_TOOL_NAMES.updateTask, { status: "in_progress" }, opts))
        ?.behavior,
    ).toBe("allow");

    const history: MessageRow[] = [
      {
        id: "m1",
        chatId: "c1",
        role: "user",
        seq: 0,
        parts: [{ type: "text", text: "田中さんの返信を待っています" }],
        metadata: null,
        sdkUuid: "u1",
        createdAt: new Date(),
      },
    ];
    const withoutFork = buildWatchCheckPrompt({
      prompt: "返信を確認して",
      history,
      useForkSession: false,
    });
    expect(withoutFork).toContain("田中さんの返信を待っています");
    expect(withoutFork).toContain("finish_watch_check");

    const parsed = parseWatchFallbackJson(
      '確認しました。\n```json\n{"met": true, "summary": "返信あり", "evidence": "10:00"}\n```',
    );
    expect(parsed).toEqual({
      met: true,
      summary: "返信あり",
      evidence: "10:00",
    });

    // 型チェック用: ChatRow 参照
    const _unused: ChatRow | undefined = undefined;
    expect(_unused).toBeUndefined();
  });
});
