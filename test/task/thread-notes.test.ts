import { describe, expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { buildBranchTranscript } from "../../src/chat/branch-merge.ts";
import { pendingContext } from "../../src/chat/branch-summary.ts";
import { cosChatId } from "../../src/chat/cos.ts";
import {
  THREAD_NOTE_PART,
  type ThreadNoteData,
  threadNoteOf,
} from "../../src/chat/thread-note.ts";
import { createChatRepository } from "../../src/db/chat-repository.ts";
import { createEnvironmentRepository } from "../../src/db/environment-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import { createTagRepository } from "../../src/db/tag-repository.ts";
import { createTaskRepository } from "../../src/db/task-repository.ts";
import { createWikiRepository } from "../../src/db/wiki-repository.ts";
import { createDesktopToolHandlers } from "../../src/mcp/desktop-tools.ts";
import {
  appendThreadNote,
  createTaskThreadNoteWriterForDb,
} from "../../src/task/thread-notes.ts";
import { createTaskToolHandlers } from "../../src/task/tools.ts";

const unwrap = <T>(result: Result.Result<T, unknown>): T => {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
};

const setup = () => {
  const { db, sqlite } = unwrap(openDatabase(":memory:"));
  const chats = createChatRepository(db);
  const tasks = createTaskRepository(db, {
    onProgressSaved: createTaskThreadNoteWriterForDb(db),
  });
  const environments = createEnvironmentRepository(db);
  const wiki = createWikiRepository(db);
  const tags = createTagRepository(db);
  const env = unwrap(
    environments.createEnvironment({ name: "開発", directories: ["/work"] }),
  );
  const task = unwrap(
    tasks.createTask({ name: "返信待ちタスク", environmentId: env.id }),
  );
  return {
    db,
    sqlite,
    chats,
    tasks,
    environments,
    wiki,
    tags,
    env,
    task,
  };
};

describe("タスク変更時の依頼元スレッドへの記録書き込み（#851）", () => {
  test("スレッドからの update_task / snooze_task で chat_id・thread_id が記録され、get_task / read_task / read_tasks / v_tasks で確認できる", () => {
    const { sqlite, chats, tasks, environments, wiki, tags, task } = setup();
    try {
      const rootChat = unwrap(
        chats.createChat({
          cwd: "/work",
          taskId: task.id,
          title: "依頼元の会話",
        }),
      );
      const branchChat = unwrap(
        chats.createBranch({
          id: crypto.randomUUID(),
          parent: rootChat,
          forkMessageId: "m0",
          upToSeq: -1,
          branchTitle: "分岐A",
          forkSessionId: "sess-1",
          forkFromUuid: "uuid-0",
          model: rootChat.model,
          effort: rootChat.effort,
          selectBranch: false,
        }),
      );

      const branchTools = createTaskToolHandlers({ tasks }, task.id, {
        source: "chat",
        chatId: branchChat.id,
      });
      unwrap(
        branchTools.updateTask({
          status: "on_hold",
          progress_note: "Slack の返信待ち",
        }),
      );

      // get_task（テキスト）
      const getText = unwrap(branchTools.getTask());
      expect(getText).toContain(`"chat_id":"${branchChat.id}"`);
      expect(getText).toContain(`"thread_id":"${rootChat.groupId}"`);

      // read_task（テキスト）/ get_task（json）/ read_tasks（json）
      const desktop = createDesktopToolHandlers({
        tasks,
        environments,
        wiki,
        tags,
      });
      const readJson = JSON.parse(
        unwrap(desktop.getTask({ task_id: task.id, format: "json" })),
      );
      expect(readJson.field_edits.status).toMatchObject({
        source: "chat",
        chat_id: branchChat.id,
        thread_id: rootChat.groupId,
      });
      expect(readJson.field_edits.progress_note).toMatchObject({
        source: "chat",
        chat_id: branchChat.id,
        thread_id: rootChat.groupId,
      });

      const batchJson = JSON.parse(
        unwrap(desktop.readTasks({ task_ids: [task.id] })),
      );
      expect(batchJson[0].field_edits.status.chat_id).toBe(branchChat.id);
      expect(batchJson[0].field_edits.status.thread_id).toBe(rootChat.groupId);

      // v_tasks ビュー
      const viewRow = sqlite
        .query<
          {
            status_chat_id: string | null;
            status_thread_id: string | null;
            progress_note_chat_id: string | null;
            progress_note_thread_id: string | null;
          },
          [string]
        >(
          "SELECT status_chat_id, status_thread_id, progress_note_chat_id, progress_note_thread_id FROM v_tasks WHERE task_id = ?",
        )
        .get(task.id);
      expect(viewRow).toEqual({
        status_chat_id: branchChat.id,
        status_thread_id: rootChat.groupId,
        progress_note_chat_id: branchChat.id,
        progress_note_thread_id: rootChat.groupId,
      });

      // snooze_task でも依頼元の会話が記録される
      const anotherChat = unwrap(
        chats.createChat({
          cwd: "/work",
          taskId: task.id,
          title: "スヌーズ依頼",
        }),
      );
      const snoozeTools = createTaskToolHandlers(
        { tasks, now: () => new Date("2026-12-16T10:00:00+09:00") },
        task.id,
        { source: "chat", chatId: anotherChat.id },
      );
      unwrap(
        snoozeTools.snoozeTask({
          until: "2026-12-17T10:00:00+09:00",
          resume_status: "in_progress",
        }),
      );
      const afterSnooze = unwrap(tasks.getTask(task.id));
      expect(afterSnooze.fieldEdits?.status).toMatchObject({
        source: "chat",
        chat_id: anotherChat.id,
        thread_id: anotherChat.groupId,
      });
    } finally {
      sqlite.close();
    }
  });

  test("別スレッドからの update_task / update_tasks で状態を変更すると依頼元スレッド末尾に記録が追記され未読になり、AI は起動しない", () => {
    const { sqlite, chats, tasks, environments, wiki, tags, task } = setup();
    try {
      const requester = unwrap(
        chats.createChat({
          cwd: "/work",
          taskId: task.id,
          title: "保留依頼スレッド",
        }),
      );
      unwrap(
        chats.saveMessage(requester.id, {
          id: "u1",
          role: "user",
          parts: [{ type: "text", text: "Slack 返信まで保留にして" }],
        }),
      );
      unwrap(
        chats.saveMessage(requester.id, {
          id: "a1",
          role: "assistant",
          sdkUuid: "sdk-a1",
          parts: [{ type: "text", text: "保留にしました。" }],
        }),
      );

      // 依頼元スレッドから保留にする
      const requesterTools = createTaskToolHandlers({ tasks }, task.id, {
        source: "chat",
        chatId: requester.id,
      });
      unwrap(
        requesterTools.updateTask({
          status: "on_hold",
          progress_note: "Slack 返信待ち",
        }),
      );

      // 別スレッド（定時更新ルーティン想定）から update_task で進行中に戻す
      const routineChat = unwrap(
        chats.createChat({
          cwd: "/work",
          title: "定時更新ルーティン",
        }),
      );
      const routineTools = createDesktopToolHandlers(
        { tasks, environments, wiki, tags },
        { source: "chat", chatId: routineChat.id },
      );
      unwrap(
        routineTools.updateTask({
          task_id: task.id,
          status: "in_progress",
          progress_note: "Slack で承認の返信を確認",
          reason: "Slack スレッドで担当者から OK の返信がありました",
        }),
      );

      const loaded = unwrap(chats.getChat(requester.id));
      expect(loaded.chat.status).toBe("idle");
      expect(loaded.chat.unreadToken).toBeTruthy();
      expect(loaded.messages).toHaveLength(3);

      const noteMessage = loaded.messages[2];
      expect(noteMessage?.role).toBe("assistant");
      expect(noteMessage?.sdkUuid).toBeNull();
      const note = threadNoteOf(noteMessage?.parts ?? []);
      expect(note).toMatchObject({
        kind: "task_status_change",
        body: "Slack スレッドで担当者から OK の返信がありました",
        sourceChatId: routineChat.id,
        sourceLabel: "定時更新ルーティン",
        taskStatusChange: {
          taskId: task.id,
          taskName: "返信待ちタスク",
          beforeStatus: "on_hold",
          afterStatus: "in_progress",
          progressNote: "Slack で承認の返信を確認",
        },
      });

      // update_tasks 経由でも同様に記録が追記される
      const task2 = unwrap(
        tasks.createTask({
          name: "バッチ確認タスク",
          environmentId: task.environmentId ?? undefined,
        }),
      );
      const requester2 = unwrap(
        chats.createChat({ cwd: "/work", taskId: task2.id, title: "依頼2" }),
      );
      unwrap(
        createTaskToolHandlers({ tasks }, task2.id, {
          source: "chat",
          chatId: requester2.id,
        }).updateTask({ progress_note: "確認待ち" }),
      );
      unwrap(
        routineTools.updateTasks({
          tasks: [
            {
              task_id: task2.id,
              status: "needs_review",
              reason: "一括確認で条件を満たしました",
            },
          ],
        }),
      );
      const loaded2 = unwrap(chats.getChat(requester2.id));
      expect(loaded2.chat.unreadToken).toBeTruthy();
      expect(loaded2.messages).toHaveLength(1);
      expect(threadNoteOf(loaded2.messages[0]?.parts ?? [])).toMatchObject({
        body: "一括確認で条件を満たしました",
        sourceChatId: routineChat.id,
        taskStatusChange: {
          beforeStatus: "not_started",
          afterStatus: "needs_review",
        },
      });
    } finally {
      sqlite.close();
    }
  });

  test("依頼元スレッド自身からの更新・アーカイブ済み・削除済みへの書き込みはスキップし、タスク更新は成功する", () => {
    const { sqlite, chats, tasks, environments, wiki, tags, task } = setup();
    try {
      const requester = unwrap(
        chats.createChat({ cwd: "/work", taskId: task.id, title: "依頼元" }),
      );
      const branch = unwrap(
        chats.createBranch({
          id: crypto.randomUUID(),
          parent: requester,
          forkMessageId: "m0",
          upToSeq: -1,
          branchTitle: "分岐",
          forkSessionId: "sess-2",
          forkFromUuid: "uuid-0",
          model: requester.model,
          effort: requester.effort,
          selectBranch: false,
        }),
      );
      const routine = unwrap(
        chats.createChat({ cwd: "/work", title: "定時更新" }),
      );
      const routineTools = createDesktopToolHandlers(
        { tasks, environments, wiki, tags },
        { source: "chat", chatId: routine.id },
      );

      // 1. 同一スレッド（分岐含む）からの更新は書き込まない
      unwrap(
        createTaskToolHandlers({ tasks }, task.id, {
          source: "chat",
          chatId: requester.id,
        }).updateTask({ status: "on_hold" }),
      );
      unwrap(
        createTaskToolHandlers({ tasks }, task.id, {
          source: "chat",
          chatId: branch.id,
        }).updateTask({ status: "in_progress" }),
      );
      expect(unwrap(chats.getChat(requester.id)).messages).toHaveLength(0);
      expect(unwrap(chats.getChat(requester.id)).chat.unreadToken).toBeNull();

      // 2. アーカイブ済みスレッドへは書き込まずタスク更新は成功する
      unwrap(
        createTaskToolHandlers({ tasks }, task.id, {
          source: "chat",
          chatId: requester.id,
        }).updateTask({ status: "on_hold" }),
      );
      unwrap(chats.setGroupArchived(requester.groupId, true));
      unwrap(
        routineTools.updateTask({
          task_id: task.id,
          status: "in_progress",
          reason: "アーカイブ済みの確認",
        }),
      );
      expect(unwrap(tasks.getTask(task.id)).status).toBe("in_progress");
      expect(unwrap(chats.getChat(requester.id)).messages).toHaveLength(0);

      // 3. 削除済みスレッドへは書き込まずタスク更新は成功する
      const tempChat = unwrap(
        chats.createChat({ cwd: "/work", taskId: task.id, title: "消す会話" }),
      );
      unwrap(
        createTaskToolHandlers({ tasks }, task.id, {
          source: "chat",
          chatId: tempChat.id,
        }).updateTask({ status: "on_hold" }),
      );
      unwrap(chats.deleteChat(tempChat.id));
      unwrap(
        routineTools.updateTask({
          task_id: task.id,
          status: "needs_review",
          reason: "削除済みの確認",
        }),
      );
      expect(unwrap(tasks.getTask(task.id)).status).toBe("needs_review");
    } finally {
      sqlite.close();
    }
  });

  test("pendingContext と buildBranchTranscript は未送信の記録だけを背景情報として渡し、スラッシュコマンドでは消費しない", () => {
    const note: ThreadNoteData = {
      kind: "task_status_change",
      taskStatusChange: {
        taskId: "t1",
        taskName: "返信待ちタスク",
        beforeStatus: "on_hold",
        afterStatus: "in_progress",
      },
      body: "Slack で返信がありました",
      sourceChatId: "routine-1",
      sourceLabel: "定時更新",
      createdAt: "2026-12-16T10:00:00.000Z",
    };
    const baseMessages = [
      {
        id: "m1",
        chatId: "c1",
        role: "user" as const,
        seq: 0,
        parts: [{ type: "text", text: "保留にして" }],
        metadata: null,
        sdkUuid: null,
        createdAt: new Date("2026-12-16T09:00:00Z"),
      },
      {
        id: "m2",
        chatId: "c1",
        role: "assistant" as const,
        seq: 1,
        parts: [{ type: "text", text: "保留にしました。" }],
        metadata: null,
        sdkUuid: "uuid-1",
        createdAt: new Date("2026-12-16T09:00:05Z"),
      },
      {
        id: "m3",
        chatId: "c1",
        role: "assistant" as const,
        seq: 2,
        parts: [{ type: THREAD_NOTE_PART, data: note }],
        metadata: null,
        sdkUuid: null,
        createdAt: new Date("2026-12-16T10:00:00Z"),
      },
    ];

    // 次の質問前には背景情報として取り出せる
    const pending1 = pendingContext(baseMessages);
    expect(pending1).toHaveLength(1);
    expect(pending1[0]).toContain("利用者の新しい指示ではありません");
    expect(pending1[0]).toContain("<thread-note>");
    expect(pending1[0]).toContain("保留 → 進行中");
    expect(pending1[0]).toContain("Slack で返信がありました");

    // スラッシュコマンドを挟んでも消費されない
    const afterSlash = [
      ...baseMessages,
      {
        id: "m4",
        chatId: "c1",
        role: "user" as const,
        seq: 3,
        parts: [{ type: "text", text: "/compact" }],
        metadata: null,
        sdkUuid: null,
        createdAt: new Date("2026-12-16T10:01:00Z"),
      },
    ];
    expect(pendingContext(afterSlash)).toHaveLength(1);

    // 通常の質問を送ったあとは次ターン以降重ねて渡されない
    const afterQuestion = [
      ...afterSlash,
      {
        id: "m5",
        chatId: "c1",
        role: "user" as const,
        seq: 4,
        parts: [{ type: "text", text: "状況どうなった？" }],
        metadata: null,
        sdkUuid: null,
        createdAt: new Date("2026-12-16T10:02:00Z"),
      },
    ];
    expect(pendingContext(afterQuestion)).toEqual([]);

    // handoffHistory（buildBranchTranscript）でも記録が抜けない
    const transcript = buildBranchTranscript(baseMessages, {
      includeGemini: true,
    });
    expect(transcript).toContain('<turn role="thread-note">');
    expect(transcript).toContain("保留 → 進行中");
    expect(transcript).toContain("Slack で返信がありました");
  });
});

describe("CoS の会話への状態の変更の記録（#1243）", () => {
  const setupCos = () => {
    const context = setup();
    const cosId = cosChatId(context.env.id);
    const openCos = () =>
      unwrap(
        context.chats.openCos({
          id: cosId,
          cwd: "/work",
          environmentId: context.env.id,
        }),
      );
    const cos = () => unwrap(context.chats.getChat(cosId));
    const entries = () =>
      cos().messages.flatMap(
        (message) => threadNoteOf(message.parts)?.entries ?? [],
      );
    return { ...context, cosId, openCos, cos, entries };
  };

  test("別の見出しの記録と交互に起きても見出しごとにまとめ、回答や質問はまたがない", () => {
    const { db, tasks, chats, task, cosId, openCos, cos } = setupCos();
    openCos();
    const change = (status: "in_progress" | "on_hold") =>
      unwrap(tasks.updateProgress(task.id, { status }, { source: "kanban" }));
    const start = (key: string) =>
      unwrap(
        appendThreadNote(db, cosId, {
          kind: "note",
          title: "推奨アクションの記録",
          entries: [{ key, text: key }],
          createdAt: new Date().toISOString(),
        }),
      );
    const cards = () =>
      cos().messages.flatMap(({ parts }) => {
        const note = threadNoteOf(parts);
        return note ? [`${note.title}:${note.entries?.length}`] : [];
      });
    start("a");
    change("in_progress");
    start("b");
    change("on_hold");
    expect(cards()).toEqual(["推奨アクションの記録:2", "タスクイベント:2"]);
    for (const role of ["user", "assistant"] as const) {
      unwrap(
        chats.saveMessage(cosId, {
          id: role,
          role,
          parts: [{ type: "text", text: role }],
        }),
      );
      change(role === "user" ? "in_progress" : "on_hold");
    }
    expect(cards().slice(2)).toEqual(["タスクイベント:1", "タスクイベント:1"]);
  });

  test("変更の前後・経路・理由を 1 件の記録にまとめ、利用者が画面で変えたものは未読にしない", () => {
    const { tasks, chats, task, openCos, cos, entries } = setupCos();
    openCos();
    for (const [source, status] of [
      ["task_screen", "in_progress"],
      ["kanban", "on_hold"],
    ] as const)
      unwrap(tasks.updateProgress(task.id, { status }, { source }));
    unwrap(
      tasks.updateProgress(
        task.id,
        { status: "needs_review", progressNote: "同時に変えたメモ" },
        { source: "command_palette", reason: " 確認\nしたい " },
      ),
    );
    expect(cos().chat.unreadToken).toBeNull();
    expect(cos().chat.status).toBe("idle");
    const worker = unwrap(
      chats.createChat({ cwd: "/work", taskId: task.id, title: "担当" }),
    );
    unwrap(
      tasks.updateProgress(
        task.id,
        { status: "done" },
        { source: "chat", chatId: worker.id },
      ),
    );
    expect(cos().chat.unreadToken).not.toBeNull();
    unwrap(
      tasks.updateProgress(
        task.id,
        { status: "in_progress" },
        { source: "mcp", editedBy: "todo-sync" },
      ),
    );
    expect(cos().messages).toHaveLength(1);
    expect(entries().map(({ text }) => text)).toEqual([
      "「返信待ちタスク」 未着手 → 進行中（タスク画面）",
      "「返信待ちタスク」 進行中 → 保留（カンバン）",
      "「返信待ちタスク」 保留 → 要確認（コマンドパレット） / 理由: 確認 したい",
      "「返信待ちタスク」 要確認 → 完了（会話「担当」）",
      "「返信待ちタスク」 完了 → 進行中（MCP・todo-sync）",
    ]);
    // 画面に出すための値も残すが、AI には文だけを渡す
    expect(entries()[2]?.statusChange).toEqual({
      taskName: "返信待ちタスク",
      beforeStatus: "on_hold",
      afterStatus: "needs_review",
    });
    const context = pendingContext(cos().messages).join("\n");
    for (const { text } of entries()) expect(context).toContain(`- ${text} (`);
    expect(context).not.toMatch(/statusChange|needs_review/);
    expect(entries().map(({ chatId }) => chatId)).toEqual([
      undefined,
      undefined,
      undefined,
      worker.id,
      undefined,
    ]);
    expect(entries().every(({ taskId }) => taskId === task.id)).toBe(true);
  });

  test("スヌーズの開始と終了も記録し、進捗メモだけの変更と、変わらない保存は記録しない", () => {
    const { tasks, task, openCos, entries } = setupCos();
    openCos();
    unwrap(tasks.updateProgress(task.id, { progressNote: "メモだけ" }));
    unwrap(tasks.updateProgress(task.id, { status: "not_started" }));
    expect(entries()).toEqual([]);
    const until = new Date(Date.now() + 60_000);
    unwrap(tasks.setSnooze(task.id, { until, target: "in_progress" }));
    unwrap(tasks.applyExpiredSnoozes(new Date(until.getTime() + 1)));
    expect(entries().map(({ text }) => text)).toEqual([
      "「返信待ちタスク」 未着手 → 保留（タスク画面）",
      "「返信待ちタスク」 保留 → 進行中（スヌーズの終了）",
    ]);
  });

  test("CoS 自身（分岐を含む）の変更は記録せず、CoS を開いたことがない環境では会話も作らない", () => {
    const { tasks, chats, env, environments, task, cosId, openCos, cos } =
      setupCos();
    unwrap(tasks.updateProgress(task.id, { status: "in_progress" }));
    expect(Result.isFailure(chats.getChat(cosId))).toBe(true);
    const parent = openCos();
    const branch = unwrap(
      chats.createBranch({
        id: crypto.randomUUID(),
        parent,
        forkMessageId: "m0",
        upToSeq: -1,
        branchTitle: "分岐",
        forkSessionId: "sess-2",
        forkFromUuid: "uuid-0",
        model: parent.model,
        effort: parent.effort,
        selectBranch: false,
      }),
    );
    unwrap(
      tasks.updateProgress(
        task.id,
        { status: "on_hold" },
        { source: "chat", chatId: cosId },
      ),
    );
    unwrap(
      tasks.updateProgress(
        task.id,
        { status: "done" },
        { source: "chat", chatId: branch.id },
      ),
    );
    expect(cos().messages).toHaveLength(0);
    // 別の環境のタスクの変更は書かない
    const other = unwrap(
      environments.createEnvironment({ name: "別", directories: ["/other"] }),
    );
    expect(other.id).not.toBe(env.id);
    const outside = unwrap(
      tasks.createTask({ name: "別環境", environmentId: other.id }),
    );
    unwrap(tasks.updateProgress(outside.id, { status: "done" }));
    expect(cos().messages).toHaveLength(0);
  });

  test("依頼元が CoS なら 1 件だけ書き、依頼元が別のスレッドなら両方に書く", () => {
    const { tasks, chats, task, cosId, openCos, cos, entries } = setupCos();
    openCos();
    const routine = unwrap(
      chats.createChat({ cwd: "/work", title: "定時更新" }),
    );
    const requester = unwrap(
      chats.createChat({ cwd: "/work", taskId: task.id, title: "依頼元" }),
    );
    const update = (chatId: string, status: "on_hold" | "in_progress") =>
      unwrap(
        tasks.updateProgress(task.id, { status }, { source: "chat", chatId }),
      );
    update(cosId, "on_hold");
    update(routine.id, "in_progress");
    expect(cos().messages).toHaveLength(1);
    expect(entries()).toHaveLength(1);
    update(requester.id, "on_hold");
    update(routine.id, "in_progress");
    expect(entries()).toHaveLength(3);
    const notes = unwrap(chats.getChat(requester.id)).messages;
    expect(notes).toHaveLength(1);
    expect(threadNoteOf(notes[0]?.parts ?? [])?.taskStatusChange).toMatchObject(
      {
        beforeStatus: "on_hold",
        afterStatus: "in_progress",
      },
    );
  });

  test("長くたまった記録は、新しい 50 件と省略した件数だけを AI に渡す", () => {
    const { tasks, task, openCos, cos, entries } = setupCos();
    openCos();
    for (let i = 0; i < 52; i++)
      unwrap(
        tasks.updateProgress(
          task.id,
          { status: i % 2 === 0 ? "in_progress" : "on_hold" },
          { source: "mcp", reason: `変更${i}番` },
        ),
      );
    expect(entries()).toHaveLength(52);
    const text = pendingContext(cos().messages).join("\n");
    expect(text).toContain("これより古い 2 件は省略");
    expect(text).not.toContain("変更1番");
    expect(text).toContain("変更2番");
    expect(text).toContain("変更51番");
  });
});
