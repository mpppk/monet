import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { RouterClient } from "@orpc/server";
import type { Page } from "@playwright/test";
import type { Router } from "../../src/router.ts";
import { expect, test } from "./fixtures.ts";

const searchPalette = async (page: Page, query: string) => {
  const mac = await page.evaluate(() =>
    /Mac|iPhone|iPad/.test(navigator.platform),
  );
  await page.keyboard.press(mac ? "Meta+K" : "Control+K");
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  await palette.getByRole("combobox", { name: "コマンドを検索" }).fill(query);
  return palette.getByRole("option");
};

test("既存クラウドスレッドを登録・送信し、受付記録を再表示する", async ({
  page,
  baseURL,
}) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  const env = await api.environments.create({
    name: "Cloud test",
    directories: ["/tmp"],
  });
  await page.goto(`${baseURL}/#token=e2e-token`);
  // DOMが操作可能になってから開く。
  await expect(
    page.getByRole("button", { name: "設定", exact: true }),
  ).toBeVisible();
  // 設定メニューには出さず、コマンドパレットから開く。
  await page.getByRole("button", { name: "設定", exact: true }).click();
  await expect(page.getByRole("menuitem")).toHaveText([
    "環境一覧",
    "一般",
    "モバイルアクセス",
    "ルーティン",
    "タグ",
    "使用量",
    "推奨アクションのフィードバック",
  ]);
  await page.keyboard.press("Escape");
  const options = await searchPalette(page, "クラウドスレッド");
  await expect(options).toHaveText([
    "Claudeのクラウドスレッドを開く・登録する",
  ]);
  await options.first().click();
  const dialog = page.getByRole("dialog", { name: "クラウドスレッド" });
  await dialog.getByLabel("所属環境").selectOption(env.id);
  await dialog
    .getByLabel("クラウドセッションURLまたはID")
    .fill("https://claude.ai/code/cse_fixture");
  await dialog.getByLabel("スレッド名（任意）").fill("既存セッション");
  await dialog.getByRole("button", { name: "登録", exact: true }).click();
  await expect(
    dialog.getByRole("link", { name: "ブラウザで開く" }),
  ).toHaveAttribute("href", "https://claude.ai/code/cse_fixture");
  await dialog.getByLabel("クラウドへの質問").fill("続けて確認");
  await dialog.getByRole("button", { name: "クラウドへ送信" }).click();
  await expect(
    dialog.getByText("送信受付済み（回答の完了は未確認）"),
  ).toBeVisible();
  await expect(
    dialog.getByRole("link", { name: "Claude Desktopで開く" }),
  ).toHaveAttribute("href", "claude://claude.ai/code/session_fixture");
  await expect(
    dialog.getByRole("link", { name: "ブラウザで開く" }),
  ).toHaveAttribute("href", "https://claude.ai/code/session_fixture");
  await dialog.getByLabel("クラウドへの質問").fill("fixture failure");
  await dialog.getByRole("button", { name: "クラウドへ送信" }).click();
  await expect(dialog.getByText("送信失敗", { exact: true })).toBeVisible();
  await expect(dialog.getByText(/終了コード7/)).toBeVisible();
  await page.reload();
  const unassigned = page.getByRole("button", {
    name: "未所属のスレッド",
    exact: true,
  });
  await expect(unassigned).toBeVisible();
  if ((await unassigned.getAttribute("aria-expanded")) === "false")
    await unassigned.click();
  await page
    .getByRole("button", {
      name: "クラウドスレッド: 既存セッション",
      exact: true,
    })
    .click();
  await expect(dialog.getByText("続けて確認", { exact: true })).toBeVisible();
  await expect(
    dialog.getByText("送信受付済み（回答の完了は未確認）"),
  ).toBeVisible();
});

