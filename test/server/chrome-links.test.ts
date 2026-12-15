import { expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { focusUrl, matchOpenTabs } from "../../src/server/chrome-links.ts";
import { PwaWindowError } from "../../src/server/pwa-window.ts";

test("末尾の / とハッシュだけを無視し、関連のないタブを返さない", async () => {
  const url = "https://example.com/docs?p=1";
  const tabs =
    "2\thttps://example.com/docs/?p=1#test\n3\thttps://other.example/\n";
  expect(
    await matchOpenTabs(
      [
        url,
        url + "#x",
        "https://example.com/docs?p=2",
        "http://example.com/docs?p=1",
        "invalid",
        "https://example.com/doc?p=1",
      ],
      "darwin",
      async () => Result.succeed(tabs),
    ),
  ).toEqual([url, url + "#x"]);
  expect(
    await focusUrl(url, "darwin", async (script) => {
      expect(script).not.toContain("example.com");
      return Result.succeed(script.includes('is "2"') ? "focused" : tabs);
    }),
  ).toBe(true);
});
test("操作拒否・タブ消失・非対応環境では通常リンクに戻す", async () => {
  const url = "https://example.org/";
  const denied = async () =>
    Result.fail(new PwaWindowError({ detail: "拒否" }));
  expect(await matchOpenTabs([url], "darwin", denied)).toEqual([]);
  expect(await focusUrl(url, "darwin", denied)).toBe(false);
  expect(await focusUrl(url, "darwin", async () => Result.succeed(""))).toBe(
    false,
  );
  expect(await matchOpenTabs([url], "linux")).toEqual([]);
});
