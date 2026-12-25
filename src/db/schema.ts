import { sql } from "drizzle-orm";
import {
  type AnySQLiteColumn,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import type { EvaluationSnapshot } from "../chat/evaluation-cases.ts";
import type {
  EvaluationAttempt,
  EvaluationCall,
} from "../chat/evaluation-replay.ts";
import type { EvaluationVersion } from "../chat/evaluation-version.ts";
import type {
  EvaluatorConfig,
  EvaluatorGrade,
} from "../chat/evaluator-config.ts";
import type { Visualization } from "../chat/visualization.ts";
import {
  ROUTINE_FREQUENCIES,
  ROUTINE_MODES,
  type RoutineMode,
} from "../routine/schedule.ts";
import { TASK_PRIORITIES } from "../task/priority.ts";
import { SNOOZE_TARGETS, type SnoozeTarget } from "../task/snooze.ts";
import type { TaskEventSource } from "../task/task-events.ts";
import type { SectionState } from "../wiki/sections.ts";

/** 会話のコンテキストの使用量（#245）。getContextUsage({ detail: "summary" }) の答えから、表示に使う部分。 */
export type ContextUsage = {
  /** 使っているトークン数（会話全体の累計ではなく、いまのコンテキストの量）。 */
  totalTokens: number;
  /** コンテキストの上限。 */
  maxTokens: number;
  /** 上限に対する割合（0〜100）。 */
  percentage: number;
  /** 使用量を数えたモデル。 */
  model: string;
  /** カテゴリ別の内訳。summary では一部が概算。 */
  categories: {
    id?: string;
    name: string;
    tokens: number;
    kind: "used" | "free" | "buffer" | "deferred";
  }[];
  /** 取った日時（ISO 8601）。 */
  capturedAt: string;
};

export const CHAT_STATUSES = [
  "idle",
  "running",
  "awaiting_approval",
  "error",
] as const;
export type ChatStatus = (typeof CHAT_STATUSES)[number];

/** タスクの進捗の状態（#104）。 */
export const TASK_STATUSES = [
  "not_started",
  "in_progress",
  /** ゴールの実行で、利用者の確認・判断・承認を待っている（#198）。 */
  "needs_review",
  "on_hold",
  "done",
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export type SnoozeExpiry = {
  from: TaskStatus;
  to: SnoozeTarget;
  expiredAt: number;
};

/** ノートの公開範囲（#407）。wiki は通常の Wiki、task はタスク限定、thread はスレッド限定。 */
export const WIKI_SCOPES = ["wiki", "task", "thread"] as const;
export type WikiScope = (typeof WIKI_SCOPES)[number];

/**
 * Wiki（ページのまとまり）。複数のタスクで共有できる。
 * どのタスクからも参照されなくなったら、ページごと消す。
 * scope が "task" / "thread" の行は、それぞれタスク限定・スレッド限定ノートの格納先（#407）。
 */
export const wikis = sqliteTable(
  "wikis",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    /** タスク限定 Wiki は環境から共有できない（#332）。限定ノートの格納先も true にする。 */
    taskPrivate: integer("task_private", { mode: "boolean" })
      .notNull()
      .default(false),
    /** 通常の Wiki か、タスク限定・スレッド限定ノートの格納先か（#407）。 */
    scope: text("scope", { enum: WIKI_SCOPES }).notNull().default("wiki"),
    /** scope === "task" のとき、紐づくタスクの ID。タスク削除で一緒に消す。 */
    scopeTaskId: text("scope_task_id").references(
      (): AnySQLiteColumn => tasks.id,
      { onDelete: "cascade" },
    ),
    /** scope === "thread" のとき、紐づくスレッド（chats.groupId）。 */
    scopeGroupId: text("scope_group_id"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch('subsec') * 1000)`),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch('subsec') * 1000)`),
  },
  (table) => [
    uniqueIndex("wikis_scope_task_idx")
      .on(table.scopeTaskId)
      .where(sql`${table.scope} = 'task' AND ${table.scopeTaskId} IS NOT NULL`),
    uniqueIndex("wikis_scope_group_idx")
      .on(table.scopeGroupId)
      .where(
        sql`${table.scope} = 'thread' AND ${table.scopeGroupId} IS NOT NULL`,
      ),
  ],
);

/**
 * 環境。Claude Code に渡すディレクトリと、参照する Wiki をまとめる。タスクは 1 つの環境に属する。
 * Wiki はほかの環境と共有でき、使わないこともできる（#232）。
 */
export const environments = sqliteTable("environments", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  /** 参照する Wiki。Wiki を使わない環境では null（#232）。 */
  wikiId: text("wiki_id").references(() => wikis.id),
  /**
   * Claude Code に渡すディレクトリ（絶対パスの JSON 配列）。
   * 先頭が新しいスレッドの作業ディレクトリ、残りは追加のディレクトリ（--add-dir）。
   */
  directories: text("directories", { mode: "json" })
    .notNull()
    .$type<string[]>()
    .default(sql`'[]'`),
  /**
   * 環境の目的や扱うテーマ（任意）。回答からの用語ページの自動作成で、
   * Wiki に残す価値のある語を選ぶのに使う（#160）。
   */
  cosInstructions: text("cos_instructions").notNull().default(""),
  description: text("description").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .default(sql`(unixepoch('subsec') * 1000)`),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .default(sql`(unixepoch('subsec') * 1000)`),
});

/** タスクが利用する Wiki の選び方（#550）。 */
export const TASK_WIKI_MODES = ["environment", "task", "both"] as const;
export type TaskWikiMode = (typeof TASK_WIKI_MODES)[number];

/** タスクの欄を最後に書いた経路・名前・日時・変更元の会話（#851）。 */
export type TaskFieldEdit = {
  source: TaskEventSource;
  edited_by: string | null;
  edited_at: string;
  /** 会話のツール（source: "chat"）から更新したときの会話 ID。 */
  chat_id?: string | null;
  /** 会話のツール（source: "chat"）から更新したときのスレッド ID（group_id）。 */
  thread_id?: string | null;
};

export type TaskFieldEdits = Partial<
  Record<"description" | "progress_note" | "status", TaskFieldEdit>
>;

