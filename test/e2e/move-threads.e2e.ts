import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { RouterClient } from "@orpc/server";
import type { Router } from "../../src/router.ts";
import { pathForChat, pathForTask } from "../../src/web/lib/route.ts";
import { expect, test } from "./fixtures.ts";

test("未所属のスレッドを探して承認し、まとめてタスクへ移す（#678）", async ({
  page,
  baseURL,
}) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  const task = await api.tasks.create({ name: "本番リリース" });
  const start = async (text: string) => {
    const chat = await api.chats.create({});
    await page.goto(`${pathForChat(chat.id)}#token=e2e-token`);
    const main = page.getByRole("region", { name: "メインのチャット" });
    const input = main.getByRole("textbox", {
      name: "メッセージ",
      exact: true,
    });
    await main.getByTestId("open-composer").or(input).first().waitFor();
    if (!(await input.isVisible()))
      await main.getByTestId("open-composer").click();
    await input.fill(text);
    await input.press("Enter");
    await expect(main.getByText(`了解: ${text}`)).toBeVisible();
    return chat.id;
  };
  const first = await start("公開準備のチェックリスト");
  const second = await start("切り戻し手順も公開準備に含める");
  const caller = await api.chats.create({});
  await page.goto(`${pathForChat(caller.id)}#token=e2e-token`);
  const tree = page.getByRole("navigation", { name: "スレッド一覧" });
  const unassigned = tree.locator("li[data-unassigned]");
  const target = tree.locator(`li[data-task-id="${task.id}"]`);
  const names = ["公開準備のチェックリスト", "切り戻し手順も公開準備に含める"];
  for (const name of names) await expect(unassigned).toContainText(name);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const opener = main.getByTestId("open-composer");
  if (await opener.isVisible()) await opener.click();
  const message = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await message.fill(
    "ツールでスレッドを一括で移す「本番リリース」 検索語「公開準備」",
  );
  await message.press("Enter");
  const approval = main.getByRole("region", { name: "ツール実行の承認" });
  await expect(approval).toContainText("移すスレッド");
  for (const name of names) await expect(approval).toContainText(name);
  await expect(approval).toContainText(
    "移動先: タスク「本番リリース」（環境: 本番リリース）",
  );
  await approval.getByRole("button", { name: "許可", exact: true }).click();
  await expect(
    main.getByText("スレッドを「本番リリース」に移しました。"),
  ).toBeVisible();
  for (const name of names) {
    await expect(target).toContainText(name);
    await expect(unassigned).not.toContainText(name);
  }
  const listed = await api.chats.list();
  expect(listed.find((chat) => chat.id === caller.id)?.taskId).toBeNull();
  for (const id of [first, second]) {
    expect(listed.find((chat) => chat.id === id)?.taskId).toBe(task.id);
  }
  const row = target.locator(":scope > div.group");
  await row.hover();
  await row
    .getByRole("button", { name: "「本番リリース」の概要を開く" })
    .click();
  await expect(page).toHaveURL(new RegExp(pathForTask(task.id)));
  for (const name of names)
    await expect(page.getByRole("main")).toContainText(name);
});