test("タスクのクラウドスレッド一覧は別タスクとローカル会話から独立する", async ({
  page,
  baseURL,
}) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  const env = await api.environments.create({
    name: "Task cloud environment",
    directories: ["/tmp"],
  });
  const task = await api.tasks.create({
    name: "Cloud task A",
    environmentId: env.id,
  });
  const other = await api.tasks.create({
    name: "Cloud task B",
    environmentId: env.id,
  });
  const baseline = await api.chats.list();
  await page.goto(`/t/${task.id}#token=e2e-token`);
  const section = page.getByRole("region", {
    name: "タスクのクラウドスレッド",
  });
  await section.getByRole("button", { name: "登録・管理" }).click();
  const dialog = page.getByRole("dialog", { name: "クラウドスレッド" });
  await expect(dialog.getByLabel("所属環境")).toBeDisabled();
  await dialog
    .getByLabel("クラウドセッションURLまたはID")
    .fill("session_task_fixture");
  await dialog.getByLabel("スレッド名（任意）").fill("タスク内クラウド");
  await dialog.getByRole("button", { name: "登録", exact: true }).click();
  await expect(
    dialog.getByRole("link", { name: "Claude Desktopで開く" }),
  ).toHaveAttribute("href", "claude://claude.ai/code/session_task_fixture");
  await dialog.getByLabel("クラウドへの質問").fill("タスクの続き");
  await dialog.getByRole("button", { name: "クラウドへ送信" }).click();
  await expect(
    dialog.getByText("送信受付済み（回答の完了は未確認）"),
  ).toBeVisible();
  if (process.env.CLOUD_THREAD_SCREENSHOT)
    await page.screenshot({ path: process.env.CLOUD_THREAD_SCREENSHOT });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  const toggle = page.getByRole("button", {
    name: `「${task.name}」のスレッド一覧`,
  });
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute("aria-expanded")) === "false")
    await toggle.click();
  await page
    .getByRole("button", {
      name: "クラウドスレッド: タスク内クラウド",
      exact: true,
    })
    .click();
  await expect(dialog.getByText("タスクの続き", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await section.getByRole("button", { name: /タスク内クラウド/ }).click();
  await expect(dialog.getByText("タスクの続き", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  const scope = { environmentId: env.id, taskId: task.id };
  const records = await api.cloudThreads.list(scope);
  expect(records).toHaveLength(1);
  const row = records[0];
  if (!row) throw new Error("Missing registration");
  await expect(
    api.cloudThreads.get({
      environmentId: env.id,
      taskId: other.id,
      id: row.id,
    }),
  ).rejects.toThrow();
  expect(
    await api.cloudThreads.list({ environmentId: env.id, taskId: null }),
  ).toEqual([]);
  const summary = (await api.cloudThreads.index()).find(
    (item) => item.id === row.id,
  );
  expect(summary).toBeDefined();
  expect(Object.keys(summary ?? {}).sort()).toEqual([
    "environmentId",
    "id",
    "taskId",
    "title",
    "updatedAt",
  ]);
  expect(await api.chats.list()).toEqual(baseline);
  await page.goto(`/t/${other.id}`);
  await expect(
    section.getByText("登録済みスレッドはありません。"),
  ).toBeVisible();
  await expect(
    section.getByRole("button", { name: /タスク内クラウド/ }),
  ).toHaveCount(0);
});

test("タスク削除で同名の未所属クラウドスレッドがあっても履歴を引き継ぎ、個別に開ける", async ({
  page,
  baseURL,
}) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  const env = await api.environments.create({
    name: "Cloud detach",
    directories: ["/tmp"],
  });
  const task = await api.tasks.create({
    name: "削除対象タスク",
    environmentId: env.id,
  });
  const loose = { environmentId: env.id, taskId: null };
  const scoped = { environmentId: env.id, taskId: task.id };
  const existing = await api.cloudThreads.register({
    ...loose,
    session: "session_detach",
    title: "同名クラウド",
  });
  const removing = await api.cloudThreads.register({
    ...scoped,
    session: "session_detach",
    title: "同名クラウド",
  });
  await api.cloudThreads.send({
    ...scoped,
    id: removing.id,
    requestId: crypto.randomUUID(),
    question: "引き継ぐ質問",
  });
  await api.cloudThreads.send({
    ...loose,
    id: existing.id,
    requestId: crypto.randomUUID(),
    question: "先にあった質問",
  });
  await page.goto(`/t/${task.id}#token=e2e-token`);
  const taskRow = page.locator(`[data-task-id="${task.id}"]`);
  await taskRow.hover();
  await taskRow
    .getByRole("button", { name: `「${task.name}」のメニュー`, exact: true })
    .click();
  await page.getByText("タスクを削除", { exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "タスクを削除しますか？" });
  await confirm.getByRole("button", { name: "削除", exact: true }).click();
  await expect(confirm).toBeHidden();
  const group = page.getByRole("button", {
    name: "未所属のスレッド",
    exact: true,
  });
  if ((await group.getAttribute("aria-expanded")) === "false")
    await group.click();
  const oldName = `クラウドスレッド: 同名クラウド（登録ID: ${existing.id.slice(0, 8)}）`;
  const detachedName = `クラウドスレッド: 同名クラウド（登録ID: ${removing.id.slice(0, 8)}）`;
  await expect(
    page.getByRole("button", { name: oldName, exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: detachedName, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "クラウドスレッド" });
  await expect(dialog.getByText("引き継ぐ質問", { exact: true })).toBeVisible();
  await expect(dialog.getByText("先にあった質問", { exact: true })).toHaveCount(
    0,
  );
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: oldName, exact: true }).click();
  await expect(
    dialog.getByText("先にあった質問", { exact: true }),
  ).toBeVisible();
  await expect(dialog.getByText("引き継ぐ質問", { exact: true })).toHaveCount(
    0,
  );
});