/** 複数のスレッドをまとめる単位。1 つの環境に属する。 */
export const tasks = sqliteTable(
  "tasks",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    /**
     * 所属する環境。既存の行に後から足した列なので DB では null を許すが、アプリは必ず設定する。
     */
    environmentId: text("environment_id").references(() => environments.id),
    /**
     * 参照する Wiki。所属する環境の Wiki の写しで、環境の Wiki を変えたとき・環境を移したときに
     * リポジトリが合わせる（列を外すには表の作り直しが要るので、写しとして残している）。
     * 環境が Wiki を使わなければ null（#232）。
     */
    wikiId: text("wiki_id").references(() => wikis.id),
    /** タスク限定 Wiki。設定をオフにしても Wiki と履歴は保持する。 */
    taskWikiId: text("task_wiki_id").references(() => wikis.id),
    additionalDirectories: text("additional_directories", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default([]),
    useTaskWiki: integer("use_task_wiki", { mode: "boolean" })
      .notNull()
      .default(false),
    /**
     * 利用する Wiki の設定（#550）。
     * environment: 環境の Wiki / task: タスク限定 Wiki / both: 両方を併用。
     */
    wikiMode: text("wiki_mode", { enum: TASK_WIKI_MODES })
      .notNull()
      .default("environment"),
    /** 回答から用語ページを自動で作るか（回答ごとに Claude を追加で呼び出す）。 */
    autoTerms: integer("auto_terms", { mode: "boolean" })
      .notNull()
      .default(true),
    /** 進捗の状態。既存のタスクは未着手として扱う。 */
    status: text("status", { enum: TASK_STATUSES })
      .notNull()
      .default("not_started"),
    /** スヌーズの終了日時と終了後の状態（#325）。予約がなければ null。 */
    snoozedUntil: integer("snoozed_until", { mode: "timestamp_ms" }),
    snoozeTarget: text("snooze_target", { enum: SNOOZE_TARGETS }),
    /** 満了時の進捗変更。確認済みになるまで保持する（#582）。 */
    snoozeExpiry: text("snooze_expiry", { mode: "json" }).$type<SnoozeExpiry>(),
    /** 進捗メモ（任意）。 */
    progressNote: text("progress_note").notNull().default(""),
    fieldEdits: text("field_edits", { mode: "json" }).$type<TaskFieldEdits>(),
    /** 完了期限。時刻を持たない YYYY-MM-DD の日付（#305）。 */
    dueDate: text("due_date"),
    /** 開始日時（#443）。その日に取り組むタスクを予定として時刻順に見るのに使う。未設定は null。 */
    startAt: integer("start_at", { mode: "timestamp_ms" }),
    /** 優先度（#316）。未設定は null。 */
    priority: text("priority", { enum: TASK_PRIORITIES }),
    /** 状態・進捗メモを最後に変えた日時。まだ変えていなければ null。 */
    progressUpdatedAt: integer("progress_updated_at", { mode: "timestamp_ms" }),
    /**
     * アーカイブした日時。アーカイブしていなければ null（#241）。
     * 進捗の状態とは別に持ち、復元すると元の状態のまま通常の一覧に戻る。
     */
    archivedAt: integer("archived_at", { mode: "timestamp_ms" }),
    /** 未所属のスレッドのツールで作ったときの、作成元スレッド。 */
    createdFromGroupId: text("created_from_group_id"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch('subsec') * 1000)`),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch('subsec') * 1000)`),
  },
  (table) => [
    index("tasks_environment_id_idx").on(table.environmentId),
    index("tasks_snoozed_until_idx").on(table.snoozedUntil),
  ],
);

/** 会話に使える AI（#265）。 */
export const AGENT_IDS = ["claude-code", "codex", "copilot"] as const;
export type AgentId = (typeof AGENT_IDS)[number];

export const chats = sqliteTable(
  "chats",
  {
    id: text("id").primaryKey(),
    /** 所属するタスク。未所属なら null。タスクを消すと未所属に戻る。 */
    taskId: text("task_id").references(() => tasks.id, {
      onDelete: "set null",
    }),
    /** 未所属のときの環境。タスクに属している間はタスクの環境を使う。 */
    environmentId: text("environment_id").references(() => environments.id, {
      onDelete: "set null",
    }),
    /** ページを削除した後も履歴を開けるよう、外部キーにはしない。 */
    wikiPageId: text("wiki_page_id"),
    title: text("title").notNull().default(""),
    /**
     * 会話に使う AI（#265）。最初の送信の前に選び、以降は変えない。
     * 以前からの会話は Claude Code の会話として扱う。
     */
    agent: text("agent", { enum: AGENT_IDS }).notNull().default("claude-code"),
    /** resume するセッション ID（Codex ではスレッド ID）。最初の送信まではない。 */
    sessionId: text("session_id"),
    model: text("model").notNull().default("default"),
    effort: text("effort"),
    /** Codex の Fast モードを使うか。Codex 以外の会話では false。 */
    fastMode: integer("fast_mode", { mode: "boolean" })
      .notNull()
      .default(false),
    cwd: text("cwd").notNull(),
    autoCompact: integer("auto_compact", { mode: "boolean" })
      .notNull()
      .default(false),
    lastCompactedMessageId: text("last_compacted_message_id"),
    /**
     * 未所属のスレッドで Claude Code に渡す追加のディレクトリ（#509）。スレッドのすべての会話に同じ値を持つ。
     * タスクに属している間は使わず、環境のディレクトリを渡す（未所属に戻したらまた使う）。
     */
    additionalDirectories: text("additional_directories", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default([]),
    unreadToken: text("unread_token"),
    status: text("status", { enum: CHAT_STATUSES }).notNull().default("idle"),
    /**
     * スレッド（会話のまとまり）の ID（#76）。元の会話では自分の id。
     * サイドバーにはスレッドごとに 1 行を出し、タイトル・タスク・作業ディレクトリはスレッドで共有する。
     */
    groupId: text("group_id").notNull().default(""),
    /** 分岐元の会話。元の会話では null。 */
    parentId: text("parent_id"),
    /** 分岐元で分岐点にした assistant メッセージの id。 */
    forkMessageId: text("fork_message_id"),
    /** 分岐元から引き継いだメッセージの数（これより後ろがこの会話で書いたメッセージ）。 */
    inheritedCount: integer("inherited_count").notNull().default(0),
    /** 分岐した会話の名前（最初の発言から作る）。元の会話では空。 */
    branchTitle: text("branch_title").notNull().default(""),
    /**
     * 分岐した会話の最初の送信で resume する分岐元のセッションと、巻き戻す地点（assistant uuid）。
     * 送信して自分のセッション（sessionId）ができるまで使う。
     */
    forkSessionId: text("fork_session_id"),
    forkFromUuid: text("fork_from_uuid"),
    /** この分岐だけをアーカイブした日時（#643）。元の会話では null。 */
    branchArchivedAt: integer("branch_archived_at", { mode: "timestamp_ms" }),
    /** 最後にこの会話を開いた日時（スレッドを開き直したときに表示する会話）。 */
    lastSelectedAt: integer("last_selected_at", { mode: "timestamp_ms" }),
    /**
     * スレッドをアーカイブした日時（#256）。スレッド（groupId が同じ会話）の全会話に同じ値を持つ。
     * アーカイブしていなければ null。
     */
    archivedAt: integer("archived_at", { mode: "timestamp_ms" }),
    /**
     * 最後に取れたコンテキストの使用量（#245）。回答のあとに Agent SDK の getContextUsage で取る。
     * まだ取れていなければ null。
     */
    contextUsage: text("context_usage", { mode: "json" }).$type<ContextUsage>(),
    /**
     * タスク管理スレッドなら、管理するタスク（#391）。タスクごとに 1 本で、タスクの更新イベントを受け取る。
     * 通常のスレッドの一覧には出さず、タスクの概要から開く。タスクを消すと null（通常のスレッドに戻る）。
     */
    managesTaskId: text("manages_task_id").references(() => tasks.id, {
      onDelete: "set null",
    }),
    /** 予約したメッセージの送信を止めているか（停止・エラーのあと。#102）。 */
    queuePaused: integer("queue_paused", { mode: "boolean" })
      .notNull()
      .default(false),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch('subsec') * 1000)`),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch('subsec') * 1000)`),
  },
  (table) => [
    index("chats_updated_at_idx").on(table.updatedAt),
    index("chats_task_id_idx").on(table.taskId),
    index("chats_group_id_idx").on(table.groupId),
    uniqueIndex("chats_manages_task_idx")
      .on(table.managesTaskId)
      .where(sql`${table.managesTaskId} IS NOT NULL`),
    index("chats_task_wiki_page_idx")
      .on(table.taskId, table.wikiPageId)
      .where(
        sql`${table.parentId} IS NULL AND ${table.wikiPageId} IS NOT NULL`,
      ),
  ],
);

