import { createHash, createHmac, randomBytes } from "node:crypto";
import { eventIterator, ORPCError, os } from "@orpc/server";
import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import type { InferUIMessageChunk } from "ai";
import * as z from "zod";
import type {
  AgentCommandsLoader,
  AgentSlashCommand,
} from "./agents/commands.ts";
import { AGENT_LABELS, type AgentStatusHolder } from "./agents/status.ts";
import { agentSwitchIn } from "./chat/agent-switch.ts";
import type { ApprovalBroker } from "./chat/approval-broker.ts";
import { checkImagePart, MAX_IMAGES_PER_MESSAGE } from "./chat/attachments.ts";
import type { AutoCompactionScheduler } from "./chat/auto-compaction.ts";
import type { BranchMerger } from "./chat/branch-merge.ts";
import type {
  ChatMessageMetadata,
  ChatService,
  ChatUIMessage,
} from "./chat/chat-service.ts";
import {
  type ClarificationQuestionExtractor,
  canAnswerClarification,
  clarificationAnswerId,
} from "./chat/clarification-questions.ts";
import { cosChatId, isCos } from "./chat/cos.ts";
import { supportsEvaluationReplay } from "./chat/evaluation-agents.ts";
import { evaluationBundleSchema } from "./chat/evaluation-bundle.ts";
import {
  type EvaluationContent,
  evaluationFingerprint,
  evaluationReferencesOf,
  evaluationSnapshotOf,
} from "./chat/evaluation-cases.ts";
import {
  customEvaluationInput,
  customizeEvaluation,
  toolRequirements,
} from "./chat/evaluation-input.ts";
import { redactEvaluationCredentials } from "./chat/evaluation-redaction.ts";
import { originalAnswerOf } from "./chat/evaluation-replay.ts";
import {
  EvaluationRunPlanChangedError,
  type EvaluationRuns,
} from "./chat/evaluation-runs.ts";
import {
  MAX_CASE_CHARACTERS,
  selectEvaluationContent,
  selectionSchema,
} from "./chat/evaluation-selection.ts";
import { EvaluationTimeoutError } from "./chat/evaluation-timeout.ts";
import type { EvaluationToolDefinition } from "./chat/evaluation-tool-definitions.ts";
import { evaluatorConfig } from "./chat/evaluator-config.ts";
import { claudeFastModelOf } from "./chat/fast-mode.ts";
import {
  geminiMessage,
  geminiQuestionOf,
  isGeminiConversation,
} from "./chat/gemini-question.ts";
import { activePromptCaches } from "./chat/prompt-cache-expiry.ts";
import type { QueueDispatcher } from "./chat/queue-dispatcher.ts";
import { questionTextOf } from "./chat/quote.ts";
import type { RateLimitSnapshot } from "./chat/rate-limit.ts";
import type { SessionSync } from "./chat/session-sync.ts";
import {
  canRetrySideRecommendation,
  sideRecommendationRunOf,
} from "./chat/side-recommendation-run.ts";
import { threadPreviewOf } from "./chat/thread-preview.ts";
import type { ThreadRetitler } from "./chat/thread-title.ts";
import { makeTitle } from "./chat/title.ts";
import { visualizationOf, visualizationSchema } from "./chat/visualization.ts";
import { chromeLinkUrl } from "./chrome-link.ts";
import { type CloudSender, parseCloudThreadId } from "./claude/cloud-thread.ts";
import type { ClaudeStatusHolder } from "./claude/status.ts";
import { cloudSessionId, type TeleportCheckout } from "./claude/teleport.ts";
import type { AutoBackupService } from "./db/backup.ts";
import {
  type ChatRepository,
  type DatabaseError,
  WikiChatTaskError,
} from "./db/chat-repository.ts";
import type { CloudThreadRepository } from "./db/cloud-thread-repository.ts";
import {
  EnvironmentNotFoundError,
  type EnvironmentRepository,
  type EnvironmentSummary,
} from "./db/environment-repository.ts";
import type { EvaluationCaseRepository } from "./db/evaluation-case-repository.ts";
import type { EvaluationFolderError } from "./db/evaluation-folder-repository.ts";
import type { PreferencesRepository } from "./db/preferences-repository.ts";
import type { QueueRepository } from "./db/queue-repository.ts";
import type { RateLimitRepository } from "./db/rate-limit-repository.ts";
import type {
  RecommendationFeedbackEntry,
  RecommendationFeedbackRepository,
} from "./db/recommendation-feedback-repository.ts";
import type { RecommendationHistoryEntry } from "./db/recommendation-history-repository.ts";
import type { RoutineRepository } from "./db/routine-repository.ts";
import {
  AGENT_IDS,
  type AgentId,
  type ChatRow,
  type EvaluationCaseRow,
  type EvaluationJudge,
  type EvaluationPlan,
  JUDGE_AGENTS,
  type MessageRow,
  RECOMMENDATION_KINDS,
  type RoutineRow,
  TASK_STATUSES,
  TASK_WIKI_MODES,
  type TagRow,
  type TaskAutoStartRow,
  type TaskChecklistItemRow,
  type TaskLinkRow,
  type TaskRow,
  type WikiCheckpointRow,
  type WikiPageRow,
  type WikiPageVersionRow,
  type WikiScope,
} from "./db/schema.ts";
import type { SearchRepository } from "./db/search-repository.ts";
import {
  TagNotFoundError,
  type TagRepository,
  type TaskTag,
} from "./db/tag-repository.ts";
import type { TaskAutoStartRepository } from "./db/task-auto-start-repository.ts";
import {
  activeWikiIdsOf,
  type ChecklistProgress,
  requireWikiId,
  type TaskNotFoundError,
  type TaskRepository,
  usesTaskWiki,
  wikiIdOf,
} from "./db/task-repository.ts";
import type { UsageRepository } from "./db/usage-repository.ts";
import {
  type WikiBatch,
  WikiCheckpointNotFoundError,
  type WikiHistoryRepository,
  WikiVersionNotFoundError,
} from "./db/wiki-history-repository.ts";
import type {
  ScopedWikiPage,
  WikiKind,
  WikiRepository,
} from "./db/wiki-repository.ts";
import {
  expandDirectory,
  isDirectoryOnDisk,
  normalizeDirectories,
} from "./environment/directories.ts";
import type { DirectoryPicker } from "./environment/directory-picker.ts";
import {
  type OrpcErrorCodeMap,
  toOrpcError,
  unwrapForOrpc,
} from "./errors/index.ts";
import type { GitHubItemStatus } from "./links/github.ts";
import type { GitHubStatusService } from "./links/github-status.ts";
import type { LinkPreview, LinkPreviewService } from "./links/preview.ts";
import { routineInput, routineScheduleInput } from "./routine/input.ts";
import { nextRoutineOccurrence } from "./routine/schedule.ts";
import type { RoutineScheduler } from "./routine/scheduler.ts";
import { SEARCH_KINDS } from "./search/filters.ts";
import {
  canFocusChromeTab,
  focusChromeTab,
  focusGeminiConversationTab,
  openChromeTab,
} from "./server/chrome-focus.ts";
import { focusUrl, matchOpenTabs } from "./server/chrome-links.ts";
import {
  openGeminiTab,
  stopTrackingGeminiMessage,
  trackGeminiTab,
} from "./server/gemini-tab.ts";
import { type MobileAccess, mobileCommand } from "./server/mobile-access.ts";
import type { Presence } from "./server/presence.ts";
import { createRecommendationStarter } from "./task/auto-start.ts";
import {
  type BackgroundTaskDraftService,
  TaskUrlDraftRetryUnavailableError,
  type TaskUrlDraftStatus,
} from "./task/background-task-draft.ts";
import type { ChatRecommendationService } from "./task/chat-recommendations.ts";
import { autoChange, type createCosAuto } from "./task/cos-auto.ts";
import type { createCosDelegations } from "./task/cos-delegations.ts";
import { baseSchema } from "./task/git-worktree.ts";
import {
  checklistItemBody,
  taskDescription,
  taskLinkInput,
  taskName,
  taskPriority,
  taskUpdateFields,
} from "./task/inputs.ts";
import type { RecommendationService } from "./task/recommendations.ts";
import { relatedLinkPatterns } from "./task/related-link-patterns.ts";
import { answerReply, replyInput } from "./task/reply-answer.ts";
import type { createReplyInbox } from "./task/reply-inbox.ts";
import { SNOOZE_TARGETS } from "./task/snooze.ts";
import type { SnoozeSuggestionService } from "./task/snooze-suggestions.ts";
import type { TaskDraft, TaskDrafter } from "./task/task-draft.ts";
import {
  SKILL_NAME_PATTERN,
  type TaskEventService,
} from "./task/task-events.ts";
import type { TaskRetitler } from "./task/title.ts";
import { USAGE_KINDS } from "./usage/kinds.ts";
import { breakdownUsage, summarizeUsage } from "./usage/usage.ts";
import { version } from "./version.ts";
import { noteBacklinks } from "./wiki/backlinks.tsx";
import {
  NOTE_TARGETS,
  type WikiPageGenerator,
} from "./wiki/page-generation.ts";
import { graphItems, graphSourceSchema } from "./wiki/relation-graph.ts";
import type { RelationGraphService } from "./wiki/relation-graph-service.ts";
import { noteHeadings } from "./wiki/sections.ts";
import { MAX_PAGE_TERM_LENGTH } from "./wiki/terms.ts";
import { type SessionWikiNote, wikiUsesOf } from "./wiki/usage.ts";
import {
  type VisualizationExport,
  visualizationBundleSchema,
} from "./wiki/visualization-export.ts";
import {
  visualizationImages,
  visualizationMarkdown,
} from "./wiki/visualization-references.ts";

/** oRPC ハンドラに渡すコンテキスト。 */
export type RouterContext = {
  /** ループバックのサーバだけが許可する。 */
  localChrome?: boolean;
  replyInbox?: ReturnType<typeof createReplyInbox>;
  cosAuto?: ReturnType<typeof createCosAuto>;
  cosDelegations?: ReturnType<typeof createCosDelegations>;
  mobile?: MobileAccess;
  chats: ChatRepository;
  tasks: TaskRepository;
  /** タグ（#361）。 */
  tags: TagRepository;
  /** タスクを作ったとき（タグの自動割り当てを始める。#361）。 */
  onTaskCreated?: ((taskId: string) => void) | undefined;
  /**
   * 関連リンクを表示名なしで保存したとき（AI で表示名を付ける。#400）。待たずに返し、
   * 付けたら一覧の読み直しで画面に出る。
   */
  /** URL からタスクの下書きを作る（#402）。無ければ下書きは作れない。 */
  draftTask?: TaskDrafter | undefined;
  /** URL からのタスク項目のバックグラウンド自動入力（#465）。 */
  backgroundTaskDraft?: BackgroundTaskDraftService | undefined;
  onUnlabeledLink?:
    | ((link: { id: string; taskId: string; url: string }) => void)
    | undefined;
  environments: EnvironmentRepository;
  queue: QueueRepository;
  queueDispatcher: QueueDispatcher;
  search: SearchRepository;
  rateLimits: RateLimitRepository;
  /** Claude Code 以外の AI（Codex 等）の利用枠を取得する（#549）。取得できないときは null。 */
  readAgentRateLimits?:
    | ((agent: AgentId) => Promise<RateLimitSnapshot | null>)
    | undefined;
  /** 処理の種類・モデルごとの使用量の記録（#489）。 */
  usage: UsageRepository;
  /** 推奨アクションへのフィードバック（#611）。 */
  recommendationFeedback: RecommendationFeedbackRepository;
  preferences: PreferencesRepository;
  onPreventIdleSleep?: (enabled: boolean) => void;
  routines?:
    | { repository: RoutineRepository; scheduler: RoutineScheduler }
    | undefined;
  /** MCP で作ったタスクの、作成時の作業の開始（#503）。 */
  autoStarts?: TaskAutoStartRepository | undefined;
  /** Wiki の変更履歴・元に戻す・チェックポイント（#166）。 */
  wikiHistory: WikiHistoryRepository;
  wiki: WikiRepository;
  relationGraphs?: RelationGraphService | undefined;
  chatService: ChatService;
  prepareTeleportCheckout?: TeleportCheckout;
  cloudThreads?: { repository: CloudThreadRepository; send: CloudSender };
  autoCompaction?: AutoCompactionScheduler | undefined;
  approvals: ApprovalBroker;
  claude: ClaudeStatusHolder;
  /** Claude Code 以外の AI（Codex・GitHub Copilot）の状態（#265）。 */
  agents: AgentStatusHolder;
  /** 選択中の AI と作業環境で使えるスラッシュコマンド一覧（#404）。 */
  listAgentCommands?: AgentCommandsLoader | undefined;
  /** 回答や Wiki ページの中の語句から Wiki のページを Claude に書かせる。 */
  generateWikiPage: WikiPageGenerator;
  /** マージ前の本文整理案。保存は行わない。 */
  suggestNoteMerge?: ((prompt: string) => Promise<string>) | undefined;
  /**
   * 起動時のカレントディレクトリ。タスクに属さない会話の作業ディレクトリと、
   * 環境を選ばずに作ったタスクの環境のディレクトリに使う。
   */
  cwd: string;
  /** OS のフォルダを選ぶダイアログを開く。 */
  pickDirectory: DirectoryPicker;
  /** タスクの更新イベントを送るタスク管理スレッドの設定（#313）。 */
  taskEvents: TaskEventService;
  /** monet の画面がアクティブか（通知を省くかの判断。#350）。 */
  presence: Presence;
  /** Claude Code のセッションとの照合と、Claude Desktop で開く操作（#244）。 */
  sessionSync: SessionSync;
  /** 関連リンクの内容を取得して短い概要を返す（#405）。 */
  previewLink?: LinkPreviewService | undefined;
  /** GitHub の PR / Issue の状態（Open / Draft / Merged / Closed）を取得する。 */
  githubStatuses?: GitHubStatusService | undefined;
  /** タスク概要の推奨アクション（#437）。無ければ候補は出さない。 */
  recommendations?: RecommendationService | undefined;
  /** スレッド（会話）の推奨アクション（#457）。無ければ候補は出さない。 */
  chatRecommendations?: ChatRecommendationService | undefined;
  clarificationQuestions?: ClarificationQuestionExtractor | undefined;
  evaluationCases?:
    | {
        repository: EvaluationCaseRepository;
        runs?: EvaluationRuns;
        toolDefinitionsOf?: (
          chat: ChatRow,
        ) => Promise<EvaluationToolDefinition[]>;
      }
    | undefined;
  /** スヌーズの終了日時の候補（#445）。無ければ候補を出さない。 */
  snoozeSuggestions?: SnoozeSuggestionService | undefined;
  /** 分岐のマージ（#481）。無ければ要約を作れない。 */
  branchMerger?: BranchMerger | undefined;
  /** スレッドのタイトルを AI で付け直す（#547）。無ければ付け直せない。 */
  threadRetitler?: ThreadRetitler | undefined;
  /** タスクのタイトルを AI で付け直す（#684）。 */
  taskRetitler?: TaskRetitler | undefined;
  /** SQLite データの定期自動バックアップ（#649）。 */
  autoBackup?: AutoBackupService | undefined;
};

/** 呼び出し元の候補について、最新のサイド実行を履歴と実行時の質問から対応付ける。 */
const latestSideRecommendationRun = (
  chats: ChatRepository,
  entries: readonly RecommendationHistoryEntry[],
  parentId: string,
  actionId: string,
) => {
  for (const entry of entries.slice().reverse()) {
    const runs = entry.runs[actionId] ?? [];
    for (const run of runs.slice().reverse()) {
      if (run.chatId === null || run.chatId === parentId) continue;
      const lookup = chats.getChat(run.chatId);
      if (Result.isFailure(lookup)) continue;
      const { chat, messages } = lookup.value;
      if (chat.parentId !== parentId) continue;
      const status = sideRecommendationRunOf(
        actionId,
        chat.status,
        messages.map((message) => ({
          ...message,
          metadata: message.metadata as ChatMessageMetadata | undefined,
        })),
      );
      if (status !== undefined) return { actionId, chatId: chat.id, status };
    }
  }
  return undefined;
};

export const base = os.$context<RouterContext>();
const localChrome = base.use(({ context, next }) => {
  if (!context.localChrome) throw new ORPCError("FORBIDDEN");
  return next();
});

/** 作業ディレクトリを変えられない理由（#509）。ポップオーバーにも出す。 */
const CWD_LOCKED_REASON =
  "最初のメッセージを送ったあとは、作業ディレクトリを変えられません。Claude Code のセッションは作業ディレクトリごとに保存されるので、変えると続きから再開できなくなります。";

/**
 * スレッドの作業ディレクトリを変えられるか（#509）。最初のメッセージを送る前（メッセージもセッションも
 * 無い元の会話）だけ変えられる。
 */
const cwdLockedOf = (chat: ChatRow, messageCount: number): boolean =>
  chat.parentId !== null || chat.sessionId !== null || messageCount > 0;

/** 選んだ AI が使えないとき（#265）。理由と設定の手順を伝える。 */
export class AgentUnavailableError extends ErrorFactory({
  name: "AgentUnavailableError",
  message: (fields) => fields.detail,
  fields: ErrorFactory.fields<{ detail: string }>(),
}) {}

/** Claude Code 以外の AI なら、使える状態かを確かめる。 */
const requireAgent = (
  context: RouterContext,
  agent: AgentId | undefined,
): Result.Result<void, AgentUnavailableError> => {
  if (agent === undefined || agent === "claude-code") return Result.succeed();
  const status = context.agents.get()[agent];
  if (status.state === "ready") return Result.succeed();
  const label = AGENT_LABELS[agent];
  return Result.fail(
    new AgentUnavailableError({
      detail:
        status.state === "checking"
          ? `${label} の状態を確かめています。しばらくしてからもう一度お試しください。`
          : [status.reason, ...status.setup.map((step) => `- ${step}`)].join(
              "\n",
            ),
    }),
  );
};

/** 会話の生成前に保存するFast設定も、Claudeの明示的対応モデルだけを許可する。 */
const initialFastMode = (
  context: RouterContext,
  agent: AgentId | undefined,
  model: string | undefined,
  requested: boolean,
): boolean => {
  if (!requested) return false;
  if (agent === "codex") return true;
  if (agent !== undefined && agent !== "claude-code") return false;
  const status = context.claude.get();
  return (
    status.state === "ready" &&
    claudeFastModelOf(status.models, model ?? "default") !== undefined
  );
};

/** 最初のメッセージを送ったあとに、スレッドの作業ディレクトリを変えようとしたとき（#509）。 */
export class ChatCwdLockedError extends ErrorFactory({
  name: "ChatCwdLockedError",
  message: CWD_LOCKED_REASON,
}) {}

const ERROR_CODES: OrpcErrorCodeMap = {
  EvaluationRunPlanChangedError: "CONFLICT",
  CloudThreadError: "BAD_REQUEST",
  AgentUnavailableError: "BAD_REQUEST",
  RelationGraphError: "BAD_REQUEST",
  RoutineStateError: "BAD_REQUEST",
  ChatCwdLockedError: "BAD_REQUEST",
  TaskUrlDraftRetryUnavailableError: "BAD_REQUEST",
  ChatNotFoundError: "NOT_FOUND",
  TaskNotFoundError: "NOT_FOUND",
  TagNotFoundError: "NOT_FOUND",
  DuplicateTagTitleError: "CONFLICT",
  EnvironmentNotFoundError: "NOT_FOUND",
  EnvironmentNotEmptyError: "CONFLICT",
  WikiNotFoundError: "NOT_FOUND",
  TaskWithoutWikiError: "BAD_REQUEST",
  DirectoryNotFoundError: "BAD_REQUEST",
  RelativeDirectoryError: "BAD_REQUEST",
  BackupDirectoryInvalidError: "BAD_REQUEST",
  DirectoryPickerUnavailableError: "SERVICE_UNAVAILABLE",
  DirectoryPickerError: "INTERNAL_SERVER_ERROR",
  TaskLinkNotFoundError: "NOT_FOUND",
  ChecklistItemNotFoundError: "NOT_FOUND",
  ChecklistOrderMismatchError: "CONFLICT",
  ChecklistFullError: "BAD_REQUEST",
  QueuedMessageNotFoundError: "NOT_FOUND",
  QueueMergeError: "CONFLICT",
  WikiPageNotFoundError: "NOT_FOUND",
  WikiPageConflictError: "CONFLICT",
  VisualizationResourceError: "BAD_REQUEST",
  WikiMergeError: "BAD_REQUEST",
  WorktreeError: "BAD_REQUEST",
  WikiPageUnavailableError: "NOT_FOUND",
  WikiChatTaskError: "BAD_REQUEST",
  ChatWithoutTaskError: "BAD_REQUEST",
  InvalidNoteTargetError: "BAD_REQUEST",
  AnswerNotFoundError: "NOT_FOUND",
  WikiPageQaNotFoundError: "NOT_FOUND",
  InvalidPageTermError: "BAD_REQUEST",
  ChatAlreadyRunningError: "CONFLICT",
  ChatSessionMissingError: "CONFLICT",
  ChatBusyError: "CONFLICT",
  DesktopLaunchError: "SERVICE_UNAVAILABLE",
  TooManyRunnersError: "TOO_MANY_REQUESTS",
  ApprovalNotFoundError: "NOT_FOUND",
  MessageNotFoundError: "NOT_FOUND",
  GeminiMessageNotFoundError: "NOT_FOUND",
  NotGeminiMessageError: "BAD_REQUEST",
  NothingToRegenerateError: "BAD_REQUEST",
  NotBranchableError: "BAD_REQUEST",
  UnsupportedForAgentError: "BAD_REQUEST",
  WikiVersionNotFoundError: "NOT_FOUND",
  WikiCheckpointNotFoundError: "NOT_FOUND",
  NothingToUndoError: "BAD_REQUEST",
  WikiHistoryConflictError: "CONFLICT",
  MergeTargetError: "BAD_REQUEST",
  NothingToMergeError: "BAD_REQUEST",
  MergeTargetBusyError: "CONFLICT",
  MergeSourceChangedError: "CONFLICT",
  BranchSummaryError: "SERVICE_UNAVAILABLE",
  NothingToTitleError: "BAD_REQUEST",
  ThreadTitleError: "SERVICE_UNAVAILABLE",
  TaskTitleError: "SERVICE_UNAVAILABLE",
  TaskTitleRunningError: "CONFLICT",
  EmptyFeedbackCommentError: "BAD_REQUEST",
};

/** クライアントに流すチャンク（承認要求の data パーツを含む）。 */
export type ChatChunk = InferUIMessageChunk<ChatUIMessage>;

const chunkIterator = eventIterator(z.custom<ChatChunk>());

/** ChatRunner は UIMessageChunk を扱う。ChatService が流すのは ChatChunk だけなので型を絞る。 */
const subscribe = (
  runner: { subscribe: (signal?: AbortSignal) => AsyncGenerator<unknown> },
  signal: AbortSignal | undefined,
) => runner.subscribe(signal) as AsyncGenerator<ChatChunk, void>;

export type RecommendationFeedbackDto = Omit<
  RecommendationFeedbackEntry,
  "createdAt" | "generatedAt"
> & {
  createdAt: string;
  generatedAt: string | null;
};

const toRecommendationFeedbackDto = (
  entry: RecommendationFeedbackEntry,
): RecommendationFeedbackDto => ({
  ...entry,
  createdAt: entry.createdAt.toISOString(),
  generatedAt: entry.generatedAt?.toISOString() ?? null,
});

/** クライアントに返す会話。 */
export type ChatDto = Pick<
  ChatRow,
  | "id"
  | "groupId"
  | "parentId"
  | "forkMessageId"
  | "inheritedCount"
  | "branchTitle"
  | "lastSelectedAt"
  | "branchArchivedAt"
  | "archivedAt"
  | "taskId"
  | "environmentId"
  | "wikiPageId"
  | "title"
  | "agent"
  | "model"
  | "effort"
  | "fastMode"
  | "cwd"
  | "status"
  | "createdAt"
  | "updatedAt"
  /** タスク管理スレッドなら、管理するタスク（#391）。通常のスレッドの一覧には出さない。 */
  | "managesTaskId"
  /** 未所属のスレッドで Claude Code に渡す追加のディレクトリ（#509）。 */
  | "additionalDirectories"
  | "autoCompact"
  | "lastCompactedMessageId"
> & {
  /** 未読の回答を識別する。古い画面から後続の回答を既読にしないために使う。 */
  unreadToken?: string;
  hasSession: boolean;
  /** ルーティンが作ったスレッド（一覧のみ）。 */
  routineId?: string;
  /**
   * プロンプトキャッシュの推定の期限（エポックミリ秒。#515）。会話の一覧でだけ返し、
   * 期限を過ぎた・推定できない会話には付けない。
   */
  promptCacheExpiresAt?: number;
  promptCacheTtlSeconds?: number;
  promptCacheSource?: "codex" | "copilot";
  autoCompactionStartsAt?: number;
  autoCompacting?: true;
};

/** クライアントに返すメッセージ（UIMessage の形）。 */
export type MessageDto = {
  id: string;
  role: MessageRow["role"];
  parts: unknown[];
  metadata: unknown;
};

const toChatDto = (row: ChatRow): ChatDto => ({
  id: row.id,
  ...(row.unreadToken ? { unreadToken: row.unreadToken } : {}),
  groupId: row.groupId,
  parentId: row.parentId,
  forkMessageId: row.forkMessageId,
  inheritedCount: row.inheritedCount,
  branchTitle: row.branchTitle,
  lastSelectedAt: row.lastSelectedAt,
  branchArchivedAt: row.branchArchivedAt,
  archivedAt: row.archivedAt,
  taskId: row.taskId,
  environmentId: row.environmentId,
  wikiPageId: row.wikiPageId,
  title: row.title,
  agent: row.agent,
  model: row.model,
  effort: row.effort,
  fastMode: row.fastMode,
  cwd: row.cwd,
  status: row.status,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  managesTaskId: row.managesTaskId,
  additionalDirectories: row.additionalDirectories,
  autoCompact: row.autoCompact,
  lastCompactedMessageId: row.lastCompactedMessageId,
  hasSession: row.sessionId !== null,
});

const toLiveChatDto = (context: RouterContext, row: ChatRow): ChatDto => {
  const chat = toChatDto(row);
  if (context.chatService.isAutomaticallyCompacting(row.id)) {
    return { ...chat, autoCompacting: true };
  }
  const startsAt = context.autoCompaction?.startsAt(row.id);
  return startsAt === undefined
    ? chat
    : { ...chat, autoCompactionStartsAt: startsAt };
};

const toMessageDto = (row: MessageRow): MessageDto => ({
  id: row.id,
  role: row.role,
  parts: row.parts,
  metadata: row.metadata ?? undefined,
});

/** クライアントに返すタスク。 */
export type TaskDto = Pick<
  TaskRow,
  | "id"
  | "name"
  | "description"
  | "autoTerms"
  | "useTaskWiki"
  | "wikiMode"
  | "additionalDirectories"
  | "status"
  | "progressNote"
  | "dueDate"
  | "startAt"
  | "priority"
  | "snoozedUntil"
  | "snoozeTarget"
  | "progressUpdatedAt"
  | "archivedAt"
  | "createdAt"
  | "updatedAt"
