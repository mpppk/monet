import { expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { focusUrl, matchOpenTabs } from "../../src/server/chrome-links.ts";
import { PwaWindowError } from "../../src/server/pwa-window.ts";

test("末尾の / を無視し、指定されたハッシュやクエリが異なるタブを返さない", async () => {
  const url = "https://example.com/docs?p=1";
  const tabs =
    "2\thttps://example.com/docs/?p=1#test\n3\thttps://other.example/\n";
  expect(
    await matchOpenTabs(
      [
        url,
        url + "#x",
        url + "#test",
        "https://example.com/docs?p=2",
        "http://example.com/docs?p=1",
        "invalid",
        "https://example.com/doc?p=1",
      ],
      "darwin",
      async () => Result.succeed(tabs),
    ),
  ).toEqual([url, url + "#test"]);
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

test("完全一致を優先し、深いリンクを別の見出しに置き換えない", async () => {
  const url = "https://example.org/doc";
  const tabs = [url + "#a", url + "/#b", url + "#b", url, url + "#b"]
    .map((href, i) => `${i + 1}\t${href}`)
    .join("\n");
  const selected: string[] = [];
  for (const target of [
    url + "#b",
    url,
    url + "/#a",
    url + "#missing",
    "https://user@example.org/doc",
    "mailto:me@example.org",
  ]) {
    await focusUrl(target, "darwin", async (script) => {
      const id = script.match(/as text\) is "(\d+)"/)?.[1];
      if (!id) return Result.succeed(tabs);
      selected.push(id);
      return Result.succeed("focused");
    });
  }
  expect(selected).toEqual(["3", "4", "1"]);
});
