#!/usr/bin/env bun

/**
 * E2E テスト用のサーバ。インメモリ DB と台本どおりに応答するモック query() で、本物の UI を配信する。
 *
 *   bun test/e2e/server.ts   （playwright.config.ts の webServer から起動される）
 */
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { SDKRateLimitInfo } from "@anthropic-ai/claude-agent-sdk";
import { Result } from "@praha/byethrow";
import { generateText } from "ai";
import {
  ANSWER_SUMMARY_MODEL,
  ANSWER_SUMMARY_SETTINGS,
  createAnswerSummarizer,
} from "../../src/chat/answer-summary.ts";
import { createApprovalBroker } from "../../src/chat/approval-broker.ts";
import { createAutoCompactionScheduler } from "../../src/chat/auto-compaction.ts";
import {
  BRANCH_SUMMARY_MODEL,
  BRANCH_SUMMARY_SETTINGS,
  createBranchMerger,
} from "../../src/chat/branch-merge.ts";
import { createChatService } from "../../src/chat/chat-service.ts";
import { createClarificationQuestionExtractor } from "../../src/chat/clarification-questions.ts";
import {
  createQueueDispatcher,
  type QueueDispatcher,
} from "../../src/chat/queue-dispatcher.ts";
import {
  normalizeCodexRateLimits,
  normalizeRateLimit,
} from "../../src/chat/rate-limit.ts";
import { RunnerRegistry } from "../../src/chat/runner-registry.ts";
import { createSessionSync } from "../../src/chat/session-sync.ts";
import {
  createThreadWorkSummaries,
  THREAD_WORK_SUMMARY_MODEL,
  THREAD_WORK_SUMMARY_SETTINGS,
} from "../../src/chat/thread-work-summary.ts";
import type { TranscriptEntry } from "../../src/claude/sessions.ts";
import { createCosAuto } from "../../src/task/cos-auto.ts";
import { startsRequested } from "../../src/task/cos-auto-entries.ts";
import { recordDailyChange } from "../../src/task/cos-daily.ts";
import {
  createCosDelegations,
  discardAnswers,
} from "../../src/task/cos-delegations.ts";
import { createCosEvents } from "../../src/task/cos-events.ts";
import {
  createCosMessageHold,
  createCosToolGate,
} from "../../src/task/cos-tools.ts";
import { createQueueResumer } from "../../src/task/queue-resume.ts";
import { createReplyInbox } from "../../src/task/reply-inbox.ts";
import { createThreadSubmit } from "../../src/task/thread-requests.ts";

/** E2E のサーバで同時に生成できる会話の数。 */
const E2E_MAX_CONCURRENT = 3;

import { createTaskContextBuilder } from "../../src/chat/task-context.ts";
import {
  createThreadRetitler,
  createWikiThreadTitler,
  THREAD_RETITLE_SETTINGS,
  THREAD_TITLE_MODEL,
  THREAD_TITLE_SETTINGS,
} from "../../src/chat/thread-title.ts";
import { createChromeExtension } from "../../src/chrome-extension.ts";
import { createCloudSender } from "../../src/claude/cloud-thread.ts";
import { createClaudeStatus } from "../../src/claude/status.ts";
import {
  createAutoBackupService,
  defaultBackupDirectory,
} from "../../src/db/backup.ts";
import {
  createChatRepository,
  DatabaseError,
} from "../../src/db/chat-repository.ts";
import { createCloudThreadRepository } from "../../src/db/cloud-thread-repository.ts";
import { createEnvironmentRepository } from "../../src/db/environment-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import { createPreferencesRepository } from "../../src/db/preferences-repository.ts";
import { createQueueRepository } from "../../src/db/queue-repository.ts";
import { createRateLimitRepository } from "../../src/db/rate-limit-repository.ts";
import { createRecommendationFeedbackRepository } from "../../src/db/recommendation-feedback-repository.ts";
import { createRoutineRepository } from "../../src/db/routine-repository.ts";
import { createSearchRepository } from "../../src/db/search-repository.ts";
import { createTagRepository } from "../../src/db/tag-repository.ts";
import { createTaskAutoStartRepository } from "../../src/db/task-auto-start-repository.ts";
import { createTaskRepository } from "../../src/db/task-repository.ts";
import { createUsageRepository } from "../../src/db/usage-repository.ts";
import { createWikiHistoryRepository } from "../../src/db/wiki-history-repository.ts";
import { createWikiRepository } from "../../src/db/wiki-repository.ts";
import { LinkContentFetchError } from "../../src/links/content.ts";
import {
  type GitHubItemStatus,
  gitHubItemKey,
  parseGitHubItemUrl,
} from "../../src/links/github.ts";
import { createLinkPreviewService } from "../../src/links/preview.ts";
import { createCodex } from "../../src/provider/codex/codex-language-model.ts";
import { createClaudeCode } from "../../src/provider/index.ts";
import { router } from "../../src/router.ts";
import { patrolCos } from "../../src/routine/cos-patrol.ts";
import { createRoutineScheduler } from "../../src/routine/scheduler.ts";
import { createAnswerNotifier } from "../../src/server/answer-notification.ts";
import { createPresence } from "../../src/server/presence.ts";
import { startServer } from "../../src/server/server.ts";
import { createSlackIconCache } from "../../src/server/service-icons.ts";
import {
  createAutoStartRequester,
  createRecommendationStarter,
  createTaskAutoStarter,
  type TaskAutoStarter,
} from "../../src/task/auto-start.ts";
import {
  createAutoTagger,
  environmentOfTask,
  TAG_ASSIGNMENT_MODEL,
  TAG_ASSIGNMENT_SETTINGS,
} from "../../src/task/auto-tags.ts";
import { createBackgroundTaskDraftService } from "../../src/task/background-task-draft.ts";
import {
  CHAT_RECOMMENDATION_MODEL,
  CHAT_RECOMMENDATION_SETTINGS,
  createChatRecommendationRepository,
  createChatRecommendationService,
} from "../../src/task/chat-recommendations.ts";
import {
  createTaskToolServers,
  describeTaskToolApproval,
} from "../../src/task/chat-tools.ts";
import {
  createLinkLabeler,
  LINK_LABEL_MODEL,
  LINK_LABEL_SETTINGS,
} from "../../src/task/link-labels.ts";
import {
  createRecommendationRepository,
  createRecommendationService,
  RECOMMENDATION_MODEL,
  RECOMMENDATION_SETTINGS,
} from "../../src/task/recommendations.ts";
import { startSnoozeExpiry } from "../../src/task/snooze.ts";
import {
  createSnoozeSuggestionRepository,
  createSnoozeSuggestionService,
  SNOOZE_SUGGESTION_MODEL,
  SNOOZE_SUGGESTION_SETTINGS,
} from "../../src/task/snooze-suggestions.ts";
import {
  createTaskDrafter,
  TASK_DRAFT_MODEL,
  TASK_DRAFT_SETTINGS,
} from "../../src/task/task-draft.ts";
import {
  appendThreadNote,
  createTaskThreadNoteWriterForDb,
} from "../../src/task/thread-notes.ts";
import {
  createTaskRetitler,
  TASK_RETITLE_SETTINGS,
} from "../../src/task/title.ts";
import { createUsageRecorder } from "../../src/usage/recorder.ts";
import index from "../../src/web/index.html";
import { createTermPageWriter } from "../../src/wiki/auto-terms.ts";
import {
  createWikiContextBuilder,
  createWikiPageReader,
} from "../../src/wiki/context.ts";
import {
  createWikiPageGenerator,
  PAGE_GENERATION_MODEL,
  PAGE_GENERATION_SETTINGS,
} from "../../src/wiki/page-generation.ts";
import {
  createPageQaWriter,
  PAGE_QA_MODEL,
  PAGE_QA_SETTINGS,
} from "../../src/wiki/page-qa.ts";
import { createRelationGraphService } from "../../src/wiki/relation-graph-service.ts";
import {
  TERM_EXTRACTION_MODEL,
  TERM_EXTRACTION_SETTINGS,
} from "../../src/wiki/terms.ts";
import { createWikiToolServers } from "../../src/wiki/tools.ts";
import {
  CODEX_COMPUTER_USE_FIXTURE_MODEL,
  createCodexComputerUseFixture,
} from "../helpers/codex-computer-use-fixture.ts";
import {
  CODEX_DIRECTIVES_FIXTURE_MODEL,
  spawnCodexDirectivesFixture,
} from "../helpers/codex-directives-fixture.ts";
import {
  CODEX_WRITER_FIXTURE_MODEL,
  createCodexWriterFixture,
} from "../helpers/codex-writer-fixture.ts";
import { TEST_AGENTS } from "../helpers/context.ts";
import { createFakeSessions } from "../helpers/fake-sessions.ts";
import { createScriptedQuery } from "./scripted-query.ts";

