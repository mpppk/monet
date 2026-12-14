import { expect, test } from "bun:test";
import { planThreadMoveRecommendations } from "../../src/task/thread-move-recommendations.ts";

const { parse } = planThreadMoveRecommendations(
  ["a", "b", "c"].map((id) => ({
    id,
    name: id,
    description: "",
    progressNote: "",
    status: "in_progress" as const,
    createdFromGroupId: null,
    environmentName: null,
  })),
  [],
);
const ids = (matches: unknown[]) =>
  parse(JSON.stringify({ matches }))?.map((action) => action.moveToTaskId);

test("taskId と id が混在しても読み取り、両方があれば taskId を優先する", () => {
  expect(
    ids([
      { taskId: "a", reason: "A" },
      { id: "b", name: "", reason: "B" },
      { taskId: "c", id: "a", reason: "C" },
    ]),
  ).toEqual(["a", "b", "c"]);
});
test("壊れた候補と一覧外・重複だけを除外する", () => {
  expect(
    ids([
      { id: "a", reason: "A" },
      null,
      42,
      { reason: "B" },
      { id: "b" },
      { id: "c", reason: 1 },
      { id: "x", reason: "X" },
      { taskId: "a", reason: "A" },
      { id: "b", reason: "B" },
    ]),
  ).toEqual(["a", "b"]);
  expect(ids([null])).toEqual([]);
});
test("JSON または matches 配列を読めない場合は undefined を返す", () => {
  for (const output of ["none", "{invalid}", "{}", '{"matches":{}}'])
    expect(parse(output)).toBeUndefined();
});
