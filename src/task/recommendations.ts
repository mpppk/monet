/**
 * タスク概要の「推奨アクション」（#437）。タスクの進捗メモと、タスクのスレッドでのこれまでのやりとりから、
 * 次に AI に依頼するとよい作業を AI で提案する。
 *
 * - 作るのは概要を開いたとき。タスク（名前・説明・状態・進捗メモ）かスレッドのやりとりが、
 *   前に作ったときから変わっていれば作り直す（開いていないタスクのために AI を呼ばない）
 * - 作っている間は前の候補を返し、作り終えたら保存する。生成は概要の表示と切り離し、失敗しても
 *   例外を投げない（警告をログに出すだけ。前の候補を残す）
 * - 進捗メモもやりとりも無いタスク・アーカイブ済みのタスクには作らない（候補 0 件）。ただし、作成と同時に
 *   作業を始めるとき（#483）は、名前・説明・関連リンクだけからでも作る（`generateNow`）
 * - 会話の本体が読む環境の指示（AGENTS.md・CLAUDE.md・スキルなど）も材料にする（#485）
 */

import { createHash } from "node:crypto";
import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import { and, desc, eq, isNull } from "drizzle-orm";
import { DatabaseError } from "../db/chat-repository.ts";
import type { Db } from "../db/index.ts";
import { createRecommendationHistoryRepository } from "../db/recommendation-history-repository.ts";
import {
  chats,
  messages,
  type RecommendedAction,
  recommendationHistory,
  type TaskRow,
  taskRecommendations,
} from "../db/schema.ts";
import type {
  TaskNotFoundError,
  TaskRepository,
} from "../db/task-repository.ts";
import { backgroundSettings } from "../provider/background-settings.ts";
import type { UsageScope } from "../usage/kinds.ts";
import { TASK_STATUS_LABELS } from "../web/lib/task-status.ts";
import { ENVIRONMENT_RULES, hashOf } from "./project-instructions.ts";
import {
  OMISSION_RULE,
  selectExchanges,
  textOfParts,
} from "./recommendation-exchanges.ts";
import {
  type RecommendationModelStatus,
  recommendationBasis,
} from "./recommendation-model.ts";
import { RECOMMENDATION_PROMPT_RULES } from "./recommendation-prompt-rules.ts";
import { READ_ONLY_RECOMMENDATION_TOOLS } from "./recommendation-tools.ts";

/** 推奨アクションを作れなかった（#483）。 */
export class RecommendationUnavailableError extends ErrorFactory({
  name: "RecommendationUnavailableError",
  message: (fields) => fields.reason,
  fields: ErrorFactory.fields<{ reason: string }>(),
}) {}

/** 候補の最大数。 */
export const MAX_RECOMMENDED_ACTIONS = 3;
const MAX_TITLE_LENGTH = 40;
export const MAX_REASON_LENGTH = 240;
/** モデルに渡すメッセージの件数の上限。 */
const MAX_EXCHANGE_MESSAGES = 30;
/** 推奨アクションを作るシステムプロンプト。 */
export const RECOMMENDATION_SYSTEM_PROMPT = [
  "あなたはタスクを進める相棒です。与えられたタスクの情報（説明・進捗メモなど）と、タスクのスレッドでの利用者と AI のこれまでのやりとりを読み、次に AI（Claude Code）に依頼するとよい具体的な作業を提案します。JSON だけを出力します。",
  "ルール:",
  OMISSION_RULE,
  `- 候補は 0〜${MAX_RECOMMENDED_ACTIONS} 件。役に立つものだけを、優先度の高い順に並べる。提案できることが無ければ空配列`,
  "- すでに終わっている作業・やりとりで断られた作業は提案しない",
  `- title: 画面のボタンの横に出す短い名前（${MAX_TITLE_LENGTH} 文字まで）。「〜する」の形で、やることが分かるようにする`,
  "- prompt: 新しいスレッドの最初の依頼。別に渡るタスク情報や進捗メモは繰り返さず、作業を特定するために不足するID・リンク・決定事項だけを補う。例「Issue #123 の不具合を再現し、原因と修正方針を整理して。」",
  ...RECOMMENDATION_PROMPT_RULES,
  `- reason: 既知の状況に照らして、なぜ今この作業を推奨するのか（${MAX_REASON_LENGTH} 文字まで）`,
  "- 利用者の確認や判断が要る作業は、AI が調べて案を出すところまでを依頼にする",
  "- <environment> の <skills> にこのタスクに関連するスキルがある場合は、依頼を作る前に参照専用の読み取りツールでその SKILL.md（必要なら関連ファイルも）の本文を読み、最初に行う作業を title に、スキル名と必須の成果物・出力形式を prompt に短く反映する",
  "- 候補生成中にファイルの変更・作成や外部サービスへの書き込みは行わない（実行は新しいスレッドで行う）",
  ...ENVIRONMENT_RULES,
  '- 最終出力は JSON のみを返す（説明や前置きを付けない）: {"actions": [{"title": "", "prompt": "", "reason": ""}]}',
].join("\n");

