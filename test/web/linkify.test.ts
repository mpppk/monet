import { expect, test } from "bun:test";
import { linkify } from "../../src/web/lib/linkify.ts";

test("URL だけの本文は、全体を 1 つのリンクにする", () => {
  expect(linkify("https://example.com/path?q=1#frag")).toEqual([
    { url: "https://example.com/path?q=1#frag" },
  ]);
});

test("日本語の文中の複数の URL を、それぞれリンクにし、前後の文字と改行を残す", () => {
  expect(
    linkify(
      "仕様はhttps://example.com/specを見て。\n比較: http://example.org/a と https://example.net/b",
    ),
  ).toEqual([
    "仕様は",
    { url: "https://example.com/spec" },
    "を見て。\n比較: ",
    { url: "http://example.org/a" },
    " と ",
    { url: "https://example.net/b" },
  ]);
});

test("URL を囲む括弧や直後の句読点はリンクに含めない。URL の中の対になった括弧は含める", () => {
  expect(linkify("（https://example.com/a）")).toEqual([
    "（",
    { url: "https://example.com/a" },
    "）",
  ]);
  expect(linkify("(see https://example.com/a).")).toEqual([
    "(see ",
    { url: "https://example.com/a" },
    ").",
  ]);
  expect(linkify("https://en.wikipedia.org/wiki/Tuple_(math), next")).toEqual([
    { url: "https://en.wikipedia.org/wiki/Tuple_(math)" },
    ", next",
  ]);
  expect(linkify("「https://example.com/x」を開く")).toEqual([
    "「",
    { url: "https://example.com/x" },
    "」を開く",
  ]);
});

test("Cosense の URL は日本語とパス内のコロンもリンクに含める", () => {
  expect(
    linkify(
      "これ https://scrapbox.io/example-project/APCC資料:確認する範囲 にまとめて、（https://cosen.se/example-project/資料）も開く。",
    ),
  ).toEqual([
    "これ ",
    { url: "https://scrapbox.io/example-project/APCC資料:確認する範囲" },
    " にまとめて、（",
    { url: "https://cosen.se/example-project/資料" },
    "）も開く。",
  ]);
  expect(linkify("https://scrapbox.io.example.com/project/pageを開く")).toEqual(
    [{ url: "https://scrapbox.io.example.com/project/page" }, "を開く"],
  );
});

test("URL の無い本文や、ホストの無い https:// はそのまま", () => {
  expect(linkify("リンクはありません")).toEqual(["リンクはありません"]);
  expect(linkify("https:// だけ")).toEqual(["https:// だけ"]);
  expect(linkify("")).toEqual([]);
});
