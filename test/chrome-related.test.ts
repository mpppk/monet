import { expect, test } from "bun:test";
import { mentionsPage } from "../src/chrome-related.ts";

test("リンク先を末尾スラッシュと見出しを考慮して照合する", () => {
  const url = new URL("https://example.com/issues/12");
  expect(
    mentionsPage(url, "[資料](https://example.com/issues/12/#section)"),
  ).toBe(true);
  for (const suffix of ["3", "?q=2", "/other"])
    expect(mentionsPage(url, url.href + suffix)).toBe(false);
  expect(mentionsPage(new URL("#b", url), url.href + "#a")).toBe(false);
});
