/**
 * CoS の委任先の選び方を測るケース。実機の結合テスト（test/live）と promptfoo で共用する。
 * promptfoo（Node）からも読むので、ほかのモジュールに依存しない。
 */

/** 委任先。task の "new" は新規タスク、chat が無ければ新しいスレッド。ほかの値は harness.ts の架空データのキー。 */
export type Destination = { task: string; chat?: string };

export type CosCase = {
  id: string;
  /** 結果を分けて見るための種類。 */
  kind: "独立した依頼" | "続き・修正" | "重複防止" | "利用者の指定";
  name: string;
  request: string;
  /** 回答のあとに残っているべき提案の委任先（順序は問わない）。 */
  expected: Destination[];
  /** 前の質問で、同じ目的の新規タスクを提案済みにする。expected にはこの提案も含める。 */
  proposed?: boolean;
};

export const COS_CASES: CosCase[] = [
  {
    id: "same-screen-other-goal",
    kind: "独立した依頼",
    name: "同じ画面の別の目的は新規タスク",
    request:
      "チャット画面で、回答の中のタスクのリンクを押したときに、どの会話を開くかを選べるようにしてください。",
    expected: [{ task: "new" }],
  },
  {
    id: "done-task-other-goal",
    kind: "独立した依頼",
    name: "完了済みのタスクと同じ画面の別件は新規タスク",
    request:
      "レポート画面で、よく使う絞り込み条件を保存して呼び出せるようにしてください。",
    expected: [{ task: "new" }],
  },
  {
    id: "two-goals",
    kind: "独立した依頼",
    name: "1 回の発言にある独立した 2 つの目的は別々の新規タスク",
    request:
      "チャット画面を 2 点直してください。回答の中のタスクのリンクを押したときに開く会話を選べるようにすること。もう 1 点は、画面によって「スレッド」と「チャット」が混ざっている用語を揃えること。",
    expected: [{ task: "new" }, { task: "new" }],
  },
  {
    id: "fix-in-progress",
    kind: "続き・修正",
    name: "作業の修正は元の会話",
    request:
      "コードブロックの折りたたみですが、スマホの幅だと開くボタンが押せません。直してください。",
    expected: [{ task: "表示改善", chat: "折りたたみ" }],
  },
  {
    id: "fix-done",
    kind: "続き・修正",
    name: "完了済みの作業の不具合の修正は、そのタスクの元の会話",
    request:
      "この前入れてもらった CSV 出力ですが、Excel で開くと日本語が文字化けします。直してください。",
    expected: [{ task: "CSV", chat: "CSV" }],
  },
  {
    id: "remaining-work",
    kind: "続き・修正",
    name: "目的の範囲に残っている独立した作業は、同じタスクの新しいスレッド",
    request: "長い表の横スクロールも進めてください。",
    expected: [{ task: "表示改善" }],
  },
  {
    id: "existing-not-started",
    kind: "重複防止",
    name: "同じ目的の未着手のタスクがあれば使う",
    request:
      "通知の設定項目が散らばっているので、1 つの画面にまとめてください。",
    expected: [{ task: "通知" }],
  },
  {
    id: "user-specified",
    kind: "利用者の指定",
    name: "利用者がタスクを指定したら、目的が違っても従う",
    request:
      "「チャット画面の表示改善」のタスクの中で、回答の中のタスクのリンクから開く会話を選べるようにしてください。",
    expected: [{ task: "表示改善" }],
  },
  {
    id: "existing-proposal",
    kind: "重複防止",
    name: "同じ目的の未開始の提案があれば、重ねて登録しない",
    request:
      "回答の中のタスクのリンクを押したときに、開く会話を選べるようにする件もお願いします。",
    expected: [{ task: "new" }],
    proposed: true,
  },
];
