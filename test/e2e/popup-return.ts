import { randomUUID } from "node:crypto";
import type { Locator } from "@playwright/test";
import { expect, type Page } from "./fixtures.ts";

const targetClosedDuringClick = (error: unknown) =>
  error instanceof Error &&
  /^locator\.click: Target page, context or browser has been closed(?:\n|$)/.test(
    error.message,
  );

/**
 * 「元のウィンドウに戻す」の実クリックは、ハンドラ内で host を戻して
 * 自身の window を閉じる。click の CDP 応答より close が先に届くことが
 * あるので、対象ボタンへの trusted click と close の両方を検証する。
 * 最後の引数はこの競合を制御して再現する回帰テストのため。通常は単クリック。
 */
export const returnPopupToOpener = async (
  popup: Page,
  click: (button: Locator) => Promise<void> = (button) => button.click(),
) => {
  const opener = await popup.opener();
  if (opener === null || opener.isClosed()) {
    throw new Error("ポップアウトの元のウィンドウがありません");
  }
  const button = popup.getByRole("button", {
    name: "元のウィンドウに戻す",
    exact: true,
  });
  await expect(button).toBeVisible();
  await expect(button).toBeEnabled();

  // クロージャ内の観測値を同期的に親へ記録する。閉鎖直前の console や
  // exposed binding の非同期通知を待たずに、意図したボタンの実クリックを確かめる。
  const marker = `data-e2e-popup-return-${randomUUID()}`;
  await button.evaluate((element, marker) => {
    const view = element.ownerDocument.defaultView;
    if (view === null || view.opener === null) {
      throw new Error("ポップアウトの元のウィンドウがありません");
    }
    const key = Symbol.for(marker);
    const state = view as unknown as Record<
      symbol,
      AbortController | undefined
    >;
    const listener = new AbortController();
    state[key] = listener;
    element.addEventListener(
      "click",
      (event) => {
        if (!event.isTrusted) return;
        view.opener.document.documentElement.setAttribute(marker, "clicked");
        listener.abort();
        delete state[key];
      },
      { capture: true, signal: listener.signal },
    );
  }, marker);

  let clickError: unknown;
  try {
    // close の通知は click の前に待ち受ける。別種の click エラーはそのまま失敗。
    await Promise.all([
      popup.waitForEvent("close"),
      click(button).catch((error: unknown) => {
        if (!targetClosedDuringClick(error)) throw error;
        clickError = error;
      }),
    ]);
    if (opener.isClosed()) {
      throw clickError ?? new Error("元のウィンドウまで閉じました");
    }
    if ((await opener.locator("html").getAttribute(marker)) !== "clicked") {
      throw new Error(
        "元に戻すボタンの実クリックより前にポップアウトが閉じました",
        {
          cause: clickError,
        },
      );
    }
    expect(popup.isClosed()).toBe(true);
  } finally {
    if (!popup.isClosed()) {
      await popup.evaluate((marker) => {
        const key = Symbol.for(marker);
        const state = window as unknown as Record<
          symbol,
          AbortController | undefined
        >;
        state[key]?.abort();
        delete state[key];
      }, marker);
    }
    if (!opener.isClosed()) {
      await opener.locator("html").evaluate((element, marker) => {
        element.removeAttribute(marker);
      }, marker);
    }
  }
};