export const messages = sqliteTable(
  "messages",
  {
    /** UIMessage の id。 */
    id: text("id").primaryKey(),
    chatId: text("chat_id")
      .notNull()
      .references(() => chats.id, { onDelete: "cascade" }),
    /** 会話内での順番（0 始まり）。 */
    seq: integer("seq").notNull(),
    role: text("role", { enum: ["user", "assistant"] }).notNull(),
    /** UIMessage の parts（JSON）。 */
    parts: text("parts", { mode: "json" }).notNull().$type<unknown[]>(),
    /** UIMessage の metadata（usage、costUsd など。JSON）。 */
    metadata: text("metadata", { mode: "json" }).$type<unknown>(),
    /**
     * assistant 行: そのターンで最後に届いた assistant メッセージの uuid。
     * 再生成・編集の分岐点に使う（docs/spikes/session-branching.md）。
     */
    sdkUuid: text("sdk_uuid"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch('subsec') * 1000)`),
  },
  (table) => [uniqueIndex("messages_chat_seq_idx").on(table.chatId, table.seq)],
);

/** 会話ごとの作業サマリと、反映済み履歴の範囲（#581）。 */
export const threadWorkSummaries = sqliteTable("thread_work_summaries", {
  chatId: text("chat_id")
    .primaryKey()
    .references(() => chats.id, { onDelete: "cascade" }),
  summary: text("summary").notNull(),
  messageCount: integer("message_count").notNull(),
  historyHash: text("history_hash").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

/** Wiki のページ（Markdown）。Wiki を消すと一緒に消える。 */
export const wikiPages = sqliteTable(
  "wiki_pages",
  {
    /** 安定したページ ID（回答からのリンクに使う）。 */
    id: text("id").primaryKey(),
    wikiId: text("wiki_id")
      .notNull()
      .references(() => wikis.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    /** 別名（JSON の文字列配列）。関連ページの照合とリンクに使う。 */
    aliases: text("aliases", { mode: "json" })
      .notNull()
      .$type<string[]>()
      .default(sql`'[]'`),
    /** マージしたノートは元の行を保持する。転送先は版にも記録する。 */
    mergedIntoPageId: text("merged_into_page_id"),
    /** Markdown の本文。 */
    body: text("body").notNull().default(""),
    sections: text("sections", { mode: "json" })
      .$type<SectionState[]>()
      .notNull()
      .default(sql`'[]'`),
    /** 作られ方。auto は回答からの自動作成（#80）。 */
    origin: text("origin", { enum: ["manual", "auto"] })
      .notNull()
      .default("manual"),
    /** 自動作成の元になった会話と回答。会話を消すと null になる。 */
    sourceChatId: text("source_chat_id").references(() => chats.id, {
      onDelete: "set null",
    }),
    sourceMessageId: text("source_message_id"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch('subsec') * 1000)`),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch('subsec') * 1000)`),
  },
  (table) => [
    index("wiki_pages_wiki_id_idx").on(table.wikiId),
    index("wiki_pages_merged_into_idx").on(table.mergedIntoPageId),
  ],
);

/** 版を作った操作（#166）。 */
export const WIKI_VERSION_OPS = [
  /** 履歴を記録する前からあったページ（マイグレーションで記録）。 */
  "baseline",
  /** ページの作成・更新・削除。 */
  "change",
  /** 元に戻す。reverts の変更をまとめて戻す。 */
  "undo",
  /** やり直す。reverts の変更をもう一度当てる。 */
  "redo",
  /** 過去の版・チェックポイントへの復元。 */
  "restore",
] as const;
export type WikiVersionOp = (typeof WIKI_VERSION_OPS)[number];

/** 変更の出どころ（#166）。 */
export const WIKI_VERSION_ACTORS = [
  /** 利用者（Wiki 画面の編集・復元・元に戻す）。 */
  "user",
  /** Claude（タスクのスレッドから wiki ツールで編集・作成）。 */
  "claude",
  /** 回答からの用語ノートの自動作成。 */
  "auto",
  /** 回答・ノートの選択範囲からのノート作成。 */
  "selection",
  /** 履歴を記録する前の状態。 */
  "system",
  /**
   * Claude Desktop（`monet mcp` の MCP ツールで編集・作成。#212）。
   * 列は text なので、値を足してもマイグレーションは要らない。
   */
  "claude_desktop",
] as const;
export type WikiVersionActor = (typeof WIKI_VERSION_ACTORS)[number];

/**
 * Wiki ページの版（#166）。作成・更新・削除のたびに、変更後の状態を 1 行追加する。
 * seq は Wiki をまたいで単調に増え、チェックポイントの時点の状態を求めるのに使う。
 * ページを消しても版は残す（削除したページも復元できる）。Wiki を消すと一緒に消える。
 */
export const wikiPageVersions = sqliteTable(
  "wiki_page_versions",
  {
    seq: integer("seq").primaryKey({ autoIncrement: true }),
    wikiId: text("wiki_id")
      .notNull()
      .references(() => wikis.id, { onDelete: "cascade" }),
    pageId: text("page_id").notNull(),
    title: text("title").notNull(),
    aliases: text("aliases", { mode: "json" })
      .notNull()
      .$type<string[]>()
      .default(sql`'[]'`),
    body: text("body").notNull().default(""),
    sections: text("sections", { mode: "json" })
      .$type<SectionState[]>()
      .notNull()
      .default(sql`'[]'`),
    mergedIntoPageId: text("merged_into_page_id"),
    /** この版でページが削除されたか（title などは削除直前の内容）。 */
    deleted: integer("deleted", { mode: "boolean" }).notNull().default(false),
    /** ページの属性（復元するときに戻す）。 */
    origin: text("origin", { enum: ["manual", "auto"] })
      .notNull()
      .default("manual"),
    sourceChatId: text("source_chat_id"),
    sourceMessageId: text("source_message_id"),
    op: text("op", { enum: WIKI_VERSION_OPS }).notNull(),
    actor: text("actor", { enum: WIKI_VERSION_ACTORS }).notNull(),
    /** 一緒に元に戻す変更のまとまり（1 回の保存・1 回の回答・1 回の復元）。 */
    batchId: text("batch_id").notNull(),
    /** undo / redo の対象のまとまり。 */
    reverts: text("reverts"),
    /** 変更した会話・回答・ツール（Claude の編集、回答からの作成）。会話を消しても残す。 */
    chatId: text("chat_id"),
    messageId: text("message_id"),
    tool: text("tool"),
    /** 復元の元（版の seq、またはチェックポイントの id）。 */
    restoredFrom: text("restored_from"),
    visualizationSeq: integer("visualization_seq").notNull().default(0),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch('subsec') * 1000)`),
  },
  (table) => [
    index("wiki_page_versions_page_idx").on(table.pageId, table.seq),
    index("wiki_page_versions_wiki_idx").on(table.wikiId, table.seq),
    index("wiki_page_versions_batch_idx").on(table.batchId),
    index("wiki_page_versions_message_idx").on(table.messageId),
  ],
);

export type WikiPageVersionRow = typeof wikiPageVersions.$inferSelect;

/**
 * Wiki 全体のチェックポイント（#166）。seq までの版で、Wiki 全体の状態を表す。
 * 名前を付けて作るほか、Claude が Wiki を変更する回答の前に自動で作る。
 */
