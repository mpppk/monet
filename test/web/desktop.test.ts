import { expect, test } from "bun:test";
import { parseLink } from "../../src/web/lib/desktop.ts";

test("monet リンクの種類と階層を制限する", () => {
  for (const path of [
    "task/a",
    "thread/t",
    "thread/t/message/m",
    "wiki/t/n",
    "environment-wiki/t/n",
    "environment/e",
  ])
    expect(parseLink("monet://" + path)).toBeDefined();
  for (const path of [
    "send/a",
    "task/..",
    "thread/t/m",
    "wiki/a",
    "task/a?token=x",
    "thread/a#b",
    "wiki/t/message/a",
    "task/%2F",
    "environment/e/m",
  ])
    expect(parseLink("monet://" + path)).toBeUndefined();
});
