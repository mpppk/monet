import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import {
  and,
  asc,
  desc,
  eq,
  exists,
  getTableColumns,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import {
  AGENT_SWITCH_PART,
  type AgentSwitchData,
} from "../chat/agent-switch.ts";
import type { AutomaticCompaction } from "../chat/auto-compaction.ts";
import {
  BRANCH_SUMMARY_PART,
  type BranchSummaryData,
  branchSummaryOf,
} from "../chat/branch-summary.ts";
import type { ChatMessageMetadata } from "../chat/chat-service.ts";
import { isFastModeAgent } from "../chat/fast-mode.ts";
import { geminiMessage, geminiQuestionOf } from "../chat/gemini-question.ts";
import {
  HISTORY_CONTEXT_SIZE,
  HISTORY_MIN_ORDINARY,
  HISTORY_PAGE_EXTRA,
  HISTORY_PAGE_SIZE,
  type HistoryPageRequest,
  isOrdinaryMessage,
  type OlderHistory,
} from "../chat/history-page.ts";
import {
  type AnswerQuote,
  isWikiPageQuote,
  type QuoteRange,
  questionTextOf,
  quotesOf,
} from "../chat/quote.ts";
import type { AnswerSaveFailure } from "../chat/save-answer.ts";
import { canDeliverSideResult } from "../chat/side-delivery.ts";
import {
  VISUALIZATION_WIRE_NAME,
  type Visualization,
  visualizationsIn,
} from "../chat/visualization.ts";
import type { CodexTurnAnchor } from "../provider/codex/turn-anchor.ts";
import type { PromptCacheObservation } from "../provider/map-stream.ts";
import type { ProviderPromptCacheObservation } from "../provider/prompt-cache.ts";
import { DEFAULT_AUTO_COMPACTION_KEY, readAppState } from "./app-state.ts";
import type { Db } from "./index.ts";
import {
  type AgentId,
  type ChatRow,
  type ChatStatus,
  type ContextUsage,
  chats,
  type MessageRow,
  messages,
  routineRuns,
  routines,
  tasks,
  threadWorkSummaries,
  wikis,
} from "./schema.ts";
import { activeNoteIds } from "./wiki-redirects.ts";

export class ChatNotFoundError extends ErrorFactory({
  name: "ChatNotFoundError",
  message: (fields) => `Chat not found: ${fields.chatId}`,
  fields: ErrorFactory.fields<{ chatId: string }>(),
}) {}

export class DatabaseError extends ErrorFactory({
  name: "DatabaseError",
  message: "A database error occurred",
}) {}

export class WikiChatTaskError extends ErrorFactory({
  name: "WikiChatTaskError",
  message: "Wiki ページの会話は別のタスクに移動できません。",
}) {}

export class GeminiMessageNotFoundError extends ErrorFactory({
  name: "GeminiMessageNotFoundError",
  message: (fields) =>
    `Gemini message not found: ${fields.chatId}/${fields.messageId}`,
  fields: ErrorFactory.fields<{ chatId: string; messageId: string }>(),
}) {}

export class NotGeminiMessageError extends ErrorFactory({
  name: "NotGeminiMessageError",
  message: "Gemini の質問項目以外は削除できません。",
  fields: ErrorFactory.fields<{ chatId: string; messageId: string }>(),
}) {}

export type MessageSummaryOutcome =
  | { summary: string; summaryError?: never }
  | { summary?: never; summaryError: string };

/** 会話の中の分岐点（#235）と、そこから回答を引用して分岐した会話の引用（#239）。 */
export type ForkPoint = {
  /** 分岐点の回答（この会話のメッセージ）の id。 */
  messageId: string;
  /** この回答から分岐した会話（作った順）。 */
  chatIds: string[];
  /**
   * そのうち、回答の一部を引用して質問した会話と、その引用。
   * question はその会話で最初に送った質問の本文（紫の破線のプレビューに出す。#266）。
   */
  quotes: {
    chatId: string;
    text: string;
    range?: QuoteRange;
    question: string;
  }[];
};

/** タスクの会話で作った図と、作った会話・回答。 */
export type TaskVisualization = {
  chatId: string;
  title: string;
  branchTitle: string;
  messageId: string;
  toolCallId: string;
  createdAt: Date;
  data: Visualization;
  /** この図がある会話。作成した会話が先頭で、分岐して引き継いだ会話が続く。 */
  usages: {
    chatId: string;
    title: string;
    branchTitle: string;
    /** その会話の中で図がある回答。 */
    messageId: string;
    /** 分岐元から引き継いだか。 */
    inherited: boolean;
  }[];
};

/** スレッド全体の分岐・経路グラフに出す分岐点の情報（#644）。 */
export type GroupForkPoint = {
  /** 分岐点の回答の抜粋と、質問を基準に数えたターン。 */
  answer?: string;
  turnNumber?: number;
  branchId: string;
  parentId: string;
  /** 分岐元の会話に現在も存在する分岐点の回答メッセージ ID。編集等で消えていれば null。 */
  messageId: string | null;
  /** 分岐元の会話内での位置（並び順用。不明なら null）。 */
  seq: number | null;
  /** 分岐元の質問の短い抜粋（空なら ""）。 */
  question: string;
};

const FORK_EXCERPT_MAX_LENGTH = 32;

const forkExcerpt = (parts: readonly unknown[]): string => {
  const normalized = questionTextOf(parts)
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/\[([^\]\n]*)\]\([^)\n]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  const chars = [...normalized];
  if (chars.length === 0) return "";
  return chars.length > FORK_EXCERPT_MAX_LENGTH
    ? `${chars.slice(0, FORK_EXCERPT_MAX_LENGTH - 1).join("")}…`
    : normalized;
};

const run = <T>(fn: () => T): Result.Result<T, DatabaseError> =>
  Result.try({ try: fn, catch: (cause) => new DatabaseError({ cause }) });

const requireChat = (
  row: ChatRow | undefined,
  chatId: string,
): Result.Result<ChatRow, ChatNotFoundError> =>
  row === undefined
    ? Result.fail(new ChatNotFoundError({ chatId }))
    : Result.succeed(row);

export type NewMessage = {
  id: string;
  role: "user" | "assistant";
  parts: unknown[];
  metadata?: unknown;
  sdkUuid?: string | null;
};

export type ChatUpdate = Partial<
  Pick<
    ChatRow,
    | "title"
    | "sessionId"
    | "forkSessionId"
    | "forkFromUuid"
    | "contextUsage"
    | "lastCompactedMessageId"
    | "model"
    | "effort"
    | "fastMode"
    | "status"
    | "agent"
    | "autoCompact"
  >
>;

/** 分岐に引き継ぐ履歴では、分岐元の回答の未読の印を外す。 */
const withoutUnreadAnswer = (metadata: unknown): unknown => {
  if (
    typeof metadata !== "object" ||
    metadata === null ||
    !("unreadAnswerToken" in metadata)
  )
    return metadata;
  const { unreadAnswerToken: _, ...rest } = metadata;
  return rest;
};

const withoutAutomaticCompaction = (metadata: unknown): unknown => {
  if (
    typeof metadata !== "object" ||
    metadata === null ||
    !("automaticCompaction" in metadata)
  )
    return metadata;
  const { automaticCompaction: _, ...rest } = metadata;
  return rest;
};

