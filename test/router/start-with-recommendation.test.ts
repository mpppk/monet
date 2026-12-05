import { describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";
import { createRecommendationHistoryRepository } from "../../src/db/recommendation-history-repository.ts";
import { router } from "../../src/router.ts";
import { createScriptedQuery } from "../e2e/scripted-query.ts";
import { createTestContext } from "../helpers/context.ts";
import { waitFor } from "../helpers/wait-for.ts";

const ACTIONS = JSON.stringify({
  actions: [
    {
      title: "再現手順を確かめる",
      prompt: "ゆっくり ログイン失敗時の 500 エラーの再現手順を確かめて",
    },
    { title: "原因を調べる", prompt: "500 エラーの原因を調べて" },
  ],
});

/** recommend の出力を差し替えられ、呼ばれたプロンプトを残す。gate を渡すと、出力を返すのを待たせる。 */
const setup = () => {
  const prompts: string[] = [];
  let output: string | Error = ACTIONS;
  let gate: Promise<void> | undefined;
  const ctx = createTestContext({
    query: createScriptedQuery(),
    recommend: async (prompt) => {
      prompts.push(prompt);
      await gate;
      if (output instanceof Error) throw output;
      return output;
    },
  });
  const client = createRouterClient(router, { context: ctx.context });
  return {
    client,
    prompts,
    history: createRecommendationHistoryRepository(ctx.db),
    setOutput: (value: string | Error) => {
      output = value;
    },
    hold: () => {
      let release = () => {};
      gate = new Promise((resolve) => {
        release = resolve;
      });
      return () => {
        gate = undefined;
        release();
      };
    },
  };
};

type Client = ReturnType<typeof setup>["client"];

const threadsOf = async (client: Client, taskId: string) =>
  (await client.chats.list()).filter((chat) => chat.taskId === taskId);

const firstQuestionOf = async (client: Client, chatId: string) => {
  const { messages } = await client.chats.get({ id: chatId });
  const parts = messages[0]?.parts as { type: string; text?: string }[];
  return parts.flatMap((part) => (part.type === "text" ? [part.text] : []));
};

describe("「タスク作成時に作業を開始」でゴールが空なら推奨アクションで始める（#483）", () => {
  test("推奨アクションの 1 件目を最初のメッセージにした新しいスレッドを作り、候補は概要にも同じものを出す", async () => {
    const { client, prompts, history } = setup();
    await client.preferences.setStartGoalOnCreate({ enabled: true });
    const task = await client.tasks.create({
      name: "ログイン失敗時の 500 エラーを直す",
      description: "本番で 1 日 10 件ほど起きている",
      links: [{ url: "https://example.com/issues/42", label: "Issue" }],
      requestId: "r-1",
    });
    const chatId =
      task.goalRun !== null && "chatId" in task.goalRun
        ? task.goalRun.chatId
        : "";
    expect(chatId).not.toBe("");
    expect(task.goalRun).toEqual({
      chatId,
      via: "recommendation",
      actionTitle: "再現手順を確かめる",
    });
    // 名前・説明・関連リンクだけから作る（進捗メモもやりとりも無い）
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("ログイン失敗時の 500 エラーを直す");
    expect(prompts[0]).toContain("本番で 1 日 10 件ほど起きている");
    expect(prompts[0]).toContain("- Issue: https://example.com/issues/42");

    const threads = await threadsOf(client, task.id);
    expect(threads).toHaveLength(1);
    expect(threads[0]?.id).toBe(chatId);
    expect(await firstQuestionOf(client, chatId)).toEqual([
      "ゆっくり ログイン失敗時の 500 エラーの再現手順を確かめて",
    ]);
    // 概要の推奨アクションにも同じ候補を出す。質問を送っただけでは作り直さない
    const shown = await client.tasks.recommendations({ id: task.id });
    expect(shown.actions.map((action) => action.title)).toEqual([
      "再現手順を確かめる",
      "原因を調べる",
    ]);
    expect(shown.generating).toBe(false);
    expect(prompts).toHaveLength(1);
    // 回答の生成が始まっている
    expect((await client.chats.get({ id: chatId })).chat.status).toBe(
      "running",
    );
    await client.chat.stop({ chatId });

    // 作った候補は履歴に残り、自動で実行した 1 件目は送り先のスレッドとともに記録する（#508）
    const listed = history.list({ kind: "task", taskId: task.id });
    const [entry] = listed.type === "Success" ? listed.value : [];
    const [first, second] = shown.actions;
    expect(entry?.actions).toEqual(shown.actions);
    expect(entry?.runs).toEqual({
      [first?.id ?? ""]: [{ chatId, executedAt: expect.any(Date) }],
    });
    // 概要の「実行」・既存のスレッドへの送信も、画面から記録する
    await client.tasks.recordRecommendationRun({
      actionId: second?.id ?? "",
      chatId,
    });
    const recorded = history.list({ kind: "task", taskId: task.id });
    expect(
      recorded.type === "Success" && recorded.value[0]?.runs[second?.id ?? ""],
    ).toEqual([{ chatId, executedAt: expect.any(Date) }]);
  });

  test("推奨アクションを作っている間に送り直しても、タスクもスレッドも 1 つだけ", async () => {
    const { client, prompts, hold } = setup();
    await client.preferences.setStartGoalOnCreate({ enabled: true });
    const release = hold();
    const input = { name: "送り直しの確認", requestId: "r-retry" };
    const first = client.tasks.create(input);
    await waitFor(async () => prompts.length === 1);
    const second = client.tasks.create(input);
    release();
    const [a, b] = await Promise.all([first, second]);
    expect(b.id).toBe(a.id);
    expect(b.goalRun).toEqual(a.goalRun);
    expect(prompts).toHaveLength(1);
    expect(
      (await client.tasks.list()).filter((t) => t.name === input.name),
    ).toHaveLength(1);
    expect(await threadsOf(client, a.id)).toHaveLength(1);
  });

  test("候補が無い・作れないときは、タスクを残して理由を返す", async () => {
    const { client, setOutput } = setup();
    await client.preferences.setStartGoalOnCreate({ enabled: true });

    setOutput('{"actions": []}');
    const empty = await client.tasks.create({ name: "候補なし" });
    expect(empty.goalRun).toEqual({
      error: expect.stringContaining("推奨アクションの候補がありませんでした"),
      via: "recommendation",
    });
    expect(await threadsOf(client, empty.id)).toHaveLength(0);

    setOutput(new Error("rate limited"));
    const failed = await client.tasks.create({ name: "生成に失敗" });
    expect(failed.goalRun).toEqual({
      error: expect.stringContaining("rate limited"),
      via: "recommendation",
    });
    expect(await threadsOf(client, failed.id)).toHaveLength(0);
    expect((await client.tasks.list()).map((task) => task.name).sort()).toEqual(
      ["候補なし", "生成に失敗"],
    );
  });

  test("ゴールがあればゴールの実行を始め、設定がオフならどちらも始めない", async () => {
    const { client, prompts } = setup();
    const off = await client.tasks.create({ name: "オフ" });
    expect(off.goalRun).toBeNull();
    const offWithGoal = await client.tasks.create({
      name: "オフでゴールあり",
      nextAction: "テストが通る",
    });
    expect(offWithGoal.goalRun).toBeNull();

    await client.preferences.setStartGoalOnCreate({ enabled: true });
    const withGoal = await client.tasks.create({
      name: "ゴールあり",
      nextAction: "テストが通る",
    });
    const chatId =
      withGoal.goalRun !== null && "chatId" in withGoal.goalRun
        ? withGoal.goalRun.chatId
        : "";
    expect(withGoal.goalRun).toEqual({ chatId, via: "goal" });
    expect(await firstQuestionOf(client, chatId)).toEqual([
      "/goal テストが通る",
    ]);
    // 推奨アクションは使わない
    expect(prompts).toHaveLength(0);
  });
});
