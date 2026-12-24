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