/** 会話とメッセージの永続化。すべて同期（bun:sqlite）で、失敗は Result で返す。 */
export const createChatRepository = (db: Db) => {
  const findChat = (chatId: string) =>
    run(() => db.select().from(chats).where(eq(chats.id, chatId)).get());
  const getChatRow = (chatId: string) =>
    Result.pipe(
      findChat(chatId),
      Result.andThen((row) => requireChat(row, chatId)),
    );

  const wikiChatWhere = (taskId: string, pageId: string) =>
    and(
      eq(chats.taskId, taskId),
      inArray(chats.wikiPageId, activeNoteIds(db, pageId)),
      isNull(chats.parentId),
    );

  const initialAutoCompaction = (store: Pick<Db, "select">, agent: AgentId) =>
    agent === "claude-code" &&
    readAppState(store, DEFAULT_AUTO_COMPACTION_KEY) === true;

  const newChatValues = (
    input: {
      cwd: string;
      taskId?: string | null;
      environmentId?: string | null;
      wikiPageId?: string;
      model?: string;
      effort?: string | null;
      fastMode?: boolean;
      title?: string;
      id?: string;
      agent?: AgentId;
      managesTaskId?: string;
    },
    store: Pick<Db, "select"> = db,
  ) => {
    const now = new Date();
    const id = input.id ?? crypto.randomUUID();
    const agent = input.agent ?? "claude-code";
    return {
      id,
      groupId: id,
      taskId: input.taskId ?? null,
      environmentId: input.environmentId ?? null,
      wikiPageId: input.wikiPageId ?? null,
      cwd: input.cwd,
      model: input.model ?? "default",
      effort: input.effort ?? null,
      fastMode: isFastModeAgent(agent) && input.fastMode === true,
      title: input.title ?? "",
      agent,
      autoCompact: initialAutoCompaction(store, agent),
      managesTaskId: input.managesTaskId ?? null,
      createdAt: now,
      updatedAt: now,
    };
  };

  return {
    openCos: (
      input: Parameters<typeof newChatValues>[0] & {
        id: string;
        environmentId: string;
      },
    ): Result.Result<ChatRow, DatabaseError> =>
      run(() =>
        db
          .insert(chats)
          .values(newChatValues({ ...input, title: "CoS" }))
          .onConflictDoUpdate({
            target: chats.id,
            set: { archivedAt: null, branchArchivedAt: null },
          })
          .returning()
          .get(),
      ),
    createChat: (
      input: Omit<Parameters<typeof newChatValues>[0], "wikiPageId">,
    ): Result.Result<ChatRow, DatabaseError> =>
      run(() =>
        db.insert(chats).values(newChatValues(input)).returning().get(),
      ),

    listWikiChats: (taskId: string, pageId: string) =>
      run(() =>
        db
          .select()
          .from(chats)
          .where(wikiChatWhere(taskId, pageId))
          .orderBy(desc(chats.updatedAt), desc(chats.createdAt))
          .all(),
      ),

    createWikiChat: (input: {
      agent?: AgentId;
      id: string;
      taskId: string;
      wikiPageId: string;
      title: string;
      cwd: string;
      fastMode?: boolean;
    }): Result.Result<ChatRow, DatabaseError> =>
      run(() =>
        db.insert(chats).values(newChatValues(input)).returning().get(),
      ),

    /** タスクの、廃止した以前のタスク管理スレッド（#391）。無ければ undefined。 */
    getManagerChat: (
      taskId: string,
    ): Result.Result<ChatRow | undefined, DatabaseError> =>
      run(() =>
        db.select().from(chats).where(eq(chats.managesTaskId, taskId)).get(),
      ),

    /** 廃止した以前のタスク管理スレッドと、そのタスク（#391）。 */
    listManagerChats: (): Result.Result<
      { id: string; managesTaskId: string }[],
      DatabaseError
    > =>
      run(() =>
        db
          .select({ id: chats.id, managesTaskId: chats.managesTaskId })
          .from(chats)
          .where(isNotNull(chats.managesTaskId))
          .all()
          .flatMap((row) =>
            row.managesTaskId === null
              ? []
              : [{ id: row.id, managesTaskId: row.managesTaskId }],
          ),
      ),

    /** 更新日時の新しい順。 */
    listChats: () =>
      run(() =>
        db
          .select({
            ...getTableColumns(chats),
            // 同じスレッドで何回実行しても、分岐を含む各会話は1件ずつ返す。
            // 既存スレッドに紐づけたルーティン（target_chat_id = chats.group_id）は除外する（#852）。
            routineId: sql<
              string | null
            >`(select rr.routine_id from routine_runs rr inner join routines rt on rt.id = rr.routine_id where rr.chat_id = chats.group_id and (rt.target_chat_id is null or rt.target_chat_id != chats.group_id) limit 1)`,
          })
          .from(chats)
          .orderBy(desc(chats.updatedAt), desc(chats.createdAt))
          .all(),
      ),

    listAutoCompactionChatsOfTask: (taskId: string) =>
      run(() =>
        db
          .select({ id: chats.id })
          .from(chats)
          .where(and(eq(chats.taskId, taskId), eq(chats.autoCompact, true)))
          .all(),
      ),

    canAutoCompact: (chat: ChatRow): boolean => {
      if (
        !chat.autoCompact ||
        chat.archivedAt !== null ||
        chat.branchArchivedAt !== null
      ) {
        return false;
      }
      const { taskId } = chat;
      if (taskId === null) return true;
      const activeTask = run(() =>
        db
          .select({ id: tasks.id })
          .from(tasks)
          .where(
            and(
              eq(tasks.id, taskId),
              isNull(tasks.archivedAt),
              ne(tasks.status, "done"),
            ),
          )
          .get(),
      );
      return Result.isSuccess(activeTask) && activeTask.value !== undefined;
    },

    /** タイトルと会話の本文を、スレッドごとに検索する。本文そのものは結果に含めない。 */
    searchThreadGroups: (input: {
      query?: string | undefined;
      excludeGroupId?: string | undefined;
      taskId?: string | null | undefined;
      updatedSince?: number | undefined;
      updatedUntil?: number | undefined;
      includeArchived: boolean;
      offset: number;
      limit: number;
    }) =>
      run(() => {
        const member = alias(chats, "member");
        const activity = db
          .select({
            groupId: member.groupId,
            updatedAt: sql<number>`max(${member.updatedAt})`.as("latest"),
          })
          .from(member)
          .groupBy(member.groupId)
          .as("activity");
        const query = input.query?.trim();
        const matchingBody = db
          .select({ id: messages.id })
          .from(member)
          .innerJoin(messages, eq(messages.chatId, member.id))
          .where(
            and(
              eq(member.groupId, chats.groupId),
              sql`exists (
                select 1 from json_each(${messages.parts}) as part
                where json_extract(part.value, '$.type') = 'text'
                  and instr(lower(json_extract(part.value, '$.text')), lower(${query ?? ""})) > 0
              )`,
            ),
          );
        const summary = db
          .select({ summary: threadWorkSummaries.summary })
          .from(member)
          .innerJoin(
            threadWorkSummaries,
            eq(threadWorkSummaries.chatId, member.id),
          )
          .where(eq(member.groupId, chats.groupId))
          .orderBy(desc(threadWorkSummaries.updatedAt))
          .limit(1);
        return db
          .select({
            id: chats.id,
            title: chats.title,
            taskId: chats.taskId,
            taskName: tasks.name,
            archivedAt: chats.archivedAt,
            createdAt: chats.createdAt,
            updatedAt: activity.updatedAt,
            summary: sql<string | null>`(${summary})`,
          })
          .from(chats)
          .innerJoin(activity, eq(activity.groupId, chats.groupId))
          .leftJoin(tasks, eq(tasks.id, chats.taskId))
          .where(
            and(
              isNull(chats.parentId),
              isNull(chats.managesTaskId),
              input.excludeGroupId === undefined
                ? undefined
                : ne(chats.groupId, input.excludeGroupId),
              input.includeArchived ? undefined : isNull(chats.archivedAt),
              input.taskId === undefined
                ? undefined
                : input.taskId === null
                  ? isNull(chats.taskId)
                  : eq(chats.taskId, input.taskId),
              input.updatedSince === undefined
                ? undefined
                : gte(activity.updatedAt, input.updatedSince),
              input.updatedUntil === undefined
                ? undefined
                : lte(activity.updatedAt, input.updatedUntil),
              query === undefined || query === ""
                ? undefined
                : sql`(instr(lower(${chats.title}), lower(${query})) > 0 or ${exists(matchingBody)})`,
            ),
          )
          .orderBy(
            desc(activity.updatedAt),
            desc(chats.createdAt),
            asc(chats.id),
          )
          .offset(input.offset)
          .limit(input.limit)
          .all();
      }),

    /**
     * 会話ごとの、回答のプロンプトキャッシュの観測値とモデル（古い順）。左ペインの印（#515）に使う。
     * 回答の本文は読まず、メタデータから必要な値だけを取り出す。観測の無い回答は含めない。
     */
    listPromptCacheObservations: (
      chatIds: readonly string[],
    ): Result.Result<
      Map<
        string,
        {
          cache: PromptCacheObservation | ProviderPromptCacheObservation;
          model: string | undefined;
        }[]
      >,
      DatabaseError
    > =>
      run(() => {
        const observed = new Map<
          string,
          {
            cache: PromptCacheObservation | ProviderPromptCacheObservation;
            model: string | undefined;
          }[]
        >();
        if (chatIds.length === 0) return observed;
        const cacheJson = sql<string | null>`coalesce(
          json_extract(${messages.metadata}, '$.promptCache'),
          json_extract(${messages.metadata}, '$.claudeCode.promptCache')
        )`;
        const rows = db
          .select({
            chatId: messages.chatId,
            model: sql<
              string | null
            >`json_extract(${messages.metadata}, '$.model')`,
            cache: cacheJson,
          })
          .from(messages)
          .where(
            and(
              inArray(messages.chatId, [...chatIds]),
              eq(messages.role, "assistant"),
              sql`(${cacheJson} is not null or json_extract(${messages.metadata}, '$.agentSwitch') = 1)`,
            ),
          )
          .orderBy(asc(messages.chatId), asc(messages.seq))
          .all();
        for (const row of rows) {
          if (row.cache === null) {
            observed.delete(row.chatId);
            continue;
          }
          const list = observed.get(row.chatId) ?? [];
          list.push({
            cache: JSON.parse(row.cache) as
              | PromptCacheObservation
              | ProviderPromptCacheObservation,
            model: row.model ?? undefined,
          });
          observed.set(row.chatId, list);
        }
        return observed;
      }),

    getChatRow,

    /** 生成なしで AI を切り替え、元のセッションと切り替え位置を同じトランザクションで記録する。 */
    switchAgent: (
      chatId: string,
      settings: Pick<ChatRow, "agent" | "model" | "effort"> & {
        fastMode?: boolean;
      },
    ): Result.Result<ChatRow | undefined, DatabaseError> =>
      run(() =>
        db.transaction(
          (tx) => {
            const chat = tx
              .select()
              .from(chats)
              .where(eq(chats.id, chatId))
              .get();
            if (
              chat === undefined ||
              chat.status === "running" ||
              chat.status === "awaiting_approval"
            )
              return undefined;
            if (chat.agent === settings.agent) return chat;
            const hasMessages =
              tx
                .select({ id: messages.id })
                .from(messages)
                .where(eq(messages.chatId, chatId))
                .limit(1)
                .get() !== undefined;
            if (hasMessages) {
              const change: AgentSwitchData = {
                from: {
                  agent: chat.agent,
                  model: chat.model,
                  effort: chat.effort,
                  fastMode: chat.fastMode,
                  sessionId: chat.sessionId,
                  forkSessionId: chat.forkSessionId,
                },
                to: settings.agent,
              };
              tx.insert(messages)
                .values({
                  id: crypto.randomUUID(),
                  chatId,
                  role: "assistant",
                  seq: sql`(SELECT COALESCE(MAX(${messages.seq}) + 1, 0) FROM ${messages} WHERE ${messages.chatId} = ${chatId})`,
                  parts: [{ type: AGENT_SWITCH_PART, data: change }],
                  metadata: { agentSwitch: true },
                })
                .run();
            }
            return tx
              .update(chats)
              .set({
                agent: settings.agent,
                model: settings.model,
                effort: settings.effort,
                fastMode:
                  isFastModeAgent(settings.agent) && settings.fastMode === true,
                sessionId: null,
                forkSessionId: null,
                forkFromUuid: null,
                contextUsage: null,
                lastCompactedMessageId: null,
                autoCompact: initialAutoCompaction(tx, settings.agent),
                updatedAt: new Date(),
              })
              .where(eq(chats.id, chatId))
              .returning()
              .get();
          },
          { behavior: "immediate" },
        ),
      ),

    getChat: (
      chatId: string,
    ): Result.Result<
      { chat: ChatRow; messages: MessageRow[] },
      ChatNotFoundError | DatabaseError
    > =>
      Result.pipe(
        getChatRow(chatId),
        Result.andThen((chat) =>
          Result.pipe(
            run(() =>
              db
                .select()
                .from(messages)
                .where(eq(messages.chatId, chatId))
                .orderBy(asc(messages.seq))
                .all(),
            ),
            Result.map((rows) => ({ chat, messages: rows })),
          ),
        ),
      ),

    /**
     * 会話の履歴の一部を、古い順に返す（history-page.ts）。範囲の先頭は、なるべく質問にそろえる。
     * from の発言が無ければ最新の一部を返し、before の発言が無ければ何も返さない（画面の範囲が古い）。
     */
    getHistoryPage: (
      chat: Pick<ChatRow, "id" | "forkMessageId" | "inheritedCount">,
      request: HistoryPageRequest,
    ): Result.Result<
      {
        messages: MessageRow[];
        older: OlderHistory;
        /** through の発言。分岐元の回答を指定したら、この会話に写した回答。無ければ undefined。 */
        target: string | undefined;
        /** 引き継いだ範囲を除いた、最初の質問。範囲に入っていなくても返す。 */
        firstQuestion: MessageRow | undefined;
      },
      DatabaseError
    > =>
      run(() =>
        db.transaction((tx) => {
          const inChat = eq(messages.chatId, chat.id);
          const seqOf = (id: string | undefined) =>
            id === undefined
              ? undefined
              : tx
                  .select({ seq: messages.seq })
                  .from(messages)
                  .where(and(inChat, eq(messages.id, id)))
                  .get()?.seq;
          const end = seqOf(request.before);
          const beforeEnd = (seq = end) =>
            seq === undefined ? inChat : and(inChat, lt(messages.seq, seq));

          /** 新しいほうから limit 件。 */
          const newest = (seq: number | undefined, limit: number) =>
            tx
              .select()
              .from(messages)
              .where(beforeEnd(seq))
              .orderBy(desc(messages.seq))
              .limit(limit)
              .all();
          /** 質問の途中で切らないよう、直前の質問までさかのぼる。 */
          const aligned = (seq: number): number => {
            const question = tx
              .select({ seq: messages.seq })
              .from(messages)
              .where(
                and(inChat, lte(messages.seq, seq), eq(messages.role, "user")),
              )
              .orderBy(desc(messages.seq))
              .limit(1)
              .get()?.seq;
            return question === undefined || seq - question > HISTORY_PAGE_EXTRA
              ? seq
              : question;
          };
          const pageStart = (): number | undefined => {
            const rows = newest(end, HISTORY_PAGE_SIZE);
            const enough = () =>
              rows.filter(isOrdinaryMessage).length >= HISTORY_MIN_ORDINARY;
            // 自動通知が続いても、直近のやり取りを含める
            while (
              end === undefined &&
              !enough() &&
              rows.length < HISTORY_PAGE_EXTRA
            ) {
              const more = newest(rows.at(-1)?.seq, HISTORY_PAGE_SIZE);
              if (more.length === 0) break;
              rows.push(...more);
            }
            const oldest = rows.at(-1)?.seq;
            return oldest === undefined ? undefined : aligned(oldest);
          };

          let target = seqOf(request.through);
          if (
            target === undefined &&
            request.through !== undefined &&
            request.through === chat.forkMessageId
          ) {
            target = tx
              .select({ seq: messages.seq })
              .from(messages)
              .where(inChat)
              .orderBy(asc(messages.seq))
              .limit(1)
              .offset(Math.max(0, chat.inheritedCount - 1))
              .get()?.seq;
          }
          const start = Math.min(
            seqOf(request.from) ?? pageStart() ?? 0,
            ...(target === undefined
              ? []
              : [aligned(Math.max(0, target - HISTORY_CONTEXT_SIZE))]),
          );
          const stale = request.before !== undefined && end === undefined;
          const rows = stale
            ? []
            : tx
                .select()
                .from(messages)
                .where(and(beforeEnd(), gte(messages.seq, start)))
                .orderBy(asc(messages.seq))
                .all();

          // 使用量は、画面の合計（web/lib/usage.ts）と同じ数え方にする
          const sumOf = (path: string) =>
            sql<
              number | null
            >`sum(case when ${messages.role} = 'assistant' then json_extract(${messages.metadata}, ${path}) end)`;
          const older = tx
            .select({
              count: sql<number>`count(*)`,
              inputTokens: sumOf("$.usage.inputTokens"),
              outputTokens: sumOf("$.usage.outputTokens"),
              costUsd: sumOf("$.claudeCode.costUsd"),
              durationMs: sumOf("$.claudeCode.durationMs"),
            })
            .from(messages)
            .where(and(inChat, lt(messages.seq, start)))
            .get();
          const firstQuestion = tx
            .select()
            .from(messages)
            .where(and(inChat, eq(messages.role, "user")))
            .orderBy(asc(messages.seq))
            .limit(1)
            .offset(
              tx
                .select({ role: messages.role })
                .from(messages)
                .where(inChat)
                .orderBy(asc(messages.seq))
                .limit(chat.inheritedCount)
                .all()
                .filter(({ role }) => role === "user").length,
            )
            .get();
          return {
            messages: rows,
            older: {
              count: older?.count ?? 0,
              usage: {
                inputTokens: older?.inputTokens ?? 0,
                outputTokens: older?.outputTokens ?? 0,
                costUsd: older?.costUsd ?? undefined,
                durationMs: older?.durationMs ?? 0,
              },
            },
            target:
              target === undefined
                ? undefined
                : (tx
                    .select({ id: messages.id })
                    .from(messages)
                    .where(and(inChat, eq(messages.seq, target)))
                    .get()?.id ?? undefined),
            firstQuestion,
          };
        }),
      ),

    /**
     * タスクの全スレッド（分岐・アーカイブ済み・タスク管理スレッドを含む）の会話で作った図。新しい順。
     * 分岐が引き継いだ写しは除く。ただし、元の回答が再生成などで消えていれば、残っている写しを 1 件だけ返す。
     * 写しのある会話は usages に含める。
     */
    listTaskVisualizations: (
      taskId: string,
    ): Result.Result<TaskVisualization[], DatabaseError> =>
      run(() => {
        const items = db
          .select({
            chatId: chats.id,
            groupId: chats.groupId,
            title: chats.title,
            branchTitle: chats.branchTitle,
            messageId: messages.id,
            sdkUuid: messages.sdkUuid,
            createdAt: messages.createdAt,
            parts: messages.parts,
            inherited: sql<number>`(select count(*) from ${messages} prev where prev.chat_id = ${chats.id} and prev.seq < ${messages.seq}) < ${chats.inheritedCount}`,
          })
          .from(messages)
          .innerJoin(chats, eq(chats.id, messages.chatId))
          .where(
            and(
              eq(chats.taskId, taskId),
              eq(messages.role, "assistant"),
              sql`instr(${messages.parts}, ${VISUALIZATION_WIRE_NAME}) > 0`,
            ),
          )
          .orderBy(
            desc(messages.createdAt),
            asc(chats.createdAt),
            asc(chats.id),
            asc(messages.seq),
          )
          .all()
          .flatMap(({ parts, groupId, sdkUuid, inherited, ...row }) =>
            visualizationsIn(parts).map((visual) => ({
              inherited: inherited !== 0,
              // 写しはメッセージの id だけが変わる
              origin: JSON.stringify([
                groupId,
                sdkUuid,
                row.createdAt.getTime(),
                visual.toolCallId,
              ]),
              item: { ...row, ...visual },
            })),
          );
        const usages = new Map<string, TaskVisualization["usages"]>();
        for (const { inherited, origin, item } of items) {
          const { chatId, title, branchTitle, messageId } = item;
          const usage = { chatId, title, branchTitle, messageId, inherited };
          const found = usages.get(origin);
          if (found === undefined) usages.set(origin, [usage]);
          else if (inherited) found.push(usage);
          else found.unshift(usage);
        }
        const shown = new Set(
          items.filter((row) => !row.inherited).map((row) => row.origin),
        );
        return items.flatMap(({ inherited, origin, item }) => {
          if (inherited) {
            if (shown.has(origin)) return [];
            shown.add(origin);
          }
          return [{ ...item, usages: usages.get(origin) ?? [] }];
        });
      }),

    updateChat: (
      chatId: string,
      update: ChatUpdate,
    ): Result.Result<ChatRow, ChatNotFoundError | DatabaseError> =>
      Result.pipe(
        run(() =>
          db
            .update(chats)
            .set({ ...update, updatedAt: new Date() })
            .where(eq(chats.id, chatId))
            .returning()
            .get(),
        ),
        Result.andThen((row) => requireChat(row, chatId)),
      ),

    /**
     * 分岐した会話を作る（#76）。分岐元の seq ≤ upToSeq のメッセージを新しい id でコピーし、
     * 分岐元が後で編集・再生成されても新しい会話の履歴が残るようにする。
     * タイトル・タスク・作業ディレクトリはスレッドで共有する。
     */
    createBranch: (input: {
      id: string;
      parent: ChatRow;
      forkMessageId: string;
      upToSeq: number;
      branchTitle: string;
      forkSessionId: string;
      forkFromUuid: string;
      model: string;
      effort: string | null;
      fastMode?: boolean;
      selectBranch: boolean;
    }): Result.Result<ChatRow, DatabaseError> =>
      run(() =>
        db.transaction((tx) => {
          const now = new Date();
          const inherited = tx
            .select()
            .from(messages)
            .where(
              and(
                eq(messages.chatId, input.parent.id),
                lte(messages.seq, input.upToSeq),
              ),
            )
            .orderBy(asc(messages.seq))
            .all();
          const branch = tx
            .insert(chats)
            .values({
              id: input.id,
              groupId: input.parent.groupId,
              parentId: input.parent.id,
              forkMessageId: input.forkMessageId,
              inheritedCount: inherited.length,
              branchTitle: input.branchTitle,
              forkSessionId: input.forkSessionId,
              forkFromUuid: input.forkFromUuid,
              taskId: input.parent.taskId,
              environmentId: input.parent.environmentId,
              // アーカイブしたスレッドで分岐しても、スレッドの状態をそろえる（#256）
              archivedAt: input.parent.archivedAt,
              wikiPageId: input.parent.wikiPageId,
              title: input.parent.title,
              cwd: input.parent.cwd,
              // 未所属のスレッドの追加のディレクトリ（#509）もスレッドで共有する
              additionalDirectories: input.parent.additionalDirectories,
              // 分岐した会話も、分岐元と同じ AI で続ける（#265）
              agent: input.parent.agent,
              autoCompact: initialAutoCompaction(tx, input.parent.agent),
              model: input.model,
              effort: input.effort,
              fastMode:
                isFastModeAgent(input.parent.agent) &&
                (input.fastMode ?? input.parent.fastMode),
              lastSelectedAt: input.selectBranch ? now : null,
              createdAt: now,
              updatedAt: now,
            })
            .returning()
            .get();
          inherited.forEach((message, seq) => {
            tx.insert(messages)
              .values({
                id: crypto.randomUUID(),
                chatId: branch.id,
                seq,
                role: message.role,
                parts: message.parts,
                metadata:
                  message.seq === input.upToSeq && message.metadata !== null
                    ? withoutAutomaticCompaction(message.metadata)
                    : withoutUnreadAnswer(message.metadata),
                sdkUuid: message.sdkUuid,
                createdAt: message.createdAt,
              })
              .run();
          });
          return branch;
        }),
      ),

    /** スレッド（会話のまとまり）の会話。作った順。 */
    listGroup: (groupId: string): Result.Result<ChatRow[], DatabaseError> =>
      run(() =>
        db
          .select()
          .from(chats)
          .where(eq(chats.groupId, groupId))
          .orderBy(asc(chats.createdAt))
          .all(),
      ),

    /** スレッドのタイトルを、すべての会話で変える。 */
    setGroupTitle: (
      groupId: string,
      title: string,
    ): Result.Result<void, DatabaseError> =>
      run(() => {
        db.update(chats)
          .set({ title, updatedAt: new Date() })
          .where(eq(chats.groupId, groupId))
          .run();
      }),

    /**
     * スレッドのタイトルが expected のままなら title に変える（自動で付けるタイトル用）。
     * 利用者がその間に名前を変えていれば変えずに false を返す。更新日時は動かさない。
     */
    setGroupTitleIf: (
      groupId: string,
      expected: string,
      title: string,
    ): Result.Result<boolean, DatabaseError> =>
      run(
        () =>
          db
            .update(chats)
            .set({ title })
            .where(and(eq(chats.groupId, groupId), eq(chats.title, expected)))
            .returning({ id: chats.id })
            .all().length > 0,
      ),

    /** スレッドの所属タスクを、すべての会話で変える（更新日時は動かさない）。 */
    setGroupTask: (
      groupId: string,
      taskId: string | null,
    ): Result.Result<void, DatabaseError> =>
      run(() => {
        db.update(chats)
          .set({ taskId })
          .where(eq(chats.groupId, groupId))
          .run();
      }),

    /** 未所属のスレッドを一括で移す。先に移動・削除されたスレッドがあれば、その呼び出しでは何も移さない。 */
    moveUnassignedGroups: (
      groupIds: readonly string[],
      taskId: string,
    ): Result.Result<boolean, DatabaseError> =>
      run(() =>
        db.transaction(
          (tx) => {
            const target = tx
              .select({ id: tasks.id })
              .from(tasks)
              .where(and(eq(tasks.id, taskId), isNull(tasks.archivedAt)))
              .get();
            if (
              target === undefined ||
              groupIds.length === 0 ||
              groupIds.some((id) => id.startsWith("cos-"))
            )
              return false;
            const groups = tx
              .select({
                id: chats.groupId,
                blocked: sql<number>`max(case when ${chats.taskId} is not null
              or ${chats.wikiPageId} is not null
              or ${chats.managesTaskId} is not null then 1 else 0 end)`,
              })
              .from(chats)
              .where(inArray(chats.groupId, [...groupIds]))
              .groupBy(chats.groupId)
              .all();
            if (
              groups.length !== groupIds.length ||
              groups.some(({ blocked }) => blocked !== 0)
            )
              return false;
            tx.update(chats)
              .set({ taskId })
              .where(inArray(chats.groupId, [...groupIds]))
              .run();
            return true;
          },
          { behavior: "immediate" },
        ),
      ),

    /**
     * 未所属のスレッドの会話で環境を共有する。最初の送信までは新しい環境の作業ディレクトリを使う。
     */
    setGroupEnvironment: (
      chatId: string,
      environmentId: string | null,
      cwd: string,
    ): Result.Result<ChatRow, ChatNotFoundError | DatabaseError> =>
      Result.pipe(
        run(() =>
          db.transaction(
            (tx) => {
              const chat = tx
                .select()
                .from(chats)
                .where(eq(chats.id, chatId))
                .get();
              if (
                chat === undefined ||
                chat.taskId !== null ||
                chat.environmentId === environmentId
              ) {
                return chat;
              }
              const sent =
                tx
                  .select({ id: messages.id })
                  .from(messages)
                  .where(eq(messages.chatId, chatId))
                  .get() !== undefined;
              return tx
                .update(chats)
                .set({
                  environmentId,
                  ...(sent || chat.sessionId !== null || chat.parentId !== null
                    ? {}
                    : { cwd }),
                })
                .where(eq(chats.groupId, chat.groupId))
                .returning()
                .all()
                .find((row) => row.id === chatId);
            },
            { behavior: "immediate" },
          ),
        ),
        Result.andThen((row) => requireChat(row, chatId)),
      ),

    /**
     * 未所属のスレッドの追加のディレクトリ（#509）を、すべての会話で変える（更新日時は動かさない）。
     */
    setGroupDirectories: (
      groupId: string,
      additionalDirectories: string[],
    ): Result.Result<void, DatabaseError> =>
      run(() => {
        db.update(chats)
          .set({ additionalDirectories })
          .where(eq(chats.groupId, groupId))
          .run();
      }),

    /**
     * スレッドの作業ディレクトリを変える（#509）。最初のメッセージを送る前だけ使う
     * （セッションは作業ディレクトリごとに保存されるので、送ったあとに変えると resume できない）。
     */
    setGroupCwd: (
      groupId: string,
      cwd: string,
    ): Result.Result<void, DatabaseError> =>
      run(() => {
        db.update(chats).set({ cwd }).where(eq(chats.groupId, groupId)).run();
      }),

    /**
     * スレッドをアーカイブする・復元する（#256）。スレッドのすべての会話に同じ日時を付け外しする。
     * 所属・履歴・分岐は変えない。一覧の並び（更新日時）も変えない。
     */
    setGroupArchived: (
      groupId: string,
      archived: boolean,
    ): Result.Result<void, DatabaseError> =>
      run(() => {
        db.update(chats)
          .set({ archivedAt: archived ? new Date() : null })
          .where(eq(chats.groupId, groupId))
          .run();
      }),

    /** この分岐だけのアーカイブを切り替える（#643）。履歴・子の分岐・更新日時はそのまま。 */
    setBranchArchived: (chatId: string, archived: boolean) =>
      run(() => {
        db.update(chats)
          .set(
            archived
              ? { branchArchivedAt: new Date(), lastSelectedAt: null }
              : { branchArchivedAt: null },
          )
          .where(and(eq(chats.id, chatId), isNotNull(chats.parentId)))
          .run();
      }),

    /** スレッドをすべての会話ごと消す。消した会話の id を返す。 */
    deleteGroup: (groupId: string): Result.Result<string[], DatabaseError> =>
      run(() =>
        db.transaction((tx) => {
          const deleted = tx
            .delete(chats)
            .where(eq(chats.groupId, groupId))
            .returning({ id: chats.id })
            .all()
            .map((row) => row.id);
          tx.delete(wikis)
            .where(
              and(eq(wikis.scope, "thread"), eq(wikis.scopeGroupId, groupId)),
            )
            .run();
          return deleted;
        }),
      ),

    /** この会話を開いたことを記録する（スレッドを開き直したときに表示する会話）。 */
    markSelected: (chatId: string): Result.Result<void, DatabaseError> =>
      run(() => {
        db.update(chats)
          .set({ lastSelectedAt: new Date() })
          .where(and(eq(chats.id, chatId), isNull(chats.branchArchivedAt)))
          .run();
      }),

    /**
     * 会話の所属タスクを変える（null で未所属）。
     * 一覧の並びが変わらないよう updatedAt は動かさない。
     */
    setTask: (
      chatId: string,
      taskId: string | null,
    ): Result.Result<ChatRow, ChatNotFoundError | DatabaseError> =>
      Result.pipe(
        run(() =>
          db
            .update(chats)
            .set({ taskId })
            .where(eq(chats.id, chatId))
            .returning()
            .get(),
        ),
        Result.andThen((row) => requireChat(row, chatId)),
      ),

    /** 最後に取れたコンテキストの使用量を残す（#245）。一覧の並びは変えない。 */
    setContextUsage: (
      chatId: string,
      usage: ContextUsage,
    ): Result.Result<void, DatabaseError> =>
      run(() => {
        db.update(chats)
          .set({ contextUsage: usage })
          .where(eq(chats.id, chatId))
          .run();
      }),

    setStatus: (
      chatId: string,
      status: ChatStatus,
    ): Result.Result<void, DatabaseError> =>
      run(() => {
        // 状態の変化では updatedAt を動かさない（一覧の並びが変わらないように）
        db.update(chats).set({ status }).where(eq(chats.id, chatId)).run();
      }),

    markRoutineRead: (routineId: string): Result.Result<void, DatabaseError> =>
      run(() => {
        const groups = db
          .select({ groupId: routineRuns.chatId })
          .from(routineRuns)
          .innerJoin(routines, eq(routines.id, routineRuns.routineId))
          .where(
            and(
              eq(routineRuns.routineId, routineId),
              or(
                isNull(routines.targetChatId),
                sql`${routines.targetChatId} != ${routineRuns.chatId}`,
              ),
            ),
          );
        db.update(chats)
          .set({ unreadToken: null })
          .where(
            and(
              isNull(chats.taskId),
              isNotNull(chats.unreadToken),
              inArray(chats.groupId, groups),
            ),
          )
          .run();
      }),

    markRead: (id: string, token: string): Result.Result<void, DatabaseError> =>
      run(() => {
        db.update(chats)
          .set({ unreadToken: null })
          .where(and(eq(chats.id, id), eq(chats.unreadToken, token)))
          .run();
      }),

    /** 予約の自動送信で折りたたまれた回答を既読にする。会話の未読の印は変えない。 */
    markAnswerRead: (
      chatId: string,
      questionId: string,
      token: string,
    ): Result.Result<void, DatabaseError> =>
      run(() => {
        db.update(messages)
          .set({
            metadata: sql`json_remove(${messages.metadata}, '$.unreadAnswerToken')`,
          })
          .where(
            and(
              eq(messages.chatId, chatId),
              eq(messages.id, questionId),
              sql`json_extract(${messages.metadata}, '$.unreadAnswerToken') = ${token}`,
            ),
          )
          .run();
      }),

    deleteChat: (
      chatId: string,
    ): Result.Result<ChatRow, ChatNotFoundError | DatabaseError> =>
      Result.pipe(
        run(() =>
          db.transaction((tx) => {
            const row = tx
              .delete(chats)
              .where(eq(chats.id, chatId))
              .returning()
              .get();
            if (row !== undefined) {
              const remaining = tx
                .select({ id: chats.id })
                .from(chats)
                .where(eq(chats.groupId, row.groupId))
                .get();
              if (remaining === undefined) {
                tx.delete(wikis)
                  .where(
                    and(
                      eq(wikis.scope, "thread"),
                      eq(wikis.scopeGroupId, row.groupId),
                    ),
                  )
                  .run();
              }
            }
            return row;
          }),
        ),
        Result.andThen((row) => requireChat(row, chatId)),
      ),

    /** 内容を照合できた既存の Codex の回答に分岐点を保存する（#562）。 */
    saveCodexAnchor: (
      chatId: string,
      messageId: string,
      anchor: CodexTurnAnchor,
    ): Result.Result<MessageRow | undefined, DatabaseError> =>
      run(() =>
        db
          .update(messages)
          .set({
            sdkUuid: anchor.turnId,
            metadata: sql`json_set(coalesce(${messages.metadata}, '{}'), '$.codex', json(${JSON.stringify(anchor)}))`,
          })
          .where(
            and(
              eq(messages.chatId, chatId),
              eq(messages.id, messageId),
              isNull(messages.sdkUuid),
            ),
          )
          .returning()
          .get(),
      ),

    /** 親への記録を追加する。再送・手動マージと重複しても追加/更新しない。 */
    saveSideChatReceipt: (
      parentId: string,
      id: string,
      data: BranchSummaryData,
    ) =>
      run(() =>
        db.transaction((tx) => {
          const source = tx
            .select()
            .from(chats)
            .where(eq(chats.id, data.sourceChatId))
            .get();
          const parent = tx
            .select()
            .from(chats)
            .where(eq(chats.id, parentId))
            .get();
          if (
            source === undefined ||
            parent === undefined ||
            !canDeliverSideResult(
              source,
              parent,
              tx
                .select()
                .from(messages)
                .where(eq(messages.chatId, source.id))
                .orderBy(asc(messages.seq))
                .all(),
            )
          )
            return false;

          const duplicate = tx
            .select({ id: messages.id })
            .from(messages)
            .where(
              and(
                eq(messages.chatId, parentId),
                sql`exists (
            select 1 from json_each(${messages.parts}) as part
            where json_extract(part.value, '$.type') = ${BRANCH_SUMMARY_PART}
              and json_extract(part.value, '$.data.sourceChatId') = ${data.sourceChatId}
              and json_extract(part.value, '$.data.untilMessageId') = ${data.untilMessageId}
              and ${
                data.sideChat === "started"
                  ? sql`json_extract(part.value, '$.data.sideChat') = 'started'`
                  : sql`coalesce(json_extract(part.value, '$.data.sideChat'), '') != 'started'`
              }
          )`,
              ),
            )
            .get();
          if (duplicate !== undefined) return false;
          const added = tx
            .insert(messages)
            .values({
              id,
              chatId: parentId,
              role: "assistant",
              seq: sql`(SELECT COALESCE(MAX(${messages.seq}) + 1, 0) FROM ${messages} WHERE ${messages.chatId} = ${parentId})`,
              parts: [{ type: BRANCH_SUMMARY_PART, data }],
            })
            .onConflictDoNothing({ target: messages.id })
            .returning({ id: messages.id })
            .get();
          if (added === undefined) return false;
          tx.update(chats)
            .set({ updatedAt: new Date() })
            .where(eq(chats.id, parentId))
            .run();
          return true;
        }),
      ),

    // 結果カード自身を永続キューにする。分岐先の履歴コピーは対象外。
    pendingSideSummaries: () =>
      run(() =>
        db
          .select({ id: messages.id, chatId: messages.chatId })
          .from(messages)
          .where(
            and(
              sql`${messages.id} glob 'side-receipt-*'`,
              sql`json_extract(${messages.parts}, '$[0].data.summaryState') = 'pending'`,
            ),
          )
          .orderBy(asc(messages.createdAt))
          .all(),
      ),

    pendingSidePreviews: () =>
      run(() =>
        db
          .select({ id: messages.id, chatId: messages.chatId })
          .from(messages)
          .where(
            and(
              sql`${messages.id} glob 'side-receipt-*'`,
              sql`json_extract(${messages.parts}, '$[0].data.preview.state') = 'pending'`,
            ),
          )
          .all(),
      ),

    finishSidePreview: (chatId: string, id: string, text: string | undefined) =>
      run(() =>
        db
          .update(messages)
          .set({
            parts: sql`json_set(${messages.parts}, '$[0].data.preview', json(${JSON.stringify(text ? { state: "ready", text } : { state: "failed" })}))`,
          })
          .where(
            and(
              eq(messages.chatId, chatId),
              eq(messages.id, id),
              sql`json_extract(${messages.parts}, '$[0].data.preview.state') = 'pending'`,
            ),
          )
          .run(),
      ),

    // 要約中の除外設定の変更を残し、削除済みのカードは復活させない。
    transitionSideSummary: (
      chatId: string,
      id: string,
      next: "pending" | "failed" | "done",
      summary?: string,
    ) =>
      run(() =>
        db.transaction((tx) => {
          const where = and(eq(messages.chatId, chatId), eq(messages.id, id));
          const row = tx.select().from(messages).where(where).get();
          const data = row && branchSummaryOf(row.parts);
          if (
            data?.sideChat !== "completed" ||
            data.summaryState !== (next === "pending" ? "failed" : "pending")
          )
            return false;
          if (next === "done") {
            if (!summary) return false;
            delete data.summaryState;
            data.summary = summary;
          } else data.summaryState = next;
          tx.update(messages)
            .set({ parts: [{ type: BRANCH_SUMMARY_PART, data }] })
            .where(where)
            .run();
          return true;
        }),
      ),

    setSideChatReceiptIncluded: (
      chatId: string,
      id: string,
      includeInContext: boolean,
    ) =>
      run(() =>
        db.transaction((tx) => {
          const where = and(eq(messages.chatId, chatId), eq(messages.id, id));
          const row = tx.select().from(messages).where(where).get();
          if (row === undefined || row.role !== "assistant") return false;
          const data = branchSummaryOf(row.parts);
          if (data?.sideChat !== "started" && data?.sideChat !== "completed")
            return false;
          tx.update(messages)
            .set({
              parts: [
                {
                  type: BRANCH_SUMMARY_PART,
                  data: { ...data, includeInContext },
                },
              ],
            })
            .where(where)
            .run();
          return true;
        }),
      ),

    latestSideChatReceipt: (chatId: string) =>
      run(
        () =>
          db
            .select({ id: messages.id })
            .from(messages)
            .where(
              and(
                eq(messages.chatId, chatId),
                eq(messages.role, "assistant"),
                sql`exists (select 1 from json_each(${messages.parts}) as part
            where json_extract(part.value, '$.type') = ${BRANCH_SUMMARY_PART}
            and json_extract(part.value, '$.data.sideChat') in ('started', 'completed'))`,
              ),
            )
            .orderBy(desc(messages.seq))
            .limit(1)
            .get()?.id ?? null,
      ),

    /** 取り込み先の要約と取り込み元の記録を必ず一緒に保存する（#887）。 */
    saveBranchMerge: (
      targetId: string,
      summary: NewMessage,
      sourceId: string,
      receipt: NewMessage,
    ) =>
      run(() =>
        db.transaction((tx) => {
          for (const [chatId, message] of [
            [targetId, summary],
            [sourceId, receipt],
          ] as const) {
            tx.insert(messages)
              .values({
                ...message,
                chatId,
                seq: sql`(SELECT COALESCE(MAX(${messages.seq}) + 1, 0) FROM ${messages} WHERE ${messages.chatId} = ${chatId})`,
              })
              .run();
          }
          tx.update(chats)
            .set({ updatedAt: new Date() })
            .where(inArray(chats.id, [sourceId, targetId]))
            .run();
          return summary;
        }),
      ),

    /**
     * メッセージを末尾に追加する。同じ id があれば内容を更新する（生成中の assistant メッセージの保存に使う）。
     * titleIfEmpty を指定した場合は、空のスレッドタイトルも同じトランザクションで設定する。
     */
    saveMessage: (
      chatId: string,
      message: NewMessage,
      titleIfEmpty?: string,
    ): Result.Result<MessageRow, DatabaseError> =>
      run(() =>
        db.transaction(
          (tx) => {
            const existing = tx
              .select()
              .from(messages)
              .where(
                and(eq(messages.chatId, chatId), eq(messages.id, message.id)),
              )
              .get();
            const values = {
              parts: message.parts,
              metadata: message.metadata ?? null,
              sdkUuid: message.sdkUuid ?? null,
            };
            const saved =
              existing === undefined
                ? tx
                    .insert(messages)
                    .values({
                      id: message.id,
                      chatId,
                      role: message.role,
                      seq: sql`(SELECT COALESCE(MAX(${messages.seq}) + 1, 0) FROM ${messages} WHERE ${messages.chatId} = ${chatId})`,
                      ...values,
                    })
                    .returning()
                    .get()
                : tx
                    .update(messages)
                    .set(values)
                    .where(eq(messages.id, message.id))
                    .returning()
                    .get();
            tx.update(chats)
              .set({ updatedAt: new Date() })
              .where(eq(chats.id, chatId))
              .run();
            if (titleIfEmpty !== undefined) {
              const group = tx
                .select({ groupId: chats.groupId })
                .from(chats)
                .where(eq(chats.id, chatId));
              tx.update(chats)
                .set({ title: titleIfEmpty })
                .where(and(inArray(chats.groupId, group), eq(chats.title, "")))
                .run();
            }
            return saved;
          },
          // 読んでから書く間にほかのプロセスがロックすると、busy_timeout を待たずに失敗する。
          // 先に書き込みのロックを取る
          { behavior: "immediate" },
        ),
      ),

    /**
     * 回答を保存できなかったことを質問に記録し、会話をエラーにする（どちらも残るか、どちらも残らない）。
     * keepStatus は、次の回答を始めたあとで記録するとき（会話の状態は、次の回答のもの）。
     */
    markAnswerUnsaved: (
      chatId: string,
      questionId: string | undefined,
      failure: AnswerSaveFailure,
      keepStatus = false,
    ): Result.Result<void, DatabaseError> =>
      run(() =>
        db.transaction(
          (tx) => {
            const question =
              questionId === undefined
                ? undefined
                : tx
                    .select({ metadata: messages.metadata })
                    .from(messages)
                    .where(
                      and(
                        eq(messages.chatId, chatId),
                        eq(messages.id, questionId),
                      ),
                    )
                    .get();
            if (question !== undefined && questionId !== undefined)
              tx.update(messages)
                .set({
                  metadata: {
                    ...(question.metadata as Record<string, unknown> | null),
                    answerSaveFailure: failure,
                  },
                })
                .where(eq(messages.id, questionId))
                .run();
            if (!keepStatus)
              tx.update(chats)
                .set({ status: "error" })
                .where(eq(chats.id, chatId))
                .run();
          },
          { behavior: "immediate" },
        ),
      ),

    /** teleport で取得した以前の会話を最初の質問より前へ、重複なくまとめて保存する。 */
    prependTeleportHistory: (
      chatId: string,
      questionId: string,
      history: NewMessage[],
    ) =>
      run(() =>
        db.transaction((tx) => {
          const first = tx
            .select()
            .from(messages)
            .where(eq(messages.chatId, chatId))
            .orderBy(asc(messages.seq))
            .limit(1)
            .get();
          if (first?.id !== questionId) return false;
          if (history.length === 0) return true;
          // UNIQUE(chat_id, seq) とぶつからないよう、一旦負の範囲に移して戻す。
          tx.update(messages)
            .set({ seq: sql`-1 - ${messages.seq}` })
            .where(eq(messages.chatId, chatId))
            .run();
          tx.update(messages)
            .set({ seq: sql`-1 - ${messages.seq} + ${history.length}` })
            .where(eq(messages.chatId, chatId))
            .run();
          tx.insert(messages)
            .values(
              history.map((message, seq) => ({
                ...message,
                chatId,
                seq,
              })),
            )
            .run();
          return true;
        }),
      ),

    /** 回答の要約または失敗理由を metadata に書く。メッセージが無ければ何もしない。 */
    setMessageSummary: (
      messageId: string,
      outcome: MessageSummaryOutcome,
    ): Result.Result<void, DatabaseError> =>
      run(() =>
        db.transaction((tx) => {
          const row = tx
            .select({ metadata: messages.metadata })
            .from(messages)
            .where(eq(messages.id, messageId))
            .get();
          if (row === undefined) return;
          const metadata =
            typeof row.metadata === "object" && row.metadata !== null
              ? row.metadata
              : {};
          tx.update(messages)
            .set({
              metadata: {
                ...metadata,
                summary: outcome.summary,
                summaryError: outcome.summaryError,
              },
            })
            .where(eq(messages.id, messageId))
            .run();
        }),
      ),

    /** コンパクションの結果と新しいセッションを同じトランザクションで保存する。 */
    recordAutomaticCompaction: (
      chatId: string,
      messageId: string,
      newSessionId: string,
      record: AutomaticCompaction,
    ): Result.Result<void, DatabaseError> =>
      run(() =>
        db.transaction((tx) => {
          const row = tx
            .select({ metadata: messages.metadata, seq: messages.seq })
            .from(messages)
            .where(and(eq(messages.id, messageId), eq(messages.chatId, chatId)))
            .get();
          if (row === undefined) return;
          const newerQuestion = tx
            .select({ id: messages.id })
            .from(messages)
            .where(
              and(
                eq(messages.chatId, chatId),
                gt(messages.seq, row.seq),
                eq(messages.role, "user"),
              ),
            )
            .get();
          if (newerQuestion !== undefined) return;
          const updated = tx
            .update(chats)
            .set({ sessionId: newSessionId, lastCompactedMessageId: messageId })
            .where(
              and(
                eq(chats.id, chatId),
                eq(chats.sessionId, record.sourceSessionId),
              ),
            )
            .returning({ id: chats.id })
            .get();
          if (updated === undefined) return;
          const metadata = row.metadata as ChatMessageMetadata | null;
          const promptCache = metadata?.promptCache;
          tx.update(messages)
            .set({
              metadata: {
                ...metadata,
                automaticCompaction: record,
                ...(promptCache?.source === "copilot" &&
                promptCache.expiresAt !== undefined
                  ? {
                      promptCache: {
                        ...promptCache,
                        expiresAt: Math.min(
                          promptCache.expiresAt,
                          record.completedAt,
                        ),
                      },
                    }
                  : {}),
              },
            })
            .where(eq(messages.id, messageId))
            .run();
        }),
      ),

    /** 会話の回答の要約結果。未処理の回答は含めない。 */
    listMessageSummaryOutcomes: (
      chatId: string,
    ): Result.Result<Record<string, MessageSummaryOutcome>, DatabaseError> =>
      run(() => {
        const rows = db
          .select({ id: messages.id, metadata: messages.metadata })
          .from(messages)
          .where(
            and(eq(messages.chatId, chatId), eq(messages.role, "assistant")),
          )
          .all();
        const outcomes: Record<string, MessageSummaryOutcome> = {};
        for (const row of rows) {
          if (typeof row.metadata !== "object" || row.metadata === null)
            continue;
          const { summary, summaryError } = row.metadata as {
            summary?: unknown;
            summaryError?: unknown;
          };
          if (typeof summary === "string") outcomes[row.id] = { summary };
          else if (typeof summaryError === "string")
            outcomes[row.id] = { summaryError };
        }
        return outcomes;
      }),

    /**
     * 会話の中の分岐点（#235）。同じスレッドのほかの会話が、この会話のどの回答から分岐したか。
     * 分岐した会話は分岐元の履歴を新しい id で写すので、id ではなく、写しても変わらない
     * 作成日時・役割・SDK の uuid が同じメッセージを同じ回答とみなす。
     * 分岐元をあとで編集・再生成して、分岐点の回答が無くなった会話は含めない。
     */
    listForkPoints: (
      chatId: string,
    ): Result.Result<ForkPoint[], ChatNotFoundError | DatabaseError> =>
      Result.pipe(
        run(() => db.select().from(chats).where(eq(chats.id, chatId)).get()),
        Result.andThen((row) => requireChat(row, chatId)),
        Result.andThen((chat) =>
          run(() => {
            const own = db
              .select()
              .from(messages)
              .where(eq(messages.chatId, chat.id))
              .orderBy(asc(messages.seq))
              .all();
            const others = db
              .select()
              .from(chats)
              .where(eq(chats.groupId, chat.groupId))
              .orderBy(asc(chats.createdAt))
              .all()
              .filter((other) => other.id !== chat.id);
            // 祖先の会話はこの会話と同じ流れなので、祖先の分岐点では分かれていない
            const byId = new Map(others.map((other) => [other.id, other]));
            const ancestors = new Set<string>();
            for (
              let parentId = chat.parentId;
              parentId !== null && !ancestors.has(parentId);
              parentId = byId.get(parentId)?.parentId ?? null
            ) {
              ancestors.add(parentId);
            }
            const points = new Map<string, Omit<ForkPoint, "messageId">>();
            for (const other of others) {
              if (
                other.parentId === null ||
                other.inheritedCount === 0 ||
                ancestors.has(other.id)
              ) {
                continue;
              }
              // 分岐点の回答は、分岐した会話が写した最後のメッセージ。分岐元を編集して
              // 元の回答が消えていても、写しから分かる
              const fork = db
                .select()
                .from(messages)
                .where(
                  and(
                    eq(messages.chatId, other.id),
                    eq(messages.seq, other.inheritedCount - 1),
                  ),
                )
                .get();
              if (fork === undefined) continue;
              const match = own.find(
                (message) =>
                  message.role === fork.role &&
                  message.sdkUuid === fork.sdkUuid &&
                  message.createdAt.getTime() === fork.createdAt.getTime(),
              );
              if (match === undefined) continue;
              const point = points.get(match.id) ?? { chatIds: [], quotes: [] };
              point.chatIds.push(other.id);
              // 回答の一部を引用して分岐した会話なら、その引用（#239）。
              // 分岐した会話の最初の質問に付いている
              const question = db
                .select({ parts: messages.parts })
                .from(messages)
                .where(
                  and(
                    eq(messages.chatId, other.id),
                    eq(messages.seq, other.inheritedCount),
                  ),
                )
                .get();
              const quote = quotesOf(
                (question?.parts ?? []) as { type: string; data?: unknown }[],
              ).find(
                (q): q is AnswerQuote =>
                  !isWikiPageQuote(q) &&
                  q.sourceMessageId === other.forkMessageId,
              );
              if (quote !== undefined) {
                point.quotes.push({
                  chatId: other.id,
                  text: quote.text,
                  ...(quote.range === undefined ? {} : { range: quote.range }),
                  question: questionTextOf(question?.parts ?? []),
                });
              }
              points.set(match.id, point);
            }
            return [...points].map(([messageId, point]) => ({
              messageId,
              ...point,
            }));
          }),
        ),
      ),

    /**
     * スレッド内の全分岐について、分岐元の回答 ID・並び順・元の質問の短い抜粋を返す（#644）。
     * 分岐元の会話が後から編集されて回答が消えていても、分岐側が写した履歴から質問の抜粋を引く。
     */
    listGroupForkPoints: (
      groupId: string,
    ): Result.Result<GroupForkPoint[], DatabaseError> =>
      run(() => {
        const groupChats = db
          .select()
          .from(chats)
          .where(eq(chats.groupId, groupId))
          .orderBy(asc(chats.createdAt))
          .all();
        const branches = groupChats.filter((chat) => chat.parentId !== null);
        if (branches.length === 0) return [];
        const chatIds = groupChats.map((chat) => chat.id);
        const allMessages = db
          .select()
          .from(messages)
          .where(inArray(messages.chatId, chatIds))
          .orderBy(asc(messages.seq))
          .all();
        const byChat = new Map<string, MessageRow[]>();
        for (const message of allMessages) {
          const list = byChat.get(message.chatId);
          if (list === undefined) byChat.set(message.chatId, [message]);
          else list.push(message);
        }
        const nearestUserQuestion = (
          list: readonly MessageRow[],
          beforeIndex: number,
        ): string => {
          for (let i = beforeIndex; i >= 0; i--) {
            const msg = list[i];
            if (msg?.role === "user") {
              return forkExcerpt(msg.parts as readonly unknown[]);
            }
          }
          return "";
        };
        return branches.map((branch): GroupForkPoint => {
          const parentId = branch.parentId as string;
          const parentMessages = byChat.get(parentId) ?? [];
          const branchMessages = byChat.get(branch.id) ?? [];
          let parentForkIndex =
            branch.forkMessageId === null
              ? -1
              : parentMessages.findIndex((m) => m.id === branch.forkMessageId);
          if (
            parentForkIndex < 0 &&
            branch.forkMessageId === null &&
            branch.inheritedCount > 0
          ) {
            const copiedFork = branchMessages.find(
              (m) => m.seq === branch.inheritedCount - 1,
            );
            if (copiedFork !== undefined) {
              parentForkIndex = parentMessages.findIndex(
                (m) =>
                  m.seq === copiedFork.seq &&
                  m.role === copiedFork.role &&
                  m.sdkUuid === copiedFork.sdkUuid &&
                  m.createdAt.getTime() === copiedFork.createdAt.getTime(),
              );
            }
          }
          if (parentForkIndex >= 0) {
            const parentFork = parentMessages[parentForkIndex] as MessageRow;
            return {
              branchId: branch.id,
              parentId,
              messageId: parentFork.id,
              seq: parentFork.seq,
              turnNumber: parentMessages
                .slice(0, parentForkIndex)
                .filter((message) => message.role === "user").length,
              answer: forkExcerpt(parentFork.parts),
              question: nearestUserQuestion(
                parentMessages,
                parentForkIndex - 1,
              ),
            };
          }
          const inheritedLastIndex = branchMessages.findLastIndex(
            (m) => m.seq < branch.inheritedCount,
          );
          return {
            branchId: branch.id,
            parentId,
            messageId: null,
            seq: null,
            question: nearestUserQuestion(branchMessages, inheritedLastIndex),
          };
        });
      }),

    /** seq 以降のメッセージを消す（再生成・編集で使う）。消した件数を返す。 */
    deleteMessagesFrom: (
      chatId: string,
      seq: number,
    ): Result.Result<number, DatabaseError> =>
      run(
        () =>
          db
            .delete(messages)
            .where(and(eq(messages.chatId, chatId), gte(messages.seq, seq)))
            .returning({ id: messages.id })
            .all().length,
      ),

    /**
     * 「Gemini で質問しました」の項目（data-gemini-question）だけを削除する（#788）。
     * 後続メッセージの seq を詰め、分岐元の引き継ぎ範囲に含まれていれば inheritedCount も調整する。
     */
    deleteGeminiMessage: (
      chatId: string,
      messageId: string,
    ): Result.Result<
      { inheritedCount: number },
      | ChatNotFoundError
      | GeminiMessageNotFoundError
      | NotGeminiMessageError
      | DatabaseError
    > =>
      Result.pipe(
        run(() =>
          db.transaction((tx) => {
            const chat = tx
              .select({ id: chats.id, inheritedCount: chats.inheritedCount })
              .from(chats)
              .where(eq(chats.id, chatId))
              .get();
            if (chat === undefined) {
              return Result.fail(new ChatNotFoundError({ chatId }));
            }
            const row = tx
              .select({
                id: messages.id,
                seq: messages.seq,
                parts: messages.parts,
              })
              .from(messages)
              .where(
                and(eq(messages.chatId, chatId), eq(messages.id, messageId)),
              )
              .get();
            if (row === undefined) {
              return Result.fail(
                new GeminiMessageNotFoundError({ chatId, messageId }),
              );
            }
            if (!geminiQuestionOf(row)) {
              return Result.fail(
                new NotGeminiMessageError({ chatId, messageId }),
              );
            }
            tx.delete(messages)
              .where(
                and(eq(messages.chatId, chatId), eq(messages.id, messageId)),
              )
              .run();
            const later = tx
              .select({ id: messages.id, seq: messages.seq })
              .from(messages)
              .where(
                and(eq(messages.chatId, chatId), gt(messages.seq, row.seq)),
              )
              .orderBy(asc(messages.seq))
              .all();
            for (const item of later) {
              tx.update(messages)
                .set({ seq: item.seq - 1 })
                .where(eq(messages.id, item.id))
                .run();
            }
            const inheritedCount =
              row.seq < chat.inheritedCount
                ? Math.max(0, chat.inheritedCount - 1)
                : chat.inheritedCount;
            tx.update(chats)
              .set({
                updatedAt: new Date(),
                ...(inheritedCount !== chat.inheritedCount
                  ? { inheritedCount }
                  : {}),
              })
              .where(eq(chats.id, chatId))
              .run();
            return Result.succeed({ inheritedCount });
          }),
        ),
        Result.andThen((inner) => inner),
      ),

    /**
     * 既存の「Gemini で質問しました」項目にだけ URL を保存する（#788）。
     * 削除済みのメッセージは新しく作らずエラーを返すため、タブ監視による書き戻しを防ぐ。
     */
    updateGeminiMessageUrl: (
      chatId: string,
      messageId: string,
      url: string,
      options: { overwrite?: boolean } = {},
    ): Result.Result<
      string,
      | ChatNotFoundError
      | GeminiMessageNotFoundError
      | NotGeminiMessageError
      | DatabaseError
    > =>
      Result.pipe(
        run(() =>
          db.transaction((tx) => {
            const chat = tx
              .select({ id: chats.id })
              .from(chats)
              .where(eq(chats.id, chatId))
              .get();
            if (chat === undefined) {
              return Result.fail(new ChatNotFoundError({ chatId }));
            }
            const row = tx
              .select({ id: messages.id, parts: messages.parts })
              .from(messages)
              .where(
                and(eq(messages.chatId, chatId), eq(messages.id, messageId)),
              )
              .get();
            if (row === undefined) {
              return Result.fail(
                new GeminiMessageNotFoundError({ chatId, messageId }),
              );
            }
            const data = geminiQuestionOf(row);
            if (!data) {
              return Result.fail(
                new NotGeminiMessageError({ chatId, messageId }),
              );
            }
            if (options.overwrite === false && data.url) {
              return Result.succeed(data.url);
            }
            tx.update(messages)
              .set({ parts: geminiMessage(messageId, { ...data, url }).parts })
              .where(eq(messages.id, messageId))
              .run();
            tx.update(chats)
              .set({ updatedAt: new Date() })
              .where(eq(chats.id, chatId))
              .run();
            return Result.succeed(url);
          }),
        ),
        Result.andThen((inner) => inner),
      ),
  };
};

export type ChatRepository = ReturnType<typeof createChatRepository>;