export const E2E_PORT = Number(process.env.E2E_PORT ?? 45200);
export const E2E_TOKEN = "e2e-token";
/** E2E_NO_AUTH=1 なら、トークンを要求しないモード（MONET_NO_AUTH=1 相当）で起動する。 */
const NO_AUTH = process.env.E2E_NO_AUTH === "1";
const agents =
  process.env.E2E_COPILOT_READY === "1"
    ? {
        ...TEST_AGENTS,
        copilot: {
          state: "ready" as const,
          models: [
            {
              value: "copilot-test",
              displayName: "Copilot Test",
              description: "",
              supportsEffort: false,
              supportedEffortLevels: [],
            },
          ],
        },
      }
    : TEST_AGENTS;

const dbPath = process.env.E2E_DB_PATH || ":memory:";
const opened = openDatabase(dbPath);
if (Result.isFailure(opened)) throw opened.error;
const defaultBackupDir =
  process.env.E2E_BACKUP_DIR ||
  (dbPath === ":memory:"
    ? mkdtempSync(path.join(realpathSync(tmpdir()), "monet-e2e-backups-"))
    : defaultBackupDirectory(dbPath));
const autoBackup = createAutoBackupService({
  db: opened.value.db,
  sqlite: opened.value.sqlite,
  defaultDirectory: defaultBackupDir,
});
const chats = createChatRepository(opened.value.db);
// 「保存できない回答」と書いた質問への回答だけ、ロックの競合が続いたように保存を失敗させる
const failingSaves = new Set<string>();
const saveMessage = chats.saveMessage;
chats.saveMessage = (chatId, message, title) => {
  if (message.role === "user") {
    if (JSON.stringify(message.parts).includes("保存できない回答"))
      failingSaves.add(chatId);
    else failingSaves.delete(chatId);
  } else if (
    failingSaves.has(chatId) &&
    !JSON.stringify(message.parts).includes("data-thread-note")
  )
    return Result.fail(
      new DatabaseError({
        cause: Object.assign(new Error("database is locked"), {
          code: "SQLITE_BUSY",
        }),
      }),
    );
  return saveMessage(chatId, message, title);
};
let refreshTaskCompaction: ((taskId: string) => void) | undefined;
const writeTaskThreadNote = createTaskThreadNoteWriterForDb(opened.value.db);
const tasks = createTaskRepository(opened.value.db, {
  onArchivedChanged: (taskId) => refreshTaskCompaction?.(taskId),
  onTaskCreated: (task, origin) =>
    recordDailyChange(opened.value.db, undefined, task, origin),
  onProgressSaved: (before, after, origin) => {
    if ((before.status === "done") !== (after.status === "done")) {
      refreshTaskCompaction?.(after.id);
    }
    writeTaskThreadNote(before, after, origin);
  },
});
startSnoozeExpiry(tasks);
const environments = createEnvironmentRepository(opened.value.db);
const wiki = createWikiRepository(opened.value.db);
const relationGraphs = createRelationGraphService(
  opened.value.db,
  async (prompt) => {
    const input = JSON.parse(prompt) as {
      task: string;
      notes: { noteId: string; title: string; body: string }[];
      changed?: { after?: { label: string } }[];
    };
    const note = input.notes.find(({ title }) => title === "目標メモ");
    const plan = input.notes.find(({ title }) => title === "施策メモ");
    if (!note || !plan) return "[]";
    const label = note.body.split("\n")[0] ?? "";
    const target = (next: string, quote: string) => ({
      kind: "node",
      id: "target",
      label: next,
      inferred: false,
      evidence: [{ noteId: note.noteId, quote }],
    });
    if (input.task.startsWith("関係図を作成"))
      return JSON.stringify([
        target(label, label),
        {
          kind: "node",
          id: "plan",
          label: "登録フロー改善",
          inferred: false,
          evidence: [{ noteId: plan.noteId, quote: "登録フロー改善" }],
        },
        {
          kind: "edge",
          id: "effect",
          from: "plan",
          to: "target",
          label: "改善する",
          inferred: false,
          evidence: [{ noteId: plan.noteId, quote: "登録フロー改善" }],
        },
      ]);
    if (input.task.startsWith("ノートの更新"))
      return JSON.stringify([{ op: "put", item: target(label, label) }]);
    return JSON.stringify([
      {
        itemId: "target",
        noteId: note.noteId,
        before: label,
        after: input.changed?.[0]?.after?.label ?? label,
      },
    ]);
  },
);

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
  rateLimits.save(normalizeRateLimit(info, Date.now()), "claude-code");
};
// Codex の利用枠モック（#549）。回答完了ごとに利用率とリセット時刻を進める
let codexRateLimitStep = 0;
const codexRateLimitSnapshot = (step: number) => {
  const now = Date.now();
  const baseResetSec = Math.floor((now + 3 * 60 * 60 * 1000) / 1000);
  const weeklyResetSec = Math.floor((now + 5 * 24 * 60 * 60 * 1000) / 1000);
  return normalizeCodexRateLimits(
    {
      rateLimits: {
        limitId: "codex",
        primary: {
          usedPercent: Math.min(95, 25 + step * 7),
          windowDurationMins: 300,
          resetsAt: baseResetSec + step * 600,
        },
        secondary: {
          usedPercent: Math.min(95, 40 + step * 5),
          windowDurationMins: 10080,
          resetsAt: weeklyResetSec,
        },
      },
    },
    now,
  );
};
let queueDispatcher: QueueDispatcher | undefined;
const autoStarts = createTaskAutoStartRepository(opened.value.db);
let autoStarter: TaskAutoStarter | undefined;
const requestAutoStart = createAutoStartRequester({
  enabled: () => {
    const enabled = preferences.startGoalOnCreate();
    return Result.isSuccess(enabled) && enabled.value;
  },
  autoStarts,
  onRequested: (taskId) => void autoStarter?.start(taskId),
});
// タブの知らせが短い間隔で切れるようにし、前のテストのタブをすぐにアクティブでないとみなす（#350）
const presence = createPresence({ ttlMs: 3000 });
const notifyAnswer = createAnswerNotifier({
  chats,
  offerToBrowser: presence.offerAnswerNotice,
  isActive: presence.anyActive,
});
const approvals = createApprovalBroker({
  onPendingChange: (chatId, count) => {
    chats.setStatus(chatId, count > 0 ? "awaiting_approval" : "running");
    presence.onApprovalCount(chatId, count);
    try {
      replyInbox.sync(chatId);
    } catch {
      console.warn("返事待ちを更新できませんでした");
    }
    cosEvents.onPendingChange(chatId);
  },
  describe: describeTaskToolApproval({
    tasks,
    environments,
    chats,
    cosDb: opened.value.db,
  }),
});
const writerFixture = createCodexWriterFixture();
const computerUseFixture = createCodexComputerUseFixture();
// Claude Desktop で開くと、Desktop で質問と回答を 1 組足したことにする（#244）
const sessions = createFakeSessions(chats);
sessions.setOnLaunch((sessionId) => {
  // 長い会話を Desktop で開くと、Desktop がすぐにコンパクションする（#724）。
  // 最初の質問に「Desktop でコンパクション」を含む会話で再現する
  const chat = chats.listChats();
  const compacting =
    Result.isSuccess(chat) &&
    chat.value.some((row) => {
      if (row.sessionId !== sessionId) return false;
      const found = chats.getChat(row.id);
      return (
        Result.isSuccess(found) &&
        JSON.stringify(found.value.messages[0]?.parts ?? []).includes(
          "Desktop でコンパクション",
        )
      );
    });
  if (compacting) sessions.compact(sessionId);
  sessions.appendExternal(sessionId, "Desktop で足した質問");
});
// 実物の CLI と同じく、今の会話の鎖に無い位置からは再開できない（#724）
const teleportTranscripts = new Map<string, TranscriptEntry[]>();
const query = createScriptedQuery({
  onTeleportAnswer: ({ sessionId, question, assistantUuid }) => {
    teleportTranscripts.set(sessionId, [
      {
        type: "user",
        uuid: "cloud-q",
        message: { content: "クラウド側の質問" },
      },
      {
        type: "assistant",
        uuid: "cloud-a",
        message: { content: "クラウド側の回答" },
      },
      { type: "user", uuid: "local-q", message: { content: question } },
      {
        type: "assistant",
        uuid: assistantUuid,
        message: { content: "ローカル側の回答" },
      },
    ]);
  },
  isOnChain: (sessionId, uuid) =>
    !sessions.has(sessionId) || sessions.isOnChain(sessionId, uuid),
});
const termModel = createClaudeCode({
  cwd: "/e2e",
  query,
  ...TERM_EXTRACTION_SETTINGS,
})(TERM_EXTRACTION_MODEL);
const writeTermPages = createTermPageWriter({
  tasks,
  wiki,
  descriptionOf: (taskId) => {
    const description = environments.descriptionOfTask(taskId);
    return Result.isSuccess(description) ? description.value : undefined;
  },
  extract: async (prompt) =>
    (await generateText({ model: termModel, prompt })).text,
});
const summaryModel = createClaudeCode({
  cwd: "/e2e",
  query,
  ...ANSWER_SUMMARY_SETTINGS,
})(ANSWER_SUMMARY_MODEL);
const summarizeAnswer = createAnswerSummarizer({
  chats,
  summarize: async (prompt) =>
    (await generateText({ model: summaryModel, prompt })).text,
});
const workSummaryModel = createClaudeCode({
  cwd: "/e2e",
  query,
  ...THREAD_WORK_SUMMARY_SETTINGS,
})(THREAD_WORK_SUMMARY_MODEL);
const workSummaries = createThreadWorkSummaries({
  db: opened.value.db,
  chats,
  origin: () => `http://127.0.0.1:${E2E_PORT}`,
  summarize: async (prompt) =>
    (await generateText({ model: workSummaryModel, prompt })).text,
});
const pageModel = createClaudeCode({
  cwd: "/e2e",
  query,
  ...PAGE_GENERATION_SETTINGS,
})(PAGE_GENERATION_MODEL);
const generateWikiPage = createWikiPageGenerator({
  tasks,
  chats,
  wiki,
  readWikiPage: createWikiPageReader(wiki, tasks),
  generate: async (prompt) =>
    (await generateText({ model: pageModel, prompt })).text,
});
const threadTitleModel = createClaudeCode({
  cwd: "/e2e",
  query,
  ...THREAD_TITLE_SETTINGS,
})(THREAD_TITLE_MODEL);
const wikiThreadTitler = createWikiThreadTitler({
  chats,
  generate: async (prompt) =>
    (await generateText({ model: threadTitleModel, prompt })).text,
});
const threadRetitleModel = createClaudeCode({
  cwd: "/e2e",
  query,
  ...THREAD_RETITLE_SETTINGS,
})(THREAD_TITLE_MODEL);
const taskRetitleModel = createClaudeCode({
  cwd: "/e2e",
  query,
  ...TASK_RETITLE_SETTINGS,
})(THREAD_TITLE_MODEL);
const pageQaModel = createClaudeCode({
  cwd: "/e2e",
  query,
  ...PAGE_QA_SETTINGS,
})(PAGE_QA_MODEL);
const writePageQa = createPageQaWriter({
  chats,
  wiki,
  generate: async (prompt) =>
    (await generateText({ model: pageQaModel, prompt })).text,
});
// 同時に生成できる数の上限の表示を確かめるため、E2E では既定（10）より少なくする
const registry = new RunnerRegistry({ maxConcurrent: E2E_MAX_CONCURRENT });
const routineRepository = createRoutineRepository(opened.value.db);
const FAST_MODEL = {
  value: "claude-opus-5-5",
  displayName: "Opus 5.5",
  description: "",
  supportsFastMode: true,
};
const replyInbox = createReplyInbox(opened.value.db, approvals);
const chatService = createChatService({
  claudeModels: () => [FAST_MODEL],
  onAnswerUsage: usageRecorder.recordAnswer,
  sessionReader: {
    ...sessions.reader,
    messages: async (sessionId, dir) =>
      teleportTranscripts.get(sessionId) ??
      (await sessions.reader.messages(sessionId, dir)),
  },
  chats,
  registry,
  queue,
  approvals,
  languageModel: (modelId, options) =>
    modelId === CODEX_WRITER_FIXTURE_MODEL && options.agent === "codex"
      ? createCodex({ spawn: writerFixture.spawn })(modelId)
      : modelId === CODEX_COMPUTER_USE_FIXTURE_MODEL &&
          options.agent === "codex"
        ? createCodex({
            spawn: computerUseFixture.spawn,
            canUseTool: options.canUseTool,
          })(modelId)
        : modelId === CODEX_DIRECTIVES_FIXTURE_MODEL &&
            options.agent === "codex"
          ? createCodex({ spawn: spawnCodexDirectivesFixture })(modelId)
          : createClaudeCode({
              cwd: "/e2e",
              query,
              onRateLimit:
                options?.agent === "codex"
                  ? () => {
                      codexRateLimitStep += 1;
                    }
                  : onRateLimit,
              ...options,
            })(modelId),
  refuseTool: createCosToolGate(opened.value.db),
  taskTools: createTaskToolServers({
    cosDb: opened.value.db,
    routines: routineRepository,
    threads: {
      chats,
      submit: (request) => submitThread(request),
      resumeQueues: (request) => resumeQueues(request),
    },
    tasks,
    environments,
    chats,
    workSummaries,
    isRoutineChat: (id) => {
      const found = routineRepository.hasRun(id);
      return Result.isSuccess(found) && found.value;
    },
    wiki,
    tags: createTagRepository(opened.value.db),
    // 「タスク作成時に作業を開始」を、会話のツールで作ったタスクにも適用する（#503）
    requestAutoStart,
  }),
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
  taskContext: createTaskContextBuilder(tasks, environments),
  readWikiPage: createWikiPageReader(wiki, tasks),
  directoriesOf: (taskId) => {
    const directories = environments.directoriesOfTask(taskId);
    return Result.isSuccess(directories) ? directories.value : undefined;
  },
  taskDirectoriesOf: (taskId) => {
    const directories = tasks.additionalDirectoriesOf(taskId);
    return Result.isSuccess(directories) ? directories.value : [];
  },
  onRunnerStart: (chatId) => cosEvents.onRunnerStart(chatId),
  onSteer: (chatId, sender) => cosEvents.onSteer(chatId, sender),
  onAnswerUnsaved: (chatId) => queueDispatcher?.onAnswerUnsaved(chatId),
  onRunnerFinish: (chatId, outcome, automatic) => {
    const reported =
      automatic !== true && cosEvents.onRunnerFinish(chatId, outcome);
    queueDispatcher?.onRunnerFinish(
      chatId,
      // 保存できなかったときは、自動の報告でも予約を送らない
      automatic || (reported && outcome !== "unsaved") ? "success" : outcome,
    );
    if (automatic) return;
    if (outcome === "success") {
      void replyInbox
        .collect(chatId, chats, clarificationQuestions)
        .catch(() => console.warn("返事待ちを取得できませんでした"));
      autoCompaction.refresh(chatId);
    }
  },
  onAnswerComplete: (event) => void writeTermPages(event),
  // 回答完了の通知（#495）。E2E ではサーバの通知（osascript）は出さず、タブのブラウザ通知だけを確かめる
  onAnswerSaved: (event) => void notifyAnswer(event),
  summarizeAnswer,
  onAnswerFinish: (event) => {
    void workSummaries.refresh(event.chatId);
    void wikiThreadTitler.onAnswerFinish(event);
    void writePageQa(event);
    if (event.question.includes("バックグラウンド完了通知")) {
      const found = chats.getChat(event.chatId);
      if (Result.isSuccess(found) && found.value.chat.sessionId !== null) {
        sessions.appendExternal(
          found.value.chat.sessionId,
          "<task-notification>\n<task-id>bg-1</task-id>\n<status>completed</status>\n</task-notification>",
        );
      }
    }
  },
  onWikiChatCreated: (chat) => wikiThreadTitler.track(chat),
});
const autoCompaction = createAutoCompactionScheduler({
  chats,
  queue,
  start: chatService.compactAutomatically,
  // 1 時間のキャッシュの予約を E2E では約 2.5 秒後に試す。
  now: () => Date.now() + 55 * 60 * 1000 - 2500,
});
refreshTaskCompaction = autoCompaction.refreshTask;
queueDispatcher = createQueueDispatcher({
  hold: createCosMessageHold(opened.value.db),
  queue,
  registry,
  chatService,
});
/**
 * 名前に「以前の管理」を含むタスクには、廃止したタスク管理スレッド（#391・#1243）の履歴を用意する。
 * 今の版では作れないので、以前の版が残したデータを直接書く。
 */
