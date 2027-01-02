import { randomUUID } from "node:crypto";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { RouterClient } from "@orpc/server";
import type { Router } from "../../src/router.ts";
import { pathForChat, pathForTask } from "../../src/web/lib/route.ts";
import { expect, type Page, test } from "./fixtures.ts";

const SCREENSHOTS = process.env.MONET_TASK_THREADS_SCREENSHOT_DIR;

const clientOf = (baseURL: string | undefined): RouterClient<Router> =>
  createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );

/** サイドバーのタスクの行と、その中の操作。 */
const taskIn = (page: Page, name: string) => {
  const nav = page.getByRole("navigation", { name: "スレッド一覧" });
  const toggle = nav.getByRole("button", {
    name: `「${name}」のスレッド一覧`,
    exact: true,
  });
  const row = nav
    .getByRole("listitem")
    .filter({
      has: page.getByRole("button", {
        name: `「${name}」の概要を開く`,
        exact: true,
        includeHidden: true,
      }),
    })
    .last();
  return {
    row,
    toggle,
    threads: row.getByRole("listitem"),
    more: row.getByRole("button", {
      name: `「${name}」のスレッドをもっと見る`,
      exact: true,
    }),
  };
};

test("タスクのスレッド一覧は 5 件ずつ、タスクごとに独立して増やせる", async ({
  page,
  baseURL,
}) => {
  const api = clientOf(baseURL);
  const suffix = randomUUID().slice(0, 8);
  const nameOf = (count: number) => `件数確認${count}件-${suffix}`;
  const firstTask = await api.tasks.create({ name: nameOf(0) });
  const chatIds: string[] = [];
  for (const count of [5, 6, 12]) {
    const task = await api.tasks.create({ name: nameOf(count) });
    for (let i = 1; i <= count; i++) {
      const chat = await api.chats.create({ taskId: task.id });
      await api.chats.rename({ id: chat.id, title: `作業${count}-${i}番` });
      if (count === 12) chatIds.push(chat.id);
    }
  }
  await page.goto(`${pathForTask(firstTask.id)}#token=e2e-token`);

  const zero = taskIn(page, nameOf(0));
  await expect(zero.row).toBeVisible();
  await expect(zero.toggle).toHaveCount(0);
  await expect(zero.more).toHaveCount(0);

  const five = taskIn(page, nameOf(5));
  await five.toggle.click();
  await expect(five.threads).toHaveCount(5);
  await expect(five.more).toHaveCount(0);

  const six = taskIn(page, nameOf(6));
  await six.toggle.click();
  await expect(six.threads).toHaveCount(5);
  await expect(six.more).toHaveText("もっと見る");

  const twelve = taskIn(page, nameOf(12));
  await twelve.toggle.click();
  await expect(twelve.threads).toHaveCount(5);
  const initial = await twelve.threads.allTextContents();
  if (SCREENSHOTS)
    await page.screenshot({ path: `${SCREENSHOTS}/initial.png` });
  await twelve.more.click();
  await expect(twelve.threads).toHaveCount(10);
  // 増やしても先頭の並びは変わらず、ほかのタスクの件数にも影響しない
  expect((await twelve.threads.allTextContents()).slice(0, 5)).toEqual(initial);
  await expect(six.threads).toHaveCount(5);
  await twelve.more.click();
  await expect(twelve.threads).toHaveCount(12);
  await expect(twelve.more).toHaveCount(0);
  await expect(six.more).toBeVisible();
  if (SCREENSHOTS) await page.screenshot({ path: `${SCREENSHOTS}/all.png` });

  // 追加した行を開いても件数は戻らず、選択中と分かる
  const last = twelve.threads.last();
  const title = (await last.textContent())?.match(/作業12-(\d+)番/);
  const lastId = chatIds[Number(title?.[1]) - 1];
  if (lastId === undefined) throw new Error("最後の行の会話が分かりません");
  await last.getByText(/作業12-/).click();
  await expect(page).toHaveURL(`${baseURL}${pathForChat(lastId)}`);
  await expect(twelve.threads).toHaveCount(12);
  await expect(last.locator('[aria-current="page"]')).toHaveCount(1);

  // 6 件のタスクは残りの 1 件を足す
  await six.more.click();
  await expect(six.threads).toHaveCount(6);
  await expect(six.more).toHaveCount(0);

  // 閉じて開くと最初の件数に戻る。選択中のスレッドは範囲の外でも 5 件の中に出す
  await twelve.toggle.click();
  await expect(twelve.threads).toHaveCount(0);
  await twelve.toggle.click();
  await expect(twelve.threads).toHaveCount(5);
  await expect(last.locator('[aria-current="page"]')).toHaveCount(1);
  await expect(last).toContainText(title?.[0] ?? "");
  await expect(six.threads).toHaveCount(6);
  if (SCREENSHOTS)
    await page.screenshot({ path: `${SCREENSHOTS}/selected.png` });
  await twelve.more.click();
  await expect(twelve.threads).toHaveCount(10);
});

