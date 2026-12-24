import { expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";
import { router } from "../../src/router.ts";
import { createTestContext } from "../helpers/context.ts";

test("ローカルの権限がない接続には Chrome の状態を公開せず、操作も拒否する", async () => {
  const { context } = createTestContext({});
  const client = createRouterClient(router, { context });
  expect((await client.system.status()).canFocusChromeTab).toBe(false);
  const url = "https://example.org/";
  await expect(
    client.chrome.matchOpenTabs({ urls: [url] }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(client.chrome.focusUrl({ url })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
});

test("focusUrl は localhost や IP アドレスの HTTP(S) URL を受け付け、資格情報付きや非 HTTP(S) を拒否する", async () => {
  const { context } = createTestContext({});
  const client = createRouterClient(router, {
    context: { ...context, localChrome: true },
  });
  // 実機 Chrome に一致タブがなくてもバリデーションを通過して boolean を返す
  expect(
    typeof (await client.chrome.focusUrl({
      url: "http://127.0.0.1:65530/monet-nonexistent-test#part",
    })),
  ).toBe("boolean");
  expect(
    typeof (await client.chrome.focusUrl({
      url: "http://localhost:65530/monet-nonexistent-test",
    })),
  ).toBe("boolean");
  await expect(
    client.chrome.focusUrl({ url: "http://user:pass@example.org/" }),
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  await expect(
    client.chrome.focusUrl({ url: "javascript:alert(1)" }),
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });
});