const seedLegacyManagerChat = (taskId: string) => {
  const task = tasks.getTask(taskId);
  if (Result.isFailure(task) || !task.value.name.includes("以前の管理")) return;
  const chat = chats.createChat({
    cwd: "/e2e",
    taskId,
    managesTaskId: taskId,
    title: `タスク管理スレッド（${task.value.name}）`,
  });
  if (Result.isFailure(chat)) return;
  const say = (role: "user" | "assistant", text: string) =>
    chats.saveMessage(chat.value.id, {
      id: crypto.randomUUID(),
      role,
      parts: [{ type: "text", text }],
    });
  say("user", "[monet:task-event] 以前のイベント");
  say("assistant", "以前のイベントを受け取りました");
};
/** 長い会話の履歴を直接書く。3 ターンごとに、自動の報告の知らせ・回答と、記録を挟む。 */
const seedHistory = (chatId: string, turns: number) => {
  const save = (
    id: string,
    role: "user" | "assistant",
    parts: unknown[],
    metadata?: object,
  ) =>
    Result.unwrap(
      chats.saveMessage(chatId, {
        sdkUuid: metadata === undefined ? null : crypto.randomUUID(),
        id: `${chatId}-${id}`,
        role,
        parts,
        metadata,
      }),
    );
  const answered = {
    finishReason: "stop",
    usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
    claudeCode: { costUsd: 0.01, durationMs: 1000 },
  };
  // 分岐できるよう、セッションがあることにする
  chats.updateChat(chatId, { sessionId: crypto.randomUUID() });
  for (let n = 1; n <= turns; n++) {
    save(`q${n}`, "user", [
      { type: "data-sender", data: { by: "user" } },
      { type: "text", text: `質問 ${n} の本文です` },
    ]);
    const body = Array.from(
      { length: 3 + (n % 5) * 4 },
      (_, i) => `回答 ${n} の段落 ${i + 1}。状況を整理して報告します。`,
    ).join("\n\n");
    save(`a${n}`, "assistant", [{ type: "text", text: body }], answered);
    if (n % 3 !== 0) continue;
    save(`e${n}`, "user", [
      { type: "data-sender", data: { by: "event", targets: [] } },
      { type: "text", text: `担当の状況が変わりました（${n}）` },
    ]);
    save(
      `r${n}`,
      "assistant",
      [{ type: "text", text: `自動の報告 ${n}` }],
      answered,
    );
    save(`n${n}`, "assistant", [
      {
        type: "data-thread-note",
        data: {
          kind: "note",
          title: "記録",
          body: `記録 ${n}`,
          createdAt: new Date(0).toISOString(),
        },
      },
    ]);
  }
};
const preferences = createPreferencesRepository(opened.value.db);
// タグの自動割り当て（#361）。モックの Claude は、タスク名に含まれるタイトルのタグを選ぶ
const tagRepository = createTagRepository(opened.value.db);
const tagModel = createClaudeCode({
  cwd: "/e2e",
  query,
  ...TAG_ASSIGNMENT_SETTINGS,
})(TAG_ASSIGNMENT_MODEL);
const autoTag = createAutoTagger({
  tasks,
  tags: tagRepository,
  environmentOf: (taskId) => environmentOfTask(tasks, environments, taskId),
  enabled: () => {
    const enabled = preferences.autoTags();
    return Result.isSuccess(enabled) && enabled.value;
  },
  assign: async (prompt) =>
    (await generateText({ model: tagModel, prompt })).text,
});
// 関連リンクの表示名の自動生成（#400）。E2E は外に出ないので、ページのタイトルは決まった URL だけ返す
const linkLabelModel = createClaudeCode({
  cwd: "/e2e",
  query,
  ...LINK_LABEL_SETTINGS,
})(LINK_LABEL_MODEL);
const E2E_PAGE_TITLES: Record<string, string> = {
  "https://example.com/design-doc": "認可の設計資料 - Example Docs",
};
const labelLink = createLinkLabeler({
  tasks,
  fetchTitle: async (url) => E2E_PAGE_TITLES[url],
  generate: async (prompt) =>
    (await generateText({ model: linkLabelModel, prompt })).text,
});
// タスク概要の推奨アクション（#437）
const recommendationModel = createClaudeCode({
  cwd: "/e2e",
  query,
  ...RECOMMENDATION_SETTINGS,
})(RECOMMENDATION_MODEL);
const recommendations = createRecommendationService({
  tasks,
  repository: createRecommendationRepository(opened.value.db),
  generate: async (prompt) =>
    (await generateText({ model: recommendationModel, prompt })).text,
});
// スレッドの推奨アクション（#457）
const chatRecommendationModel = createClaudeCode({
  cwd: "/e2e",
  query,
  ...CHAT_RECOMMENDATION_SETTINGS,
})(CHAT_RECOMMENDATION_MODEL);
const chatRecommendations = createChatRecommendationService({
  chats,
  tasks,
  repository: createChatRecommendationRepository(opened.value.db),
  generate: async (prompt) =>
    (await generateText({ model: chatRecommendationModel, prompt })).text,
  generateTaskMatch: async (prompt) => {
    const { conversation, tasks } = JSON.parse(prompt) as {
      conversation: { role: string; text: string }[];
      tasks: { id: string; name: string }[];
    };
    const question = conversation.findLast(({ role }) => role === "user")?.text;
    const matches = tasks.filter(({ name }) => question?.includes(name));
    return JSON.stringify({
      matches: matches.map((task) => ({
        taskId: task.id,
        reason: "会話がこのタスクの作業についてのため。",
      })),
    });
  },
});
const failedExtractions = new Set<string>();
const clarificationQuestions = createClarificationQuestionExtractor(
  async (prompt) => {
    const { answer, history } = JSON.parse(prompt);
    // 同じ回答の 1 回目の抽出だけを失敗させる
    if (
      JSON.stringify(history).includes("抽出失敗テスト") &&
      !failedExtractions.has(prompt)
    ) {
      failedExtractions.add(prompt);
      throw new Error("抽出失敗");
    }
    return JSON.stringify({
      questions:
        answer === "認証は段階移行と一括移行のどちらにしますか？"
          ? [
              {
                question: answer,
                context: "認証の移行方法を決める段階です。",
                options: [{ label: "段階移行" }, { label: "一括移行" }],
              },
            ]
          : answer === "CIはいつ再実行しますか？"
            ? [{ question: answer }]
            : answer.includes(
                  "[どの形式](https://example.com/formats)で共有しますか？",
                ) && answer.includes("いつまでに必要ですか？")
              ? [
                  {
                    question: "納品資料はどの形式で共有しますか？",
                    options: [
                      { label: "PDF ファイル" },
                      { label: "Markdown ファイル" },
                      { label: `${"a".repeat(100)}.zip` },
                    ],
                  },
                  { question: "いつまでに必要ですか？" },
                ]
              : [],
    });
  },
);
// スヌーズの終了日時の候補（#445）
const snoozeSuggestionModel = createClaudeCode({
  cwd: "/e2e",
  query,
  ...SNOOZE_SUGGESTION_SETTINGS,
})(SNOOZE_SUGGESTION_MODEL);
const snoozeSuggestions = createSnoozeSuggestionService({
  tasks,
  repository: createSnoozeSuggestionRepository(opened.value.db),
  generate: async (prompt) =>
    (await generateText({ model: snoozeSuggestionModel, prompt })).text,
});
// URL からのタスクの下書き（#402）。E2E は外に出ないので、決まった URL の本文だけを返す
const taskDraftModel = createClaudeCode({
  cwd: "/e2e",
  query,
  ...TASK_DRAFT_SETTINGS,
})(TASK_DRAFT_MODEL);
const E2E_PAGES: Record<string, { title: string; text: string }> = {
  "https://slack.example.com/archives/C1/p1": {
    title: "Slack",
    text: "山田: ログイン画面でパスワードを間違えると 500 エラーになります。直してもらえますか？ 再現手順 (https://example.com/issues/42)",
  },
  "https://slack.example.com/archives/C1/slow": {
    title: "Slack",
    text: "山田: ログイン画面でパスワードを間違えると 500 エラーになります。直してもらえますか？ 再現手順 (https://example.com/issues/42)",
  },
};
const flakyDraftAttempts = new Map<string, number>();
const draftTask = createTaskDrafter({
  environments: environments.listEnvironments,
  fetchPage: async (url) => {
    const pathname = URL.canParse(url) ? new URL(url).pathname : "";
    if (pathname.endsWith("/slow")) {
      const ms = Number(new URL(url).searchParams.get("ms") ?? 2_000);
      await Bun.sleep(Number.isFinite(ms) ? Math.min(ms, 10_000) : 2_000);
      return E2E_PAGES["https://slack.example.com/archives/C1/p1"];
    }
    if (pathname.endsWith("/flaky")) {
      const attempt = (flakyDraftAttempts.get(url) ?? 0) + 1;
      flakyDraftAttempts.set(url, attempt);
      if (attempt === 1) return undefined;
      return E2E_PAGES["https://slack.example.com/archives/C1/p1"];
    }
    if (pathname === "/archives/C1/p1") {
      return E2E_PAGES["https://slack.example.com/archives/C1/p1"];
    }
    return E2E_PAGES[url];
  },
  generate: async (prompt) =>
    (await generateText({ model: taskDraftModel, prompt })).text,
});
autoStarter = createTaskAutoStarter({
  autoStarts,
  tasks,
  hasCapacity: () => Result.isSuccess(registry.canStart(crypto.randomUUID())),
  startRecommendation: createRecommendationStarter({
    recommendations,
    preferences,
    agents: { get: () => agents, ready: Promise.resolve() },
    chatService,
    environments,
    cwd: "/e2e",
  }),
});
const startedAutoStarter = autoStarter;
setInterval(() => void startedAutoStarter.poll(), 1_000).unref();
const backgroundTaskDraft = createBackgroundTaskDraftService({
  tasks,
  draftTask,
  requestAutoStart,
  onTaskUpdated: (taskId) => void autoTag(taskId),
  onUnlabeledLink: (link) => void labelLink(link),
});
const claude = createClaudeStatus(
  { found: true, path: "/usr/local/bin/claude" },
  {
    version: async () => "0.0.0-e2e",
    probe: async () =>
      Result.succeed({
        models: [
          {
            value: "default",
            displayName: "Default",
            description: "",
            supportsEffort: true,
            supportedEffortLevels: ["low", "medium", "high"],
          },
          {
            value: "sonnet",
            displayName: "Sonnet",
            description: "",
            supportsEffort: true,
            supportedEffortLevels: ["low", "high"],
          },
          { value: "haiku", displayName: "Haiku", description: "" },
          {
            value: "claude-opus-4-1",
            displayName: "Opus 4.1",
            description: "",
            supportsEffort: true,
            supportedEffortLevels: ["low", "medium", "high", "max"],
          },
        ],
        account: { subscriptionType: "E2E" },
      }),
  },
);

