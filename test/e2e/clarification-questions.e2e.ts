import type { Locator } from "@playwright/test";
import { expect, test } from "./fixtures.ts";

async function expectNoHorizontalScroll(dialog: Locator) {
  expect(
    await dialog.evaluate(
      (element) => element.scrollWidth - element.clientWidth,
    ),
  ).toBe(0);
}

test("Markdown を含む確認事項を分岐で開き、< > で移動しながら選択式と自由記述で回答を1件送る（#641・#720）", async ({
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

  await expect(main.getByText("AIからの確認事項（2件）")).toBeVisible();
  await action.click();
  const dialog = page.getByRole("dialog", { name: "AIからの確認事項" });
  const submit = dialog.getByRole("button", { name: "回答を送信" });
  const prev = dialog.getByRole("button", { name: "前の質問" });
  const next = dialog.getByRole("button", { name: "次の質問" });

  await expect(dialog.getByText("1 / 2")).toBeVisible();
  await expectNoHorizontalScroll(dialog);
  const viewport = page.viewportSize();
  if (viewport) {
    await page.setViewportSize({ width: 320, height: viewport.height });
    await expectNoHorizontalScroll(dialog);
    await page.setViewportSize(viewport);
  }
  await expect(prev).toBeDisabled();
  await expect(next).toBeEnabled();
  await expect(submit).toBeDisabled();
  await expect(
    dialog.getByText("納品資料はどの形式で共有しますか？"),
  ).toBeVisible();
  await expect(
    dialog.getByRole("radio", { name: "Markdown ファイル" }),
  ).toBeVisible();
  await dialog.getByRole("radio", { name: "PDF ファイル" }).check();
  await expect(submit).toBeEnabled();
  await dialog.getByRole("button", { name: "閉じる", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(main.getByText("回答：PDF", { exact: false })).toHaveCount(0);

  await action.click();
  await dialog.getByRole("radio", { name: "PDF ファイル" }).check();
  await next.click();
  await expect(dialog.getByText("2 / 2")).toBeVisible();
  await expect(prev).toBeEnabled();
  await expect(next).toBeDisabled();
  await dialog
    .getByRole("textbox", { name: /いつまでに必要ですか/ })
    .fill("来週火曜の午前中");
  await prev.click();
  await expect(
    dialog.getByRole("radio", { name: "PDF ファイル" }),
  ).toBeChecked();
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

test("一部だけ回答すると未回答の質問が残り、不要な質問は削除できる", async ({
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

  const main = page.getByRole("region", { name: "メインのチャット" });
  const composer = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await composer.fill("納品前の確認事項を教えて");
  await composer.press("Enter");

  const action = main.getByRole("button", { name: "確認事項に回答する" });
  await expect(main.getByText("AIからの確認事項（2件）")).toBeVisible();
  await action.click();

  const dialog = page.getByRole("dialog", { name: "AIからの確認事項" });
  await dialog.getByRole("radio", { name: "PDF ファイル" }).check();
  await dialog.getByRole("button", { name: "回答を送信" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(
    main
      .locator('[data-user-message-body="true"]')
      .filter({ hasText: "回答：PDF ファイル" }),
  ).toBeVisible();

  // 未回答の 2 問目だけが残る
  await expect(main.getByText("AIからの確認事項（1件）")).toBeVisible({
    timeout: 10000,
  });
  await action.click();
  await expect(dialog.getByText("1 / 1")).toBeVisible();
  await expect(dialog.getByText("いつまでに必要ですか？")).toBeVisible();
  await dialog.getByRole("button", { name: "削除" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(action).toHaveCount(0);

  // 再読み込みしても削除した質問は復活しない
  await page.reload();
  await expect(
    main
      .locator('[data-user-message-body="true"]')
      .filter({ hasText: "回答：PDF ファイル" }),
  ).toBeVisible();
  await expect(action).toHaveCount(0);
});

test("サイドチャット（ノート起点の会話）でも同じ確認事項ダイアログで回答・削除できる", async ({
  page,
}) => {
  test.setTimeout(60000);
  await page.setViewportSize({ width: 1600, height: 950 });
  const rpc = async (path: string, json: unknown) => {
    const response = await page.request.post(`/orpc/${path}`, {
      headers: { Authorization: "Bearer e2e-token" },
      data: { json },
    });
    expect(response.ok()).toBe(true);
    return (await response.json()).json;
  };
  const task = await rpc("tasks/create", { name: "確認事項共通化テスト" });
  await rpc("wiki/create", {
    taskId: task.id,
    title: "確認事項ノート",
    aliases: [],
    body: "資料の本文",
  });
  const parent = await rpc("chats/create", { taskId: task.id });
  await page.goto(`/c/${parent.id}#token=e2e-token`);

  const main = page.getByRole("region", { name: "メインのチャット" });
  const composer = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await composer.fill("確認事項ノートを参照する");
  await composer.press("Enter");
  await main
    .locator("button[data-wiki-term]", { hasText: "確認事項ノート" })
    .click();

  const pane = page.getByRole("complementary", { name: "ノート" });
  await pane.getByRole("button", { name: "このノートについて質問" }).click();
  await pane.getByRole("menuitem", { name: "新しいチャットで質問" }).click();

  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const sideInput = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await sideInput.fill("納品前の確認事項を教えて");
  await sideInput.press("Enter");

  const sideAction = side.getByRole("button", { name: "確認事項に回答する" });
  await expect(side.getByText("AIからの確認事項（2件）")).toBeVisible({
    timeout: 12000,
  });
  await sideAction.click();

  const dialog = page.getByRole("dialog", { name: "AIからの確認事項" });
  await expect(dialog.getByText("1 / 2")).toBeVisible();
  await expectNoHorizontalScroll(dialog);
  await dialog.getByRole("radio", { name: "Markdown ファイル" }).check();
  await dialog.getByRole("button", { name: "次の質問" }).click();
  await expect(dialog.getByText("2 / 2")).toBeVisible();
  await dialog.getByRole("button", { name: "削除" }).click();
  await expect(dialog.getByText("1 / 1")).toBeVisible();
  await dialog.getByRole("button", { name: "回答を送信" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(
    side
      .locator('[data-user-message-body="true"]')
      .filter({ hasText: "回答：Markdown ファイル" }),
  ).toBeVisible();
  await expect(sideAction).toHaveCount(0);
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
          json: questions.map((text) => ({
            question: text,
            options: [],
            header: "",
            multiSelect: false,
          })),
        },
      }),
    );
    await page.route("**/replies/list", (route) => {
      const body = route.request().postDataJSON() as { json?: { id?: string } };
      const id = body?.json?.id ?? "chat";
      return route.fulfill({
        json: {
          json: questions.map((text, index) => ({
            number: index + 1,
            chatId: id,
            title: "会話",
            messageId: "m1",
            until: 0,
            questions: [
              {
                question: text,
                options: [],
                header: "",
                multiSelect: false,
              },
            ],
          })),
        },
      });
    });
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
    const clarification = main.getByRole("region", {
      name: "AIからの確認事項",
    });
    if (partial) {
      await expect(
        clarification.getByText("AIからの確認事項（1件）"),
      ).toBeVisible();
      await clarification
        .getByRole("button", { name: "確認事項に回答する" })
        .click();
      const dialog = page.getByRole("dialog", { name: "AIからの確認事項" });
      await expect(dialog).toContainText("期限はいつですか？");
      await expect(dialog).not.toContainText(question);
    } else {
      await expect(
        main.getByRole("button", { name: "確認事項に回答する" }),
      ).toHaveCount(0);
    }
  });
}
