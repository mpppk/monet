import { expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";
import { router } from "../../src/router.ts";
import { createScriptedQuery } from "../e2e/scripted-query.ts";
import { createTestContext } from "../helpers/context.ts";

const PAGE_URL = "https://slack.example.com/archives/C1/p1";

const setup = () => {
  const ctx = createTestContext({
    query: createScriptedQuery(),
    draftTask: async (prompt) =>
      prompt.includes("500 エラー")
        ? JSON.stringify({
            title: "ログイン失敗時の 500 エラーを直す",
            description: "依頼の内容",
            goal: "エラーメッセージが出る",
            links: [
              { url: "https://example.com/issues/42", label: "再現手順" },
            ],
            environmentId:
              /<environment id="([^"]+)" name="ログイン/.exec(prompt)?.[1] ??
              null,
          })
        : '{"title": ""}',
    fetchPage: async (url) =>
      url === PAGE_URL ? { text: "500 エラーになります" } : undefined,
  });
  return {
    ...ctx,
    client: createRouterClient(router, { context: ctx.context }),
  };
};

test("URL から下書きを作る。読めなければ理由を返す（#402）", async () => {
  const { client } = setup();
  const environment = await client.environments.create({
    name: "ログイン基盤",
    directories: [process.cwd()],
  });
  const ok = await client.tasks.draftFromUrl({ url: PAGE_URL });
  expect(ok.draft).toEqual({
    title: "ログイン失敗時の 500 エラーを直す",
    description: "依頼の内容",
    goal: "エラーメッセージが出る",
    links: [
      { url: PAGE_URL, label: null },
      { url: "https://example.com/issues/42", label: "再現手順" },
    ],
    environmentId: environment.id,
  });
  const ng = await client.tasks.draftFromUrl({
    url: "https://private.example.com/x",
  });
  expect(ng.draft).toBeNull();
  expect(ng.reason).toContain("読み取れませんでした");
});

test("説明・ゴール・関連リンク付きで作る。設定がオンならゴールの実行を 1 回だけ始める（#402）", async () => {
  const { client } = setup();
  const input = {
    name: "ログイン失敗時の 500 エラーを直す",
    description: "依頼の内容",
    nextAction: "テストがすべて通る",
    links: [
      { url: PAGE_URL, label: null },
      { url: "https://example.com/issues/42", label: "再現手順" },
    ],
  };

  // 設定がオフなら、タスクだけを作る
  const off = await client.tasks.create({ ...input, requestId: "r-off" });
  expect(off).toMatchObject({
    description: "依頼の内容",
    nextAction: "テストがすべて通る",
    goalRun: null,
  });
  expect(
    (await client.links.list({ taskId: off.id })).map((link) => link.url),
  ).toEqual([PAGE_URL, "https://example.com/issues/42"]);

  // オンでゴールがあれば始める。同じ requestId で送り直しても、作り直さず同じ結果を返す
  expect(await client.preferences.startGoalOnCreate()).toBe(false);
  await client.preferences.setStartGoalOnCreate({ enabled: true });
  const on = await client.tasks.create({ ...input, requestId: "r-on" });
  expect(on.goalRun).toMatchObject({ chatId: expect.any(String) });
  const retried = await client.tasks.create({ ...input, requestId: "r-on" });
  expect(retried.id).toBe(on.id);
  expect(retried.goalRun).toEqual(on.goalRun);
  const tasks = await client.tasks.list();
  expect(tasks.filter((task) => task.name === input.name)).toHaveLength(2);
  const runThreads = (await client.chats.list()).filter(
    (chat) => chat.taskId === on.id,
  );
  expect(runThreads).toHaveLength(1);

  // ゴールが空ならタスクだけを作る
  const noGoal = await client.tasks.create({ name: "ゴールなし" });
  expect(noGoal.goalRun).toBeNull();
});
