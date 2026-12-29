import { expect, test } from "bun:test";
import type { ThreadNoteEntry } from "../../src/chat/thread-note.ts";
import { cosActionOf } from "../../src/web/lib/cos-action-note.ts";

const old = (kind: string, text: string): ThreadNoteEntry => ({
  key: `7f0c:${kind}`,
  text,
});

test("文字列だけで保存された推奨アクションの記録から、アクション名・タスク名・理由を読む（#1274）", () => {
  for (const by of ["手動", "手動・予約", "自動委任", "自動委任・予約"])
    expect(
      cosActionOf(old("started", `開始（${by}）: 認証調査 / タスク「認証」`)),
    ).toEqual({ kind: "started", title: "認証調査", taskName: "認証" });
  expect(
    cosActionOf(
      old(
        "started",
        "開始（CoS が確認なしで開始）: 認証調査 / 新規タスク「認証」 / 根拠の発言「A / B を始めて」",
      ),
    ),
  ).toEqual({ kind: "started", title: "認証調査", taskName: "認証" });
  expect(
    cosActionOf(old("dismissed", "見送り: 「CI」の調査 / 新規タスク「CI」")),
  ).toEqual({ kind: "dismissed", title: "「CI」の調査", taskName: "CI" });
  expect(
    cosActionOf(
      old("restored", "取り下げを元に戻した: 認証調査 / タスク「認証」"),
    ),
  ).toEqual({ kind: "restored", title: "認証調査", taskName: "認証" });
  expect(
    cosActionOf(
      old(
        "failed",
        "開始失敗（手動）: 認証調査 / タスク「認証」 / 理由: a / b がありません",
      ),
    ),
  ).toEqual({
    kind: "failed",
    title: "認証調査",
    taskName: "認証",
    reason: "a / b がありません",
  });
  expect(
    cosActionOf(
      old(
        "held",
        "CoS が登録した開始を確認待ちに戻した: 認証調査 / タスク「認証」 / 理由: 停止した",
      ),
    ),
  ).toMatchObject({ kind: "held", reason: "停止した" });
});

test("確実に読み取れない記録は、元の文のまま出す（#1274）", () => {
  for (const [kind, text] of [
    // アクション名に区切りと同じ文字がある
    ["started", "開始（手動）: A / B / タスク「認証」"],
    // タスク名に区切りと同じ文字がある
    ["dismissed", "見送り: 認証調査 / タスク「A / B」"],
    // タスクが無い
    ["started", "開始（手動）: 認証調査"],
    // 種類と本文が合わない
    ["failed", "開始（手動）: 認証調査 / タスク「認証」"],
    ["started", "開始（別の方法）: 認証調査 / タスク「認証」"],
    // 理由・根拠が無い、余分な値がある
    ["failed", "開始失敗（手動）: 認証調査 / タスク「認証」"],
    ["started", "開始（CoS が確認なしで開始）: 認証調査 / タスク「認証」"],
    ["started", "開始（手動）: 認証調査 / タスク「認証」 / その他"],
    ["unknown", "見送り: 認証調査 / タスク「認証」"],
  ] as const)
    expect(cosActionOf(old(kind, text))).toBeUndefined();
});

test("保存した値があればそれを使い、壊れていれば元の文のまま出す（#1274）", () => {
  const entry = old("started", "開始（手動）: A / B / タスク「認証」");
  const action = { kind: "started", title: "A / B", taskName: "認証" } as const;
  expect(cosActionOf({ ...entry, action })).toEqual(action);
  for (const broken of [
    null,
    "x",
    { kind: "other", title: "A" },
    { kind: "started" },
  ])
    expect(
      cosActionOf({ ...entry, action: broken } as unknown as ThreadNoteEntry),
    ).toBeUndefined();
});