export const wikiCheckpoints = sqliteTable(
  "wiki_checkpoints",
  {
    id: text("id").primaryKey(),
    wikiId: text("wiki_id")
      .notNull()
      .references(() => wikis.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** 自動で作ったか（Claude の変更の前）。 */
    auto: integer("auto", { mode: "boolean" }).notNull().default(false),
    /** この時点までの版（これより後の版は含まない）。 */
    seq: integer("seq").notNull(),
    /** 自動で作ったときの会話と、その回答の変更のまとまり。 */
    chatId: text("chat_id"),
    batchId: text("batch_id"),
    visualizationSeq: integer("visualization_seq").notNull().default(0),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch('subsec') * 1000)`),
  },
  (table) => [index("wiki_checkpoints_wiki_idx").on(table.wikiId)],
);

export type WikiCheckpointRow = typeof wikiCheckpoints.$inferSelect;

/**
 * Wiki ページへの質問と回答から作った Q&A（#159）。ページの本文の下に出す。
 * 「このページについて質問」の会話の回答ごとに 1 つ作り、タスクとページの組ごとに見せる
 * （Wiki を共有していても、ほかのタスクの Q&A は混ぜない）。元の会話を消すと一緒に消える。
 */
export const wikiPageQas = sqliteTable(
  "wiki_page_qas",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    /** ページを削除しても会話の履歴とともに残すよう、外部キーにはしない（chats.wikiPageId と同じ）。 */
    wikiPageId: text("wiki_page_id").notNull(),
    chatId: text("chat_id")
      .notNull()
      .references(() => chats.id, { onDelete: "cascade" }),
    /** 元の回答（assistant メッセージ）の id。同じ回答から 2 つ作らない。 */
    messageId: text("message_id").notNull(),
    /** 会話を開かなくても意味が分かるように整えた質問。 */
    question: text("question").notNull(),
    /** 元の回答に沿って要約した回答。 */
    answer: text("answer").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch('subsec') * 1000)`),
  },
  (table) => [
    uniqueIndex("wiki_page_qas_message_idx").on(table.messageId),
    index("wiki_page_qas_task_page_idx").on(table.taskId, table.wikiPageId),
  ],
);

export type WikiPageQaRow = typeof wikiPageQas.$inferSelect;

/** タスクの関連リンク（GitHub リポジトリ・設計資料など、繰り返し開く URL）。 */
export const taskLinks = sqliteTable(
  "task_links",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    /** http / https の URL。 */
    url: text("url").notNull(),
    /** 表示名。無ければ URL を表示する。 */
    label: text("label"),
    /** 利用者が保存したプレビュー用の説明。 */
    description: text("description"),
    /** 同じタスクの中で、最近ピン留めしたリンクほど大きい。 */
    pinOrder: integer("pin_order"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch('subsec') * 1000)`),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch('subsec') * 1000)`),
  },
  (table) => [index("task_links_task_id_idx").on(table.taskId)],
);

/**
 * MCP で作ったタスクの、作成時の作業の開始（#503）。
 * - `pending`: 始めるのを待っている（monet のサーバが拾って始める。同時生成の上限に当たったら待つ）
 * - `starting`: サーバが始めている（推奨アクションを作っているなど）
 * - `started`: 始めた（chatId のスレッド）
 * - `failed`: 始められなかった（reason。タスクは残す）
 */
export const TASK_AUTO_START_STATES = [
  "pending",
  "starting",
  "started",
  "failed",
] as const;
export type TaskAutoStartState = (typeof TASK_AUTO_START_STATES)[number];

/** 作成時に始める作業（推奨アクションの 1 件目。#483・#503・#607）。既存の DB 行の互換のため "goal" も型に残す。 */
export const TASK_AUTO_START_VIAS = ["goal", "recommendation"] as const;
export type TaskAutoStartVia = (typeof TASK_AUTO_START_VIAS)[number];

/** タスクごとに 1 行。主キーで、同じタスクの作業を重ねて始めないようにする（#503）。 */
export const taskAutoStarts = sqliteTable(
  "task_auto_starts",
  {
    taskId: text("task_id")
      .primaryKey()
      .references(() => tasks.id, { onDelete: "cascade" }),
    state: text("state", { enum: TASK_AUTO_START_STATES })
      .notNull()
      .default("pending"),
    /** 始めた（始めようとした）作業。始める前は null。 */
    via: text("via", { enum: TASK_AUTO_START_VIAS }),
    /** 始めたスレッド。 */
    chatId: text("chat_id"),
    /** 推奨アクションで始めたときの、実行した候補の名前。 */
    actionTitle: text("action_title"),
    /** 始められなかった理由。 */
    reason: text("reason"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch('subsec') * 1000)`),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch('subsec') * 1000)`),
  },
  (table) => [index("task_auto_starts_state_idx").on(table.state)],
);

export type TaskAutoStartRow = typeof taskAutoStarts.$inferSelect;

/**
 * タスクのチェックリストのチェック項目（#501）。状態・スレッドを持たない、本文と完了だけの小さな作業。
 * 入れ子は持たない。タスクを削除したら一緒に削除する。
 */
export const taskChecklistItems = sqliteTable(
  "task_checklist_items",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    body: text("body").notNull(),
    done: integer("done", { mode: "boolean" }).notNull().default(false),
    /** 並び順（小さいほど上）。 */
    position: integer("position").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch('subsec') * 1000)`),
    /** 本文・完了・並び順を最後に変えた日時（画面が読み直すかの目印）。 */
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch('subsec') * 1000)`),
    /** 完了した日時。未完了なら null。 */
    completedAt: integer("completed_at", { mode: "timestamp_ms" }),
  },
  (table) => [index("task_checklist_items_task_id_idx").on(table.taskId)],
);

export type TaskChecklistItemRow = typeof taskChecklistItems.$inferSelect;

/**
 * タグ（#361）。環境をまたいで共有する、タスクを横断的に分類する印。
 * 説明は、どんなタスクに付けるタグかを書く（自動割り当ての判断材料になる）。
 */
export const tags = sqliteTable(
  "tags",
  {
    id: text("id").primaryKey(),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch('subsec') * 1000)`),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch('subsec') * 1000)`),
  },
  (table) => [uniqueIndex("tags_title_idx").on(table.title)],
);

export type TagRow = typeof tags.$inferSelect;

export const TAG_ORIGINS = ["user", "auto"] as const;
export type TagOrigin = (typeof TAG_ORIGINS)[number];