/** 推奨アクションの生成関数が返す結果（本文だけ、または実際に使ったモデル ID 付き。#612）。 */
export type RecommendationGenerationResult =
  | string
  | { text: string; model?: string | null };

const nonEmpty = (value: string | null | undefined): string | null => {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === "" ? null : trimmed;
};

/** 生成関数の返り値から本文と実際に使ったモデル ID を取り出す。 */
export const normalizeRecommendationGenerationResult = (
  result: RecommendationGenerationResult,
  fallbackModel?: string | null,
): { text: string; model: string | null } =>
  typeof result === "string"
    ? { text: result, model: nonEmpty(fallbackModel) }
    : {
        text: result.text,
        model: nonEmpty(result.model) ?? nonEmpty(fallbackModel),
      };

/**
 * モデルの呼び出し結果から実際に使ったモデル ID を取り出す（#612）。
 * SDK の modelUsage（出力トークンが最も多いモデル）→ response.modelId → 指定したモデルの順に採用する。
 */
export const resolveRecommendationModelId = (input: {
  modelUsage?: Record<string, { outputTokens: number }> | undefined;
  responseModelId?: string | undefined;
  fallbackModel: string;
}): string => {
  if (input.modelUsage !== undefined) {
    const used = Object.entries(input.modelUsage)
      .filter(([id]) => id.trim() !== "")
      .sort(([, a], [, b]) => b.outputTokens - a.outputTokens)[0]?.[0];
    if (used !== undefined) return used;
  }
  return nonEmpty(input.responseModelId) ?? input.fallbackModel;
};

/** 推奨アクションの生成に使うモデル（安く速いもの）。 */
export const RECOMMENDATION_MODEL = "haiku";

/**
 * 推奨アクションの Provider 設定（#864）。
 * タスク環境の関連スキル本文を参照専用の読み取りツールで読めるようにしつつ、
 * セッション保存・変更ツール・外部 MCP サーバは無効にする。
 */
export const RECOMMENDATION_SETTINGS = {
  systemPrompt: RECOMMENDATION_SYSTEM_PROMPT,
  ...backgroundSettings(),
  tools: [...READ_ONLY_RECOMMENDATION_TOOLS] as string[],
  maxTurns: 6,
};

/** 提案の材料にするやりとりの 1 件。 */
export type Exchange = {
  role: "user" | "assistant";
  /** スレッドのタイトル（無ければ空）。 */
  thread: string;
  text: string;
};

/** 提案の材料。 */
export type RecommendationSource = {
  task: Pick<TaskRow, "name" | "description" | "status" | "progressNote">;
  /** 古い順。 */
  exchanges: readonly Exchange[];
  /** タスクの関連リンク（#483）。 */
  links?: readonly { url: string; label: string | null }[] | undefined;
  /** 環境の指示の `<environment>` ブロック（#485）。無ければ空か省略。 */
  environment?: string | undefined;
};

const truncate = (value: string, max: number): string => {
  const chars = [...value];
  return chars.length <= max ? value : `${chars.slice(0, max).join("")}…`;
};

/** 区切りタグを、タスクの名前やメモで閉じられないようにする。 */
const neutralize = (value: string): string =>
  value.replace(
    /<(\/?)(task-recommendation|task|exchanges|message)\b/gi,
    "&lt;$1$2",
  );

