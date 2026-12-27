import { expect, test } from "bun:test";
import { citation, launch } from "../chrome/source.js";

test("拡張の接続先は起動トークン付きのループバックだけ", () => {
  const suffix = ":4000/#token=" + "a".repeat(43);
  expect(launch("http://127.0.0.1" + suffix)).toBe("http://127.0.0.1" + suffix);
  for (const host of [
    "localhost.example.org",
    "localhost@example.org",
    "user@localhost",
  ])
    expect(launch("http://" + host + suffix)).toBeUndefined();
  expect(launch("http://localhost:4000/")).toBeUndefined();
});
test("改行を含む選択を出典付きで引用する", () => {
  expect(
    citation({
      title: "仕様",
      url: "https://example.org/",
      text: "一行目\n二行目",
    }),
  ).toBe("出典: 仕様\nhttps://example.org/\n> 一行目\n> 二行目");
});
