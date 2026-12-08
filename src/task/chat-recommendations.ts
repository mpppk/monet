/**
 * スレッド（会話）ごとの「推奨アクション」（#457）。開いている会話のこれまでのやりとりと、
 * 所属するタスクの情報（名前・説明・状態・進捗メモ）から、この会話の続きとして
 * 次に AI に依頼するとよい作業を AI で提案する。
 *
 * - 作るのはスレッドを開いていて、回答が終わったとき（開いていないスレッドのためには AI を呼ばない）
 * - 会話のやりとりもタスクの情報も前に作ったときから変わっていなければ、保存済みの候補を返す
 * - 回答の生成中・承認待ちのとき、タスク管理スレッド、未所属のスレッド、アーカイブ済みのタスクには作らない
 * - 失敗しても例外を投げず、前の候補を残して会話に影響させない
 * - 会話の本体が読む環境の指示（AGENTS.md・CLAUDE.md・スキルなど）も材料にする（#485）
 */
import { createHash } from "node:crypto";
import { Result } from "@praha/byethrow";
import { desc, eq } from "drizzle-orm";
import type {
  ChatNotFoundError,
  ChatRepository,
} from "../db/chat-repository.ts";
import { DatabaseError } from "../db/chat-repository.ts";
import type { Db } from "../db/index.ts";
import { createRecommendationHistoryRepository } from "../db/recommendation-history-repository.ts";
import {
  chatRecommendations,
  chats,
  messages,
  type RecommendedAction,
  recommendationHistory,
  type TaskRow,
} from "../db/schema.ts";
import type {
  TaskNotFoundError,
  TaskRepository,
} from "../db/task-repository.ts";
import type { UsageScope } from "../usage/kinds.ts";
import { TASK_STATUS_LABELS } from "../web/lib/task-status.ts";
import { ENVIRONMENT_RULES, hashOf } from "./project-instructions.ts";
import {
  MAX_REASON_LENGTH,
  MAX_RECOMMENDED_ACTIONS,
  normalizeRecommendationGenerationResult,
  parseRecommendations,
  RECOMMENDATION_MODEL,
  type RecommendationGenerationResult,
  type TaskRecommendations,
} from "./recommendations.ts";

const MAX_TITLE_LENGTH = 40;
/** モデルに渡すやりとりの数と、1 件・全体の文字数の上限（呼び出しを軽く保つ）。 */
const MAX_EXCHANGE_MESSAGES = 20;
const MAX_MESSAGE_LENGTH = 800;
const MAX_EXCHANGES_LENGTH = 10_000;

/** スレッドの推奨アクションを作るシステムプロンプト。 */
export const CHAT_RECOMMENDATION_SYSTEM_PROMPT = [
  "あなたはタスクを進める相棒です。与えられたタスクの情報（名前・説明・状態・進捗メモ）と、この会話での利用者と AI のこれまでのやりとりを読み、この会話の続きとして次に AI（Claude Code）に依頼するとよい具体的な作業を提案します。JSON だけを出力します。",
  "ルール:",
  `- 候補は 0〜${MAX_RECOMMENDED_ACTIONS} 件。役に立つものだけを、優先度の高い順に並べる。提案できることが無ければ空配列`,
  "- すでに終わっている作業・やりとりで断られた作業は提案しない",
  `- title: 画面のボタンの横に出す短い名前（${MAX_TITLE_LENGTH} 文字まで）。「〜する」の形で、やることが分かるようにする`,
  "- prompt: この会話の続きとして AI にそのまま送る依頼の本文。これまでのやりとりは会話に残っているので、すでに済んだ背景は繰り返さず、次にやってほしいことを簡潔に具体的に書く",
  `- reason: 既知の状況に照らして、なぜ今この作業を推奨するのか（${MAX_REASON_LENGTH} 文字まで）`,
  "- 利用者の確認や判断が要る作業は、AI が調べて案を出すところまでを依頼にする",
  ...ENVIRONMENT_RULES,
  '- 出力形式: {"actions": [{"title": "", "prompt": "", "reason": ""}]}',
].join("\n");

