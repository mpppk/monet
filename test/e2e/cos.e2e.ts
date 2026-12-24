import { expect, test } from "./fixtures.ts";

test("環境ごとにCoSを開き、別ウィンドウとコマンドパレットから同じ会話に戻る（#1134）", async ({
  page,
  context,
}) => {
  const token = "e2e-token";
  const name = `CoS確認${crypto.randomUUID().slice(0, 6)}`;
  const result = await page.request.post("/orpc/environments/create", {
    headers: { Authorization: `Bearer ${token}` },
    data: { json: { name, directories: [process.cwd()] } },
  });
  expect(result.ok(), await result.text()).toBe(true);
  const second = await context.newPage();
  await Promise.all(
    [page, second].map(async (p) => {
      await p.goto(`/#token=${token}`);
      const env = p.getByRole("button", { name, exact: true });
      await expect(env).toBeVisible();
      if ((await env.getAttribute("aria-expanded")) === "false")
        await env.click();
      await p
        .getByRole("button", { name: `環境「${name}」のCoSを開く` })
        .click();
      await expect(p).toHaveURL(/\/c\/cos-/);
    }),
  );
  await expect(second).toHaveURL(page.url());
  const url = page.url();
  await page.goto("/tasks");
  await expect(page.getByRole("button", { name, exact: true })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+K");
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  await palette.getByRole("combobox", { name: "コマンドを検索" }).fill("CoS");
  await palette.getByRole("option", { name: /CoSを開く/ }).click();
  await palette.getByRole("option", { name }).click();
  await expect(page).toHaveURL(url);
  await expect(
    page.locator("li[data-unassigned]").getByText("CoS", { exact: true }),
  ).toHaveCount(0);
});
