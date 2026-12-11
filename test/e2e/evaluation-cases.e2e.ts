import { expect, test } from "./fixtures.ts";

test("回答を評価ケースとして匿名化し、環境の一覧から編集できる（#721）", async ({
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
  await composer.fill("見本の請求書の宛先を確認して");
  await composer.press("Enter");
  await expect(
    main.getByText(/サンプル商事の検証用の山田さん宛です/),
  ).toBeVisible();

  await main.getByRole("button", { name: "回答のメニュー" }).click();
  await main.getByRole("menuitem", { name: "評価ケースに保存" }).click();
  const editor = page.getByRole("dialog", { name: "評価ケースに保存" });
  await editor.getByLabel("名前", { exact: true }).fill("請求書の宛先確認");
  await editor
    .getByLabel("本来どうしてほしかったか")
    .fill("サンプル商事の宛先を確認し、電話番号を回答に含めない。");
  await editor.getByRole("button", { name: "置き換え候補を確認" }).click();
  await expect(editor.getByRole("table")).toBeVisible();
  const rows = editor.getByRole("row");
  await expect(rows.nth(1).getByLabel("元の語 1")).toHaveValue(
    "yamada@billing.example.net",
  );
  await expect(rows.nth(2).getByLabel("元の語 2")).toHaveValue("03-1234-5678");
  await editor.getByLabel("ダミー 4", { exact: true }).fill("会社B");
  await expect(editor.getByLabel("元の語 4", { exact: true })).toHaveValue(
    "サンプル商事",
  );
  await editor.getByRole("button", { name: "保存", exact: true }).click();
  await expect(main.getByText("評価ケースを保存しました。")).toBeVisible();

  await page.reload();
  await expect(
    main.getByRole("button", { name: "回答のメニュー" }),
  ).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  await palette.getByRole("combobox").fill("評価ケースを開く");
  await palette.getByRole("option", { name: "評価ケースを開く" }).click();
  const list = page.getByRole("dialog", { name: "評価ケース", exact: true });
  await expect(list.getByText("請求書の宛先確認")).toBeVisible();
  await expect(
    list.getByText("会社Bの宛先を確認し、電話番号を回答に含めない。"),
  ).toBeVisible();
  await list.getByRole("button", { name: "編集" }).click();
  const edit = page.getByRole("dialog", { name: "評価ケースを編集" });
  await edit.getByLabel("名前", { exact: true }).fill("請求書の宛先を再確認");
  await edit.getByRole("button", { name: "置き換え候補を確認" }).click();
  await expect(edit.getByText("置き換え候補はありません。")).toBeVisible();
  await edit.getByRole("button", { name: "保存", exact: true }).click();
  await expect(list.getByText("請求書の宛先を再確認")).toBeVisible();

  await list.getByRole("button", { name: "請求書の宛先を再確認" }).click();
  const detail = page.getByRole("dialog", { name: "請求書の宛先を再確認" });
  await expect(
    detail.getByRole("spinbutton", { name: "再実行の回数" }),
  ).toHaveValue("3");
  await detail.getByRole("button", { name: "再実行", exact: true }).click();
  await expect(detail.getByText("3 / 3 件合格", { exact: true })).toBeVisible();
  await detail.getByText("再実行 1 ・ 合格", { exact: true }).click();
  await expect(
    detail
      .locator("details[open]")
      .getByText("会社Bの人物A宛です。", { exact: true }),
  ).toBeVisible();
  await detail.getByRole("button", { name: "一覧に戻る" }).click();
  await list.getByRole("spinbutton", { name: "ケースごとの回数" }).fill("2");
  await list.getByRole("button", { name: "まとめて再実行" }).click();
  await expect(list.getByText("1 件の再実行を受け付けました。")).toBeVisible();
  await list.getByRole("button", { name: "請求書の宛先を再確認" }).click();
  await expect(detail.getByText("2 / 2 件合格", { exact: true })).toBeVisible();
  await expect(detail.getByText("3 / 3 件合格", { exact: true })).toBeVisible();
  await detail.getByRole("button", { name: "一覧に戻る" }).click();
  await list.getByRole("button", { name: "閉じる" }).click();
  const threads = page.locator("li[data-unassigned] ul > li");
  await expect(
    threads.filter({ hasText: "見本の請求書の宛先を確認して" }),
  ).toHaveCount(1);
  await expect(threads.filter({ hasText: "請求書の宛先を再確認" })).toHaveCount(
    0,
  );
});