const routineScheduler = createRoutineScheduler({
  patrol: (env, at) =>
    patrolCos(opened.value.db, env, replyInbox.waiting(env), at),
  repository: routineRepository,
  chats,
  chatService,
  environments,
  cwd: "/e2e",
  appendNote: (targetChatId, data) =>
    appendThreadNote(opened.value.db, targetChatId, data),
  queue,
  dispatch: (chatId) => queueDispatcher.dispatch(chatId),
  runWatchCheck: async ({ routine, prompt, history }) => {
    const contextText = history
      .flatMap((m) =>
        m.parts.map((p) =>
          typeof p === "object" && p !== null && "text" in p
            ? String((p as { text?: unknown }).text ?? "")
            : "",
        ),
      )
      .join("\n");
    if (prompt.includes("常に未達成")) {
      return Result.succeed({
        met: false,
        summary: "まだ条件を満たしていません。",
      });
    }
    if (prompt.includes("2回目で達成")) {
      const met = routine.runCount >= 1;
      return Result.succeed(
        met
          ? {
              met: true,
              summary: "返信を確認しました。",
              evidence: `元スレッド文脈あり（文字数: ${contextText.length}）`,
            }
          : {
              met: false,
              summary: "まだ返信が届いていません。",
            },
      );
    }
    return Result.succeed({
      met: true,
      summary: "監視条件を達成しました。",
      evidence:
        contextText.length > 0
          ? "元スレッドの文脈を引き継ぎました。"
          : undefined,
    });
  },
});
const resumeQueues = createQueueResumer({
  db: opened.value.db,
  queue,
  dispatcher: queueDispatcher,
  hold: createCosMessageHold(opened.value.db),
});
const submitThread = createThreadSubmit({
  chats,
  tasks,
  queue,
  chatService,
  environments,
  preferences,
  agents: () => agents,
  dispatch: (id) => queueDispatcher?.dispatch(id),
  cwd: "/e2e",
});
const cosDelegations = createCosDelegations(
  opened.value.db,
  tasks,
  submitThread,
);
const cosAuto = createCosAuto(
  opened.value.db,
  cosDelegations,
  preferences,
  rateLimits,
  "/e2e",
  (reserved) => registry.hasCapacity(reserved),
  {
    state: replyInbox.questionCheck,
    check: (chatId) =>
      void replyInbox
        .recheck(chatId, chats, clarificationQuestions)
        .catch(() => console.warn("返事待ちを取得できませんでした")),
  },
);
setInterval(cosAuto.poll, 1000).unref();
// 担当の状況で CoS を起動する（#1244）。ほかのテストの会話に割り込まないよう、使うテストのサーバだけで動かす
const cosEvents = createCosEvents({
  db: opened.value.db,
  registry,
  approvals,
  send: chatService.send,
  timing: { quietMs: 1500 },
});
if (process.env.E2E_COS_EVENTS === "1") cosEvents.begin();
const started = startServer({
  // Slack のアイコン（#297）。E2E では Slack に取りに行かず、テスト用の画像を返す
  slackIcon: createSlackIconCache({
    cacheDir: undefined,
    fetch: async () =>
      new Response(
        await Bun.file(
          new URL("../fixtures/images/red-7.png", import.meta.url),
        ).arrayBuffer(),
      ),
  }),
  port: E2E_PORT,
  token: NO_AUTH ? null : E2E_TOKEN,
  router,
  index,
  context: {
    // 利用者の管理先には触らず、Finder や Chrome も開かない
    chromeExtension: createChromeExtension({
      files: { "manifest.json": btoa("{}") },
      target: "1.2.3",
      xdg: mkdtempSync(path.join(realpathSync(tmpdir()), "monet-e2e-chrome-")),
      platform: "darwin",
      open: async () => true,
    }),
    replyInbox,
    cosDelegations,
    cosAuto,
    cloudThreads: {
      repository: createCloudThreadRepository(opened.value.db),
      send: createCloudSender(path.resolve("test/fixtures/cloud-cli.ts")),
    },
    prepareTeleportCheckout: async () =>
      Result.succeed("/e2e-teleport-checkout"),
    chats,
    tasks,
    environments,
    wiki,
    queue,
    queueDispatcher,
    search: createSearchRepository(opened.value.db),
    rateLimits,
    readAgentRateLimits: async (agent) =>
      agent === "codex" ? codexRateLimitSnapshot(codexRateLimitStep) : null,
    usage,
    recommendationFeedback,
    preferences,
    autoStarts,
    tags: tagRepository,
    onTaskCreated: (taskId) => {
      seedLegacyManagerChat(taskId);
      void autoTag(taskId);
    },
    onUnlabeledLink: (link) => void labelLink(link),
    draftTask,
    backgroundTaskDraft,
    recommendations,
    chatRecommendations,
    clarificationQuestions,
    snoozeSuggestions,
    branchMerger: createBranchMerger({
      chats,
      summarize: async (prompt) =>
        (
          await generateText({
            model: createClaudeCode({
              cwd: "/e2e",
              query,
              ...BRANCH_SUMMARY_SETTINGS,
            })(BRANCH_SUMMARY_MODEL),
            prompt,
          })
        ).text,
      isRunning: (chatId) => registry.get(chatId) !== undefined,
    }),
    threadRetitler: createThreadRetitler({
      chats,
      generate: async (prompt) =>
        (await generateText({ model: threadRetitleModel, prompt })).text,
    }),
    taskRetitler: createTaskRetitler({
      tasks,
      chats,
      savedSummaryOf: workSummaries.savedSummaryOf,
      generate: async (prompt) =>
        (await generateText({ model: taskRetitleModel, prompt })).text,
    }),
    presence,
    wikiHistory,
    chatService,
    routines: { repository: routineRepository, scheduler: routineScheduler },
    autoCompaction,
    approvals,
    claude,
    agents: { get: () => agents, ready: Promise.resolve() },
    listAgentCommands: async ({ agent, cwd }) => {
      if (agent === "claude-code") {
        const base = [
          {
            name: "compact",
            description: "会話履歴を要約してコンテキストを圧縮する",
          },
          {
            name: "goal",
            description: "ゴール達成に向けて自律的に作業する",
            argumentHint: "<goal>",
          },
          {
            name: "review",
            description: "変更内容をレビューする",
          },
        ];
        if (cwd !== "/e2e") {
          return [
            ...base,
            {
              name: "env-skill",
              description: `${cwd} 専用のプロジェクトスキル`,
            },
          ];
        }
        return base;
      }
      if (agent === "copilot") {
        return [
          {
            name: "explain",
            description: "Copilot でコードの意図を説明する",
          },
        ];
      }
      return [];
    },
    generateWikiPage,
    relationGraphs,
    cwd: "/e2e",
    // フォルダを選ぶダイアログの代わりに、E2E_PICKED_DIR（無ければ一時ディレクトリ）を返す
    pickDirectory: async () =>
      Result.succeed(process.env.E2E_PICKED_DIR ?? realpathSync(tmpdir())),
    sessionSync: createSessionSync({
      chats,
      reader: sessions.reader,
      launchDesktop: sessions.launchDesktop,
    }),
    previewLink: createLinkPreviewService({
      fetchContent: async (url) => {
        if (url.includes("/fail") || url.includes("unreachable.invalid")) {
          return Result.fail(new LinkContentFetchError({ reason: "HTTP 404" }));
        }
        if (url.includes("/slow")) {
          await Bun.sleep(400);
          return Result.succeed({
            url,
            title: "遅延読み込みページ",
            body: "少し待ってから読み込まれるテスト用の設計ドキュメントです。",
            extractedUrls: [],
          });
        }
        if (url.includes("slack.com/")) {
          return Result.succeed({
            url,
            title: "#dev-ops の依頼スレッド",
            body: "本番環境のキャッシュ期限を 5 分から 15 分に見直し、検証環境で確認してほしいという依頼です。",
            extractedUrls: [],
          });
        }
        return Result.succeed({
          url,
          title: "設計ガイドライン",
          body: "API の再試行ポリシーと冪等性キーの設計基準をまとめた公式ドキュメントです。",
          extractedUrls: [],
        });
      },
    }),
    githubStatuses: async (urls) => {
      const fixtures: Record<string, GitHubItemStatus> = {
        "e2e-gh/repo#1": { kind: "pull", state: "open" },
        "e2e-gh/repo#2": { kind: "pull", state: "merged" },
        "e2e-gh/repo#3": { kind: "pull", state: "closed" },
        "e2e-gh/repo#4": { kind: "pull", state: "draft" },
        "e2e-gh/repo#10": { kind: "issue", state: "open" },
        "e2e-gh/repo#11": { kind: "issue", state: "closed" },
        "e2e-gh/repo#12": { kind: "issue", state: "not_planned" },
      };
      const result: Record<string, GitHubItemStatus | null> = {};
      for (const url of urls) {
        const ref = parseGitHubItemUrl(url);
        if (ref === undefined) continue;
        const key = gitHubItemKey(ref);
        result[key] = fixtures[key] ?? null;
      }
      return result;
    },
    autoBackup,
  },
});
if (Result.isFailure(started)) throw started.error;
autoBackup.begin();
console.log(`e2e server: ${started.value.url}`);

if (process.env.E2E_NO_AUTH !== "1") {
  process.stdin.on("data", (data) => {
    const seed = /^seed-history (\{.*\})$/.exec(data.toString().trim())?.[1];
    if (seed !== undefined) {
      const { chatId, turns } = JSON.parse(seed);
      seedHistory(chatId, turns);
      console.log(`history seeded ${chatId}`);
      return;
    }
    if (data.toString().trim() !== "reset-filter") return;
    opened.value.sqlite.run(
      "DELETE FROM app_state WHERE key = 'thread_filter'",
    );
    console.log("filter reset");
  });
}
