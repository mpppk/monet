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