test("「もっと見る」の前に隠れた未読はタスクの行に出し、追加した行にも出す", async ({
  page,
  baseURL,
}) => {
  const api = clientOf(baseURL);
  const name = `未読確認-${randomUUID().slice(0, 8)}`;
  const task = await api.tasks.create({ name });
  const { chatId } = await api.chats.start({
    taskId: task.id,
    chatId: randomUUID(),
    message: {
      id: randomUUID(),
      role: "user",
      parts: [{ type: "text", text: "未読のまま残す" }],
    },
  });
  await expect
    .poll(async () => {
      const chat = (await api.chats.list()).find((row) => row.id === chatId);
      return chat?.status === "idle" && chat.hasSession;
    })
    .toBe(true);
  // 新しいスレッドを足して、未読のスレッドを 6 件目にする
  await new Promise((resolve) => setTimeout(resolve, 1100));
  for (let i = 1; i <= 5; i++) {
    const chat = await api.chats.create({ taskId: task.id });
    await api.chats.rename({ id: chat.id, title: `新しい作業${i}` });
  }
  await page.goto(`${pathForTask(task.id)}#token=e2e-token`);
  const target = taskIn(page, name);
  await target.toggle.click();
  await expect(target.threads).toHaveCount(5);
  const dot = target.row.getByRole("img", { name: /新しい回答/ });
  await expect(dot).toHaveCount(1);
  await target.more.click();
  await expect(target.threads).toHaveCount(6);
  await expect(
    target.threads.last().getByRole("img", { name: /新しい回答/ }),
  ).toHaveCount(1);
  await target.threads.last().getByRole("button").first().click();
  await expect(page).toHaveURL(`${baseURL}${pathForChat(chatId)}`);
  await expect(dot).toHaveCount(0);
});

test("「もっと見る」の前に隠れた生成中のスレッドは、タスクの行に生成中を出す", async ({
  page,
  baseURL,
}) => {
  const api = clientOf(baseURL);
  const name = `生成中確認-${randomUUID().slice(0, 8)}`;
  const task = await api.tasks.create({ name });
  const older = await api.chats.create({ taskId: task.id });
  await api.chats.rename({ id: older.id, title: "先に作った作業" });
  await page.goto(`${pathForTask(task.id)}#token=e2e-token`);
  const target = taskIn(page, name);
  await expect(target.toggle).toBeVisible();
  const { chatId } = await api.chats.start({
    taskId: task.id,
    chatId: randomUUID(),
    message: {
      id: randomUUID(),
      role: "user",
      parts: [{ type: "text", text: "ゆっくり数えて" }],
    },
  });
  for (let i = 1; i <= 5; i++) {
    const chat = await api.chats.create({ taskId: task.id });
    await api.chats.rename({ id: chat.id, title: `作業${i}` });
  }
  if ((await target.toggle.getAttribute("aria-expanded")) === "false")
    await target.toggle.click();
  await expect(target.threads).toHaveCount(5);
  const running = target.row.getByLabel("生成中", { exact: true });
  const inThreads = target.threads.getByLabel("生成中", { exact: true });
  await expect(running).toHaveCount(1);
  await expect(inThreads).toHaveCount(0);
  await target.more.click();
  await expect(inThreads).toHaveCount(1);
  await expect(running).toHaveCount(1);
  await api.chat.stop({ chatId });
});

test("クラウドスレッドも同じ一覧の続きとして 5 件ずつ出す", async ({
  page,
  baseURL,
}) => {
  const api = clientOf(baseURL);
  const suffix = randomUUID().slice(0, 8);
  const name = `クラウド混在-${suffix}`;
  const env = await api.environments.create({ name, directories: ["/tmp"] });
  const task = await api.tasks.create({ name, environmentId: env.id });
  for (let i = 1; i <= 4; i++) {
    const chat = await api.chats.create({ taskId: task.id });
    await api.chats.rename({ id: chat.id, title: `作業${i}` });
  }
  for (let i = 1; i <= 3; i++) {
    await api.cloudThreads.register({
      environmentId: env.id,
      taskId: task.id,
      session: `session_limit_${suffix}_${i}`,
      title: `クラウド${i}`,
    });
  }
  await page.goto(`${pathForTask(task.id)}#token=e2e-token`);
  const target = taskIn(page, name);
  const cloud = target.row.getByRole("button", { name: /^クラウドスレッド: / });
  await target.toggle.click();
  await expect(target.threads).toHaveCount(5);
  await expect(cloud).toHaveCount(1);
  await target.more.click();
  await expect(target.threads).toHaveCount(7);
  await expect(cloud).toHaveCount(3);
  await expect(target.more).toHaveCount(0);
});
