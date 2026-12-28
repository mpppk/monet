/**
 * スレッド（会話）ごとの「推奨アクション」（#457）。開いている会話のこれまでのやりとりと、
 * 所属するタスクの情報（名前・説明・状態・進捗メモ）から、この会話の続きとして
 * 次に AI に依頼するとよい作業を AI で提案する。
 *
 * - 作るのはスレッドを開いていて、回答が終わったとき（開いていないスレッドのためには AI を呼ばない）
 * - 会話のやりとりもタスクの情報も前に作ったときから変わっていなければ、保存済みの候補を返す
 * - 未所属のスレッドには、会話に合う既存タスクか、そのスレッドから作ったタスクへの移動を提案する
 * - 回答の生成中・承認待ちのとき、タスク管理スレッド、アーカイブ済みのタスクには作らない
 * - 生成に失敗しても会話に影響させず、所属タスクがあるときは前の候補を残す
 * - 会話の本体が読む環境の指示（AGENTS.md・CLAUDE.md・スキルなど）も材料にする（#485）
 * - Claude Code では扱えない Artifact の操作が要って止まった会話には、Claude Desktop で開く候補を出す（#742）
 */

import { createHash } from "node:crypto";
import { Result } from "@praha/byethrow";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type {
  ChatNotFoundError,
  ChatRepository,
} from "../db/chat-repository.ts";
import { DatabaseError } from "../db/chat-repository.ts";
import type { Db } from "../db/index.ts";
import { createRecommendationHistoryRepository } from "../db/recommendation-history-repository.ts";
import {
  type ChatRow,
  chatRecommendations,
  chats,
  environments,
  messages,
  type RecommendedAction,
  recommendationHistory,
  type TaskRow,
  tasks,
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
import {
  formatRecommendationErrorContext,
  MAX_REASON_LENGTH,
  MAX_RECOMMENDED_ACTIONS,
  normalizeRecommendationGenerationResult,
  OPEN_IN_DESKTOP_KIND,
  parseRecommendations,
  RECOMMENDATION_MODEL,
  type RecommendationErrorContext,
  type RecommendationGenerationResult,
  recommendationErrorMessage,
  type TaskRecommendations,
} from "./recommendations.ts";
import {
  moveAction,
  planThreadMoveRecommendations,
  scoreThreadMoveTargets,
  THREAD_MOVE_PROMPT_VERSION,
} from "./thread-move-recommendations.ts";

const MAX_TITLE_LENGTH = 40;
/** モデルに渡すメッセージの件数の上限。 */
const MAX_EXCHANGE_MESSAGES = 20;
/** スレッドの推奨アクションを作るシステムプロンプト。 */
export const CHAT_RECOMMENDATION_SYSTEM_PROMPT = [
  "あなたはタスクを進める相棒です。与えられたタスクの情報（名前・説明・状態・進捗メモ）と、この会話での利用者と AI のこれまでのやりとりを読み、この会話の続きとして次に AI（Claude Code）に依頼するとよい具体的な作業を提案します。JSON だけを出力します。",
  "ルール:",
  OMISSION_RULE,
  `- 候補は 0〜${MAX_RECOMMENDED_ACTIONS} 件。役に立つものだけを、優先度の高い順に並べる。提案できることが無ければ空配列`,
  "- すでに終わっている作業・やりとりで断られた作業は提案しない",
  `- title: 画面のボタンの横に出す短い名前（${MAX_TITLE_LENGTH} 文字まで）。「〜する」の形で、やることが分かるようにする`,
  "- prompt: この会話の続きとして送る。履歴・タスク説明・進捗は繰り返さない。例「先ほどの案で実装し、関連テストを実行して。」",
  ...RECOMMENDATION_PROMPT_RULES,
  `- reason: 既知の状況に照らして、なぜ今この作業を推奨するのか（${MAX_REASON_LENGTH} 文字まで）`,
  "- clarification: 会話の最後の回答で、その候補と同じ操作を行ってよいか利用者に尋ねている場合だけ、その質問文を省略せず原文のまま引用する。対象・操作・条件が異なる場合や、選択肢の一部だけに対応する場合は空文字にする",
  "- 利用者の確認や判断が要る作業は、AI が調べて案を出すところまでを依頼にする",
  `- Claude Desktop で開く候補: 会話の最後の回答で AI が、claude.ai の Artifact の操作（ダッシュボードなどの Artifact が持つ値の更新、Artifact のコメントの読み書きなど）に要るツールが無い・使えないためにできないと伝え、作業がそこで止まっているときだけ、{"kind": "${OPEN_IN_DESKTOP_KIND}", "reason": "", "evidence": ""} を 1 件だけ、最初に出す（title・prompt は書かない）。Claude Desktop の Code タブでは、この会話を Artifact のツールで続けられる`,
  `- ${OPEN_IN_DESKTOP_KIND} の evidence: 最後の回答から、ツールが無い・使えないためにできないと伝えた一文を、書き換えずにそのまま引用する。そうした一文が無ければ ${OPEN_IN_DESKTOP_KIND} を出さない`,
  `- ${OPEN_IN_DESKTOP_KIND} の reason: どの Artifact の操作が Claude Code（ツールや claude.ai のコネクタ）ではできないかを書く`,
  `- タスクの名前・説明・進捗メモからの推測では ${OPEN_IN_DESKTOP_KIND} を出さない。Artifact の話をしているだけの会話や、Claude Code のツール・コネクタ（Claude Docs でのドキュメントの読み書き、Claude Data でのライブクエリの結果の読み取りなど）で済んだ・済む操作の会話でも出さない`,
  ...ENVIRONMENT_RULES,
  `- 出力形式: {"actions": [{"title": "", "prompt": "", "reason": "", "clarification": ""}]}。Claude Desktop で開く候補は {"kind": "${OPEN_IN_DESKTOP_KIND}", "reason": "", "evidence": ""}`,
].join("\n");

/** スレッドの推奨アクションの生成に使うモデル。 */
export const CHAT_RECOMMENDATION_MODEL = RECOMMENDATION_MODEL;

/**
 * スレッドの推奨アクションの Provider 設定。Claude Code のシステムプロンプト・ツール・設定ファイルを
 * 使わず、セッションも保存しない軽い呼び出し。
 */
export const CHAT_RECOMMENDATION_SETTINGS = {
  systemPrompt: CHAT_RECOMMENDATION_SYSTEM_PROMPT,
  ...backgroundSettings(),
};

/** 提案の材料にする会話のやりとりの 1 件。 */
export type ChatExchange = {
  role: "user" | "assistant";
  text: string;
};

/** 提案の材料。 */
export type ChatRecommendationSource = {
  task?:
    | Pick<TaskRow, "name" | "description" | "status" | "progressNote">
    | null
    | undefined;
  /** 古い順。 */
  exchanges: readonly ChatExchange[];
  /** 環境の指示の `<environment>` ブロック（#485）。無ければ空か省略。 */
  environment?: string | undefined;
};

/** 区切りタグを、タスクの名前ややりとりで閉じられないようにする。 */
const neutralize = (value: string): string =>
  value.replace(
    /<(\/?)(chat-recommendation|task|conversation|message)\b/gi,
    "&lt;$1$2",
  );

const block = (value: string): string =>
  value.trim() === "" ? "（なし）" : neutralize(value.trim());

/** スレッドの推奨アクションのユーザープロンプト。 */
export const buildChatRecommendationPrompt = ({
  task,
  exchanges,
  environment,
}: ChatRecommendationSource): string =>
  [
    task == null
      ? "次の会話について、この会話の続きとして次に AI に依頼するとよい作業を提案してください。"
      : "次のタスクと会話について、この会話の続きとして次に AI に依頼するとよい作業を提案してください。",
    "<chat-recommendation>",
    ...(environment === undefined || environment === ""
      ? []
      : [neutralize(environment)]),
    ...(task == null
      ? []
      : [
          "<task>",
          `名前: ${block(task.name)}`,
          `状態: ${TASK_STATUS_LABELS[task.status]}`,
          "説明:",
          block(task.description),
          "進捗メモ:",
          block(task.progressNote),
          "</task>",
        ]),
    "<conversation>",
    ...(exchanges.length === 0
      ? ["（まだやりとりはありません）"]
      : exchanges.map(
          (exchange) =>
            `<message role="${exchange.role}">\n${neutralize(exchange.text)}\n</message>`,
        )),
    "</conversation>",
    "</chat-recommendation>",
  ].join("\n");

/**
 * スレッドの推奨アクション生成テンプレートのバージョンを算出する（#612）。
 * システムプロンプトやユーザープロンプトのテンプレート構成が変わったときだけ値が変わる。
 * 同じテンプレートでタスクや会話の内容だけが異なる場合は同じ値になる。
 */
export const computeChatRecommendationPromptVersion = (
  systemPrompt: string,
  buildPrompt: (source: ChatRecommendationSource) => string,
): string => {
  const template = buildPrompt({
    task: {
      name: "{{name}}",
      description: "{{description}}",
      status: "in_progress",
      progressNote: "{{progressNote}}",
    },
    exchanges: [
      { role: "user", text: "{{userText}}" },
      { role: "assistant", text: "{{assistantText}}" },
    ],
    environment: "<environment>{{environment}}</environment>",
  });
  return createHash("sha256")
    .update(JSON.stringify(["chat-recommendation", systemPrompt, template]))
    .digest("hex")
    .slice(0, 12);
};

/** 現在のスレッドの推奨アクション生成プロンプトのバージョン（#612）。 */
export const CHAT_RECOMMENDATION_PROMPT_VERSION =
  computeChatRecommendationPromptVersion(
    CHAT_RECOMMENDATION_SYSTEM_PROMPT,
    buildChatRecommendationPrompt,
  );

const run = <T>(fn: () => T): Result.Result<T, DatabaseError> =>
  Result.try({ try: fn, catch: (cause) => new DatabaseError({ cause }) });

/** スレッドの推奨アクションの保存と、提案の材料の読み出し。 */
export const createChatRecommendationRepository = (db: Db) => ({
  moveTargets: () =>
    run(() =>
      db
        .select({
          id: tasks.id,
          name: tasks.name,
          description: tasks.description,
          progressNote: tasks.progressNote,
          status: tasks.status,
          createdFromGroupId: tasks.createdFromGroupId,
          environmentName: environments.name,
        })
        .from(tasks)
        .leftJoin(environments, eq(environments.id, tasks.environmentId))
        .where(isNull(tasks.archivedAt))
        .orderBy(desc(tasks.createdAt), tasks.id)
        .all(),
    ),

  get: (chatId: string) =>
    run(() =>
      db
        .select()
        .from(chatRecommendations)
        .where(eq(chatRecommendations.chatId, chatId))
        .get(),
    ),

  /**
   * 今の候補を保存する。作り直したとき（record）は、同じ内容を履歴にも追記する（#508）。
   * 履歴には、作ったときに会話が属していたタスクも残す。
   */
  save: (
    chatId: string,
    actions: RecommendedAction[],
    basis: string,
    options: {
      record?: boolean;
      model?: string | null;
      promptVersion?: string | null;
      historyActions?: RecommendedAction[];
      historyBasis?: string;
    } = {},
  ): Result.Result<void, DatabaseError> =>
    run(() => {
      const generatedAt = new Date();
      db.transaction((tx) => {
        tx.insert(chatRecommendations)
          .values({ chatId, actions, basis, generatedAt })
          .onConflictDoUpdate({
            target: chatRecommendations.chatId,
            set: { actions, basis, generatedAt },
          })
          .run();
        if (options.record === true) {
          const chat = tx
            .select({ taskId: chats.taskId })
            .from(chats)
            .where(eq(chats.id, chatId))
            .get();
          const model = options.model?.trim() || null;
          const promptVersion = options.promptVersion?.trim() || null;
          tx.insert(recommendationHistory)
            .values({
              id: crypto.randomUUID(),
              kind: "chat",
              taskId: chat?.taskId ?? null,
              chatId,
              basis: options.historyBasis ?? basis,
              actions: options.historyActions ?? actions,
              model,
              promptVersion,
              generatedAt,
            })
            .run();
        }
      });
    }),

  /**
   * 未所属スレッドの移動候補または通常候補の片方だけを原子的に差し替えて保存する（#786）。
   * もう一方の候補と材料の印（basis）を保持し、並列更新でも上書き消失させない。
   */
  saveUnassignedPart: (
    chatId: string,
    part: "move" | "normal",
    partActions: RecommendedAction[],
    partBasis: string,
    options: {
      record?: boolean;
      model?: string | null;
      promptVersion?: string | null;
    } = {},
  ): Result.Result<void, DatabaseError> =>
    run(() => {
      const generatedAt = new Date();
      db.transaction((tx) => {
        const current = tx
          .select()
          .from(chatRecommendations)
          .where(eq(chatRecommendations.chatId, chatId))
          .get();
        const prevBasis = decodeUnassignedBasis(current?.basis);
        const prevMove =
          current?.actions.filter(
            (action) => action.moveToTaskId !== undefined,
          ) ?? [];
        const prevNormal =
          current?.actions.filter(
            (action) => action.moveToTaskId === undefined,
          ) ?? [];
        const nextMove = part === "move" ? partActions : prevMove;
        const nextNormal = part === "normal" ? partActions : prevNormal;
        const nextActions = [...nextMove, ...nextNormal];
        const nextBasis = encodeUnassignedBasis({
          move: part === "move" ? partBasis : prevBasis.move,
          normal: part === "normal" ? partBasis : prevBasis.normal,
        });
        tx.insert(chatRecommendations)
          .values({
            chatId,
            actions: nextActions,
            basis: nextBasis,
            generatedAt,
          })
          .onConflictDoUpdate({
            target: chatRecommendations.chatId,
            set: { actions: nextActions, basis: nextBasis, generatedAt },
          })
          .run();
        if (options.record === true) {
          const chat = tx
            .select({ taskId: chats.taskId })
            .from(chats)
            .where(eq(chats.id, chatId))
            .get();
          const model = options.model?.trim() || null;
          const promptVersion = options.promptVersion?.trim() || null;
          tx.insert(recommendationHistory)
            .values({
              id: crypto.randomUUID(),
              kind: "chat",
              taskId: chat?.taskId ?? null,
              chatId,
              basis: partBasis,
              actions: partActions,
              model,
              promptVersion,
              generatedAt,
            })
            .run();
        }
      });
    }),

  /** 候補を実行したことを履歴に記録する（#508）。履歴に無い候補なら false。 */
  recordRun: (actionId: string, chatId: string) =>
    createRecommendationHistoryRepository(db).recordRun(actionId, chatId),

  /** 会話の推奨アクション履歴（古い順。#508・#612）。 */
  listHistory: (chatId: string) =>
    createRecommendationHistoryRepository(db).list({ kind: "chat", chatId }),

  /** 生成・読み取り・保存の失敗を履歴に残し、履歴 ID を返す（#790）。 */
  recordFailure: (entry: {
    chatId: string;
    taskId: string | null;
    basis: string;
    model?: string | null;
    promptVersion?: string | null;
    error: string;
    rawOutput?: string | null;
  }): Result.Result<string, DatabaseError> =>
    createRecommendationHistoryRepository(db).append({
      kind: "chat",
      taskId: entry.taskId,
      chatId: entry.chatId,
      basis: entry.basis,
      actions: [],
      model: entry.model?.trim() || null,
      promptVersion: entry.promptVersion?.trim() || null,
      status: "failed",
      error: entry.error,
      rawOutput: entry.rawOutput ?? null,
      generatedAt: new Date(),
    }),

  /**
   * 会話の最近のやりとり（古い順）と、最後のメッセージの id・本文、回答があるか。
   */
  exchangesOf: (
    chatId: string,
  ): Result.Result<
    {
      exchanges: ChatExchange[];
      latestMessageId: string | null;
      latestMessageText: string;
      hasAssistantAnswer: boolean;
    },
    DatabaseError
  > =>
    run(() => {
      const rows = db
        .select({
          id: messages.id,
          role: messages.role,
          parts: messages.parts,
        })
        .from(messages)
        .where(
          and(
            eq(messages.chatId, chatId),
            // 自動の開始・結果通知や AI 切替の記録は、親の新しい発話ではない。候補IDと実行記録を保つ。
            sql`not exists (
            select 1 from json_each(${messages.parts}) as part
            where (json_extract(part.value, '$.type') = 'data-branch-summary'
              and json_extract(part.value, '$.data.sideChat') in ('started', 'completed'))
              or json_extract(part.value, '$.type') = 'data-agent-switch'
          )`,
          ),
        )
        .orderBy(desc(messages.seq))
        .limit(MAX_EXCHANGE_MESSAGES * 2)
        .all();
      const hasAssistantAnswer = rows.some((row) => row.role === "assistant");
      const latest = rows[0];
      const latestMessageId = latest?.id ?? null;
      const latestMessageText =
        latest === undefined ? "" : textOfParts(latest.parts);
      const picked: ChatExchange[] = [];
      for (const row of rows) {
        const text = textOfParts(row.parts);
        if (text === "") continue;
        picked.push({ role: row.role, text });
      }
      return {
        exchanges: selectExchanges(picked, MAX_EXCHANGE_MESSAGES),
        latestMessageId,
        latestMessageText,
        hasAssistantAnswer,
      };
    }),
});

export type ChatRecommendationRepository = ReturnType<
  typeof createChatRecommendationRepository
>;

/** 提案の材料の状態の印。変われば作り直す。 */
const basisOf = (
  task: TaskRow,
  latestMessageId: string | null,
  latestMessageText: string,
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
        latestMessageText,
        // 環境の指示が無いときは、前からの印のままにする（作り直さない）
        ...(environment === "" ? [] : [hashOf(environment)]),
      ]),
    )
    .digest("hex");