/** タスクに割り当てたタグ（#361）。出どころ（利用者が付けた・自動で付いた）を区別して記録する。 */
export const taskTags = sqliteTable(
  "task_tags",
  {
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    tagId: text("tag_id")
      .notNull()
      .references(() => tags.id, { onDelete: "cascade" }),
    origin: text("origin", { enum: TAG_ORIGINS }).notNull().default("user"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch('subsec') * 1000)`),
  },
  (table) => [
    primaryKey({ columns: [table.taskId, table.tagId] }),
    index("task_tags_tag_id_idx").on(table.tagId),
  ],
);

export type TaskTagRow = typeof taskTags.$inferSelect;

export const QUEUE_STATUSES = ["pending", "sending", "held"] as const;
export type QueueStatus = (typeof QUEUE_STATUSES)[number];

/**
 * 生成中に予約したメッセージ（#102）。会話（chats の行）ごとに、追加した順に 1 件ずつ送る。
 * 送るときは id をそのまま発話の id にするので、送信済みかどうかを発話の有無で確かめられる。
 */
export const queuedMessages = sqliteTable(
  "queued_messages",
  {
    id: text("id").primaryKey(),
    chatId: text("chat_id")
      .notNull()
      .references(() => chats.id, { onDelete: "cascade" }),
    /** 送る順番。 */
    position: integer("position").notNull(),
    /** 送る発話の parts（JSON）。 */
    parts: text("parts", { mode: "json" }).notNull().$type<unknown[]>(),
    /**
     * pending: 送信待ち / sending: 送信中 /
     * held: 送信済みか分からない（サーバ再起動時の送信中など）。利用者に確かめてもらう
     */
    status: text("status", { enum: QUEUE_STATUSES })
      .notNull()
      .default("pending"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch('subsec') * 1000)`),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch('subsec') * 1000)`),
  },
  (table) => [index("queued_messages_chat_id_idx").on(table.chatId)],
);

export type TaskRow = typeof tasks.$inferSelect;
export type EnvironmentRow = typeof environments.$inferSelect;
export type QueuedMessageRow = typeof queuedMessages.$inferSelect;
export type TaskLinkRow = typeof taskLinks.$inferSelect;
export type WikiPageRow = typeof wikiPages.$inferSelect;
export type WikiRow = typeof wikis.$inferSelect;
export type ChatRow = typeof chats.$inferSelect;
export type MessageRow = typeof messages.$inferSelect;

export const ROUTINE_RUN_STATUSES = [
  "running",
  "succeeded",
  "failed",
  "interrupted",
  "skipped",
] as const;

export const routines = sqliteTable(
  "routines",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    prompt: text("prompt").notNull(),
    frequency: text("frequency", { enum: ROUTINE_FREQUENCIES }).notNull(),
    localStart: text("local_start").notNull(),
    timeZone: text("time_zone").notNull(),
    continueThread: integer("continue_thread", { mode: "boolean" })
      .notNull()
      .default(false),
    weekdays: text("weekdays", { mode: "json" }).$type<number[]>(),
    activeHours: text("active_hours", { mode: "json" }).$type<number[]>(),
    environmentId: text("environment_id").references(() => environments.id, {
      onDelete: "set null",
    }),
    model: text("model").notNull(),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    nextRunAt: integer("next_run_at"),
    /** 既存スレッドへ紐づける場合の会話 ID（#852）。 */
    targetChatId: text("target_chat_id"),
    /** 通常実行か、条件達成で終了する監視モードか（#852）。 */
    mode: text("mode", { enum: ROUTINE_MODES }).notNull().default("normal"),
    /** `frequency === "interval"` のときの実行間隔（分、最小 5。#852）。 */
    intervalMinutes: integer("interval_minutes"),
    /** 監視モードの最大チェック回数（#852）。 */
    maxRuns: integer("max_runs"),
    /** 監視モードの期限（epoch ms。#852）。 */
    expiresAt: integer("expires_at"),
    /** 実行済みの監視チェック回数（#852）。 */
    runCount: integer("run_count").notNull().default(0),
  },
  (table) => [
    index("routines_next_run_idx").on(table.nextRunAt),
    index("routines_target_chat_idx").on(table.targetChatId),
  ],
);

export type RoutineSnapshot = {
  continueThread?: boolean;
  /** 停止中の予定を復帰時に実行した回。 */
  catchUp?: boolean;
  name: string;
  prompt: string;
  timeZone: string;
  environmentId: string | null;
  model: string;
  targetChatId?: string | null;
  mode?: RoutineMode;
  intervalMinutes?: number | null;
  maxRuns?: number | null;
  expiresAt?: number | null;
};

export const routineRuns = sqliteTable(
  "routine_runs",
  {
    /** 会話を削除しても実行先の記録を残す。 */
    chatId: text("chat_id"),
    id: text("id").primaryKey(),
    routineId: text("routine_id")
      .notNull()
      .references(() => routines.id, { onDelete: "cascade" }),
    scheduledAt: integer("scheduled_at").notNull(),
    createdAt: integer("created_at").notNull(),
    manual: integer("manual", { mode: "boolean" }).notNull(),
    status: text("status", { enum: ROUTINE_RUN_STATUSES }).notNull(),
    detail: text("detail"),
    ownerPid: integer("owner_pid"),
    settings: text("settings", { mode: "json" })
      .$type<RoutineSnapshot>()
      .notNull(),
  },
  (table) => [
    index("routine_runs_chat_idx").on(table.chatId),
    index("routine_runs_routine_idx").on(table.routineId, table.createdAt),
    uniqueIndex("routine_runs_scheduled_idx")
      .on(table.routineId, table.scheduledAt)
      .where(sql`${table.manual} = 0`),
    uniqueIndex("routine_runs_active_idx")
      .on(table.routineId)
      .where(sql`${table.status} = 'running'`),
  ],
);

export type RoutineRow = typeof routines.$inferSelect;
export type RoutineRunRow = typeof routineRuns.$inferSelect;

/**
 * アプリ全体で 1 つだけ持つ値（キーごとに JSON）。
 * - `rate_limit`: 最後に観測した利用枠（#116）
 * - `chat_defaults`: 新規スレッドの初期値にする、最後に選んだモデルと effort（#164）
 */
export const appState = sqliteTable("app_state", {
  key: text("key").primaryKey(),
  value: text("value", { mode: "json" }).notNull().$type<unknown>(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

/** 進捗の状態の変更の依頼の状態（#372）。 */
export const TASK_STATUS_REQUEST_STATES = [
  /** タスク管理スレッドの予約に積んだ（まだ送っていない。取り消せる）。 */
  "queued",
  /** タスク管理スレッドに送った（回答の途中）。 */
  "sent",
  /** タスクの状態が依頼した値になった。 */
  "applied",
  /** ターンが終わっても状態が変わらなかった・回答がエラーで終わった。 */
  "failed",
  /** 送る前に取り消した。 */
  "cancelled",
] as const;
export type TaskStatusRequestState =
  (typeof TASK_STATUS_REQUEST_STATES)[number];

/**
 * 進捗の状態の変更の依頼（#372）。画面からの状態の変更を、タスク管理スレッドの AI に頼んでいた。
 * #391 で廃止し（画面からの変更は monet がすぐ保存する）、表は記録として残している。
 * id はタスク管理スレッドに積む予約（と、送った発話）の id にも使う。
 */
export const taskStatusRequests = sqliteTable(
  "task_status_requests",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    fromStatus: text("from_status", { enum: TASK_STATUSES }).notNull(),
    toStatus: text("to_status", { enum: TASK_STATUSES }).notNull(),
    /** 変更の理由（任意）。 */
    reason: text("reason").notNull().default(""),
    state: text("state", { enum: TASK_STATUS_REQUEST_STATES })
      .notNull()
      .default("queued"),
    /** 依頼を送るタスク管理スレッド。 */
    chatId: text("chat_id").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch('subsec') * 1000)`),
    /** 結果（applied・failed・cancelled）が決まった日時。 */
    resolvedAt: integer("resolved_at", { mode: "timestamp_ms" }),
    /** 失敗の表示を利用者が閉じた日時。閉じるまで画面に失敗を出す。 */
    dismissedAt: integer("dismissed_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    index("task_status_requests_task_id_idx").on(table.taskId),
    // 1 つのタスクで同時に処理中にできる依頼は 1 件
    uniqueIndex("task_status_requests_active_task_idx")
      .on(table.taskId)
      .where(sql`${table.state} in ('queued', 'sent')`),
  ],
);

export type TaskStatusRequestRow = typeof taskStatusRequests.$inferSelect;

/**
 * タスクの文章から AI が読み取った日時の記述の 1 件（#445）。日付は画面で、利用者のローカル時刻で決める
 * （年のない日付は今日以降でいちばん近い日。曜日が日付と合わなければ候補にしない）。
 */
export type SnoozeReadDate = {
  /** もとになった記述（例: 「最終面接 12/11（金）13:00〜14:00」）。 */
  source: string;
  /** 書いてあった年。無ければ null。 */
  year: number | null;
  month: number;
  day: number;
  /** 時刻（24 時間制）。無ければ null（その日の 0:00）。 */
  hour: number | null;
  minute: number | null;
  /** 書いてあった曜日（「日月火水木金土」の 1 文字）。無ければ null。 */
  weekday: string | null;
};

/**
 * スヌーズの終了日時の候補（#445）。タスクの名前・説明・進捗メモ・ゴールに書いてある日時を AI で読み取ったもの。
 * タスクごとに最新の 1 組だけを持つ。
 */
export const taskSnoozeSuggestions = sqliteTable("task_snooze_suggestions", {
  taskId: text("task_id")
    .primaryKey()
    .references(() => tasks.id, { onDelete: "cascade" }),
  /** 読み取った日時の記述（0 件のこともある）。 */
  dates: text("dates", { mode: "json" })
    .$type<SnoozeReadDate[]>()
    .notNull()
    .default(sql`'[]'`),
  /** 作ったときのタスクの内容と日付の印。今と違えば作り直す。 */
  basis: text("basis").notNull(),
  generatedAt: integer("generated_at", { mode: "timestamp_ms" }).notNull(),
});

