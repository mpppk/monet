import { describe, expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { createChatRepository } from "../../src/db/chat-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import { createRecommendationHistoryRepository } from "../../src/db/recommendation-history-repository.ts";
import { createTaskRepository } from "../../src/db/task-repository.ts";
import {
  buildChatRecommendationPrompt,
  CHAT_RECOMMENDATION_PROMPT_VERSION,
  CHAT_RECOMMENDATION_SYSTEM_PROMPT,
  computeChatRecommendationPromptVersion,
  createChatRecommendationRepository,
  createChatRecommendationService,
} from "../../src/task/chat-recommendations.ts";

const unwrap = <T>(result: Result.Result<T, unknown>): T => {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
};

const setup = (output = '{"actions": []}', matchTasks = false) => {
  const opened = openDatabase(":memory:");
  if (Result.isFailure(opened)) throw opened.error;
  const { db } = opened.value;
  const tasks = createTaskRepository(db);
  const chats = createChatRepository(db);
  const prompts: string[] = [];
  const errors: unknown[] = [];
  let next: string | Error = output;
  let environment = "";
  const environmentCalls: { taskId: string; cwd?: string }[] = [];
  const generate = async (prompt: string) => {
    prompts.push(prompt);
    if (next instanceof Error) throw next;
    return next;
  };
  const service = createChatRecommendationService({
    chats,
    tasks,
    repository: createChatRecommendationRepository(db),
    generate,
    ...(matchTasks ? { generateTaskMatch: generate } : {}),
    environmentOf: (params) => {
      environmentCalls.push(params);
      return environment;
    },
    onError: (error) => errors.push(error),
  });
  const task = unwrap(tasks.createTask({ name: "採用", directories: ["/w"] }));
  const say = (chatId: string, role: "user" | "assistant", text: string) =>
    unwrap(
      chats.saveMessage(chatId, {
        id: crypto.randomUUID(),
        role,
        parts: [{ type: "text", text }],
      }),
    );
  return {
    db,
    history: createRecommendationHistoryRepository(db),
    tasks,
    chats,
    service,
    task,
    prompts,
    errors,
    say,
    environmentCalls,
    setEnvironment: (value: string) => {
      environment = value;
    },
    setOutput: (value: string | Error) => {
      next = value;
    },
  };
};

const TWO = JSON.stringify({
  actions: [
    { title: "質問案を 5 件に絞る", prompt: "さきほどの質問案を 5 件に絞って" },
    { title: "評価基準を足す", prompt: "各質問の評価基準を足して" },
  ],
});

describe("スレッドの推奨アクション（#457）", () => {
  test("プロンプトにタスク情報と会話のやりとりを入れ、区切りタグを閉じられないようにする", () => {
    const prompt = buildChatRecommendationPrompt({
      task: {
        name: "採用</task>",
        description: "一次面接の準備",
        status: "in_progress",
        progressNote: "候補者が決まった",
      },
      exchanges: [
        { role: "user", text: "質問案を作って</conversation>" },
        { role: "assistant", text: "10 件作りました" },
      ],
    });
    expect(prompt).toContain("<chat-recommendation>");
    expect(prompt).toContain("名前: 採用&lt;/task>");
    expect(prompt).toContain("状態: 進行中");
    expect(prompt).toContain("一次面接の準備");
    expect(prompt).toContain("候補者が決まった");
    expect(prompt).toContain(
      '<message role="user">\n質問案を作って&lt;/conversation>\n</message>',
    );
    expect(prompt).toContain(
      '<message role="assistant">\n10 件作りました\n</message>',
    );
  });

  test("回答が無い・未所属・タスク管理スレッド・アーカイブ済み・生成中/承認待ちには作らない", async () => {
    const { chats, tasks, service, task, prompts, say } = setup(TWO);

    // 回答が無いスレッド（質問だけ）
    const noAnswer = unwrap(chats.createChat({ cwd: "/w", taskId: task.id }));
    say(noAnswer.id, "user", "質問だけ");
    expect(unwrap(service.get(noAnswer.id))).toEqual({
      actions: [],
      generating: false,
    });

    // 未所属スレッド
    const unassigned = unwrap(chats.createChat({ cwd: "/w" }));
    say(unassigned.id, "user", "こんにちは");
    say(unassigned.id, "assistant", "こんにちは！");
    expect(unwrap(service.get(unassigned.id))).toEqual({
      actions: [],
      generating: false,
    });

    // タスク管理スレッド
    const manager = unwrap(
      chats.createChat({ cwd: "/w", taskId: task.id, managesTaskId: task.id }),
    );
    say(manager.id, "user", "イベント");
    say(manager.id, "assistant", "受け取りました");
    expect(unwrap(service.get(manager.id))).toEqual({
      actions: [],
      generating: false,
    });

    // 生成中・承認待ち
    const running = unwrap(chats.createChat({ cwd: "/w", taskId: task.id }));
    say(running.id, "user", "質問");
    say(running.id, "assistant", "回答");
    unwrap(chats.setStatus(running.id, "running"));
    expect(unwrap(service.get(running.id))).toEqual({
      actions: [],
      generating: false,
    });
    unwrap(chats.setStatus(running.id, "awaiting_approval"));
    expect(unwrap(service.get(running.id))).toEqual({
      actions: [],
      generating: false,
    });

    // アーカイブ済みのタスク
    unwrap(chats.setStatus(running.id, "idle"));
    unwrap(tasks.setArchived(task.id, true));
    expect(unwrap(service.get(running.id))).toEqual({
      actions: [],
      generating: false,
    });

    await service.settled();
    expect(prompts).toHaveLength(0);
  });

  test("回答があれば裏で作り、変わらなければ作り直さない。新しい回答かタスク情報の変更で作り直す", async () => {
    const { chats, tasks, service, task, prompts, say, setOutput } = setup(TWO);
    const chat = unwrap(chats.createChat({ cwd: "/w", taskId: task.id }));
    const other = unwrap(chats.createChat({ cwd: "/w", taskId: task.id }));
    say(chat.id, "user", "質問案を作って");
    say(chat.id, "assistant", "10 件作りました");
    say(other.id, "user", "別スレッドの話題");
    say(other.id, "assistant", "別スレッドの回答");

    expect(unwrap(service.get(chat.id))).toEqual({
      actions: [],
      generating: true,
    });
    // 実行中の再取得では二重に作らない
    expect(unwrap(service.get(chat.id)).generating).toBe(true);
    await service.settled();

    const first = unwrap(service.get(chat.id));
    expect(first.generating).toBe(false);
    expect(first.actions.map((a) => a.title)).toEqual([
      "質問案を 5 件に絞る",
      "評価基準を足す",
    ]);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("質問案を作って");
    expect(prompts[0]).not.toContain("別スレッドの話題");

    // 変わっていなければ作り直さない
    expect(unwrap(service.get(chat.id))).toEqual(first);
    expect(prompts).toHaveLength(1);

    // タスク情報（進捗メモ）が変わったら作り直す
    setOutput(
      JSON.stringify({
        actions: [
          { title: "日程候補を送る", prompt: "日程候補の文面を書いて" },
        ],
      }),
    );
    unwrap(tasks.updateProgress(task.id, { progressNote: "質問案は確定" }));
    expect(unwrap(service.get(chat.id))).toEqual({
      actions: first.actions,
      generating: true,
    });
    await service.settled();
    const second = unwrap(service.get(chat.id));
    expect(second.generating).toBe(false);
    expect(second.actions.map((a) => a.title)).toEqual(["日程候補を送る"]);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain("質問案は確定");

    // 新しい回答が終わったら作り直す
    setOutput('{"actions": []}');
    say(chat.id, "user", "日程候補の文面を書いて");
    say(chat.id, "assistant", "文面を書きました");
    expect(unwrap(service.get(chat.id))).toEqual({
      actions: second.actions,
      generating: true,
    });
    await service.settled();
    expect(unwrap(service.get(chat.id))).toEqual({
      actions: [],
      generating: false,
    });
    expect(prompts).toHaveLength(3);
    expect(prompts[2]).toContain("文面を書きました");
  });

  test("生成に失敗しても前の候補を残し、同じ材料では再試行を繰り返さない", async () => {
    const { chats, service, task, prompts, errors, say, setOutput } =
      setup(TWO);
    const chat = unwrap(chats.createChat({ cwd: "/w", taskId: task.id }));
    say(chat.id, "user", "質問案を作って");
    say(chat.id, "assistant", "作りました");
    unwrap(service.get(chat.id));
    await service.settled();
    const before = unwrap(service.get(chat.id)).actions;
    expect(before).toHaveLength(2);

    // 新しい回答のあと、モデル出力が壊れていた場合
    say(chat.id, "user", "もう少し詳しく");
    say(chat.id, "assistant", "詳しく書きました");
    setOutput("読めない出力");
    expect(unwrap(service.get(chat.id))).toEqual({
      actions: before,
      generating: true,
    });
    await service.settled();
    expect(errors).toHaveLength(1);
    // 同じ材料のまま取り直しても、前の候補を残して generating: false を返す（無限再試行しない）
    expect(unwrap(service.get(chat.id))).toEqual({
      actions: before,
      generating: false,
    });
    expect(prompts).toHaveLength(2);

    // 次の回答が終わったら再び作り直せる
    setOutput(new Error("一時的なエラー"));
    say(chat.id, "user", "さらに整理して");
    say(chat.id, "assistant", "整理しました");
    expect(unwrap(service.get(chat.id)).generating).toBe(true);
    await service.settled();
    expect(errors).toHaveLength(2);
    expect(unwrap(service.get(chat.id))).toEqual({
      actions: before,
      generating: false,
    });
  });
});

describe("未所属のスレッドの移動先", () => {
  test("既存タスクを照合して候補を保存し、アーカイブした移動先は候補から外す", async () => {
    const { chats, tasks, service, task, prompts, say, setOutput } = setup(
      '{"matches":[]}',
      true,
    );
    const archived = unwrap(tasks.createTask({ name: "昨年の採用" }));
    unwrap(tasks.setArchived(archived.id, true));
    const chat = unwrap(chats.createChat({ cwd: "/w" }));
    say(chat.id, "user", "採用の一次面接の質問案を作って");
    expect(unwrap(service.get(chat.id)).generating).toBe(false);
    say(chat.id, "assistant", "質問案を作りました。");
    setOutput(
      JSON.stringify({
        matches: [
          { taskId: archived.id, reason: "前年のタスク" },
          { taskId: "unknown", reason: "存在しないタスク" },
          { taskId: task.id, reason: "一次面接の準備を進めているため" },
          { taskId: task.id, reason: "重複した候補" },
        ],
      }),
    );

    expect(unwrap(service.moveSuggestions(chat.id))).toEqual([]);
    expect(prompts).toHaveLength(0);
    expect(unwrap(service.get(chat.id)).generating).toBe(true);
    expect(unwrap(service.get(chat.id)).generating).toBe(true);
    expect(unwrap(service.moveSuggestions(chat.id))).toEqual([]);
    await service.settled();
    const matches = unwrap(service.get(chat.id));
    expect(matches.actions).toMatchObject([
      {
        title: "「採用」に移動",
        moveToTaskId: task.id,
        reason: "一次面接の準備を進めているため",
      },
    ]);
    expect(unwrap(service.moveSuggestions(chat.id))).toEqual([
      { taskId: task.id, reason: "一次面接の準備を進めているため" },
    ]);
    expect(unwrap(service.get(chat.id))).toEqual(matches);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("一次面接の質問案");
    expect(prompts[0]).not.toContain(archived.id);

    unwrap(tasks.setArchived(task.id, true));
    expect(unwrap(service.get(chat.id))).toEqual({
      actions: [],
      generating: false,
    });
  });

  test("未所属のスレッドから作ったタスクはモデルを呼ばず、元の会話からも提案する", async () => {
    const { chats, tasks, service, prompts, say } = setup(
      '{"matches":[]}',
      true,
    );
    const chat = unwrap(chats.createChat({ cwd: "/w" }));
    const branch = unwrap(
      chats.createBranch({
        id: crypto.randomUUID(),
        parent: chat,
        forkMessageId: "m1",
        upToSeq: 0,
        branchTitle: "分岐",
        forkSessionId: "s1",
        forkFromUuid: "u1",
        model: "default",
        effort: null,
        selectBranch: false,
      }),
    );
    say(chat.id, "user", "面接の進め方を相談したい");
    say(chat.id, "assistant", "面接の日程を決めましょう");
    const created = unwrap(
      tasks.createTask({
        name: "一次面接の日程を決める",
        origin: { source: "chat", chatId: branch.id },
      }),
    );

    const result = unwrap(service.get(chat.id));
    expect(result.generating).toBe(false);
    expect(result.actions).toMatchObject([
      {
        moveToTaskId: created.id,
        reason: "このスレッドのやりとりから作成したタスクです。",
      },
    ]);
    expect(unwrap(service.moveSuggestions(chat.id))).toEqual([
      {
        taskId: created.id,
        reason: "このスレッドのやりとりから作成したタスクです。",
      },
    ]);
    expect(unwrap(service.get(chat.id))).toEqual(result);
    expect(prompts).toHaveLength(0);

    unwrap(chats.setGroupTask(chat.groupId, created.id));
    expect(unwrap(service.get(chat.id)).actions).toEqual([]);
    await service.settled();
  });
});

test("所属済みのスレッドでは今のタスクと点数が 0 のタスクを除き、名前の一致を優先する（#686）", () => {
  const { chats, tasks, service, task, prompts, say } = setup();
  const chat = unwrap(chats.createChat({ cwd: "/w", taskId: task.id }));
  const nameMatch = unwrap(tasks.createTask({ name: "一次面接" }));
  const detailMatch = unwrap(
    tasks.createTask({
      name: "今月の準備",
      description: "面接の準備",
    }),
  );
  const archived = unwrap(tasks.createTask({ name: "採用と面接" }));
  unwrap(tasks.setArchived(archived.id, true));
  unwrap(tasks.createTask({ name: "経費精算" }));
  expect(unwrap(service.moveSuggestions(chat.id))).toEqual([]);

  say(chat.id, "user", "採用の一次面接の日程を決めて");
  expect(unwrap(service.moveSuggestions(chat.id))).toEqual([
    { taskId: nameMatch.id },
    { taskId: detailMatch.id },
  ]);
  expect(prompts).toHaveLength(0);
});

describe("スレッドの推奨アクションと環境の指示（#485）", () => {
  test("スレッドの作業ディレクトリの指示をプロンプトに入れる", async () => {
    const {
      chats,
      service,
      task,
      prompts,
      say,
      setEnvironment,
      environmentCalls,
    } = setup(TWO);
    const chat = unwrap(chats.createChat({ cwd: "/w/sub", taskId: task.id }));
    say(chat.id, "user", "ログインして決済画面を見て");
    say(
      chat.id,
      "assistant",
      "ログインが必要です。niboshi さんに頼んでください",
    );
    setEnvironment(
      '<environment>\n<instructions path="AGENTS.md">\n対話するユーザは niboshi\n</instructions>\n</environment>',
    );
    service.get(chat.id);
    await service.settled();
    expect(environmentCalls.at(-1)).toEqual({ taskId: task.id, cwd: "/w/sub" });
    expect(prompts[0]).toContain("対話するユーザは niboshi");
    expect(CHAT_RECOMMENDATION_SYSTEM_PROMPT).toContain(
      "本人を第三者として扱わない",
    );
  });
});

describe("スレッドの推奨アクションの履歴（#508）", () => {
  test("作るたびに会話ごとの履歴に残し、実行を記録する。会話を消すと履歴も消える", async () => {
    const { history, chats, service, task, say, setOutput } = setup(TWO);
    const chat = unwrap(chats.createChat({ cwd: "/w", taskId: task.id }));
    // 回答が無いうちは作らないので、履歴にも足さない
    say(chat.id, "user", "質問案を作って");
    unwrap(service.get(chat.id));
    await service.settled();
    expect(unwrap(history.list({ kind: "chat", chatId: chat.id }))).toEqual([]);

    say(chat.id, "assistant", "10 件作りました");
    unwrap(service.get(chat.id));
    await service.settled();
    const first = unwrap(service.get(chat.id)).actions;
    // 変わらなければ履歴は増えない
    unwrap(service.get(chat.id));
    await service.settled();
    setOutput('{"actions": []}');
    say(chat.id, "user", "5 件に絞って");
    say(chat.id, "assistant", "絞りました");
    unwrap(service.get(chat.id));
    await service.settled();

    const entries = unwrap(history.list({ kind: "chat", chatId: chat.id }));
    expect(entries.map((entry) => entry.actions)).toEqual([first, []]);
    expect(entries[0]).toMatchObject({
      kind: "chat",
      taskId: task.id,
      chatId: chat.id,
    });
    // タスクの推奨アクションの履歴とは分ける
    expect(unwrap(history.list({ kind: "task", taskId: task.id }))).toEqual([]);

    const [action] = first;
    if (action === undefined) throw new Error("候補がありません");
    service.recordRun(action.id, chat.id);
    expect(
      unwrap(history.list({ kind: "chat", chatId: chat.id }))[0]?.runs[
        action.id
      ],
    ).toEqual([{ chatId: chat.id, executedAt: expect.any(Date) }]);

    unwrap(chats.deleteGroup(chat.groupId));
    expect(unwrap(history.list({ kind: "chat", chatId: chat.id }))).toEqual([]);
  });

  test("スレッドの推奨アクション履歴にもモデル ID とプロンプトバージョンを残し、0 件や既存履歴も扱える（#612）", async () => {
    const opened = openDatabase(":memory:");
    if (Result.isFailure(opened)) throw opened.error;
    const { db, sqlite } = opened.value;
    const tasks = createTaskRepository(db);
    const chats = createChatRepository(db);
    const repository = createChatRecommendationRepository(db);
    const history = createRecommendationHistoryRepository(db);
    const task = unwrap(
      tasks.createTask({ name: "採用", directories: ["/w"] }),
    );
    const chat = unwrap(chats.createChat({ cwd: "/w", taskId: task.id }));
    const say = (role: "user" | "assistant", text: string) =>
      unwrap(
        chats.saveMessage(chat.id, {
          id: crypto.randomUUID(),
          role,
          parts: [{ type: "text", text }],
        }),
      );

    sqlite
      .query(
        `INSERT INTO recommendation_history (id, kind, task_id, chat_id, basis, actions, generated_at)
         VALUES (?, 'chat', ?, ?, 'legacy-basis', '[]', ?)`,
      )
      .run("legacy-chat-1", task.id, chat.id, Date.now() - 10_000);

    const serviceV1 = createChatRecommendationService({
      chats,
      tasks,
      repository,
      generate: async () => ({
        text: TWO,
        model: "claude-haiku-4-5-20251001",
      }),
    });
    say("user", "質問案を作って");
    say("assistant", "作りました");
    unwrap(serviceV1.get(chat.id));
    await serviceV1.settled();

    const serviceV2 = createChatRecommendationService({
      chats,
      tasks,
      repository,
      promptVersion: "chat-v2",
      generate: async () => ({
        text: '{"actions": []}',
        model: "claude-sonnet-4-6",
      }),
    });
    say("user", "終わり");
    say("assistant", "了解です");
    unwrap(serviceV2.get(chat.id));
    await serviceV2.settled();

    const entries = unwrap(history.list({ kind: "chat", chatId: chat.id }));
    expect(entries).toHaveLength(3);
    expect(entries[0]).toMatchObject({
      id: "legacy-chat-1",
      model: null,
      promptVersion: null,
    });
    expect(entries[1]).toMatchObject({
      model: "claude-haiku-4-5-20251001",
      promptVersion: CHAT_RECOMMENDATION_PROMPT_VERSION,
    });
    expect(entries[2]).toMatchObject({
      model: "claude-sonnet-4-6",
      promptVersion: "chat-v2",
      actions: [],
    });

    const changed = computeChatRecommendationPromptVersion(
      `${CHAT_RECOMMENDATION_SYSTEM_PROMPT}\n追加ルール`,
      buildChatRecommendationPrompt,
    );
    expect(changed).not.toBe(CHAT_RECOMMENDATION_PROMPT_VERSION);
  });
});

test("最新の回答を優先し、古い本文の中間を省略しながら結論と文字数の上限を保つ", () => {
  const { db, task, chats, say } = setup();
  const chat = unwrap(chats.createChat({ cwd: "/w", taskId: task.id }));
  const read = () =>
    unwrap(createChatRecommendationRepository(db).exchangesOf(chat.id))
      .exchanges;
  for (let i = 0; i < 22; i++)
    say(chat.id, "user", `${i}冒頭${"古".repeat(1100)}末尾`);
  const answer = `${"完了".repeat(850)}結論`;
  say(chat.id, "assistant", answer);
  expect(read().at(-1)?.text).toBe(answer);
  unwrap(
    chats.saveMessage(chat.id, {
      id: crypto.randomUUID(),
      role: "assistant",
      parts: [
        { type: "text", text: `冒頭${"長".repeat(25000)}` },
        { type: "text", text: "最終結論" },
      ],
    }),
  );
  const all = read();
  const last = all.at(-1)?.text ?? "";
  expect(last.startsWith("冒頭")).toBe(true);
  expect(last.endsWith("最終結論")).toBe(true);
  expect(last.length).toBeLessThanOrEqual(20000);
  expect(last).toContain("（monet が省略: 残り ");
  expect(all.reduce((n, x) => n + x.text.length, 0)).toBeLessThanOrEqual(30000);
  const old = all.at(-2)?.text ?? "";
  expect(old.length).toBeLessThanOrEqual(800);
  expect(old.endsWith("結論")).toBe(true);
  const marker = old.match(/（monet が省略: 残り (\d+) 文字）/);
  expect(Number(marker?.[1])).toBe(
    answer.length - old.length + (marker?.[0].length ?? 0),
  );
  expect(CHAT_RECOMMENDATION_SYSTEM_PROMPT).toContain(
    "省略を理由に続きを出す作業を提案しない",
  );
});