test("タスクを開いているとき、パレットからタスクと未所属のクラウドスレッドを開き分けられる", async ({
  page,
  baseURL,
}) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  const env = await api.environments.create({
    name: "Cloud palette",
    directories: ["/tmp"],
  });
  const task = await api.tasks.create({
    name: "パレット確認タスク",
    environmentId: env.id,
  });
  await page.goto(`/t/${task.id}#token=e2e-token`);
  await expect(
    page.getByRole("region", { name: "タスクのクラウドスレッド" }),
  ).toBeVisible();
  const dialog = page.getByRole("dialog", { name: "クラウドスレッド" });
  const options = await searchPalette(page, "クラウドスレッド");
  await expect(options).toHaveText([
    `Claudeのクラウドスレッドを開く・登録する タスク: ${task.name}`,
    "Claudeのクラウドスレッドを開く・登録する 未所属",
  ]);
  await options.first().click();
  await expect(dialog.getByText(`所属タスク: ${task.name}`)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  await searchPalette(page, "クラウドスレッド");
  await options.nth(1).click();
  await expect(dialog.getByLabel("所属環境")).toBeEnabled();
  await expect(dialog.getByText(/所属タスク:/)).toHaveCount(0);
  await dialog.getByLabel("所属環境").selectOption(env.id);
  await dialog
    .getByLabel("クラウドセッションURLまたはID")
    .fill("session_palette_fixture");
  await dialog.getByRole("button", { name: "登録", exact: true }).click();
  await expect(
    dialog.getByRole("link", { name: "ブラウザで開く" }),
  ).toBeVisible();
  expect(
    await api.cloudThreads.list({ environmentId: env.id, taskId: null }),
  ).toHaveLength(1);
  expect(
    await api.cloudThreads.list({ environmentId: env.id, taskId: task.id }),
  ).toEqual([]);

  // ダイアログを開いたまま切り替えても、前の対象の選択・環境を残さない
  await searchPalette(page, "クラウドスレッド");
  await options.first().click();
  await expect(dialog.getByText(`所属タスク: ${task.name}`)).toBeVisible();
  await expect(dialog.getByLabel("所属環境")).toHaveValue(env.id);
  await expect(
    dialog.getByRole("link", { name: "ブラウザで開く" }),
  ).toHaveCount(0);
  await searchPalette(page, "クラウドスレッド");
  await options.nth(1).click();
  await expect(dialog.getByText(/所属タスク:/)).toHaveCount(0);
  await expect(dialog.getByLabel("所属環境")).toBeEnabled();
  await expect(dialog.getByLabel("所属環境")).toHaveValue("");
});