/** 推奨アクションの 1 件（#437）。画面に出すタイトルと、AI に送る依頼の本文。 */
export type RecommendedAction = {
  id: string;
  title: string;
  prompt: string;
  reason?: string;
  /** 同じ操作を尋ねた、直前の回答中の確認事項（#838）。 */
  clarification?: string;
  /** スレッドを移す候補。prompt は画面に出す操作の説明。 */
  moveToTaskId?: string;
  /**
   * 表示中の会話を Claude Desktop で開く候補（#742）。Claude Code では扱えない Artifact の操作が要るときに出す。
   * prompt は画面に出す操作の説明。スレッドの推奨アクションだけで使う。
   */
  openInDesktop?: true;
};

/**
 * タスク概要の「推奨アクション」（#437）。進捗メモとタスクのスレッドのやりとりから AI が作った、
 * 次に AI に依頼するとよい作業の候補。タスクごとに最新の 1 組だけを持つ。
 */
export const taskRecommendations = sqliteTable("task_recommendations", {
  taskId: text("task_id")
    .primaryKey()
    .references(() => tasks.id, { onDelete: "cascade" }),
  /** 候補（0 件のこともある）。 */
  actions: text("actions", { mode: "json" })
    .$type<RecommendedAction[]>()
    .notNull()
    .default(sql`'[]'`),
  /** 作ったときのタスクとスレッドの状態の印。今の状態と違えば作り直す。 */
  basis: text("basis").notNull(),
  generatedAt: integer("generated_at", { mode: "timestamp_ms" }).notNull(),
});

/**
 * スレッド（会話）ごとの「推奨アクション」（#457）。その会話のやりとりとタスクの情報から AI が作った、
 * この会話の続きとして次に AI に依頼するとよい作業の候補。会話ごとに最新の 1 組だけを持つ。
 */
export const chatRecommendations = sqliteTable("chat_recommendations", {
  chatId: text("chat_id")
    .primaryKey()
    .references(() => chats.id, { onDelete: "cascade" }),
  /** 候補（0 件のこともある）。 */
  actions: text("actions", { mode: "json" })
    .$type<RecommendedAction[]>()
    .notNull()
    .default(sql`'[]'`),
  /** 作ったときの会話とタスクの状態の印。今の状態と違えば作り直す。 */
  basis: text("basis").notNull(),
  generatedAt: integer("generated_at", { mode: "timestamp_ms" }).notNull(),
});

/** 推奨アクションの対象（#508）。タスク概要（#437）か、スレッド（会話。#457）か。 */
export const RECOMMENDATION_KINDS = ["task", "chat"] as const;
export type RecommendationKind = (typeof RECOMMENDATION_KINDS)[number];

/** 推奨アクション履歴の成否（#790）。既存の行は `succeeded`。 */
export const RECOMMENDATION_HISTORY_STATUSES = ["succeeded", "failed"] as const;
export type RecommendationHistoryStatus =
  (typeof RECOMMENDATION_HISTORY_STATUSES)[number];

/**
 * 推奨アクションの履歴（#508）。作るたびに 1 行を追記し、上書きしない（材料が変わらず作り直さなかったときは足さない）。
 * 今の候補の表示と作り直すかの判断は、これまでどおり task_recommendations・chat_recommendations で行う。
 * 生成・読み取り・保存に失敗したときも `status: "failed"` として 1 行残す（#790）。
 * タスクを削除したら、そのタスクの履歴も削除する。会話を削除したら、その会話の推奨アクションの履歴も削除する。
 */