const block = (value: string): string =>
  value.trim() === "" ? "（なし）" : neutralize(value.trim());

/** 推奨アクションのユーザープロンプト。 */
export const buildRecommendationPrompt = ({
  task,
  exchanges,
  links = [],
  environment,
}: RecommendationSource): string =>
  [
    "次のタスクについて、次に AI に依頼するとよい作業を提案してください。",
    "<task-recommendation>",
    ...(environment === undefined || environment === ""
      ? []
      : [neutralize(environment)]),
    "<task>",
    `名前: ${block(task.name)}`,
    `状態: ${TASK_STATUS_LABELS[task.status]}`,
    "説明:",
    block(task.description),
    "進捗メモ:",
    block(task.progressNote),
    ...(links.length === 0
      ? []
      : [
          "関連リンク:",
          ...links.map((link) =>
            neutralize(
              link.label === null || link.label.trim() === ""
                ? `- ${link.url}`
                : `- ${link.label.trim()}: ${link.url}`,
            ),
          ),
        ]),
    "</task>",
    "<exchanges>",
    ...(exchanges.length === 0
      ? ["（まだやりとりはありません）"]
      : exchanges.map(
          (exchange) =>
            `<message role="${exchange.role}"${exchange.thread === "" ? "" : ` thread="${neutralize(exchange.thread).replace(/"/g, "'")}"`}>\n${neutralize(exchange.text)}\n</message>`,
        )),
    "</exchanges>",
    "</task-recommendation>",
  ].join("\n");

/**
 * タスク概要の推奨アクション生成テンプレートのバージョンを算出する（#612）。
 * システムプロンプトやユーザープロンプトのテンプレート構成が変わったときだけ値が変わる。
 * 同じテンプレートでタスクや会話の内容だけが異なる場合は同じ値になる。
 */
export const computeRecommendationPromptVersion = (
  systemPrompt: string,
  buildPrompt: (source: RecommendationSource) => string,
): string => {
  const template = buildPrompt({
    task: {
      name: "{{name}}",
      description: "{{description}}",
      status: "in_progress",
      progressNote: "{{progressNote}}",
    },
    exchanges: [
      { role: "user", thread: "{{thread}}", text: "{{userText}}" },
      { role: "assistant", thread: "{{thread}}", text: "{{assistantText}}" },
    ],
    links: [{ url: "{{url}}", label: "{{label}}" }],
    environment: "<environment>{{environment}}</environment>",
  });
  return createHash("sha256")
    .update(JSON.stringify(["task-recommendation", systemPrompt, template]))
    .digest("hex")
    .slice(0, 12);
};

/** 現在のタスク概要の推奨アクション生成プロンプトのバージョン（#612）。 */
export const RECOMMENDATION_PROMPT_VERSION = computeRecommendationPromptVersion(
  RECOMMENDATION_SYSTEM_PROMPT,
  buildRecommendationPrompt,
);

/** 表示中の会話を Claude Desktop で開く候補（#742）を、モデルが出力で示す種類。 */
export const OPEN_IN_DESKTOP_KIND = "open_in_desktop";

/**
 * 表示中の会話を Claude Desktop で開く候補（#742）。タイトルと操作の説明は monet が決め、
 * モデルには理由（どの操作が Claude Code ではできないか）だけを書かせる。
 */
export const openInDesktopAction = (
  reason: string,
): Omit<RecommendedAction, "id"> => ({
  title: "Claude Desktop で開く",
  prompt:
    "表示中の会話を、同じ PC の Claude Desktop（Code タブ）で開きます。Desktop では Artifact のツールを使って続けられます。",
  reason,
  openInDesktop: true,
});

