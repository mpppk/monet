import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { RouterClient } from "@orpc/server";
import type { Router } from "../../src/router.ts";
import { pathForChat, pathForTask } from "../../src/web/lib/route.ts";
import { expect, test } from "./fixtures.ts";

test("タスクのタイトルを今の作業に合わせて更新し、手動変更を優先する（#684）", async ({
  page,
  baseURL,
}) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  const task = await api.tasks.create({ name: "公開準備" });
  const other = await api.tasks.create({ name: "別のタスク" });
  const errorTask = await api.tasks.create({ name: "タイトル生成の失敗" });
  const chat = await api.chats.create({ taskId: task.id });
  await api.tasks.updateProgress({
    id: task.id,
    progressNote: "切り戻し手順",
  });
  await page.goto(`${pathForTask(task.id)}#token=e2e-token`);
  const main = page.getByRole("main");
  const header = main.locator("header").first();
  const nav = page.getByRole("navigation", { name: "スレッド一覧" });
  const row = (id: string) =>
    nav.locator(`li[data-task-id="${id}"] > div.group`);
  const openOverview = async (id: string, name: string) => {
    const taskRow = row(id);
    await taskRow.hover();
    await taskRow
      .getByRole("button", { name: `「${name}」の概要を開く` })
      .click();
  };
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  const search = palette.getByRole("combobox", { name: "コマンドを検索" });
  const command = palette.getByRole("option", {
    name: /^タスクのタイトルをAIで更新/,
  });
  const findCommand = async () => {
    await page.keyboard.press("ControlOrMeta+K");
    await search.fill("タスクのタイトル");
    await expect(command).toBeVisible();
  };
  const start = async () => {
    await findCommand();
    await command.click();
    await expect(header.getByRole("status")).toHaveText(
      "タスクのタイトルを生成中…",
    );
  };
  await expect(main.getByRole("heading", { name: "公開準備" })).toBeVisible();
  await start();
  await findCommand();
  await expect(command).toHaveAttribute("aria-disabled", "true");
  await expect(api.tasks.generateTitle({ id: task.id })).rejects.toMatchObject({
    code: "CONFLICT",
  });
  await search.press("Escape");
  await openOverview(other.id, other.name);
  await expect(header).toContainText(other.name);
  await expect(header.getByRole("status")).toHaveCount(0);
  await expect(
    row(task.id).getByText("切り戻し手順の最終確認", { exact: true }),
  ).toBeVisible();
  await openOverview(task.id, "切り戻し手順の最終確認");
  await expect(header).toContainText("切り戻し手順の最終確認");
  await expect(
    main.getByRole("heading", { name: "切り戻し手順の最終確認" }),
  ).toBeVisible();

  await api.tasks.updateProgress({ id: task.id, progressNote: "リリース手順" });
  await page.goto(pathForChat(chat.id));
  await expect(
    row(task.id).getByText("切り戻し手順の最終確認", { exact: true }),
  ).toBeVisible();
  await start();
  await expect(
    row(task.id).getByText("リリース手順の最終確認", { exact: true }),
  ).toBeVisible();
  await expect(
    header.getByRole("button", {
      name: "「リリース手順の最終確認」のタスク概要を開く",
    }),
  ).toBeVisible();

  await api.tasks.updateProgress({ id: task.id, progressNote: "監視手順" });
  await start();
  await api.tasks.rename({ id: task.id, name: "手動で決めた作業名" });
  await expect(header.getByRole("status")).toHaveCount(0);
  await expect(
    row(task.id).getByText("手動で決めた作業名", { exact: true }),
  ).toBeVisible();

  await page.goto(pathForTask(errorTask.id));
  await expect(
    main.getByRole("heading", { name: errorTask.name }),
  ).toBeVisible();
  await start();
  await expect(header.getByRole("alert")).toContainText(
    "タイトルを生成できませんでした",
  );
  await expect(header).toContainText(errorTask.name);
});
