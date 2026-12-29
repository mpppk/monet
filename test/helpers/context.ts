import type { SDKRateLimitInfo } from "@anthropic-ai/claude-agent-sdk";
import { Result } from "@praha/byethrow";
import type { AgentStatuses } from "../../src/agents/status.ts";
import { createAnswerSummarizer } from "../../src/chat/answer-summary.ts";
import { createApprovalBroker } from "../../src/chat/approval-broker.ts";
import { createBranchMerger } from "../../src/chat/branch-merge.ts";
import { createChatService } from "../../src/chat/chat-service.ts";
import {
  createQueueDispatcher,
  type QueueDispatcher,
} from "../../src/chat/queue-dispatcher.ts";
import { normalizeRateLimit } from "../../src/chat/rate-limit.ts";
import { RunnerRegistry } from "../../src/chat/runner-registry.ts";
import { createSessionSync } from "../../src/chat/session-sync.ts";
import { createTaskContextBuilder } from "../../src/chat/task-context.ts";
import { createThreadRetitler } from "../../src/chat/thread-title.ts";
import { createClaudeStatus } from "../../src/claude/status.ts";
import { createChatRepository } from "../../src/db/chat-repository.ts";
import { createEnvironmentRepository } from "../../src/db/environment-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import { createPreferencesRepository } from "../../src/db/preferences-repository.ts";
import { createQueueRepository } from "../../src/db/queue-repository.ts";
import { createRateLimitRepository } from "../../src/db/rate-limit-repository.ts";
import { createRecommendationFeedbackRepository } from "../../src/db/recommendation-feedback-repository.ts";
import { createSearchRepository } from "../../src/db/search-repository.ts";
import { createTagRepository } from "../../src/db/tag-repository.ts";
import { createTaskRepository } from "../../src/db/task-repository.ts";
import { createUsageRepository } from "../../src/db/usage-repository.ts";
import { createWikiHistoryRepository } from "../../src/db/wiki-history-repository.ts";
import { createWikiRepository } from "../../src/db/wiki-repository.ts";
import {
  createClaudeCode,
  type QueryFunction,
} from "../../src/provider/index.ts";
import type { RouterContext } from "../../src/router.ts";
import { createPresence } from "../../src/server/presence.ts";
import {
  createAutoTagger,
  environmentOfTask,
} from "../../src/task/auto-tags.ts";
import {
  createChatRecommendationRepository,
  createChatRecommendationService,
} from "../../src/task/chat-recommendations.ts";
import { createTaskToolServers } from "../../src/task/chat-tools.ts";
import { startsRequested } from "../../src/task/cos-auto-entries.ts";
import { recordDailyChange } from "../../src/task/cos-daily.ts";
import { discardAnswers } from "../../src/task/cos-delegations.ts";
import {
  type COS_EVENT_TIMING,
  type CosEvents,
  createCosEvents,
} from "../../src/task/cos-events.ts";
import {
  createCosMessageHold,
  createCosToolGate,
} from "../../src/task/cos-tools.ts";
import { createLinkLabeler } from "../../src/task/link-labels.ts";
import { createQueueResumer } from "../../src/task/queue-resume.ts";
import {
  createRecommendationRepository,
  createRecommendationService,
} from "../../src/task/recommendations.ts";
import {
  createTaskDrafter,
  type PageContent,
} from "../../src/task/task-draft.ts";
import { createTaskThreadNoteWriterForDb } from "../../src/task/thread-notes.ts";
import { createThreadSubmit } from "../../src/task/thread-requests.ts";
import { createUsageRecorder } from "../../src/usage/recorder.ts";
import { createTermPageWriter } from "../../src/wiki/auto-terms.ts";
import {
  createWikiContextBuilder,
  createWikiPageReader,
} from "../../src/wiki/context.ts";
import { createWikiPageGenerator } from "../../src/wiki/page-generation.ts";
import { createWikiToolServers } from "../../src/wiki/tools.ts";
import { createFakeSessions } from "./fake-sessions.ts";

/** テストでの Claude Code 以外の AI の状態（#265）。 */
export const TEST_AGENTS: AgentStatuses = {
  codex: {
    state: "ready",
    models: [
      {
        value: "gpt-test",
        displayName: "GPT Test",
        description: "",
        supportsEffort: true,
        supportedEffortLevels: ["low", "medium", "high"],
      },
    ],
  },
  copilot: {
    state: "unavailable",
    reason: "GitHub Copilot CLI（`copilot`）が見つかりません。",
    setup: ["GitHub Copilot CLI をインストールする"],
  },
};

