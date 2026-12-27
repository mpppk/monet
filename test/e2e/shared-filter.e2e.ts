import { expect, storedFilter, test } from "./fixtures.ts";

test("別のブラウザでも保存済みのフィルタと適用状態を共有する（#1166）", async ({
  page,
  browser,
  baseURL,
}) => {
  await page.addInitScript(() => {
    const current = { id: "group", combinator: "and", rules: [] };
    localStorage.setItem(
      "monet.threadFilter",
      JSON.stringify({
        current,
        saved: [
          {
            id: "first",
            name: "タグ順",
            filter: current,
            grouping: "tag",
            sort: "updated_newest",
          },
        ],
      }),
    );
  });
  await page.goto("/#token=e2e-token");
  await page.getByRole("button", { name: "フィルタ", exact: true }).click();
  await page
    .getByRole("combobox", { name: "保存した絞り込み" })
    .selectOption({ label: "タグ順" });
  await expect
    .poll(() => storedFilter(page))
    .toMatchObject({
      appliedId: "first",
      grouping: "tag",
      sort: "updated_newest",
    });
  const other = await browser.newPage({ baseURL });
  try {
    await other.goto("/#token=e2e-token");
    const applied = "フィルタ（適用中: タグ順）";
    await other.getByRole("button", { name: applied }).click();
    await other
      .getByRole("combobox", { name: "保存した絞り込み" })
      .selectOption({ label: "条件なし" });
    await expect
      .poll(async () => (await storedFilter(other))?.grouping)
      .toBe("environment");
    await page.reload();
    await expect(
      page.getByRole("button", { name: "フィルタ", exact: true }),
    ).toBeVisible();
    expect((await storedFilter(page))?.saved[0]?.name).toBe("タグ順");
  } finally {
    await other.close();
  }
});
