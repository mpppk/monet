import { expect, test } from "bun:test";
import { messageLink, parseLink } from "../../src/web/lib/desktop.ts";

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

import { activityRows } from "../../src/web/lib/desktop.ts";

test("承認待ちと生成中を優先し、表示中と既読の回答は未確認に含めない", () => {
  const rows = ["idle", "running", "awaiting_approval", "error", "idle"].map(
    (status, i) => ({
      status: status as "idle" | "running" | "error" | "awaiting_approval",
      id: String(i),
      taskId: null,
      title: "例",
      unreadToken: "u",
    }),
  );
  expect(activityRows(rows, ["0"]).map((r) => r.state)).toEqual([
    "running",
    "awaiting_approval",
    "error",
    "unread",
  ]);
  expect(
    activityRows(
      rows.map((r) => ({ ...r, status: "idle", unreadToken: undefined })),
      [],
    ),
  ).toEqual([]);
});

import { citationText } from "../../src/web/lib/desktop.ts";

test("外部ページの引用の各行と出典を分ける", () => {
  const source = {
    title: "[参考]\n資料",
    url: "https://example.com/a?q=1&b=2",
    quote: "一行目\r\n\n二行目",
  };
  expect(citationText(source)).toBe(
    "> 一行目\n> \n> 二行目\n\n出典：\\[参考\\] 資料 <https://example.com/a?q=1&b=2>",
  );
  expect(citationText({ ...source, quote: "" })).toStartWith("出典：");
});

test("メッセージのリンクメニューは外部の HTTP(S) のみを対象にする", () => {
  const origin = "http://127.0.0.1:4321";
  for (const url of ["https://example.org/a?b=1#c", "http://example.org/"])
    expect(messageLink(url, origin)).toBe(url);
  for (const url of [
    `${origin}/chat`,
    "file:///tmp/test",
    "javascript:void(0)",
    "https://u:p@example.org/",
  ])
    expect(messageLink(url, origin)).toBeUndefined();
});