/** 未所属スレッドの通常の推奨アクションの材料の印（#786）。 */
const unassignedNormalBasisOf = (
  latestMessageId: string | null,
  latestMessageText: string,
  environment: string,
): string =>
  `unassigned-normal:${createHash("sha256")
    .update(
      JSON.stringify([
        latestMessageId,
        latestMessageText,
        ...(environment === "" ? [] : [hashOf(environment)]),
      ]),
    )
    .digest("hex")}`;

type UnassignedBasis = { move: string; normal: string };

const UNASSIGNED_BASIS_PREFIX = "unassigned:";

const encodeUnassignedBasis = (basis: UnassignedBasis): string =>
  `${UNASSIGNED_BASIS_PREFIX}${JSON.stringify(basis)}`;

const decodeUnassignedBasis = (basis: string | undefined): UnassignedBasis => {
  if (basis === undefined) return { move: "", normal: "" };
  if (basis.startsWith(UNASSIGNED_BASIS_PREFIX)) {
    try {
      const parsed = JSON.parse(
        basis.slice(UNASSIGNED_BASIS_PREFIX.length),
      ) as Partial<UnassignedBasis>;
      return {
        move: typeof parsed.move === "string" ? parsed.move : "",
        normal: typeof parsed.normal === "string" ? parsed.normal : "",
      };
    } catch {
      return { move: "", normal: "" };
    }
  }
  if (basis.startsWith("created:") || basis.startsWith("move:")) {
    return { move: basis, normal: "" };
  }
  return { move: "", normal: "" };
};

