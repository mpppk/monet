import { expect, test } from "bun:test";
import type { ThreadNoteEntry } from "../../src/chat/thread-note.ts";
import {
  cosStatusDetails,
  cosStatusOf,
} from "../../src/web/lib/cos-status-note.ts";
import {
  TASK_STATUS_LABELS,
  TASK_STATUS_ORDER,
} from "../../src/web/lib/task-status.ts";

const taskId = "4f0c1e9a-0000-4000-8000-000000000001";
const old = (text: string, key?: string): ThreadNoteEntry => ({
  key: key ?? `${taskId}:4f0c1e9a-0000-4000-8000-000000000002`,
  text,
  taskId,
});

test("文字列だけで保存された記録から、すべての状態の組み合わせを読む", () => {
  for (const beforeStatus of TASK_STATUS_ORDER)
    for (const afterStatus of TASK_STATUS_ORDER)
      expect(
        cosStatusOf(
          old(
            `「認証」 ${TASK_STATUS_LABELS[beforeStatus]} → ${TASK_STATUS_LABELS[afterStatus]}（MCP） / 理由: 確認`,
          ),
        ),
      ).toEqual({
        taskName: "認証",
        beforeStatus,
        afterStatus,
        rest: "（MCP） / 理由: 確認",
      });
});

test("タスク名や理由に状態の名前や矢印があっても、変更の部分だけを読む", () => {
  expect(
    cosStatusOf(
      old(
        "「「保留 → 完了」の表示」 進行中 → 要確認（会話「未着手 → 完了」） / 理由: 進行中 → 完了 に変える前の確認",
      ),
    ),
  ).toEqual({
    taskName: "「保留 → 完了」の表示",
    beforeStatus: "in_progress",
    afterStatus: "needs_review",
    rest: "（会話「未着手 → 完了」） / 理由: 進行中 → 完了 に変える前の確認",
  });
});

test("確実に読み取れない記録と、状態の変更でない記録は、元の文のまま出す", () => {
  const change = "「認証」 進行中 → 完了（MCP）";
  for (const entry of [
    // 変更と同じ並びが、タスク名か理由にもある
    old("「A」 保留 → 完了（仮）」 進行中 → 完了（MCP）"),
    old(`${change} / 理由: 「B」 保留 → 完了（仮）`),
    // 担当の状況・推奨アクション・確認事項の記録
    old("「認証」の担当「調査」: 回答終了", "worker:chat"),
    old(change, "worker:chat"),
    old(change, `${taskId}:started`),
    { ...old(change), taskId: "別のタスク" },
    { key: "k", text: change },
    // 知らない状態、形の違い
    old("「認証」 進行中 → 中止（MCP）"),
    old("「認証」 進行中 → 完了"),
    old("認証」 進行中 → 完了（MCP）"),
  ])
    expect(cosStatusOf(entry)).toBeUndefined();
});

test("保存した値があればそれを使い、壊れているか文と合わなければ元の文のまま出す", () => {
  const entry = old("「A」 保留 → 完了（仮）」 進行中 → 完了（MCP）");
  const statusChange = {
    taskName: "A」 保留 → 完了（仮）",
    beforeStatus: "in_progress",
    afterStatus: "done",
  } as const;
  expect(cosStatusOf({ ...entry, statusChange })).toEqual({
    ...statusChange,
    rest: "（MCP）",
  });
  for (const broken of [
    null,
    "x",
    { ...statusChange, afterStatus: "toString" },
    { ...statusChange, afterStatus: "on_hold" },
    { ...statusChange, taskName: "B" },
  ])
    expect(
      cosStatusOf({ ...entry, statusChange: broken } as ThreadNoteEntry),
    ).toBeUndefined();
});

test("状態のあとの文を、変更元と理由に分ける。分けられなければ全文を残す", () => {
  const details = (rest: string) =>
    cosStatusDetails({
      taskName: "認証",
      beforeStatus: "in_progress",
      afterStatus: "done",
      rest,
    });
  expect(
    details("（会話「担当（2）」・同期） / 理由: 確認（済み） / 次へ"),
  ).toEqual(["変更元: 会話「担当（2）」・同期", "理由: 確認（済み） / 次へ"]);
  expect(details("（カンバン）")).toEqual(["変更元: カンバン"]);
  expect(details("（MCP） 続き")).toEqual(["（MCP） 続き"]);
  expect(details("")).toEqual([]);
});