/** 引用の照合用に、Markdown の強調・コードの記号と空白の違いをならす。 */
const normalizeQuote = (value: string): string =>
  value
    .normalize("NFKC")
    .replace(/[*_`>#]/g, "")
    .replace(/\s+/g, "")
    .replace(/[。.、,!！?？]+$/u, "");

/** 根拠の引用として短すぎるもの（語句だけ）は、どの回答にも当てはまるので受け付けない。 */
const MIN_EVIDENCE_LENGTH = 16;

/**
 * Claude Desktop で開く候補（#742）の根拠（`evidence`）が、会話の最後の回答からの引用になっているか。
 * モデルがタスクの名前などから推測して出した候補を、回答に書かれていない引用で見分けて捨てる。
 */
const quotedIn = (evidence: unknown, answer: string): boolean => {
  if (typeof evidence !== "string") return false;
  const quote = normalizeQuote(evidence);
  return (
    [...quote].length >= MIN_EVIDENCE_LENGTH &&
    normalizeQuote(answer).includes(quote)
  );
};

/**
 * モデルの出力から候補を取り出す。読めなければ undefined（前の候補を残す）。
 * `latestAnswer`（会話の最後の回答）を渡したときだけ、`kind: "open_in_desktop"` の項目を
 * Claude Desktop で開く候補（#742）にする（1 件まで）。理由が無いものと、根拠（`evidence`）がその回答からの引用に
 * なっていないものは捨てる。渡さないとき（タスク概要など）は、その項目をすべて捨てる。
 */
/** ツール呼び出し前後の説明文が混ざっても末尾寄りの JSON オブジェクトを安全に取り出す。 */
const parseActionsJson = (output: string): unknown => {
  const candidates: string[] = [];
  const trimmed = output.trim();
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    candidates.push(trimmed);
  }
  for (const match of [
    ...output.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi),
  ].reverse()) {
    const inner = match[1]?.trim();
    if (inner) candidates.push(inner);
  }
  const greedy = /\{[\s\S]*\}/.exec(output)?.[0];
  if (greedy !== undefined) candidates.push(greedy);
  // 文字列リテラル外の波括弧を数え、末尾に近いトップレベルオブジェクトから順に試す
  const starts: number[] = [];
  let inString = false;
  let escaped = false;
  let depth = 0;
  for (let i = 0; i < output.length; i++) {
    const ch = output[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      if (depth === 0) starts.push(i);
      depth++;
    } else if (ch === "}") {
      if (depth > 0) depth--;
      if (depth === 0 && starts.length > 0) {
        const start = starts[starts.length - 1];
        if (start !== undefined) {
          candidates.push(output.slice(start, i + 1));
        }
      }
    }
  }
  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        Array.isArray((parsed as { actions?: unknown }).actions)
      ) {
        return parsed;
      }
    } catch {
      // 次の候補を試す
    }
  }
  return undefined;
};

export const parseRecommendations = (
  output: string,
  options: { latestAnswer?: string } = {},
): Omit<RecommendedAction, "id">[] | undefined => {
  const parsed = parseActionsJson(output);
  if (parsed === undefined) return undefined;
  const actions =
    typeof parsed === "object" && parsed !== null
      ? (parsed as { actions?: unknown }).actions
      : undefined;
  if (!Array.isArray(actions)) return undefined;
  const result: Omit<RecommendedAction, "id">[] = [];
  for (const item of actions) {
    if (typeof item !== "object" || item === null) continue;
    const { title, prompt, reason, kind, evidence, clarification } = item as {
      title?: unknown;
      prompt?: unknown;
      reason?: unknown;
      kind?: unknown;
      evidence?: unknown;
      clarification?: unknown;
    };
    const normalizedReason =
      typeof reason === "string"
        ? [...reason.trim().replace(/\s+/g, " ")]
            .slice(0, MAX_REASON_LENGTH)
            .join("")
        : "";
    if (kind === OPEN_IN_DESKTOP_KIND) {
      if (
        options.latestAnswer !== undefined &&
        normalizedReason !== "" &&
        quotedIn(evidence, options.latestAnswer) &&
        !result.some((action) => action.openInDesktop === true)
      ) {
        result.push(openInDesktopAction(normalizedReason));
      }
    } else {
      if (typeof title !== "string" || typeof prompt !== "string") continue;
      if (title.trim() === "" || prompt.trim() === "") continue;
      result.push({
        title: truncate(title.trim().replace(/\s+/g, " "), MAX_TITLE_LENGTH),
        prompt: prompt.trim(),
        ...(typeof clarification === "string" &&
        clarification.trim() &&
        options.latestAnswer !== undefined &&
        normalizeQuote(options.latestAnswer).includes(
          normalizeQuote(clarification),
        )
          ? { clarification: clarification.trim() }
          : {}),
        ...(normalizedReason === "" ? {} : { reason: normalizedReason }),
      });
    }
    if (result.length >= MAX_RECOMMENDED_ACTIONS) break;
  }
  return result;
};

const run = <T>(fn: () => T): Result.Result<T, DatabaseError> =>
  Result.try({ try: fn, catch: (cause) => new DatabaseError({ cause }) });

/** 推奨アクションの保存と、提案の材料の読み出し。 */
export const createRecommendationRepository = (db: Db) => ({
  get: (taskId: string) =>
    run(() =>
      db
        .select()
        .from(taskRecommendations)
        .where(eq(taskRecommendations.taskId, taskId))
        .get(),
    ),

  /**
   * 今の候補を保存する。作り直したとき（record）は、同じ内容を履歴にも追記する（#508）。
   * 送っただけで材料の印を付け直すときなど、作っていないときは履歴を増やさない。
   */
  save: (
    taskId: string,
    actions: RecommendedAction[],
    basis: string,
    options: {
      record?: boolean;
      model?: string | null;
      promptVersion?: string | null;
    } = {},
  ): Result.Result<void, DatabaseError> =>
    run(() => {
      const generatedAt = new Date();
      db.transaction((tx) => {
        tx.insert(taskRecommendations)
          .values({ taskId, actions, basis, generatedAt })
          .onConflictDoUpdate({
            target: taskRecommendations.taskId,
            set: { actions, basis, generatedAt },
          })
          .run();
        if (options.record === true) {
          tx.insert(recommendationHistory)
            .values({
              id: crypto.randomUUID(),
              kind: "task",
              taskId,
              chatId: null,
              basis,
              actions,
              model: nonEmpty(options.model),
              promptVersion: nonEmpty(options.promptVersion),
              generatedAt,
            })
            .run();
        }
      });
    }),

  /** 候補を実行したことを履歴に記録する（#508）。履歴に無い候補なら false。 */
  recordRun: (actionId: string, chatId: string) =>
    createRecommendationHistoryRepository(db).recordRun(actionId, chatId),

  /** タスクの推奨アクション履歴（古い順。#508・#612）。 */
  listHistory: (taskId: string) =>
    createRecommendationHistoryRepository(db).list({ kind: "task", taskId }),

  /** 生成・読み取り・保存の失敗を履歴に残し、履歴 ID を返す（#790）。 */
  recordFailure: (entry: {
    taskId: string;
    basis: string;
    model?: string | null;
    promptVersion?: string | null;
    error: string;
    rawOutput?: string | null;
  }): Result.Result<string, DatabaseError> =>
    createRecommendationHistoryRepository(db).append({
      kind: "task",
      taskId: entry.taskId,
      chatId: null,
      basis: entry.basis,
      actions: [],
      model: nonEmpty(entry.model),
      promptVersion: nonEmpty(entry.promptVersion),
      status: "failed",
      error: entry.error,
      rawOutput: entry.rawOutput ?? null,
      generatedAt: new Date(),
    }),

  /**
   * タスクのスレッドの、最近のやりとり（古い順）と、最後のメッセージの id。
   * タスク管理スレッドは含めない。分岐した会話は分岐元の履歴を写すので、同じ本文は 1 回だけにする。
   */
  exchangesOf: (
    taskId: string,
  ): Result.Result<
    { exchanges: Exchange[]; latestMessageId: string | null },
    DatabaseError
  > =>
    run(() => {
      const rows = db
        .select({
          id: messages.id,
          role: messages.role,
          parts: messages.parts,
          title: chats.title,
        })
        .from(messages)
        .innerJoin(chats, eq(messages.chatId, chats.id))
        .where(and(eq(chats.taskId, taskId), isNull(chats.managesTaskId)))
        .orderBy(desc(messages.createdAt), desc(messages.seq))
        .limit(MAX_EXCHANGE_MESSAGES * 3)
        .all();
      const seen = new Set<string>();
      const picked: Exchange[] = [];
      for (const row of rows) {
        const text = textOfParts(row.parts);
        if (text === "") continue;
        const key = `${row.role}:${text}`;
        if (seen.has(key)) continue;
        seen.add(key);
        picked.push({ role: row.role, thread: row.title, text });
      }
      return {
        exchanges: selectExchanges(picked, MAX_EXCHANGE_MESSAGES),
        latestMessageId: rows[0]?.id ?? null,
      };
    }),
});

export type RecommendationRepository = ReturnType<
  typeof createRecommendationRepository
>;

/** 提案の材料の状態の印。変われば作り直す。 */
const basisOf = (
  task: TaskRow,
  latestMessageId: string | null,
  environment: string,
): string =>
  createHash("sha256")
    .update(
      JSON.stringify([
        task.name,
        task.description,
        task.status,
        task.progressNote,
        latestMessageId,
        // 環境の指示が無いときは、前からの印のままにする（作り直さない）
        ...(environment === "" ? [] : [hashOf(environment)]),
      ]),
    )
    .digest("hex");

/** 画面に返す推奨アクション。 */
export type TaskRecommendations = {
  modelError?: string;
  actions: RecommendedAction[];
  /** 作り直している最中か（終わったら取り直す）。 */
  generating: boolean;
};

/** 推奨アクションの失敗ログに添える識別子（#790）。 */
export type RecommendationErrorContext = {
  chatId?: string;
  groupId?: string;
  taskId?: string;
  historyId?: string;
};

/** 失敗ログに添える識別子表記 `(chat=..., task=..., history=...)` を作る（#790）。 */
export const formatRecommendationErrorContext = (
  context?: RecommendationErrorContext,
): string => {
  if (context === undefined) return "";
  const parts = [
    context.chatId === undefined ? undefined : `chat=${context.chatId}`,
    context.groupId === undefined ? undefined : `group=${context.groupId}`,
    context.taskId === undefined ? undefined : `task=${context.taskId}`,
    context.historyId === undefined
      ? undefined
      : `history=${context.historyId}`,
  ].filter((part): part is string => part !== undefined);
  return parts.length === 0 ? "" : ` (${parts.join(", ")})`;
};

/** ログや履歴に残す簡潔な失敗メッセージを取り出す（#790）。 */
export const recommendationErrorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export const createRecommendationService = (deps: {
  tasks: Pick<TaskRepository, "getTask"> &
    Partial<Pick<TaskRepository, "listLinks">>;
  repository: RecommendationRepository;
  modelStatus?: () => RecommendationModelStatus;
  /** プロンプトを渡して、モデルの出力（と実際に使ったモデル ID）を返す。 */
  generate:
    | ((
        prompt: string,
        scope?: UsageScope,
      ) => Promise<RecommendationGenerationResult>)
    | undefined;
  /** `generate` がモデル ID を返さなかったときに履歴へ記録する既定のモデル ID（#612）。 */
  model?: string | null;
  /** 履歴へ記録する生成プロンプトのバージョン（省略時は現在のテンプレートから算出。#612）。 */
  promptVersion?: string | null;
  /** タスクの環境の指示の `<environment>` ブロック（#485）。省略すると渡さない。 */
  environmentOf?: ((taskId: string) => string) | undefined;
  /** キャッシュ判定に使う環境の指紋（スキル本文の更新を含む。#864）。省略時は environmentOf を使う。 */
  environmentBasisOf?: ((taskId: string) => string) | undefined;
  onError?: (error: unknown, context?: RecommendationErrorContext) => void;
}) => {
  const defaultModel =
    deps.model === undefined ? RECOMMENDATION_MODEL : deps.model;
  const promptVersion =
    deps.promptVersion === undefined
      ? RECOMMENDATION_PROMPT_VERSION
      : deps.promptVersion;
  const onError =
    deps.onError ??
    ((error: unknown, context?: RecommendationErrorContext) =>
      console.warn(
        `推奨アクションを作れませんでした${formatRecommendationErrorContext(context)}: ${recommendationErrorMessage(error)}`,
      ));
  /** 作っている最中のタスク（同じタスクで同時に作らない）。 */
  const running = new Map<string, Promise<void>>();

  const linksOf = (taskId: string) => {
    const links = deps.tasks.listLinks?.(taskId);
    return links !== undefined && Result.isSuccess(links)
      ? links.value.map(({ url, label }) => ({ url, label }))
      : [];
  };

  /** 作って保存する。失敗しても例外を投げず、理由を返す。 */
  const produce = async (
    taskId: string,
    source: RecommendationSource,
    basis: string,
  ): Promise<
    Result.Result<RecommendedAction[], RecommendationUnavailableError>
  > => {
    const fail = (
      reason: string,
      options: {
        cause?: unknown;
        model?: string | null;
        rawOutput?: string | null;
        recordHistory?: boolean;
      } = {},
    ) => {
      const error = options.cause ?? new Error(reason);
      let historyId: string | undefined;
      if (options.recordHistory !== false) {
        const status = deps.modelStatus?.();
        const statusModel =
          status !== undefined && "model" in status ? status.model : undefined;
        const recorded = deps.repository.recordFailure({
          taskId,
          basis,
          model: options.model ?? statusModel ?? defaultModel,
          promptVersion,
          error: recommendationErrorMessage(error),
          rawOutput: options.rawOutput ?? null,
        });
        if (Result.isSuccess(recorded)) historyId = recorded.value;
      }
      onError(error, {
        taskId,
        ...(historyId === undefined ? {} : { historyId }),
      });
      return Result.fail(new RecommendationUnavailableError({ reason }));
    };
    if (deps.generate === undefined) {
      return fail("推奨アクションを作れない設定です。", {
        recordHistory: false,
      });
    }
    let raw: RecommendationGenerationResult;
    try {
      raw = await deps.generate(buildRecommendationPrompt(source), {
        taskId,
      });
    } catch (error) {
      return fail(
        `推奨アクションを作れませんでした（${recommendationErrorMessage(error)}）。`,
        { cause: error },
      );
    }
    const { text: output, model } = normalizeRecommendationGenerationResult(
      raw,
      defaultModel,
    );
    const parsed = parseRecommendations(output);
    if (parsed === undefined) {
      return fail("推奨アクションの出力を読めませんでした。", {
        cause: new Error("推奨アクションの出力を読めませんでした。"),
        model,
        rawOutput: output,
      });
    }
    const actions = parsed.map((action) => ({
      id: crypto.randomUUID(),
      ...action,
    }));
    const saved = deps.repository.save(taskId, actions, basis, {
      record: true,
      model,
      promptVersion,
    });
    if (Result.isFailure(saved)) {
      return fail("推奨アクションを保存できませんでした。", {
        cause: saved.error,
        model,
        rawOutput: output,
      });
    }
    return Result.succeed(actions);
  };

  const generate = async (
    taskId: string,
    source: RecommendationSource,
    basis: string,
  ) => {
    await produce(taskId, source, basis);
  };

  return {
    /**
     * タスクの推奨アクション。材料が前に作ったときから変わっていれば、裏で作り直しを始め、
     * 作り終えるまでは前の候補を返す。
     */
    get: (
      taskId: string,
    ): Result.Result<TaskRecommendations, TaskNotFoundError | DatabaseError> =>
      Result.pipe(
        Result.do(),
        Result.bind("task", () => deps.tasks.getTask(taskId)),
        Result.bind("stored", () => deps.repository.get(taskId)),
        Result.bind("history", () => deps.repository.exchangesOf(taskId)),
        Result.andThen(({ task, stored, history }) => {
          const actions = stored?.actions ?? [];
          const inFlight = running.has(taskId);
          if (inFlight) return Result.succeed({ actions, generating: true });
          const environment = deps.environmentOf?.(taskId) ?? "";
          const environmentKey =
            deps.environmentBasisOf?.(taskId) ?? environment;
          const model = deps.modelStatus?.();
          const basis = basisOf(
            task,
            history.latestMessageId,
            recommendationBasis(promptVersion, environmentKey, model),
          );
          if (stored?.basis === basis) {
            return Result.succeed({ actions, generating: false });
          }
          // 材料が無い・アーカイブ済みのタスクには作らない
          const empty =
            task.progressNote.trim() === "" && history.exchanges.length === 0;
          if (
            empty ||
            task.archivedAt !== null ||
            deps.generate === undefined
          ) {
            return Result.pipe(
              deps.repository.save(taskId, [], basis),
              Result.map(
                (): TaskRecommendations => ({
                  actions: [],
                  generating: false,
                }),
              ),
            );
          }
          if (model?.error)
            return Result.succeed({
              actions,
              generating: false,
              modelError: model.error,
            });
          const job = generate(
            taskId,
            {
              task,
              exchanges: history.exchanges,
              links: linksOf(taskId),
              environment,
            },
            basis,
          ).finally(() => running.delete(taskId));
          running.set(taskId, job);
          return Result.succeed({ actions, generating: true });
        }),
      ),
    /**
     * 今の材料で推奨アクションを作り、作り終えるまで待って返す（#483: タスクの作成と同時に作業を始めるとき）。
     * 進捗メモもやりとりも無いタスクでも、名前・説明・関連リンクから作る。作った候補は保存し、概要でも同じものを出す
     * （材料が変わらなければ作り直さない）。同じ材料で作った候補が保存済みならそれを返す。
     * 概要を開いて作っている最中なら、それを待ってから判断する。
     */
    generateNow: async (
      taskId: string,
    ): Promise<
      Result.Result<
        RecommendedAction[],
        RecommendationUnavailableError | TaskNotFoundError | DatabaseError
      >
    > => {
      await running.get(taskId);
      const loaded = Result.pipe(
        Result.do(),
        Result.bind("task", () => deps.tasks.getTask(taskId)),
        Result.bind("stored", () => deps.repository.get(taskId)),
        Result.bind("history", () => deps.repository.exchangesOf(taskId)),
      );
      if (Result.isFailure(loaded)) return loaded;
      const { task, stored, history } = loaded.value;
      const environment = deps.environmentOf?.(taskId) ?? "";
      const environmentKey = deps.environmentBasisOf?.(taskId) ?? environment;
      const model = deps.modelStatus?.();
      const basis = basisOf(
        task,
        history.latestMessageId,
        recommendationBasis(promptVersion, environmentKey, model),
      );
      if (stored?.basis === basis && stored.actions.length > 0) {
        return Result.succeed(stored.actions);
      }
      // 概要の取得（get）が同時に作り始めないよう、作っている間は running に入れておく
      const job = produce(
        taskId,
        {
          task,
          exchanges: history.exchanges,
          links: linksOf(taskId),
          environment,
        },
        basis,
      );
      const tracked = job.then(() => {}).finally(() => running.delete(taskId));
      running.set(taskId, tracked);
      return job;
    },
    /**
     * 保存済みの候補を、今の材料で作ったものとして扱う（#483）。候補の 1 件目で作業を始めて質問を送った直後に呼び、
     * 概要を開いたときに、送っただけで作り直さないようにする（回答が届けば材料が変わるので作り直す）。
     */
    keepForCurrentMaterial: (
      taskId: string,
    ): Result.Result<void, TaskNotFoundError | DatabaseError> =>
      Result.pipe(
        Result.do(),
        Result.bind("task", () => deps.tasks.getTask(taskId)),
        Result.bind("stored", () => deps.repository.get(taskId)),
        Result.bind("history", () => deps.repository.exchangesOf(taskId)),
        Result.andThen(({ task, stored, history }) =>
          stored === undefined
            ? Result.succeed()
            : deps.repository.save(
                taskId,
                stored.actions,
                basisOf(
                  task,
                  history.latestMessageId,
                  recommendationBasis(
                    promptVersion,
                    deps.environmentBasisOf?.(taskId) ??
                      deps.environmentOf?.(taskId) ??
                      "",
                    deps.modelStatus?.(),
                  ),
                ),
              ),
        ),
      ),
    /**
     * 候補を実行したことを履歴に記録する（#508。概要の「実行」・既存のスレッドへの送信・作成時の作業の開始）。
     * 記録できなくても実行はできているので、失敗はログに出すだけにする。
     */
    recordRun: (actionId: string, chatId: string): void => {
      const recorded = deps.repository.recordRun(actionId, chatId);
      if (Result.isFailure(recorded)) onError(recorded.error, { chatId });
    },
    /** タスクの推奨アクション履歴（古い順。#508・#612）。 */
    listHistory: (taskId: string) => deps.repository.listHistory(taskId),
    /** 作り直しを待つ（テスト用）。 */
    settled: async () => {
      await Promise.all(running.values());
    },
  };
};

export type RecommendationService = ReturnType<
  typeof createRecommendationService
>;
