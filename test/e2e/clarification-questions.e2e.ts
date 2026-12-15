import { expect, test } from "./fixtures.ts";

test("Markdown を含む確認事項を分岐で開き、選択式と自由記述で回答を1件送る（#641・#720）", async ({
  page,
}) => {
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();

  const unassigned = page
    .getByRole("navigation", { name: "スレッド一覧" })
    .locator("li[data-unassigned] > div.group");
  await unassigned.hover();
  await unassigned
    .getByRole("button", { name: "未所属に新しいスレッド" })
    .click();
  await expect(page).toHaveURL(/\/c\/.+/);

  const main = page.getByRole("region", { name: "メインのチャット" });
  const composer = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  const action = main.getByRole("button", { name: "確認事項に回答する" });
  await composer.fill("共有資料の準備を進めて");
  await composer.press("Enter");
  await expect(main.getByText("了解: 共有資料の準備を進めて")).toBeVisible();
  await expect(action).toHaveCount(0);
  const root = page.url();

  await main.getByRole("button", { name: "ここから分岐", exact: true }).click();
  await composer.fill("納品前の確認事項を教えて");
  await composer.press("Enter");
  await expect(page).not.toHaveURL(root);
  const branch = page.url();

  await action.click();
  const dialog = page.getByRole("dialog", { name: "AIからの確認事項" });
  const submit = dialog.getByRole("button", { name: "回答を送信" });
  await expect(
    dialog.getByText("納品資料はどの形式で共有しますか？"),
  ).toBeVisible();
  await expect(
    dialog.getByRole("radio", { name: "Markdown ファイル" }),
  ).toBeVisible();
  await dialog.getByRole("radio", { name: "PDF ファイル" }).check();
  await expect(submit).toBeDisabled();
  await dialog.getByRole("button", { name: "閉じる", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(main.getByText("回答：PDF", { exact: false })).toHaveCount(0);

  await action.click();
  await dialog.getByRole("radio", { name: "PDF ファイル" }).check();
  await dialog
    .getByRole("textbox", { name: /いつまでに必要ですか/ })
    .fill("来週火曜の午前中");
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect(dialog).toHaveCount(0);
  await expect(main.getByText("形式と期限を受け取りました。")).toBeVisible();
  await expect(main.getByText("回答：PDF", { exact: false })).toHaveCount(1);
  await expect(
    main.getByText("回答：来週火曜の午前中", { exact: false }),
  ).toHaveCount(1);
  await expect(page).toHaveURL(branch);
  await expect(action).toHaveCount(0);

  await page.reload();
  await expect(main.getByText("回答：PDF", { exact: false })).toHaveCount(1);
  await expect(action).toHaveCount(0);
  await page.goto(root);
  await expect(main.getByText("了解: 共有資料の準備を進めて")).toBeVisible();
  await expect(main.getByText("回答：PDF", { exact: false })).toHaveCount(0);
});

for (const partial of [true, false]) {
  test(`同じ操作の確認事項を推奨アクションにまとめる（#838・${partial ? "一部" : "全部"}）`, async ({
    page,
  }) => {
    const question = "この2ファイルの変更で、ブランチを切ってPRを作りますか？";
    const questions = [question, ...(partial ? ["期限はいつですか？"] : [])];
    await page.route("**/chats/clarificationQuestions", (route) =>
      route.fulfill({
        json: {
          json: questions.map((question) => ({
            question,
            options: [],
            header: "",
            multiSelect: false,
          })),
        },
      }),
    );
    await page.route("**/chats/recommendations", (route) =>
      route.fulfill({
        json: {
          json: {
            generating: false,
            actions: [
              {
                id: "pr",
                title: "ブランチを切ってPRを作る",
                prompt: "PRを作って",
                clarification: question,
              },
              { id: "test", title: "テストを実行する", prompt: "テストして" },
            ],
          },
        },
      }),
    );
    await page.goto("/#token=e2e-token");
    const tree = page.getByRole("navigation", { name: "スレッド一覧" });
    await tree.locator("li[data-unassigned] > div.group").hover();
    await tree.getByRole("button", { name: "未所属に新しいスレッド" }).click();
    const main = page.getByRole("region", { name: "メインのチャット" });
    const input = main.getByRole("textbox", {
      name: "メッセージ",
      exact: true,
    });
    await input.fill("変更を確認して");
    await input.press("Enter");
    const region = main.getByRole("region", { name: "推奨アクション" });
    const icon = page.getByRole("img", { name: "AIからの確認事項" });
    await expect(
      region
        .getByRole("listitem")
        .filter({ hasText: "ブランチを切ってPRを作る" })
        .getByRole("img", { name: "AIからの確認事項" }),
    ).toBeVisible();
    await expect(icon).toHaveCount(1);
    if (partial) {
      await expect(region.getByText("AIからの確認事項（1件）")).toBeVisible();
      await region.getByRole("button", { name: "確認事項に回答する" }).click();
      const dialog = page.getByRole("dialog", { name: "AIからの確認事項" });
      await expect(dialog).toContainText("期限はいつですか？");
      await expect(dialog).not.toContainText(question);
    } else {
      await expect(
        region.getByRole("button", { name: "確認事項に回答する" }),
      ).toHaveCount(0);
    }
  });
}