/**
 * インメモリ DB と、差し替えた query() を使うルータのコンテキストを作る。
 * query を省略すると、呼ばれたら例外にする。
 */
export const createTestContext = (
  options: {
    query?: QueryFunction;
    claudeModels?: import("@anthropic-ai/claude-agent-sdk").ModelInfo[];
    steering?: boolean;
    /** CoS から担当への送信（#1237）も使えるようにする。 */
    cosSend?: boolean;
    maxConcurrent?: number;
    /** タグの自動割り当てのモデル呼び出し。指定するとタスクの作成後に割り当てる（#361）。 */
    assignTags?: (prompt: string) => Promise<string>;
    /**
     * 関連リンクの表示名のモデル呼び出し。指定すると、表示名なしで保存したリンクに付ける（#400）。
     * ページのタイトルは fetchPageTitle で返す（省略すると取れない扱い）。
     */
    labelLinks?: (prompt: string) => Promise<string>;
    /** URL からのタスクの下書きのモデル呼び出しとページの本文（#402）。省略すると下書きは作れない。 */
    draftTask?: (prompt: string) => Promise<string>;
    fetchPage?: (url: string) => Promise<PageContent | undefined>;
    fetchPageTitle?: (url: string) => Promise<string | undefined>;
    /** 用語抽出のモデル呼び出し。指定すると回答後に用語ページを作る（#80）。 */
    extract?: (prompt: string) => Promise<string>;
    /** 回答の要約のモデル呼び出し。指定すると回答後に要約を作る。 */
    summarize?: (prompt: string) => Promise<string>;
    /** フォルダを選ぶダイアログ。省略するとキャンセルした扱い。 */
    pickDirectory?: RouterContext["pickDirectory"];
    /** 選択範囲からのページ生成のモデル呼び出し。省略すると、呼ばれたら失敗する。 */
    generatePage?: Parameters<typeof createWikiPageGenerator>[0]["generate"];
    /**
     * タスクと環境の情報を参照情報として渡す（#186）。既定では渡さない
     * （ほかのテストが送ったプロンプトをそのまま比べられるように）。
     */
    taskContext?: boolean;
    /** 回答のあとにコンテキストの使用量を取る（#245）。既定では取らない。 */
    contextUsage?: boolean;
    sessionReader?: import("../../src/claude/sessions.ts").SessionReader;
    prepareTeleportCheckout?: RouterContext["prepareTeleportCheckout"];
    /** 回答が正常に終わって保存されたとき（#264）。 */
    onAnswerSaved?: (event: { chatId: string; messageId: string }) => void;
    /** Claude Code 以外の AI の状態（#265）。既定では Codex を使え、Copilot は未導入。 */
    agents?: AgentStatuses;
    /** 分岐のマージの要約のモデル呼び出し（#481）。省略すると、呼ばれたら失敗する。 */
    summarizeBranch?: (prompt: string) => Promise<string>;
    databasePath?: string;
    /** スレッドのタイトルの付け直しのモデル呼び出し（#547）。省略すると、呼ばれたら失敗する。 */
    generateThreadTitle?: (prompt: string) => Promise<string>;
    /** タスクの推奨アクションのモデル呼び出し（#437・#483）。省略すると推奨アクションを使わない。 */
    recommend?: (prompt: string) => Promise<string>;
    /** スレッドの推奨アクションのモデル呼び出し。省略するとスレッドの推奨アクションを使わない。 */
    recommendChat?: (prompt: string) => Promise<string>;
    /** プロバイダーごとの LanguageModel を差し替える。 */
    languageModel?: Parameters<typeof createChatService>[0]["languageModel"];
    readLegacyCodexTurns?: Parameters<
      typeof createChatService
    >[0]["readLegacyCodexTurns"];
    /** macOS でスリープ防止設定がオフのとき true（#848）。 */
    shouldSuggestPreventIdleSleep?: () => boolean;
    /** 回答の保存と、保存できなかった記録をやり直す間隔。 */
    saveRetryDelays?: { answer: readonly number[]; mark: readonly number[] };
    /** streamText のエラーログ出力（#848）。 */
    onStreamError?: (error: unknown) => void;
    /** 担当の状況で CoS を起動する（#1244）。待ち時間などをここで縮める。 */
    cosEvents?: Partial<typeof COS_EVENT_TIMING>;
    /** 1 日 1 回の報告（#1261）の時刻を動かす時計。タイムゾーンは Asia/Tokyo にする。 */
    cosNow?: () => number;
  } = {},
) => {
  const opened = openDatabase(options.databasePath ?? ":memory:");
  if (Result.isFailure(opened)) {
    throw opened.error;
  }
  const chats = createChatRepository(opened.value.db);
  const tasks = createTaskRepository(opened.value.db, {
    onProgressSaved: createTaskThreadNoteWriterForDb(opened.value.db),
    onTaskCreated: (task, origin) =>
      recordDailyChange(opened.value.db, undefined, task, origin),
  });
  const environments = createEnvironmentRepository(opened.value.db);
  const wiki = createWikiRepository(opened.value.db);
  const wikiHistory = createWikiHistoryRepository(opened.value.db);
  const queue = createQueueRepository(opened.value.db);
  const rateLimits = createRateLimitRepository(opened.value.db);
  // 使用量の記録（#489）。会話の回答を記録する
  const usage = createUsageRepository(opened.value.db);
  const recommendationFeedback = createRecommendationFeedbackRepository(
    opened.value.db,
  );
  const usageRecorder = createUsageRecorder({ repository: usage });
  const onRateLimit = (info: SDKRateLimitInfo) => {
    rateLimits.save(normalizeRateLimit(info, Date.now()));
  };
  let queueDispatcher: QueueDispatcher | undefined;
  let cosEvents: CosEvents | undefined;
  const registry = new RunnerRegistry({
    maxConcurrent: options.maxConcurrent,
  });
  const presence = createPresence();
  // 本番（serve.ts）と同じく、会話とノートの承認で許可を共有する
  const grantedApps = new Map();
  const noteApprovals = createApprovalBroker({ grantedApps });
  const approvals = createApprovalBroker({
    grantedApps,
    onPendingChange: (chatId, count) => {
      chats.setStatus(chatId, count > 0 ? "awaiting_approval" : "running");
      presence.onApprovalCount(chatId, count);
      cosEvents?.onPendingChange(chatId);
    },
  });
  const query: QueryFunction =
    options.query ??
    (() => {
      throw new Error("query is not configured in this test");
    });
  /** 回答後に走った用語ページ作成（テストで完了を待つ）。 */
  const termJobs: Promise<unknown>[] = [];
  const writeTermPages =
    options.extract === undefined
      ? undefined
      : createTermPageWriter({
          tasks,
          wiki,
          extract: options.extract,
          descriptionOf: (taskId) => {
            const description = environments.descriptionOfTask(taskId);
            return Result.isSuccess(description)
              ? description.value
              : undefined;
          },
        });
  /** 回答後に走った要約（テストで完了を待つ）。 */
  const summaryJobs: Promise<unknown>[] = [];
  const summarizeAnswer =
    options.summarize === undefined
      ? undefined
      : createAnswerSummarizer({ chats, summarize: options.summarize });
  // ローカルの Claude Code セッションの代わり（#244・#724）
  const sessions = createFakeSessions(chats);
  const chatService = createChatService({
    claudeModels: () => options.claudeModels ?? [],
    ...(options.summarizeBranch
      ? { summarizeSideAnswer: options.summarizeBranch }
      : {}),
    chats,
    registry,
    ...(options.steering === true ? { queue } : {}),
    approvals,
    noteApprovals,
    onAnswerUsage: usageRecorder.recordAnswer,
    sessionReader: options.sessionReader ?? sessions.reader,
    ...(options.readLegacyCodexTurns === undefined
      ? {}
      : { readLegacyCodexTurns: options.readLegacyCodexTurns }),
    // Codex の会話も、差し替えた query() で答える（AI ごとの違いは provider のテストで確かめる）
    languageModel:
      options.languageModel ??
      ((
        modelId,
        {
          canUseTool,
          mcpServers,
          onContextUsage,
          onSubagentEvent,
          steering,
          appendSystemPrompt,
        },
      ) =>
        createClaudeCode({
          cwd: "/work",
          query,
          canUseTool,
          onRateLimit,
          ...(appendSystemPrompt === undefined ? {} : { appendSystemPrompt }),
          ...(mcpServers === undefined ? {} : { mcpServers }),
          ...(onSubagentEvent === undefined ? {} : { onSubagentEvent }),
          ...(steering === undefined ? {} : { steering }),
          // 入力を開けておく形になるので、使うテストだけで有効にする（#245）
          ...(options.contextUsage === true && onContextUsage !== undefined
            ? { onContextUsage }
            : {}),
        })(modelId)),
    taskTools: createTaskToolServers({
      cosDb: opened.value.db,
      tasks,
      environments,
      chats,
      wiki,
      tags: createTagRepository(opened.value.db),
      ...(options.cosSend === true
        ? {
            threads: {
              chats,
              submit: (request) =>
                createThreadSubmit({
                  chats,
                  tasks,
                  environments,
                  preferences: createPreferencesRepository(opened.value.db),
                  agents: () => TEST_AGENTS,
                  chatService,
                  queue,
                  dispatch: (id) => queueDispatcher?.dispatch(id),
                  cwd: "/work",
                })(request),
              resumeQueues: (request) => {
                if (queueDispatcher === undefined)
                  throw new Error("dispatcher");
                return createQueueResumer({
                  db: opened.value.db,
                  queue,
                  dispatcher: queueDispatcher,
                  hold: createCosMessageHold(opened.value.db),
                })(request);
              },
            },
          }
        : {}),
    }),
    refuseTool: createCosToolGate(opened.value.db),
    wikiTools: createWikiToolServers({ wiki, tasks, history: wikiHistory }),
    onWikiBatchFinish: (batchId, messageId) =>
      wikiHistory.attachAnswer(batchId, messageId),
    wikiContext: createWikiContextBuilder(wiki, tasks),
    cosStartsRequested: (env) => startsRequested(opened.value.db, env),
    onQuestionsDiscarded: (chatId, ids) =>
      discardAnswers(opened.value.db, chatId, ids),
    unassignedEnvironmentOf: (id) => {
      const found = environments.getEnvironment(id);
      return Result.isSuccess(found) ? found.value : undefined;
    },
    ...(options.taskContext === true
      ? { taskContext: createTaskContextBuilder(tasks, environments) }
      : {}),
    readWikiPage: createWikiPageReader(wiki, tasks),
    directoriesOf: (taskId) => {
      const directories = environments.directoriesOfTask(taskId);
      return Result.isSuccess(directories) ? directories.value : undefined;
    },
    onRunnerStart: (chatId) => cosEvents?.onRunnerStart(chatId),
    onSteer: (chatId, sender) => cosEvents?.onSteer(chatId, sender),
    onRestart: (chatId) => cosEvents?.onRestart(chatId),
    onAnswerUnsaved: (chatId) => queueDispatcher?.onAnswerUnsaved(chatId),
    onRunnerFinish: (chatId, outcome) => {
      const reported = cosEvents?.onRunnerFinish(chatId, outcome);
      queueDispatcher?.onRunnerFinish(
        chatId,
        reported && outcome !== "unsaved" ? "success" : outcome,
      );
    },
    ...(options.onAnswerSaved === undefined
      ? {}
      : { onAnswerSaved: options.onAnswerSaved }),
    ...(options.shouldSuggestPreventIdleSleep === undefined
      ? {}
      : {
          shouldSuggestPreventIdleSleep: options.shouldSuggestPreventIdleSleep,
        }),
    ...(options.saveRetryDelays === undefined
      ? {}
      : { saveRetryDelays: options.saveRetryDelays }),
    ...(options.onStreamError === undefined
      ? {}
      : { onStreamError: options.onStreamError }),
    ...(writeTermPages === undefined
      ? {}
      : {
          onAnswerComplete: (event) => {
            termJobs.push(writeTermPages(event));
          },
        }),
    ...(summarizeAnswer === undefined
      ? {}
      : {
          summarizeAnswer: (event) => {
            const job = summarizeAnswer(event);
            summaryJobs.push(job);
            return job;
          },
        }),
  });
  if (options.cosEvents !== undefined)
    cosEvents = createCosEvents({
      db: opened.value.db,
      registry,
      approvals,
      send: chatService.send,
      timing: options.cosEvents,
      ...(options.cosNow === undefined
        ? {}
        : { now: options.cosNow, timeZone: () => "Asia/Tokyo" }),
    });
  queueDispatcher = createQueueDispatcher({
    queue,
    registry,
    chatService,
    hold: createCosMessageHold(opened.value.db),
  });
  const preferences = createPreferencesRepository(opened.value.db);
  const tags = createTagRepository(opened.value.db);
  /** タスクの作成後に走ったタグの自動割り当て（テストで完了を待つ。#361）。 */
  const autoTagJobs: Promise<string[]>[] = [];
  /** 関連リンクの表示名の生成（テストで完了を待つ。#400）。 */
  const linkLabelJobs: Promise<string | undefined>[] = [];
  const { labelLinks, fetchPageTitle } = options;
  const labelLink =
    labelLinks === undefined
      ? undefined
      : createLinkLabeler({
          tasks,
          fetchTitle: fetchPageTitle ?? (async () => undefined),
          generate: labelLinks,
        });
  const { assignTags } = options;
  const autoTag =
    assignTags === undefined
      ? undefined
      : createAutoTagger({
          tasks,
          tags,
          environmentOf: (taskId) =>
            environmentOfTask(tasks, environments, taskId),
          enabled: () => {
            const enabled = preferences.autoTags();
            return Result.isSuccess(enabled) && enabled.value;
          },
          assign: assignTags,
        });
  const claude = createClaudeStatus(
    { found: true, path: "/usr/local/bin/claude" },
    {
      version: async () => "2.1.330",
      probe: async () =>
        Result.succeed({
          models: options.claudeModels ?? [
            {
              value: "default",
              displayName: "Default",
              description: "",
              supportsEffort: true,
              supportedEffortLevels: ["low", "medium", "high"],
            },
          ],
          account: { subscriptionType: "Claude Max" },
        }),
    },
  );
  const context: RouterContext = {
    ...(options.prepareTeleportCheckout === undefined
      ? {}
      : { prepareTeleportCheckout: options.prepareTeleportCheckout }),
    chats,
    tasks,
    environments,
    wiki,
    queue,
    queueDispatcher,
    search: createSearchRepository(opened.value.db),
    rateLimits,
    usage,
    recommendationFeedback,
    preferences,
    tags,
    ...(autoTag === undefined
      ? {}
      : {
          onTaskCreated: (taskId: string) => {
            autoTagJobs.push(autoTag(taskId));
          },
        }),
    ...(options.recommend === undefined
      ? {}
      : {
          recommendations: createRecommendationService({
            tasks,
            repository: createRecommendationRepository(opened.value.db),
            generate: options.recommend,
            onError: () => {},
          }),
        }),
    ...(options.recommendChat === undefined
      ? {}
      : {
          chatRecommendations: createChatRecommendationService({
            chats,
            tasks,
            repository: createChatRecommendationRepository(opened.value.db),
            generate: options.recommendChat,
            onError: () => {},
          }),
        }),
    ...(options.draftTask === undefined
      ? {}
      : {
          draftTask: createTaskDrafter({
            environments: environments.listEnvironments,
            fetchPage: options.fetchPage ?? (async () => undefined),
            generate: options.draftTask,
          }),
        }),
    ...(labelLink === undefined
      ? {}
      : {
          onUnlabeledLink: (link: {
            id: string;
            taskId: string;
            url: string;
          }) => {
            linkLabelJobs.push(labelLink(link));
          },
        }),
    presence,
    wikiHistory,
    chatService,
    approvals,
    claude,
    agents: {
      get: () => options.agents ?? TEST_AGENTS,
      ready: Promise.resolve(),
    },
    generateWikiPage: createWikiPageGenerator({
      tasks,
      chats,
      wiki,
      readWikiPage: createWikiPageReader(wiki, tasks),
      generate:
        options.generatePage ??
        (() => {
          throw new Error("generatePage is not configured in this test");
        }),
    }),
    cwd: "/work",
    pickDirectory:
      options.pickDirectory ??
      (async () => Result.succeed<string | null>(null)),
    sessionSync: createSessionSync({
      chats,
      reader: sessions.reader,
      launchDesktop: sessions.launchDesktop,
    }),
    branchMerger: createBranchMerger({
      chats,
      summarize:
        options.summarizeBranch ??
        (() => {
          throw new Error("summarizeBranch is not configured in this test");
        }),
      isRunning: (chatId) => registry.get(chatId) !== undefined,
    }),
    threadRetitler: createThreadRetitler({
      chats,
      generate:
        options.generateThreadTitle ??
        (() => {
          throw new Error("generateThreadTitle is not configured in this test");
        }),
    }),
  };
  return {
    context,
    chats,
    tasks,
    environments,
    wiki,
    wikiHistory,
    queue,
    rateLimits,
    usage,
    recommendationFeedback,
    termJobs,
    summaryJobs,
    tags,
    autoTagJobs,
    linkLabelJobs,
    registry,
    chatService,
    approvals,
    cosEvents,
    sessions,
    sqlite: opened.value.sqlite,
    db: opened.value.db,
  };
};