> & {
  /** 所属する環境。 */
  environmentId: string | null;
  /** タスクが参照する代表 Wiki（未設定の場合は null）。 */
  wikiId: string | null;
  /** 所属する環境の共有 Wiki。 */
  environmentWikiId: string | null;
  /** タスク限定 Wiki（まだ作っていなければ null。#550）。 */
  taskWikiId: string | null;
  /** 割り当てたタグ（タイトル順。#361）。 */
  tags: TaskTag[];
  /** 未確認のスヌーズ満了（#582）。 */
  snoozeExpiry?: NonNullable<TaskRow["snoozeExpiry"]>;
  /** タスク管理スレッド（#391）。まだ作っていなければ null。 */
  managerChatId: string | null;
  /** URL からのバックグラウンド自動入力の状態（#465）。完了済み・対象外は undefined。 */
  urlDraft?: TaskUrlDraftStatus | undefined;
  /**
   * チェックリストの進み具合（#501）。項目が無ければ total: 0。
   * updatedAt は項目を最後に変えた日時で、概要のチェックリストを読み直す目印にする。
   */
  checklist: ChecklistProgress;
  /** MCP で作ったときに始めた作業（#503）。対象外・知らせを閉じたら undefined。 */
  autoStart?: TaskAutoStartDto | undefined;
};

const NO_CHECKLIST: ChecklistProgress = { done: 0, total: 0, updatedAt: null };

/** MCP で作ったタスクの、作成時の作業の開始（#503）。 */
export type TaskAutoStartDto = Pick<
  TaskAutoStartRow,
  "state" | "via" | "chatId" | "actionTitle" | "reason"
>;

const toTaskAutoStartDto = (row: TaskAutoStartRow): TaskAutoStartDto => ({
  state: row.state,
  via: row.via,
  chatId: row.chatId,
  actionTitle: row.actionTitle,
  reason: row.reason,
});

const toTaskDto = (
  row: TaskRow,
  tags: readonly TaskTag[] = [],
  managerChatId: string | null = null,
  urlDraft?: TaskUrlDraftStatus | undefined,
  checklist: ChecklistProgress = NO_CHECKLIST,
  autoStart?: TaskAutoStartRow | undefined,
): TaskDto => ({
  id: row.id,
  name: row.name,
  description: row.description,
  environmentId: row.environmentId,
  wikiId: wikiIdOf(row),
  environmentWikiId: row.wikiId,
  taskWikiId: row.taskWikiId,
  useTaskWiki: row.useTaskWiki,
  wikiMode: row.wikiMode,
  additionalDirectories: row.additionalDirectories,
  autoTerms: row.autoTerms,
  status: row.status,
  progressNote: row.progressNote,
  dueDate: row.dueDate,
  startAt: row.startAt,
  priority: row.priority,
  snoozedUntil: row.snoozedUntil,
  snoozeTarget: row.snoozeTarget,
  ...(row.snoozeExpiry === null ? {} : { snoozeExpiry: row.snoozeExpiry }),
  progressUpdatedAt: row.progressUpdatedAt,
  archivedAt: row.archivedAt,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  tags: [...tags],
  managerChatId,
  ...(urlDraft === undefined ? {} : { urlDraft }),
  checklist,
  ...(autoStart === undefined
    ? {}
    : { autoStart: toTaskAutoStartDto(autoStart) }),
});

/**
 * 作成と同時に始めた作業（#483・#607）。推奨アクションの 1 件目を実行する。
 * 始めたときは実行した候補の名前（actionTitle）も返す。始めなければ null、始められなければ理由。
 */
export type CreatedTaskAutoStart =
  | {
      chatId: string;
      via: "recommendation";
      actionTitle?: string | undefined;
    }
  | { error: string; via: "recommendation" }
  | null;

/**
 * 作成の操作ごとの結果（#402）。同じ requestId で送り直されたら、作り直さずに返す。
 * 送り直しは直後に起きるので、しばらくしたら忘れる。
 */
const createdTasks = new Map<
  string,
  {
    taskId: string;
    /** 推奨アクションで始めるときは、作り終えるまで待つ Promise（送り直しも同じ結果を待つ）。 */
    autoStartRun: CreatedTaskAutoStart | Promise<CreatedTaskAutoStart>;
    at: number;
  }
>();
const CREATED_TASK_TTL_MS = 10 * 60 * 1000;
const rememberCreatedTask = (
  requestId: string,
  result: {
    taskId: string;
    autoStartRun: CreatedTaskAutoStart | Promise<CreatedTaskAutoStart>;
  },
) => {
  const now = Date.now();
  for (const [id, entry] of createdTasks) {
    if (now - entry.at > CREATED_TASK_TTL_MS) createdTasks.delete(id);
  }
  createdTasks.set(requestId, { ...result, at: now });
};

/** タスクと、そのタグ（#361）。タグを読めなくてもタスクは返す。 */
const taskDtoOf = (context: RouterContext, row: TaskRow): TaskDto => {
  const tags = context.tags.tagsOfTask(row.id);
  const managerChat = context.chats.getManagerChat(row.id);
  const checklist = context.tasks.listChecklistProgress();
  const autoStart = context.autoStarts?.get(row.id);
  return toTaskDto(
    row,
    Result.isSuccess(tags) ? tags.value : [],
    Result.isSuccess(managerChat) ? (managerChat.value?.id ?? null) : null,
    context.backgroundTaskDraft?.statusOf(row.id),
    Result.isSuccess(checklist) ? checklist.value.get(row.id) : undefined,
    autoStart !== undefined && Result.isSuccess(autoStart)
      ? autoStart.value
      : undefined,
  );
};

/** クライアントに返すタグ（#361）。 */
export type TagDto = Pick<TagRow, "id" | "title" | "description">;

const toTagDto = (row: TagRow): TagDto => ({
  id: row.id,
  title: row.title,
  description: row.description,
});

const tagTitle = z.string().trim().min(1).max(40);
const tagDescription = z.string().trim().max(1000);

/** クライアントに返す環境。 */
export type EnvironmentDto = { cosInstructions?: string } & Pick<
  EnvironmentSummary,
  | "id"
  | "name"
  | "wikiId"
  | "wikiName"
  | "directories"
  | "description"
  | "taskCount"
>;

const toEnvironmentDto = (row: EnvironmentSummary): EnvironmentDto => ({
  id: row.id,
  name: row.name,
  wikiId: row.wikiId,
  wikiName: row.wikiName,
  directories: row.directories,
  description: row.description,
  taskCount: row.taskCount,
  cosInstructions: row.cosInstructions,
});

/** 環境の入力。ディレクトリは 1 つ以上（先頭が作業ディレクトリ）。 */
const environmentName = z.string().trim().min(1).max(100);
const directoriesInput = z
  .array(z.string().trim().min(1).max(4096))
  .min(1)
  .max(20);
/** 環境の目的や扱うテーマ（任意。空欄でもよい）。 */
const environmentDescription = z.string().trim().max(2000);

/** 環境を 1 件、一覧と同じ形（Wiki の名前・タスクの数つき）で返す。 */
const environmentDto = (
  context: RouterContext,
  environmentId: string,
): Result.Result<EnvironmentDto, EnvironmentNotFoundError | DatabaseError> =>
  Result.pipe(
    context.environments.listEnvironments(),
    Result.andThen((list) => {
      const found = list.find(
        (environment) => environment.id === environmentId,
      );
      return found === undefined
        ? Result.fail(new EnvironmentNotFoundError({ environmentId }))
        : Result.succeed(toEnvironmentDto(found));
    }),
  );

/**
 * タスクの会話の作業ディレクトリ（環境の先頭のディレクトリ）。タスクに属さない、
 * または環境にディレクトリが無ければ、起動したディレクトリ。
 */
/**
 * 推奨アクションを作り、1 件目を新しいスレッドで実行する（#483）。推奨アクションを使えない構成なら始めない。
 * 新しいスレッドの AI とモデルは、始める時点の既定の AI とモデル（#554）。
 */
const startRecommendedAction = async (
  context: RouterContext,
  taskId: string,
): Promise<CreatedTaskAutoStart> => {
  const recommendations = context.recommendations;
  if (recommendations === undefined) return null;
  const started = await createRecommendationStarter({
    recommendations,
    preferences: context.preferences,
    agents: context.agents,
    chatService: context.chatService,
    environments: context.environments,
    cwd: context.cwd,
  })(taskId);
  return Result.isSuccess(started)
    ? {
        chatId: started.value.chatId,
        via: "recommendation",
        actionTitle: started.value.action.title,
      }
    : { error: started.error.message, via: "recommendation" };
};

const cwdForTask = (
  context: RouterContext,
  taskId: string | null | undefined,
): Result.Result<string, DatabaseError> =>
  taskId === null || taskId === undefined
    ? Result.succeed(context.cwd)
    : Result.pipe(
        context.environments.directoriesOfTask(taskId),
        Result.map((directories) => directories?.[0] ?? context.cwd),
      );

const optionalEnvironment = (context: RouterContext, id: string | null) =>
  id === null ? Result.succeed(null) : context.environments.getEnvironment(id);

const accessibleWikiPages = (
  context: RouterContext,
  chat: ChatRow,
  options: {
    environmentWiki?: boolean | undefined;
    pageIds?: readonly string[] | undefined;
    includeBoundEnvironmentWiki?: boolean | undefined;
  },
): Result.Result<
  ScopedWikiPage[],
  DatabaseError | EnvironmentNotFoundError | TaskNotFoundError
> => {
  const scope = {
    groupId: chat.groupId,
    taskId: chat.taskId,
    pageIds: options.pageIds,
  };
  if (chat.taskId === null) {
    return Result.pipe(
      optionalEnvironment(context, chat.environmentId),
      Result.andThen((environment) =>
        context.wiki.listAccessiblePages({
          ...scope,
          activeWikiId: environment?.wikiId ?? null,
        }),
      ),
    );
  }
  return Result.pipe(
    context.tasks.getTask(chat.taskId),
    Result.andThen((task) => {
      const activeWikiIds = activeWikiIdsOf(task, options.environmentWiki);
      if (
        options.includeBoundEnvironmentWiki &&
        chat.wikiPageId !== null &&
        task.wikiId !== null &&
        !activeWikiIds.includes(task.wikiId)
      ) {
        const boundPage = context.wiki.getPage(chat.wikiPageId);
        if (
          Result.isSuccess(boundPage) &&
          boundPage.value.wikiId === task.wikiId
        ) {
          activeWikiIds.push(task.wikiId);
        }
      }
      return context.wiki.listAccessiblePages({ ...scope, activeWikiIds });
    }),
  );
};

/** ノート本文を開く文脈から用語照合の対象を解決する（#1006、#1021）。 */
const noteTermRows = async (
  context: RouterContext,
  input: {
    taskId: string | null;
    sourceChatId?: string | undefined;
    environmentWiki?: boolean | undefined;
  },
): Promise<ScopedWikiPage[]> => {
  const chat =
    input.sourceChatId === undefined
      ? undefined
      : context.chats.getChat(input.sourceChatId);
  const source =
    chat !== undefined && Result.isSuccess(chat) ? chat.value.chat : undefined;
  if (
    source !== undefined &&
    (input.taskId === null || source.taskId === input.taskId)
  ) {
    return unwrapForOrpc(
      accessibleWikiPages(context, source, input),
      ERROR_CODES,
    );
  }
  if (input.taskId === null) return [];
  const task = await unwrapForOrpc(
    context.tasks.getTask(input.taskId),
    ERROR_CODES,
  );
  return unwrapForOrpc(
    context.wiki.listAccessiblePages({
      groupId: "",
      taskId: input.taskId,
      activeWikiIds: activeWikiIdsOf(task, input.environmentWiki),
    }),
    ERROR_CODES,
  );
};

const workspaceForNewThread = (
  context: RouterContext,
  taskId: string | null | undefined,
  environmentId: string | null | undefined,
) => {
  if (taskId != null) {
    return Result.pipe(
      cwdForTask(context, taskId),
      Result.map((cwd) => ({ cwd, environmentId: null })),
    );
  }
  return Result.pipe(
    environmentId === undefined
      ? context.preferences.defaultUnassignedEnvironmentId()
      : Result.succeed(environmentId),
    Result.andThen((id) => optionalEnvironment(context, id)),
    Result.map((environment) => ({
      cwd: environment?.directories[0] ?? context.cwd,
      environmentId: environment?.id ?? null,
    })),
  );
};

const toRoutineDto = (context: RouterContext, row: RoutineRow) => {
  if (row.targetChatId === null) {
    return {
      ...row,
      targetChatTitle: null as string | null,
      targetChatAvailable: false,
    };
  }
  const found = context.chats.getChatRow(row.targetChatId);
  if (Result.isFailure(found)) {
    return {
      ...row,
      targetChatTitle: null as string | null,
      targetChatAvailable: false,
    };
  }
  const chat = found.value;
  let available =
    chat.archivedAt === null &&
    chat.branchArchivedAt === null &&
    chat.managesTaskId === null;
  if (available && chat.groupId !== "" && chat.groupId !== chat.id) {
    const root = context.chats.getChatRow(chat.groupId);
    if (Result.isFailure(root) || root.value.archivedAt !== null) {
      available = false;
    }
  }
  return {
    ...row,
    targetChatTitle: chat.title.trim() === "" ? "無題のスレッド" : chat.title,
    targetChatAvailable: available,
  };
};

export type RoutineDto = ReturnType<typeof toRoutineDto>;

const routineServices = (context: RouterContext) => {
  if (context.routines === undefined) {
    throw new ORPCError("SERVICE_UNAVAILABLE", {
      message: "ルーティンを利用できません。",
    });
  }
  return context.routines;
};

const evaluationInput = z.object({
  requiredTools: toolRequirements.optional(),
  custom: customEvaluationInput.optional(),
  selection: selectionSchema.optional(),
  source: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("answer"),
      chatId: z.string(),
      answerId: z.string(),
      environmentId: z.string().nullable().optional(),
    }),
    z.object({
      kind: z.literal("text"),
      environmentId: z.string().nullable(),
      question: z
        .string()
        .min(1)
        .max(100000)
        .refine((text) => text.trim().length > 0),
    }),
    z.object({ kind: z.literal("case"), id: z.string() }),
  ]),
  name: z.string().trim().min(1).max(200),
  expected: z
    .string()
    .min(1)
    .max(20_000)
    .refine((text) => text.trim().length > 0),
});

const evaluationServices = (context: RouterContext) => {
  if (context.evaluationCases === undefined)
    throw new ORPCError("SERVICE_UNAVAILABLE", {
      message: "評価ケースを利用できません。",
    });
  return context.evaluationCases;
};

const evaluationRunCount = z.number().int().min(1).max(10).default(3);

const requireEvaluationCase = async (context: RouterContext, id: string) => {
  const row = await unwrapForOrpc(
    evaluationServices(context).repository.get(id),
    ERROR_CODES,
  );
  if (row === undefined)
    throw new ORPCError("NOT_FOUND", {
      message: "評価ケースが見つかりません。",
    });
  return row;
};

const requireEvaluationRuns = (context: RouterContext) => {
  const runs = evaluationServices(context).runs;
  if (runs === undefined)
    throw new ORPCError("SERVICE_UNAVAILABLE", {
      message: "評価ケースを再実行できません。",
    });
  return runs;
};

const evaluationJob = async (
  context: RouterContext,
  entry: EvaluationCaseRow,
) => {
  const { cwd } = entry.snapshot.context;
  const environment =
    entry.environmentId === null
      ? undefined
      : await unwrapForOrpc(
          context.environments.getEnvironment(entry.environmentId),
          ERROR_CODES,
        );
  const directory = isDirectoryOnDisk(cwd)
    ? cwd
    : (environment?.directories[0] ?? cwd);
  if (entry.folderArchived)
    throw new ORPCError("BAD_REQUEST", {
      message: "削除済みの評価ケースは実行できません。",
    });
  const definitionDirectory =
    entry.environmentId === null
      ? null
      : folderResult(
          evaluationServices(context).repository.folders.get(
            entry.environmentId,
          ),
        );
  return {
    entry,
    cwd: directory,
    ...(definitionDirectory ? { definitionDirectory } : {}),
  };
};
const groupJobs = async (
  context: RouterContext,
  entries: EvaluationCaseRow[],
) => {
  const supported = entries.filter((entry) =>
    supportsEvaluationReplay(entry.snapshot.context.agent),
  );
  return Promise.all(supported.map((entry) => evaluationJob(context, entry)));
};
const evaluationConfirmation = z.object({
  fingerprint: z.string().length(64),
  answerCalls: z.number().int().nonnegative(),
  judgeCalls: z.number().int().nonnegative(),
});
const startGroup = async (
  context: RouterContext,
  entries: EvaluationCaseRow[],
  count: number,
  judge?: EvaluationJudge,
  set?: { id: string; name: string; plan: EvaluationPlan },
  confirmation?: z.infer<typeof evaluationConfirmation>,
) => {
  const jobs = await groupJobs(context, entries);
  const runs = requireEvaluationRuns(context);
  const planned = await unwrapForOrpc(
    runs.previewMany(jobs, count, judge, set),
    ERROR_CODES,
  );
  if (
    confirmation &&
    (confirmation.fingerprint !== planned.fingerprint ||
      confirmation.answerCalls !== planned.answerCalls ||
      confirmation.judgeCalls !== planned.judgeCalls)
  )
    throw new ORPCError("CONFLICT", {
      message: new EvaluationRunPlanChangedError().message,
    });
  const rows = await unwrapForOrpc(
    runs.startMany(jobs, count, judge, set, planned.fingerprint),
    ERROR_CODES,
  );
  const answerCalls = rows.length * planned.attemptsPerCase;
  return {
    started: rows.length,
    busy: jobs.length - rows.length,
    unsupported: entries.length - jobs.length,
    batchId: rows[0]?.batchId ?? null,
    answerCalls,
    judgeCalls: answerCalls * planned.judgeCallsPerAttempt,
  };
};

const rawEvaluationSource = async (
  context: RouterContext,
  input: z.infer<typeof evaluationInput>,
) => {
  const { name, expected, source } = input;
  if (source.kind === "text") {
    const environment =
      source.environmentId === null
        ? undefined
        : await unwrapForOrpc(
            context.environments.getEnvironment(source.environmentId),
            ERROR_CODES,
          );
    const content: EvaluationContent = {
      name,
      expected,
      snapshot: {
        manual: true,
        history: [],
        question: { role: "user", text: source.question, tools: [] },
        originalAnswer: [],
        context: {
          environment: environment?.name ?? "",
          agent: "claude-code",
          model: "haiku",
          task: "",
          references: [],
          tools: [],
          cwd: environment?.directories[0] ?? process.cwd(),
          gitCommit: null,
        },
      },
    };
    return {
      environmentId: source.environmentId,
      content,
      revision: undefined,
    };
  }
  if (source.kind === "case") {
    const row = await unwrapForOrpc(
      evaluationServices(context).repository.get(source.id),
      ERROR_CODES,
    );
    if (row === undefined)
      throw new ORPCError("NOT_FOUND", {
        message: "評価ケースが見つかりません。",
      });
    return {
      environmentId: row.environmentId,
      revision: row.updatedAt,
      content: { name, expected, snapshot: row.snapshot },
    };
  }
  const { chat, messages } = await unwrapForOrpc(
    context.chats.getChat(source.chatId),
    ERROR_CODES,
  );
  const task =
    chat.taskId === null
      ? undefined
      : await unwrapForOrpc(context.tasks.getTask(chat.taskId), ERROR_CODES);
  const environmentId =
    task === undefined ? chat.environmentId : task.environmentId;
  const environment =
    environmentId === null
      ? undefined
      : await unwrapForOrpc(
          context.environments.getEnvironment(environmentId),
          ERROR_CODES,
        );
  if (
    source.environmentId !== undefined &&
    environmentId !== source.environmentId
  )
    throw new ORPCError("NOT_FOUND", {
      message: "この環境に回答がありません。",
    });
  const toolDefinitions =
    await context.evaluationCases?.toolDefinitionsOf?.(chat);
  const snapshot = evaluationSnapshotOf({
    chat,
    messages,
    answerId: source.answerId,
    environment: environment?.name ?? "",
    referenceVersionsOf: (pageId) => {
      const versions = context.wikiHistory.listPageVersions(pageId);
      return Result.isSuccess(versions) ? versions.value : [];
    },
    ...(toolDefinitions?.length ? { toolDefinitions } : {}),
  });
  if (snapshot === undefined)
    throw new ORPCError("NOT_FOUND", {
      message: "評価する質問と回答が見つかりません。",
    });
  return {
    environmentId,
    revision: undefined,
    content: { name, expected, snapshot },
  };
};

const evaluationSource = async (
  context: RouterContext,
  input: z.infer<typeof evaluationInput>,
) => {
  const raw = await rawEvaluationSource(context, input);
  if (input.requiredTools !== undefined) {
    raw.content.snapshot = {
      ...raw.content.snapshot,
      requiredTools: input.requiredTools,
    };
  }
  if (input.source.kind === "case" && !input.selection) return raw;
  const { snapshot } = selectEvaluationContent(
    raw.content.snapshot,
    input.selection,
  );
  return {
    ...raw,
    content: {
      ...raw.content,
      snapshot: input.custom
        ? customizeEvaluation(snapshot, input.custom)
        : snapshot,
    },
  };
};
const checkSize = (content: EvaluationContent) => {
  const characters = [...JSON.stringify(content)].length;
  if (characters > MAX_CASE_CHARACTERS)
    throw new ORPCError("BAD_REQUEST", {
      message: `保存対象は${characters.toLocaleString("ja-JP")}文字です。10万文字以内になるように前の会話やツールの結果を減らしてください。`,
    });
  return characters;
};
const reviewKey = randomBytes(32);
const reviewFingerprint = (
  content: EvaluationContent,
  revision: Date | undefined,
) =>
  createHmac("sha256", reviewKey)
    .update(evaluationFingerprint(content, revision))
    .digest("hex");

const originOf = (context: RouterContext, entry: EvaluationCaseRow) => {
  const source = entry.snapshot.source;
  if (!source) return undefined;
  const chat = context.chats.getChat(source.chatId);
  if (
    Result.isFailure(chat) ||
    !chat.value.messages.some((m) => m.id === source.answerId)
  )
    return null;
  return source;
};

/** クライアントに返す Wiki（複数のタスクで共有できる）。 */
export type WikiDto = { id: string; name: string; taskCount: number };

/** taskId が指定されていれば、そのタスクがあることを確かめる。 */
const requireTask = (
  context: RouterContext,
  taskId: string | null | undefined,
): Result.Result<void, TaskNotFoundError | DatabaseError> =>
  taskId === null || taskId === undefined
    ? Result.succeed()
    : Result.pipe(
        context.tasks.getTask(taskId),
        Result.map(() => undefined),
      );

/** クライアントに返す関連リンク。 */
export type TaskLinkDto = Pick<
  TaskLinkRow,
  "id" | "taskId" | "url" | "label" | "description" | "pinOrder"
>;

const toTaskLinkDto = (row: TaskLinkRow): TaskLinkDto => ({
  id: row.id,
  taskId: row.taskId,
  url: row.url,
  label: row.label,
  description: row.description,
  pinOrder: row.pinOrder,
});

const storedTaskLinkInput = taskLinkInput.extend({
  description: z
    .string()
    .trim()
    .max(4000)
    .optional()
    .transform((value) => (value === "" ? null : value)),
});

/** クライアントに返すチェック項目（#501）。 */
export type ChecklistItemDto = Pick<
  TaskChecklistItemRow,
  "id" | "taskId" | "body" | "done"
>;

const toChecklistItemDto = (row: TaskChecklistItemRow): ChecklistItemDto => ({
  id: row.id,
  taskId: row.taskId,
  body: row.body,
  done: row.done,
});

/** クライアントに返す Wiki ページ。 */
export type WikiPageDto = Pick<
  WikiPageRow,
  | "id"
  | "wikiId"
  | "title"
  | "aliases"
  | "body"
  | "origin"
  | "sourceChatId"
  | "sourceMessageId"
  | "updatedAt"
> & {
  /** 公開範囲（#407）。通常 Wiki は "wiki"、タスク限定は "task"、スレッド限定は "thread"。 */
  scope: WikiScope;
  /** このノートへ転送される旧ノートID。 */
  redirectedPageIds?: string[];
  sections?: import("./wiki/sections.ts").SectionState[];
  redirectedSections?: {
    pageId: string;
    anchor: string;
    targetAnchor: string;
  }[];
  /** 通常 Wiki のときの種別（環境の Wiki / タスク限定 Wiki。#550）。 */
  wikiKind?: WikiKind | undefined;
  /** スコープ所有元。起点の画面や生成元ではなく実際の所有者。 */
  scopeGroupId?: string | undefined;
  scopeTaskId?: string | undefined;
};

const toWikiPageDto = (
  row: WikiPageRow & {
    scope?: WikiScope;
    wikiKind?: WikiKind | undefined;
    scopeGroupId?: string | undefined;
    scopeTaskId?: string | undefined;
    redirectedPageIds?: string[];
    redirectedSections?: {
      pageId: string;
      anchor: string;
      targetAnchor: string;
    }[];
  },
  scope: WikiScope = row.scope ?? "wiki",
  wikiKind: WikiKind | undefined = row.wikiKind,
): WikiPageDto => ({
  id: row.id,
  wikiId: row.wikiId,
  title: row.title,
  aliases: row.aliases,
  body: row.body,
  origin: row.origin,
  sourceChatId: row.sourceChatId,
  sourceMessageId: row.sourceMessageId,
  updatedAt: row.updatedAt,
  ...(row.sections.length || /^#{1,6}\s|\n#{1,6}\s|\n[=-]+/m.test(row.body)
    ? {
        sections: noteHeadings(row.body, row.id, row.sections).map(
          ({
            start: _start,
            end: _end,
            signature: _signature,
            rawTitle: _rawTitle,
            ...h
          }) => h,
        ),
      }
    : {}),
  ...(row.redirectedSections?.length
    ? { redirectedSections: row.redirectedSections }
    : {}),
  ...(row.redirectedPageIds === undefined
    ? {}
    : { redirectedPageIds: row.redirectedPageIds }),
  scope,
  ...(wikiKind === undefined ? {} : { wikiKind }),
  ...(row.scopeGroupId === undefined ? {} : { scopeGroupId: row.scopeGroupId }),
  ...(row.scopeTaskId === undefined ? {} : { scopeTaskId: row.scopeTaskId }),
});

/** 版（#166）。本文は含めない（一覧に使う）。 */
const toWikiVersionDto = (row: WikiPageVersionRow) => ({
  seq: row.seq,
  pageId: row.pageId,
  title: row.title,
  deleted: row.deleted,
  op: row.op,
  actor: row.actor,
  tool: row.tool,
  chatId: row.chatId,
  messageId: row.messageId,
  restoredFrom: row.restoredFrom,
  createdAt: row.createdAt,
});
export type WikiVersionDto = ReturnType<typeof toWikiVersionDto>;

const toWikiBatchDto = (batch: WikiBatch) => ({
  batchId: batch.batchId,
  op: batch.op,
  actor: batch.actor,
  pages: batch.pages,
  createdAt: batch.createdAt,
});
export type WikiBatchDto = ReturnType<typeof toWikiBatchDto>;

const toCheckpointDto = (row: WikiCheckpointRow) => ({
  id: row.id,
  name: row.name,
  auto: row.auto,
  chatId: row.chatId,
  createdAt: row.createdAt,
});
export type WikiCheckpointDto = ReturnType<typeof toCheckpointDto>;

type WikiTarget = { taskId: string; environmentWiki?: boolean | undefined };

/** タスクまたはその環境から参照する Wiki。Wiki が無ければ TaskWithoutWikiError。 */
const wikiOfTask = (context: RouterContext, target: WikiTarget) =>
  Result.pipe(
    context.tasks.getTask(target.taskId),
    Result.andThen((task) => requireWikiId(task, target.environmentWiki)),
  );