export type ChatRecommendations = TaskRecommendations;
export type ThreadMoveSuggestion = { taskId: string; reason?: string };

const noRecommendations: ChatRecommendations = {
  actions: [],
  generating: false,
};

/** モデルに渡したやりとりのうち、最後の質問への回答（回答が複数のメッセージに分かれていればつなげる）。 */
const latestAnswerOf = (exchanges: readonly ChatExchange[]): string => {
  const question = exchanges.findLastIndex(({ role }) => role === "user");
  return exchanges
    .slice(question + 1)
    .filter(({ role }) => role === "assistant")
    .map(({ text }) => text)
    .join("\n");
};

/**
 * スレッドの推奨アクションの出力を読む。Claude Desktop で開く候補（#742）は、根拠がモデルに渡した
 * 最後の回答からの引用になっているときだけ受け付ける。
 */
const parseChatRecommendations =
  (exchanges: readonly ChatExchange[]) =>
  (output: string): RecommendedAction[] | undefined =>
    parseRecommendations(output, {
      latestAnswer: latestAnswerOf(exchanges),
    })?.map((action) => ({
      id: crypto.randomUUID(),
      ...action,
    }));

/**
 * Claude Desktop で開けない会話（Claude Code 以外の AI・セッションがまだ無い）では、
 * Claude Desktop で開く候補（#742）を出さない。AI の切り替え（#679）で変わるので、作るときではなく返すときに外す。
 */
