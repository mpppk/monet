import { describe, expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { createChatRepository } from "../../src/db/chat-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import { createRecommendationHistoryRepository } from "../../src/db/recommendation-history-repository.ts";
import { createTaskRepository } from "../../src/db/task-repository.ts";
import {
  buildChatRecommendationPrompt,
  CHAT_RECOMMENDATION_SYSTEM_PROMPT,
  createChatRecommendationRepository,
  createChatRecommendationService,
} from "../../src/task/chat-recommendations.ts";

const unwrap = <T>(result: Result.Result<T, unknown>): T => {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
};

const setup = (output = '{"actions": []}') => {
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
  const service = createChatRecommendationService({
    chats,
    tasks,
    repository: createChatRecommendationRepository(db),
    generate: async (prompt) => {
      prompts.push(prompt);
      if (next instanceof Error) throw next;
      return next;
    },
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
        nextAction: "質問案を確定する",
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
    expect(prompt).toContain("質問案を確定する");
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
});