/** スレッドの推奨アクションの生成に使うモデル。 */
export const CHAT_RECOMMENDATION_MODEL = RECOMMENDATION_MODEL;

/**
 * スレッドの推奨アクションの Provider 設定。Claude Code のシステムプロンプト・ツール・設定ファイルを
 * 使わず、セッションも保存しない軽い呼び出し。
 */
export const CHAT_RECOMMENDATION_SETTINGS = {
  systemPrompt: CHAT_RECOMMENDATION_SYSTEM_PROMPT,
  tools: [] as string[],
  settingSources: [] as [],
  persistSession: false,
  maxTurns: 1,
};

/** 提案の材料にする会話のやりとりの 1 件。 */
export type ChatExchange = {
  role: "user" | "assistant";
  text: string;
};

/** 提案の材料。 */
export type ChatRecommendationSource = {
  task: Pick<TaskRow, "name" | "description" | "status" | "progressNote">;
  /** 古い順。 */
  exchanges: readonly ChatExchange[];
  /** 環境の指示の `<environment>` ブロック（#485）。無ければ空か省略。 */
  environment?: string | undefined;
};

const truncate = (value: string, max: number): string => {
  const chars = [...value];
  return chars.length <= max ? value : `${chars.slice(0, max).join("")}…`;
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
    "次のタスクと会話について、この会話の続きとして次に AI に依頼するとよい作業を提案してください。",
    "<chat-recommendation>",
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
    "</task>",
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

/** UIMessage の parts から本文（text パーツ）だけを取り出す。 */
const textOfParts = (parts: unknown[]): string =>
  parts
    .flatMap((part) =>
      typeof part === "object" &&
      part !== null &&
      (part as { type?: unknown }).type === "text" &&
      typeof (part as { text?: unknown }).text === "string"
        ? [(part as { text: string }).text]
        : [],
    )
    .join("\n")
    .trim();

const run = <T>(fn: () => T): Result.Result<T, DatabaseError> =>
  Result.try({ try: fn, catch: (cause) => new DatabaseError({ cause }) });

/** スレッドの推奨アクションの保存と、提案の材料の読み出し。 */
export const createChatRecommendationRepository = (db: Db) => ({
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
              basis,
              actions,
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
        .where(eq(messages.chatId, chatId))
        .orderBy(desc(messages.seq))
        .limit(MAX_EXCHANGE_MESSAGES * 2)
        .all();
      const hasAssistantAnswer = rows.some((row) => row.role === "assistant");
      const latest = rows[0];
      const latestMessageId = latest?.id ?? null;
      const latestMessageText =
        latest === undefined ? "" : textOfParts(latest.parts);
      const picked: ChatExchange[] = [];
      let total = 0;
      for (const row of rows) {
        const text = textOfParts(row.parts);
        if (text === "") continue;
        const clipped = truncate(text, MAX_MESSAGE_LENGTH);
        total += clipped.length;
        if (total > MAX_EXCHANGES_LENGTH) break;
        picked.push({ role: row.role, text: clipped });
        if (picked.length >= MAX_EXCHANGE_MESSAGES) break;
      }
      return {
        exchanges: picked.reverse(),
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

export type ChatRecommendations = TaskRecommendations;

export const createChatRecommendationService = (deps: {
  chats: Pick<ChatRepository, "getChat">;
  tasks: Pick<TaskRepository, "getTask">;
  repository: ChatRecommendationRepository;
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
  /**
   * 環境の指示の `<environment>` ブロック（#485）。スレッドの作業ディレクトリ（cwd）の指示を読む。
   * 省略すると渡さない。
   */
  environmentOf?:
    | ((params: { taskId: string; cwd: string }) => string)
    | undefined;
  onError?: (error: unknown) => void;
}) => {
  const defaultModel =
    deps.model === undefined ? CHAT_RECOMMENDATION_MODEL : deps.model;
  const promptVersion =
    deps.promptVersion === undefined
      ? CHAT_RECOMMENDATION_PROMPT_VERSION
      : deps.promptVersion;
  const onError =
    deps.onError ??
    ((error: unknown) =>
      console.warn("スレッドの推奨アクションを作れませんでした:", error));
  /** 作っている最中の会話（同じ会話で同時に作らない）。 */
  const running = new Map<string, Promise<void>>();
  /**
   * 生成に失敗した材料の印（会話ごと）。同じ材料でポーリングのたびに再実行し続けないようにする。
   * やりとりかタスク情報が変われば印も変わるので、そのときは作り直す。
   */
  const failedBases = new Map<string, string>();

  const generate = async (
    chatId: string,
    source: ChatRecommendationSource,
    basis: string,
  ) => {
    try {
      const raw = await deps.generate?.(buildChatRecommendationPrompt(source), {
        chatId,
      });
      if (raw === undefined) return;
      const { text: output, model } = normalizeRecommendationGenerationResult(
        raw,
        defaultModel,
      );
      const parsed = parseRecommendations(output);
      if (parsed === undefined) {
        failedBases.set(chatId, basis);
        onError(new Error(`出力を読めませんでした: ${output.slice(0, 200)}`));
        return;
      }
      const saved = deps.repository.save(
        chatId,
        parsed.map((action) => ({ id: crypto.randomUUID(), ...action })),
        basis,
        { record: true, model, promptVersion },
      );
      if (Result.isFailure(saved)) {
        failedBases.set(chatId, basis);
        onError(saved.error);
        return;
      }
      failedBases.delete(chatId);
    } catch (error) {
      failedBases.set(chatId, basis);
      onError(error);
    }
  };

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
          // 未所属のスレッド・タスク管理スレッド・回答の生成中/承認待ちは出さない
          if (
            chat.taskId === null ||
            chat.managesTaskId !== null ||
            chat.status === "running" ||
            chat.status === "awaiting_approval"
          ) {
            return Result.succeed<ChatRecommendations>({
              actions: [],
              generating: false,
            });
          }
          const taskId = chat.taskId;
          const cwd = chat.cwd;
          return Result.pipe(
            Result.do(),
            Result.bind("task", () => deps.tasks.getTask(taskId)),
            Result.bind("stored", () => deps.repository.get(chatId)),
            Result.bind("history", () => deps.repository.exchangesOf(chatId)),
            Result.andThen(({ task, stored, history }) => {
              const actions = stored?.actions ?? [];
              if (running.has(chatId)) {
                return Result.succeed<ChatRecommendations>({
                  actions,
                  generating: true,
                });
              }
              const environment = deps.environmentOf?.({ taskId, cwd }) ?? "";
              const basis = basisOf(
                task,
                history.latestMessageId,
                history.latestMessageText,
                environment,
              );
              if (stored?.basis === basis) {
                return Result.succeed<ChatRecommendations>({
                  actions,
                  generating: false,
                });
              }
              // 同じ材料で直前に失敗していれば、前の候補のままにして再実行を繰り返さない
              if (failedBases.get(chatId) === basis) {
                return Result.succeed<ChatRecommendations>({
                  actions,
                  generating: false,
                });
              }
              // 回答が無い・アーカイブ済みのタスクには作らない
              const empty =
                !history.hasAssistantAnswer || history.exchanges.length === 0;
              if (
                empty ||
                task.archivedAt !== null ||
                deps.generate === undefined
              ) {
                return Result.pipe(
                  deps.repository.save(chatId, [], basis),
                  Result.map(
                    (): ChatRecommendations => ({
                      actions: [],
                      generating: false,
                    }),
                  ),
                );
              }
              const job = generate(
                chatId,
                { task, exchanges: history.exchanges, environment },
                basis,
              ).finally(() => running.delete(chatId));
              running.set(chatId, job);
              return Result.succeed<ChatRecommendations>({
                actions,
                generating: true,
              });
            }),
          );
        }),
      ),
    /**
     * 候補を実行したことを履歴に記録する（#508。スレッドの推奨アクションの「実行」）。
     * 記録できなくても実行はできているので、失敗はログに出すだけにする。
     */
    recordRun: (actionId: string, chatId: string): void => {
      const recorded = deps.repository.recordRun(actionId, chatId);
      if (Result.isFailure(recorded)) onError(recorded.error);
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