/** 版・チェックポイントが、タスクの Wiki のものか確かめる（ほかの Wiki のものは見つからない扱い）。 */
const inWiki = <T extends { wikiId: string }>(
  context: RouterContext,
  target: WikiTarget,
  row: T,
  notFound: () => Error,
) =>
  Result.pipe(
    wikiOfTask(context, target),
    Result.andThen((wikiId) =>
      row.wikiId === wikiId ? Result.succeed(row) : Result.fail(notFound()),
    ),
  );

const wikiPageInput = z.object({
  title: z.string().trim().min(1).max(200),
  /** 空・重複を除く。 */
  aliases: z
    .array(z.string().trim().max(200))
    .max(1000)
    .transform((aliases) => [...new Set(aliases.filter((a) => a !== ""))]),
  body: z.string().max(100_000),
});

const chatId = z.object({ id: z.string().min(1) });
const MAX_THREAD_DIRECTORIES = 50;
const wikiTarget = z.object({
  taskId: z.string().min(1),
  environmentWiki: z.boolean().optional(),
});
const relationScope = z.object({
  noteId: z.string().min(1),
  taskId: z.string().min(1).optional(),
  chatId: z.string().min(1).optional(),
  environmentWiki: z.boolean().optional(),
});
const relationTarget = relationScope.extend({ graphId: z.string().min(1) });
const relationRevision = relationTarget.extend({
  revision: z.number().int().positive(),
});
const relationTitle = z.string().trim().min(1).max(200);
const noteScopeContext = async (
  context: RouterContext,
  input: z.infer<typeof relationScope>,
) => {
  const base = input.chatId
    ? Result.pipe(
        context.chats.getChat(input.chatId),
        Result.andThen(({ chat }) =>
          accessibleWikiPages(context, chat, {
            includeBoundEnvironmentWiki: true,
            environmentWiki: input.environmentWiki,
          }),
        ),
      )
    : input.taskId
      ? Result.pipe(
          context.tasks.getTask(input.taskId),
          Result.andThen((task) =>
            context.wiki.listAccessiblePages({
              groupId: "",
              taskId: task.id,
              activeWikiIds: [
                ...activeWikiIdsOf(task),
                ...activeWikiIdsOf(task, input.environmentWiki),
              ],
            }),
          ),
        )
      : Result.succeed([] as ScopedWikiPage[]);
  const notes = await unwrapForOrpc(base, ERROR_CODES);
  const allowed = new Set(
    notes.flatMap(({ id, redirectedPageIds }) => [
      id,
      ...(redirectedPageIds ?? []),
    ]),
  );
  if (!allowed.has(input.noteId))
    throw new ORPCError("NOT_FOUND", {
      message: "この範囲からノートを開けません。",
    });
  return { notes, allowed };
};
const relationContext = async (
  context: RouterContext,
  input: z.infer<typeof relationScope>,
) => {
  const service = context.relationGraphs;
  if (!service)
    throw new ORPCError("SERVICE_UNAVAILABLE", {
      message: "関係図を利用できません。",
    });
  return { service, ...(await noteScopeContext(context, input)) };
};
const visualizationTarget = relationScope.extend({ id: z.string().uuid() });
const visualizationRevision = visualizationTarget.extend({
  revision: z.number().int().positive().optional(),
});
const visualizationImportDigest = (bundle: VisualizationExport) =>
  createHash("sha256").update(JSON.stringify(bundle)).digest("hex");
const visualizationWiki = async (
  context: RouterContext,
  input: z.infer<typeof relationScope>,
) => {
  const { notes } = await noteScopeContext(context, input);
  const page = notes.find((note) => note.id === input.noteId);
  if (!page) throw new ORPCError("NOT_FOUND");
  return page;
};
const wikiChatTarget = wikiTarget.extend({ pageId: z.string().min(1) });
const noteSelection = z
  .object({ agent: z.enum(AGENT_IDS), model: z.string().min(1) })
  .optional();
const sendSettings = {
  model: z.string().min(1).optional(),
  effort: z
    .enum(["low", "medium", "high", "xhigh", "max"])
    .nullable()
    .optional(),
  fastMode: z.boolean().optional(),
};

const userMessage = z.object({
  id: z.string().min(1),
  role: z.literal("user"),
  parts: z
    .array(z.object({ type: z.string() }).passthrough())
    .min(1)
    .superRefine((parts, ctx) => {
      const hasText = parts.some(
        (part) =>
          part.type === "text" &&
          typeof part.text === "string" &&
          part.text.trim() !== "",
      );
      const files = parts.filter((part) => part.type === "file");
      for (const quote of parts.filter((part) => part.type === "data-quote")) {
        const data = quote.data as {
          text?: unknown;
          sourceMessageId?: unknown;
          sourcePage?: { id?: unknown; title?: unknown };
          range?: { start?: unknown; end?: unknown };
        };
        // 回答の中の位置（#239）は任意。あれば 0 以上の整数で start < end
        const validRange =
          data?.range === undefined ||
          (Number.isInteger(data.range?.start) &&
            Number.isInteger(data.range?.end) &&
            (data.range.start as number) >= 0 &&
            (data.range.start as number) < (data.range.end as number));
        // 回答からの引用は sourceMessageId、Wiki ページからの引用は sourcePage を持つ
        const hasSource =
          typeof data?.sourceMessageId === "string" ||
          (typeof data?.sourcePage?.id === "string" &&
            typeof data.sourcePage.title === "string" &&
            data.sourcePage.title.length <= 200);
        if (
          typeof data?.text !== "string" ||
          data.text.trim() === "" ||
          data.text.length > 20_000 ||
          !hasSource ||
          !validRange
        ) {
          ctx.addIssue({
            code: "custom",
            message: "引用の形式が正しくありません。",
          });
        }
      }
      for (const noteRef of parts.filter(
        (part) => part.type === "data-note-ref",
      )) {
        const data = noteRef.data as {
          pageId?: unknown;
          title?: unknown;
        };
        if (
          typeof data?.pageId !== "string" ||
          data.pageId.trim() === "" ||
          typeof data?.title !== "string" ||
          data.title.trim() === "" ||
          data.title.length > 200
        ) {
          ctx.addIssue({
            code: "custom",
            message: "参照するノートの形式が正しくありません。",
          });
        }
      }
      if (!hasText && files.length === 0) {
        ctx.addIssue({
          code: "custom",
          message: "message must contain text or images",
        });
      }
      if (files.length > MAX_IMAGES_PER_MESSAGE) {
        ctx.addIssue({
          code: "custom",
          message: `画像は 1 つの発話に ${MAX_IMAGES_PER_MESSAGE} 枚まで添付できます。`,
        });
      }
      for (const file of files) {
        const problem = checkImagePart({
          mediaType: file.mediaType,
          url: file.url,
        });
        if (problem !== undefined) {
          ctx.addIssue({ code: "custom", message: problem });
        }
      }
    }),
});

const evaluationSetSettings = z
  .object({
    name: z.string().trim().min(1).max(200),
    description: z.string().trim().max(5000).default(""),
    judgeAgent: z.enum(JUDGE_AGENTS).default("claude-code"),
    judgeModel: z.string().trim().min(1).max(200).optional(),
    defaultRepeat: evaluationRunCount,
    plan: z
      .object({
        collection: z
          .object({
            enabled: z.boolean(),
            condition: z.string().trim().max(1000),
          })
          .optional(),
        evaluatorIds: z.array(z.string().min(1)).max(30).optional(),
        candidates: z
          .array(
            z.object({
              agent: z.enum(JUDGE_AGENTS),
              model: z.string().trim().min(1).max(200),
              effort: z.enum(["default", "low", "medium", "high", "xhigh"]),
            }),
          )
          .max(12)
          .refine(
            (items) =>
              new Set(items.map((c) => JSON.stringify(c))).size ===
              items.length,
            "同じ候補が重複しています。",
          ),
        minRate: z.number().min(0).max(100).nullable(),
        concurrency: z.number().int().min(1).max(10),
      })
      .optional(),
  })
  .transform(({ judgeModel, ...rest }) => {
    if (!judgeModel && rest.judgeAgent !== "claude-code")
      throw new ORPCError("BAD_REQUEST", {
        message: "採点モデルを指定してください。",
      });
    return { ...rest, judgeModel: judgeModel ?? "haiku" };
  });
const setIdInput = z.object({ id: z.string().min(1) });
const setCasesProcedure = (add: boolean) =>
  base
    .input(
      setIdInput.extend({
        caseIds: z.array(z.string().min(1)).min(1).max(1000),
      }),
    )
    .handler(async ({ context, input }) => {
      const status = await unwrapForOrpc(
        evaluationServices(context).repository.sets.changeCases(
          input.id,
          input.caseIds,
          add,
        ),
        ERROR_CODES,
      );
      if (status === "missing")
        throw new ORPCError("NOT_FOUND", {
          message: "評価セットがありません。",
        });
      if (status === "invalid")
        throw new ORPCError("BAD_REQUEST", {
          message: "同じ環境の評価ケースだけを選択してください。",
        });
      return { id: input.id };
    });
const setRunInput = setIdInput.extend({ failedOnly: z.boolean().optional() });
const evaluationSetRunInput = async (
  context: RouterContext,
  input: z.infer<typeof setRunInput>,
) => {
  const set = await unwrapForOrpc(
    evaluationServices(context).repository.sets.get(input.id),
    ERROR_CODES,
  );
  if (!set)
    throw new ORPCError("NOT_FOUND", { message: "評価セットがありません。" });
  const failed = input.failedOnly
    ? new Set(
        await unwrapForOrpc(
          requireEvaluationRuns(context).failed(input.id),
          ERROR_CODES,
        ),
      )
    : undefined;
  return {
    entries: set.entries.filter((entry) => !failed || failed.has(entry.id)),
    count: set.defaultRepeat,
    judge: { judgeAgent: set.judgeAgent, judgeModel: set.judgeModel },
    set: { id: set.id, name: set.name, plan: set.plan },
  };
};

const folderResult = <T>(result: Result.Result<T, EvaluationFolderError>) => {
  if (Result.isFailure(result))
    throw new ORPCError("BAD_REQUEST", { message: result.error.message });
  return result.value;
};
const folderScope = z.object({ environmentId: z.string().min(1) });
const folderSyncInput = folderScope.extend({
  mode: z.enum(["import", "export"]),
});

const evaluationSetsRouter = {
  folder: base
    .input(folderScope)
    .handler(({ context, input }) =>
      folderResult(
        evaluationServices(context).repository.folders.get(input.environmentId),
      ),
    ),
  configureFolder: base
    .input(folderScope.extend({ directory: z.string().min(1).max(4096) }))
    .handler(({ context, input }) =>
      folderResult(
        evaluationServices(context).repository.folders.configure(
          input.environmentId,
          input.directory,
        ),
      ),
    ),
  previewFolder: base
    .input(folderSyncInput)
    .handler(({ context, input }) =>
      folderResult(
        evaluationServices(context).repository.folders.preview(
          input.environmentId,
          input.mode,
        ),
      ),
    ),
  applyFolder: base
    .input(
      folderSyncInput.extend({
        fingerprint: z.string().regex(/^[a-f0-9]{64}$/u),
      }),
    )
    .handler(({ context, input }) =>
      folderResult(
        evaluationServices(context).repository.folders.apply(
          input.environmentId,
          input.mode,
          input.fingerprint,
        ),
      ),
    ),

  exportBundle: base
    .input(setIdInput.extend({ environmentId: z.string().nullable() }))
    .handler(async ({ context, input }) => {
      const bundle = await unwrapForOrpc(
        evaluationServices(context).repository.sets.exportBundle(
          input.id,
          input.environmentId,
        ),
        ERROR_CODES,
      );
      if (!bundle)
        throw new ORPCError("NOT_FOUND", {
          message: "評価セットがありません。",
        });
      if (bundle.kind === "invalid")
        throw new ORPCError("BAD_REQUEST", {
          message:
            "評価セットを書き出せません。認証情報、サイズ上限、参照する評価器を確認してください。",
        });
      return bundle.bundle;
    }),
  importBundle: base
    .input(
      z.object({
        environmentId: z.string().nullable(),
        name: z.string().trim().min(1).max(200),
        bundle: evaluationBundleSchema,
      }),
    )
    .handler(async ({ context, input }) => {
      const environment =
        input.environmentId === null
          ? undefined
          : await unwrapForOrpc(
              context.environments.getEnvironment(input.environmentId),
              ERROR_CODES,
            );
      if (input.environmentId !== null && !environment)
        throw new ORPCError("NOT_FOUND", {
          message: "取り込み先の環境がありません。",
        });
      const result = await unwrapForOrpc(
        evaluationServices(context).repository.sets.importBundle(input.bundle, {
          environmentId: input.environmentId,
          name: input.name,
          environment: environment?.name ?? "",
          cwd: environment?.directories[0] ?? context.cwd,
        }),
        ERROR_CODES,
      );
      if (result.kind === "name-conflict")
        throw new ORPCError("CONFLICT", {
          message:
            "同じ名前の評価セットがあります。別の名前を指定してください。",
        });
      return { id: result.id };
    }),
  list: base
    .input(z.object({ environmentId: z.string().nullable() }))
    .handler(({ context, input }) =>
      unwrapForOrpc(
        evaluationServices(context).repository.sets.list(input.environmentId),
        ERROR_CODES,
      ),
    ),
  create: base
    .input(
      z.object({
        environmentId: z.string().nullable(),
        settings: evaluationSetSettings,
        caseIds: z.array(z.string().min(1)).max(1000).default([]),
      }),
    )
    .handler(async ({ context, input }) => {
      if (input.environmentId !== null)
        await unwrapForOrpc(
          context.environments.getEnvironment(input.environmentId),
          ERROR_CODES,
        );
      const result = await unwrapForOrpc(
        evaluationServices(context).repository.sets.createWithCases(
          {
            ...input.settings,
            environmentId: input.environmentId,
          },
          input.caseIds,
        ),
        ERROR_CODES,
      );
      if (result.kind === "invalid")
        throw new ORPCError("BAD_REQUEST", {
          message: "同じ環境の評価ケースだけを選択してください。",
        });
      return result.row;
    }),
  update: base
    .input(setIdInput.extend({ settings: evaluationSetSettings }))
    .handler(async ({ context, input }) => {
      const row = await unwrapForOrpc(
        evaluationServices(context).repository.sets.update(
          input.id,
          input.settings,
        ),
        ERROR_CODES,
      );
      if (!row)
        throw new ORPCError("NOT_FOUND", {
          message: "評価セットがありません。",
        });
      return row;
    }),
  delete: base.input(setIdInput).handler(async ({ context, input }) => {
    const row = await unwrapForOrpc(
      evaluationServices(context).repository.sets.delete(input.id),
      ERROR_CODES,
    );
    if (!row)
      throw new ORPCError("NOT_FOUND", { message: "評価セットがありません。" });
    return row;
  }),
  addCases: setCasesProcedure(true),
  removeCases: setCasesProcedure(false),
  failed: base
    .input(setIdInput)
    .handler(({ context, input }) =>
      unwrapForOrpc(
        requireEvaluationRuns(context).failed(input.id),
        ERROR_CODES,
      ),
    ),
  previewRun: base.input(setRunInput).handler(async ({ context, input }) => {
    const { entries, count, judge, set } = await evaluationSetRunInput(
      context,
      input,
    );
    const jobs = await groupJobs(context, entries);
    const planned = await unwrapForOrpc(
      requireEvaluationRuns(context).previewMany(jobs, count, judge, set),
      ERROR_CODES,
    );
    return {
      ...planned,
      setId: set.id,
      setName: set.name,
      unsupported: entries.length - jobs.length,
    };
  }),
  run: base
    .input(
      setRunInput.extend({ confirmation: evaluationConfirmation.optional() }),
    )
    .handler(async ({ context, input }) => {
      const { entries, count, judge, set } = await evaluationSetRunInput(
        context,
        input,
      );
      return startGroup(
        context,
        entries,
        count,
        judge,
        set,
        input.confirmation,
      );
    }),
};

