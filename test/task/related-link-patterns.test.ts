import { describe, expect, test } from "bun:test";
import {
  createRelatedLinkMatcher,
  relatedLinkPatterns,
} from "../../src/task/related-link-patterns.ts";

describe("関連リンクの URL パターン（#564）", () => {
  test("指定したページとその行リンクに一致する", () => {
    const matches = createRelatedLinkMatcher(
      relatedLinkPatterns.parse([" https://SCRAPBOX.io/monet/TODO "]),
    );
    expect(matches("https://scrapbox.io/monet/TODO")).toBe(true);
    expect(matches("https://scrapbox.io/monet/TODO#line-24")).toBe(true);
    expect(matches("https://scrapbox.io/monet/TODO-archive#line-24")).toBe(
      false,
    );
    expect(matches("https://github.com/mpppk/monet/issues/564")).toBe(false);
  });

  test("ワイルドカードを URL の部分指定と組み合わせられる", () => {
    const matches = createRelatedLinkMatcher(
      relatedLinkPatterns.parse(["https://scrapbox.io/*/TODO#line-*"]),
    );
    expect(matches("https://scrapbox.io/monet/TODO#line-2")).toBe(true);
    expect(matches("https://scrapbox.io/monet/TODO#heading")).toBe(false);
    expect(matches("https://scrapbox.io/monet/TODO")).toBe(false);
    expect(matches("https://scrapbox.io.evil.test/monet/TODO#line-2")).toBe(
      false,
    );
    expect(matches("URL ではない")).toBe(false);
    expect(createRelatedLinkMatcher([])("https://scrapbox.io/monet/TODO")).toBe(
      false,
    );
    expect(relatedLinkPatterns.safeParse(["file:///TODO"]).success).toBe(false);
  });
});
