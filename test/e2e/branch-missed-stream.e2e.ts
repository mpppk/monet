import { expect, test } from "./fixtures.ts";

const TOKEN = "e2e-token";

test("分岐で送った質問の生成が、画面の再接続より先に終わっても回答を表示する（#693）", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.goto(`/#token=${TOKEN}`);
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
  await composer.fill("分岐元の質問");
  await composer.press("Enter");
  await expect(main.getByText("了解: 分岐元の質問")).toBeVisible();
  await expect(
    main.getByRole("button", { name: "送信", exact: true }),
  ).toBeVisible();
  const root = page.url();
  const rootId = new URL(root).pathname.split("/").at(-1);

  // 分岐した会話を開いた画面は、保存された会話を読み込んでから生成中の回答に再接続する。
  // 再接続を生成が終わるまで待たせて、読み込んだときは生成中・再接続したときは終わっている状態を作る
  const statusOf = async (chatId: string) => {
    const response = await page.request.post("/orpc/chats/get", {
      headers: { Authorization: `Bearer ${TOKEN}` },
      data: { json: { id: chatId } },
    });
    return (await response.json()).json.chat.status as string;
  };
  const held: string[] = [];
  await page.route("**/orpc/chat/reconnect", async (route) => {
    const chatId = JSON.parse(route.request().postData() ?? "{}").json?.chatId;
    if (typeof chatId === "string" && chatId !== rootId) {
      held.push(chatId);
      await expect
        .poll(() => statusOf(chatId), { timeout: 20_000 })
        .toBe("idle");
    }
    await route.continue();
  });

  await main.getByRole("button", { name: "ここから分岐", exact: true }).click();
  // 「ゆっくり」: 1〜40 を 1 行ずつ流す（読み込むときにまだ生成中にする）
  await composer.fill("分岐でゆっくり答えて");
  await composer.press("Enter");
  await expect(page).not.toHaveURL(root);
  await expect(main.getByText("分岐でゆっくり答えて")).toBeVisible();
  // 再接続で受け取れなかった回答も、保存された会話を読み直して出す
  await expect(main.locator("[data-assistant-message]").last()).toContainText(
    "40",
    { timeout: 20_000 },
  );
  expect(held).toContain(new URL(page.url()).pathname.split("/").at(-1));
  await expect(
    main.getByRole("button", { name: "送信", exact: true }),
  ).toBeVisible();
});