const visibleFor =
  (chat: Pick<ChatRow, "agent" | "sessionId">) =>
  (recommendations: ChatRecommendations): ChatRecommendations =>
    chat.agent === "claude-code" && chat.sessionId !== null
      ? recommendations
      : {
          ...recommendations,
          actions: recommendations.actions.filter(
            (action) => action.openInDesktop !== true,
          ),
        };

type GenerateRecommendation = (
  prompt: string,
  scope?: UsageScope,
) => Promise<RecommendationGenerationResult>;

export const createChatRecommendationService = (deps: {
  chats: Pick<ChatRepository, "getChat" | "getChatRow">;
  tasks: Pick<TaskRepository, "getTask">;
  repository: ChatRecommendationRepository;
  modelStatus?: () => RecommendationModelStatus;
  /** プロンプトを渡して、モデルの出力（と実際に使ったモデル ID）を返す。 */
  generate: GenerateRecommendation | undefined;
  generateTaskMatch?: GenerateRecommendation;
  /** `generate` がモデル ID を返さなかったときに履歴へ記録する既定のモデル ID（#612）。 */
  model?: string | null;
  /** 履歴へ記録する生成プロンプトのバージョン（省略時は現在のテンプレートから算出。#612）。 */
  promptVersion?: string | null;
  /**
   * 環境の指示の `<environment>` ブロック（#485）。スレッドの作業ディレクトリ（cwd）の指示を読む。
   * 省略すると渡さない。
   */
  environmentOf?:
    | ((params: {
        taskId?: string | null | undefined;
        environmentId?: string | null | undefined;
        cwd: string;
      }) => string)
    | undefined;
  onError?: (error: unknown, context?: RecommendationErrorContext) => void;
}) => {
  const defaultModel =
    deps.model === undefined ? CHAT_RECOMMENDATION_MODEL : deps.model;
  const promptVersion =
    deps.promptVersion === undefined
      ? CHAT_RECOMMENDATION_PROMPT_VERSION
      : deps.promptVersion;
  const onError =
    deps.onError ??
    ((error: unknown, context?: RecommendationErrorContext) =>
      console.warn(
        `スレッドの推奨アクションを作れませんでした${formatRecommendationErrorContext(context)}: ${recommendationErrorMessage(error)}`,
      ));
  /** 作っている最中のジョブ（キーごと。未所属では移動候補と通常候補を独立に管理）。 */
  const running = new Map<string, Promise<void>>();
  /**
   * 生成に失敗した材料の印（ジョブキーごと）。同じ材料でポーリングのたびに再実行し続けないようにする。
   * やりとりかタスク情報が変われば印も変わるので、そのときは作り直す。
   */
  const failedBases = new Map<string, string>();

  const start = (
    runKey: string,
    target: { chatId: string; groupId: string; taskId: string | null },
    basis: string,
    request: {
      generate: GenerateRecommendation;
      prompt: string;
      version: string | null;
      parse: (output: string) => RecommendedAction[] | undefined;
      save?: (
        actions: RecommendedAction[],
        meta: {
          record: true;
          model: string | null;
          promptVersion: string | null;
        },
      ) => Result.Result<void, DatabaseError>;
    },
    actions: RecommendedAction[],
  ): ChatRecommendations => {
    const { chatId, groupId, taskId } = target;
    if (running.has(runKey)) return { actions, generating: true };
    if (failedBases.get(runKey) === basis)
      return { actions, generating: false };

    const job = (async () => {
      const status = deps.modelStatus?.();
      let usedModel: string | null =
        (status !== undefined && "model" in status
          ? status.model
          : undefined) ?? defaultModel;
      let rawOutput: string | null = null;
      try {
        const raw = await request.generate(request.prompt, { chatId });
        const { text: output, model } = normalizeRecommendationGenerationResult(
          raw,
          defaultModel,
        );
        usedModel = model;
        rawOutput = output;
        const parsed = request.parse(output);
        if (parsed === undefined)
          throw new Error("推奨アクションの出力を読めませんでした。");
        const meta = {
          record: true as const,
          model,
          promptVersion: request.version,
        };
        const saved =
          request.save !== undefined
            ? request.save(parsed, meta)
            : deps.repository.save(chatId, parsed, basis, meta);
        if (Result.isFailure(saved)) throw saved.error;
        failedBases.delete(runKey);
      } catch (error) {
        failedBases.set(runKey, basis);
        const recorded = deps.repository.recordFailure({
          chatId,
          taskId,
          basis,
          model: usedModel,
          promptVersion: request.version,
          error: recommendationErrorMessage(error),
          rawOutput,
        });
        const historyId = Result.isSuccess(recorded)
          ? recorded.value
          : undefined;
        onError(error, {
          chatId,
          groupId,
          ...(taskId === null ? {} : { taskId }),
          ...(historyId === undefined ? {} : { historyId }),
        });
      }
    })().finally(() => running.delete(runKey));
    running.set(runKey, job);
    return { actions, generating: true };
  };

  // 完了したタスクも手動で移動できるように、未所属の推奨候補だけを絞る（#892）。
  const unassignedTargets = () =>
    Result.pipe(
      deps.repository.moveTargets(),
      Result.map((targets) => targets.filter((task) => task.status !== "done")),
    );

  const getUnassigned = (
    chat: {
      id: string;
      groupId: string;
      environmentId: string | null;
      cwd: string;
    },
    history: {
      exchanges: readonly ChatExchange[];
      latestMessageId: string | null;
      latestMessageText: string;
    },
    stored: { basis: string; actions: RecommendedAction[] } | undefined,
  ): Result.Result<ChatRecommendations, DatabaseError> =>
    Result.pipe(
      unassignedTargets(),
      Result.andThen((targets) => {
        const chatId = chat.id;
        const storedBasis = decodeUnassignedBasis(stored?.basis);
        const storedMove =
          stored?.actions.filter(
            (action) => action.moveToTaskId !== undefined,
          ) ?? [];
        const storedNormal =
          stored?.actions.filter(
            (action) => action.moveToTaskId === undefined,
          ) ?? [];

        // 1. タスクへの移動候補（このスレッドから作成したタスク優先 → 既存タスク照合）
        const moveKey = `move:${chatId}`;
        let moveActions: RecommendedAction[] = [];
        let moveGenerating = false;
        const createdHere = targets
          .filter((task) => task.createdFromGroupId === chat.groupId)
          .slice(0, MAX_RECOMMENDED_ACTIONS);
        if (createdHere.length > 0) {
          const moveBasis = `created:${hashOf(
            JSON.stringify(
              createdHere.map(({ id, name, environmentName }) => [
                id,
                name,
                environmentName,
              ]),
            ),
          )}`;
          if (storedBasis.move === moveBasis) {
            moveActions = storedMove;
          } else if (running.has(moveKey)) {
            moveGenerating = true;
          } else {
            const generated = createdHere.map((task) =>
              moveAction(
                task,
                "このスレッドのやりとりから作成したタスクです。",
              ),
            );
            const saved = deps.repository.saveUnassignedPart(
              chatId,
              "move",
              generated,
              moveBasis,
              { record: true },
            );
            if (Result.isFailure(saved)) return saved;
            moveActions = generated;
          }
        } else if (
          targets.length === 0 ||
          deps.generateTaskMatch === undefined
        ) {
          const moveBasis = "none";
          if (storedMove.length > 0 || storedBasis.move !== moveBasis) {
            const saved = deps.repository.saveUnassignedPart(
              chatId,
              "move",
              [],
              moveBasis,
            );
            if (Result.isFailure(saved)) return saved;
          }
        } else {
          const plan = planThreadMoveRecommendations(
            targets,
            history.exchanges,
          );
          const moveBasis = `move:${hashOf(JSON.stringify([THREAD_MOVE_PROMPT_VERSION, plan.prompt]))}`;
          if (storedBasis.move === moveBasis) {
            moveActions = storedMove;
          } else {
            const started = start(
              moveKey,
              { chatId, groupId: chat.groupId, taskId: null },
              moveBasis,
              {
                ...plan,
                generate: deps.generateTaskMatch,
                version: THREAD_MOVE_PROMPT_VERSION,
                save: (parsed, meta) =>
                  deps.repository.saveUnassignedPart(
                    chatId,
                    "move",
                    parsed,
                    moveBasis,
                    meta,
                  ),
              },
              [],
            );
            moveActions = started.actions;
            moveGenerating = started.generating;
          }
        }

        // 2. 通常の推奨アクション（会話のやりとりと環境の指示から提案。#786）
        const normalKey = `normal:${chatId}`;
        let normalActions: RecommendedAction[] = storedNormal;
        let normalGenerating = false;
        let modelError: string | undefined;
        const environment =
          deps.environmentOf?.({
            taskId: null,
            environmentId: chat.environmentId,
            cwd: chat.cwd,
          }) ?? "";
        const model = deps.modelStatus?.();
        if (model?.error) {
          modelError = model.error;
        } else if (running.has(normalKey)) {
          normalGenerating = true;
        } else {
          const normalBasis = unassignedNormalBasisOf(
            history.latestMessageId,
            history.latestMessageText,
            recommendationBasis(promptVersion, environment, model),
          );
          if (storedBasis.normal === normalBasis) {
            normalActions = storedNormal;
          } else if (deps.generate === undefined) {
            normalActions = [];
          } else {
            const prompt = buildChatRecommendationPrompt({
              task: null,
              exchanges: history.exchanges,
              environment,
            });
            const started = start(
              normalKey,
              { chatId, groupId: chat.groupId, taskId: null },
              normalBasis,
              {
                generate: deps.generate,
                prompt,
                version: promptVersion,
                parse: parseChatRecommendations(history.exchanges),
                save: (parsed, meta) =>
                  deps.repository.saveUnassignedPart(
                    chatId,
                    "normal",
                    parsed,
                    normalBasis,
                    meta,
                  ),
              },
              storedNormal,
            );
            normalActions = started.actions;
            normalGenerating = started.generating;
          }
        }
        return Result.succeed<ChatRecommendations>({
          actions: [...moveActions, ...normalActions],
          generating: moveGenerating || normalGenerating,
          ...(modelError === undefined ? {} : { modelError }),
        });
      }),
    );

  return {
    /**
     * スレッドの推奨アクション。やりとりかタスク情報が前に作ったときから変わっていれば、
     * 裏で作り直しを始め、作り終えるまでは前の候補を返す。
     */
    get: (
      chatId: string,
    ): Result.Result<
      ChatRecommendations,
      ChatNotFoundError | TaskNotFoundError | DatabaseError
    > =>
      Result.pipe(
        deps.chats.getChat(chatId),
        Result.andThen(({ chat }) => {
          if (
            chat.managesTaskId !== null ||
            chat.archivedAt !== null ||
            chat.branchArchivedAt !== null ||
            chat.status === "running" ||
            chat.status === "awaiting_approval"
          ) {
            return Result.succeed(noRecommendations);
          }
          const taskId = chat.taskId;
          const cwd = chat.cwd;
          return Result.pipe(
            Result.do(),
            Result.bind("stored", () => deps.repository.get(chatId)),
            Result.bind("history", () => deps.repository.exchangesOf(chatId)),
            Result.andThen(({ stored, history }) => {
              if (
                !history.hasAssistantAnswer ||
                history.exchanges.length === 0
              ) {
                return Result.succeed(noRecommendations);
              }
              if (taskId === null) {
                return getUnassigned(chat, history, stored);
              }
              return Result.pipe(
                deps.tasks.getTask(taskId),
                Result.map((task): ChatRecommendations => {
                  if (task.archivedAt !== null) return noRecommendations;
                  const actions =
                    stored?.actions.filter(
                      (action) => action.moveToTaskId === undefined,
                    ) ?? [];
                  if (running.has(chatId)) return { actions, generating: true };
                  const environment =
                    deps.environmentOf?.({ taskId, cwd }) ?? "";
                  const model = deps.modelStatus?.();
                  if (model?.error)
                    return {
                      actions,
                      generating: false,
                      modelError: model.error,
                    };
                  const basis = basisOf(
                    task,
                    history.latestMessageId,
                    history.latestMessageText,
                    recommendationBasis(promptVersion, environment, model),
                  );
                  if (stored?.basis === basis)
                    return { actions, generating: false };
                  if (deps.generate === undefined) return noRecommendations;
                  const prompt = buildChatRecommendationPrompt({
                    task,
                    exchanges: history.exchanges,
                    environment,
                  });
                  return start(
                    chatId,
                    { chatId, groupId: chat.groupId, taskId },
                    basis,
                    {
                      generate: deps.generate,
                      prompt,
                      version: promptVersion,
                      parse: parseChatRecommendations(history.exchanges),
                    },
                    actions,
                  );
                }),
              );
            }),
            Result.map(visibleFor(chat)),
          );
        }),
      ),
    /** 所属タスクを変更するときの候補（#686）。モデルの呼び出しや保存はしない。 */
    moveSuggestions: (
      chatId: string,
    ): Result.Result<
      ThreadMoveSuggestion[],
      ChatNotFoundError | DatabaseError
    > =>
      Result.pipe(
        deps.chats.getChatRow(chatId),
        Result.andThen((chat) => {
          if (chat.managesTaskId !== null || chat.archivedAt !== null) {
            return Result.succeed<ThreadMoveSuggestion[]>([]);
          }
          if (chat.taskId === null) {
            if (running.has(`move:${chatId}`))
              return Result.succeed<ThreadMoveSuggestion[]>([]);
            return Result.pipe(
              Result.do(),
              Result.bind("stored", () => deps.repository.get(chatId)),
              Result.bind("targets", () => unassignedTargets()),
              Result.map(({ stored, targets }) => {
                const active = new Set(targets.map(({ id }) => id));
                return (stored?.actions ?? []).flatMap((action) =>
                  action.moveToTaskId === undefined ||
                  !active.has(action.moveToTaskId)
                    ? []
                    : [{ taskId: action.moveToTaskId, reason: action.reason }],
                );
              }),
            );
          }
          return Result.pipe(
            Result.do(),
            Result.bind("history", () => deps.repository.exchangesOf(chatId)),
            Result.bind("targets", () => deps.repository.moveTargets()),
            Result.map(({ history, targets }) =>
              scoreThreadMoveTargets(
                targets.filter((target) => target.id !== chat.taskId),
                history.exchanges,
              )
                .filter(({ score }) => score > 0)
                .map(({ task }) => ({ taskId: task.id })),
            ),
          );
        }),
      ),
    /**
     * 候補を実行したことを履歴に記録する（#508。スレッドの推奨アクションの「実行」）。
     * 記録できなくても実行はできているので、失敗はログに出すだけにする。
     */
    recordRun: (actionId: string, chatId: string): void => {
      const recorded = deps.repository.recordRun(actionId, chatId);
      if (Result.isFailure(recorded)) onError(recorded.error, { chatId });
    },
    /** 会話の推奨アクション履歴（古い順。#508・#612）。 */
    listHistory: (chatId: string) => deps.repository.listHistory(chatId),
    /** 作り直しを待つ（テスト用）。 */
    settled: async () => {
      await Promise.all(running.values());
    },
  };
};

export type ChatRecommendationService = ReturnType<
  typeof createChatRecommendationService
>;