export const recommendationHistory = sqliteTable(
  "recommendation_history",
  {
    id: text("id").primaryKey(),
    kind: text("kind", { enum: RECOMMENDATION_KINDS }).notNull(),
    /** 対象のタスク（スレッドの推奨アクションでは、作ったときに会話が属していたタスク）。 */
    taskId: text("task_id").references(() => tasks.id, {
      onDelete: "cascade",
    }),
    /** 対象の会話（スレッドの推奨アクションのときだけ）。 */
    chatId: text("chat_id").references(() => chats.id, {
      onDelete: "cascade",
    }),
    /** 作ったときの材料の印（task_recommendations・chat_recommendations の basis と同じもの）。 */
    basis: text("basis").notNull(),
    /** 作った候補（0 件でも残す）。 */
    actions: text("actions", { mode: "json" })
      .$type<RecommendedAction[]>()
      .notNull()
      .default(sql`'[]'`),
    /** 候補を生成した呼び出しで実際に使ったモデル ID（未記録の既存履歴は null。#612）。 */
    model: text("model"),
    /** 候補を生成したテンプレートを識別するプロンプトバージョン（未記録の既存履歴は null。#612）。 */
    promptVersion: text("prompt_version"),
    /** 成否（#790）。既存の行は `succeeded`。 */
    status: text("status", { enum: RECOMMENDATION_HISTORY_STATUSES })
      .notNull()
      .default("succeeded"),
    /** 失敗した理由（成功時は null。#790）。 */
    error: text("error"),
    /** モデルが返した生の出力（読めなかったときの原因調査用。#790）。 */
    rawOutput: text("raw_output"),
    /** 生成し終えた日時。 */
    generatedAt: integer("generated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("recommendation_history_task_id_idx").on(table.taskId),
    index("recommendation_history_chat_id_idx").on(table.chatId),
  ],
);

export type RecommendationHistoryRow =
  typeof recommendationHistory.$inferSelect;

/**
 * 推奨アクションの候補を実行した記録（#508）。履歴の 1 行の候補（actionId）ごとに、実行した日時と送り先の会話を持つ。
 * 送り先の会話を削除したら、送り先は空（null）にする。
 */
export const recommendationRuns = sqliteTable(
  "recommendation_runs",
  {
    id: text("id").primaryKey(),
    historyId: text("history_id")
      .notNull()
      .references(() => recommendationHistory.id, { onDelete: "cascade" }),
    /** 実行した候補（履歴の actions の id）。 */
    actionId: text("action_id").notNull(),
    /** 送り先の会話（新しいスレッドの会話か、既存のスレッドの会話）。 */
    chatId: text("chat_id").references(() => chats.id, {
      onDelete: "set null",
    }),
    executedAt: integer("executed_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [index("recommendation_runs_history_id_idx").on(table.historyId)],
);

export type RecommendationRunRow = typeof recommendationRuns.$inferSelect;

/**
 * 推奨アクションへのフィードバック（#611）。候補ごとに「どう提案してほしかったか」を記録する。
 * 提案履歴（#508・#612）とひも付け、履歴が無い既存候補でも送信時の提案内容を保持する。
 */
export const recommendationFeedback = sqliteTable(
  "recommendation_feedback",
  {
    id: text("id").primaryKey(),
    kind: text("kind", { enum: RECOMMENDATION_KINDS }).notNull(),
    /** 対応する提案履歴の行（履歴が無い既存候補や削除後は null）。 */
    historyId: text("history_id").references(() => recommendationHistory.id, {
      onDelete: "set null",
    }),
    /** フィードバック対象の候補 id。 */
    actionId: text("action_id").notNull(),
    /** 対象のタスク（スレッドの推奨アクションでは、送信時に会話が属していたタスク）。 */
    taskId: text("task_id").references(() => tasks.id, {
      onDelete: "set null",
    }),
    /** 対象の会話（スレッドの推奨アクションのとき）。 */
    chatId: text("chat_id").references(() => chats.id, {
      onDelete: "set null",
    }),
    /** 送信時点の提案タイトル（再生成後や履歴なし候補でも比較できるよう保持する）。 */
    actionTitle: text("action_title").notNull(),
    /** 送信時点の依頼本文。 */
    actionPrompt: text("action_prompt").notNull(),
    /** 送信時点の推奨理由（無ければ null）。 */
    actionReason: text("action_reason"),
    /** 利用者が入力した「どう提案してほしかったか」の本文。 */
    comment: text("comment").notNull(),
    /** 送信日時。 */
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("recommendation_feedback_task_id_idx").on(table.taskId),
    index("recommendation_feedback_chat_id_idx").on(table.chatId),
    index("recommendation_feedback_history_id_idx").on(table.historyId),
    index("recommendation_feedback_created_at_idx").on(table.createdAt),
  ],
);

export type RecommendationFeedbackRow =
  typeof recommendationFeedback.$inferSelect;

/** 使用量の 1 モデル分（呼び出し 1 回で使った量。#489）。 */
export type UsageAmount = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  /** 費用の目安（USD）。分からなければ null（Codex・GitHub Copilot、記録を始める前からの会話など）。 */
  costUsd: number | null;
};

/**
 * Claude などを呼んだ 1 回ごとの使用量（#489）。会話の回答と、裏の処理（推奨アクション・タイトルなど）の両方。
 * タスク・会話を削除しても記録は残す（内訳では「削除したタスク」などと出す）。
 */
export const usageRecords = sqliteTable(
  "usage_records",
  {
    id: text("id").primaryKey(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    /** 処理の種類（src/usage/kinds.ts の UsageKind）。 */
    kind: text("kind").notNull(),
    /** 動かした AI（claude-code / codex / copilot）。 */
    agent: text("agent").notNull().default("claude-code"),
    taskId: text("task_id"),
    chatId: text("chat_id"),
    /** モデルごとの、この呼び出しで使った量。 */
    models: text("models", { mode: "json" })
      .$type<Record<string, UsageAmount>>()
      .notNull(),
    /** Claude Code のセッション（次に resume・fork したときの差の基準を探すのに使う）。 */
    sessionId: text("session_id"),
    /** このターンで最後に届いた assistant メッセージの uuid（fork の分岐点と照らす）。 */
    assistantUuid: text("assistant_uuid"),
    /** SDK が返した、セッションの累計（モデルごと）。次のターンの量は、これとの差で求める。 */
    totals: text("totals", { mode: "json" }).$type<
      Record<string, UsageAmount>
    >(),
  },
  (table) => [
    index("usage_records_created_at_idx").on(table.createdAt),
    index("usage_records_session_idx").on(table.sessionId),
  ],
);

export type UsageRecordRow = typeof usageRecords.$inferSelect;

export const evaluationCases = sqliteTable(
  "evaluation_cases",
  {
    id: text("id").primaryKey(),
    folderArchived: integer("folder_archived", { mode: "boolean" })
      .notNull()
      .default(false),
    environmentId: text("environment_id").references(() => environments.id, {
      onDelete: "set null",
    }),
    name: text("name").notNull(),
    expected: text("expected").notNull(),
    snapshot: text("snapshot", { mode: "json" })
      .$type<EvaluationSnapshot>()
      .notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("evaluation_cases_environment_idx").on(table.environmentId),
  ],
);

export type EvaluationCaseRow = typeof evaluationCases.$inferSelect;

export const JUDGE_AGENTS = ["claude-code", "codex", "copilot"] as const;
const judgeColumns = () => ({
  judgeAgent: text("judge_agent", { enum: JUDGE_AGENTS })
    .notNull()
    .default("claude-code"),
  judgeModel: text("judge_model").notNull().default("haiku"),
});
export type EvaluationCandidate = {
  agent: AgentId;
  model: string;
  effort: "default" | "low" | "medium" | "high" | "xhigh";
};
export type EvaluationPlan = {
  cwd?: string | undefined;
  collection?: { enabled: boolean; condition: string } | undefined;
  evaluatorIds?: string[] | undefined;
  candidates: EvaluationCandidate[];
  minRate: number | null;
  concurrency: number;
};
export const evaluationSets = sqliteTable(
  "evaluation_sets",
  {
    id: text("id").primaryKey(),
    folderArchived: integer("folder_archived", { mode: "boolean" })
      .notNull()
      .default(false),
    environmentId: text("environment_id").references(() => environments.id, {
      onDelete: "set null",
    }),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    ...judgeColumns(),
    defaultRepeat: integer("default_repeat").notNull().default(3),
    plan: text("plan", { mode: "json" })
      .$type<EvaluationPlan>()
      .notNull()
      .default({ candidates: [], minRate: null, concurrency: 1 }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("evaluation_sets_environment_idx").on(t.environmentId)],
);
export type EvaluationSetRow = typeof evaluationSets.$inferSelect;
export type EvaluationJudge = Pick<
  EvaluationSetRow,
  "judgeAgent" | "judgeModel"
>;
export const evaluationSetCases = sqliteTable(
  "evaluation_set_cases",
  {
    setId: text("set_id")
      .notNull()
      .references(() => evaluationSets.id, { onDelete: "cascade" }),
    caseId: text("case_id")
      .notNull()
      .references(() => evaluationCases.id, { onDelete: "cascade" }),
    addedAt: integer("added_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.setId, t.caseId] }),
    index("evaluation_set_cases_case_idx").on(t.caseId),
  ],
);

export type CaseRevision = {
  cwd?: string;
  id: string;
  expectedHash: string | null;
  agent: AgentId;
  model: string;
};
export const evaluationBatches = sqliteTable("evaluation_batches", {
  id: text("id").primaryKey(),
  setId: text("set_id").references(() => evaluationSets.id, {
    onDelete: "set null",
  }),
  environmentId: text("environment_id").references(() => environments.id, {
    onDelete: "set null",
  }),
  settings: text("settings", { mode: "json" })
    .$type<
      EvaluationJudge & {
        requested: number;
        setName?: string;
        plan?: EvaluationPlan;
      }
    >()
    .notNull(),
  version: text("version", { mode: "json" })
    .$type<Record<string, EvaluationVersion | null>>()
    .notNull(),
  caseRevisions: text("case_revisions", { mode: "json" })
    .$type<CaseRevision[]>()
    .notNull(),
  status: text("status", {
    enum: ["running", "done", "interrupted"],
  }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
});

export const evaluationRuns = sqliteTable(
  "evaluation_runs",
  {
    id: text("id").primaryKey(),
    batchId: text("batch_id").references(() => evaluationBatches.id),
    caseId: text("case_id")
      .notNull()
      .references(() => evaluationCases.id, { onDelete: "cascade" }),
    gitCommit: text("git_commit"),
    expected: text("expected").notNull(),
    ...judgeColumns(),
    requested: integer("requested").notNull(),
    attempts: text("attempts", { mode: "json" })
      .$type<EvaluationAttempt[]>()
      .notNull(),
    status: text("status", {
      enum: ["running", "done", "interrupted"],
    }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("evaluation_runs_case_idx").on(table.caseId, table.createdAt),
    uniqueIndex("evaluation_runs_one_active_idx")
      .on(table.caseId)
      .where(sql`${table.status} = 'running'`),
  ],
);

/** 別プロセスの monet mcp がサーバーに渡す短命の実行依頼。 */
export const threadRequests = sqliteTable("thread_requests", {
  id: text("id").primaryKey(),
  request: text("request", { mode: "json" }).$type<unknown>().notNull(),
  expiresAt: integer("expires_at").notNull(),
  result: text("result", { mode: "json" }).$type<
    { error: string } | { thread_id: string; chat_id: string; queued: boolean }
  >(),
});

export const mobileDevices = sqliteTable("mobile_devices", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  lastSeen: integer("last_seen").notNull(),
});
export const evaluationAttempts = sqliteTable("evaluation_attempts", {
  grades: text("grades", { mode: "json" })
    .$type<EvaluatorGrade[]>()
    .notNull()
    .default([]),
  id: text("id").primaryKey(),
  runId: text("run_id")
    .references(() => evaluationRuns.id, { onDelete: "cascade" })
    .notNull(),
  position: integer("position").notNull(),
  agent: text("agent", { enum: AGENT_IDS }).notNull(),
  model: text("model").notNull(),
  answer: text("answer").notNull(),
  toolCalls: text("tool_calls", { mode: "json" })
    .$type<EvaluationCall[]>()
    .notNull(),
  durationMs: integer("duration_ms"),
  turns: integer("turns"),
  usage: text("usage", { mode: "json" }).$type<UsageAmount>(),
  error: text("error"),
  sessionId: text("session_id"),
  followups: text("followups", { mode: "json" })
    .$type<{ question: string; answer: string }[]>()
    .notNull()
    .default([]),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});
export const evaluationScores = sqliteTable("evaluation_scores", {
  id: text("id").primaryKey(),
  attemptId: text("attempt_id")
    .references(() => evaluationAttempts.id, { onDelete: "cascade" })
    .notNull(),
  scorer: text("scorer", { mode: "json" })
    .$type<{ kind: "ai"; agent: AgentId; model: string } | { kind: "human" }>()
    .notNull(),
  passed: integer("passed", { mode: "boolean" }),
  reason: text("reason").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

// AI の採点・集計を変えず、試行ごとに本人のレビューを残す。
export const evaluationReviews = sqliteTable("evaluation_reviews", {
  attemptId: text("attempt_id")
    .primaryKey()
    .references(() => evaluationAttempts.id, { onDelete: "cascade" }),
  flagged: integer("flagged", { mode: "boolean" }).notNull().default(false),
  reviewed: integer("reviewed", { mode: "boolean" }).notNull().default(false),
  passed: integer("passed", { mode: "boolean" }),
  comment: text("comment").notNull().default(""),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});
export const evaluators = sqliteTable("evaluators", {
  id: text("id").primaryKey(),
  folderArchived: integer("folder_archived", { mode: "boolean" })
    .notNull()
    .default(false),
  environmentId: text("environment_id").references(() => environments.id, {
    onDelete: "set null",
  }),
  version: integer("version").notNull(),
  config: text("config", { mode: "json" }).$type<EvaluatorConfig>().notNull(),
});

/** Local definition folder and last explicit synchronization, not a remote Git integration. */
export const evaluationFolders = sqliteTable("evaluation_folders", {
  environmentId: text("environment_id")
    .primaryKey()
    .references(() => environments.id, { onDelete: "cascade" }),
  directory: text("directory").notNull(),
  baseline: text("baseline", { mode: "json" })
    .$type<
      Record<
        string,
        { hash: string | null; rawHash: string | null; dbId: string }
      >
    >()
    .notNull()
    .default({}),
});

export const caseProposals = sqliteTable(
  "case_proposals",
  {
    answerId: text("answer_id").primaryKey(),
    chatId: text("chat_id")
      .notNull()
      .references(() => chats.id, { onDelete: "cascade" }),
    environmentId: text("environment_id").references(() => environments.id, {
      onDelete: "cascade",
    }),
    questionId: text("question_id").notNull(),
    correctionId: text("correction_id").notNull(),
    suggestion: text("suggestion", { mode: "json" })
      .$type<{
        name: string;
        reason: string;
        expected: string;
        setIds: string[];
        updateId?: string | undefined;
      }>()
      .notNull(),
    status: text("status", { enum: ["pending", "approved", "rejected"] })
      .notNull()
      .default("pending"),
    caseId: text("case_id").references(() => evaluationCases.id, {
      onDelete: "set null",
    }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    index("case_proposals_environment_idx").on(t.environmentId, t.createdAt),
    index("case_proposals_chat_idx").on(t.chatId),
  ],
);

/** ノートにリンクする独立した関係図。選択と同期の状態も図と一緒に保存する。 */
export const noteRelationGraphs = sqliteTable("note_relation_graphs", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  revision: integer("revision").notNull(),
  state: text("state", { mode: "json" })
    .$type<import("../wiki/relation-graph.ts").GraphState>()
    .notNull(),
});

/** 会話やノートではなく所属Wikiに属する、独立した図。 */
export const visualizationResources = sqliteTable(
  "visualization_resources",
  {
    id: text("id").primaryKey(),
    wikiId: text("wiki_id")
      .notNull()
      .references(() => wikis.id, { onDelete: "cascade" }),
    sourceKey: text("source_key"),
    revision: integer("revision").notNull(),
    deleted: integer("deleted", { mode: "boolean" }).notNull().default(false),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    uniqueIndex("visualization_source_idx").on(table.wikiId, table.sourceKey),
    index("visualization_wiki_idx").on(table.wikiId),
  ],
);

export const visualizationRevisions = sqliteTable(
  "visualization_revisions",
  {
    seq: integer("seq").primaryKey({ autoIncrement: true }),
    resourceId: text("resource_id")
      .notNull()
      .references(() => visualizationResources.id, { onDelete: "cascade" }),
    revision: integer("revision").notNull(),
    schemaVersion: integer("schema_version").notNull().default(1),
    data: text("data", { mode: "json" }).$type<Visualization>().notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    uniqueIndex("visualization_revision_idx").on(
      table.resourceId,
      table.revision,
    ),
  ],
);

/** 外部セッションのみ。ローカルの chats/messages やAIの作業要約には入れない。 */
export const cloudThreads = sqliteTable(
  "cloud_threads",
  {
    id: text("id").primaryKey(),
    environmentId: text("environment_id")
      .notNull()
      .references(() => environments.id, { onDelete: "cascade" }),
    taskId: text("task_id").references(() => tasks.id, {
      onDelete: "set null",
    }),
    sessionId: text("session_id").notNull(),
    canonicalId: text("canonical_id"),
    title: text("title").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("cloud_threads_scope_idx").on(table.environmentId, table.taskId),
    index("cloud_threads_scope_session_idx").on(
      table.environmentId,
      table.taskId,
      table.sessionId,
    ),
  ],
);

export const cloudThreadSends = sqliteTable(
  "cloud_thread_sends",
  {
    id: text("id").primaryKey(),
    threadId: text("thread_id")
      .notNull()
      .references(() => cloudThreads.id, { onDelete: "cascade" }),
    question: text("question").notNull(),
    status: text("status", {
      enum: ["pending", "submitted", "failed", "unknown"],
    }).notNull(),
    reason: text("reason"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("cloud_thread_sends_thread_idx").on(table.threadId, table.createdAt),
    uniqueIndex("cloud_thread_sends_pending_idx")
      .on(table.threadId)
      .where(sql`${table.status} = 'pending'`),
  ],
);

// 送信先が削除されても、同じ依頼を再送しないように ID を残す。
export const cosDelegations = sqliteTable(
  "cos_delegations",
  {
    id: text("id").primaryKey(),
    sourceId: text("source_id")
      .notNull()
      .references(() => chats.id, { onDelete: "cascade" }),
    questionId: text("question_id").notNull(),
    environmentId: text("environment_id")
      .notNull()
      .references(() => environments.id, { onDelete: "cascade" }),
    proposal: text("proposal", { mode: "json" })
      .notNull()
      .$type<import("../task/cos-delegations.ts").Proposal>(),
    taskId: text("task_id"),
    threadId: text("thread_id"),
    chatId: text("chat_id"),
    queued: integer("queued", { mode: "boolean" }),
    error: text("error"),
    dismissed: integer("dismissed", { mode: "boolean" })
      .notNull()
      .default(false),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("cos_proposal_idx").on(
      table.sourceId,
      table.questionId,
      table.proposal,
    ),
  ],
);
