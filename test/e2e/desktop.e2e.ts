import { expect, test } from "./fixtures.ts";

test("クイック入力は変換中の確定やEscで送らず、下書きを保持する", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "webkit", {
      value: { messageHandlers: { monet: { postMessage: () => {} } } },
    });
  });
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  const open = () =>
    page.evaluate(() => {
      window.dispatchEvent(
        new CustomEvent("monet-desktop", { detail: { kind: "quick" } }),
      );
    });
  await open();
  const dialog = page.getByRole("dialog", { name: "クイック入力" });
  const field = dialog.getByRole("textbox", { name: "内容" });
  await field.fill("日本語の質問");
  await field.dispatchEvent("keydown", {
    key: "Enter",
    metaKey: true,
    isComposing: true,
  });
  await expect(field).toHaveValue("日本語の質問");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await open();
  await expect(field).toHaveValue("日本語の質問");
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent("monet-desktop", {
        detail: { kind: "quick", selection: "追加の引用\n二行目" },
      }),
    );
  });
  await expect(field).toHaveValue("日本語の質問\n\n追加の引用\n二行目");
  await dialog.getByRole("button", { name: "画面の範囲を選択" }).click();
  await page.evaluate(() => {
    const png = document.createElement("canvas").toDataURL().split(",")[1];
    window.dispatchEvent(
      new CustomEvent("monet-desktop", { detail: { kind: "capture", png } }),
    );
  });
  await expect(dialog.getByAltText("選択した範囲")).toBeVisible();
  await dialog.getByRole("button", { name: "画像を削除" }).click();
  await expect(dialog.getByAltText("選択した範囲")).toHaveCount(0);
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent("monet-desktop", {
        detail: {
          kind: "quick",
          source: {
            title: "資料",
            url: "https://example.org/test",
            quote: "<タグ>の説明",
          },
        },
      }),
    );
  });
  await expect(dialog.getByText("<タグ>の説明")).toBeVisible();
  const queued = page.waitForResponse((r) =>
    r.url().endsWith("/orpc/queue/add"),
  );
  await dialog.getByRole("button", { name: "送信する" }).click();
  const response = await queued;
  expect(response.ok()).toBe(true);
  expect(response.request().postData()).toContain("https://example.org/test");
  expect(response.request().postData()).toContain("> <タグ>の説明");
  await expect(dialog).toBeHidden();
});