const cloudScope = z.object({
  environmentId: z.string().min(1),
  taskId: z.string().min(1).nullable(),
});
const cloudThreadInput = cloudScope.extend({ id: z.string().uuid() });
const cloudService = (context: RouterContext) => {
  if (!context.cloudThreads)
    throw new ORPCError("SERVICE_UNAVAILABLE", {
      message: "クラウドスレッドを利用できません。",
    });
  return context.cloudThreads;
};
const authorizeCloudScope = async (
  context: RouterContext,
  input: z.infer<typeof cloudScope>,
) => {
  await unwrapForOrpc(
    context.environments.getEnvironment(input.environmentId),
    ERROR_CODES,
  );
  if (input.taskId !== null) {
    const task = await unwrapForOrpc(
      context.tasks.getTask(input.taskId),
      ERROR_CODES,
    );
    if (task.environmentId !== input.environmentId)
      throw new ORPCError("BAD_REQUEST", {
        message: "タスクの所属環境が一致しません。",
      });
  }
};
export const router = {
  cloudThreads: {
    // 所有者の認証済みUI用。通常の chats.list と同じ範囲で名前だけを返し、AIには公開しない。
    index: base.handler(({ context }) =>
      unwrapForOrpc(cloudService(context).repository.index(), ERROR_CODES),
    ),
    list: base.input(cloudScope).handler(async ({ context, input }) => {
      await authorizeCloudScope(context, input);
      return unwrapForOrpc(
        cloudService(context).repository.list(input),
        ERROR_CODES,
      );
    }),
    register: base
      .input(
        cloudScope.extend({
          session: z.string().trim().min(1).max(512),
          title: z.string().trim().max(200),
        }),
      )
      .handler(async ({ context, input }) => {
        await authorizeCloudScope(context, input);
        const session = parseCloudThreadId(input.session);
        if (!session)
          throw new ORPCError("BAD_REQUEST", {
            message:
              "Claude CodeのクラウドセッションURLまたはIDを入力してください。",
          });
        return unwrapForOrpc(
          cloudService(context).repository.register(
            { environmentId: input.environmentId, taskId: input.taskId },
            session,
            input.title || session,
          ),
          ERROR_CODES,
        );
      }),
    get: base.input(cloudThreadInput).handler(async ({ context, input }) => {
      await authorizeCloudScope(context, input);
      return unwrapForOrpc(
        cloudService(context).repository.get(input, input.id),
        ERROR_CODES,
      );
    }),
    send: base
      .input(
        cloudThreadInput.extend({
          requestId: z.string().uuid(),
          question: z
            .string()
            .trim()
            .min(1)
            .max(100000)
            .refine((value) => !value.includes("\0")),
        }),
      )
      .handler(async ({ context, input }) => {
        await authorizeCloudScope(context, input);
        const service = cloudService(context);
        const started = await unwrapForOrpc(
          service.repository.beginSend(
            input,
            input.id,
            input.requestId,
            input.question,
          ),
          ERROR_CODES,
        );
        if (!started.started) return started.send;
        let result: Awaited<ReturnType<CloudSender>>;
        try {
          result = await service.send(
            started.thread.canonicalId ?? started.thread.sessionId,
            input.question,
          );
        } catch {
          result = {
            status: "unknown",
            reason:
              "送信確認に失敗しました。再送前にクラウド側を確認してください。",
          };
        }
        return unwrapForOrpc(
          service.repository.finishSend(input.id, input.requestId, result),
          ERROR_CODES,
        );
      }),
    remove: base.input(cloudThreadInput).handler(async ({ context, input }) => {
      await authorizeCloudScope(context, input);
      return unwrapForOrpc(
        cloudService(context).repository.remove(input, input.id),
        ERROR_CODES,
      );
    }),
  },
  evaluationSets: evaluationSetsRouter,
  evaluationBatches: {
    list: base
      .input(z.object({ environmentId: z.string().nullable() }))
      .handler(({ context, input }) =>
        unwrapForOrpc(
          requireEvaluationRuns(context).batches(input.environmentId),
          ERROR_CODES,
        ),
      ),
    get: base.input(setIdInput).handler(async ({ context, input }) => {
      const batch = await unwrapForOrpc(
        requireEvaluationRuns(context).batch(input.id),
        ERROR_CODES,
      );
      if (!batch)
        throw new ORPCError("NOT_FOUND", {
          message: "評価の実行がありません。",
        });
      return batch;
    }),
  },
  mobile: base.input(mobileCommand).handler(({ context, input }) => {
    if (!context.mobile) throw new ORPCError("FORBIDDEN");
    return context.mobile.manage(input);
  }),
  chrome: {
    openTab: localChrome
      .input(
        z.object({
          url: z.string().refine((url) => chromeLinkUrl(url) !== null),
        }),
      )
      .handler(({ input }) => openChromeTab(input.url)),
    focusTab: localChrome
      .input(z.object({ tabId: z.int().positive() }))
      .handler(async ({ input }) => {
        const result = await focusChromeTab(input.tabId);
        return Result.isFailure(result) ? ("failed" as const) : result.value;
      }),
    matchOpenTabs: localChrome
      .input(z.object({ urls: z.array(z.string()) }))
      .handler(({ input }) => matchOpenTabs(input.urls)),
    focusUrl: localChrome
      .input(
        z.object({
          url: z.string().refine((url) => chromeLinkUrl(url) !== null),
        }),
      )
      .handler(({ input }) => focusUrl(input.url)),
    focusGeminiTab: localChrome
      .input(z.object({ url: z.string().trim().refine(isGeminiConversation) }))
      .handler(async ({ input }) => {
        const result = await focusGeminiConversationTab(input.url);
        return Result.isFailure(result) ? ("failed" as const) : result.value;
      }),
  },
  system: {
    /** サーバが動いていて、トークンが正しいかを確かめる。 */
    ping: base.handler(() => ({ ok: true as const, version })),
    /** Claude Code の状態（インストール・バージョン・アカウント種別・モデル一覧）。 */
    status: base.handler(({ context }) => ({
      version,
      canFocusChromeTab: context.localChrome === true && canFocusChromeTab(),
      cwd: context.cwd,
      claude: context.claude.get(),
      agents: context.agents.get(),
    })),
    /** OS のフォルダを選ぶダイアログを開き、選んだディレクトリを返す（キャンセルなら null）。 */
    pickDirectory: base.handler(async ({ context }) => ({
      path: await unwrapForOrpc(context.pickDirectory(), ERROR_CODES),
    })),
    /** 選択中の AI エージェントと作業環境で使えるスラッシュコマンド一覧（#404）。 */
    commands: base
      .input(
        z.object({
          agent: z.enum(AGENT_IDS),
          cwd: z.string().min(1).optional(),
          taskId: z.string().min(1).nullable().optional(),
          chatId: z.string().min(1).optional(),
        }),
      )
      .handler(async ({ context, input }): Promise<AgentSlashCommand[]> => {
        if (context.listAgentCommands === undefined) return [];
        try {
          const existing =
            input.chatId === undefined
              ? undefined
              : await unwrapForOrpc(
                  context.chats.getChatRow(input.chatId),
                  ERROR_CODES,
                );
          const newTaskCwd =
            existing === undefined
              ? await unwrapForOrpc(
                  cwdForTask(context, input.taskId),
                  ERROR_CODES,
                )
              : undefined;
          const workspace = context.chatService.commandWorkspace(
            existing === undefined
              ? {
                  id: "",
                  agent: input.agent,
                  taskId: input.taskId ?? null,
                  environmentId: null,
                  additionalDirectories: [],
                  cwd:
                    input.taskId != null
                      ? (newTaskCwd ?? context.cwd)
                      : (input.cwd ?? context.cwd),
                }
              : { ...existing, agent: input.agent },
          );
          return await context.listAgentCommands({
            agent: input.agent,
            ...workspace,
          });
        } catch {
          return [];
        }
      }),
  },
  replies: {
    answer: base
      .input(replyInput)
      .handler(({ context, input }) => answerReply(context, input)),
    list: base
      .input(chatId)
      .handler(
        ({ context, input }) => context.replyInbox?.list(input.id) ?? [],
      ),
    counts: base.handler(({ context }) => context.replyInbox?.counts() ?? []),
    snooze: base
      .input(
        chatId.extend({
          number: z.number().int().positive(),
          messageId: z.string().min(1),
          minutes: z.number().int().min(1).max(1440),
        }),
      )
      .handler(
        ({ context, input }) =>
          context.replyInbox?.snooze(
            input.id,
            input.number,
            input.messageId,
            input.minutes,
          ) ?? false,
      ),
  },
  cos: {
    automatic: base
      .input(chatId)
      .handler(
        ({ context, input }) => context.cosAuto?.status(input.id) ?? null,
      ),
    configure: base
      .input(chatId.extend({ change: autoChange }))
      .handler(
        ({ context, input }) =>
          context.cosAuto?.configure(input.id, input.change) ?? false,
      ),
    saveProgress: base
      .input(
        chatId.extend({
          requestId: z.string().uuid(),
          answerId: z.string().min(1),
        }),
      )
      .handler(
        ({ context, input }) =>
          context.cosDelegations?.saveProgress(
            input.id,
            input.requestId,
            input.answerId,
          ) ?? false,
      ),
    list: base
      .input(chatId)
      .handler(
        ({ context, input }) =>
          context.cosDelegations?.list(
            input.id,
            context.approvals.pendingFor,
          ) ?? [],
      ),
    act: base
      .input(
        chatId.extend({
          requestId: z.string().uuid(),
          dismiss: z.boolean().default(false),
          base: baseSchema.optional(),
        }),
      )
      .handler(async ({ context, input }) => {
        if (!context.cosDelegations) throw new ORPCError("SERVICE_UNAVAILABLE");
        if (input.base && !input.dismiss) {
          const error = await context.cosDelegations.prepare(
            input.id,
            input.requestId,
            input.base,
          );
          if (error) return { error };
        }
        return context.cosDelegations.act(
          input.id,
          input.requestId,
          input.dismiss,
        );
      }),
    preview: base
      .input(chatId.extend({ requestId: z.string().uuid() }))
      .handler(
        async ({ context, input }) =>
          context.cosDelegations?.preview(input.id, input.requestId) ?? {
            error: "委任できません。",
          },
      ),
    worktree: base
      .input(chatId)
      .handler(
        async ({ context, input }) =>
          context.cosDelegations?.inspect(input.id) ?? null,
      ),
  },
  environments: {
    openCos: base
      .input(z.object({ id: z.string().min(1) }))
      .handler(async ({ context, input }) => {
        const environment = await unwrapForOrpc(
          context.environments.getEnvironment(input.id),
          ERROR_CODES,
        );
        const defaults = await unwrapForOrpc(
          context.preferences.agentDefaults(),
          ERROR_CODES,
        );
        return toChatDto(
          await unwrapForOrpc(
            context.chats.openCos({
              ...defaults,
              id: cosChatId(environment.id),
              environmentId: environment.id,
              cwd: environment.directories[0] ?? context.cwd,
            }),
            ERROR_CODES,
          ),
        );
      }),
    /** 環境（作った順）と、参照する Wiki の名前・タスクの数。 */
    list: base.handler(async ({ context }) =>
      (
        await unwrapForOrpc(
          context.environments.listEnvironments(),
          ERROR_CODES,
        )
      ).map(toEnvironmentDto),
    ),
    /**
     * 環境を作る。wikiId を渡すとその Wiki を共有し、null なら Wiki を使わず（#232）、
     * 無ければ同じ名前の Wiki を新しく作る。
     */
    create: base
      .input(
        z.object({
          name: environmentName,
          directories: directoriesInput,
          description: environmentDescription.optional(),
          cosInstructions: environmentDescription.optional(),
          /** null なら Wiki を使わない（#232）。 */
          wikiId: z.string().min(1).nullable().optional(),
        }),
      )
      .handler(async ({ context, input }) =>
        unwrapForOrpc(
          Result.pipe(
            normalizeDirectories(input.directories),
            Result.andThen((directories) =>
              context.environments.createEnvironment({
                name: input.name,
                directories,
                ...(input.cosInstructions === undefined
                  ? {}
                  : { cosInstructions: input.cosInstructions }),
                ...(input.description === undefined
                  ? {}
                  : { description: input.description }),
                ...(input.wikiId === undefined ? {} : { wikiId: input.wikiId }),
              }),
            ),
            Result.andThen((row) => environmentDto(context, row.id)),
          ),
          ERROR_CODES,
        ),
      ),
    /**
     * 名前・ディレクトリ・説明・参照する Wiki を変える（指定した項目だけ）。
     * ディレクトリの先頭を変えても、作業ディレクトリは新しいスレッドからしか変わらない。
     */
    update: base
      .input(
        z.object({
          id: z.string().min(1),
          name: environmentName.optional(),
          directories: directoriesInput.optional(),
          description: environmentDescription.optional(),
          cosInstructions: environmentDescription.optional(),
          /** null なら Wiki を使わなくする（#232）。 */
          wikiId: z.string().min(1).nullable().optional(),
          /** 環境と同じ名前の Wiki を新しく作って使う。wikiId と同時には指定しない。 */
          newWiki: z.boolean().optional(),
        }),
      )
      .handler(async ({ context, input }) =>
        unwrapForOrpc(
          Result.pipe(
            input.directories === undefined
              ? Result.succeed(undefined)
              : normalizeDirectories(input.directories),
            Result.andThen((directories) =>
              context.environments.updateEnvironment(input.id, {
                ...(input.name === undefined ? {} : { name: input.name }),
                ...(directories === undefined ? {} : { directories }),
                ...(input.cosInstructions === undefined
                  ? {}
                  : { cosInstructions: input.cosInstructions }),
                ...(input.description === undefined
                  ? {}
                  : { description: input.description }),
                ...(input.wikiId === undefined ? {} : { wikiId: input.wikiId }),
                ...(input.newWiki === true ? { newWiki: true } : {}),
              }),
            ),
            Result.andThen((row) => environmentDto(context, row.id)),
          ),
          ERROR_CODES,
        ),
      ),
    /** 環境を消す。タスクがあれば消さない。ほかの環境が使っていない Wiki はページごと消す。 */
    delete: base
      .input(z.object({ id: z.string().min(1) }))
      .handler(async ({ context, input }) => {
        await unwrapForOrpc(
          context.environments.deleteEnvironment(input.id),
          ERROR_CODES,
        );
        return { id: input.id };
      }),
  },
  tasks: {
    list: base.handler(async ({ context }) => {
      const rows = await unwrapForOrpc(context.tasks.listTasks(), ERROR_CODES);
      // タグはまとめて読む（N+1 にしない）
      const tags = context.tags.listTaskTags();
      const managers = context.chats.listManagerChats();
      const checklists = context.tasks.listChecklistProgress();
      const autoStarts = context.autoStarts?.list();
      const autoStartOf = new Map(
        autoStarts !== undefined && Result.isSuccess(autoStarts)
          ? autoStarts.value.map((row) => [row.taskId, row])
          : [],
      );
      const managerOf = new Map(
        Result.isSuccess(managers)
          ? managers.value.map((chat) => [chat.managesTaskId, chat.id])
          : [],
      );
      return rows.map((row) =>
        toTaskDto(
          row,
          Result.isSuccess(tags) ? (tags.value.get(row.id) ?? []) : [],
          managerOf.get(row.id) ?? null,
          context.backgroundTaskDraft?.statusOf(row.id),
          Result.isSuccess(checklists)
            ? checklists.value.get(row.id)
            : undefined,
          autoStartOf.get(row.id),
        ),
      );
    }),
    /** MCP で作ったときに始めた作業の知らせを閉じる（#503。始めた・始められなかったときだけ）。 */
    dismissAutoStart: base
      .input(z.object({ id: z.string().min(1) }))
      .handler(async ({ context, input }) => {
        if (context.autoStarts !== undefined) {
          await unwrapForOrpc(
            context.autoStarts.dismiss(input.id),
            ERROR_CODES,
          );
        }
        return { id: input.id };
      }),
    /**
     * タスク概要の推奨アクション（#437）。タスクかスレッドのやりとりが前に作ったときから変わっていれば、
     * 裏で作り直しを始めて generating: true を返す（作り終えるまでは前の候補を返す）。
     */
    recommendations: base
      .input(z.object({ id: z.string().min(1) }))
      .handler(async ({ context, input }) =>
        context.recommendations === undefined
          ? { actions: [], generating: false }
          : await unwrapForOrpc(
              context.recommendations.get(input.id),
              ERROR_CODES,
            ),
      ),
    /**
     * タスク概要の推奨アクションの候補を実行したことを記録する（#508）。「実行」で新しいスレッドを作ったとき・
     * 既存のスレッドに送ったときに、画面から呼ぶ。chatId は送り先の会話。
     */
    recordRecommendationRun: base
      .input(
        z.object({
          actionId: z.string().min(1),
          chatId: z.string().min(1),
        }),
      )
      .handler(({ context, input }) => {
        context.recommendations?.recordRun(input.actionId, input.chatId);
        return { ok: true as const };
      }),
    /** タスク概要の推奨アクション履歴（生成時のモデル ID・プロンプトバージョンを含む。#508・#612）。 */
    recommendationHistory: base
      .input(z.object({ id: z.string().min(1) }))
      .handler(async ({ context, input }) => {
        if (context.recommendations === undefined) return [];
        const entries = await unwrapForOrpc(
          context.recommendations.listHistory(input.id),
          ERROR_CODES,
        );
        return entries.map((entry) => ({
          id: entry.id,
          kind: entry.kind,
          taskId: entry.taskId,
          chatId: entry.chatId,
          basis: entry.basis,
          actions: entry.actions,
          model: entry.model,
          promptVersion: entry.promptVersion,
          generatedAt: entry.generatedAt.toISOString(),
          runs: Object.fromEntries(
            Object.entries(entry.runs).map(([actionId, items]) => [
              actionId,
              items.map((item) => ({
                chatId: item.chatId,
                executedAt: item.executedAt.toISOString(),
              })),
            ]),
          ),
        }));
      }),
    /**
     * スヌーズの終了日時の候補（#445）。タスクの名前・説明・進捗メモに書いてある日時を AI で読み取る。
     * タスクの文章か日付が前に作ったときから変わっていれば、裏で作り直しを始めて generating: true を返す
     * （作り終えるまでは前の候補を返す）。返すのは読み取った記述で、日時にするのは画面（ローカル時刻で決める）。
     */
    snoozeSuggestions: base
      .input(z.object({ id: z.string().min(1) }))
      .handler(async ({ context, input }) =>
        context.snoozeSuggestions === undefined
          ? { dates: [], generating: false }
          : await unwrapForOrpc(
              context.snoozeSuggestions.get(input.id),
              ERROR_CODES,
            ),
      ),
    /** このタスクの追加のディレクトリを保存する（#527）。 */
    setAdditionalDirectories: base
      .input(
        z.object({
          id: z.string().min(1),
          directories: z.array(z.string().trim().min(1)).max(50),
        }),
      )
      .handler(async ({ context, input }) => {
        const row = await unwrapForOrpc(
          Result.pipe(
            context.tasks.getTask(input.id),
            Result.andThen((task) => {
              const directories = [
                ...new Set(
                  input.directories.map((path) => expandDirectory(path)),
                ),
              ];
              const existing = new Set(task.additionalDirectories);
              return Result.pipe(
                normalizeDirectories(
                  directories.filter((path) => !existing.has(path)),
                ),
                Result.andThen(() =>
                  context.tasks.setAdditionalDirectories(task.id, directories),
                ),
              );
            }),
          ),
          ERROR_CODES,
        );
        return taskDtoOf(context, row);
      }),
    /** タスクのタグを置き換える（追加・削除は画面で組み立てる。#361）。付けたタグは利用者が付けたものとして記録する。 */
    setTags: base
      .input(
        z.object({
          id: z.string().min(1),
          tagIds: z.array(z.string().min(1)).max(50),
        }),
      )
      .handler(async ({ context, input }) => {
        await unwrapForOrpc(
          context.tags.setTaskTags(input.id, input.tagIds, "user"),
          ERROR_CODES,
        );
        return taskDtoOf(
          context,
          await unwrapForOrpc(context.tasks.getTask(input.id), ERROR_CODES),
        );
      }),
    /**
     * タスクを作る。environmentId を渡すとその環境に入れ、無ければタスクと同じ名前の環境
     * （起動したディレクトリと、新しい Wiki）を作って入れる。
     */
    create: base
      .input(
        z.object({
          name: taskName,
          environmentId: z.string().min(1).optional(),
          /** 作るときに付けるタグ（左ペインのタグの行から作るとき。#395）。利用者が付けたタグとして記録する。 */
          tagIds: z.array(z.string().min(1)).max(50).optional(),
          /** 説明・関連リンク（URL からの下書きなど。#402）。 */
          description: z.string().max(20_000).optional(),
          links: z.array(taskLinkInput).max(20).optional(),
          /**
           * 作成の操作ごとの id（#402）。同じ id で送り直したら、作り直さずに最初の結果を返す
           * （推奨アクションの実行スレッドを重複して作らない）。
           */
          requestId: z.string().min(1).max(100).optional(),
          /**
           * URL からの自動入力をバックグラウンドで行う指定（#465）。
           * 元の URL を関連リンクに残してタスクを先に保存し、リンク先の読み取りと反映は裏で続ける。
           */
          urlDraft: z
            .object({
              url: taskLinkInput.shape.url,
              /** 利用者が環境を明示的に選んだか（選んでいなければ AI の提案を反映する）。 */
              lockEnvironment: z.boolean().optional(),
            })
            .optional(),
        }),
      )
      .handler(async ({ context, input }) => {
        const cached =
          input.requestId === undefined
            ? undefined
            : createdTasks.get(input.requestId);
        if (cached !== undefined) {
          return {
            ...taskDtoOf(
              context,
              await unwrapForOrpc(
                context.tasks.getTask(cached.taskId),
                ERROR_CODES,
              ),
            ),
            autoStartRun: await cached.autoStartRun,
          };
        }
        // 知らないタグなら、タスクを作らずに失敗する
        const tagIds = [...new Set(input.tagIds ?? [])];
        if (tagIds.length > 0) {
          const known = new Set(
            (await unwrapForOrpc(context.tags.listTags(), ERROR_CODES)).map(
              (tag) => tag.id,
            ),
          );
          const missing = tagIds.find((id) => !known.has(id));
          if (missing !== undefined) {
            await unwrapForOrpc(
              Result.fail(new TagNotFoundError({ tagId: missing })),
              ERROR_CODES,
            );
          }
        }
        const description = input.description?.trim() ?? "";
        const initialLinks = (() => {
          const baseLinks = input.links ?? [];
          if (input.urlDraft === undefined) return baseLinks;
          if (baseLinks.some((link) => link.url === input.urlDraft?.url)) {
            return baseLinks;
          }
          return [{ url: input.urlDraft.url, label: null }, ...baseLinks];
        })();
        const task = await unwrapForOrpc(
          context.tasks.createTask({
            name: input.name,
            ...(input.environmentId === undefined
              ? { directories: [context.cwd] }
              : { environmentId: input.environmentId }),
            ...(description === "" ? {} : { description }),
            ...(initialLinks.length === 0 ? {} : { links: initialLinks }),
          }),
          ERROR_CODES,
        );
        if (tagIds.length > 0) {
          await unwrapForOrpc(
            context.tags.setTaskTags(task.id, tagIds, "user"),
            ERROR_CODES,
          );
        }
        // タグの自動割り当ては待たずに返す（終わったら一覧の読み直しで画面に出る。#361）。
        // URL 自動入力中は、項目が埋まってから割り当てる（#465）
        if (input.urlDraft === undefined) {
          context.onTaskCreated?.(task.id);
        }
        // 表示名の無い関連リンクには、AI で表示名を付ける（#400）
        if (initialLinks.length > 0) {
          const links = context.tasks.listLinks(task.id);
          if (Result.isSuccess(links)) {
            for (const link of links.value) {
              if (link.label === null) context.onUnlabeledLink?.(link);
            }
          }
        }
        // 設定がオンなら、推奨アクションを作って 1 件目を新しいスレッドで実行する（#483・#607）。
        // URL からの自動入力を使うときは、環境と説明を反映したあとで 1 回だけ始める（#465）。
        // 始められなくてもタスクは残し、理由を返す
        const startOnCreate = context.preferences.startGoalOnCreate();
        const starts =
          input.urlDraft === undefined &&
          Result.isSuccess(startOnCreate) &&
          startOnCreate.value;
        const autoStartRun:
          | CreatedTaskAutoStart
          | Promise<CreatedTaskAutoStart> = !starts
          ? null
          : startRecommendedAction(context, task.id);
        if (input.urlDraft !== undefined) {
          context.backgroundTaskDraft?.start({
            taskId: task.id,
            url: input.urlDraft.url,
            baseline: {
              name: task.name,
              description: task.description,
              environmentId: task.environmentId,
            },
            locked: {
              description: description !== "",
              environment: input.urlDraft.lockEnvironment === true,
            },
            workStarted: autoStartRun !== null,
          });
        }
        // 推奨アクションを作っている間に送り直されても、同じ結果を待つ（スレッドを重複して作らない）
        if (input.requestId !== undefined) {
          rememberCreatedTask(input.requestId, {
            taskId: task.id,
            autoStartRun,
          });
        }
        return {
          ...taskDtoOf(context, task),
          autoStartRun: await autoStartRun,
        };
      }),
    /**
     * 失敗した URL からの自動入力を、同じタスクに対して再試行する（#465）。
     */
    retryUrlDraft: base
      .input(z.object({ id: z.string().min(1) }))
      .handler(async ({ context, input }) => {
        if (context.backgroundTaskDraft === undefined) {
          await unwrapForOrpc(
            Result.fail(
              new TaskUrlDraftRetryUnavailableError({
                reason: "URL からの自動入力が使えません。",
              }),
            ),
            ERROR_CODES,
          );
          throw new Error("unreachable");
        }
        await unwrapForOrpc(
          context.backgroundTaskDraft.retry(input.id),
          ERROR_CODES,
        );
        return taskDtoOf(
          context,
          await unwrapForOrpc(context.tasks.getTask(input.id), ERROR_CODES),
        );
      }),
    /**
     * URL からタスクの下書きを作る（#402・#607）。リンク先を読み、タイトル・説明・関連リンク・環境の候補を
     * 返す。保存はしない。読めなければ draft は null で、理由を返す（元の URL を関連リンクにして手入力で作れる）。
     */
    draftFromUrl: base
      .input(z.object({ url: taskLinkInput.shape.url }))
      .handler(
        async ({
          context,
          input,
        }): Promise<
          | { draft: TaskDraft; reason?: undefined }
          | { draft: null; reason: string }
        > => {
          if (context.draftTask === undefined) {
            return { draft: null, reason: "下書きを作る機能が使えません。" };
          }
          const draft = await context.draftTask(input.url);
          return Result.isSuccess(draft)
            ? { draft: draft.value }
            : { draft: null, reason: draft.error.message };
        },
      ),
    /** タスクを別の環境に移す。Wiki は移った環境のものになり、スレッドの作業ディレクトリはそのまま。 */
    setEnvironment: base
      .input(
        z.object({ id: z.string().min(1), environmentId: z.string().min(1) }),
      )
      .handler(async ({ context, input }) =>
        taskDtoOf(
          context,
          await unwrapForOrpc(
            context.tasks.setEnvironment(input.id, input.environmentId),
            ERROR_CODES,
          ),
        ),
      ),
    rename: base
      .input(z.object({ id: z.string().min(1), name: taskName }))
      .handler(async ({ context, input }) =>
        taskDtoOf(
          context,
          await unwrapForOrpc(
            context.tasks.renameTask(input.id, input.name),
            ERROR_CODES,
          ),
        ),
      ),
    generateTitle: base
      .input(z.object({ id: z.string().min(1) }))
      .handler(async ({ context, input }) => {
        const retitle = context.taskRetitler;
        if (retitle === undefined) {
          throw new ORPCError("SERVICE_UNAVAILABLE", {
            message: "タスクのタイトルを生成できません。",
          });
        }
        return unwrapForOrpc(await retitle(input.id), ERROR_CODES);
      }),
    updateDescription: base
      .input(z.object({ id: z.string().min(1), description: taskDescription }))
      .handler(async ({ context, input }) =>
        taskDtoOf(
          context,
          await unwrapForOrpc(
            context.tasks.updateDescription(input.id, input.description),
            ERROR_CODES,
          ),
        ),
      ),
    setUseTaskWiki: base
      .input(z.object({ id: z.string().min(1), enabled: z.boolean() }))
      .handler(async ({ context, input }) =>
        taskDtoOf(
          context,
          await unwrapForOrpc(
            context.tasks.setUseTaskWiki(input.id, input.enabled),
            ERROR_CODES,
          ),
        ),
      ),
    /** タスクが利用する Wiki の設定（環境の Wiki / タスク限定 Wiki / 両方）を切り替える（#550）。 */
    setWikiMode: base
      .input(
        z.object({
          id: z.string().min(1),
          wikiMode: z.enum(TASK_WIKI_MODES),
        }),
      )
      .handler(async ({ context, input }) =>
        taskDtoOf(
          context,
          await unwrapForOrpc(
            context.tasks.setWikiMode(input.id, input.wikiMode),
            ERROR_CODES,
          ),
        ),
      ),
    /** 進捗・完了期限・優先度のうち、指定した項目だけを更新する。 */
    updateProgress: base
      .input(
        z.object({
          id: z.string().min(1),
          ...taskUpdateFields,
          /** 開始日時（#443）。null で解除する。 */
          startAt: z.date().nullable().optional(),
          priority: taskPriority.nullable().optional(),
          /** どの画面から変えたか（タスクの更新イベントに載せる。#313）。既定はタスク画面。 */
          source: z
            .enum(["task_screen", "kanban", "command_palette"])
            .optional(),
          /** 変更の理由（コマンドパレットで入力したとき。更新イベントに載せる。#391）。 */
          reason: z.string().max(4000).optional(),
        }),
      )
      .handler(async ({ context, input }) =>
        taskDtoOf(
          context,
          await unwrapForOrpc(
            context.tasks.updateProgress(
              input.id,
              {
                ...(input.status === undefined ? {} : { status: input.status }),
                ...(input.progressNote === undefined
                  ? {}
                  : { progressNote: input.progressNote }),
                ...(input.dueDate === undefined
                  ? {}
                  : { dueDate: input.dueDate }),
                ...(input.startAt === undefined
                  ? {}
                  : { startAt: input.startAt }),
                ...(input.priority === undefined
                  ? {}
                  : { priority: input.priority }),
              },
              {
                source: input.source ?? "task_screen",
                ...(input.reason === undefined ? {} : { reason: input.reason }),
              },
            ),
            ERROR_CODES,
          ),
        ),
      ),
    setSnooze: base
      .input(
        z.object({
          id: z.string().min(1),
          snooze: z
            .object({
              until: z.iso
                .datetime()
                .refine(
                  (value) => Date.parse(value) > Date.now(),
                  "スヌーズの終了日時は現在より後にしてください。",
                ),
              target: z.enum(SNOOZE_TARGETS),
            })
            .nullable(),
        }),
      )
      .handler(async ({ context, input }) =>
        taskDtoOf(
          context,
          await unwrapForOrpc(
            context.tasks.setSnooze(
              input.id,
              input.snooze === null
                ? null
                : {
                    until: new Date(input.snooze.until),
                    target: input.snooze.target,
                  },
            ),
            ERROR_CODES,
          ),
        ),
      ),
    acknowledgeSnoozeExpiry: base
      .input(z.object({ id: z.string().min(1), expiredAt: z.number().int() }))
      .handler(async ({ context, input }) => {
        await unwrapForOrpc(
          context.tasks.acknowledgeSnoozeExpiry(input.id, input.expiredAt),
          ERROR_CODES,
        );
        return { ok: true as const };
      }),
    /**
     * タスクをアーカイブする・復元する（#241）。進捗の状態・環境・スレッドの所属はそのまま。
     * アーカイブしたタスクは通常の一覧から隠れるが、直接のリンクからは開ける。
     */
    setArchived: base
      .input(z.object({ id: z.string().min(1), archived: z.boolean() }))
      .handler(async ({ context, input }) =>
        taskDtoOf(
          context,
          await unwrapForOrpc(
            context.tasks.setArchived(input.id, input.archived),
            ERROR_CODES,
          ),
        ),
      ),
    /** 回答からの用語ページの自動作成を切り替える。 */
    setAutoTerms: base
      .input(z.object({ id: z.string().min(1), enabled: z.boolean() }))
      .handler(async ({ context, input }) =>
        taskDtoOf(
          context,
          await unwrapForOrpc(
            context.tasks.setAutoTerms(input.id, input.enabled),
            ERROR_CODES,
          ),
        ),
      ),
    /** タスクを消す。所属していた会話は消さず、未所属に戻る。 */
    delete: base
      .input(z.object({ id: z.string().min(1) }))
      .handler(async ({ context, input }) => {
        await unwrapForOrpc(context.tasks.deleteTask(input.id), ERROR_CODES);
        return { id: input.id };
      }),
  },
  /** タスクのチェックリスト（#501）。 */
  checklist: {
    /** タスクのチェック項目（並び順）。 */
    list: base
      .input(z.object({ taskId: z.string().min(1) }))
      .handler(async ({ context, input }) =>
        (
          await unwrapForOrpc(
            Result.pipe(
              requireTask(context, input.taskId),
              Result.andThen(() =>
                context.tasks.listChecklistItems(input.taskId),
              ),
            ),
            ERROR_CODES,
          )
        ).map(toChecklistItemDto),
      ),
    /** 末尾に足す。 */
    add: base
      .input(z.object({ taskId: z.string().min(1), body: checklistItemBody }))
      .handler(async ({ context, input }) => {
        const [item] = await unwrapForOrpc(
          context.tasks.addChecklistItems(input.taskId, [input.body]),
          ERROR_CODES,
        );
        if (item === undefined) throw new Error("unreachable");
        return toChecklistItemDto(item);
      }),
    /** 本文・完了を変える（指定した項目だけ）。 */
    update: base
      .input(
        z.object({
          id: z.string().min(1),
          body: checklistItemBody.optional(),
          done: z.boolean().optional(),
        }),
      )
      .handler(async ({ context, input }) =>
        toChecklistItemDto(
          await unwrapForOrpc(
            context.tasks.updateChecklistItem(input.id, {
              body: input.body,
              done: input.done,
            }),
            ERROR_CODES,
          ),
        ),
      ),
    delete: base
      .input(z.object({ id: z.string().min(1) }))
      .handler(async ({ context, input }) => {
        await unwrapForOrpc(
          context.tasks.deleteChecklistItem(input.id),
          ERROR_CODES,
        );
        return { id: input.id };
      }),
    /** 並べ替える。itemIds はタスクのすべての項目を新しい順に並べたもの。 */
    reorder: base
      .input(
        z.object({
          taskId: z.string().min(1),
          itemIds: z.array(z.string().min(1)).max(1000),
        }),
      )
      .handler(async ({ context, input }) =>
        (
          await unwrapForOrpc(
            context.tasks.reorderChecklistItems(input.taskId, input.itemIds),
            ERROR_CODES,
          )
        ).map(toChecklistItemDto),
      ),
  },
  links: {
    /** タスクの関連リンク（登録した順）。 */
    list: base
      .input(z.object({ taskId: z.string().min(1) }))
      .handler(async ({ context, input }) =>
        (
          await unwrapForOrpc(
            Result.pipe(
              requireTask(context, input.taskId),
              Result.andThen(() => context.tasks.listLinks(input.taskId)),
            ),
            ERROR_CODES,
          )
        ).map(toTaskLinkDto),
      ),
    /** 表示名が空なら、保存したあとに AI で付ける（#400）。 */
    create: base
      .input(storedTaskLinkInput.extend({ taskId: z.string().min(1) }))
      .handler(async ({ context, input }) => {
        const link = await unwrapForOrpc(
          Result.pipe(
            requireTask(context, input.taskId),
            Result.andThen(() =>
              context.tasks.createLink({
                taskId: input.taskId,
                url: input.url,
                label: input.label,
                description: input.description,
              }),
            ),
          ),
          ERROR_CODES,
        );
        if (link.label === null) context.onUnlabeledLink?.(link);
        return toTaskLinkDto(link);
      }),
    /** 表示名を空にして保存したら、保存したあとに AI で付ける（#400）。 */
    update: base
      .input(storedTaskLinkInput.extend({ id: z.string().min(1) }))
      .handler(async ({ context, input }) => {
        const link = await unwrapForOrpc(
          context.tasks.updateLink(input.id, {
            url: input.url,
            label: input.label,
            description: input.description,
          }),
          ERROR_CODES,
        );
        if (link.label === null) context.onUnlabeledLink?.(link);
        return toTaskLinkDto(link);
      }),
    setPinned: base
      .input(z.object({ id: z.string().min(1), pinned: z.boolean() }))
      .handler(async ({ context, input }) =>
        toTaskLinkDto(
          await unwrapForOrpc(
            context.tasks.setLinkPinned(input.id, input.pinned),
            ERROR_CODES,
          ),
        ),
      ),
    /** リンクの登録を消す（リンク先には何もしない）。 */
    delete: base
      .input(z.object({ id: z.string().min(1) }))
      .handler(async ({ context, input }) => {
        await unwrapForOrpc(context.tasks.deleteLink(input.id), ERROR_CODES);
        return { id: input.id };
      }),
    /** 関連リンクにホバー・フォーカスしたときの内容プレビューを返す（#405）。 */
    preview: base
      .input(z.object({ url: taskLinkInput.shape.url }))
      .handler(
        async ({
          context,
          input,
        }): Promise<{ ok: true; preview: LinkPreview } | { ok: false }> => {
          if (context.previewLink === undefined) return { ok: false };
          const result = await context.previewLink(input.url);
          return Result.isSuccess(result)
            ? { ok: true, preview: result.value }
            : { ok: false };
        },
      ),
    /** GitHub の PR / Issue の状態をまとめて取得する（キーは `owner/repo#number`）。 */
    githubStatuses: base
      .input(z.object({ urls: z.array(z.string().max(2000)).max(50) }))
      .handler(
        async ({
          context,
          input,
        }): Promise<Record<string, GitHubItemStatus | null>> => {
          if (context.githubStatuses === undefined || input.urls.length === 0) {
            return {};
          }
          return context.githubStatuses(input.urls);
        },
      ),
  },
  wikis: {
    /** Wiki（作った順）と、参照しているタスクの数。 */
    list: base.handler(async ({ context }) =>
      (await unwrapForOrpc(context.tasks.listWikis(), ERROR_CODES)).map(
        (wiki): WikiDto => ({
          id: wiki.id,
          name: wiki.name,
          taskCount: wiki.taskCount,
        }),
      ),
    ),
    /** Wiki の名前を変える（共有しているタスクすべてに反映される）。 */
    rename: base
      .input(z.object({ id: z.string().min(1), name: taskName }))
      .handler(async ({ context, input }) => {
        const wiki = await unwrapForOrpc(
          context.tasks.renameWiki(input.id, input.name),
          ERROR_CODES,
        );
        return { id: wiki.id, name: wiki.name };
      }),
  },
  visualization: {
    list: base.input(relationScope).handler(async ({ context, input }) => {
      const page = await visualizationWiki(context, input);
      return unwrapForOrpc(
        context.wiki.listVisualizations(page.wikiId),
        ERROR_CODES,
      );
    }),
    get: base
      .input(visualizationRevision)
      .handler(async ({ context, input }) => {
        const page = await visualizationWiki(context, input);
        return unwrapForOrpc(
          context.wiki.getVisualization(page.wikiId, input.id, input.revision),
          ERROR_CODES,
        );
      }),
    history: base
      .input(visualizationTarget)
      .handler(async ({ context, input }) => {
        const page = await visualizationWiki(context, input);
        return unwrapForOrpc(
          context.wiki.listVisualizationRevisions(page.wikiId, input.id),
          ERROR_CODES,
        );
      }),
    create: base
      .input(relationScope.extend({ data: visualizationSchema }))
      .handler(async ({ context, input }) => {
        const page = await visualizationWiki(context, input);
        return unwrapForOrpc(
          context.wiki.createVisualization(page.wikiId, input.data),
          ERROR_CODES,
        );
      }),
    update: base
      .input(
        visualizationTarget.extend({
          expectedRevision: z.number().int().positive(),
          data: visualizationSchema,
        }),
      )
      .handler(async ({ context, input }) => {
        const page = await visualizationWiki(context, input);
        return unwrapForOrpc(
          context.wiki.updateVisualization(
            page.wikiId,
            input.id,
            input.expectedRevision,
            input.data,
          ),
          ERROR_CODES,
        );
      }),
    delete: base
      .input(
        visualizationTarget.extend({
          expectedRevision: z.number().int().positive(),
        }),
      )
      .handler(async ({ context, input }) => {
        const page = await visualizationWiki(context, input);
        return unwrapForOrpc(
          context.wiki.deleteVisualization(
            page.wikiId,
            input.id,
            input.expectedRevision,
          ),
          ERROR_CODES,
        );
      }),
    previewImport: base
      .input(relationScope.extend({ bundle: visualizationBundleSchema }))
      .handler(async ({ context, input }) => {
        const page = await visualizationWiki(context, input);
        const preview = await unwrapForOrpc(
          context.wiki.previewVisualizationImport(
            page.wikiId,
            page.id,
            input.bundle,
          ),
          ERROR_CODES,
        );
        return { ...preview, digest: visualizationImportDigest(input.bundle) };
      }),
    importBundle: base
      .input(
        relationScope.extend({
          bundle: visualizationBundleSchema,
          expectedUpdatedAt: z.number().int().nonnegative(),
          digest: z.string().regex(/^[a-f0-9]{64}$/u),
        }),
      )
      .handler(async ({ context, input }) => {
        const page = await visualizationWiki(context, input);
        if (input.digest !== visualizationImportDigest(input.bundle))
          throw new ORPCError("BAD_REQUEST", {
            message: "復元内容が変わりました。もう一度プレビューしてください。",
          });
        const result = await unwrapForOrpc(
          context.wiki.importVisualizationBundle(
            page.wikiId,
            page.id,
            input.bundle,
            input.expectedUpdatedAt,
          ),
          ERROR_CODES,
        );
        return {
          ...result,
          page: toWikiPageDto(result.page, page.scope, page.wikiKind),
        };
      }),
    export: base.input(relationScope).handler(async ({ context, input }) => {
      const page = await visualizationWiki(context, input);
      return unwrapForOrpc(
        context.wiki.exportVisualizations(page.wikiId, page.body),
        ERROR_CODES,
      );
    }),
    chatNotes: base
      .input(z.object({ chatId: z.string().min(1) }))
      .handler(async ({ context, input }) => {
        const { chat } = await unwrapForOrpc(
          context.chats.getChat(input.chatId),
          ERROR_CODES,
        );
        const notes = await unwrapForOrpc(
          accessibleWikiPages(context, chat, {
            includeBoundEnvironmentWiki: true,
          }),
          ERROR_CODES,
        );
        return notes.map(({ id, title, scope }) => ({ id, title, scope }));
      }),
    saveFromChat: base
      .input(
        z.object({
          chatId: z.string().min(1),
          messageId: z.string().min(1),
          toolCallId: z.string().min(1),
          noteId: z.string().min(1),
          append: z.boolean(),
        }),
      )
      .handler(async ({ context, input }) => {
        const page = await visualizationWiki(context, input);
        const { messages } = await unwrapForOrpc(
          context.chats.getChat(input.chatId),
          ERROR_CODES,
        );
        const message = messages.find(
          (row) => row.id === input.messageId && row.role === "assistant",
        );
        const toolPart = z.object({
          type: z.literal("dynamic-tool"),
          toolCallId: z.string(),
          toolName: z.string(),
          state: z.string(),
          input: z.unknown(),
          output: z.unknown(),
        });
        const part = message?.parts
          .flatMap((part) => {
            const parsed = toolPart.safeParse(part);
            return parsed.success ? [parsed.data] : [];
          })
          .find((part) => part.toolCallId === input.toolCallId);
        const data = part === undefined ? undefined : visualizationOf(part);
        if (!data)
          throw new ORPCError("BAD_REQUEST", {
            message: "保存済みの正しい図が見つかりません。",
          });
        const resource = await unwrapForOrpc(
          context.wiki.createVisualization(
            page.wikiId,
            data,
            input.messageId + ":" + input.toolCallId,
          ),
          ERROR_CODES,
        );
        if (
          input.append &&
          !visualizationImages(page.body).some(
            (ref) => ref.id === resource.id && ref.revision === undefined,
          )
        ) {
          const body = [
            page.body,
            visualizationMarkdown(resource.data.title, resource.id),
          ]
            .filter(Boolean)
            .join("\n\n");
          if (body.length > 100_000)
            throw new ORPCError("BAD_REQUEST", {
              message: "ノート本文が長すぎます。図は保存済みです。",
            });
          await unwrapForOrpc(
            context.wiki.updatePage(
              page.id,
              { title: page.title, aliases: page.aliases, body },
              undefined,
              page.updatedAt.getTime(),
            ),
            ERROR_CODES,
          );
        }
        return resource;
      }),
  },
  relationGraph: {
    list: base.input(relationScope).handler(async ({ context, input }) => {
      const { service, notes, allowed } = await relationContext(context, input);
      return {
        notes: notes.map(({ id, title }) => ({ id, title })),
        graphs: await unwrapForOrpc(
          service.list(
            input.noteId,
            allowed,
            notes.find((note) => note.id === input.noteId)?.redirectedPageIds,
          ),
          ERROR_CODES,
        ),
      };
    }),
    get: base.input(relationTarget).handler(async ({ context, input }) => {
      const { service, allowed } = await relationContext(context, input);
      return unwrapForOrpc(service.get(input.graphId, allowed), ERROR_CODES);
    }),
    create: base
      .input(
        relationScope.extend({
          title: relationTitle,
          sources: z.array(graphSourceSchema).min(1).max(12),
        }),
      )
      .handler(async ({ context, input }) => {
        const { service, allowed } = await relationContext(context, input);
        if (!input.sources.some(({ noteId }) => noteId === input.noteId))
          throw new ORPCError("BAD_REQUEST", {
            message: "開いているノートを参照元に含めてください。",
          });
        return unwrapForOrpc(
          await service.create(input.title, input.sources, allowed),
          ERROR_CODES,
        );
      }),
    edit: base
      .input(
        relationRevision.extend({
          title: relationTitle,
          items: graphItems,
        }),
      )
      .handler(async ({ context, input }) => {
        const { service, allowed } = await relationContext(context, input);
        return unwrapForOrpc(
          service.edit(
            input.graphId,
            input.revision,
            input.title,
            input.items,
            allowed,
          ),
          ERROR_CODES,
        );
      }),
    delete: base
      .input(relationRevision.extend({ title: relationTitle }))
      .handler(async ({ context, input }) => {
        const { service, allowed } = await relationContext(context, input);
        return unwrapForOrpc(
          service.delete(input.graphId, input.title, input.revision, allowed),
          ERROR_CODES,
        );
      }),
    preview: base
      .input(
        relationRevision.extend({
          direction: z.enum(["graph", "notes"]),
        }),
      )
      .handler(async ({ context, input }) => {
        const { service, allowed } = await relationContext(context, input);
        return unwrapForOrpc(
          await service.preview(
            input.graphId,
            input.revision,
            input.direction,
            allowed,
          ),
          ERROR_CODES,
        );
      }),
    apply: base
      .input(
        relationTarget.extend({
          reviewId: z.string().uuid(),
          accepted: z.array(z.number().int().nonnegative()).min(1).max(150),
          acknowledged: z.array(z.number().int().nonnegative()).max(150),
          destinations: z
            .array(
              z.object({
                index: z.number().int().nonnegative(),
                noteId: z.string().min(1),
              }),
            )
            .max(100)
            .optional(),
        }),
      )
      .handler(async ({ context, input }) => {
        const { service, allowed } = await relationContext(context, input);
        return unwrapForOrpc(
          service.apply(
            input.graphId,
            input.reviewId,
            input.accepted,
            input.acknowledged,
            input.destinations ?? [],
            allowed,
          ),
          ERROR_CODES,
        );
      }),
  },
  wiki: {
    chats: base
      .input(wikiChatTarget)
      .handler(async ({ context, input }) =>
        (
          await unwrapForOrpc(
            context.chats.listWikiChats(input.taskId, input.pageId),
            ERROR_CODES,
          )
        ).map(toChatDto),
      ),
    /** ノート本文に引用箇所を表示するため、会話ごとに質問を返す。 */
    quoteQuestions: base
      .input(wikiChatTarget)
      .handler(async ({ context, input }) => {
        const rows = await unwrapForOrpc(
          context.chats.listWikiChats(input.taskId, input.pageId),
          ERROR_CODES,
        );
        return Promise.all(
          rows.map(async (row) => {
            const { chat, messages } = await unwrapForOrpc(
              context.chats.getChat(row.id),
              ERROR_CODES,
            );
            return {
              chat: { id: chat.id, status: chat.status },
              messages: messages
                .filter(({ role }) => role === "user")
                .map(toMessageDto),
            };
          }),
        );
      }),
    /** 削除済みのページからも保存済みの会話を読み込める。 */
    chat: base
      .input(wikiChatTarget.extend({ chatId: z.string().min(1).optional() }))
      .handler(async ({ context, input }) => {
        const rows = await unwrapForOrpc(
          context.chats.listWikiChats(input.taskId, input.pageId),
          ERROR_CODES,
        );
        const row =
          input.chatId === undefined
            ? rows[0]
            : rows.find((chat) => chat.id === input.chatId);
        if (row === undefined) return null;
        const { chat, messages } = await unwrapForOrpc(
          context.chats.getChat(row.id),
          ERROR_CODES,
        );
        return {
          chat: toLiveChatDto(context, chat),
          messages: messages.map(toMessageDto),
        };
      }),
    /**
     * このタスクでページについて質問した回答から作った Q&A（作った順。#159）。
     * Wiki を共有していても、ほかのタスクの Q&A は返さない。
     */
    qas: base.input(wikiChatTarget).handler(async ({ context, input }) =>
      (
        await unwrapForOrpc(
          context.wiki.listQas(input.taskId, input.pageId),
          ERROR_CODES,
        )
      ).map((row) => ({
        id: row.id,
        chatId: row.chatId,
        messageId: row.messageId,
        question: row.question,
        answer: row.answer,
        createdAt: row.createdAt,
      })),
    ),
    deleteQa: base
      .input(wikiChatTarget.extend({ qaId: z.string().min(1) }))
      .handler(({ context, input }) =>
        unwrapForOrpc(
          context.wiki.deleteQa(input.taskId, input.pageId, input.qaId),
          ERROR_CODES,
        ),
      ),
    /** 初回送信で会話を作る。回答は通常どおり chat.reconnect で受け取る。 */
    ask: base
      .input(
        wikiChatTarget.extend({
          message: userMessage,
          originChatId: z.string().min(1).optional(),
          agent: z.enum(AGENT_IDS).optional(),
          ...sendSettings,
        }),
      )
      .handler(async ({ context, input }) => {
        await unwrapForOrpc(requireAgent(context, input.agent), ERROR_CODES);
        const runner = await unwrapForOrpc(
          Result.pipe(
            cwdForTask(context, input.taskId),
            Result.andThen((cwd) =>
              context.chatService.sendToWikiPage({
                ...input,
                cwd,
                message: input.message as Parameters<
                  ChatService["send"]
                >[0]["message"],
              }),
            ),
          ),
          ERROR_CODES,
        );
        return { chatId: runner.chatId };
      }),
    /** ページの版（新しい順。#166）。 */
    history: base.input(wikiChatTarget).handler(async ({ context, input }) => {
      const wikiId = await unwrapForOrpc(
        wikiOfTask(context, input),
        ERROR_CODES,
      );
      return (
        await unwrapForOrpc(
          context.wikiHistory.listPageVersions(input.pageId),
          ERROR_CODES,
        )
      )
        .filter((row) => row.wikiId === wikiId)
        .map(toWikiVersionDto);
    }),
    /** 版の中身（差分の表示に使う）。 */
    version: base
      .input(wikiTarget.extend({ seq: z.number().int() }))
      .handler(async ({ context, input }) => {
        const row = await unwrapForOrpc(
          Result.pipe(
            context.wikiHistory.getVersion(input.seq),
            Result.andThen((row) =>
              inWiki(context, input, row, () => new WikiVersionNotFoundError()),
            ),
          ),
          ERROR_CODES,
        );
        return {
          ...toWikiVersionDto(row),
          aliases: row.aliases,
          body: await unwrapForOrpc(
            context.wiki.pinVisualizationBody(
              row.wikiId,
              row.body,
              row.visualizationSeq,
            ),
            ERROR_CODES,
          ),
        };
      }),
    /** 版の内容でページを復元する（削除したページも戻す）。 */
    restoreVersion: base
      .input(wikiTarget.extend({ seq: z.number().int() }))
      .handler(async ({ context, input }) => {
        const row = await unwrapForOrpc(
          Result.pipe(
            context.wikiHistory.getVersion(input.seq),
            Result.andThen((row) =>
              inWiki(context, input, row, () => new WikiVersionNotFoundError()),
            ),
            Result.andThen(() => context.wikiHistory.restoreVersion(input.seq)),
          ),
          ERROR_CODES,
        );
        return { pageId: row.pageId };
      }),
    /** 削除したページ（新しく消した順）。 */
    deletedPages: base.input(wikiTarget).handler(async ({ context, input }) =>
      (
        await unwrapForOrpc(
          Result.pipe(
            wikiOfTask(context, input),
            Result.andThen((wikiId) =>
              context.wikiHistory.listDeletedPages(wikiId),
            ),
          ),
          ERROR_CODES,
        )
      ).map(toWikiVersionDto),
    ),
    /** 元に戻せる・やり直せる変更。 */
    undoState: base.input(wikiTarget).handler(async ({ context, input }) => {
      const state = await unwrapForOrpc(
        Result.pipe(
          wikiOfTask(context, input),
          Result.andThen((wikiId) => context.wikiHistory.undoState(wikiId)),
        ),
        ERROR_CODES,
      );
      return {
        undo: state.undo === undefined ? null : toWikiBatchDto(state.undo),
        redo: state.redo === undefined ? null : toWikiBatchDto(state.redo),
      };
    }),
    /** 直前の変更を元に戻す（redo なら、戻した変更をやり直す）。 */
    undo: base
      .input(
        wikiTarget.extend({
          redo: z.boolean().default(false),
        }),
      )
      .handler(async ({ context, input }) =>
        toWikiBatchDto(
          await unwrapForOrpc(
            Result.pipe(
              wikiOfTask(context, input),
              Result.andThen((wikiId) =>
                context.wikiHistory.undo(wikiId, input.redo),
              ),
            ),
            ERROR_CODES,
          ),
        ),
      ),
    /** 回答で Claude が Wiki に加えた変更と、元に戻したか（無ければ null）。 */
    answerChanges: base
      .input(z.object({ messageId: z.string().min(1) }))
      .handler(async ({ context, input }) => {
        const changes = await unwrapForOrpc(
          context.wikiHistory.answerChanges(input.messageId),
          ERROR_CODES,
        );
        return changes === undefined
          ? null
          : { batch: toWikiBatchDto(changes.batch), undone: changes.undone };
      }),
    /** 回答で Claude が Wiki に加えた変更をまとめて元に戻す（redo ならやり直す）。 */
    undoAnswer: base
      .input(
        z.object({
          messageId: z.string().min(1),
          redo: z.boolean().default(false),
        }),
      )
      .handler(async ({ context, input }) =>
        toWikiBatchDto(
          await unwrapForOrpc(
            context.wikiHistory.undoAnswer(input.messageId, input.redo),
            ERROR_CODES,
          ),
        ),
      ),
    /** チェックポイント（新しい順）。 */
    checkpoints: base.input(wikiTarget).handler(async ({ context, input }) =>
      (
        await unwrapForOrpc(
          Result.pipe(
            wikiOfTask(context, input),
            Result.andThen((wikiId) =>
              context.wikiHistory.listCheckpoints(wikiId),
            ),
          ),
          ERROR_CODES,
        )
      ).map(toCheckpointDto),
    ),
    /** 今の Wiki 全体の状態に名前を付けて残す。 */
    createCheckpoint: base
      .input(
        wikiTarget.extend({
          name: z.string().trim().min(1).max(100),
        }),
      )
      .handler(async ({ context, input }) =>
        toCheckpointDto(
          await unwrapForOrpc(
            Result.pipe(
              wikiOfTask(context, input),
              Result.andThen((wikiId) =>
                context.wikiHistory.createCheckpoint({
                  wikiId,
                  name: input.name,
                }),
              ),
            ),
            ERROR_CODES,
          ),
        ),
      ),
    /** Wiki 全体をチェックポイントの時点に戻す。変えたページの数を返す。 */
    restoreCheckpoint: base
      .input(wikiTarget.extend({ id: z.string().min(1) }))
      .handler(async ({ context, input }) => {
        const checkpoints = await unwrapForOrpc(
          Result.pipe(
            wikiOfTask(context, input),
            Result.andThen((wikiId) =>
              context.wikiHistory.listCheckpoints(wikiId),
            ),
          ),
          ERROR_CODES,
        );
        if (!checkpoints.some((checkpoint) => checkpoint.id === input.id)) {
          await unwrapForOrpc(
            Result.fail(new WikiCheckpointNotFoundError()),
            ERROR_CODES,
          );
        }
        return {
          changed: await unwrapForOrpc(
            context.wikiHistory.restoreCheckpoint(input.id),
            ERROR_CODES,
          ),
        };
      }),
    /** タスクが参照する Wiki のページ（タイトル順）。 */
    list: base.input(wikiTarget).handler(async ({ context, input }) => {
      const { pages, wikiKind } = await unwrapForOrpc(
        Result.pipe(
          context.tasks.getTask(input.taskId),
          // Wiki を使わない環境のタスクには、ページが無いものとして返す（#232）
          Result.andThen((task) => {
            const wikiId = wikiIdOf(task, input.environmentWiki);
            const wikiKind: WikiKind =
              !input.environmentWiki && usesTaskWiki(task)
                ? "task"
                : "environment";
            return wikiId === null
              ? Result.succeed({ pages: [] as WikiPageRow[], wikiKind })
              : Result.pipe(
                  context.wiki.listPages(wikiId),
                  Result.map((pages) => ({ pages, wikiKind })),
                );
          }),
        ),
        ERROR_CODES,
      );
      return pages.map((row) => toWikiPageDto(row, "wiki", wikiKind));
    }),
    /**
     * タスク限定ノートの一覧（タイトル順。#447）。タスク概要の「このタスクのノート」に出す。
     * 別のタスクのタスク限定ノート・スレッド限定ノート・Wiki のノートは含めない。
     */
    taskPages: base
      .input(z.object({ taskId: z.string().min(1) }))
      .handler(async ({ context, input }) =>
        (
          await unwrapForOrpc(
            Result.pipe(
              context.tasks.getTask(input.taskId),
              Result.andThen(() =>
                context.wiki.listTaskScopePages(input.taskId),
              ),
            ),
            ERROR_CODES,
          )
        ).map((row) => toWikiPageDto(row, "task")),
      ),
    /**
     * 会話から参照できるノート一覧（スレッド限定 → タスク限定 → タスク限定 Wiki / 環境の Wiki の優先順。#407、#550）。
     * 回答本文の用語リンク照合に使う。
     */
    chatPages: base
      .input(
        z.object({
          chatId: z.string().min(1),
          environmentWiki: z.boolean().optional(),
        }),
      )
      .handler(async ({ context, input }) =>
        (
          await unwrapForOrpc(
            Result.pipe(
              context.chats.getChat(input.chatId),
              Result.andThen(({ chat }) => {
                // ノートにひも付く会話は、別の画面で開き直してもそのノートの Wiki を使う。
                // ノート本文の用語照合（noteTermPages）の明示的な範囲とは別。
                if (chat.taskId === null || chat.wikiPageId === null)
                  return accessibleWikiPages(context, chat, input);
                return Result.pipe(
                  context.tasks.getTask(chat.taskId),
                  Result.andThen((task) => {
                    const bound = context.wiki.getPage(
                      chat.wikiPageId as string,
                    );
                    return accessibleWikiPages(context, chat, {
                      ...input,
                      environmentWiki: Result.isSuccess(bound)
                        ? bound.value.wikiId === task.wikiId
                        : input.environmentWiki,
                      includeBoundEnvironmentWiki: true,
                    });
                  }),
                );
              }),
            ),
            ERROR_CODES,
          )
        ).map((row) => toWikiPageDto(row, row.scope, row.wikiKind)),
      ),
    /** ノート本文の用語照合に使う。所属外の限定ノートは含めない。 */
    noteTermPages: base
      .input(
        z.object({
          taskId: z.string().min(1).nullable(),
          sourceChatId: z.string().min(1).optional(),
          environmentWiki: z.boolean().optional(),
        }),
      )
      .handler(async ({ context, input }) =>
        (await noteTermRows(context, input)).map((row) =>
          toWikiPageDto(row, row.scope, row.wikiKind),
        ),
      ),
    /** 実際のノートリンクを表示するため、参照元の範囲ごとに照合する（#1021）。 */
    backlinks: base
      .input(
        z.object({
          pageId: z.string().min(1),
          taskId: z.string().min(1).nullable(),
          sourceChatId: z.string().min(1).optional(),
          environmentWiki: z.boolean().optional(),
        }),
      )
      .handler(async ({ context, input }) => {
        if (input.taskId === null && input.sourceChatId !== undefined) {
          const source = context.chats.getChat(input.sourceChatId);
          if (Result.isFailure(source) || source.value.chat.taskId !== null) {
            throw new ORPCError("NOT_FOUND", {
              message: "この範囲からノートを開けません。",
            });
          }
        }
        const selected = await noteTermRows(context, input);
        if (!selected.some((page) => page.id === input.pageId)) {
          throw new ORPCError("NOT_FOUND", {
            message: "この範囲からノートを開けません。",
          });
        }
        // 環境 Wiki を単独で開いていても、元のタスクが両方の Wiki を参照する
        // 場合は、その Wiki の参照元も調べる。所属限定ノートは同じ文脈だけ。
        const normal = input.environmentWiki
          ? await noteTermRows(context, { ...input, environmentWiki: false })
          : selected;
        const sourcesById = new Map(
          [...selected, ...normal].map((page) => [page.id, page]),
        );
        const sources = [...sourcesById.values()];
        const env = sources.some((page) => page.wikiKind === "environment")
          ? await noteTermRows(context, { ...input, environmentWiki: true })
          : selected;
        return noteBacklinks(input.pageId, sources, (source) => {
          const page = sourcesById.get(source.id);
          return page?.wikiKind === "environment"
            ? env
            : source.scope === "wiki"
              ? normal
              : selected;
        });
      }),
    mergeCandidates: base
      .input(z.object({ sourceId: z.string().min(1) }))
      .handler(async ({ context, input }) =>
        (
          await unwrapForOrpc(
            context.wiki.mergeCandidates(input.sourceId),
            ERROR_CODES,
          )
        ).map((row) => toWikiPageDto(row)),
      ),
    mergedSources: base
      .input(z.object({ pageId: z.string().min(1) }))
      .handler(async ({ context, input }) =>
        unwrapForOrpc(context.wiki.mergedSources(input.pageId), ERROR_CODES),
      ),
    mergedSourceHistory: base
      .input(
        z.object({ pageId: z.string().min(1), sourceId: z.string().min(1) }),
      )
      .handler(async ({ context, input }) => {
        const sources = await unwrapForOrpc(
          context.wiki.mergedSources(input.pageId),
          ERROR_CODES,
        );
        if (!sources.some((source) => source.id === input.sourceId))
          throw new ORPCError("NOT_FOUND", {
            message: "マージ元が見つかりません。",
          });
        return (
          await unwrapForOrpc(
            context.wikiHistory.listPageVersions(input.sourceId),
            ERROR_CODES,
          )
        ).map((row) => ({
          ...toWikiVersionDto(row),
          body: row.body,
          aliases: row.aliases,
        }));
      }),
    mergePreview: base
      .input(
        z.object({ sourceId: z.string().min(1), targetId: z.string().min(1) }),
      )
      .handler(async ({ context, input }) => {
        const plan = await unwrapForOrpc(
          context.wiki.mergePreview(input.sourceId, input.targetId),
          ERROR_CODES,
        );
        return {
          source: toWikiPageDto(plan.source),
          target: toWikiPageDto(plan.target),
          aliases: plan.aliases,
          conflicts: plan.conflicts,
          body: plan.body,
          graphCount: plan.graphCount,
          canSuggest: context.suggestNoteMerge !== undefined,
        };
      }),
    suggestMerge: base
      .input(
        z.object({
          sourceId: z.string().min(1),
          targetId: z.string().min(1),
          sourceUpdatedAt: z.number().int(),
          targetUpdatedAt: z.number().int(),
        }),
      )
      .handler(async ({ context, input }) => {
        if (!context.suggestNoteMerge)
          throw new ORPCError("SERVICE_UNAVAILABLE", {
            message: "AIによる本文整理を利用できません。",
          });
        const plan = await unwrapForOrpc(
          context.wiki.mergePreview(input.sourceId, input.targetId),
          ERROR_CODES,
        );
        if (
          plan.source.updatedAt.getTime() !== input.sourceUpdatedAt ||
          plan.target.updatedAt.getTime() !== input.targetUpdatedAt
        )
          throw new ORPCError("CONFLICT", {
            message: "ノートが更新されました。プレビューし直してください。",
          });
        const body = await context.suggestNoteMerge(
          JSON.stringify({
            source: { title: plan.source.title, body: plan.source.body },
            target: { title: plan.target.title, body: plan.target.body },
          }),
        );
        if (!body.trim() || body.length > 100_000)
          throw new ORPCError("BAD_REQUEST", {
            message: "本文案を作成できませんでした。",
          });
        return { body };
      }),
    merge: base
      .input(
        z.object({
          sourceId: z.string().min(1),
          targetId: z.string().min(1),
          sourceUpdatedAt: z.number().int(),
          targetUpdatedAt: z.number().int(),
          body: z.string().max(100_000),
        }),
      )
      .handler(async ({ context, input }) => {
        const row = await unwrapForOrpc(
          context.wiki.mergePages(input),
          ERROR_CODES,
        );
        return toWikiPageDto(
          await unwrapForOrpc(
            context.wiki.getPageWithScope(row.id),
            ERROR_CODES,
          ),
        );
      }),
    /** 同一Wikiに限定した履歴。スコープ限定ノートも対象。 */
    pageUndoState: base
      .input(z.object({ pageId: z.string().min(1) }))
      .handler(async ({ context, input }) => {
        const row = await unwrapForOrpc(
          context.wiki.getPage(input.pageId),
          ERROR_CODES,
        );
        const state = await unwrapForOrpc(
          context.wikiHistory.undoState(row.wikiId),
          ERROR_CODES,
        );
        return {
          undo: state.undo === undefined ? null : toWikiBatchDto(state.undo),
          redo: state.redo === undefined ? null : toWikiBatchDto(state.redo),
        };
      }),
    pageUndo: base
      .input(
        z.object({
          pageId: z.string().min(1),
          batchId: z.string().min(1),
          redo: z.boolean(),
        }),
      )
      .handler(async ({ context, input }) => {
        const row = await unwrapForOrpc(
          context.wiki.getPage(input.pageId),
          ERROR_CODES,
        );
        const state = await unwrapForOrpc(
          context.wikiHistory.undoState(row.wikiId),
          ERROR_CODES,
        );
        const batch = input.redo ? state.redo : state.undo;
        if (
          batch?.batchId !== input.batchId ||
          !batch.pages.some((page) => page.mergedIntoPageId === row.id)
        )
          throw new ORPCError("CONFLICT", {
            message:
              "ノートの変更履歴が更新されました。再読み込みしてください。",
          });
        return toWikiBatchDto(
          await unwrapForOrpc(
            context.wikiHistory.undo(row.wikiId, input.redo, input.batchId),
            ERROR_CODES,
          ),
        );
      }),
    get: base
      .input(z.object({ id: z.string().min(1) }))
      .handler(async ({ context, input }) =>
        toWikiPageDto(
          await unwrapForOrpc(
            context.wiki.getPageWithScope(input.id),
            ERROR_CODES,
          ),
        ),
      ),
    /** 会話の所属から保存先を決め、共有 Wiki には書き込まない（#968）。 */
    createScoped: base
      .input(wikiPageInput.extend({ chatId: z.string().min(1) }))
      .handler(async ({ context, input }) => {
        const { chat } = await unwrapForOrpc(
          context.chats.getChat(input.chatId),
          ERROR_CODES,
        );
        const wikiId = await unwrapForOrpc(
          chat.taskId === null
            ? context.wiki.ensureThreadScopeWiki(chat.groupId)
            : context.wiki.ensureTaskScopeWiki(chat.taskId),
          ERROR_CODES,
        );
        const page = await unwrapForOrpc(
          context.wiki.createPage({
            wikiId,
            title: input.title,
            aliases: input.aliases,
            body: input.body,
          }),
          ERROR_CODES,
        );
        return toWikiPageDto(page, chat.taskId === null ? "thread" : "task");
      }),
    create: base
      .input(wikiPageInput.extend(wikiTarget.shape))
      .handler(async ({ context, input }) =>
        toWikiPageDto(
          await unwrapForOrpc(
            Result.pipe(
              wikiOfTask(context, input),
              Result.andThen((wikiId) =>
                context.wiki.createPage({
                  wikiId,
                  title: input.title,
                  aliases: input.aliases,
                  body: input.body,
                }),
              ),
            ),
            ERROR_CODES,
          ),
        ),
      ),
    /**
     * 回答の中で選んだ語句のページを AI に書かせて保存する。
     * 同じ名前のページがすでにあれば作らずに返す（created: false）。
     * target で作成先（スレッド限定・タスク限定・Wiki）を選べる（#407）。
     */
    generate: base
      .input(
        z.object({
          chatId: z.string().min(1),
          messageId: z.string().min(1),
          selection: noteSelection,
          term: z.string().trim().min(1).max(MAX_PAGE_TERM_LENGTH),
          target: z.enum(NOTE_TARGETS).optional(),
        }),
      )
      .handler(async ({ context, input }) => {
        const { page, created, scope } = await unwrapForOrpc(
          context.generateWikiPage(input),
          ERROR_CODES,
        );
        return { page: toWikiPageDto(page, scope), created };
      }),
    /**
     * Wiki ページの本文で選んだ語句のページを AI に書かせて保存する。
     * 同じ名前のページがすでにあれば作らずに返す（created: false）。
     */
    generateFromPage: base
      .input(
        z.union([
          wikiChatTarget.extend({
            sourceChatId: z.string().min(1).optional(),
            target: z.enum(["task", "wiki"]).optional(),
            selection: noteSelection,
            term: z.string().trim().min(1).max(MAX_PAGE_TERM_LENGTH),
            /** ページの Q&A の中で選んだときの Q&A（#205）。その Q&A を資料にする。 */
            qaId: z.string().min(1).optional(),
          }),
          /**
           * スレッド限定ノートの本文で選んだ語句（#556）。chatId はノートを開いたスレッドの会話。
           * 作ったノートは、同じスレッドのスレッド限定ノートにする。
           */
          z.object({
            chatId: z.string().min(1),
            pageId: z.string().min(1),
            selection: noteSelection,
            term: z.string().trim().min(1).max(MAX_PAGE_TERM_LENGTH),
          }),
        ]),
      )
      .handler(async ({ context, input }) => {
        const { page, created, scope } = await unwrapForOrpc(
          context.generateWikiPage(input),
          ERROR_CODES,
        );
        return { page: toWikiPageDto(page, scope), created };
      }),
    update: base
      .input(
        wikiPageInput.extend({
          id: z.string().min(1),
          expectedUpdatedAt: z.number().int().optional(),
        }),
      )
      .handler(async ({ context, input }) => {
        await unwrapForOrpc(
          context.wiki.updatePage(
            input.id,
            {
              title: input.title,
              aliases: input.aliases,
              body: input.body,
            },
            undefined,
            input.expectedUpdatedAt,
          ),
          ERROR_CODES,
        );
        return toWikiPageDto(
          await unwrapForOrpc(
            context.wiki.getPageWithScope(input.id),
            ERROR_CODES,
          ),
        );
      }),
    /** ページを消す。過去の回答の本文はそのまま読める。 */
    delete: base
      .input(z.object({ id: z.string().min(1) }))
      .handler(async ({ context, input }) => {
        await unwrapForOrpc(context.wiki.deletePage(input.id), ERROR_CODES);
        return { id: input.id };
      }),
  },
  chats: {
    list: base.handler(async ({ context }) => {
      const rows = await unwrapForOrpc(context.chats.listChats(), ERROR_CODES);
      // 左ペインのキャッシュの印（#515）。メッセージの本文は読まない
      const activeCaches = activePromptCaches(context.chats, rows, Date.now());
      return rows.map((row): ChatDto => {
        const cache = activeCaches.get(row.id);
        const chat = toLiveChatDto(context, row);
        if (row.routineId !== null) chat.routineId = row.routineId;
        return cache === undefined
          ? chat
          : {
              ...chat,
              promptCacheExpiresAt: cache.expiresAt,
              promptCacheTtlSeconds: cache.ttlSeconds,
              ...(cache.source === undefined
                ? {}
                : { promptCacheSource: cache.source }),
            };
      });
    }),
    get: base
      .input(chatId.extend({ includeWikiUsage: z.boolean().optional() }))
      .handler(async ({ context, input }) => {
        let { chat, messages } = await unwrapForOrpc(
          context.chats.getChat(input.id),
          ERROR_CODES,
        );
        const recovery = context.chatService.recoverCodexAnchors(
          chat,
          messages,
        );
        if (recovery !== undefined) {
          await recovery;
          ({ chat, messages } = await unwrapForOrpc(
            context.chats.getChat(input.id),
            ERROR_CODES,
          ));
        }
        const result: {
          chat: ChatDto;
          messages: MessageDto[];
          wikiUsage?: SessionWikiNote[];
        } = {
          chat: toChatDto(chat),
          messages: messages.map(toMessageDto),
        };
        if (!input.includeWikiUsage) return result;
        const usage = wikiUsesOf(result.messages as ChatUIMessage[]);
        const pages =
          usage.size === 0
            ? []
            : await unwrapForOrpc(
                accessibleWikiPages(context, chat, {
                  pageIds: [...usage.keys()],
                  includeBoundEnvironmentWiki: true,
                }),
                ERROR_CODES,
              );
        const byId = new Map(pages.map((page) => [page.id, page.title]));
        const wikiUsage = [...usage].flatMap(([id, kinds]) => {
          const title = byId.get(id);
          return title === undefined ? [] : [{ id, title, kinds: [...kinds] }];
        });
        return { ...result, wikiUsage };
      }),
    /**
     * スレッド（会話）の推奨アクション（#457）。やりとりかタスク情報が前に作ったときから変わっていれば、
     * 裏で作り直しを始めて generating: true を返す（作り終えるまでは前の候補を返す）。
     */
    recommendations: base
      .input(chatId)
      .handler(async ({ context, input }) =>
        context.chatRecommendations === undefined
          ? { actions: [], generating: false }
          : await unwrapForOrpc(
              context.chatRecommendations.get(input.id),
              ERROR_CODES,
            ),
      ),
    moveSuggestions: base
      .input(chatId)
      .handler(async ({ context, input }) =>
        context.chatRecommendations === undefined
          ? []
          : unwrapForOrpc(
              context.chatRecommendations.moveSuggestions(input.id),
              ERROR_CODES,
            ),
      ),
    clarificationQuestions: base
      .input(chatId.extend({ answerId: z.string().min(1) }))
      .handler(async ({ context, input }) => {
        if (context.clarificationQuestions === undefined) return [];
        const { chat, messages } = await unwrapForOrpc(
          context.chats.getChat(input.id),
          ERROR_CODES,
        );
        const queued = await unwrapForOrpc(
          context.queue.list(chat.id),
          ERROR_CODES,
        );
        if (queued.length > 0) return [];
        const questions = await context.clarificationQuestions(
          chat,
          messages,
          input.answerId,
        );
        context.replyInbox?.register(chat.id, input.answerId, questions);
        return questions;
      }),
    /**
     * スレッドの推奨アクションの候補を実行したことを記録する（#508）。id は送り先の会話。
     */
    recordRecommendationRun: base
      .input(chatId.extend({ actionId: z.string().min(1) }))
      .handler(({ context, input }) => {
        context.chatRecommendations?.recordRun(input.actionId, input.id);
        return { ok: true as const };
      }),
    /** この会話からサイドチャットに送った候補のターン単位の実行状態。 */
    sideRecommendationRuns: base
      .input(chatId.extend({ actionIds: z.array(z.string().min(1)).max(32) }))
      .handler(async ({ context, input }) => {
        if (
          context.chatRecommendations === undefined ||
          input.actionIds.length === 0
        )
          return [];
        const entries = await unwrapForOrpc(
          context.chatRecommendations.listHistory(input.id),
          ERROR_CODES,
        );
        return [...new Set(input.actionIds)].flatMap((actionId) => {
          const run = latestSideRecommendationRun(
            context.chats,
            entries,
            input.id,
            actionId,
          );
          return run === undefined ? [] : [run];
        });
      }),
    latestSideChatReceipt: base
      .input(chatId)
      .handler(({ context, input }) =>
        unwrapForOrpc(
          context.chats.latestSideChatReceipt(input.id),
          ERROR_CODES,
        ),
      ),
    retrySideSummary: base
      .input(chatId.extend({ messageId: z.string().min(1) }))
      .handler(async ({ context, input }) => {
        const accepted = await unwrapForOrpc(
          context.chatService.retrySideSummary(input.id, input.messageId),
          ERROR_CODES,
        );
        if (!accepted)
          throw new ORPCError("CONFLICT", {
            message: "元の回答がないか、すでに再作成されています。",
          });
        return { ok: true as const };
      }),
    setSideChatReceiptIncluded: base
      .input(
        chatId.extend({
          messageId: z.string().min(1),
          includeInContext: z.boolean(),
        }),
      )
      .handler(async ({ context, input }) => {
        const saved = await unwrapForOrpc(
          context.chats.setSideChatReceiptIncluded(
            input.id,
            input.messageId,
            input.includeInContext,
          ),
          ERROR_CODES,
        );
        if (!saved) throw new ORPCError("NOT_FOUND");
        return { ok: true as const };
      }),
    /** スレッドの推奨アクション履歴（生成時のモデル ID・プロンプトバージョンを含む。#508・#612）。 */
    recommendationHistory: base
      .input(chatId)
      .handler(async ({ context, input }) => {
        if (context.chatRecommendations === undefined) return [];
        const entries = await unwrapForOrpc(
          context.chatRecommendations.listHistory(input.id),
          ERROR_CODES,
        );
        return entries.map((entry) => ({
          id: entry.id,
          kind: entry.kind,
          taskId: entry.taskId,
          chatId: entry.chatId,
          basis: entry.basis,
          actions: entry.actions,
          model: entry.model,
          promptVersion: entry.promptVersion,
          generatedAt: entry.generatedAt.toISOString(),
          runs: Object.fromEntries(
            Object.entries(entry.runs).map(([actionId, items]) => [
              actionId,
              items.map((item) => ({
                chatId: item.chatId,
                executedAt: item.executedAt.toISOString(),
              })),
            ]),
          ),
        }));
      }),
    /** 会話の回答の要約（メッセージ id → 要約）。回答のあとに作られるので取り直して使う。 */
    /** 同じスレッドの会話（作った順）。分岐のマージの取り込み先を選ぶのに使う（#481）。 */
    group: base.input(chatId).handler(async ({ context, input }) => {
      const { chat } = await unwrapForOrpc(
        context.chats.getChat(input.id),
        ERROR_CODES,
      );
      return (
        await unwrapForOrpc(context.chats.listGroup(chat.groupId), ERROR_CODES)
      ).map((row) => toLiveChatDto(context, row));
    }),
    /** 会話の中の分岐点と、そこから分岐した同じスレッドの会話（#235）。 */
    forkPoints: base
      .input(chatId)
      .handler(async ({ context, input }) =>
        unwrapForOrpc(context.chats.listForkPoints(input.id), ERROR_CODES),
      ),
    /** スレッド全体の分岐点と元の質問の短い抜粋（#644。分岐・経路グラフで使う）。 */
    groupForkPoints: base.input(chatId).handler(async ({ context, input }) => {
      const { chat } = await unwrapForOrpc(
        context.chats.getChat(input.id),
        ERROR_CODES,
      );
      return unwrapForOrpc(
        context.chats.listGroupForkPoints(chat.groupId),
        ERROR_CODES,
      );
    }),
    /**
     * 会話のプレビュー（#383。「既存のスレッドを追加」で出す）。URL 以外の本文がある最初の質問と、
     * 最近の回答（保存済みの要約、無ければ抜粋）。
     */
    preview: base.input(chatId).handler(async ({ context, input }) => {
      const { chat, messages } = await unwrapForOrpc(
        context.chats.getChat(input.id),
        ERROR_CODES,
      );
      return { title: chat.title, ...threadPreviewOf(chat.title, messages) };
    }),
    summaries: base.input(chatId).handler(async ({ context, input }) => {
      const outcomes = await unwrapForOrpc(
        context.chats.listMessageSummaryOutcomes(input.id),
        ERROR_CODES,
      );
      return Object.fromEntries(
        Object.entries(outcomes).flatMap(([id, { summary }]) =>
          summary === undefined ? [] : [[id, summary]],
        ),
      ) as Record<string, string>;
    }),
    summaryOutcomes: base
      .input(chatId)
      .handler(async ({ context, input }) =>
        unwrapForOrpc(
          context.chats.listMessageSummaryOutcomes(input.id),
          ERROR_CODES,
        ),
      ),
    create: base
      .input(
        z.object({
          taskId: z.string().min(1).nullable().optional(),
          environmentId: z.string().min(1).nullable().optional(),
          /** 会話に使う AI（#265）。省くと Claude Code。 */
          agent: z.enum(AGENT_IDS).optional(),
          model: z.string().min(1).optional(),
          effort: z.string().min(1).nullable().optional(),
          fastMode: z.boolean().optional(),
        }),
      )
      .handler(async ({ context, input }) =>
        toChatDto(
          await unwrapForOrpc(
            Result.pipe(
              requireAgent(context, input.agent),
              Result.andThen(() => requireTask(context, input.taskId)),
              Result.andThen(() =>
                workspaceForNewThread(
                  context,
                  input.taskId,
                  input.environmentId,
                ),
              ),
              Result.andThen((workspace) =>
                context.chats.createChat({
                  ...workspace,
                  taskId: input.taskId ?? null,
                  model: input.model,
                  effort: input.effort,
                  ...(input.fastMode === undefined
                    ? {}
                    : {
                        fastMode: initialFastMode(
                          context,
                          input.agent,
                          input.model,
                          input.fastMode,
                        ),
                      }),
                  ...(input.agent === undefined ? {} : { agent: input.agent }),
                }),
              ),
            ),
            ERROR_CODES,
          ),
        ),
      ),
    /**
     * タスクに会話を作って最初の質問を送る（#371）。作業ディレクトリは chats.create と同じ決め方。
     * 回答は、通常どおり chat.reconnect で受け取る。送信を始められなければ会話は残らない。
     */
    start: base
      .input(
        z.object({
          taskId: z.string().min(1),
          chatId: z.string().uuid(),
          /** 会話に使う AI（#265）。省くと Claude Code。 */
          agent: z.enum(AGENT_IDS).optional(),
          message: userMessage,
          ...sendSettings,
        }),
      )
      .handler(async ({ context, input }) => {
        const runner = await unwrapForOrpc(
          Result.pipe(
            requireAgent(context, input.agent),
            Result.andThen(() => requireTask(context, input.taskId)),
            Result.andThen(() => cwdForTask(context, input.taskId)),
            Result.andThen((cwd) =>
              context.chatService.startInTask({
                chatId: input.chatId,
                taskId: input.taskId,
                agent: input.agent,
                cwd,
                message: input.message as Parameters<
                  ChatService["send"]
                >[0]["message"],
                model: input.model,
                effort: input.effort,
                fastMode: input.fastMode,
              }),
            ),
          ),
          ERROR_CODES,
        );
        return { chatId: runner.chatId };
      }),
    teleport: base
      .input(
        z.object({
          environmentId: z.string().min(1),
          session: z.string().trim().min(1).max(512),
          question: z.string().trim().min(1).max(100000),
        }),
      )
      .handler(async ({ context, input }) => {
        const teleport = cloudSessionId(input.session);
        if (!teleport)
          throw new ORPCError("BAD_REQUEST", {
            message:
              "Claude Code のクラウドセッション URL または ID を入力してください。",
          });
        const environment = await unwrapForOrpc(
          context.environments.getEnvironment(input.environmentId),
          ERROR_CODES,
        );
        const cwd = environment.directories[0];
        if (!cwd)
          throw new ORPCError("BAD_REQUEST", {
            message: "環境に Git リポジトリのディレクトリを設定してください。",
          });
        if (!context.prepareTeleportCheckout)
          throw new ORPCError("BAD_REQUEST", {
            message: "この環境ではクラウドセッションを取り込めません。",
          });
        const prepared = await context.prepareTeleportCheckout(cwd);
        if (Result.isFailure(prepared))
          throw new ORPCError("BAD_REQUEST", {
            message: prepared.error.message,
          });
        const runner = await unwrapForOrpc(
          context.chatService.startTeleport({
            chatId: crypto.randomUUID(),
            questionId: crypto.randomUUID(),
            environmentId: input.environmentId,
            cwd: prepared.value,
            teleport,
            question: input.question,
          }),
          ERROR_CODES,
        );
        return { chatId: runner.chatId };
      }),
    /** 送信の合間に会話に使う AI を変える（#679）。 */
    setAgent: base
      .input(
        chatId.extend({
          agent: z.enum(AGENT_IDS),
          model: z.string().min(1),
          effort: z.string().min(1).nullable(),
          fastMode: z.boolean().optional(),
        }),
      )
      .handler(async ({ context, input }) => {
        await unwrapForOrpc(requireAgent(context, input.agent), ERROR_CODES);
        const current = await unwrapForOrpc(
          context.chats.getChatRow(input.id),
          ERROR_CODES,
        );
        if (current.managesTaskId !== null) {
          throw new ORPCError("BAD_REQUEST", {
            message: "タスク管理スレッドでは、設定した既定の AI を使います。",
          });
        }
        const pending = await unwrapForOrpc(
          context.queue.list(input.id),
          ERROR_CODES,
        );
        if (
          pending.length > 0 ||
          context.chatService.isAutomaticallyCompacting(input.id)
        ) {
          throw new ORPCError("CONFLICT", {
            message:
              "処理中または予約したメッセージがある間は AI を切り替えられません。",
          });
        }
        const changed = await unwrapForOrpc(
          context.chats.switchAgent(input.id, {
            agent: input.agent,
            model: input.model,
            effort: input.effort,
            ...(input.fastMode === undefined
              ? {}
              : {
                  fastMode: initialFastMode(
                    context,
                    input.agent,
                    input.model,
                    input.fastMode,
                  ),
                }),
          }),
          ERROR_CODES,
        );
        if (changed === undefined) {
          throw new ORPCError("CONFLICT", {
            message: "生成中は AI を切り替えられません。",
          });
        }
        context.autoCompaction?.refresh(input.id);
        return toLiveChatDto(context, changed);
      }),
    setAutoCompaction: base
      .input(chatId.extend({ enabled: z.boolean() }))
      .handler(async ({ context, input }) => {
        const loaded = context.chats.getChatRow(input.id);
        if (Result.isFailure(loaded))
          throw toOrpcError(loaded.error, ERROR_CODES);
        if (loaded.value.agent === "codex") {
          throw new ORPCError("BAD_REQUEST", {
            message:
              "自動コンパクションは Claude Code、Codex、GitHub Copilot の会話で利用できます。",
          });
        }
        const saved = await unwrapForOrpc(
          context.chats.updateChat(input.id, { autoCompact: input.enabled }),
          ERROR_CODES,
        );
        if (input.enabled !== loaded.value.autoCompact) {
          context.autoCompaction?.refresh(input.id, input.enabled);
        }
        return toLiveChatDto(context, saved);
      }),
    /**
     * スレッドのディレクトリ（#509）。作業ディレクトリと、未所属のときに渡す追加のディレクトリ、
     * それぞれがいまあるか、作業ディレクトリを変えられるか。
     */
    directories: base.input(chatId).handler(async ({ context, input }) => {
      const { chat, messages } = await unwrapForOrpc(
        context.chats.getChat(input.id),
        ERROR_CODES,
      );
      const locked = cwdLockedOf(chat, messages.length);
      return {
        cwd: { path: chat.cwd, exists: isDirectoryOnDisk(chat.cwd) },
        additionalDirectories: chat.additionalDirectories.map((path) => ({
          path,
          exists: isDirectoryOnDisk(path),
        })),
        cwdLockedReason: locked ? CWD_LOCKED_REASON : null,
      };
    }),
    /**
     * スレッドのディレクトリを変える（#509）。追加のディレクトリはスレッドのすべての会話で共有し、
     * 次の質問から Claude Code に渡す。新しく足すディレクトリは、あるものだけを受け付ける
     * （前から保存していて消えたものは、そのまま残せる）。作業ディレクトリは最初のメッセージを送る前だけ変えられる。
     */
    setDirectories: base
      .input(
        chatId.extend({
          cwd: z.string().trim().min(1),
          additionalDirectories: z
            .array(z.string().trim().min(1))
            .max(MAX_THREAD_DIRECTORIES),
        }),
      )
      .handler(async ({ context, input }) =>
        toChatDto(
          await unwrapForOrpc(
            Result.pipe(
              context.chats.getChat(input.id),
              Result.andThen(({ chat, messages }) => {
                const cwd = expandDirectory(input.cwd);
                const cwdChanged = cwd !== chat.cwd;
                if (cwdChanged && cwdLockedOf(chat, messages.length)) {
                  return Result.fail(new ChatCwdLockedError());
                }
                // 前から使っていたもの（今の作業ディレクトリを含む）は、消えていてもそのまま残せる
                const saved = new Set([
                  chat.cwd,
                  ...chat.additionalDirectories,
                ]);
                const additional = input.additionalDirectories
                  .map((path) => expandDirectory(path))
                  .filter((path, index, all) => all.indexOf(path) === index)
                  .filter((path) => path !== cwd);
                return Result.pipe(
                  normalizeDirectories([
                    ...(cwdChanged ? [cwd] : []),
                    ...additional.filter((path) => !saved.has(path)),
                  ]),
                  Result.andThen(() =>
                    cwdChanged
                      ? context.chats.setGroupCwd(chat.groupId, cwd)
                      : Result.succeed(),
                  ),
                  Result.andThen(() =>
                    context.chats.setGroupDirectories(chat.groupId, additional),
                  ),
                );
              }),
              Result.andThen(() => context.chats.getChat(input.id)),
              Result.map(({ chat }) => chat),
            ),
            ERROR_CODES,
          ),
        ),
      ),
    /** 入力欄の /add-dir で、未所属のスレッドにディレクトリを 1 つ足す（#524）。 */
    addDirectory: base
      .input(chatId.extend({ path: z.string().trim().min(1) }))
      .handler(async ({ context, input }) => {
        const found = context.chats.getChat(input.id);
        if (Result.isFailure(found))
          throw toOrpcError(found.error, ERROR_CODES);
        const { chat } = found.value;
        if (chat.taskId !== null || chat.agent !== "claude-code") {
          throw new ORPCError("BAD_REQUEST", {
            message:
              "/add-dir は Claude Code を使う未所属のスレッドで実行できます。",
          });
        }
        const path = expandDirectory(input.path);
        if (path === chat.cwd || chat.additionalDirectories.includes(path)) {
          return { chat: toChatDto(chat), path, added: false };
        }
        if (chat.additionalDirectories.length >= MAX_THREAD_DIRECTORIES) {
          throw new ORPCError("BAD_REQUEST", {
            message: `追加のディレクトリは ${MAX_THREAD_DIRECTORIES} 個まで設定できます。`,
          });
        }
        const saved = await unwrapForOrpc(
          Result.pipe(
            normalizeDirectories([path]),
            Result.andThen(() =>
              context.chats.setGroupDirectories(chat.groupId, [
                ...chat.additionalDirectories,
                path,
              ]),
            ),
            Result.andThen(() => context.chats.getChat(input.id)),
          ),
          ERROR_CODES,
        );
        return { chat: toChatDto(saved.chat), path, added: true };
      }),
    setEnvironment: base
      .input(chatId.extend({ environmentId: z.string().min(1).nullable() }))
      .handler(async ({ context, input }) => {
        const row = context.chats.getChatRow(input.id);
        if (Result.isFailure(row)) throw toOrpcError(row.error, ERROR_CODES);
        if (isCos(row.value))
          throw new ORPCError("BAD_REQUEST", {
            message: "CoSの環境は変更できません。",
          });
        if (row.value.taskId !== null) {
          throw new ORPCError("BAD_REQUEST", {
            message: "タスクに所属するスレッドは、タスクの環境を使います。",
          });
        }
        return toChatDto(
          await unwrapForOrpc(
            Result.pipe(
              optionalEnvironment(context, input.environmentId),
              Result.andThen((environment) =>
                context.chats.setGroupEnvironment(
                  input.id,
                  input.environmentId,
                  environment?.directories[0] ?? context.cwd,
                ),
              ),
            ),
            ERROR_CODES,
          ),
        );
      }),
    /** 会話の所属タスクを変える（null で未所属に戻す）。過去のメッセージとセッションはそのまま。 */
    setTask: base
      .input(
        chatId.extend({
          taskId: z.string().min(1).nullable(),
          fromUnassigned: z.literal(true).optional(),
        }),
      )
      .handler(async ({ context, input }) =>
        toChatDto(
          await unwrapForOrpc(
            Result.pipe(
              input.fromUnassigned !== true || input.taskId === null
                ? requireTask(context, input.taskId)
                : Result.pipe(
                    context.tasks.getTask(input.taskId),
                    Result.map((task) => {
                      if (task.archivedAt !== null) {
                        throw new ORPCError("CONFLICT", {
                          message: "移動先のタスクはアーカイブされています。",
                        });
                      }
                      return undefined;
                    }),
                  ),
              Result.andThen(() => context.chats.getChat(input.id)),
              // 分岐元と分岐先は同じタスクに属する（スレッドごと移す）
              Result.andThen(({ chat }) => {
                if (isCos(chat))
                  throw new ORPCError("BAD_REQUEST", {
                    message: "CoSはタスクに移動できません。",
                  });
                if (
                  input.fromUnassigned === true &&
                  (input.taskId === null ||
                    chat.taskId !== null ||
                    chat.managesTaskId !== null ||
                    chat.archivedAt !== null ||
                    chat.status === "running" ||
                    chat.status === "awaiting_approval")
                ) {
                  throw new ORPCError("CONFLICT", {
                    message:
                      "スレッドの状態が変わりました。現在の所属と推奨アクションを確認してください。",
                  });
                }
                return chat.wikiPageId !== null && chat.taskId !== input.taskId
                  ? Result.fail(new WikiChatTaskError())
                  : Result.pipe(
                      context.chats.setGroupTask(chat.groupId, input.taskId),
                      Result.andThen(() => context.chats.getChat(input.id)),
                    );
              }),
              Result.map(({ chat }) => chat),
            ),
            ERROR_CODES,
          ),
        ),
      ),
    /** スレッドの名前を変える（すべての会話で共有する）。 */
    rename: base
      .input(chatId.extend({ title: z.string().trim().min(1).max(200) }))
      .handler(async ({ context, input }) =>
        toChatDto(
          await unwrapForOrpc(
            Result.pipe(
              context.chats.getChat(input.id),
              Result.andThen(({ chat }) =>
                context.chats.setGroupTitle(chat.groupId, input.title),
              ),
              Result.andThen(() => context.chats.getChat(input.id)),
              Result.map(({ chat }) => chat),
            ),
            ERROR_CODES,
          ),
        ),
      ),
    /**
     * 会話の質問と回答から、その会話が属するスレッドのタイトルを AI で付け直す（#547）。
     * 生成している間に利用者が名前を変えていたら、変えた名前を残す（saved: false）。
     */
    generateTitle: base.input(chatId).handler(async ({ context, input }) => {
      const retitle = context.threadRetitler;
      if (retitle === undefined) {
        throw new ORPCError("SERVICE_UNAVAILABLE", {
          message: "この環境ではスレッドのタイトルを生成できません。",
        });
      }
      return unwrapForOrpc(await retitle(input.id), ERROR_CODES);
    }),
    /** スレッドをすべての会話ごと消す。生成中の会話は止めてから消す。 */
    delete: base.input(chatId).handler(async ({ context, input }) => {
      const { chat } = await unwrapForOrpc(
        context.chats.getChat(input.id),
        ERROR_CODES,
      );
      const branches = await unwrapForOrpc(
        context.chats.listGroup(chat.groupId),
        ERROR_CODES,
      );
      for (const branch of branches) {
        context.chatService.stop(branch.id);
      }
      await unwrapForOrpc(context.chats.deleteGroup(chat.groupId), ERROR_CODES);
      context.routines?.repository.disableByTargetChat(
        branches.map((branch) => branch.id),
      );
      return { id: input.id };
    }),
    markRead: base
      .input(z.object({ id: z.string(), token: z.string() }))
      .handler(async ({ context, input }) => {
        await unwrapForOrpc(
          context.chats.markRead(input.id, input.token),
          ERROR_CODES,
        );
        return { id: input.id };
      }),
    /** この会話を開いたことを記録する（スレッドを開き直したときにこの会話を表示する）。 */
    select: base.input(chatId).handler(async ({ context, input }) => {
      await unwrapForOrpc(context.chats.getChat(input.id), ERROR_CODES);
      await unwrapForOrpc(context.chats.markSelected(input.id), ERROR_CODES);
      return { id: input.id };
    }),
    /**
     * 会話の Claude Code セッションに、Monet の外（Claude Desktop・CLI）で足された質問があるか（#244）。
     * ローカルの履歴を読むだけで、Claude の生成もセッションへの書き込みもしない。
     */
    sessionSync: base
      .input(chatId)
      .handler(async ({ context, input }) =>
        unwrapForOrpc(context.sessionSync.check(input.id), ERROR_CODES),
      ),
    /**
     * 会話のスレッドをアーカイブする・復元する（#256）。元の会話と分岐を含むスレッド単位で変える。
     * 所属・履歴・分岐はそのまま。
     */
    setArchived: base
      .input(z.object({ id: z.string().min(1), archived: z.boolean() }))
      .handler(async ({ context, input }) => {
        const { chat } = await unwrapForOrpc(
          context.chats.getChat(input.id),
          ERROR_CODES,
        );
        const groupId = chat.groupId === "" ? chat.id : chat.groupId;
        await unwrapForOrpc(
          context.chats.setGroupArchived(groupId, input.archived),
          ERROR_CODES,
        );
        if (input.archived) {
          const branches = context.chats.listGroup(groupId);
          if (Result.isSuccess(branches)) {
            context.routines?.repository.disableByTargetChat(
              branches.value.map((branch) => branch.id),
            );
          }
        }
        context.autoCompaction?.refreshGroup(chat.groupId || chat.id);
        return { id: input.id };
      }),
    /** 元の会話と子の分岐を残し、指定した分岐だけをアーカイブ・復元する（#643）。 */
    setBranchArchived: base
      .input(chatId.extend({ archived: z.boolean() }))
      .handler(async ({ context, input }) => {
        const chat = await unwrapForOrpc(
          context.chats.getChatRow(input.id),
          ERROR_CODES,
        );
        if (chat.parentId === null) {
          throw new ORPCError("BAD_REQUEST", {
            message: "元の会話は分岐としてアーカイブできません。",
          });
        }
        await unwrapForOrpc(
          context.chats.setBranchArchived(input.id, input.archived),
          ERROR_CODES,
        );
        if (input.archived) {
          context.routines?.repository.disableByTargetChat([input.id]);
        }
        context.autoCompaction?.refresh(input.id);
        return { id: input.id, rootId: chat.groupId || chat.id };
      }),
    /**
     * 会話の最後に取れたコンテキストの使用量（#245）。まだ取れていなければ null。
     * 読むだけで、Claude の生成は始めない。
     */
    contextUsage: base.input(chatId).handler(async ({ context, input }) => {
      const { chat } = await unwrapForOrpc(
        context.chats.getChat(input.id),
        ERROR_CODES,
      );
      return chat.contextUsage ?? null;
    }),
    /** 会話のセッションを、作業ディレクトリから Claude Desktop で開く（#244）。 */
    openInDesktop: base.input(chatId).handler(async ({ context, input }) => {
      await unwrapForOrpc(
        context.sessionSync.openInDesktop(input.id),
        ERROR_CODES,
      );
      return { id: input.id };
    }),
  },
  /** monet の画面がアクティブか（#350）。 */
  presence: {
    /** タブ・ウィンドウの状態（フォーカスがあるか）を知らせる。変わったときと定期的に呼ぶ。 */
    report: base
      .input(
        z.object({
          clientId: z.string().min(1).max(100),
          active: z.boolean(),
          /** ブラウザの通知を出せるか（許可されているか。#495）。 */
          canNotify: z.boolean().optional(),
        }),
      )
      .handler(async ({ context, input }) => ({
        /** 次に知らせるまでの間隔（ミリ秒）。 */
        nextReportMs: context.presence.report(
          input.clientId,
          input.active,
          input.canNotify ?? false,
        ),
      })),
    /** 承認待ちのブラウザ通知を出してよいか（承認待ちごとに 1 つのタブだけ true）。 */
    claimApprovalNotice: base
      .input(z.object({ chatId: z.string().min(1) }))
      .handler(async ({ context, input }) => ({
        notify: context.presence.claimApprovalNotice(input.chatId),
      })),
    /** 回答完了の通知のうち、このタブで出すもの（#495）。どの通知も 1 つのタブにだけ返す。 */
    claimAnswerNotices: base.handler(async ({ context }) => ({
      notices: context.presence.claimAnswerNotices(),
    })),
  },
  /** タスクの更新イベントを送るタスク管理スレッド（#313）。 */
  taskEvents: {
    get: base.handler(async ({ context }) =>
      unwrapForOrpc(context.taskEvents.get(), ERROR_CODES),
    ),
    update: base
      .input(
        z.object({
          enabled: z.boolean().optional(),
          skill: z
            .union([z.literal(""), z.string().trim().regex(SKILL_NAME_PATTERN)])
            .nullable()
            .optional(),
        }),
      )
      .handler(async ({ context, input }) =>
        unwrapForOrpc(context.taskEvents.update(input), ERROR_CODES),
      ),
  },
  /** Monet の SQLite データの定期自動バックアップ（#649）。 */
  backup: {
    status: base.handler(async ({ context }) => {
      if (context.autoBackup === undefined) {
        throw new ORPCError("SERVICE_UNAVAILABLE", {
          message: "この環境では自動バックアップを利用できません。",
        });
      }
      return unwrapForOrpc(context.autoBackup.getStatus(), ERROR_CODES);
    }),
    update: base
      .input(
        z.object({
          enabled: z.boolean().optional(),
          directory: z.string().nullable().optional(),
        }),
      )
      .handler(async ({ context, input }) => {
        if (context.autoBackup === undefined) {
          throw new ORPCError("SERVICE_UNAVAILABLE", {
            message: "この環境では自動バックアップを利用できません。",
          });
        }
        return unwrapForOrpc(
          context.autoBackup.updateSettings(input),
          ERROR_CODES,
        );
      }),
    runNow: base.handler(async ({ context }) => {
      if (context.autoBackup === undefined) {
        throw new ORPCError("SERVICE_UNAVAILABLE", {
          message: "この環境では自動バックアップを利用できません。",
        });
      }
      return unwrapForOrpc(context.autoBackup.runNow(), ERROR_CODES);
    }),
  },
  tags: {
    /** タグの一覧（タイトル順。#361）。 */
    list: base.handler(async ({ context }) =>
      (await unwrapForOrpc(context.tags.listTags(), ERROR_CODES)).map(toTagDto),
    ),
    create: base
      .input(
        z.object({ title: tagTitle, description: tagDescription.optional() }),
      )
      .handler(async ({ context, input }) =>
        toTagDto(
          await unwrapForOrpc(context.tags.createTag(input), ERROR_CODES),
        ),
      ),
    update: base
      .input(
        z.object({
          id: z.string().min(1),
          title: tagTitle.optional(),
          description: tagDescription.optional(),
        }),
      )
      .handler(async ({ context, input }) =>
        toTagDto(
          await unwrapForOrpc(
            context.tags.updateTag(input.id, {
              ...(input.title === undefined ? {} : { title: input.title }),
              ...(input.description === undefined
                ? {}
                : { description: input.description }),
            }),
            ERROR_CODES,
          ),
        ),
      ),
    /** タグを消す。すべてのタスクから外れる。 */
    delete: base
      .input(z.object({ id: z.string().min(1) }))
      .handler(async ({ context, input }) => {
        await unwrapForOrpc(context.tags.deleteTag(input.id), ERROR_CODES);
      }),
  },
  routines: {
    markAllRead: base
      .input(z.object({ id: z.string().uuid() }))
      .handler(async ({ context, input }) => {
        await unwrapForOrpc(
          context.chats.markRoutineRead(input.id),
          ERROR_CODES,
        );
        return { id: input.id };
      }),
    delete: base
      .input(z.object({ id: z.string().uuid() }))
      .handler(async ({ context, input }) => {
        const deleted = await unwrapForOrpc(
          routineServices(context).repository.delete(input.id),
          ERROR_CODES,
        );
        return { id: deleted.id };
      }),
    nextOccurrence: base.input(routineScheduleInput).handler(({ input }) => ({
      nextRunAt: nextRoutineOccurrence(input, Date.now()),
    })),
    list: base.handler(async ({ context }) =>
      (
        await unwrapForOrpc(
          routineServices(context).repository.list(),
          ERROR_CODES,
        )
      ).map((row) => toRoutineDto(context, row)),
    ),
    create: base.input(routineInput).handler(async ({ context, input }) =>
      toRoutineDto(
        context,
        await unwrapForOrpc(
          Result.pipe(
            optionalEnvironment(context, input.environmentId),
            Result.andThen(() =>
              routineServices(context).repository.create(input, Date.now()),
            ),
          ),
          ERROR_CODES,
        ),
      ),
    ),
    update: base
      .input(routineInput.extend({ id: z.string().uuid() }))
      .handler(async ({ context, input }) => {
        const { id, ...settings } = input;
        return toRoutineDto(
          context,
          await unwrapForOrpc(
            Result.pipe(
              optionalEnvironment(context, settings.environmentId),
              Result.andThen(() =>
                routineServices(context).repository.update(
                  id,
                  settings,
                  Date.now(),
                ),
              ),
            ),
            ERROR_CODES,
          ),
        );
      }),
    setEnabled: base
      .input(z.object({ id: z.string().uuid(), enabled: z.boolean() }))
      .handler(async ({ context, input }) =>
        toRoutineDto(
          context,
          await unwrapForOrpc(
            routineServices(context).repository.update(
              input.id,
              { enabled: input.enabled },
              Date.now(),
            ),
            ERROR_CODES,
          ),
        ),
      ),
    history: base
      .input(z.object({ id: z.string().uuid() }))
      .handler(async ({ context, input }) =>
        (
          await unwrapForOrpc(
            routineServices(context).repository.history(input.id),
            ERROR_CODES,
          )
        ).map(({ run, chatId, chatStatus, questionId }) => ({
          questionId: run.settings.continueThread ? run.id : questionId,
          id: run.id,
          scheduledAt: run.scheduledAt,
          catchUp: !run.manual && run.settings.catchUp === true,
          createdAt: run.createdAt,
          timeZone: run.settings.timeZone,
          manual: run.manual,
          status:
            run.status === "running" && chatStatus === "awaiting_approval"
              ? ("awaiting_approval" as const)
              : run.status,
          detail: run.detail,
          chatId,
        })),
      ),
    runNow: base
      .input(z.object({ id: z.string().uuid() }))
      .handler(async ({ context, input }) => {
        const started = await unwrapForOrpc(
          routineServices(context).scheduler.runNow(input.id),
          ERROR_CODES,
        );
        return { id: started.id };
      }),
    retry: base
      .input(z.object({ id: z.string().uuid() }))
      .handler(async ({ context, input }) => {
        const retried = await unwrapForOrpc(
          routineServices(context).scheduler.retry(input.id),
          ERROR_CODES,
        );
        return { id: retried.id };
      }),
  },
  preferences: {
    defaultAutoCompaction: base.handler(async ({ context }) =>
      unwrapForOrpc(context.preferences.defaultAutoCompaction(), ERROR_CODES),
    ),
    setDefaultAutoCompaction: base
      .input(z.object({ enabled: z.boolean() }))
      .handler(async ({ context, input }) =>
        unwrapForOrpc(
          context.preferences.setDefaultAutoCompaction(input.enabled),
          ERROR_CODES,
        ),
      ),
    defaultUnassignedEnvironment: base.handler(async ({ context }) =>
      unwrapForOrpc(
        context.preferences.defaultUnassignedEnvironmentId(),
        ERROR_CODES,
      ),
    ),
    setDefaultUnassignedEnvironment: base
      .input(z.object({ environmentId: z.string().min(1).nullable() }))
      .handler(async ({ context, input }) =>
        unwrapForOrpc(
          Result.pipe(
            optionalEnvironment(context, input.environmentId),
            Result.andThen(() =>
              context.preferences.setDefaultUnassignedEnvironmentId(
                input.environmentId,
              ),
            ),
          ),
          ERROR_CODES,
        ),
      ),
    relatedLinkPatterns: base.handler(async ({ context }) =>
      unwrapForOrpc(context.preferences.relatedLinkPatterns(), ERROR_CODES),
    ),
    setRelatedLinkPatterns: base
      .input(z.object({ patterns: relatedLinkPatterns }))
      .handler(async ({ context, input }) =>
        unwrapForOrpc(
          context.preferences.setRelatedLinkPatterns(input.patterns),
          ERROR_CODES,
        ),
      ),
    preventIdleSleep: base.handler(async ({ context }) =>
      unwrapForOrpc(context.preferences.preventIdleSleep(), ERROR_CODES),
    ),
    setPreventIdleSleep: base
      .input(z.object({ enabled: z.boolean() }))
      .handler(async ({ context, input }) => {
        await unwrapForOrpc(
          context.preferences.setPreventIdleSleep(input.enabled),
          ERROR_CODES,
        );
        context.onPreventIdleSleep?.(input.enabled);
      }),
    /** タスク作成時に推奨アクションの自動実行を始めるか（#402・#483・#607）。 */
    startGoalOnCreate: base.handler(async ({ context }) =>
      unwrapForOrpc(context.preferences.startGoalOnCreate(), ERROR_CODES),
    ),
    setStartGoalOnCreate: base
      .input(z.object({ enabled: z.boolean() }))
      .handler(async ({ context, input }) => {
        await unwrapForOrpc(
          context.preferences.setStartGoalOnCreate(input.enabled),
          ERROR_CODES,
        );
      }),
    /** タスクを作ったときにタグを自動で割り当てるか（#361）。 */
    autoTags: base.handler(async ({ context }) =>
      unwrapForOrpc(context.preferences.autoTags(), ERROR_CODES),
    ),
    setAutoTags: base
      .input(z.object({ enabled: z.boolean() }))
      .handler(async ({ context, input }) => {
        await unwrapForOrpc(
          context.preferences.setAutoTags(input.enabled),
          ERROR_CODES,
        );
      }),
    /** サイドバーのピン留め。直近にピン留めしたタスクから返す（#318）。 */
    pinnedTaskIds: base.handler(async ({ context }) =>
      unwrapForOrpc(context.preferences.pinnedTaskIds(), ERROR_CODES),
    ),
    setTaskPinned: base
      .input(z.object({ id: z.string().min(1), pinned: z.boolean() }))
      .handler(async ({ context, input }) =>
        unwrapForOrpc(
          Result.pipe(
            context.tasks.getTask(input.id),
            Result.andThen(() =>
              context.preferences.setTaskPinned(input.id, input.pinned),
            ),
          ),
          ERROR_CODES,
        ),
      ),
    favoriteNoteIds: base.handler(async ({ context }) =>
      unwrapForOrpc(context.preferences.favoriteNoteIds(), ERROR_CODES),
    ),
    setNoteFavorite: base
      .input(z.object({ id: z.string().min(1), favorite: z.boolean() }))
      .handler(async ({ context, input }) =>
        unwrapForOrpc(
          context.preferences.setNoteFavorite(input.id, input.favorite),
          ERROR_CODES,
        ),
      ),
    /** 新規スレッドの初期値にする、最後に選んだモデルと effort（#164）。まだ無ければ null。 */
    chatDefaults: base.handler(async ({ context }) =>
      unwrapForOrpc(context.preferences.chatDefaults(), ERROR_CODES),
    ),
    /** コマンドパレットで選んだ既定の AI とモデル（#554）。まだ選んでいなければ null。 */
    recommendationModel: base.handler(({ context }) =>
      unwrapForOrpc(context.preferences.recommendationModel(), ERROR_CODES),
    ),
    setRecommendationModel: base
      .input(
        z.object({
          agent: z.enum(AGENT_IDS),
          model: z.string().trim().min(1).max(200),
        }),
      )
      .handler(({ context, input }) =>
        unwrapForOrpc(
          context.preferences.saveRecommendationModel(input),
          ERROR_CODES,
        ),
      ),
    agentDefaults: base.handler(async ({ context }) =>
      unwrapForOrpc(context.preferences.agentDefaults(), ERROR_CODES),
    ),
    /** 既定の AI とモデルを変える（#554）。使えない AI は選べない。 */
    setAgentDefaults: base
      .input(
        z.object({
          agent: z.enum(AGENT_IDS),
          model: sendSettings.model.unwrap(),
          effort: sendSettings.effort.unwrap(),
          fastMode: z.boolean().optional(),
        }),
      )
      .handler(async ({ context, input }) => {
        await unwrapForOrpc(
          Result.pipe(
            requireAgent(context, input.agent),
            Result.andThen(() => context.preferences.saveAgentDefaults(input)),
          ),
          ERROR_CODES,
        );
      }),
    /** 既定の AI とモデルを未設定に戻す（#554）。 */
    clearAgentDefaults: base.handler(async ({ context }) => {
      await unwrapForOrpc(
        context.preferences.clearAgentDefaults(),
        ERROR_CODES,
      );
    }),
    modelEfforts: base.handler(({ context }) =>
      unwrapForOrpc(context.preferences.modelEfforts(), ERROR_CODES),
    ),
    setModelEffort: base
      .input(
        z.object({
          agent: z.enum(AGENT_IDS),
          model: sendSettings.model.unwrap(),
          effort: sendSettings.effort.unwrap(),
        }),
      )
      .handler(({ context, input }) =>
        unwrapForOrpc(context.preferences.saveModelEffort(input), ERROR_CODES),
      ),
    /** モデルか effort を利用者が選び直したときに呼ぶ。 */
    setChatDefaults: base
      .input(
        z.object({
          model: sendSettings.model.unwrap(),
          effort: sendSettings.effort.unwrap(),
        }),
      )
      .handler(async ({ context, input }) => {
        await unwrapForOrpc(
          context.preferences.saveChatDefaults(input),
          ERROR_CODES,
        );
      }),
  },
  usage: {
    /** since 以降の使用量を、処理の種類・モデルごとに集計する（#489）。 */
    summary: base
      .input(z.object({ since: z.number().int().nonnegative() }))
      .handler(async ({ context, input }) => ({
        rows: summarizeUsage(
          await unwrapForOrpc(
            context.usage.listSince(new Date(input.since)),
            ERROR_CODES,
          ),
        ),
      })),
    /** 集計の 1 行の、タスク・会話ごとの内訳（#489）。削除したタスク・会話の名前は null。 */
    breakdown: base
      .input(
        z.object({
          since: z.number().int().nonnegative(),
          kind: z.enum(USAGE_KINDS),
          model: z.string().min(1).max(200),
          agent: z.string().min(1).max(50),
          cache: z.enum(["read", "none"]).nullable(),
        }),
      )
      .handler(async ({ context, input }) => {
        const records = await unwrapForOrpc(
          context.usage.listSince(new Date(input.since)),
          ERROR_CODES,
        );
        // 名前は一覧からまとめて引く（会話ごとに本文まで読まない）
        const taskNames = new Map(
          (await unwrapForOrpc(context.tasks.listTasks(), ERROR_CODES)).map(
            (task) => [task.id, task.name],
          ),
        );
        const chatTitles = new Map(
          (await unwrapForOrpc(context.chats.listChats(), ERROR_CODES)).map(
            (chat) => [chat.id, chat.title],
          ),
        );
        return {
          rows: breakdownUsage(records, input).map((row) => ({
            ...row,
            taskName:
              row.taskId === null ? null : (taskNames.get(row.taskId) ?? null),
            chatTitle:
              row.chatId === null ? null : (chatTitles.get(row.chatId) ?? null),
          })),
        };
      }),
  },
  evaluationCases: {
    proposals: base
      .input(
        z.object({
          environmentId: z.string().nullable(),
          chatId: z.string().min(1).optional(),
        }),
      )
      .handler(async ({ context, input }) => {
        const repo = evaluationServices(context).repository;
        const rows = await unwrapForOrpc(
          repo.proposals.list(input.environmentId, input.chatId),
          ERROR_CODES,
        );
        const enabled =
          !!input.chatId &&
          (
            await unwrapForOrpc(
              repo.sets.list(input.environmentId),
              ERROR_CODES,
            )
          ).some((set) => set.plan.collection?.enabled);
        return { rows, enabled };
      }),
    rejectProposal: base
      .input(z.object({ answerId: z.string().min(1) }))
      .handler(async ({ context, input }) => {
        const result = await unwrapForOrpc(
          evaluationServices(context).repository.proposals.reject(
            input.answerId,
          ),
          ERROR_CODES,
        );
        if (!result)
          throw new ORPCError("CONFLICT", { message: "候補は確認済みです。" });
        return result;
      }),
    evaluators: base
      .input(z.object({ environmentId: z.string().nullable() }))
      .handler(({ context, input }) =>
        unwrapForOrpc(
          requireEvaluationRuns(context).evaluators(input.environmentId),
          ERROR_CODES,
        ),
      ),
    saveEvaluator: base
      .input(
        z.object({
          environmentId: z.string().nullable(),
          config: evaluatorConfig,
          existing: z
            .object({
              id: z.string().min(1),
              version: z.number().int().positive(),
            })
            .optional(),
        }),
      )
      .handler(async ({ context, input }) => {
        const value = await unwrapForOrpc(
          requireEvaluationRuns(context).saveEvaluator(
            input.environmentId,
            input.config,
            input.existing,
          ),
          ERROR_CODES,
        );
        if (!value)
          throw new ORPCError("CONFLICT", {
            message: "評価器が更新されています。開き直してください。",
          });
        return value;
      }),
    rescore: base
      .input(
        z.object({
          caseId: z.string(),
          attemptId: z.string(),
          evaluatorId: z.string(),
        }),
      )
      .handler(async ({ context, input }) => {
        const entry = await requireEvaluationCase(context, input.caseId);
        const grades = await requireEvaluationRuns(context).rescore(
          entry,
          input.attemptId,
          input.evaluatorId,
        );
        if (!grades)
          throw new ORPCError("BAD_REQUEST", {
            message: "回答または有効な評価器が見つかりません。",
          });
        return grades;
      }),
    reviews: base
      .input(z.object({ environmentId: z.string().nullable() }))
      .handler(({ context, input }) =>
        unwrapForOrpc(
          requireEvaluationRuns(context).reviews(input.environmentId),
          ERROR_CODES,
        ),
      ),
    flag: base
      .input(z.object({ attemptId: z.string().min(1) }))
      .handler(({ context, input }) =>
        unwrapForOrpc(
          requireEvaluationRuns(context).flag(input.attemptId),
          ERROR_CODES,
        ),
      ),
    saveReview: base
      .input(
        z.object({
          attemptId: z.string().min(1),
          passed: z.boolean().nullable(),
          comment: z.string().max(4000),
          reviewed: z.boolean(),
        }),
      )
      .handler(({ context, input }) =>
        unwrapForOrpc(
          requireEvaluationRuns(context).saveReview(input),
          ERROR_CODES,
        ),
      ),
    ask: base
      .input(
        z.object({
          caseId: z.string(),
          attemptId: z.string(),
          question: z.string().trim().min(1).max(10000),
        }),
      )
      .handler(async ({ context, input }) => {
        const job = await evaluationJob(
          context,
          await requireEvaluationCase(context, input.caseId),
        );
        const runs = requireEvaluationRuns(context);
        const turns = await runs
          .ask(job, input.attemptId, input.question)
          .catch((cause: unknown) => {
            throw new ORPCError("INTERNAL_SERVER_ERROR", {
              message:
                cause instanceof EvaluationTimeoutError
                  ? cause.message
                  : "試行の会話を再開できませんでした。Claude Code のセッションを確認してください。",
            });
          });
        if (!turns)
          throw new ORPCError("CONFLICT", {
            message: "この試行は質問中か、再開できる会話がありません。",
          });
        return turns;
      }),
    conversations: base
      .input(z.object({ environmentId: z.string().nullable() }))
      .handler(async ({ context, input }) => {
        const tasks = await unwrapForOrpc(
          context.tasks.listTasks(),
          ERROR_CODES,
        );
        const envs = new Map(
          tasks.map((task) => [task.id, task.environmentId]),
        );
        const chats = await unwrapForOrpc(
          context.chats.listChats(),
          ERROR_CODES,
        );
        return chats
          .filter(
            (row) =>
              (row.taskId === null
                ? row.environmentId
                : envs.get(row.taskId)) === input.environmentId,
          )
          .map((row) => ({ id: row.id, title: row.branchTitle ?? row.title }));
      }),
    answers: base
      .input(
        z.object({ environmentId: z.string().nullable(), chatId: z.string() }),
      )
      .handler(async ({ context, input }) => {
        const { chat, messages } = await unwrapForOrpc(
          context.chats.getChat(input.chatId),
          ERROR_CODES,
        );
        const env =
          chat.taskId === null
            ? chat.environmentId
            : (
                await unwrapForOrpc(
                  context.tasks.getTask(chat.taskId),
                  ERROR_CODES,
                )
              ).environmentId;
        if (env !== input.environmentId)
          throw new ORPCError("NOT_FOUND", {
            message: "この環境に回答がありません。",
          });
        let question: string | undefined;
        return messages.flatMap((m) => {
          if (m.role === "user") {
            question = questionTextOf(m.parts);
            return [];
          }
          if (question === undefined || agentSwitchIn(m)) return [];
          return [
            {
              id: m.id,
              question: question.slice(0, 150),
              answer: questionTextOf(m.parts).slice(0, 100),
            },
          ];
        });
      }),
    delete: base
      .input(
        z.object({
          id: z.string().min(1),
          revision: z.number().int(),
          environmentId: z.string().nullable(),
        }),
      )
      .handler(async ({ context, input }) => {
        const row = await requireEvaluationCase(context, input.id);
        if (row.environmentId !== input.environmentId)
          throw new ORPCError("NOT_FOUND", {
            message: "この環境に評価ケースがありません。",
          });
        const deleted = await unwrapForOrpc(
          evaluationServices(context).repository.delete(
            input.id,
            new Date(input.revision),
          ),
          ERROR_CODES,
        );
        if (!deleted)
          throw new ORPCError("CONFLICT", {
            message:
              "評価ケースが更新されたか、再実行中です。一覧を開き直してください。",
          });
        return deleted;
      }),
    runs: base
      .input(z.object({ id: z.string() }))
      .handler(async ({ context, input }) => {
        const entry = await requireEvaluationCase(context, input.id);
        return {
          runs: await unwrapForOrpc(
            requireEvaluationRuns(context).list(entry.id),
            ERROR_CODES,
          ),
          manual: entry.snapshot.manual ?? false,
          source: originOf(context, entry),
          prior: entry.snapshot.history,
          model: entry.snapshot.context.model,
          questionTools: entry.snapshot.question.tools,
          trialDetails: await unwrapForOrpc(
            requireEvaluationRuns(context).trialDetails(entry.id),
            ERROR_CODES,
          ),
          question: entry.snapshot.question.text,
          originalAnswer: originalAnswerOf(entry.snapshot),
          references: evaluationReferencesOf(entry.snapshot.context),
          tools: entry.snapshot.context.tools,
          originalConditions: entry.snapshot.context.capturedAtGeneration
            ? {
                gitCommit: entry.snapshot.context.gitCommit,
                task: entry.snapshot.context.task,
              }
            : null,
        };
      }),
    run: base
      .input(z.object({ id: z.string(), count: evaluationRunCount }))
      .handler(async ({ context, input }) => {
        const entry = await requireEvaluationCase(context, input.id);
        if (!supportsEvaluationReplay(entry.snapshot.context.agent))
          throw new ORPCError("BAD_REQUEST", {
            message:
              "再実行は Claude Code と GitHub Copilot の会話に対応しています。",
          });
        const { cwd } = await evaluationJob(context, entry);
        const started = await unwrapForOrpc(
          requireEvaluationRuns(context).start(entry, cwd, input.count),
          ERROR_CODES,
        );
        if (started === undefined)
          throw new ORPCError("CONFLICT", {
            message: "この評価ケースは再実行中です。",
          });
        return { id: started.id };
      }),
    runAll: base
      .input(
        z.object({
          environmentId: z.string().nullable(),
          count: evaluationRunCount,
        }),
      )
      .handler(async ({ context, input }) => {
        const repository = evaluationServices(context).repository;
        const cases = await unwrapForOrpc(
          repository.list(input.environmentId),
          ERROR_CODES,
        );
        const entries = await Promise.all(
          cases.map((item) => requireEvaluationCase(context, item.id)),
        );
        return startGroup(context, entries, input.count);
      }),
    list: base
      .input(z.object({ environmentId: z.string().nullable() }))
      .handler(({ context, input }) =>
        unwrapForOrpc(
          evaluationServices(context).repository.list(input.environmentId),
          ERROR_CODES,
        ),
      ),
    scope: base
      .input(evaluationInput.pick({ source: true }))
      .handler(async ({ context, input }) => {
        const { content } = await rawEvaluationSource(context, {
          ...input,
          name: "",
          expected: "",
        });
        const { historyOptions, answerOptions } = selectEvaluationContent(
          content.snapshot,
        );
        return { historyOptions, answerOptions };
      }),
    preview: base.input(evaluationInput).handler(async ({ context, input }) => {
      const { content, revision } = await evaluationSource(context, input);
      const characters = checkSize(content);
      const sanitized = redactEvaluationCredentials(content);
      return {
        fingerprint: reviewFingerprint(content, revision),
        characters,
        savedCharacters: checkSize(sanitized.content),
      };
    }),
    save: base
      .input(
        evaluationInput.extend({
          proposalSets: z.array(z.string().min(1)).min(1).max(100).optional(),
          fingerprint: z.string().length(64),
        }),
      )
      .handler(async ({ context, input }) => {
        const { repository } = evaluationServices(context);
        const { environmentId, content, revision } = await evaluationSource(
          context,
          input,
        );
        checkSize(content);
        if (reviewFingerprint(content, revision) !== input.fingerprint)
          throw new ORPCError("CONFLICT", {
            message:
              "評価ケースの内容が変わりました。保存する内容を確認し直してください。",
          });
        const { content: sanitized, redactedCount } =
          redactEvaluationCredentials(content);
        checkSize(sanitized);
        const saved = await unwrapForOrpc(
          input.source.kind === "case" && revision !== undefined
            ? repository.update(input.source.id, revision, sanitized)
            : input.proposalSets && input.source.kind === "answer"
              ? repository.proposals.approve(
                  environmentId,
                  sanitized,
                  input.source.chatId,
                  input.source.answerId,
                  input.proposalSets,
                )
              : repository.create(environmentId, sanitized),
          ERROR_CODES,
        );
        if (saved === undefined)
          throw new ORPCError("CONFLICT", {
            message:
              "評価ケースが更新されています。保存する内容を確認し直してください。",
          });
        return { id: saved.id, name: saved.name, redactedCount };
      }),
  },
  recommendationFeedback: {
    /** 推奨アクションの候補ごとに「どう提案してほしかったか」を保存する（#611）。 */
    submit: base
      .input(
        z.object({
          kind: z.enum(RECOMMENDATION_KINDS),
          taskId: z.string().min(1).nullable().optional(),
          chatId: z.string().min(1).nullable().optional(),
          action: z.object({
            id: z.string().min(1),
            title: z.string().min(1).max(200),
            prompt: z.string().min(1).max(4000),
            reason: z.string().max(1000).optional(),
          }),
          comment: z.string().trim().min(1).max(4000),
        }),
      )
      .handler(async ({ context, input }) =>
        toRecommendationFeedbackDto(
          await unwrapForOrpc(
            context.recommendationFeedback.submit(input),
            ERROR_CODES,
          ),
        ),
      ),
    /** 保存したフィードバック一覧（新しい順。元の提案・モデル・プロンプト版付き。#611・#612）。 */
    list: base
      .input(
        z
          .object({
            kind: z.enum(RECOMMENDATION_KINDS).optional(),
            taskId: z.string().min(1).optional(),
            chatId: z.string().min(1).optional(),
          })
          .optional(),
      )
      .handler(async ({ context, input }) =>
        (
          await unwrapForOrpc(
            context.recommendationFeedback.list(input ?? {}),
            ERROR_CODES,
          )
        ).map(toRecommendationFeedbackDto),
      ),
  },
  limits: {
    /** 選択中の AI の利用枠（#116、#549）。取得できない・まだ無ければ null。 */
    get: base
      .input(z.object({ agent: z.enum(AGENT_IDS).optional() }).optional())
      .handler(async ({ context, input }) => {
        const agent = input?.agent ?? "claude-code";
        if (agent === "claude-code") {
          return unwrapForOrpc(
            context.rateLimits.latest("claude-code"),
            ERROR_CODES,
          );
        }
        if (context.readAgentRateLimits !== undefined) {
          return await context.readAgentRateLimits(agent);
        }
        return null;
      }),
  },
  search: {
    /** スレッドのタイトルと発言の本文を部分一致で探す（#115）。 */
    query: base
      .input(
        z.object({
          q: z.string().trim().min(1).max(200),
          kinds: z.array(z.enum(SEARCH_KINDS)).optional(),
          statuses: z.array(z.enum(TASK_STATUSES)).optional(),
          includeUnassigned: z.boolean().optional(),
          includeArchived: z.boolean().optional(),
        }),
      )
      .handler(async ({ context, input: { q, ...filters } }) =>
        unwrapForOrpc(
          context.search.search(q, undefined, filters),
          ERROR_CODES,
        ),
      ),
  },
  queue: {
    /** 会話の予約（送る順）と、送信を止めているか。 */
    list: base
      .input(z.object({ chatId: z.string().min(1) }))
      .handler(async ({ context, input }) => {
        const { chat } = await unwrapForOrpc(
          context.chats.getChat(input.chatId),
          ERROR_CODES,
        );
        const items = await unwrapForOrpc(
          context.queue.list(input.chatId),
          ERROR_CODES,
        );
        const paused = await unwrapForOrpc(
          context.queue.isPaused(input.chatId),
          ERROR_CODES,
        );
        return {
          paused,
          canSteer: context.chatService.canSteer(chat.id),
          /** サーバで生成中か（予約が送られて始まった生成を画面に映すため）。 */
          active:
            chat.status === "running" || chat.status === "awaiting_approval",
          items: items.map((item) => ({
            id: item.id,
            parts: item.parts,
            status: item.status,
          })),
        };
      }),
    /**
     * 生成中の会話にメッセージを予約する。今の回答が終わってから、予約した順に送る。
     * 生成中でなければすぐ送る（一時停止中なら再開を待つ）。
     */
    add: base
      .input(
        z.object({
          chatId: z.string().min(1),
          message: userMessage,
          clarificationOf: z.string().min(1).optional(),
        }),
      )
      .handler(async ({ context, input }) => {
        const { chat, messages } = await unwrapForOrpc(
          context.chats.getChat(input.chatId),
          ERROR_CODES,
        );
        const answerId = input.clarificationOf;
        const id =
          answerId === undefined
            ? input.message.id
            : clarificationAnswerId(answerId);
        if (answerId !== undefined) {
          const result = context.queue.list(chat.id);
          if (Result.isFailure(result))
            await unwrapForOrpc(result, ERROR_CODES);
          const queued = Result.isSuccess(result) ? result.value : [];
          if (
            messages.some((message) => message.id === id) ||
            queued.some((item) => item.id === id)
          )
            return { id };
          const last = messages.at(-1);
          if (
            last?.id !== answerId ||
            last.role !== "assistant" ||
            !canAnswerClarification(chat) ||
            queued.length > 0
          ) {
            throw new ORPCError("CONFLICT", {
              message: "会話が更新されました。最新の回答を確認してください。",
            });
          }
        }
        const item = await unwrapForOrpc(
          context.queue.add({
            id,
            chatId: input.chatId,
            parts: input.message.parts,
          }),
          ERROR_CODES,
        );
        // Claude の質問（AskUserQuestion）に答えずにチャットで返信したら、質問は未回答として返す（#422）
        context.approvals.dismissQuestions(input.chatId, "replied_in_chat");
        context.queueDispatcher.dispatch(input.chatId);
        return { id: item.id };
      }),
    /**
     * 予約せずにすぐ送る（#444）。生成中なら今の回答を止めて、このメッセージを先に送る。
     * ほかの予約はそのまま残り、このメッセージの回答のあとに順に送る。
     */
    sendNow: base
      .input(z.object({ chatId: z.string().min(1), message: userMessage }))
      .handler(async ({ context, input }) => {
        await unwrapForOrpc(context.chats.getChat(input.chatId), ERROR_CODES);
        const item = await unwrapForOrpc(
          context.queue.addFirst({
            id: input.message.id,
            chatId: input.chatId,
            parts: input.message.parts,
          }),
          ERROR_CODES,
        );
        context.approvals.dismissQuestions(input.chatId, "replied_in_chat");
        context.queueDispatcher.sendNow(input.chatId, item.id);
        return { id: item.id };
      }),
    /** 送信待ちの予約を、生成中の回答に差し込む。 */
    steer: base
      .input(z.object({ id: z.string().min(1) }))
      .handler(async ({ context, input }) => {
        const accepted = await unwrapForOrpc(
          context.chatService.steer(input.id),
          ERROR_CODES,
        );
        if (!accepted) {
          throw new ORPCError("CONFLICT", {
            message:
              "生成中の Claude Code の回答には、本文だけの予約を差し込めます。",
          });
        }
        return { id: input.id };
      }),
    /** 送信待ちの予約を先に送る。生成中・承認待ちなら現在の回答を止める。 */
    sendItemNow: base
      .input(z.object({ id: z.string().min(1) }))
      .handler(async ({ context, input }) => {
        const item = await unwrapForOrpc(
          context.queue.get(input.id),
          ERROR_CODES,
        );
        if (item.status !== "pending") {
          throw new ORPCError("CONFLICT", {
            message: "送信待ちの予約だけをすぐに送れます。",
          });
        }
        context.approvals.dismissQuestions(item.chatId, "replied_in_chat");
        context.queueDispatcher.sendNow(item.chatId, item.id);
        return { id: item.id };
      }),
    /**
     * 予約をマージする（#444）。選んだ予約のうち最初のものの位置に、本文を空行でつなぎ、
     * 画像・引用をすべて引き継いだ 1 件にする。
     */
    merge: base
      .input(
        z.object({
          chatId: z.string().min(1),
          ids: z.array(z.string().min(1)).min(2),
        }),
      )
      .handler(async ({ context, input }) => {
        const item = await unwrapForOrpc(
          context.queue.merge(input.chatId, input.ids),
          ERROR_CODES,
        );
        return { id: item.id };
      }),
    /** 送る前の予約の本文を書き換える（画像や引用はそのまま）。 */
    update: base
      .input(
        z.object({ id: z.string().min(1), text: z.string().trim().min(1) }),
      )
      .handler(async ({ context, input }) => {
        const item = await unwrapForOrpc(
          context.queue.get(input.id),
          ERROR_CODES,
        );
        const parts = [
          ...(item.parts as { type: string }[]).filter(
            (part) => part.type !== "text",
          ),
          { type: "text", text: input.text },
        ];
        await unwrapForOrpc(
          context.queue.updateParts(input.id, parts),
          ERROR_CODES,
        );
        return { id: input.id };
      }),
    /** 予約を取り消す。 */
    remove: base
      .input(z.object({ id: z.string().min(1) }))
      .handler(async ({ context, input }) => {
        await unwrapForOrpc(context.queue.remove(input.id, true), ERROR_CODES);
        return { id: input.id };
      }),
    /** 保留（送信済みか分からない）の予約を、送信待ちに戻す。 */
    release: base
      .input(z.object({ id: z.string().min(1) }))
      .handler(async ({ context, input }) => {
        const item = await unwrapForOrpc(
          context.queue.get(input.id),
          ERROR_CODES,
        );
        if (item.status !== "held") {
          throw new ORPCError("CONFLICT", {
            message: "保留中の予約だけを戻せます。",
          });
        }
        await unwrapForOrpc(
          context.queue.setStatus(input.id, "pending"),
          ERROR_CODES,
        );
        return { id: input.id };
      }),
    /** 一時停止を解いて、残りの予約を送り始める。 */
    resume: base
      .input(z.object({ chatId: z.string().min(1) }))
      .handler(async ({ context, input }) => {
        await unwrapForOrpc(context.chats.getChat(input.chatId), ERROR_CODES);
        context.queueDispatcher.resume(input.chatId);
        return { chatId: input.chatId };
      }),
  },
  chat: {
    /**
     * ユーザー発話を保存して生成を始め、UIMessageChunk を流す。
     * 接続が切れても生成は続く（chat.reconnect で続きを受け取れる）。
     */
    send: base
      .input(
        z.object({
          chatId: z.string().min(1),
          message: userMessage,
          ...sendSettings,
        }),
      )
      .output(chunkIterator)
      .handler(async ({ context, input, signal }) => {
        const compacting = context.chatService.interruptCompaction(
          input.chatId,
        );
        if (compacting !== undefined) await compacting;
        // 失敗（存在しない会話・生成中など）は、ストリームを返す前に呼び出しのエラーにする
        const runner = await unwrapForOrpc(
          context.chatService.send({
            chatId: input.chatId,
            message: input.message as Parameters<
              ChatService["send"]
            >[0]["message"],
            model: input.model,
            effort: input.effort,
            fastMode: input.fastMode,
          }),
          ERROR_CODES,
        );
        return subscribe(runner, signal);
      }),
    /**
     * 完了した回答から分岐して新しい会話を作り、最初の発話の生成を始める（#76）。
     * 生成の続きは、新しい会話の id で chat.reconnect から受け取る。
     */
    branch: base
      .input(
        z.object({
          parentId: z.string().min(1),
          messageId: z.string().min(1),
          branchId: z.string().uuid(),
          message: userMessage,
          selectBranch: z.boolean().default(true),
          sideRecommendationActionId: z.string().min(1).max(200).optional(),
          retryRecommendationFromChatId: z.string().min(1).optional(),
          sideDelivery: z.boolean().optional(),
          agent: z.enum(AGENT_IDS).optional(),
          ...sendSettings,
        }),
      )
      .handler(async ({ context, input }) => {
        await unwrapForOrpc(requireAgent(context, input.agent), ERROR_CODES);
        const { chat, messages } = await unwrapForOrpc(
          context.chats.getChat(input.parentId),
          ERROR_CODES,
        );
        if (
          messages.find((row) => row.id === input.messageId)?.sdkUuid === null
        ) {
          await context.chatService.recoverCodexAnchors(chat, messages);
        }
        const actionId = input.selectBranch
          ? undefined
          : input.sideRecommendationActionId;
        if (
          input.retryRecommendationFromChatId !== undefined &&
          actionId === undefined
        ) {
          throw new ORPCError("BAD_REQUEST", {
            message: "再実行するサイドチャットの候補を指定してください。",
          });
        }
        // この検査から分岐・実行履歴の記録まで同期的に行う。
        // 別ウィンドウから同時に押しても、先に受理した実行を重複して起動しない。
        if (actionId !== undefined) {
          const history = context.chatRecommendations?.listHistory(
            input.parentId,
          );
          if (history !== undefined && Result.isFailure(history))
            throw toOrpcError(history.error, ERROR_CODES);
          const previous =
            history === undefined
              ? undefined
              : latestSideRecommendationRun(
                  context.chats,
                  history.value,
                  input.parentId,
                  actionId,
                );
          if (
            !canRetrySideRecommendation(
              previous,
              input.retryRecommendationFromChatId,
            )
          ) {
            throw new ORPCError("CONFLICT", {
              message:
                "推奨アクションの実行状態が変わりました。状態を確認してから操作してください。",
            });
          }
        }
        const branched = context.chatService.branch({
          agent: input.agent,
          parentId: input.parentId,
          messageId: input.messageId,
          branchId: input.branchId,
          selectBranch: input.selectBranch,
          sideDelivery: input.sideDelivery,
          sideRecommendationActionId: actionId,
          message: input.message as Parameters<
            ChatService["send"]
          >[0]["message"],
          model: input.model,
          effort: input.effort,
          fastMode: input.fastMode,
        });
        if (Result.isSuccess(branched) && actionId !== undefined) {
          context.chatRecommendations?.recordRun(actionId, input.branchId);
        }
        await unwrapForOrpc(branched, ERROR_CODES);
        return { chatId: input.branchId };
      }),
    openGeminiTab: base.handler(() => openGeminiTab()),
    recordGemini: base
      .input(
        z.object({
          chatId: z.string().min(1),
          question: z.string().min(1),
          content: z.string().min(1),
          key: z.string().nullable(),
        }),
      )
      .handler(async ({ context, input }) => {
        const message = geminiMessage(crypto.randomUUID(), {
          question: input.question,
          content: input.content,
          tracking: !!input.key,
          openedAt: Date.now(),
        });
        await unwrapForOrpc(
          context.chats.saveMessage(
            input.chatId,
            message,
            makeTitle(input.question),
          ),
          ERROR_CODES,
        );
        if (input.key)
          void trackGeminiTab(
            input.key,
            context.chats,
            input.chatId,
            message.id,
          );
        return message;
      }),
    geminiUrl: base
      .input(
        z.object({
          chatId: z.string().min(1),
          messageId: z.string().min(1),
          url: z.string().trim().refine(isGeminiConversation).optional(),
        }),
      )
      .handler(async ({ context, input }) => {
        const found = await unwrapForOrpc(
          context.chats.getChat(input.chatId),
          ERROR_CODES,
        );
        const row = found.messages.find((m) => m.id === input.messageId);
        const data = row && geminiQuestionOf(row);
        if (!data) throw new ORPCError("NOT_FOUND");
        if (input.url) {
          return unwrapForOrpc(
            context.chats.updateGeminiMessageUrl(
              input.chatId,
              input.messageId,
              input.url,
              { overwrite: true },
            ),
            ERROR_CODES,
          );
        }
        return data.url ?? null;
      }),
    deleteGemini: base
      .input(
        z.object({
          chatId: z.string().min(1),
          messageId: z.string().min(1),
        }),
      )
      .handler(async ({ context, input }) => {
        stopTrackingGeminiMessage(input.messageId);
        return unwrapForOrpc(
          context.chats.deleteGeminiMessage(input.chatId, input.messageId),
          ERROR_CODES,
        );
      }),
    summarizeForGemini: base
      .input(
        z.object({
          chatId: z.string().min(1),
          untilMessageId: z.string().min(1),
        }),
      )
      .handler(async ({ context, input }) => {
        if (!context.branchMerger) throw new ORPCError("SERVICE_UNAVAILABLE");
        return unwrapForOrpc(
          context.branchMerger.summarizeForGemini(input),
          ERROR_CODES,
        );
      }),
    /**
     * 分岐のマージ（#481）の要約を作る。取り込み先と共有している履歴を除いた、取り込み元の回答まで終わった
     * やり取りを AI で要約して返す（まだ保存しない）。取り込める内容が無ければ NothingToMergeError。
     */
    summarizeBranch: base
      .input(
        z.object({
          sourceChatId: z.string().min(1),
          targetChatId: z.string().min(1),
        }),
      )
      .handler(async ({ context, input }) => {
        const merger = context.branchMerger;
        if (merger === undefined) {
          throw new ORPCError("SERVICE_UNAVAILABLE", {
            message: "この環境では分岐を要約できません。",
          });
        }
        return unwrapForOrpc(merger.summarize(input), ERROR_CODES);
      }),
    /**
     * プレビューで確かめた要約を、取り込み先の末尾に「分岐から取り込んだ要約」として足す（#481）。
     * 回答の生成は始めない。同じ範囲をもう取り込んでいれば、足さずにそれを返す。
     */
    mergeBranch: base
      .input(
        z.object({
          sourceChatId: z.string().min(1),
          targetChatId: z.string().min(1),
          fromMessageId: z.string().min(1),
          untilMessageId: z.string().min(1),
          summary: z.string().trim().min(1).max(20_000),
        }),
      )
      .handler(async ({ context, input }) => {
        const merger = context.branchMerger;
        if (merger === undefined) {
          throw new ORPCError("SERVICE_UNAVAILABLE", {
            message: "この環境では分岐をマージできません。",
          });
        }
        return unwrapForOrpc(merger.merge(input), ERROR_CODES);
      }),
    /** 最後の回答を作り直す（直前のターンから fork する）。 */
    regenerate: base
      .input(z.object({ chatId: z.string().min(1) }))
      .output(chunkIterator)
      .handler(async ({ context, input, signal }) => {
        const compacting = context.chatService.interruptCompaction(
          input.chatId,
        );
        if (compacting !== undefined) await compacting;
        const runner = await unwrapForOrpc(
          context.chatService.regenerate(input.chatId),
          ERROR_CODES,
        );
        return subscribe(runner, signal);
      }),
    /** ユーザー発話を書き換えて、そこから生成し直す。以降のメッセージは消える。 */
    edit: base
      .input(
        z.object({
          chatId: z.string().min(1),
          messageId: z.string().min(1),
          text: z.string().trim().min(1),
        }),
      )
      .output(chunkIterator)
      .handler(async ({ context, input, signal }) => {
        const compacting = context.chatService.interruptCompaction(
          input.chatId,
        );
        if (compacting !== undefined) await compacting;
        const runner = await unwrapForOrpc(
          context.chatService.edit({
            chatId: input.chatId,
            messageId: input.messageId,
            parts: [{ type: "text", text: input.text }],
          }),
          ERROR_CODES,
        );
        return subscribe(runner, signal);
      }),
    /** 生成中なら最初から流し直す。生成中でなければすぐに終わる。 */
    reconnect: base
      .input(z.object({ chatId: z.string().min(1) }))
      .output(chunkIterator)
      .handler(async function* ({ context, input, signal }) {
        const runner = context.chatService.reconnect(input.chatId);
        if (runner !== undefined) {
          yield* subscribe(runner, signal);
        }
      }),
    /** 生成を止める。 */
    stop: base
      .input(z.object({ chatId: z.string().min(1) }))
      .handler(({ context, input }) => ({
        stopped: context.chatService.stop(input.chatId),
      })),
  },
  approvals: {
    pendingForNote: base
      .input(chatId)
      .handler(({ context, input }) =>
        context.chatService.noteApprovals.pendingFor(input.id),
      ),
    /**
     * ツール実行の承認要求に答える。AskUserQuestion（#422）には、answers（質問文 → 答え）で答えるか、
     * unanswered（答えずに閉じた）で返す。
     */
    respond: base
      .input(
        z.union([
          z.object({
            chatId: z.string().min(1),
            approvalId: z.string().min(1),
            note: z.boolean().optional(),
            behavior: z.enum(["allow", "deny"]),
            message: z.string().max(1000).optional(),
            /** 許可するときに、カードのフォルダを会話に足す（#513）。 */
            grantDirectories: z.boolean().optional(),
          }),
          z.object({
            chatId: z.string().min(1),
            approvalId: z.string().min(1),
            note: z.boolean().optional(),
            answers: z.record(z.string().max(4000), z.string().max(4000)),
          }),
          z.object({
            chatId: z.string().min(1),
            approvalId: z.string().min(1),
            note: z.boolean().optional(),
            unanswered: z.enum(["dismissed", "replied_in_chat"]),
          }),
        ]),
      )
      .handler(async ({ context, input }) => {
        await unwrapForOrpc(
          (input.note
            ? context.chatService.noteApprovals
            : context.approvals
          ).respond(input),
          ERROR_CODES,
        );
        return { ok: true as const };
      }),
  },
};

export type Router = typeof router;
