/**
 * 使用量を記録する処理の種類（#489）。画面の表の行の見出しにも使うので、サーバとブラウザの両方から読む。
 * 並びは画面に出す順（会話の本体 → 裏の処理）。
 */
export const USAGE_KINDS = [
  "chat",
  // 担当の状況の知らせで始まった、CoS の回答（#1244）
  "cos-event",
  "goal",
  // 廃止したタスク管理スレッドの使用量も過去の集計に含める（#1243）。
  "task-manager",
  "recommendation",
  "snooze",
  "thread-title",
  "task-title",
  "answer-summary",
  "thread-work-summary",
  "branch-summary",
  "term-pages",
  "page-generation",
  "note-relation-graph",
  "page-qa",
  "tags",
  "link-label",
  "link-preview",
  "task-draft",
  // 廃止した評価機能の使用量も過去の集計に含める。
  "evaluation-redaction",
  "evaluation-replay",
  "evaluation-followup",
  "evaluation-judge",
] as const;

export type UsageKind = (typeof USAGE_KINDS)[number];

export const USAGE_KIND_LABELS: Record<UsageKind, string> = {
  chat: "会話の回答",
  "cos-event": "CoS の自動の報告",
  goal: "ゴールの実行",
  "task-manager": "タスク管理スレッド（廃止）",
  recommendation: "推奨アクションの作成",
  snooze: "スヌーズの日時の提案",
  "thread-title": "スレッドのタイトル",
  "task-title": "タスクのタイトル",
  "answer-summary": "回答の要約",
  "thread-work-summary": "スレッドの作業サマリ",
  "branch-summary": "分岐した会話のまとめ",
  "term-pages": "用語ノートの自動作成",
  "page-generation": "ノートの生成",
  "note-relation-graph": "ノートの関係図",
  "page-qa": "ノートについての質問",
  tags: "タグの自動割り当て",
  "link-label": "関連リンクの表示名",
  "link-preview": "リンクのプレビュー",
  "task-draft": "URL からのタスクの下書き",
  "evaluation-redaction": "評価ケースの置き換え候補",
  "evaluation-replay": "評価ケースの再実行",
  "evaluation-followup": "評価の試行への質問",
  "evaluation-judge": "評価ケースの採点",
};

/** 会話の本体（利用者や Claude が会話として進めるもの）。キャッシュの読み込みあり・なしに分けて集計する。 */
export const CONVERSATION_USAGE_KINDS: readonly UsageKind[] = [
  "chat",
  "cos-event",
  "goal",
  "task-manager",
];

export const isUsageKind = (value: string): value is UsageKind =>
  (USAGE_KINDS as readonly string[]).includes(value);

/** 使用量を結び付けるタスク・会話（分かるものだけ）。 */
export type UsageScope = {
  taskId?: string | null | undefined;
  chatId?: string | null | undefined;
};
