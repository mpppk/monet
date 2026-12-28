import { expect, test } from "bun:test";
import {
  type CosRow,
  graphDelegations,
  splitCosRows,
} from "../../src/web/lib/cos-delegations.ts";

const row = (
  id: string,
  chatId: string | null,
  state = "回答終了",
  overrides: Partial<CosRow> = {},
) =>
  ({
    id,
    sourceId: "cos",
    chatId,
    error: null,
    taskName: "認証",
    taskStatus: "in_progress",
    chatName: "担当",
    proposal: { title: id },
    report: chatId ? { state } : null,
    ...overrides,
  }) as CosRow;
const ids = (rows: readonly CosRow[]) => rows.map((item) => item.id);

test("未送信と送信済みを分け、開始失敗と完了したタスクへの提案は未送信に残す", () => {
  const result = splitCosRows([
    row("確認待ち", null),
    row("開始失敗", null, "", { error: "busy" }),
    row("送信済み", "a"),
    row("完了への提案", null, "", { taskStatus: "done" }),
  ]);
  expect(ids(result.proposals)).toEqual([
    "確認待ち",
    "開始失敗",
    "完了への提案",
  ]);
  expect(ids(result.delegated)).toEqual(["送信済み"]);
});

test("状態ごとの件数は、エラーと中断を先に、担当ごとに最新の依頼だけを数える", () => {
  const result = splitCosRows([
    row("追加の依頼", "a", "生成中"),
    row("最初の依頼", "a", "生成中"),
    row("承認", "b", "承認待ち"),
    row("終了", "c"),
    row("中断", "d", "中断"),
    row("エラー", "e", "エラー"),
  ]);
  expect(result.delegated).toHaveLength(6);
  expect(ids(result.latest)).not.toContain("最初の依頼");
  expect(result.active).toBe(2);
  expect(result.counts).toEqual([
    { label: "エラー", count: 1 },
    { label: "中断", count: 1 },
    { label: "進行中", count: 2 },
    { label: "回答終了", count: 1 },
  ]);
});

test("タスクが完了した依頼だけを外し、戻れば再び出す。グラフとヘッダーの件数は減らさない", () => {
  const rows = (taskStatus: CosRow["taskStatus"]) => [
    row("終了", "a"),
    row("作業", "b", "生成中", { taskStatus }),
  ];
  const done = splitCosRows(rows("done"));
  expect(ids(done.delegated)).toEqual(["終了"]);
  expect(done.counts).toEqual([{ label: "回答終了", count: 1 }]);
  expect(done.active).toBe(1);
  expect(graphDelegations(rows("done"))).toHaveLength(2);
  expect(ids(splitCosRows(rows("in_progress")).delegated)).toEqual([
    "終了",
    "作業",
  ]);
});
