import { expect, test } from "bun:test";
import { restorable, restorePlan, unchanged } from "../chrome/group-plan.js";

test("保存順で不足分だけを復元する", () => {
  const tabs = [
    { id: 1, url: "b" },
    { id: 2, pendingUrl: "a" },
  ];
  expect(restorePlan(["a", "b", "c", "a"], tabs)).toEqual([
    { id: 2, url: "a" },
    { id: 1, url: "b" },
    { url: "c", id: undefined },
  ]);
});
test("起動用 URL と特殊ページは保存しない", () => {
  for (const value of [
    "chrome://newtab",
    "file:///test",
    "http://localhost:5000/t/id?return=chrome",
    "http://localhost:3000/#token=test",
    "https://user@example.org/",
  ])
    expect(restorable(value, "http://localhost:5000")).toBe(false);
  expect(restorable("https://example.org/", "http://localhost:5000")).toBe(
    true,
  );
});
test("閉じる確認後のグループ変更とページ遷移を検知する", () => {
  const tab = { id: 1, groupId: 2, url: "a" };
  expect(unchanged([tab], [tab])).toBe(true);
  for (const other of [
    { groupId: 3 },
    { id: 2 },
    { pendingUrl: "b" },
    { url: "b" },
  ])
    expect(unchanged([tab], [{ ...tab, ...other }])).toBe(false);
});
