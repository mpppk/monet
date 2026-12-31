import { useChat } from "@ai-sdk/react";
import type { ModelInfo } from "@anthropic-ai/claude-agent-sdk";
import type { DynamicToolUIPart } from "ai";
import {
  BookOpen,
  Check,
  ChevronRight,
  Copy,
  Ellipsis,
  Folder,
  FolderInput,
  GitBranch,
  GitMerge,
  Info,
  Loader2,
  LocateFixed,
  MessageSquarePlus,
  Pencil,
  Play,
  RotateCcw,
  Send,
  Square,
  X,
} from "lucide-react";
import {
  Fragment,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { agentSwitchIn } from "../../chat/agent-switch.ts";
import { citationsOfMessage } from "../../chat/answer-citations.ts";
import {
  type ApprovalResponse,
  ASK_USER_QUESTION_TOOL,
} from "../../chat/approval-broker.ts";
import {
  branchSummaryOf,
  isBranchSummaryMessage,
  mergeReceiptOf,
  sideReceiptKey,
  undeliveredThreadNotes,
} from "../../chat/branch-summary.ts";
import { withRememberedEffort } from "../../chat/chat-defaults.ts";
import type { ChatUIMessage, Effort } from "../../chat/chat-service.ts";
import { linkCitations } from "../../chat/citations.ts";
import {
  CLAUDE_WORK_PLAN_TOOLS,
  claudeWorkPlanOf,
} from "../../chat/claude-work-plan.ts";
import { isCodexAnswer } from "../../chat/codex-directives.ts";
import { isCos } from "../../chat/cos.ts";
import { isFastModeAgent } from "../../chat/fast-mode.ts";
import { geminiHistory } from "../../chat/gemini-context.ts";
import { geminiQuestionOf } from "../../chat/gemini-question.ts";
import { senderOf } from "../../chat/message-sender.ts";
import {
  type AnswerQuote,
  isWikiPageQuote,
  type NoteRefData,
  noteRefsOf,
  type QuoteData,
  type QuoteRange,
  quoteQuestionNumber,
  quotesOf,
  type WikiPageQuote,
} from "../../chat/quote.ts";
import {
  addQuotePair,
  editQuotePair,
  type QuoteQuestionPair,
  quoteBatchParts,
  quoteBatchReady,
  removeQuotePair,
} from "../../chat/quote-batch.ts";
import { SLEEP_CONTINUE_PROMPT } from "../../chat/sleep-interruption.ts";
import {
  type ShownTaskEvents,
  shownTaskEvents,
} from "../../chat/task-events.ts";
import {
  isThreadNoteMessage,
  type ThreadNoteEntry,
} from "../../chat/thread-note.ts";
import { startsWithUrl } from "../../chat/title.ts";
import { visualizationOf } from "../../chat/visualization.ts";
import type { AgentId, RecommendedAction } from "../../db/schema.ts";
import { parseGitHubItemUrl } from "../../links/github.ts";
import type {
  ChatDto,
  EnvironmentDto,
  HistoryPageDto,
  TaskDto,
} from "../../router.ts";
import { linkTaskMentions, taskMentionAt } from "../../task/task-links.ts";
import { TASK_TOOL_NAMES } from "../../task/tool-names.ts";
import type { NoteTarget } from "../../wiki/page-generation.ts";
import {
  createTermMatcher,
  type TermEntry,
  type TermMatch,
} from "../../wiki/term-matcher.ts";
import { isPageTerm, normalizeTerm } from "../../wiki/terms.ts";
import { WIKI_WRITE_TOOL_NAMES } from "../../wiki/tool-names.ts";
import { AgentsContext } from "../lib/agents.ts";
import {
  type AnswerToggleTarget,
  activateAnswerToggle,
  registerAnswerToggle,
} from "../lib/answer-toggle.ts";
import {
  branchPointsOf,
  canBranchFrom,
  forkOriginOf,
  snippetOf,
} from "../lib/branch-points.ts";
import {
  ChatDefaultsContext,
  selectRunSettings,
} from "../lib/chat-defaults.ts";
import { OrpcChatTransport, type SendSettings } from "../lib/chat-transport.ts";
import { notifyChatUpdated, useChatUpdated } from "../lib/chat-updates.ts";
import type { ColumnOrigin } from "../lib/column-origin.ts";
import {
  branchComposerDraftKey,
  branchQuoteDraftTarget,
  chatDraftKey,
  DRAFT_STORAGE_PREFIX,
  loadDraftNoteRef,
  loadQuotePairs,
  QUOTE_PAIR_ADDED,
  QUOTE_PAIRS_CHANGED,
  quoteBatchDraftKey,
  saveDraftNoteRef,
  saveQuotePairs,
} from "../lib/composer-drafts.ts";
import { composerInitiallyOpen, markComposing } from "../lib/composer-open.ts";
import type { Delegation } from "../lib/conversation-graph.ts";

import { desktop, messageLink } from "../lib/desktop.ts";
import { flashDiagram } from "../lib/diagram-quote.ts";
import { branchLabel } from "../lib/groups.ts";
import { type ImageAttachment, imageFileParts } from "../lib/image.ts";
import { rememberView } from "../lib/last-view.ts";
import { linkServiceOf } from "../lib/link-service.ts";
import { linkify } from "../lib/linkify.ts";
import { registerNoteModel } from "../lib/note-model.ts";
import {
  foldNotices,
  type NoticeFold,
  type ShownItem,
} from "../lib/notice-folds.ts";
import { requestNotificationPermission } from "../lib/notify.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { estimatePromptCache } from "../lib/prompt-cache.ts";
import {
  createQuoteHighlighter,
  isGeneratingStatus,
} from "../lib/quote-highlight.ts";
import { findQuoteRange, wholeAnswerRange } from "../lib/quote-range.ts";
import { pendingTermId } from "../lib/rehype-wiki-terms.ts";
import { pathForChat, pathForWiki } from "../lib/route.ts";
import {
  SLACK_SEND_REQUEST,
  type SlackDraft,
  slackDraftOf,
} from "../lib/slack-draft.ts";
import { useSlashCommands } from "../lib/slash-commands.ts";
import { describeSteps, finalAnswerStart, groupSteps } from "../lib/steps.ts";
import { measureStickyLastQuestion } from "../lib/sticky-question.ts";
import {
  type ClickedTaskLink,
  type TaskLinks,
  TaskLinksContext,
} from "../lib/task-links.ts";
import { collectEditedRelationGraphLinks } from "../lib/tool-display.ts";
import { useUnreadAnswers } from "../lib/unread-answers.ts";
import {
  formatUsage,
  totalUsage,
  type UsageSummary,
  usageOf,
} from "../lib/usage.ts";
import { useOlderMessages } from "../lib/use-older-messages.ts";
import { useScrollPosition } from "../lib/use-scroll-position.ts";
import { useSessionSync } from "../lib/use-session-sync.ts";
import { cn } from "../lib/utils.ts";
import {
  AGENT_NAMES,
  AgentPicker,
  type AgentRunSettings,
  AgentUnavailableNotice,
  agentStatusOf,
  firstSettingsOfAgent,
  hasAgentNotice,
  modelsOfAgent,
} from "./agent-picker.tsx";
import {
  AnswerTaskChanges,
  CollapsedAnswerActions,
} from "./answer-task-changes.tsx";
import { AnswerWikiUndo, changedWiki } from "./answer-wiki-undo.tsx";
import { ApprovalCard } from "./approval-card.tsx";
import { BranchFromHere, BranchMenu } from "./branch-menu.tsx";
import { BranchSummaryItem } from "./branch-summary-item.tsx";
import { SidebarActivityDot } from "./chat-status-badge.tsx";
import { ClaudeWorkPlan } from "./claude-work-plan.tsx";
import {
  useCancelPositionRestore,
  useColumnDocument,
} from "./column-window.tsx";
import { Composer, type ComposerHandle } from "./composer.tsx";
import {
  ComputerUseApps,
  notifyComputerUseAppsChanged,
} from "./computer-use-apps.tsx";
import { CosActions } from "./cos-actions.tsx";
import { CosWorktree } from "./cos-worktree.tsx";
import { EnvironmentPopover } from "./environment-popover.tsx";
import { GeminiItem } from "./gemini-item.tsx";
import { GitHubStatusIcon } from "./github-status-icon.tsx";
import { Markdown, type WikiLinks } from "./markdown.tsx";
import { MergeBranchDialog } from "./merge-branch-dialog.tsx";
import { imagePartsOf, MessageImages } from "./message-images.tsx";
import { ModelPicker } from "./model-picker.tsx";
import { NoteApprovals } from "./note-approvals.tsx";
import { PromptCacheTimer } from "./prompt-cache-timer.tsx";
import { QuestionCard } from "./question-card.tsx";
import {
  QueuePanel,
  type QueueState,
  WorktreeWarning,
} from "./queue-panel.tsx";
import { RateLimitBadge } from "./rate-limit-badge.tsx";
import { Reasoning } from "./reasoning.tsx";
import { ReplyInbox } from "./reply-inbox.tsx";
import {
  type AskChoice,
  SelectionPopup,
  useTextSelection,
} from "./selection-popup.tsx";
import { ServiceIcon } from "./service-icon.tsx";
import { SessionDetails } from "./session-details.tsx";
import {
  DesktopNotice,
  OpenInDesktopButton,
  UnimportedNotice,
} from "./session-sync.tsx";
import {
  lineRectAt,
  quoteAtPoint,
  SideQuotePreview,
} from "./side-quote-preview.tsx";
import { SlackDraftCard } from "./slack-draft-card.tsx";
import { StepGroup, WorkProcess } from "./step-group.tsx";
import { SubagentStatusCard } from "./subagent-status.tsx";
import { ThreadDirectoriesPopover } from "./thread-directories-popover.tsx";
import { TaskEventItem, ThreadNoteItem } from "./thread-note-item.tsx";
import { ThreadRecommendedActions } from "./thread-recommendations.tsx";
import { isDenied, ToolCard } from "./tool-card.tsx";
import { Button } from "./ui/button.tsx";
import { Dialog, DialogFooter } from "./ui/dialog.tsx";
import { DropdownMenu, type DropdownMenuItem } from "./ui/dropdown-menu.tsx";
import { Tooltip } from "./ui/tooltip.tsx";
import { ChatVisualization } from "./visualization-resource.tsx";
import { WikiTermsContext, type WikiTermsContextValue } from "./wiki-term.tsx";

/** 完了したら左ペインとカンバンを取り直す、タスクを変えるツール（#415・#436・#494）。 */
const TASK_CHANGING_TOOLS: ReadonlySet<string> = new Set([
  TASK_TOOL_NAMES.createTask,
  // スレッドの所属が変わるので、左ペインとスレッドのヘッダーに反映する（#494）
  TASK_TOOL_NAMES.moveThreadToTask,
  TASK_TOOL_NAMES.updateTask,
  TASK_TOOL_NAMES.addLink,
  TASK_TOOL_NAMES.updateLink,
  TASK_TOOL_NAMES.removeLink,
  // 左ペイン・カンバンの「2/3」と、概要のチェックリストに反映する（#501）
  TASK_TOOL_NAMES.addChecklistItems,
  TASK_TOOL_NAMES.updateChecklistItem,
  TASK_TOOL_NAMES.archiveTask,
  TASK_TOOL_NAMES.deleteTask,
  TASK_TOOL_NAMES.deleteRoutine,
]);

/** 保存成功したら開いているノートへ即座に反映する、Wiki を変えるツール（#646）。 */
const WIKI_CHANGING_TOOLS: ReadonlySet<string> = new Set(WIKI_WRITE_TOOL_NAMES);

const textOf = (message: ChatUIMessage): string =>
  message.parts
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n\n");

const CopyMessageButton = ({
  text,
  label,
  statusSide = "right",
  revealOnHover = false,
}: {
  text: string;
  label: string;
  statusSide?: "left" | "right";
  revealOnHover?: boolean;
}) => {
  const [result, setResult] = useState<"copied" | "error">();
  useEffect(() => {
    if (result !== "copied") return;
    const timer = window.setTimeout(() => setResult(undefined), 3_000);
    return () => window.clearTimeout(timer);
  }, [result]);

  if (text.trim() === "") return null;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setResult("copied");
    } catch {
      setResult("error");
    }
  };

  return (
    <div
      className={cn(
        "flex shrink-0 items-center gap-1 text-muted-foreground",
        statusSide === "left" && "flex-row-reverse",
        revealOnHover &&
          result === undefined &&
          "opacity-0 group-hover:opacity-100 has-focus-visible:opacity-100",
      )}
    >
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-7"
        aria-label={label}
        title={label}
        onClick={() => void copy()}
      >
        {result === "copied" ? (
          <Check className="size-3.5" aria-hidden />
        ) : (
          <Copy className="size-3.5" aria-hidden />
        )}
      </Button>
      <span role="status" className="whitespace-nowrap text-xs empty:hidden">
        {result === "copied"
          ? "コピーしました"
          : result === "error"
            ? "コピーできませんでした"
            : ""}
      </span>
    </div>
  );
};

type Turn = {
  start: number;
  question?: ChatUIMessage;
  answers: ChatUIMessage[];
};

const groupTurns = (messages: ChatUIMessage[]): Turn[] => {
  const turns: Turn[] = [];
  let turn: Turn = { start: 0, answers: [] };
  for (const [index, message] of messages.entries()) {
    if (message.role === "user") {
      if (turn.question !== undefined || turn.answers.length > 0) {
        turns.push(turn);
      }
      turn = { start: index, question: message, answers: [] };
    } else {
      turn.answers.push(message);
    }
  }
  if (messages.length > 0) turns.push(turn);
  return turns;
};

const AnswerDisclosureButton = ({
  open,
  answerId,
  summary,
  unread,
  onToggle,
}: {
  open: boolean;
  answerId: string;
  /** 未読のまま、予約の自動送信で折りたたまれた回答か。 */
  unread: boolean;
  summary: string | undefined;
  onToggle: () => void;
}) => {
  const summaryText = useRef<HTMLSpanElement>(null);
  const columnDocument = useColumnDocument();
  const [truncated, setTruncated] = useState(false);
  useLayoutEffect(() => {
    if (summary === undefined) return;
    const span = summaryText.current;
    if (span === null) return;
    const doc = columnDocument ?? span.ownerDocument;
    const view = doc.defaultView;
    if (view === null) return;
    const measure = () =>
      setTruncated(
        span.scrollHeight > span.clientHeight ||
          span.scrollWidth > span.clientWidth,
      );
    measure();
    // ポップアウトで DOM ごと別 document に移る場合も、その画面で測り直す。
    const observer = new view.ResizeObserver(measure);
    observer.observe(span);
    // フォントの変更では、2行の表示領域の大きさが変わらない場合もある。
    doc.fonts.addEventListener("loadingdone", measure);
    view.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      doc.fonts.removeEventListener("loadingdone", measure);
      view.removeEventListener("resize", measure);
    };
  }, [summary, columnDocument]);

  return (
    <Tooltip
      asChild
      describeTrigger={false}
      enabled={summary !== undefined && truncated}
      triggerContent={
        <Button
          variant="ghost"
          size="sm"
          className={cn(
            "self-end text-muted-foreground",
            !open &&
              "h-auto min-w-0 self-stretch justify-start whitespace-normal py-1.5 text-left font-normal",
          )}
          aria-expanded={open}
          aria-controls={answerId}
          onClick={onToggle}
        >
          <ChevronRight
            aria-hidden
            className={cn("transition-transform", open && "rotate-90")}
          />
          {summary !== undefined ? (
            <>
              <span className="sr-only">回答を開く: </span>
              <span
                ref={summaryText}
                className="line-clamp-2 min-w-0 [overflow-wrap:anywhere]"
              >
                {summary}
              </span>
            </>
          ) : open ? (
            "回答を閉じる"
          ) : (
            "回答を開く"
          )}
          {!open && unread && <SidebarActivityDot />}
        </Button>
      }
    >
      {summary}
    </Tooltip>
  );
};

/** 折りたたんだ自動通知のまとまりを、元の位置で開閉する。 */
const NoticeFoldButton = ({
  count,
  open,
  onToggle,
}: {
  count: number;
  open: boolean;
  onToggle: () => void;
}) => (
  <Button
    variant="ghost"
    size="sm"
    className="self-start font-normal text-muted-foreground"
    aria-expanded={open}
    onClick={onToggle}
  >
    <ChevronRight
      aria-hidden
      className={cn("transition-transform", open && "rotate-90")}
    />
    自動通知（{count}件）
  </Button>
);

const useAnswerDisclosure = (latestId: string | undefined) => {
  const [disclosure, setDisclosure] = useState({
    latestId,
    overrides: new Map<string, boolean>(),
  });
  if (disclosure.latestId !== latestId) {
    // 新旧の最新回答は既定の開閉状態に戻し、それ以外の手動操作は保つ。
    const overrides = new Map(disclosure.overrides);
    if (disclosure.latestId !== undefined)
      overrides.delete(disclosure.latestId);
    if (latestId !== undefined) overrides.delete(latestId);
    setDisclosure({ latestId, overrides });
  }
  const isOpen = (id: string) =>
    disclosure.overrides.get(id) ?? id === latestId;
  const setOpen = useCallback((id: string, open: boolean) => {
    setDisclosure((current) => {
      const overrides = new Map(current.overrides);
      if (open === (id === current.latestId)) overrides.delete(id);
      else overrides.set(id, open);
      return { ...current, overrides };
    });
  }, []);
  /** まとめて開く／閉じる（コマンドパレットの一括開閉。#285）。 */
  const setMany = useCallback((ids: readonly string[], open: boolean) => {
    setDisclosure((current) => {
      const overrides = new Map(current.overrides);
      for (const id of ids) {
        if (open === (id === current.latestId)) overrides.delete(id);
        else overrides.set(id, open);
      }
      return { ...current, overrides };
    });
  }, []);
  return { isOpen, setOpen, setMany };
};

/** ユーザー発話。生成中でなければ編集できる（それより後ろの会話は消える）。 */
const UserMessage = ({
  message,
  canEdit,
  onEdit,
  locateQuote,
}: {
  message: ChatUIMessage;
  canEdit: boolean;
  onEdit: (text: string) => void;
  /** 回答からの引用の引用元を示す動き。示せない引用では undefined（#239）。 */
  locateQuote?: ((quote: AnswerQuote) => (() => void) | undefined) | undefined;
}) => {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");

  const images = imagePartsOf(message);
  const text = textOf(message);

  if (editing) {
    return (
      <div className="flex flex-col items-end gap-2">
        <MessageImages images={images} />
        <textarea
          className="min-h-24 w-full max-w-[80%] resize-y rounded-2xl border bg-background px-4 py-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label="発話を編集"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
        <p className="text-muted-foreground text-xs">
          送信すると、この発話より後ろの会話は消えて作り直されます。
          {images.length > 0 && "添付した画像はそのまま送られます。"}
        </p>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => setEditing(false)}>
            キャンセル
          </Button>
          <Button
            size="sm"
            disabled={draft.trim() === ""}
            onClick={() => {
              setEditing(false);
              onEdit(draft.trim());
            }}
          >
            送信
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div
      className="group flex items-start justify-end gap-1"
      data-user-message={message.id}
    >
      <CopyMessageButton
        text={text}
        label="質問をコピー"
        statusSide="left"
        revealOnHover
      />
      {canEdit && (
        <Button
          variant="ghost"
          size="icon"
          className="size-7 text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
          aria-label="この発話を編集"
          onClick={() => {
            setDraft(textOf(message));
            setEditing(true);
          }}
        >
          <Pencil className="size-3.5" />
        </Button>
      )}
      <div className="flex min-w-0 max-w-[80%] flex-col items-end gap-2">
        {noteRefsOf(message.parts).map((ref, i) => (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: パーツの順番は変わらない
            key={`${ref.pageId}-${i}`}
            data-note-ref={ref.pageId}
            className="flex max-w-full items-center gap-1.5 rounded-md border bg-muted/50 px-2.5 py-1 text-muted-foreground text-xs"
          >
            <BookOpen className="size-3 shrink-0" aria-hidden />
            <span className="truncate">参照するノート: {ref.title}</span>
          </div>
        ))}
        {quotesOf(message.parts).map((quote, i) =>
          quoteQuestionNumber(quote) !== undefined ? (
            <div
              // biome-ignore lint/suspicious/noArrayIndexKey: パーツの順番は変わらない
              key={i}
              className="w-full min-w-0"
            >
              <div className="text-xs text-muted-foreground">
                引用 {quote.questionNumber}
              </div>
              <QuoteBlock
                text={quote.text}
                onLocate={
                  isWikiPageQuote(quote)
                    ? noteDiagramLocator(quote)
                    : locateQuote?.(quote)
                }
              />
            </div>
          ) : (
            <QuoteBlock
              // biome-ignore lint/suspicious/noArrayIndexKey: パーツの順番は変わらない
              key={i}
              text={quote.text}
              onLocate={
                isWikiPageQuote(quote)
                  ? noteDiagramLocator(quote)
                  : locateQuote?.(quote)
              }
            />
          ),
        )}
        <MessageImages images={images} />
        {senderOf(message.parts)?.by === "cos" && (
          <div className="flex items-center gap-1.5 text-muted-foreground text-xs">
            <Send className="size-3 shrink-0" aria-hidden />
            CoS から届いたメッセージ
          </div>
        )}
        {text !== "" && (
          // 長い URL も吹き出しの幅で折り返す（#399）
          <div
            data-user-message-body
            className="max-w-full whitespace-pre-wrap rounded-2xl bg-secondary px-4 py-2 [overflow-wrap:anywhere]"
          >
            <LinkifiedText text={text} />
          </div>
        )}
      </div>
    </div>
  );
};

/**
 * 質問の本文。`http://`・`https://` の URL を、チャットを開いたまま新しいタブで開けるリンクにする（#399）。
 * 改行などの本文はそのまま出す。
 */
const LinkifiedText = ({ text }: { text: string }) => (
  <>
    {linkify(text).map((part, i) => {
      if (typeof part === "string") return part;
      const service = linkServiceOf(part.url);
      const isGitHubItem =
        service === undefined && parseGitHubItemUrl(part.url) !== undefined;
      return (
        <a
          // biome-ignore lint/suspicious/noArrayIndexKey: 本文の中の位置は変わらない
          key={i}
          href={part.url}
          target="_blank"
          rel="noreferrer"
          className="font-medium text-primary underline underline-offset-2"
        >
          {service !== undefined && <ServiceIcon service={service} />}
          {isGitHubItem && <GitHubStatusIcon url={part.url} variant="inline" />}
          {part.url}
        </a>
      );
    })}
  </>
);

/** 回答を保存できなかった質問に、回答が無い理由を出す。 */
const AnswerUnsavedNotice = ({ message }: { message: ChatUIMessage }) => {
  const failure = message.metadata?.answerSaveFailure;
  return failure === undefined ? null : (
    <p role="alert" className="mt-2 text-destructive text-sm">
      この質問への回答は、保存できなかったため残っていません（{failure.code}
      ）。回答中に行った作業は取り消されていません。
    </p>
  );
};

const MessageView = ({
  api,
  chatId,
  chatTaskId,
  agent,
  sendAgent,
  message,
  streaming,
  canAct,
  isLast,
  onRespond,
  onEdit,
  onRegenerate,
  onOpenWikiPage,
  knownWikiPages,
  termMatcher,
  branch,
  wikiUndo,
  locateQuote,
  interrupted = false,
  onSendFollowUp,
  shownEvents,
  onOpenChat,
  onOpenSide,
  onOpenTaskLink,
}: {
  api: ApiClient;
  chatId: string;
  chatTaskId: string | null;
  agent: AgentId;
  /** この会話で次の送信を処理する AI（#849）。省くと agent を使う。 */
  sendAgent?: AgentId | undefined;
  message: ChatUIMessage;
  streaming: boolean;
  /** 中断・エラーで終わった（作業の経過を畳まない。#300）。 */
  interrupted?: boolean;
  /** 生成中でなく、編集・再生成ができるか。 */
  canAct: boolean;
  isLast: boolean;
  onRespond: (approvalId: string, response: ApprovalResponse) => Promise<void>;
  onEdit: (messageId: string, text: string) => void;
  onRegenerate: () => void;
  onOpenWikiPage?: (
    taskId: string | null,
    pageId: string,
    source?: WikiPaneOpenSource,
  ) => void;
  knownWikiPages: ReadonlySet<string>;
  /** 本文の用語をノートに結び付ける（スレッド限定・タスク限定・Wiki。#407）。 */
  termMatcher?: (text: string) => TermMatch[];
  /** 「ここから分岐」（新しい分岐の作成と、この回答から分岐した会話。#242）。 */
  branch?: ReactNode;
  /** 回答で Claude が Wiki に加えた変更を元に戻す（タスクの会話だけ。#166）。 */
  wikiUndo?: { api: ApiClient; onChanged: () => void };
  /** 発話の引用の引用元を示す動き。示せない引用では undefined（#239）。 */
  locateQuote?: (quote: AnswerQuote) => (() => void) | undefined;
  /**
   * この会話に続けてメッセージを送る（生成中なら予約にする）。Slack の下書きの「送る」（#477）に使う。
   */
  onSendFollowUp?: ((text: string) => Promise<void>) | undefined;
  /** 自動の報告を始めた知らせのとき、ここで出す出来事。 */
  shownEvents?: { entries: ThreadNoteEntry[]; repeated: number } | undefined;
  /** 出来事に関係する会話を開く。開けなければ undefined。 */
  onOpenChat?: ((chatId: string) => void) | undefined;
  /** 同じ会話をサイドチャットで開く。開けなければ undefined。 */
  onOpenSide?: ((chatId: string) => void) | undefined;
  /** タスクへのリンクを、文脈に合う会話で開く（CoS の回答）。省くとタスクの画面を開く。 */
  onOpenTaskLink?:
    | ((taskId: string, clicked: ClickedTaskLink, messageId: string) => void)
    | undefined;
}) => {
  // 回答の中のタスクへのリンク（#363）
  const sharedTaskLinks = useContext(TaskLinksContext);
  const taskLinks: TaskLinks | undefined =
    sharedTaskLinks === undefined || onOpenTaskLink === undefined
      ? sharedTaskLinks
      : {
          ...sharedTaskLinks,
          numbered: true,
          onOpen: (taskId, clicked) =>
            clicked === undefined
              ? sharedTaskLinks.onOpen(taskId)
              : onOpenTaskLink(taskId, clicked, message.id),
        };
  const parentWikiTerms = useContext(WikiTermsContext);
  const answerBranchable = !streaming && canBranchFrom(message);
  const openSource = useMemo<WikiPaneOpenSource>(
    () => ({
      chatId,
      messageId: message.id,
      branchable: answerBranchable,
    }),
    [chatId, message.id, answerBranchable],
  );
  // 回答本文の用語リンクからノートを開いたとき、この回答を元の会話・分岐点として伝える（#557）
  const messageWikiTerms = useMemo<WikiTermsContextValue | undefined>(
    () =>
      parentWikiTerms === undefined
        ? undefined
        : onOpenWikiPage === undefined || parentWikiTerms.openPane === undefined
          ? parentWikiTerms
          : {
              ...parentWikiTerms,
              openPane: (pageId) =>
                onOpenWikiPage(chatTaskId, pageId, openSource),
            },
    [parentWikiTerms, onOpenWikiPage, chatTaskId, openSource],
  );
  // 利用者の発言ではないので、編集やコピーの付く吹き出しでは出さない（#1274）
  if (message.role === "user" && senderOf(message.parts)?.by === "event") {
    return (
      <>
        <TaskEventItem
          shown={shownEvents}
          onOpenChat={onOpenChat}
          onOpenSide={onOpenSide}
        >
          <LinkifiedText text={textOf(message)} />
        </TaskEventItem>
        <AnswerUnsavedNotice message={message} />
      </>
    );
  }
  if (message.role === "user") {
    return (
      <>
        <UserMessage
          message={message}
          canEdit={canAct}
          onEdit={(text) => onEdit(message.id, text)}
          locateQuote={locateQuote}
        />
        <AnswerUnsavedNotice message={message} />
      </>
    );
  }
  const usage = streaming ? undefined : usageOf(message);
  const planItems =
    agent === "claude-code" ? claudeWorkPlanOf(message.parts) : [];
  const plan =
    planItems.length > 0 ? (
      <ClaudeWorkPlan items={planItems} streaming={streaming} />
    ) : undefined;
  const wiki = message.metadata?.wiki;
  // 本文の出典（#258）。保存した回答はそのまま、生成中は今ある本文とツールの結果から求める
  const citations = message.metadata?.citations ?? citationsOfMessage(message);
  // 改名前（プロジェクト）に保存した回答は projectId に入っている
  const wikiTaskId = wiki?.taskId ?? wiki?.projectId ?? chatTaskId;
  const wikiLinks: WikiLinks | undefined =
    onOpenWikiPage === undefined
      ? undefined
      : {
          href: (pageId) =>
            wikiTaskId === null ? "#" : pathForWiki(wikiTaskId, pageId),
          onOpen: (pageId) => onOpenWikiPage(wikiTaskId, pageId, openSource),
        };
  const cited = citations.sources.flatMap((source) =>
    source.kind === "wiki"
      ? (wiki?.pages.filter((page) => page.id === source.pageId) ?? [])
      : [],
  );
  /** Slack の下書きツールの結果（#477）。下書きのカードにするものだけ。 */
  const slackDraftPart = (part: (typeof message.parts)[number]) =>
    part.type === "dynamic-tool" ? slackDraftOf(part) : undefined;
  const visualizationPart = (part: (typeof message.parts)[number]) =>
    part.type === "dynamic-tool" ? visualizationOf(part) : undefined;
  const slackDraftCard = (part: DynamicToolUIPart, draft: SlackDraft) => (
    <SlackDraftCard
      key={part.toolCallId}
      part={part}
      draft={draft}
      agent={sendAgent ?? agent}
      onSend={
        onSendFollowUp === undefined
          ? undefined
          : () => onSendFollowUp(SLACK_SEND_REQUEST)
      }
    />
  );
  /** inWork: 「作業の経過」の中（Slack の下書きはそこではカードにせず、経過の下に出す。#477）。 */
  const renderPart = (
    part: (typeof message.parts)[number],
    i: number,
    inWork = false,
  ) => {
    switch (part.type) {
      case "text":
        // 引用した範囲の位置は、この中の文字で数える（#239）
        return (
          <div key={i} data-answer-text>
            <Markdown
              files={{ api, chatId }}
              text={part.text}
              transform={(text) =>
                linkTaskMentions(
                  linkCitations(
                    text,
                    citations,
                    wikiLinks === undefined ? undefined : knownWikiPages,
                  ),
                  taskLinks?.known ?? NO_TASKS,
                  taskLinks?.numbered,
                )
              }
              {...(citations.sources.length === 0
                ? {}
                : { citations: citations.sources })}
              streaming={streaming}
              cosenseLinks
              {...(wikiLinks === undefined ? {} : { wikiLinks })}
              taskLinks={taskLinks}
              {...(termMatcher === undefined ? {} : { termMatcher })}
              codexDirectives={
                isCodexAnswer(message)
                  ? { streaming: streaming && part.state === "streaming" }
                  : undefined
              }
            />
          </div>
        );
      case "reasoning":
        return (
          <Reasoning
            key={i}
            text={part.text}
            streaming={streaming && part.state === "streaming"}
          />
        );
      case "dynamic-tool": {
        const visual = visualizationPart(part);
        if (visual !== undefined)
          return (
            <ChatVisualization
              key={part.toolCallId}
              api={api}
              data={visual}
              chatId={chatId}
              messageId={message.id}
              toolCallId={part.toolCallId}
              disabled={streaming}
            />
          );
        const draft = inWork ? undefined : slackDraftOf(part);
        return draft === undefined ? (
          <ToolCard key={part.toolCallId} part={part} />
        ) : (
          slackDraftCard(part, draft)
        );
      }
      case "data-steer":
        return (
          <div
            key={part.data.id}
            className="rounded-md border bg-muted/40 px-3 py-2 text-sm"
          >
            <p className="text-muted-foreground text-xs">
              差し込んだメッセージ
              {part.data.sender?.by === "cos" && "（CoS から）"}
            </p>
            <p className="whitespace-pre-wrap break-words">{part.data.text}</p>
          </div>
        );
      case "data-approval":
        // 承認待ちのカードは回答を閉じても操作できる位置に出す。
        return part.data.status === "pending" ? null : part.data.toolName ===
          ASK_USER_QUESTION_TOOL ? (
          <QuestionCard
            key={part.data.approvalId}
            approval={part.data}
            onAnswer={(answers) => onRespond(part.data.approvalId, { answers })}
            onDismiss={() =>
              onRespond(part.data.approvalId, { unanswered: "dismissed" })
            }
          />
        ) : (
          <ApprovalCard
            key={part.data.approvalId}
            approval={part.data}
            onRespond={(behavior, reason, grantDirectories) =>
              onRespond(part.data.approvalId, {
                behavior,
                ...(reason === undefined ? {} : { message: reason }),
                ...(grantDirectories === true ? { grantDirectories } : {}),
              })
            }
          />
        );
      case "data-codex-writer-conflict":
      case "data-claude-resume-anchor-missing":
      case "data-sleep-interrupted":
        return (
          <p key={i} className="text-destructive text-sm" role="alert">
            {part.data.message}
          </p>
        );
      // 再開位置から再開できず、monet に保存した履歴で新しいセッションを始めた（#724）
      case "data-claude-resume-fallback":
        return (
          <p
            key={i}
            className="rounded-md border bg-muted/40 px-3 py-2 text-muted-foreground text-xs"
            role="status"
          >
            {part.data.message}
          </p>
        );
      case "data-subagent":
        return <SubagentStatusCard key={part.data.id} subagent={part.data} />;
      default:
        return null;
    }
  };
  // 思考・ツールの実行が続くところは、1 つの「手順」にまとめて開閉できるようにする
  // Slack の下書き（#477）は手順にまとめず、カードとして見えるところに出す
  const isStepPart = (part: (typeof message.parts)[number]) =>
    (part.type === "dynamic-tool" &&
      slackDraftPart(part) === undefined &&
      visualizationPart(part) === undefined) ||
    (part.type === "reasoning" &&
      (part.text.trim() !== "" || (streaming && part.state === "streaming")));
  const isRepresentedInPlan = (part: (typeof message.parts)[number]) =>
    plan !== undefined &&
    part.type === "dynamic-tool" &&
    part.state === "output-available" &&
    CLAUDE_WORK_PLAN_TOOLS.has(part.toolName);
  const isSkippedPart = (part: (typeof message.parts)[number]) =>
    isRepresentedInPlan(part) ||
    part.type === "step-start" ||
    part.type === "data-task-change" ||
    (part.type === "reasoning" &&
      part.text.trim() === "" &&
      !(streaming && part.state === "streaming"));
  /** パーツ（offset から）を、手順のまとまりにして描く。live なら最後のまとまりを開いておく。 */
  const renderSegments = (
    parts: typeof message.parts,
    offset: number,
    live: boolean,
    inWork = false,
  ) => {
    const segments = groupSteps(parts, isStepPart, isSkippedPart);
    return segments.map((segment, s) => {
      if (segment.kind === "single") {
        return renderPart(segment.part, segment.index + offset, inWork);
      }
      const tools = segment.items.flatMap(({ part }) =>
        part.type === "dynamic-tool" ? [part] : [],
      );
      const running = tools.some(
        (tool) =>
          tool.state !== "output-available" && tool.state !== "output-error",
      );
      const failed = tools.some(
        (tool) => tool.state === "output-error" && !isDenied(tool),
      );
      return (
        <StepGroup
          key={`steps-${(segment.items[0]?.index ?? s) + offset}`}
          count={segment.items.length}
          breakdown={describeSteps(
            segment.items.map(({ part }) =>
              part.type === "dynamic-tool" ? part.toolName : "思考",
            ),
          )}
          live={live && s === segments.length - 1}
          status={
            running ? (
              <Loader2
                className="size-3.5 shrink-0 animate-spin"
                aria-label="実行中"
              />
            ) : failed ? (
              <X
                className="size-3.5 shrink-0 text-destructive"
                aria-label="エラーあり"
              />
            ) : undefined
          }
        >
          {segment.items.map(({ part, index }) =>
            renderPart(part, index + offset, inWork),
          )}
        </StepGroup>
      );
    });
  };
  // 正常に終わった回答は、途中のコメントとツールの実行を「作業の経過」に畳み、最終回答を出す（#300）
  const hasSteering = message.parts.some((part) => part.type === "data-steer");
  // 図の直前の説明を「作業の経過」に入れると、完了後に図と本文の順序が失われる。
  const hasVisualization = message.parts.some(
    (part) => visualizationPart(part) !== undefined,
  );
  const finalStart = finalAnswerStart(
    message.parts,
    !hasVisualization &&
      !hasSteering &&
      !streaming &&
      !interrupted &&
      message.metadata?.aborted !== true,
  );
  const work =
    finalStart === undefined ? [] : message.parts.slice(0, finalStart);
  return (
    <WikiTermsContext.Provider value={messageWikiTerms}>
      <div className="flex flex-col gap-2" data-assistant-message={message.id}>
        {finalStart === undefined ? (
          <>
            {plan !== undefined && (
              <WorkProcess breakdown="作業手順" live={streaming}>
                {plan}
              </WorkProcess>
            )}
            {renderSegments(message.parts, 0, streaming)}
          </>
        ) : (
          <>
            <WorkProcess
              breakdown={describeSteps([
                ...(plan === undefined ? [] : ["作業手順"]),
                ...work
                  .filter((part) => !isRepresentedInPlan(part))
                  .flatMap((part) =>
                    part.type === "text" && part.text.trim() !== ""
                      ? ["コメント"]
                      : part.type === "dynamic-tool"
                        ? [part.toolName]
                        : part.type === "data-subagent"
                          ? ["サブエージェント"]
                          : part.type === "reasoning" && part.text.trim() !== ""
                            ? ["思考"]
                            : [],
                  ),
              ])}
            >
              {plan}
              {renderSegments(work, 0, false, true)}
            </WorkProcess>
            {/* 作業の経過に畳んだ Slack の下書き（#477）は、畳まずにカードで出す */}
            {work.flatMap((part) => {
              const draft = slackDraftPart(part);
              return part.type === "dynamic-tool" && draft !== undefined
                ? [slackDraftCard(part, draft)]
                : [];
            })}
            {renderSegments(message.parts.slice(finalStart), finalStart, false)}
          </>
        )}
        {(() => {
          const graphLinks = collectEditedRelationGraphLinks(message.parts);
          return !streaming && graphLinks.length > 0 ? (
            <nav
              aria-label="関係図"
              className="flex flex-wrap items-center gap-1.5 text-xs"
            >
              <span className="text-muted-foreground">関係図:</span>
              {graphLinks.map((graph) => (
                <a
                  key={graph.url}
                  href={graph.url}
                  className="rounded-full border px-2 py-0.5 hover:bg-accent"
                >
                  {graph.title
                    ? `関係図「${graph.title}」を開く`
                    : "関係図を開く"}
                </a>
              ))}
            </nav>
          ) : null;
        })()}
        {!streaming && cited.length > 0 && wikiLinks !== undefined && (
          <nav
            aria-label="参照した Wiki"
            className="flex flex-wrap items-center gap-1.5 text-xs"
          >
            <span className="text-muted-foreground">参照した Wiki:</span>
            {cited.map((page) => (
              <a
                key={page.id}
                href={wikiLinks.href(page.id)}
                className="rounded-full border px-2 py-0.5 hover:bg-accent"
                onClick={(event) => {
                  event.preventDefault();
                  wikiLinks.onOpen(page.id);
                }}
              >
                {page.title}
              </a>
            ))}
          </nav>
        )}
        {wiki?.excerpted === true && (
          <p className="text-muted-foreground text-xs">
            ノートの抜粋を参照しました。
          </p>
        )}
        <AnswerTaskChanges
          message={message}
          currentTaskId={chatTaskId}
          before={
            <>
              {usage !== undefined && (
                <p className="text-muted-foreground text-xs">
                  {[message.metadata?.model, formatUsage(usage)]
                    .filter(Boolean)
                    .join("・")}
                  {message.metadata?.aborted === true && "・中断"}
                </p>
              )}
              {message.metadata?.claudeFastRequested === true && (
                <p
                  data-claude-fast-status
                  className="text-muted-foreground text-xs"
                >
                  {message.metadata.claudeCode?.fastModeState === "on"
                    ? "Fast モード: SDKでオン"
                    : message.metadata.claudeCode?.fastModeState === "cooldown"
                      ? "Fast モード: レート制限により一時停止"
                      : message.metadata.claudeCode?.fastModeState === "off" ||
                          message.metadata.claudeCode
                            ?.fastModeDisabledReason !== undefined
                        ? "Fast モード: 利用不可、標準速度"
                        : "Fast モードを指定しました（実際の状態は未確認）"}
                  {message.metadata.claudeCode?.fastModeDisabledReason !==
                    undefined &&
                    `（${message.metadata.claudeCode.fastModeDisabledReason}）`}
                </p>
              )}
              {isLast &&
                canAct &&
                !hasSteering &&
                onSendFollowUp !== undefined &&
                message.parts.some(
                  (part) => part.type === "data-sleep-interrupted",
                ) && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-7 px-2 text-xs"
                    onClick={() => void onSendFollowUp(SLEEP_CONTINUE_PROMPT)}
                  >
                    <Play className="size-3.5" />
                    続きを頼む
                  </Button>
                )}
              {isLast && canAct && !hasSteering && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-muted-foreground text-xs"
                  onClick={onRegenerate}
                >
                  <RotateCcw className="size-3.5" />
                  {message.parts.some(
                    (part) => part.type === "data-codex-writer-conflict",
                  )
                    ? "再試行"
                    : "再生成"}
                </Button>
              )}
              {branch}
              {!streaming && (
                <CopyMessageButton
                  text={textOf(message)}
                  label="回答をコピー"
                />
              )}
              {!streaming && wikiUndo !== undefined && changedWiki(message) && (
                <AnswerWikiUndo
                  api={wikiUndo.api}
                  messageId={message.id}
                  onChanged={wikiUndo.onChanged}
                />
              )}
            </>
          }
        />
      </div>
    </WikiTermsContext.Provider>
  );
};

/** パスの最後のフォルダ名（入力欄の下に出す。全体は title で見せる）。 */
const folderName = (cwd: string): string =>
  cwd
    .split(/[\\/]/)
    .filter((part) => part !== "")
    .at(-1) ?? cwd;

/** 終わった、タスクや Wiki を変更するツールの呼び出し。 */
const changingToolCalls = (messages: readonly ChatUIMessage[]): string[] =>
  messages.flatMap((message) =>
    message.parts.flatMap((part) =>
      part.type === "dynamic-tool" &&
      part.state === "output-available" &&
      (TASK_CHANGING_TOOLS.has(part.toolName) ||
        WIKI_CHANGING_TOOLS.has(part.toolName))
        ? [part.toolCallId]
        : [],
    ),
  );

const UsageTotal = ({
  messages,
  older,
}: {
  messages: ChatUIMessage[];
  /** 読み込んでいない前の履歴の合計。 */
  older: UsageSummary | undefined;
}) => {
  const total = totalUsage(messages, older);
  if ((total.costUsd ?? 0) === 0 && total.durationMs === 0) {
    return null;
  }
  return (
    <span
      className="truncate text-muted-foreground text-xs"
      title="この会話の合計"
    >
      合計 {formatUsage(total)}
    </span>
  );
};

const QUOTE_CLASS =
  "max-h-40 w-full overflow-y-auto whitespace-pre-wrap border-l-4 border-sky-500/60 bg-muted/50 px-3 py-2 text-left text-muted-foreground text-sm";

function noteDiagramLocator(quote: WikiPageQuote) {
  const diagram = quote.diagram;
  if (!diagram) return;
  return () => {
    const root = document.querySelector(
      `[data-wiki-page-body="${CSS.escape(quote.sourcePage.id)}"]`,
    );
    if (root) flashDiagram(root, diagram);
  };
}

/**
 * 質問の対象として引用した回答の一部。onLocate があれば、押すと引用元を示す（#239）。
 */
export const QuoteBlock = ({
  text,
  onLocate,
}: {
  text: string;
  onLocate?: (() => void) | undefined;
}) =>
  onLocate === undefined ? (
    <blockquote className={QUOTE_CLASS}>{text}</blockquote>
  ) : (
    <div className="flex w-full flex-col items-end gap-0.5">
      <blockquote className={QUOTE_CLASS}>{text}</blockquote>
      <button
        type="button"
        className="flex items-center gap-1 text-muted-foreground text-xs hover:text-foreground"
        onClick={onLocate}
      >
        <LocateFixed aria-hidden className="size-3" />
        引用元を表示
      </button>
    </div>
  );

/** 入力欄の上に表示する「参照するノート」（#557）。onClear があれば外せる。 */
export const NoteRefBlock = ({
  note,
  onClear,
}: {
  note: NoteRefData;
  onClear?: (() => void) | undefined;
}) => (
  <div
    data-testid="note-ref-chip"
    data-note-ref-id={note.pageId}
    className="flex w-full items-center gap-2 rounded-md border bg-muted/50 px-3 py-1.5 text-sm"
  >
    <BookOpen className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
    <span className="shrink-0 text-muted-foreground text-xs">
      参照するノート:
    </span>
    <span className="min-w-0 flex-1 truncate font-medium" title={note.title}>
      {note.title}
    </span>
    {onClear !== undefined && (
      <Button
        variant="ghost"
        size="icon"
        className="size-6 shrink-0"
        aria-label="参照するノートを外す"
        onClick={onClear}
      >
        <X className="size-3.5" aria-hidden />
      </Button>
    )}
  </div>
);

/**
 * ノートから質問して始めたスレッドで、元のノートを示す。
 * スレッドのタイトルは最初の回答のあとで付け直す（#161）ので、どのノートからかはここで分かるようにする。
 */
const WikiSourceNote = ({
  api,
  pageId,
  onOpen,
}: {
  api: ApiClient;
  pageId: string;
  /** 元のノートを開く。タスクから外れたスレッドなど、開けなければ undefined。 */
  onOpen: (() => void) | undefined;
}) => {
  const [state, setState] = useState<
    | { status: "loading" }
    | { status: "ready"; title: string }
    | { status: "missing" }
  >({ status: "loading" });
  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });
    api.wiki
      .get({ id: pageId })
      .then((page) => {
        if (!cancelled) setState({ status: "ready", title: page.title });
      })
      .catch(() => {
        if (!cancelled) setState({ status: "missing" });
      });
    return () => {
      cancelled = true;
    };
  }, [api, pageId]);
  return (
    <div
      role="note"
      aria-label="元のノート"
      className="flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm"
    >
      <BookOpen aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      {state.status === "missing" ? (
        <span className="text-muted-foreground">
          このスレッドを始めたノートは削除されました。
        </span>
      ) : (
        <>
          <span className="min-w-0 flex-1 truncate">
            <span className="text-muted-foreground">ノート </span>
            {state.status === "ready" ? (
              <span className="font-medium" title={state.title}>
                {state.title}
              </span>
            ) : (
              <span className="text-muted-foreground">…</span>
            )}
            <span className="text-muted-foreground"> から質問したスレッド</span>
          </span>
          {onOpen !== undefined && state.status === "ready" && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="shrink-0"
              onClick={onOpen}
            >
              ノートを開く
            </Button>
          )}
        </>
      )}
    </div>
  );
};

/**
 * 分岐元から引き継いだ履歴と、この会話で書いた履歴の境目。
 * 分岐元の名前を押すと、分岐元の会話に移る（#235）。
 */
const InheritedDivider = ({
  parent,
  onOpen,
}: {
  /** 分岐点のメッセージが最初に作られた会話（#292）。 */
  parent: ChatDto | undefined;
  /** 分岐元の会話を開く。HEAD を動かしている間などで開けなければ undefined。 */
  onOpen: ((chatId: string) => void) | undefined;
}) => (
  <div className="flex items-center gap-2 text-muted-foreground text-xs">
    <span className="h-px flex-1 bg-border" />
    <GitBranch className="size-3.5" />
    {parent === undefined ? (
      "ここから分岐"
    ) : (
      <span>
        ここまで「
        {onOpen === undefined ? (
          branchLabel(parent)
        ) : (
          <button
            type="button"
            className="underline underline-offset-2 hover:text-foreground"
            title="分岐元の会話を開く"
            onClick={() => onOpen(parent.id)}
          >
            {branchLabel(parent)}
          </button>
        )}
        」から引き継いだ履歴
      </span>
    )}
    <span className="h-px flex-1 bg-border" />
  </div>
);

/** 用語の照合を取り直す間隔（自動作成・編集されたページを反映する）。 */
const TERMS_REFRESH_MS = 10_000;

/**
 * 会話から参照できるノート（スレッド限定・タスク限定・利用中の Wiki）のタイトルと別名から、
 * 本文の用語の照合を作る（#407）。優先順（スレッド限定 → タスク限定 → Wiki）で並んでいる。
 * 生成中の語句（generating）も、生成中の表示にするために照合に含める。
 */
const useChatTerms = (
  api: ApiClient,
  chatId: string,
  taskId: string | null,
  generating: readonly string[],
  environmentWiki: boolean,
  taskWikiId?: string | null,
  taskWikiScope?: string,
) => {
  const scope = JSON.stringify([
    chatId,
    taskId,
    environmentWiki,
    taskWikiId,
    taskWikiScope,
  ]);
  const currentScope = useRef(scope);
  currentScope.current = scope;
  const [terms, setTerms] = useState<{
    scope: string;
    entries: (TermEntry & { redirectedPageIds?: string[] })[];
  }>();
  const refreshTerms = useCallback(async () => {
    await api.wiki
      .chatPages({ chatId, environmentWiki })
      .then((pages) => {
        if (currentScope.current !== scope) return;
        const entries = pages.map((page) => ({
          pageId: page.id,
          names: [page.title, ...page.aliases],
          ...(page.redirectedPageIds === undefined
            ? {}
            : { redirectedPageIds: page.redirectedPageIds }),
        }));
        // 変わっていなければ照合を作り直さない（本文の再描画を避ける）
        setTerms((current) =>
          current?.scope === scope &&
          JSON.stringify(current.entries) === JSON.stringify(entries)
            ? current
            : { scope, entries },
        );
      })
      .catch(() => {});
  }, [api, chatId, environmentWiki, scope]);
  useEffect(() => {
    void refreshTerms();
    const timer = setInterval(() => void refreshTerms(), TERMS_REFRESH_MS);
    return () => clearInterval(timer);
  }, [refreshTerms]);
  const termMatcher = useMemo(() => {
    const all = [
      ...(terms?.scope === scope ? terms.entries : []),
      ...generating.map((term) => ({
        pageId: pendingTermId(term),
        names: [term],
      })),
    ];
    return all.length === 0 ? undefined : createTermMatcher(all);
  }, [terms, scope, generating]);
  const knownWikiPages = useMemo(
    () =>
      new Set(
        terms?.scope === scope
          ? terms.entries.flatMap((term) => [
              term.pageId,
              ...(term.redirectedPageIds ?? []),
            ])
          : [],
      ),
    [terms, scope],
  );
  return { termMatcher, knownWikiPages, refreshTerms };
};

/** 回答の要約を取り直す間隔と回数（要約は回答のあとにサーバが作る）。 */
const SUMMARY_POLL_MS = 1500;
const SUMMARY_POLL_TRIES = 10;

/**
 * 回答の要約結果。読み込んだメッセージの metadata にあればそれを使い、
 * 回答が終わったら、その回答の要約結果が届くまで少しのあいだ取り直す。
 */
const useAnswerSummaries = (api: ApiClient, chatId: string) => {
  const [outcomes, setOutcomes] = useState<
    Awaited<ReturnType<ApiClient["chats"]["summaryOutcomes"]>>
  >({});
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const waitFor = useCallback(
    (messageId: string) => {
      clearTimeout(timer.current);
      let tries = 0;
      const poll = () => {
        tries += 1;
        const retry = () => {
          if (tries < SUMMARY_POLL_TRIES) {
            timer.current = setTimeout(poll, SUMMARY_POLL_MS);
          }
        };
        api.chats.summaryOutcomes({ id: chatId }).then((next) => {
          setOutcomes((current) => ({ ...current, ...next }));
          if (next[messageId] === undefined) retry();
        }, retry);
      };
      timer.current = setTimeout(poll, SUMMARY_POLL_MS);
    },
    [api, chatId],
  );
  const outcomeOf = (answers: ChatUIMessage[]) =>
    answers
      .map(({ id, metadata }) => outcomes[id] ?? metadata)
      .findLast(
        (outcome) =>
          outcome?.summary !== undefined || outcome?.summaryError !== undefined,
      );
  return { outcomeOf, waitFor };
};

/** 予約（#102）を取り直す間隔。 */
const QUEUE_POLL_MS = 1000;

/**
 * 会話の予約（#102）。予約はサーバが送るので、送られたら（予約が消えた・サーバで生成中になった）
 * onServerSend で画面に映す。active は、サーバで生成中になったとき。
 */
const useQueue = (
  api: ApiClient,
  chatId: string,
  busy: boolean,
  onServerSend: (active: boolean) => void,
) => {
  const [state, setState] = useState<QueueState>();
  const known = useRef(new Set<string>());
  const missed = useRef(false);
  const busyRef = useRef(busy);
  /** この画面での生成が始まる・終わるたびに増やす。 */
  const busyChanges = useRef(0);
  if (busyRef.current !== busy) busyChanges.current += 1;
  busyRef.current = busy;
  const onServerSendRef = useRef(onServerSend);
  onServerSendRef.current = onServerSend;

  const refresh = useCallback(async () => {
    const requestedAt = busyChanges.current;
    const next = await api.queue.list({ chatId }).catch(() => undefined);
    if (next === undefined) return;
    // 生成中に頼んだ応答が終わってから届いたら、その「生成中」はもう終わった回答のこと（#1339）
    const active = next.active && requestedAt === busyChanges.current;
    const ids = new Set(next.items.map((item) => item.id));
    if ([...known.current].some((id) => !ids.has(id))) missed.current = true;
    known.current = ids;
    setState((current) =>
      JSON.stringify(current) === JSON.stringify(next) ? current : next,
    );
    if (!busyRef.current && (missed.current || active)) {
      missed.current = false;
      onServerSendRef.current(active);
    }
  }, [api, chatId]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), QUEUE_POLL_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  /** 利用者が取り消した予約は、送られたものとして扱わない。 */
  const forget = (id: string) => {
    known.current.delete(id);
  };
  /**
   * 自分で予約したメッセージを覚える。次の取得の前にサーバが送り終えても（質問に答えずに
   * チャットで返信し、回答がすぐ終わったときなど。#422）、送られたことに気づいて読み直せる。
   */
  const track = (id: string) => {
    known.current.add(id);
  };
  return { state, refresh, forget, track };
};

/** 回答中のリンク・用語からノートを開いたときの、元の会話と回答の情報（#557）。 */
export type WikiPaneOpenSource = {
  chatId: string;
  messageId?: string | undefined;
  branchable?: boolean | undefined;
};

/** ノートから「元のチャットに追加」「元のチャットから分岐」で送る指示（#557）。 */
export type NoteAskRequest = {
  chatId: string;
  mode: "append" | "branch";
  messageId?: string | undefined;
  note: NoteRefData;
  quote?: WikiPageQuote | undefined;
  nonce: number;
};

export type ChatViewProps = {
  onDelegations?: (rows: Delegation[]) => void;
  /**
   * 渡すと、回答の選択範囲から Wiki のページを AI で作れる（タスクの会話だけ、#121）。
   * ページを作ったあとに呼ぶ。
   */
  onWikiPageCreated?: (taskId: string) => void;
  /** 検索結果から開いたときに移動する発言（#115）。 */
  focusMessage?: { messageId: string };
  api: ApiClient;
  chat: ChatDto;
  /** 同じスレッドの会話（#76）。2 つ以上あれば切り替えメニューを出す。 */
  branches?: ChatDto[];
  /** 既存の会話を開く。 */
  onSelectBranch?: (chatId: string) => void;
  /** 新規分岐の生成開始後、分岐先を開く。未指定なら従来の会話切替を使う。 */
  onBranchCreated?: (chatId: string) => void;
  /** 別のスレッドの会話を開く（タスク変更の記録の更新元など。#851）。 */
  onOpenChat?: (chatId: string) => void;
  onArchiveBranch?: (chatId: string, archived: boolean) => Promise<void>;
  /**
   * メインで開いている会話を保ったまま、同じスレッドの別の会話をサイドで開く。
   * origin は開いた起点（#267。省くと今の操作から決め、null なら付けない）。
   */
  onOpenSideBranch?: (chatId: string, origin?: ColumnOrigin | null) => void;
  /** 開いているサイドチャットの、紫の破線の起点とその色（#267）。破線をカラムと同じ色で強調する。 */
  sideQuoteOrigins?: readonly { chatId: string; color: number }[] | undefined;
  initialMessages: ChatUIMessage[];
  /** initialMessages が履歴の一部のとき（CoS のスレッド）の、残りの情報。 */
  initialPage?: HistoryPageDto | undefined;
  /** 選べるモデル（system.status から）。 */
  models: ModelInfo[];
  /** 送信・完了など、一覧の表示（タイトル・状態）が変わりうるときに呼ぶ。 */
  onActivity?: () => unknown;
  /** 回答から引用された Wiki ページを開く（Wiki 画面へ移る）。 */
  onOpenWikiPage?: (taskId: string, pageId: string) => void;
  /**
   * 回答中の用語・引用した Wiki ページを、会話の右側のペインで開く。
   * あれば、用語や引用リンクのクリックは Wiki 画面へ移らずにこちらを使う。
   */
  /** 用語・引用のノートを右側のペインで開く（未所属スレッドの限定ノートは taskId: null。#407）。 */
  onOpenWikiPane?: (
    taskId: string | null,
    pageId: string,
    source?: WikiPaneOpenSource,
  ) => void;
  side?: boolean;
  /** 値が変わったら入力欄を開いてフォーカスする。 */
  composerFocusRequest?: number | undefined;
  /** ノートから「元のチャットに追加」「元のチャットから分岐」を選んだときの指示（#557）。 */
  noteAskRequest?: NoteAskRequest | undefined;
  /** ノートにひもづくサイドチャットなど、入力欄に常時表示する参照ノート（#557）。 */
  fixedNoteRef?: NoteRefData | undefined;
  environmentWiki?: boolean | undefined;
  /** スレッドが属するタスク（スレッドの推奨アクションの更新検知に使う。#457）。 */
  task?: TaskDto | undefined;
  /** 未所属のスレッドの移動先候補が変わったら取り直す。 */
  taskMatchBasis?: string;
  taskWikiId?: string | null | undefined;
  onAskSelection?: (quote: AnswerQuote, settings: SendSettings) => void;
  /**
   * 次に送るメッセージに添える引用（Wiki ページの本文から選んだ部分など）。
   * 入力欄の上に出し、送ったら onClearQuote を呼ぶ。
   */
  pendingQuote?: QuoteData | undefined;
  onClearQuote?: () => void;
  /** 作業フォルダ（入力欄の下に出す）。 */
  cwd?: string;
  /** スレッドが属するタスクの環境（入力欄の下に名前を出し、押すと詳細を開く。#192）。 */
  environment?: EnvironmentDto | undefined;
  /** 環境の設定を開く（入力欄の左下の環境名から。#271）。 */
  onEditTaskSettings?: ((taskId: string) => void) | undefined;
  onEditEnvironment?: ((environmentId: string) => void) | undefined;
  /** 入力欄の下にサブスクリプションの利用枠を出す（メインのチャットだけ。#170）。 */
  showRateLimit?: boolean;
  /** 会話の切り替えを出す、画面上部のヘッダーの領域（メインのチャットだけ。#234）。 */
  headerSlot?: HTMLElement | null | undefined;
  /** セッション詳細（#245）の関連リンク・ノートと、実際の会話から開く操作。 */
  relatedLinkPatterns?: readonly string[] | undefined;
  wikiRevision?: number | undefined;
  onOpenTask?: ((taskId: string) => void) | undefined;
  onOpenDetailsWikiPage?:
    | ((taskId: string | null, pageId: string) => void)
    | undefined;
  /** 所属タスク変更はスレッド全体の操作。操作元の会話 ID と表示先を渡す。 */
  onChangeTask?:
    | ((chatId: string, ownerDocument?: Document) => void)
    | undefined;
  /** 会話の設定（未所属のスレッドのディレクトリ。#509）を変えたあとの会話。 */
  onChatChange?: ((chat: ChatDto) => void) | undefined;
  /** 新しい回答の印が付いた会話（#234）。 */
  unreadChatIds?: ReadonlySet<string>;
  /**
   * 発話の引用の引用元がこの会話に無いとき（サイドチャットの引用）に、メインのチャットで示す（#239）。
   */
  onLocateQuoteElsewhere?:
    | ((quote: AnswerQuote, chat: ChatDto) => void)
    | undefined;
  /** サイドチャットの引用の引用元を、この会話の中で示す（メインのチャット。#239）。 */
  quoteFocus?:
    | { quote: AnswerQuote; chatId: string; nonce: number }
    | undefined;
  /** quoteFocus の引用元が、この会話の中で見つかったか。 */
  onQuoteFocusResult?: ((nonce: number, found: boolean) => void) | undefined;
  /** 分岐選択メニューから分岐・経路グラフを開く（#644）。 */
  onOpenGraph?: (() => void) | undefined;
};

/** 引用元を示すときのハイライト（CSS Custom Highlight API の名前。#239）。 */
const QUOTE_FOCUS_HIGHLIGHT = "monet-quote-focus";

type ForkPointDto = Awaited<
  ReturnType<ApiClient["chats"]["forkPoints"]>
>[number];

const NO_UNREAD: ReadonlySet<string> = new Set();
const NO_TASKS: ReadonlySet<string> = new Set();

/** 再接続するまでに生成が終わっていたときに、保存された会話を読み直す回数の上限（#693）。 */
const MISSED_STREAM_RESYNC_LIMIT = 3;

/** 送信の受理を待っている間に同じ会話を開き直しても重複送信しない。 */
const pendingQuoteBatchChats = new Set<string>();

/** 入力欄にフォーカスする。フォーカスできたか（閉じていて隠れているとできない）を返す。 */
const focusComposerIn = (area: { current: HTMLElement | null }): boolean => {
  const textarea = area.current?.querySelector<HTMLTextAreaElement>(
    "textarea:not([disabled])",
  );
  textarea?.focus();
  return textarea != null && document.activeElement === textarea;
};

/** 1 つの会話を表示し、その会話の ID で送信・再接続する。 */
export const ChatView = ({
  api,
  chat,
  initialMessages,
  initialPage,
  models,
  onActivity,
  onOpenWikiPage,
  onOpenWikiPane,
  branches = [],
  onSelectBranch,
  onBranchCreated,
  onOpenChat,
  onArchiveBranch,
  onOpenSideBranch,
  onDelegations,
  sideQuoteOrigins,
  focusMessage,
  onWikiPageCreated,
  side = false,
  composerFocusRequest,
  noteAskRequest,
  fixedNoteRef,
  environmentWiki = false,
  task,
  taskMatchBasis,
  taskWikiId,
  onAskSelection,
  pendingQuote,
  onClearQuote,
  cwd,
  environment,
  onEditEnvironment,
  onEditTaskSettings,
  showRateLimit = false,
  headerSlot,
  relatedLinkPatterns = [],
  wikiRevision = 0,
  onOpenTask,
  onOpenDetailsWikiPage,
  onChangeTask,
  onChatChange,
  unreadChatIds = NO_UNREAD,
  onLocateQuoteElsewhere,
  quoteFocus,
  onQuoteFocusResult,
  onOpenGraph,
}: ChatViewProps) => {
  const chatDefaults = useContext(ChatDefaultsContext);
  /**
   * まだ何も送っていない新規スレッド。最後に選んだモデルと effort を初期値にする（#164）。
   * 分岐した会話・送信済みの会話は、その会話の保存済みの設定を使う。
   */
  const fresh =
    initialMessages.every((m) => geminiQuestionOf(m)) &&
    (initialPage?.older.count ?? 0) === 0 &&
    chat.parentId === null &&
    !chat.hasSession;
  /**
   * 会話に使う AI（#265）。新規スレッドでは最初の送信の前に選び直せる。
   * Claude Code 以外では、その AI のモデル一覧を出し、最後に選んだモデル（Claude 用）は使わない。
   */
  const agents = useContext(AgentsContext);
  const [agent, setAgent] = useState<AgentId>(chat.agent);
  const [clarificationQuestions, setClarificationQuestions] = useState<
    string[]
  >([]);
  const [excludedClarifications, setExcludedClarifications] = useState<
    string[]
  >([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 会話を切り替えたら確認事項の照合状態を初期化する
  useEffect(() => {
    setClarificationQuestions([]);
    setExcludedClarifications([]);
  }, [chat.id]);
  const slashCommands = useSlashCommands(api, {
    agent,
    chatId: chat.id,
    cwd: chat.cwd,
    taskId: chat.taskId,
  });
  const agentModels = modelsOfAgent(agents, agent, models);
  /**
   * 送る前の新規スレッドで、初期値（既定の AI とモデル。#554）を当てる AI か。既定の AI のスレッドか、
   * Claude Code（最後に選んだモデル。#164）のスレッド。
   */
  const usesDefaults = (target: AgentId) =>
    target === "claude-code" || chatDefaults.agentDefaults?.agent === target;
  /** 選ぼうとした AI が使えなかったとき、その理由を出す。 */
  const [unavailableAgent, setUnavailableAgent] = useState<AgentId>();
  const [settings, setSettings] = useState<AgentRunSettings>(() =>
    fresh && usesDefaults(chat.agent)
      ? firstSettingsOfAgent(
          agents,
          chat.agent,
          chatDefaults.defaults,
          models,
          chatDefaults.agentDefaults,
          chatDefaults.modelEfforts,
        )
      : {
          model: chat.model,
          effort: (chat.effort as Effort | null) ?? null,
          fastMode: isFastModeAgent(chat.agent) && chat.fastMode,
        },
  );
  /** この会話で利用者がモデルか effort を選んだか。選んだら初期値で上書きしない。 */
  const pickedSettings = useRef(false);
  // transport は作り直さず、送信時に最新の設定を読む
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  useEffect(
    () => registerNoteModel(chat.id, agent, settings.model),
    [chat.id, agent, settings.model],
  );
  /** 選択範囲から AI で作っている最中のページの語句。 */
  const [generatingTerms, setGeneratingTerms] = useState<string[]>([]);
  /** ページ作成の結果（すでにある・失敗）を、元の回答の下に少しのあいだ出す。 */
  const [termNotice, setTermNotice] = useState<{
    messageId: string;
    text: string;
    tone: "info" | "error";
  }>();
  useEffect(() => {
    if (termNotice === undefined) return;
    const timer = setTimeout(() => setTermNotice(undefined), 8000);
    return () => clearTimeout(timer);
  }, [termNotice]);
  const { termMatcher, knownWikiPages, refreshTerms } = useChatTerms(
    api,
    chat.id,
    chat.taskId,
    generatingTerms,
    environmentWiki,
    taskWikiId,
    task === undefined
      ? (environment?.wikiId ?? undefined)
      : `${task.wikiMode}:${task.environmentWikiId ?? ""}:${task.taskWikiId ?? ""}`,
  );
  // 引用リンクは、ペインがあればペインで開く
  const openWikiPage = useMemo<
    | ((
        taskId: string | null,
        pageId: string,
        source?: WikiPaneOpenSource,
      ) => void)
    | undefined
  >(() => {
    if (onOpenWikiPane !== undefined) return onOpenWikiPane;
    if (onOpenWikiPage === undefined) return undefined;
    return (taskId, pageId) => {
      if (taskId !== null) onOpenWikiPage(taskId, pageId);
    };
  }, [onOpenWikiPane, onOpenWikiPage]);
  const wikiTerms = useMemo<WikiTermsContextValue | undefined>(
    () =>
      onOpenWikiPane === undefined &&
      (chat.taskId === null || onOpenWikiPage === undefined)
        ? undefined
        : {
            load: (pageId) =>
              api.wiki.get({ id: pageId }).catch(() => undefined),
            open: (pageId) => {
              if (chat.taskId !== null && onOpenWikiPage !== undefined) {
                onOpenWikiPage(chat.taskId, pageId);
              } else {
                onOpenWikiPane?.(chat.taskId, pageId, { chatId: chat.id });
              }
            },
            openPane:
              onOpenWikiPane === undefined
                ? undefined
                : (pageId) =>
                    onOpenWikiPane(chat.taskId, pageId, { chatId: chat.id }),
          },
    [api, chat.id, chat.taskId, onOpenWikiPage, onOpenWikiPane],
  );
  const { outcomeOf, waitFor: waitForSummary } = useAnswerSummaries(
    api,
    chat.id,
  );
  /**
   * 読み込んだ会話が生成中だったか（#693）。再接続するまでに生成が終わると、読み込んだ会話には
   * 回答がまだ無く、再接続しても流すものが無い。そのときは保存された会話を読み直す。
   */
  const expectingStream = useRef(
    chat.status === "running" || chat.status === "awaiting_approval",
  );
  /** 上の読み直しの残り回数。生成中のまま残った会話（サーバの再起動など）で読み直し続けないよう限る。 */
  const missedStreamResyncs = useRef(MISSED_STREAM_RESYNC_LIMIT);
  const syncFromServerRef = useRef<() => Promise<boolean>>(async () => false);
  const batchAcceptance = useRef<
    { id: string; accept: () => void } | undefined
  >(undefined);
  const transport = useMemo(
    () =>
      new OrpcChatTransport(
        api,
        () => settingsRef.current,
        () => {
          if (!expectingStream.current || missedStreamResyncs.current <= 0) {
            return;
          }
          expectingStream.current = false;
          missedStreamResyncs.current -= 1;
          // 読み直しの途中（その中の再接続）から呼ばれることがあるので、終わってから読み直す
          setTimeout(() => void syncFromServerRef.current(), 0);
        },
        (id) => {
          if (batchAcceptance.current?.id === id)
            batchAcceptance.current.accept();
        },
      ),
    [api],
  );
  /** この画面で中断・エラーで終わった回答（#300）。 */
  const [interrupted, setInterrupted] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const {
    messages,
    sendMessage,
    regenerate,
    status,
    stop,
    error,
    setMessages,
    resumeStream,
  } = useChat<ChatUIMessage>({
    id: chat.id,
    messages: initialMessages,
    transport,
    // リロード時に生成中なら、途中から表示する
    resume: true,
    onFinish: ({ message, isAbort, isError }) => {
      onActivity?.();
      if (message.metadata?.teleport)
        setTimeout(() => void syncFromServerRef.current(), 200);
      // 中断・エラーで終わった回答は、作業の経過を畳まない（#300。保存後は metadata で分かる）
      if ((isAbort || isError) && message.role === "assistant") {
        setInterrupted((current) => new Set(current).add(message.id));
      }
      // 回答のあとに要約が作られるので、届くまで取り直す
      if (!isAbort && !isError && message.role === "assistant") {
        waitForSummary(message.id);
      }
      // 予約があれば、サーバが次を送る
      setTimeout(() => void queue.refresh(), 200);
      // 回答中に Wiki ツールが作成・削除したノートを、本文のリンクに反映する。
      void refreshTerms();
      // 回答のあとに用語ページが自動で作られるので、少し待ってから取り直す
      setTimeout(() => void refreshTerms(), 3000);
    },
  });
  // タスクや Wiki を変更するツールが成功したら、回答の完了を待たずに画面へ反映する（#415・#436・#646）
  const handledTools = useRef(new Set(changingToolCalls(initialMessages)));
  const root = useRef<HTMLDivElement>(null);
  const taskLinks = useContext(TaskLinksContext);
  /** 最後に押したタスクへのリンクの番号。 */
  const taskLinkRequest = useRef(0);
  const transcript = useRef<HTMLDivElement>(null);
  const transcriptContent = useRef<HTMLDivElement>(null);
  const popupDocument = useColumnDocument();
  /** 開いた直後の位置（一番下か、戻した位置）を保っているか。 */
  const positionHeld = useRef(true);
  const onPrependRef = useRef<(added: readonly ChatUIMessage[]) => void>(
    () => {},
  );
  const liveChat = branches.find((branch) => branch.id === chat.id) ?? chat;
  const [totalInherited, setTotalInherited] = useState(liveChat.inheritedCount);
  useEffect(() => {
    setTotalInherited(liveChat.inheritedCount);
  }, [liveChat.inheritedCount]);
  // 長い CoS のスレッドは最新の一部だけを読み込み、上へスクロールしたら前の履歴を足す
  const {
    omitted,
    olderUsage,
    hasOlder,
    status: olderStatus,
    loadThrough,
    retry: retryOlder,
    refetch: refetchMessages,
    remove: removeMessage,
  } = useOlderMessages({
    api,
    chatId: chat.id,
    initialPage,
    messages,
    setMessages,
    hiddenCount: side ? totalInherited : 0,
    viewport: transcript,
    content: transcriptContent,
    owner: popupDocument ?? document,
    held: positionHeld,
    onStale: useCallback(() => void syncFromServerRef.current(), []),
    onPrepend: useCallback(
      (added: readonly ChatUIMessage[]) => onPrependRef.current(added),
      [],
    ),
  });
  /** 読み込んだ範囲の中の、引き継いだ件数。 */
  const inheritedCount = Math.max(0, totalInherited - omitted);
  /** 会話全体の件数。前の履歴を足しても変わらない。 */
  const messageCount = omitted + messages.length;
  const onActivityRef = useRef(onActivity);
  onActivityRef.current = onActivity;
  const refreshTermsRef = useRef(refreshTerms);
  refreshTermsRef.current = refreshTerms;
  useEffect(() => {
    let taskChanged = false;
    let wikiChanged = false;
    for (const message of messages) {
      for (const part of message.parts) {
        if (
          part.type === "dynamic-tool" &&
          part.state === "output-available" &&
          !handledTools.current.has(part.toolCallId)
        ) {
          if (TASK_CHANGING_TOOLS.has(part.toolName)) {
            handledTools.current.add(part.toolCallId);
            taskChanged = true;
          } else if (WIKI_CHANGING_TOOLS.has(part.toolName)) {
            handledTools.current.add(part.toolCallId);
            wikiChanged = true;
          }
        }
      }
    }
    if (taskChanged || wikiChanged) onActivityRef.current?.();
    if (wikiChanged) void refreshTermsRef.current();
  }, [messages]);
  // 初期値や選べるモデルを読み込み終えたら、送る前の新規スレッドに反映する
  const unsent = omitted === 0 && messages.every((m) => geminiQuestionOf(m));
  useEffect(() => {
    if (!fresh || !unsent || pickedSettings.current) return;
    if (
      agent !== "claude-code" &&
      chatDefaults.agentDefaults?.agent !== agent
    ) {
      setSettings((current) => {
        const next = withRememberedEffort(
          current,
          agent,
          modelsOfAgent(agents, agent, models),
          chatDefaults.modelEfforts,
        );
        return current.effort === next.effort ? current : next;
      });
      return;
    }
    setSettings(
      firstSettingsOfAgent(
        agents,
        agent,
        chatDefaults.defaults,
        models,
        chatDefaults.agentDefaults,
        chatDefaults.modelEfforts,
      ),
    );
  }, [
    fresh,
    unsent,
    chatDefaults.defaults,
    chatDefaults.agentDefaults,
    chatDefaults.modelEfforts,
    agents,
    models,
    agent,
  ]);
  // 既定の AI（#554）が使えずに Claude Code で作った新規スレッドでは、使えない理由を出す
  const notifiedDefaultAgent = useRef(false);
  useEffect(() => {
    const preferred = chatDefaults.agentDefaults?.agent;
    if (
      notifiedDefaultAgent.current ||
      !fresh ||
      !unsent ||
      preferred === undefined ||
      preferred === agent
    ) {
      return;
    }
    if (agentStatusOf(agents, preferred).state !== "unavailable") return;
    notifiedDefaultAgent.current = true;
    setUnavailableAgent(preferred);
  }, [fresh, unsent, chatDefaults.agentDefaults, agents, agent]);
  // 送信済みの会話の AI とモデルが、ほかの所（別の画面など）で変わったら合わせる（#554）
  useEffect(() => {
    if (fresh) return;
    setAgent(chat.agent);
    setSettings({
      model: chat.model,
      effort: (chat.effort as Effort | null) ?? null,
      fastMode: isFastModeAgent(chat.agent) && chat.fastMode,
    });
  }, [fresh, chat.agent, chat.model, chat.effort, chat.fastMode]);
  const [switchingAgent, setSwitchingAgent] = useState(false);
  const [agentWarning, setAgentWarning] = useState<{
    next: AgentId;
    minutes: number;
  }>();
  /** 入力欄で選んだ AI へ切り替え、確定した区切りを読み直す（#679）。 */
  const changeAgent = async (next: AgentId) => {
    if (switchingAgent || busy) return;
    const status = agentStatusOf(agents, next);
    if (status.state !== "ready") {
      setUnavailableAgent(next);
      return;
    }
    // 使えても、知らせておきたいこと（古い Codex CLI など。#533）があれば出す
    setUnavailableAgent(hasAgentNotice(status) ? next : undefined);
    const nextSettings = firstSettingsOfAgent(
      agents,
      next,
      chatDefaults.defaults,
      models,
      chatDefaults.agentDefaults,
      chatDefaults.modelEfforts,
    );
    setSwitchingAgent(true);
    setAgentError(undefined);
    setAgentWarning(undefined);
    try {
      const saved = await api.chats.setAgent({
        id: chat.id,
        agent: next,
        ...nextSettings,
      });
      pickedSettings.current = false;
      setAgent(saved.agent);
      setSettings(nextSettings);
      onChatChange?.(saved);
      (await refetchMessages()).apply();
      notifyChatUpdated(chat.id);
      onActivity?.();
    } catch (failure) {
      setAgentError(
        failure instanceof Error
          ? failure.message
          : "AI を切り替えられませんでした。",
      );
    } finally {
      setSwitchingAgent(false);
    }
  };
  const chooseAgent = (next: AgentId) => {
    if (next === agent || switchingAgent || busy) return;
    const estimate = estimatePromptCache(messages, settings.model);
    const remaining =
      estimate.state === "active" ? estimate.expiresAt - Date.now() : 0;
    if (agentStatusOf(agents, next).state === "ready" && remaining > 0) {
      setAgentWarning({ next, minutes: Math.ceil(remaining / 60_000) });
      return;
    }
    void changeAgent(next);
  };
  const [agentError, setAgentError] = useState<string>();
  const [geminiPicked, setGemini] = useState(false);
  const busy = status === "submitted" || status === "streaming";
  const turns = useMemo(() => groupTurns(messages), [messages]);
  const answerAgents = useMemo(() => {
    const byId = new Map<string, AgentId>();
    let current = agent;
    for (const message of messages.toReversed()) {
      const change = agentSwitchIn(message);
      if (change !== undefined) current = change.from.agent;
      else byId.set(message.id, message.metadata?.agent ?? current);
    }
    return byId;
  }, [agent, messages]);
  const latestTurn = busy
    ? turns.at(-1)
    : turns.findLast((turn) =>
        turn.answers.some((m) => m.role === "assistant"),
      );
  const {
    isOpen,
    setOpen: setDisclosureOpen,
    setMany,
  } = useAnswerDisclosure(latestTurn?.question?.id);
  const { isUnread: isUnreadAnswer, markRead: markAnswerRead } =
    useUnreadAnswers(api, chat.id, messages);
  /** 回答を開閉する。利用者が開いた（開いていたものを閉じた）回答は既読にする。 */
  const setOpen = useCallback(
    (id: string, open: boolean) => {
      setDisclosureOpen(id, open);
      markAnswerRead(id);
    },
    [setDisclosureOpen, markAnswerRead],
  );

  /** サーバが予約を送ったら、保存された会話を読み直して生成の続きを受け取る。 */
  const syncing = useRef(false);
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const shown = useRef({ status, messages });
  shown.current = { status, messages };
  /** 保存できずに画面にだけ残っている回答が、読み直した内容に置き換えると消えるか（#1339）。 */
  const losesUnsavedAnswer = (saved: readonly ChatUIMessage[]) => {
    const { status, messages } = shown.current;
    const question = saved.at(-1);
    return (
      status === "error" &&
      messages.at(-1)?.role === "assistant" &&
      question?.role === "user" &&
      question.id === messages.findLast(({ role }) => role === "user")?.id
    );
  };
  /**
   * 返り値は、読み直した内容を画面に反映したか。
   * active は、サーバで次の生成が始まっていると分かっているとき。画面にだけ残る回答も置き換える。
   */
  const syncFromServer = async (active = false): Promise<boolean> => {
    if (syncing.current) return false;
    syncing.current = true;
    let applied = false;
    try {
      const latest = await refetchMessages();
      if (busyRef.current) return false;
      if (!active && losesUnsavedAnswer(latest.messages)) return false;
      latest.apply();
      applied = true;
      onActivity?.();
      if (
        latest.chat.status === "running" ||
        latest.chat.status === "awaiting_approval"
      ) {
        // 読み込んでから再接続するまでに生成が終わったら、もう一度読み直す（#693）
        expectingStream.current = true;
        await resumeStream();
      }
    } catch {
      // 次の取り直しで追いつく
    } finally {
      syncing.current = false;
    }
    return applied;
  };
  syncFromServerRef.current = syncFromServer;
  const queue = useQueue(
    api,
    chat.id,
    busy,
    (active) => void syncFromServer(active),
  );
  // サイドチャットから分岐の要約を取り込んだら（#481）、保存された会話を読み直す
  useChatUpdated(chat.id, () => void syncFromServer());
  const hasSideBranches = branches.some(
    (branch) => branch.parentId === chat.id,
  );
  const hasSideReceipts = messages.some(
    (message, index) =>
      index >= inheritedCount &&
      branchSummaryOf(message.parts)?.sideChat !== undefined,
  );
  const summarizing = messages.some((message, index) => {
    if (index < inheritedCount) return false;
    const data = branchSummaryOf(message.parts);
    return (
      data?.summaryState === "pending" || data?.preview?.state === "pending"
    );
  });
  const latestSideReceipt = messages.findLast(
    (message) => branchSummaryOf(message.parts)?.sideChat !== undefined,
  )?.id;
  /** 読み直しても範囲に無かった（前の履歴にある）記録。同じ記録で読み直し続けない。 */
  const syncedReceipt = useRef<string>(undefined);
  useEffect(() => {
    if (busy || (!hasSideBranches && !hasSideReceipts && !summarizing)) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      try {
        const latest = await api.chats.latestSideChatReceipt({ id: chat.id });
        if (
          active &&
          (summarizing ||
            (latest !== null &&
              latest !== latestSideReceipt &&
              latest !== syncedReceipt.current))
        ) {
          // 反映できなかったら、次の確認でもう一度読み直す
          if (await syncFromServerRef.current())
            syncedReceipt.current = latest ?? undefined;
        }
      } catch {
        // 次の確認で追いつく。
      } finally {
        if (active) timer = setTimeout(() => void check(), 1500);
      }
    };
    void check();
    return () => {
      active = false;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [
    api,
    chat.id,
    busy,
    hasSideBranches,
    hasSideReceipts,
    latestSideReceipt,
    summarizing,
  ]);
  const queueState = queue.state;
  const queueing =
    busy ||
    (queueState !== undefined &&
      !queueState.paused &&
      queueState.items.some((item) => item.status !== "held"));

  /** 「ここから分岐」で選んだ回答（HEAD）。送信すると新しい会話を作る。取り消すと元に戻る。 */
  const [restoredNoteRef] = useState(() => loadDraftNoteRef(chat.id));
  const [branchFrom, setBranchFrom] = useState<string | undefined>(() =>
    initialMessages.some(
      (message) =>
        message.id === restoredNoteRef?.branchFrom &&
        message.role === "assistant",
    ) || omitted > 0
      ? restoredNoteRef?.branchFrom
      : undefined,
  );
  /**
   * 生成中に「ここから分岐」で選んだか（#423）。HEAD と生成中の回答はそのまま見せ、
   * 送ると選んだ回答から分岐した会話をサイドチャットで生成する。入力中に生成が終わっても変えない。
   */
  const [branchToSide, setBranchToSide] = useState(false);
  // 起点の回答が、まだ読み込んでいない前の履歴にあれば読み込む
  const branchFromLoaded =
    branchFrom === undefined || messages.some(({ id }) => id === branchFrom);
  useEffect(() => {
    if (branchFrom === undefined || branchFromLoaded) return;
    let cancelled = false;
    void loadThrough(branchFrom).then((found) => {
      // 通信に失敗しただけなら、起点を残す（送信は起点から分岐する）
      if (!cancelled && found === null) setBranchFrom(undefined);
    });
    return () => {
      cancelled = true;
    };
  }, [branchFrom, branchFromLoaded, loadThrough]);
  const [creatingBranch, setCreatingBranch] = useState(false);
  const [branchError, setBranchError] = useState<string>();
  /**
   * 回答の選択範囲から、この会話（branch なら選んだ回答から分岐する新しい会話）に添える引用（#222）。
   * 外から渡す pendingQuote（Wiki ページの引用）があれば、そちらを使う。
   */
  const [ownQuote, setOwnQuote] = useState<{
    quote: QuoteData;
    branch: boolean;
  }>();
  const [quotePairs, setQuotePairs] = useState<QuoteQuestionPair[]>(() =>
    loadQuotePairs(chat.id),
  );
  const pairsRef = useRef(quotePairs);
  const [branchPairs, setBranchPairs] = useState<QuoteQuestionPair[]>([]);
  const branchPairTarget =
    branchFrom !== undefined && ownQuote?.branch === true
      ? branchQuoteDraftTarget(chat.id, branchFrom)
      : undefined;
  const updateBranchPairs = (next: QuoteQuestionPair[]) => {
    if (branchPairTarget !== undefined) saveQuotePairs(branchPairTarget, next);
    setBranchPairs(next);
    if (next.length === 0) cancelBranch();
    setBatchError(undefined);
  };
  const [focusedPair, setFocusedPair] = useState<string>();
  const batchInFlight = useRef(false);
  const [batchSending, setBatchSending] = useState(() =>
    pendingQuoteBatchChats.has(chat.id),
  );
  const [batchError, setBatchError] = useState<string>();
  const updatePairs = (next: QuoteQuestionPair[]) => {
    pairsRef.current = next;
    saveQuotePairs(chat.id, next);
    setQuotePairs(next);
    if (next.length === 0) onClearQuote?.();
    setBatchError(undefined);
  };
  useEffect(() => {
    const refresh = () => {
      const next = loadQuotePairs(chat.id);
      pairsRef.current = next;
      setQuotePairs(next);
      setBatchSending(pendingQuoteBatchChats.has(chat.id));
    };
    const updated = (event: Event) => {
      if ((event as CustomEvent<string>).detail === chat.id) refresh();
    };
    const storageUpdated = (event: StorageEvent) => {
      if (event.key === DRAFT_STORAGE_PREFIX + quoteBatchDraftKey(chat.id))
        refresh();
    };
    window.addEventListener(QUOTE_PAIRS_CHANGED, updated);
    window.addEventListener("storage", storageUpdated);
    return () => {
      window.removeEventListener(QUOTE_PAIRS_CHANGED, updated);
      window.removeEventListener("storage", storageUpdated);
    };
  }, [chat.id]);
  const branchBatchActive =
    branchPairTarget !== undefined && branchPairs.length > 0;
  const batchActive =
    branchBatchActive ||
    (branchFrom === undefined &&
      pendingQuote === undefined &&
      quotePairs.length > 0);
  /** ノートから「元のチャットに追加」「元のチャットから分岐」で添えた参照ノート（#557）。 */
  const [pendingNoteRef, updatePendingNoteRef] = useState<
    NoteRefData | undefined
  >(restoredNoteRef?.note);
  const setPendingNoteRef = (note: NoteRefData | undefined) => {
    if (note === undefined) saveDraftNoteRef(chat.id, undefined);
    updatePendingNoteRef(note);
  };
  useEffect(() => {
    saveDraftNoteRef(
      chat.id,
      pendingNoteRef === undefined
        ? undefined
        : { note: pendingNoteRef, branchFrom },
    );
  }, [chat.id, pendingNoteRef, branchFrom]);
  const cancelPositionRestore = useCancelPositionRestore();
  // 回答の選択範囲は、どの会話でも引用して質問できる（#222）
  const selection = useTextSelection(
    transcript,
    "data-assistant-message",
    true,
  );
  const selectedMessageId = selection?.sourceId;
  /**
   * 入力欄を開いているか（#272）。読むために開いた会話では閉じておき、「メッセージを追加」で開く。
   * 閉じても Composer は描画したままにし、下書き・添付・引用を残す。
   */
  const [composerOpen, setComposerOpen] = useState(
    () =>
      quotePairs.length > 0 ||
      composerInitiallyOpen(chat.id, initialMessages.length),
  );
  const composer = useRef<ComposerHandle>(null);
  /** 閉じていた入力欄を開いたら、描画した直後にフォーカスする。 */
  const focusAfterOpen = useRef(false);
  useLayoutEffect(() => {
    if (!composerOpen || !focusAfterOpen.current) return;
    focusAfterOpen.current = false;
    focusComposerIn(composerArea);
  }, [composerOpen]);
  /** 入力欄を開いてフォーカスする。 */
  const openComposer = () => {
    if (focusComposerIn(composerArea)) return;
    focusAfterOpen.current = true;
    setComposerOpen(true);
  };
  const openComposerRef = useRef(openComposer);
  openComposerRef.current = openComposer;
  useEffect(() => {
    if (composerFocusRequest !== undefined) {
      const id = pairsRef.current.at(-1)?.id;
      if (id === undefined) openComposerRef.current();
      else {
        setComposerOpen(true);
        setFocusedPair(id);
        composerArea.current
          ?.querySelector<HTMLTextAreaElement>(
            `textarea[data-quote-question-id="${CSS.escape(id)}"]`,
          )
          ?.focus();
      }
    }
  }, [composerFocusRequest]);
  useEffect(() => {
    const added = (event: Event) => {
      const { target, id } = (
        event as CustomEvent<{ target: string; id: string }>
      ).detail;
      if (target !== chat.id) return;
      setGemini(false);
      setOwnQuote(undefined);
      setBranchFrom(undefined);
      setBranchToSide(false);
      setBranchError(undefined);
      setFocusedPair(id);
      setComposerOpen(true);
    };
    window.addEventListener(QUOTE_PAIR_ADDED, added);
    return () => window.removeEventListener(QUOTE_PAIR_ADDED, added);
  }, [chat.id]);
  const cancelBranch = () => {
    setBranchFrom(undefined);
    setBranchToSide(false);
    setBranchError(undefined);
    // 分岐して質問するための引用も、一緒に取り消す
    setOwnQuote((current) => (current?.branch === true ? undefined : current));
  };
  const selectedTurn =
    selection === undefined
      ? undefined
      : turns.find((turn) =>
          turn.answers.some((m) => m.id === selectedMessageId),
        );
  const selectedAnswer =
    (!busy || selectedTurn !== turns.at(-1)) &&
    (selectedTurn?.question === undefined || isOpen(selectedTurn.question.id))
      ? selectedTurn?.answers.find((m) => m.id === selectedMessageId)
      : undefined;
  /** 選んだ回答から分岐できるか（分岐元の回答の位置が分かるか）。 */
  const branchable = selection !== undefined && canBranchFrom(selectedAnswer);
  const selectedQuote = (): AnswerQuote | undefined =>
    selection === undefined
      ? undefined
      : {
          text: selection.text,
          ...(selection.diagram ? { diagram: selection.diagram } : {}),
          sourceMessageId: selection.sourceId,
          ...(selection.range === undefined ? {} : { range: selection.range }),
        };
  const askSelection =
    branchable && onAskSelection !== undefined
      ? () => {
          const quote = selectedQuote();
          if (quote === undefined) return;
          onAskSelection(quote, settingsRef.current);
          (popupDocument ?? document).getSelection()?.removeAllRanges();
        }
      : undefined;
  /** 表示中の会話に、引用を添えて続ける（#222）。 */
  const quoteHere =
    selection !== undefined
      ? () => {
          const quote = selectedQuote();
          if (quote === undefined) return;
          setBranchFrom(undefined);
          setBranchError(undefined);
          if (batchInFlight.current || pendingQuoteBatchChats.has(chat.id))
            return;
          // 別の送信先の下書きには触れない。
          setGemini(false);
          setOwnQuote(undefined);
          setBranchToSide(false);
          const id = crypto.randomUUID();
          updatePairs(addQuotePair(pairsRef.current, id, quote));
          setFocusedPair(id);
          setComposerOpen(true);
          (popupDocument ?? document).getSelection()?.removeAllRanges();
        }
      : undefined;
  /** 選んだ回答を起点に、同じスレッドの別の会話へ分岐して質問する（サイドチャット。#222）。 */
  const branchWithQuote =
    branchable && side && selectedAnswer !== undefined
      ? () => {
          const quote = selectedQuote();
          if (quote === undefined) return;
          setBranchError(undefined);
          if (batchInFlight.current || pendingQuoteBatchChats.has(chat.id))
            return;
          setBranchFrom(selectedAnswer.id);
          setBranchToSide(busy);
          setOwnQuote({ quote, branch: true });
          const target = branchQuoteDraftTarget(chat.id, selectedAnswer.id);
          const id = crypto.randomUUID();
          const next = addQuotePair(loadQuotePairs(target), id, quote);
          saveQuotePairs(target, next);
          setBranchPairs(next);
          setFocusedPair(id);
          setComposerOpen(true);
          (popupDocument ?? document).getSelection()?.removeAllRanges();
        }
      : undefined;
  const askChoices: AskChoice[] = side
    ? [
        {
          label: "このサイドチャットで続ける",
          onClick: quoteHere,
          title: "選んだ部分を引用して、このサイドチャットで質問します",
        },
        {
          label: "別の会話に分岐して質問",
          onClick: branchWithQuote,
          title:
            branchWithQuote === undefined
              ? "この回答からは分岐できません"
              : "選んだ回答を起点に、同じスレッドの新しい会話で質問します（送信したときに作ります）",
        },
      ]
    : [
        {
          label: "この会話で続ける",
          onClick: quoteHere,
          title: "選んだ部分を引用して、表示中の会話で質問します",
        },
        ...(onAskSelection === undefined
          ? []
          : [
              {
                label: "サイドチャットで質問",
                onClick: askSelection,
                title:
                  askSelection === undefined
                    ? "この回答からは分岐できません"
                    : "選んだ回答を起点に、新しいサイドチャットで質問します",
              },
            ]),
      ];
  const taskId = chat.taskId;
  const activeWikiId = environmentWiki
    ? (task?.environmentWikiId ?? environment?.wikiId ?? null)
    : taskWikiId !== undefined
      ? taskWikiId
      : task !== undefined
        ? task.wikiId
        : (environment?.wikiId ?? null);
  const hasActiveWiki = taskId !== null && activeWikiId !== null;
  /** 選んだ語句のノートを AI で作る。画面は移らず、できたら用語として表示する（#407）。 */
  const generatePage = async (
    messageId: string,
    term: string,
    target: NoteTarget,
  ) => {
    setTermNotice(undefined);
    setGeneratingTerms((current) => [...current, term]);
    try {
      const { page, created } = await api.wiki.generate({
        selection: { agent, model: settings.model },
        chatId: chat.id,
        messageId,
        term,
        target,
      });
      await refreshTerms();
      if (taskId !== null) onWikiPageCreated?.(taskId);
      if (!created) {
        setTermNotice({
          messageId,
          tone: "info",
          text: `「${page.title}」のノートはすでにあります。`,
        });
      }
    } catch {
      setTermNotice({
        messageId,
        tone: "error",
        text: `「${term}」のノートを作成できませんでした。もう一度お試しください。`,
      });
    } finally {
      setGeneratingTerms((current) => current.filter((t) => t !== term));
    }
  };
  const selectedTerm = (selection?.diagram?.label ?? selection?.text)?.trim();
  const createPageBlocker =
    selectedTerm === undefined || !isPageTerm(selectedTerm)
      ? "1 行・2〜40 文字の語句を選ぶと、ノートを作れます"
      : generatingTerms.some(
            (term) => normalizeTerm(term) === normalizeTerm(selectedTerm),
          )
        ? "この語句のノートを作成しています"
        : undefined;
  const createPageWithTarget = (target: NoteTarget) =>
    selection !== undefined &&
    selectedTerm !== undefined &&
    createPageBlocker === undefined
      ? () => {
          void generatePage(selection.sourceId, selectedTerm, target);
          (popupDocument ?? document).getSelection()?.removeAllRanges();
        }
      : undefined;
  const createPageChoices: AskChoice[] =
    taskId === null
      ? [
          {
            label: "このスレッドだけに作成",
            onClick: createPageWithTarget("thread"),
            title:
              createPageBlocker ??
              "このスレッドと分岐だけで使えるノートを AI で作ります（画面は移りません）",
          },
        ]
      : [
          {
            label: "このタスクだけに作成",
            onClick: createPageWithTarget("task"),
            title:
              createPageBlocker ??
              "このタスクのスレッドと分岐だけで使えるノートを AI で作ります（Wiki には載りません）",
          },
          ...(hasActiveWiki
            ? [
                {
                  label: "Wikiに作成",
                  onClick: createPageWithTarget("wiki"),
                  title:
                    createPageBlocker ??
                    "利用中の Wiki にノートを AI で作ります（画面は移りません）",
                },
              ]
            : []),
        ];
  const branchIndex =
    branchFrom === undefined
      ? -1
      : messages.findIndex((message) => message.id === branchFrom);
  // 生成中に選んだ起点（#423）では、HEAD と生成中の回答を隠さない
  const visibleCount =
    branchIndex < 0 || branchToSide ? messages.length : branchIndex + 1;
  const branchOrigin = branchIndex < 0 ? undefined : messages[branchIndex];
  // 別スレッドからの記録追記などでサーバ側の更新日時が進んだら、待機中の会話を読み直す（#851）
  const liveUpdatedAtMs = new Date(liveChat.updatedAt).getTime();
  const syncedUpdatedAtRef = useRef(liveUpdatedAtMs);
  useEffect(() => {
    if (busy) {
      syncedUpdatedAtRef.current = Math.max(
        syncedUpdatedAtRef.current,
        liveUpdatedAtMs,
      );
      return;
    }
    if (liveUpdatedAtMs > syncedUpdatedAtRef.current) {
      syncedUpdatedAtRef.current = liveUpdatedAtMs;
      void syncFromServerRef.current();
    }
  }, [busy, liveUpdatedAtMs]);
  const firstVisible = side ? inheritedCount : 0;
  /** 表示しているターンのうち、回答を開閉できるもの（質問の ID）。 */
  const toggleableIds = turns
    .filter(({ start }) => start >= firstVisible && start < visibleCount)
    .flatMap((turn) => {
      const { question } = turn;
      if (question === undefined) return [];
      const shown = Math.min(
        turn.answers.length,
        visibleCount - turn.start - 1,
      );
      return shown > 0 || (busy && turn === latestTurn) ? [question.id] : [];
    });

  /** 利用者が開いた、自動通知のまとまり。 */
  const [openNotices, setOpenNotices] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const focusMessageId = focusMessage?.messageId;
  const focusIndex = messages.findIndex((m) => m.id === focusMessageId);
  const focusVisible = focusIndex >= 0 && focusIndex < visibleCount;
  // 開く発言が、まだ読み込んでいない前の履歴にあれば読み込む
  const focusOmitted = focusIndex < 0 && omitted > 0;
  useEffect(() => {
    if (focusMessage !== undefined && focusOmitted)
      void loadThrough(focusMessage.messageId);
  }, [focusMessage, focusOmitted, loadThrough]);
  // 会話を開いたら一番下を表示する。検索結果などから発言を開いたときは、その発言を優先する（#1259）
  const lastMessage = messages.at(-1);
  // 戻る・進むで開いたときは、離れたときの位置と、開いていた回答を戻す
  const chatPath = pathForChat(chat.id);
  const keepPosition = useScrollPosition({
    memoryKey: side ? `side:${chatPath}` : chatPath,
    openAtBottom: true,
    details: () => ({
      open: toggleableIds.filter(isOpen),
      closed: toggleableIds.filter((id) => !isOpen(id)).slice(-1),
      notices: [...openNotices],
    }),
    onRestore: ({ open, closed, notices }, { anchor }) => {
      setMany(open, true);
      setMany(closed, false);
      setOpenNotices(new Set(notices));
      if (anchor !== undefined) void loadThrough(anchor.messageId);
    },
    held: positionHeld,
    root,
    viewport: transcript,
    content: transcriptContent,
    owner: popupDocument ?? document,
    skip: focusVisible,
    revision: [
      messageCount,
      lastMessage?.id,
      // ツールの進行など、本文が伸びない変化も含める
      lastMessage?.parts.map((part) => ("state" in part ? part.state : "")),
      lastMessage === undefined ? 0 : textOf(lastMessage).length,
    ].join(":"),
  });

  // コマンドパレットの「すべての回答を展開／折りたたむ」の対象として登録する（#285）
  const answerToggleKey = useId();
  const activateChat = () => {
    activateAnswerToggle(answerToggleKey);
    rememberView(pathForChat(liveChat.id));
  };
  const answerToggle = useRef<AnswerToggleTarget>({
    total: 0,
    openCount: 0,
    setAll: () => {},
  });
  /** 「すべての回答を展開」のあとか。あとから足した前の履歴の回答も開く。 */
  const allOpened = useRef(false);
  onPrependRef.current = (added) => {
    for (const id of changingToolCalls(added)) handledTools.current.add(id);
    if (!allOpened.current) return;
    const ids = added.flatMap(({ id, role }) => (role === "user" ? [id] : []));
    for (const id of ids) markAnswerRead(id);
    setMany(ids, true);
  };
  answerToggle.current = {
    chatId: liveChat.id,
    total: toggleableIds.length,
    openCount: toggleableIds.filter(isOpen).length,
    setAll: (open) => {
      allOpened.current = open;
      keepPosition();
      for (const id of toggleableIds) {
        if (isOpen(id) !== open) markAnswerRead(id);
      }
      setMany(toggleableIds, open);
    },
  };
  useEffect(
    () =>
      registerAnswerToggle(answerToggleKey, !side, () => answerToggle.current),
    [answerToggleKey, side],
  );

  /** 折りたたむ自動通知。表示する順が決まってから入れる。 */
  const noticeFoldsRef = useRef<ReadonlyMap<string, NoticeFold>>(new Map());
  const setNoticesOpen = useCallback((key: string, open: boolean) => {
    setOpenNotices((current) => {
      if (open) return new Set(current).add(key);
      // 前の履歴を足すと、まとまりの key（最初の通知）が変わる。以前の key も外す
      const folds = noticeFoldsRef.current;
      return new Set(
        [...current].filter((id) => (folds.get(id)?.key ?? id) !== key),
      );
    });
  }, []);

  // 検索結果から開いた発言へ移動し、しばらく強調する
  const [highlighted, setHighlighted] = useState<typeof focusMessage>();
  const focusAnswerId = turns.find(
    (turn) =>
      turn.question?.id === focusMessageId ||
      turn.answers.some((m) => m.id === focusMessageId),
  )?.question?.id;
  useEffect(() => {
    if (focusMessage === undefined || !focusVisible) {
      setHighlighted(undefined);
      return;
    }
    if (focusAnswerId !== undefined) setOpen(focusAnswerId, true);
    const fold = noticeFoldsRef.current.get(focusMessage.messageId);
    if (fold !== undefined) setNoticesOpen(fold.key, true);
    setHighlighted(focusMessage);
    const timer = setTimeout(() => setHighlighted(undefined), 2500);
    return () => clearTimeout(timer);
  }, [focusMessage, focusVisible, focusAnswerId, setOpen, setNoticesOpen]);
  useEffect(() => {
    if (highlighted === undefined) return;
    cancelPositionRestore();
    document
      .querySelector(`[data-message-id="${CSS.escape(highlighted.messageId)}"]`)
      ?.scrollIntoView({ block: "center" });
  }, [highlighted, cancelPositionRestore]);

  const createBranch = async (
    parentMessageId: string,
    parts: ChatUIMessage["parts"],
  ) => {
    setCreatingBranch(true);
    setBranchError(undefined);
    const branchId = crypto.randomUUID();
    try {
      const { model, effort, fastMode } = settingsRef.current;
      await api.chat.branch({
        parentId: chat.id,
        messageId: parentMessageId,
        branchId,
        message: { id: crypto.randomUUID(), role: "user", parts },
        model,
        ...(effort === undefined ? {} : { effort }),
        ...(isFastModeAgent(agent) ? { fastMode } : {}),
        ...(side ? { selectBranch: false, sideDelivery: true } : {}),
      });
      cancelBranch();
      onActivity?.();
      // 分岐して送った先の会話でも、続けて書けるよう入力欄を開いておく（#272）
      markComposing(branchId);
      (onBranchCreated ?? onSelectBranch)?.(branchId);
      return true;
    } catch (error) {
      setBranchError(
        error instanceof Error ? error.message : "分岐できませんでした。",
      );
      return false;
    } finally {
      setCreatingBranch(false);
    }
  };

  const [queueError, setQueueError] = useState<string>();
  const queueAction = async (action: () => Promise<unknown>) => {
    setQueueError(undefined);
    try {
      await action();
    } catch (error) {
      setQueueError(
        error instanceof Error ? error.message : "予約を変更できませんでした。",
      );
    }
    await queue.refresh();
  };

  /** Gemini に渡す、画面に読み込んでいない前の履歴。firstId は、画面の最初の発言。 */
  const [geminiOlder, setGeminiOlder] = useState<{
    firstId: string;
    messages: ChatUIMessage[];
  }>();
  const firstMessageId = messages[0]?.id;
  const needsGeminiOlder =
    geminiPicked &&
    omitted > 0 &&
    firstMessageId !== undefined &&
    geminiOlder?.firstId !== firstMessageId;
  useEffect(() => {
    if (!needsGeminiOlder || firstMessageId === undefined) return;
    let cancelled = false;
    api.chats.get({ id: chat.id }).then(
      (saved) => {
        if (cancelled) return;
        const all = saved.messages as ChatUIMessage[];
        const end = all.findIndex(({ id }) => id === firstMessageId);
        setGeminiOlder({
          firstId: firstMessageId,
          messages: all.slice(0, Math.max(0, end)),
        });
      },
      () => {
        if (cancelled) return;
        // 履歴が欠けたまま渡さない
        setGemini(false);
        setAgentError("Gemini に渡す履歴を読み込めませんでした。");
      },
    );
    return () => {
      cancelled = true;
    };
  }, [api, chat.id, needsGeminiOlder, firstMessageId]);

  /** 次に送るメッセージに添える引用。 */
  const quote: QuoteData | undefined = branchBatchActive
    ? undefined
    : (pendingQuote ?? ownQuote?.quote);
  // 表示場所ではなく、ブラウザ送信で記録・転送可能かを判定する。
  // 引用とノート参照はGeminiの記録経路には含まれない。
  const geminiUnavailableReason =
    quote !== undefined || batchActive || pendingNoteRef !== undefined
      ? "引用・参照付き質問は非対応"
      : undefined;
  const gemini = geminiPicked && geminiUnavailableReason === undefined;
  useEffect(() => {
    if (geminiUnavailableReason !== undefined) setGemini(false);
  }, [geminiUnavailableReason]);
  const clearQuote = () => {
    if (pendingQuote !== undefined) {
      onClearQuote?.();
      return;
    }
    if (ownQuote?.branch === true) cancelBranch();
    setOwnQuote(undefined);
  };
  /** 送るメッセージの parts（添える参照ノート・引用・画像・本文）。 */
  const partsOf = (
    text: string,
    images: ImageAttachment[],
  ): ChatUIMessage["parts"] => [
    ...(pendingNoteRef === undefined
      ? []
      : [{ type: "data-note-ref" as const, data: pendingNoteRef }]),
    ...(quote === undefined
      ? []
      : [{ type: "data-quote" as const, data: quote }]),
    ...imageFileParts(images),
    ...(text === "" ? [] : [{ type: "text" as const, text }]),
  ];
  /**
   * 現在地を維持して送る分岐元（#225）。HEAD までの、生成中でない最後の回答。
   * 生成中は、生成中のターン（最後の質問とその回答）を除いた最後の回答から分岐するので、
   * 回答を待たずに次々と質問できる。HEAD は動かさない。
   * 送れないときは理由。メインのチャットで、分岐をサイドで開けるときだけ使う。
   */
  const generatingFrom =
    busy && branchFrom === undefined
      ? messages.findLastIndex((message) => message.role === "user")
      : -1;
  const branchBase = branchToSide
    ? branchOrigin
    : messages
        .slice(0, generatingFrom >= 0 ? generatingFrom : visibleCount)
        .findLast(
          (message) =>
            message.role === "assistant" &&
            !agentSwitchIn(message) &&
            !geminiQuestionOf(message) &&
            !isBranchSummaryMessage(message) &&
            !isThreadNoteMessage(message),
        );
  const branchSendBlocker =
    branchBase === undefined
      ? busy
        ? "生成が終わった回答がまだありません。最初の回答が終わってから送ってください。"
        : "分岐元の回答がまだありません。回答が届いてから送ってください。"
      : !canBranchFrom(branchBase)
        ? "この回答からは分岐できません。"
        : creatingBranch
          ? "分岐を作成しています。"
          : undefined;
  const sendPartsToBranch = async (
    parts: ChatUIMessage["parts"],
    options: {
      selectBranch: boolean;
      onSent?: () => void;
      sideRecommendationActionId?: string;
      retryRecommendationFromChatId?: string;
    },
  ) => {
    if (branchSendBlocker !== undefined || branchBase === undefined) {
      return undefined;
    }
    if (onOpenSideBranch === undefined) return undefined;
    requestNotificationPermission();
    setCreatingBranch(true);
    setBranchError(undefined);
    const branchId = crypto.randomUUID();
    try {
      const { model, effort, fastMode } = settingsRef.current;
      await api.chat.branch({
        parentId: chat.id,
        messageId: branchBase.id,
        branchId,
        selectBranch: options.selectBranch,
        sideDelivery: true,
        ...(options.sideRecommendationActionId === undefined
          ? {}
          : { sideRecommendationActionId: options.sideRecommendationActionId }),
        ...(options.retryRecommendationFromChatId === undefined
          ? {}
          : {
              retryRecommendationFromChatId:
                options.retryRecommendationFromChatId,
            }),
        message: {
          id: crypto.randomUUID(),
          role: "user",
          parts,
        },
        model,
        ...(effort === undefined ? {} : { effort }),
        ...(isFastModeAgent(agent) ? { fastMode } : {}),
      });
      // メインの会話と現在地（HEAD）はそのまま。回答はサイドチャットに出す
      options.onSent?.();
      onActivity?.();
      // 送った先のサイドチャットでも、続けて書けるよう入力欄を開いておく（#272）
      markComposing(branchId);
      if (branchToSide) {
        // 生成中に選んだ起点（#423）は、選んだ回答を起点として強調する
        const origin = root.current?.querySelector<HTMLElement>(
          "[data-branch-origin]",
        );
        cancelBranch();
        onOpenSideBranch(
          branchId,
          origin == null ? null : { kind: "element", element: origin },
        );
        return branchId;
      }
      // 起点は HEAD の回答で、押したボタンではないので強調しない
      onOpenSideBranch(branchId, null);
      return branchId;
    } catch (failure) {
      setBranchError(
        (failure as { code?: unknown } | undefined)?.code ===
          "TOO_MANY_REQUESTS"
          ? "同時に生成できる会話の数の上限に達しています。どれかの回答が終わってから送ってください（入力した内容はそのまま残ります）。"
          : failure instanceof Error
            ? failure.message
            : "分岐できませんでした。",
      );
      return undefined;
    } finally {
      setCreatingBranch(false);
    }
  };

  /** 送ったので、添えた引用・参照ノートを外す（分岐の取り消しはしない）。 */
  const quoteSent = () => {
    onClearQuote?.();
    setOwnQuote(undefined);
    setPendingNoteRef(undefined);
  };

  const sendToBranch = async (text: string, images: ImageAttachment[]) => {
    if (batchActive) return submitQuoteBatch("branch", images);
    const branchId = await sendPartsToBranch(partsOf(text, images), {
      selectBranch: !side,
      onSent: quoteSent,
    });
    return branchId !== undefined;
  };

  const sendAccepted = async (
    id: string,
    parts: ChatUIMessage["parts"],
  ): Promise<boolean> => {
    markComposing(chat.id);
    const accepted = await new Promise<boolean>((resolve) => {
      batchAcceptance.current = { id, accept: () => resolve(true) };
      void sendMessage({ id, parts }).then(
        () => resolve(false),
        () => resolve(false),
      );
    });
    if (accepted) return true;
    // 受理前に通信が途切れた場合も、既に保存された発話なら重複送信しない。
    const latest = await refetchMessages().catch(() => undefined);
    if (latest?.messages.some((message) => message.id === id)) return true;
    latest?.apply();
    return false;
  };

  /** 受理されたときだけ下書きを移す。予約はサーバ側に保存できた時点で受理扱い。 */
  const submitQuoteBatch = async (
    mode: "send" | "queue" | "now" | "branch" | "inlineBranch",
    images: ImageAttachment[],
  ): Promise<boolean> => {
    // 現在地維持の送信でも、引用が選択済み分岐の下書きならその送信先だけを読む。
    const usesBranchDraft =
      mode === "inlineBranch" || (mode === "branch" && branchBatchActive);
    const target = usesBranchDraft ? branchPairTarget : chat.id;
    if (target === undefined) return false;
    const snapshot = loadQuotePairs(target);
    if (
      batchInFlight.current ||
      pendingQuoteBatchChats.has(chat.id) ||
      !batchActive ||
      !quoteBatchReady(snapshot)
    )
      return false;
    const parts: ChatUIMessage["parts"] = [
      ...(pendingNoteRef === undefined
        ? []
        : [{ type: "data-note-ref" as const, data: pendingNoteRef }]),
      ...quoteBatchParts(snapshot),
      ...imageFileParts(images),
    ];
    const id = crypto.randomUUID();
    batchInFlight.current = true;
    pendingQuoteBatchChats.add(chat.id);
    setBatchSending(true);
    setBatchError(undefined);
    requestNotificationPermission();
    try {
      if (mode === "inlineBranch") {
        if (
          branchFrom === undefined ||
          !(await createBranch(branchFrom, parts))
        )
          return false;
      } else if (mode === "branch") {
        const branchId = await sendPartsToBranch(parts, {
          selectBranch: !side,
        });
        if (branchId === undefined) return false;
      } else if (mode === "send") {
        if (!(await sendAccepted(id, parts)))
          throw new Error("質問を送信できませんでした。下書きは残っています。");
      } else {
        if (mode === "now") markInterruptedAnswer();
        const input = {
          chatId: chat.id,
          message: { id, role: "user" as const, parts },
        };
        const queued =
          mode === "now"
            ? await api.queue.sendNow(input)
            : await api.queue.add(input);
        queue.track(queued.id);
        void queue.refresh();
      }
      // 送信中に別画面へ移った場合も、受理された内容だけを保存から消す。
      pendingQuoteBatchChats.delete(chat.id);
      const sentIds = new Set(snapshot.map((pair) => pair.id));
      const remaining = loadQuotePairs(target).filter(
        (pair) => !sentIds.has(pair.id),
      );
      saveQuotePairs(target, remaining);
      if (usesBranchDraft) {
        setBranchPairs(remaining);
        if (remaining.length === 0) setOwnQuote(undefined);
      } else {
        pairsRef.current = remaining;
        setQuotePairs(remaining);
      }
      setFocusedPair(undefined);
      setPendingNoteRef(undefined);
      onClearQuote?.();
      onActivity?.();
      return true;
    } catch (failure) {
      setBatchError(
        failure instanceof Error
          ? failure.message
          : "質問を送信できませんでした。",
      );
      return false;
    } finally {
      batchAcceptance.current = undefined;
      batchInFlight.current = false;
      pendingQuoteBatchChats.delete(chat.id);
      setBatchSending(false);
      // 受理を待つ間に開き直した画面にもロック解除を伝える。
      window.dispatchEvent(
        new CustomEvent(QUOTE_PAIRS_CHANGED, { detail: chat.id }),
      );
    }
  };

  const enqueue = async (text: string, images: ImageAttachment[]) => {
    if (batchActive) return submitQuoteBatch("queue", images);
    requestNotificationPermission();
    const parts = partsOf(text, images);
    let accepted = false;
    await queueAction(async () => {
      const { id } = await api.queue.add({
        chatId: chat.id,
        message: { id: crypto.randomUUID(), role: "user", parts },
      });
      queue.track(id);
      accepted = true;
    });
    if (accepted) quoteSent();
    return accepted;
  };

  const markInterruptedAnswer = () => {
    const last = messages.at(-1);
    if ((busy || queueState?.active) && last?.role === "assistant") {
      setInterrupted((current) => new Set(current).add(last.id));
    }
  };

  /** 予約にせず、すぐに送る（#444）。生成中ならサーバが今の回答を止めて、先に送る。 */
  const sendNow = async (text: string, images: ImageAttachment[]) => {
    if (batchActive) return submitQuoteBatch("now", images);
    requestNotificationPermission();
    const parts = partsOf(text, images);
    let accepted = false;
    await queueAction(async () => {
      const { id } = await api.queue.sendNow({
        chatId: chat.id,
        message: { id: crypto.randomUUID(), role: "user", parts },
      });
      markInterruptedAnswer();
      queue.track(id);
      accepted = true;
    });
    if (accepted) quoteSent();
    return accepted;
  };

  /** 現在のタイトルが URL で始まるときだけ、推奨アクションにタイトル更新を出す（#818）。 */
  const suggestRetitle = startsWithUrl(liveChat.title);

  /**
   * スレッドの推奨アクションを実行する（#457）。
   * 移動の候補は所属を更新する。Claude Desktop で開く候補（#742）は、ヘッダーの「Claude Desktopで開く」と同じく
   * 表示中の会話を開く。依頼の候補はこの会話の続きとして予約に足すか、分岐した会話をサイドチャットで開いて送る。
   */
  const runRecommendation = async (
    action: RecommendedAction,
    target: "main" | "side",
    retryFrom?: string,
  ) => {
    if (action.openInDesktop === true) {
      if (desktopBlocker !== undefined) throw new Error(desktopBlocker);
      // 開けなかったときは理由を Desktop の案内に出しているので、実行の記録だけを省く
      if (!(await openInDesktop())) return;
    } else if (action.moveToTaskId !== undefined) {
      const moved = await api.chats.setTask({
        id: chat.id,
        taskId: action.moveToTaskId,
        fromUnassigned: true,
      });
      if (onChatChange === undefined) onActivity?.();
      else onChatChange(moved);
    } else if (target === "side") {
      const branchId = await sendPartsToBranch(
        [{ type: "text", text: action.prompt }],
        {
          selectBranch: false,
          sideRecommendationActionId: action.id,
          ...(retryFrom === undefined
            ? {}
            : { retryRecommendationFromChatId: retryFrom }),
        },
      );
      return branchId;
    } else {
      await sendFollowUp(action.prompt);
    }
    // 実行した候補を履歴に記録する（#508）。記録できなくても送れているので、結果は待たない
    void api.chats
      .recordRecommendationRun({ id: chat.id, actionId: action.id })
      .catch(() => {});
  };

  /**
   * この会話の続きとして送る（推奨アクション #457・Slack の下書きの「送る」#477）。
   * 予約として足すので、生成中・承認待ちなら今の回答のあとに、そうでなければすぐ送られる（#446 と同じ）。
   */
  const sendFollowUp = async (text: string, clarificationOf?: string) => {
    requestNotificationPermission();
    const { id } = await api.queue.add({
      chatId: chat.id,
      ...(clarificationOf === undefined ? {} : { clarificationOf }),
      message: {
        id: crypto.randomUUID(),
        role: "user",
        parts: [{ type: "text", text }],
      },
    });
    queue.track(id);
    await queue.refresh();
  };

  const submit = async (
    text: string,
    images: ImageAttachment[],
  ): Promise<boolean> => {
    if (batchActive)
      return submitQuoteBatch(
        branchBatchActive ? "inlineBranch" : "send",
        images,
      );
    if (creatingBranch || pendingQuoteBatchChats.has(chat.id)) return false;
    if (branchFrom !== undefined && branchToSide)
      return sendToBranch(text, images);
    if (busy) return false;
    requestNotificationPermission();
    const parts = partsOf(text, images);
    if (branchFrom !== undefined) {
      const created = await createBranch(branchFrom, parts);
      if (created) quoteSent();
      return created;
    }
    const id = crypto.randomUUID();
    pendingQuoteBatchChats.add(chat.id);
    setBatchSending(true);
    setQueueError(undefined);
    try {
      const accepted = await sendAccepted(id, parts);
      if (accepted) {
        quoteSent();
        onActivity?.();
      } else
        setQueueError("質問を送信できませんでした。下書きは残っています。");
      return accepted;
    } finally {
      batchAcceptance.current = undefined;
      pendingQuoteBatchChats.delete(chat.id);
      setBatchSending(false);
      window.dispatchEvent(
        new CustomEvent(QUOTE_PAIRS_CHANGED, { detail: chat.id }),
      );
    }
  };

  // 引用を添えたら、続けて質問を書けるよう入力欄に移る
  // 「ここから分岐」で起点を選んだら、最初のメッセージを書けるよう入力欄に移る（#242）
  const composerArea = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (branchFrom === undefined) return;
    openComposerRef.current();
  }, [branchFrom]);
  useEffect(() => {
    if (quote === undefined) return;
    // 引用して質問するときは、入力欄を開いてそこまで進める（#272）
    openComposerRef.current();
  }, [quote]);

  const onStop = async () => {
    // 止めた回答は、作業の経過を畳まない（#300）。サーバ側で止めると、購読はふつうに終わるため
    const last = messages.at(-1);
    if (busy && last?.role === "assistant") {
      setInterrupted((current) => new Set(current).add(last.id));
    }
    // サーバ側の生成を止めてから、購読を切る
    await api.chat.stop({ chatId: chat.id });
    await stop();
    await queue.refresh();
  };

  const respond = async (approvalId: string, response: ApprovalResponse) => {
    await api.approvals.respond({ chatId: chat.id, approvalId, ...response });
    if ("grantApp" in response && response.grantApp === true)
      notifyComputerUseAppsChanged(chat.id);
    onActivity?.();
  };

  /** 回答から分岐した会話（#235）。 */
  const forksOf = (messageIds: readonly string[]): ChatDto[] =>
    messageIds
      .flatMap((id) => forkPoints.get(id) ?? [])
      .flatMap((id) =>
        branches.filter(
          (branch) => branch.id === id && branch.branchArchivedAt === null,
        ),
      );
  /**
   * 「ここから分岐」で、この回答から新しい分岐を作り始める（#242）。HEAD をこの回答に移す。
   * 生成中なら HEAD は動かさず、送るとサイドチャットで生成する（#423）。
   */
  const startBranch = (messageId: string) => {
    setBranchError(undefined);
    setBranchFrom(messageId);
    setBranchToSide(busy);
    openComposer();
  };
  // ノートから「元のチャットに追加」「元のチャットから分岐」が選ばれたら、入力欄を開いて参照ノートを添える（#557）
  const handledNoteAsk = useRef<number | undefined>(undefined);
  const applyNoteAskRef = useRef((request: NoteAskRequest) => {
    setPendingNoteRef(request.note);
    if (request.mode === "branch" && request.messageId !== undefined) {
      startBranch(request.messageId);
      if (request.quote !== undefined) {
        setOwnQuote({ quote: request.quote, branch: true });
        const target = branchQuoteDraftTarget(chat.id, request.messageId);
        const id = crypto.randomUUID();
        const next = addQuotePair(loadQuotePairs(target), id, request.quote);
        saveQuotePairs(target, next);
        setBranchPairs(next);
        setFocusedPair(id);
      }
    } else {
      cancelBranch();
      if (request.quote !== undefined) {
        const id = crypto.randomUUID();
        updatePairs(addQuotePair(pairsRef.current, id, request.quote));
        setFocusedPair(id);
      }
      openComposer();
    }
    requestAnimationFrame(() => focusComposerIn(composerArea));
  });
  applyNoteAskRef.current = (request: NoteAskRequest) => {
    setPendingNoteRef(request.note);
    if (request.mode === "branch" && request.messageId !== undefined) {
      startBranch(request.messageId);
      if (request.quote !== undefined) {
        setOwnQuote({ quote: request.quote, branch: true });
        const target = branchQuoteDraftTarget(chat.id, request.messageId);
        const id = crypto.randomUUID();
        const next = addQuotePair(loadQuotePairs(target), id, request.quote);
        saveQuotePairs(target, next);
        setBranchPairs(next);
        setFocusedPair(id);
      }
    } else {
      cancelBranch();
      if (request.quote !== undefined) {
        const id = crypto.randomUUID();
        updatePairs(addQuotePair(pairsRef.current, id, request.quote));
        setFocusedPair(id);
      }
      openComposer();
    }
    requestAnimationFrame(() => focusComposerIn(composerArea));
  };
  useEffect(() => {
    if (
      noteAskRequest === undefined ||
      noteAskRequest.chatId !== chat.id ||
      handledNoteAsk.current === noteAskRequest.nonce
    ) {
      return;
    }
    handledNoteAsk.current = noteAskRequest.nonce;
    applyNoteAskRef.current(noteAskRequest);
  }, [noteAskRequest, chat.id]);
  /** 生成中のターン（最後の質問とその回答）のメッセージ。生成中だけ。 */
  const lastQuestionIndex = messages.findLastIndex(
    (message) => message.role === "user",
  );
  const lastQuestion =
    lastQuestionIndex >= 0 ? messages[lastQuestionIndex] : undefined;
  const lastQuestionId = lastQuestion?.id;
  const lastQuestionText =
    lastQuestion === undefined ? "" : textOf(lastQuestion);
  const lastQuestionPartsCount = lastQuestion?.parts.length ?? 0;
  const lastQuestionRef = useRef<HTMLDivElement | null>(null);
  const [stickyLastQuestion, setStickyLastQuestion] = useState(false);
  const stickyLastQuestionRef = useRef(stickyLastQuestion);
  stickyLastQuestionRef.current = stickyLastQuestion;
  // 最後の送信メッセージは、本文が 3 行以内かつ固定領域がチャット表示領域の 20% 以内のときだけ上端に固定する（#853）
  // biome-ignore lint/correctness/useExhaustiveDependencies: 最後の質問の内容や構成が変わったときにも実描画高さを測り直す
  useLayoutEffect(() => {
    const questionEl = lastQuestionRef.current;
    const viewportEl = transcript.current;
    if (
      lastQuestionId === undefined ||
      questionEl === null ||
      viewportEl === null
    ) {
      stickyLastQuestionRef.current = false;
      setStickyLastQuestion(false);
      return;
    }
    const update = () => {
      const next = measureStickyLastQuestion(
        questionEl,
        viewportEl,
        stickyLastQuestionRef.current,
      );
      if (stickyLastQuestionRef.current !== next) {
        stickyLastQuestionRef.current = next;
        setStickyLastQuestion(next);
      }
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(viewportEl);
    observer.observe(questionEl);
    return () => observer.disconnect();
  }, [lastQuestionId, lastQuestionText, lastQuestionPartsCount]);
  const retry =
    busy && branchFrom === undefined && messages.at(-1)?.role === "assistant"
      ? messages.at(-1)?.parts.findLast((p) => p.type === "data-retry-notice")
          ?.data
      : null;
  // CoS の回答のタスクへのリンクは、文脈に合う会話が決まれば、メインを残してサイドチャットで開く
  const openTaskLink =
    !isCos(liveChat) || onOpenSideBranch === undefined
      ? undefined
      : async (
          taskId: string,
          { source, index, element }: ClickedTaskLink,
          messageId: string,
        ) => {
          const request = ++taskLinkRequest.current;
          const path = window.location.pathname;
          const mention = taskMentionAt(source, index);
          const target = await api.cos
            .linkTarget({
              id: chat.id,
              taskId,
              messageId,
              chatId: mention?.chatId,
              near: mention?.near ?? [],
              around: mention?.around ?? [],
              bare: mention?.bare,
            })
            .catch(() => null);
          // 待つ間に別のリンクを押した・別の画面へ移ったら、あとから開かない
          if (
            request !== taskLinkRequest.current ||
            path !== window.location.pathname
          )
            return;
          if (target === null) taskLinks?.onOpen(taskId);
          else onOpenSideBranch(target, { kind: "element", element });
        };
  const generatingIds = new Set(
    busy && lastQuestionIndex >= 0
      ? messages.slice(lastQuestionIndex).map((message) => message.id)
      : [],
  );
  /**
   * 回答から新しい分岐を作れない理由。生成中は、分岐をサイドチャットで開ける
   * メインのチャットで、生成が終わった回答からだけ作れる（#423）。
   */
  const createBlockerOf = (answers: readonly ChatUIMessage[]) =>
    !busy
      ? undefined
      : onOpenSideBranch === undefined
        ? "生成中は途中の回答から分岐できません。生成が終わってから選んでください。"
        : answers.some((answer) => generatingIds.has(answer.id))
          ? "生成中の回答からは分岐できません。生成が終わってから選んでください。"
          : undefined;
  /**
   * 回答の「ここから分岐」（#242, #287）。閉じたターンの見出しでは、そのターンの回答をまとめて渡す。
   * 分岐できる回答（分岐元の位置が分かる回答）と、すでに分岐した会話のある回答を起点にする。
   * 会話の末尾の回答も同じに扱い、今の会話に続けて書くのは「メッセージを追加」と入力欄に任せる（#459）。
   * サイドチャットの末尾では、分岐と同じ会話へのメッセージ追加を並べる。
   */
  const branchControl = (answers: readonly ChatUIMessage[]) => {
    // 分岐から取り込んだ要約（#481）は回答ではないので、その前の回答を末尾とみなす
    const tailId = messages.findLast(
      (message) =>
        !geminiQuestionOf(message) &&
        !isBranchSummaryMessage(message) &&
        !isThreadNoteMessage(message),
    )?.id;
    const append = side ? addMessageControl(answers, tailId) : undefined;
    const createBlocker = createBlockerOf(answers);
    const points = branchPointsOf(answers, {
      forksOf: (id) => forksOf([id]),
      onCreate: createBlocker === undefined ? startBranch : undefined,
    });
    if (points.length === 0) return append;
    return (
      <>
        <BranchFromHere
          points={points}
          createBlocker={createBlocker}
          current={chat}
          branches={branches}
          unread={unreadChatIds}
          disabled={branchFrom !== undefined}
          onSelect={(id) =>
            (side ? (onOpenSideBranch ?? onSelectBranch) : onSelectBranch)?.(id)
          }
          onOpenSide={onOpenSideBranch}
        />
        {append}
      </>
    );
  };
  /** サイドチャットの末尾の回答の「メッセージを追加」（#272）。入力欄を開いてフォーカスする。 */
  const addMessageControl = (
    answers: readonly ChatUIMessage[],
    tailId: string | undefined,
  ) => {
    if (!answers.some((message) => message.id === tailId)) return undefined;
    return (
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-7 text-muted-foreground"
        aria-label="メッセージを追加"
        title="メッセージを追加（この会話の続きを書く）"
        onClick={openComposer}
      >
        <MessageSquarePlus aria-hidden className="size-3.5" />
      </Button>
    );
  };

  /** 分岐から取り込んだ要約（#481）。取り込み元を開け、Claude に渡したかを出す。 */
  const archiveMergedBranch = async (id: string) => {
    setBranchError(undefined);
    try {
      if (onArchiveBranch) await onArchiveBranch(id, true);
      else {
        await api.chats.setBranchArchived({ id, archived: true });
        onActivity?.();
      }
    } catch (error) {
      setBranchError(
        error instanceof Error
          ? error.message
          : "分岐をアーカイブできませんでした。",
      );
    }
  };
  // 表示中の完全一致する開始・結果だけをまとめる。履歴やAIへ渡す messages は変更しない。
  const { hiddenReceipts, groups, startForResult } = useMemo(() => {
    const starts = new Map<string, { message: ChatUIMessage; index: number }>();
    const hiddenReceipts = new Set<string>();
    type Entry = { message: ChatUIMessage; index: number };
    const bySource = new Map<string, Entry[]>();
    const groups = new Map<string, Entry[]>();
    const startForResult = new Map<
      string,
      { message: ChatUIMessage; index: number }
    >();
    for (let index = firstVisible; index < visibleCount; index++) {
      const message = messages[index];
      if (!message) continue;
      const data = branchSummaryOf(message.parts);
      if (!data?.sideChat) continue;
      const source = JSON.stringify([
        index < inheritedCount,
        data.sourceChatId,
      ]);
      const entries = bySource.get(source) ?? [];
      entries.push({ message, index });
      bySource.set(source, entries);
      const key = JSON.stringify([source, data.fromMessageId]);
      if (
        data.sideChat === "started" &&
        data.fromMessageId === data.untilMessageId
      ) {
        starts.set(key, { message, index });
      } else if (data.sideChat === "completed") {
        const start = starts.get(key);
        // 分岐の継承境界をまたいでまとめない。開始記録の設定は元の位置の権限を保つ。
        if (!start) continue;
        hiddenReceipts.add(start.message.id);
        startForResult.set(message.id, start);
        starts.delete(key);
      }
    }
    // 最初の位置を固定し、引き継ぎ判定と操作には各記録の実際の位置を使う。
    for (const entries of bySource.values()) {
      const anchor = entries[0];
      if (!anchor) continue;
      const items = entries.filter(
        ({ message }) => !hiddenReceipts.has(message.id),
      );
      for (const { message } of entries) hiddenReceipts.add(message.id);
      hiddenReceipts.delete(anchor.message.id);
      groups.set(anchor.message.id, items.reverse());
    }
    return { hiddenReceipts, groups, startForResult };
  }, [messages, firstVisible, visibleCount, inheritedCount]);

  // 自動の報告の知らせで出す出来事は、記録に重ねて出さない。表示していない知らせの分は、記録に出す
  const taskEvents: ShownTaskEvents<ChatUIMessage> = useMemo(
    () => shownTaskEvents(messages.slice(0, visibleCount)),
    [messages, visibleCount],
  );

  const renderBranchSummary = (
    message: ChatUIMessage,
    index: number,
  ): ReactNode => {
    const question = geminiQuestionOf(message);
    if (question)
      return (
        <GeminiItem
          api={api}
          chatId={chat.id}
          messageId={message.id}
          data={question}
          onDeleted={(nextInheritedCount) => {
            removeMessage(message.id);
            setTotalInherited(nextInheritedCount);
            onActivity?.();
          }}
        />
      );
    const note = taskEvents.notes.get(message);
    if (note !== undefined) {
      const openChat = onOpenChat ?? onSelectBranch;
      const sourceChatId = note.sourceChatId;
      return (
        <ThreadNoteItem
          data={note}
          delivered={messages
            .slice(index + 1)
            .some(
              (later) =>
                later.role === "user" &&
                !textOf(later).trimStart().startsWith("/"),
            )}
          onOpenSource={
            sourceChatId === undefined ||
            openChat === undefined ||
            branchFrom !== undefined
              ? undefined
              : () => openChat(sourceChatId)
          }
          onOpenChat={branchFrom === undefined ? openChat : undefined}
          onOpenSide={branchFrom === undefined ? onOpenSideBranch : undefined}
        />
      );
    }
    const receipt = mergeReceiptOf(message.parts);
    if (receipt) {
      const target = branches.find(
        (branch) => branch.id === receipt.targetChatId,
      );
      const open = onOpenChat ?? onSelectBranch;
      return (
        <section
          aria-label="マージ記録"
          className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed bg-muted/30 p-3 text-sm"
        >
          <GitMerge className="size-4" aria-hidden />
          <span>
            「{target ? branchLabel(target) : receipt.targetLabel}
            」にマージしました。
          </span>
          {open && (side || target) && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => open(receipt.targetChatId)}
            >
              取り込み先を開く
            </Button>
          )}
          {receipt.sourceChatId === liveChat.id &&
            liveChat.branchArchivedAt === null &&
            !branchFrom && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => void archiveMergedBranch(liveChat.id)}
              >
                この分岐をアーカイブ
              </Button>
            )}
        </section>
      );
    }
    const data = branchSummaryOf(message.parts);
    if (data === undefined) return undefined;
    const source = branches.find((branch) => branch.id === data.sourceChatId);
    // メインではサイドで開き、取り込み先を開いたまま見比べられるようにする
    const openSource =
      source === undefined && data.sideChat !== undefined
        ? onOpenChat
        : (onOpenSideBranch ?? onSelectBranch);
    const laterMessages = messages.slice(index + 1);
    const firstQuestionIndex = laterMessages.findIndex(
      (later) =>
        later.role === "user" && !textOf(later).trimStart().startsWith("/"),
    );
    // 古いバージョンの最初の送信に記録がなければ、後の送信に記録があっても
    // このカードが過去に渡っていないとは断定できない。
    const firstAnswerRange =
      firstQuestionIndex < 0 ? [] : laterMessages.slice(firstQuestionIndex + 1);
    const nextQuestionIndex = firstAnswerRange.findIndex(
      (later) => later.role === "user",
    );
    const firstTurn =
      nextQuestionIndex < 0
        ? firstAnswerRange
        : firstAnswerRange.slice(0, nextQuestionIndex);
    const receiptKey = sideReceiptKey(data);
    const paired = startForResult.get(message.id);
    return (
      <BranchSummaryItem
        key={message.id}
        data={data}
        inherited={index < inheritedCount}
        startExcerpt={
          paired ? branchSummaryOf(paired.message.parts)?.summary : undefined
        }
        loadQuestion={
          data.sideChat === "completed"
            ? async () => {
                const sourceChat = await api.chats.get({
                  id: data.sourceChatId,
                });
                const question = sourceChat.messages.find(
                  (item) =>
                    item.id === data.fromMessageId && item.role === "user",
                );
                if (!question) return undefined;
                return textOf(question as ChatUIMessage) || "添付を含む質問";
              }
            : undefined
        }
        onRetry={
          (source || data.sideChat !== undefined) &&
          !branchFrom &&
          !busy &&
          index >= inheritedCount
            ? async () => {
                await api.chats.retrySideSummary({
                  id: chat.id,
                  messageId: message.id,
                });
                await syncFromServerRef.current?.();
              }
            : undefined
        }
        onIncludeChange={
          data.sideChat === undefined || branchFrom !== undefined || busy
            ? undefined
            : async (includeInContext) => {
                await api.chats.setSideChatReceiptIncluded({
                  id: chat.id,
                  messageId: message.id,
                  includeInContext,
                });
                setMessages((current) =>
                  current.map((item) => {
                    if (item.id !== message.id) return item;
                    const latest = branchSummaryOf(item.parts);
                    if (!latest) return item;
                    return {
                      ...item,
                      parts: [
                        {
                          type: "data-branch-summary" as const,
                          data: { ...latest, includeInContext },
                        },
                      ],
                    };
                  }),
                );
              }
        }
        onArchive={
          (data.sideChat === undefined || data.sideChat === "completed") &&
          source &&
          source.parentId !== null &&
          source.branchArchivedAt === null &&
          !isGeneratingStatus(source.status) &&
          !branchFrom
            ? () => void archiveMergedBranch(source.id)
            : undefined
        }
        sourceLabel={source === undefined ? undefined : branchLabel(source)}
        delivered={
          receiptKey === undefined
            ? firstQuestionIndex >= 0
            : laterMessages.some(
                (later) =>
                  later.metadata?.sideContextReceiptKeys?.includes(
                    receiptKey,
                  ) === true,
              )
        }
        hasContextHistory={receiptKey !== undefined && firstQuestionIndex >= 0}
        hasRecordedContextHistory={
          receiptKey !== undefined &&
          firstTurn.some(
            (later) => later.metadata?.sideContextReceiptKeys !== undefined,
          )
        }
        onOpenSource={
          openSource === undefined ||
          branchFrom !== undefined ||
          (!side && source === undefined && data.sideChat === undefined)
            ? undefined
            : () => openSource(data.sourceChatId)
        }
      />
    );
  };

  const renderSummaryGroup = (message: ChatUIMessage, index: number) => {
    const group = groups.get(message.id);
    const latest = group?.[0];
    if (!group || !latest) return renderBranchSummary(message, index);
    return (
      <>
        {renderBranchSummary(latest.message, latest.index)}
        {group.length > 1 && (
          <ReceiptHistory count={group.length - 1}>
            {() =>
              group
                .slice(1)
                .map((entry) => renderBranchSummary(entry.message, entry.index))
            }
          </ReceiptHistory>
        )}
      </>
    );
  };

  /** 1 つのターンで表示するもの。回答、そのあとに出す記録など、承認待ちの順に並べる。 */
  const contentsOf = (turn: Turn) => {
    const answerStart =
      turn.question === undefined ? turn.start : turn.start + 1;
    const visibleAnswers = turn.answers.slice(0, visibleCount - answerStart);
    // 分岐から取り込んだ要約（#481）や記録（#851）は、回答の開閉によらず回答のあとに出す
    const isMerged = (message: ChatUIMessage) =>
      geminiQuestionOf(message) !== undefined ||
      isBranchSummaryMessage(message) ||
      isThreadNoteMessage(message) ||
      agentSwitchIn(message) !== undefined;
    const answers = visibleAnswers.filter((message) => !isMerged(message));
    const merged = visibleAnswers.flatMap((message, index) =>
      !hiddenReceipts.has(message.id) &&
      isMerged(message) &&
      !(
        isThreadNoteMessage(message) &&
        taskEvents.notes.get(message) === undefined
      )
        ? [{ message, index: answerStart + index }]
        : [],
    );
    const pending = answers.flatMap((message) =>
      message.parts.flatMap((part) =>
        part.type === "data-approval" && part.data.status === "pending"
          ? [part.data]
          : [],
      ),
    );
    return { answerStart, visibleAnswers, answers, merged, pending };
  };
  /** 会話の途中に、分岐元から引き継いだ範囲との境目を出す位置か。 */
  const isInheritedEnd = (index: number) =>
    !side && inheritedCount > 0 && index === inheritedCount;
  const shownTurns = turns
    .filter(({ start }) => start >= firstVisible && start < visibleCount)
    .map((turn) => ({ turn, contents: contentsOf(turn) }));
  const noticeFolds = foldNotices(
    shownTurns.flatMap(({ turn: { question, start }, contents }) => {
      const itemOf = (
        { id }: ChatUIMessage,
        index: number,
        kind: ShownItem["kind"],
      ): ShownItem[] => [
        ...(isInheritedEnd(index)
          ? [{ id: `inherited:${id}`, kind: "other" as const }]
          : []),
        { id, kind },
      ];
      return [
        ...(question === undefined
          ? []
          : itemOf(
              question,
              start,
              senderOf(question.parts)?.by !== "event"
                ? "message"
                : // 回答を保存できなかった警告は隠さない
                  question.metadata?.answerSaveFailure === undefined
                  ? "notice"
                  : "other",
            )),
        ...contents.answers.flatMap((message) =>
          itemOf(
            message,
            contents.answerStart + contents.visibleAnswers.indexOf(message),
            "message",
          ),
        ),
        ...contents.merged.flatMap(({ message, index }) =>
          itemOf(
            message,
            index,
            isThreadNoteMessage(message) ? "notice" : "other",
          ),
        ),
        ...contents.pending.map(({ approvalId }) => ({
          id: approvalId,
          kind: "other" as const,
        })),
      ];
    }),
  );
  noticeFoldsRef.current = noticeFolds;
  // 開いたあとに前の履歴を足して key が変わっても、開いたままにする
  const openFolds = new Set(
    [...openNotices].map((id) => noticeFolds.get(id)?.key ?? id),
  );
  /** 折りたたまれている通知か。 */
  const isFolded = (id: string) => {
    const fold = noticeFolds.get(id);
    return fold !== undefined && !openFolds.has(fold.key);
  };
  const renderNoticeFold = (id: string) => {
    const fold = noticeFolds.get(id);
    if (fold?.key !== id) return undefined;
    const open = openFolds.has(id);
    return (
      <NoticeFoldButton
        count={fold.count}
        open={open}
        onToggle={() => setNoticesOpen(id, !open)}
      />
    );
  };

  const renderMessage = (message: ChatUIMessage, index: number) => (
    <Fragment key={message.id}>
      {isInheritedEnd(index) && (
        <InheritedDivider
          parent={forkOriginOf(chat, branches)}
          onOpen={
            branchFrom === undefined && onSelectBranch !== undefined
              ? onSelectBranch
              : undefined
          }
        />
      )}
      {renderNoticeFold(message.id)}
      <div
        ref={index === lastQuestionIndex ? lastQuestionRef : undefined}
        // 高さの計測や発言への移動の対象として残し、表示だけを消す
        hidden={isFolded(message.id)}
        data-message-id={message.id}
        data-message-chat={chat.id}
        {...(index === lastQuestionIndex
          ? { "data-sticky-question": stickyLastQuestion ? "true" : "false" }
          : {})}
        {...(branchFrom === message.id ? { "data-branch-origin": "" } : {})}
        className={cn(
          "rounded-lg transition-shadow",
          // 最後の質問は短文かつ表示領域の 20% 以内だけ上端に固定し、長文は通常スクロールで全文を読めるようにする（#853）
          index === lastQuestionIndex &&
            stickyLastQuestion &&
            "sticky top-0 z-10 rounded-none bg-background py-2",
          // 新しい分岐の起点の回答（#242）
          branchFrom === message.id &&
            "outline-2 outline-sky-500/60 outline-dashed outline-offset-4",
          highlighted?.messageId === message.id &&
            "ring-2 ring-amber-400 ring-offset-4 ring-offset-background",
        )}
      >
        {renderSummaryGroup(message, index) ??
          (() => {
            const change = agentSwitchIn(message);
            return change === undefined ? undefined : (
              <div className="flex items-center gap-2 text-muted-foreground text-xs">
                <span aria-hidden className="h-px flex-1 bg-border" />
                <span>{AGENT_NAMES[change.to]} に切り替えました</span>
                <span aria-hidden className="h-px flex-1 bg-border" />
              </div>
            );
          })() ?? (
            <MessageView
              api={api}
              agent={answerAgents.get(message.id) ?? agent}
              sendAgent={agent}
              chatId={chat.id}
              chatTaskId={liveChat.taskId}
              message={message}
              {...(chat.taskId === null
                ? {}
                : {
                    wikiUndo: {
                      api,
                      onChanged: () => {
                        void refreshTerms();
                        onActivity?.();
                      },
                    },
                  })}
              streaming={busy && index === messages.length - 1}
              interrupted={
                interrupted.has(message.id) ||
                message.metadata?.failed === true ||
                (error !== undefined && !busy && index === messages.length - 1)
              }
              canAct={!busy && branchFrom === undefined}
              isLast={index === messages.length - 1}
              {...(() => {
                const control = branchControl([message]);
                return control === undefined ? {} : { branch: control };
              })()}
              onEdit={(messageId, text) => {
                // 画像はサーバでもそのまま送られる。表示からも消えないように付け直す
                const files = imagePartsOf(message);
                setOpen(messageId, true);
                // サーバに残る記録（#1226）は、書き換えで画面から外れるので読み直す
                const kept = undeliveredThreadNotes(messages, index).length > 0;
                void sendMessage({ text, files, messageId }).then(() => {
                  onActivity?.();
                  if (kept) void syncFromServer();
                });
              }}
              onRegenerate={() => {
                void regenerate().then(() => onActivity?.());
              }}
              {...(openWikiPage === undefined
                ? {}
                : { onOpenWikiPage: openWikiPage })}
              knownWikiPages={knownWikiPages}
              {...(termMatcher === undefined ? {} : { termMatcher })}
              onRespond={respond}
              locateQuote={quoteLocator}
              onSendFollowUp={sendFollowUp}
              shownEvents={taskEvents.events.get(message)}
              onOpenChat={
                branchFrom === undefined
                  ? (onOpenChat ?? onSelectBranch)
                  : undefined
              }
              onOpenSide={
                branchFrom === undefined ? onOpenSideBranch : undefined
              }
              onOpenTaskLink={openTaskLink}
            />
          )}
        {message.role === "assistant" &&
          termNotice?.messageId === message.id && (
            <p
              role={termNotice.tone === "error" ? "alert" : "status"}
              className={cn(
                "mt-2 text-xs",
                termNotice.tone === "error"
                  ? "text-destructive"
                  : "text-muted-foreground",
              )}
            >
              {termNotice.text}
            </p>
          )}
      </div>
    </Fragment>
  );

  // 分岐点の回答と、そこから分岐した会話（#235）、回答を引用して分岐した会話の引用（#239）。
  // 会話が増えたり履歴が変わったら取り直す
  const [forkState, setForkState] = useState<{
    chatId: string;
    points: readonly ForkPointDto[];
  }>();
  const forkPointList = useMemo(
    () => (forkState?.chatId === chat.id ? forkState.points : []),
    [forkState, chat.id],
  );
  const forkPoints = useMemo(
    () =>
      new Map(forkPointList.map((point) => [point.messageId, point.chatIds])),
    [forkPointList],
  );
  /** 分岐点を読み終えたか（引用元を探すのに使う）。 */
  const forkPointsReady = forkState?.chatId === chat.id;
  // 会話が 1 つだけのスレッドには分岐点が無いので取らない。分岐した会話の状態が変わったら
  // （サイドチャットで送った・生成が終わった）取り直し、送った直後から引用の下線を引く（#359）
  const branchKey =
    branches.length < 2
      ? ""
      : branches.map((branch) => `${branch.id}:${branch.status}`).join(",");
  const historyKey = `${messageCount}:${busy}`;
  useEffect(() => {
    if (historyKey === "") return;
    if (branchKey === "") {
      setForkState({ chatId: chat.id, points: [] });
      return;
    }
    let cancelled = false;
    api.chats
      .forkPoints({ id: chat.id })
      .then((points) => {
        if (!cancelled) setForkState({ chatId: chat.id, points });
      })
      .catch(() => {
        // 取れなくても会話は表示できる（ヘッダーから切り替えられる）
        if (!cancelled) setForkState({ chatId: chat.id, points: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [api, chat.id, branchKey, historyKey]);

  /** この会話の中の、引用元の回答（#239）。fromChatId は、引用して分岐した会話。 */
  const quoteSourceIn = (
    quote: AnswerQuote,
    fromChatId?: string,
  ): string | undefined => {
    const shown = messages.slice(firstVisible, visibleCount);
    if (shown.some((message) => message.id === quote.sourceMessageId)) {
      return quote.sourceMessageId;
    }
    // この会話そのものが、引用して分岐した会話なら、分岐点（写した最後の回答）
    if (
      !side &&
      chat.forkMessageId === quote.sourceMessageId &&
      inheritedCount > 0 &&
      inheritedCount <= visibleCount
    ) {
      return messages[inheritedCount - 1]?.id;
    }
    // ほかの会話（サイドチャット）が引用して分岐した回答
    return fromChatId === undefined
      ? undefined
      : forkPointList.find((point) => point.chatIds.includes(fromChatId))
          ?.messageId;
  };

  /** 引用元の回答を開き、引用した範囲を一時的にハイライトする（#239）。 */
  const [quoteFlash, setQuoteFlash] = useState<{
    messageId: string;
    quote: AnswerQuote;
    behavior: ScrollBehavior;
    nonce: number;
  }>();
  const flashQuote = (
    messageId: string,
    quote: AnswerQuote,
    loaded = false,
  ) => {
    keepPosition();
    cancelPositionRestore();
    const turn = turns.find((t) => t.answers.some((m) => m.id === messageId));
    if (turn?.question !== undefined) setOpen(turn.question.id, true);
    // 前の履歴を足すと位置を合わせ直し、スムーズな移動は途中で止まる。足しうるあいだは、すぐに移る
    const behavior = loaded || hasOlder ? "auto" : "smooth";
    setQuoteFlash({ messageId, quote, behavior, nonce: Math.random() });
  };
  useEffect(() => {
    if (quoteFlash === undefined) return;
    const view = transcript.current?.ownerDocument.defaultView;
    if (!view) return;
    const frame = view.requestAnimationFrame(() => {
      const element = transcript.current?.querySelector(
        `[data-assistant-message="${CSS.escape(quoteFlash.messageId)}"]`,
      );
      if (element == null) return;
      if (quoteFlash.quote.diagram)
        return flashDiagram(
          element,
          quoteFlash.quote.diagram,
          quoteFlash.behavior,
        );
      const range =
        findQuoteRange(element, quoteFlash.quote) ?? wholeAnswerRange(element);
      (range?.startContainer.parentElement ?? element).scrollIntoView({
        block: "center",
        behavior: quoteFlash.behavior,
      });
      if (range !== undefined && "highlights" in view.CSS) {
        view.CSS.highlights.set(
          QUOTE_FOCUS_HIGHLIGHT,
          new view.Highlight(range),
        );
      }
    });
    const timer = setTimeout(() => setQuoteFlash(undefined), 2500);
    return () => {
      view.cancelAnimationFrame(frame);
      clearTimeout(timer);
      if ("highlights" in view.CSS)
        view.CSS.highlights.delete(QUOTE_FOCUS_HIGHLIGHT);
    };
  }, [quoteFlash]);

  /** quoteSourceIn と同じ。引用元が、まだ読み込んでいない前の履歴にあれば読み込む。 */
  const loadQuoteSource = async (
    quote: AnswerQuote,
    fromChatId?: string,
  ): Promise<string | undefined> => {
    const forked =
      fromChatId === undefined
        ? undefined
        : forkPointList.find((point) => point.chatIds.includes(fromChatId))
            ?.messageId;
    if (
      typeof (await loadThrough(quote.sourceMessageId)) !== "string" &&
      forked !== undefined
    )
      await loadThrough(forked);
    // 足した履歴が描画されるのを待つ
    await new Promise((resolve) => setTimeout(resolve));
    return latest.current.quoteSourceIn(quote, fromChatId);
  };

  /** 発話の引用を押したときの動き。示せなければ undefined（ボタンを出さない）。 */
  const quoteLocator = (quote: AnswerQuote): (() => void) | undefined => {
    if (quoteSourceIn(quote) !== undefined) {
      return () => {
        const messageId = quoteSourceIn(quote);
        if (messageId !== undefined) flashQuote(messageId, quote);
      };
    }
    const elsewhere =
      onLocateQuoteElsewhere === undefined
        ? undefined
        : () => onLocateQuoteElsewhere(quote, chat);
    if (!hasOlder) return elsewhere;
    return () =>
      void loadQuoteSource(quote).then((messageId) => {
        if (messageId === undefined) elsewhere?.();
        else latest.current.flashQuote(messageId, quote, true);
      });
  };

  // サイドチャットで引用元を示すよう頼まれたら、この会話の中で探す（#239）
  /** 引用元が、まだ読み込んでいない前の履歴にあるかもしれないか。 */
  const maybeOlder = (quote: AnswerQuote) =>
    hasOlder && !messages.some(({ id }) => id === quote.sourceMessageId);
  const latest = useRef({
    maybeOlder,
    quoteSourceIn,
    loadQuoteSource,
    flashQuote,
    onQuoteFocusResult,
  });
  latest.current = {
    maybeOlder,
    quoteSourceIn,
    loadQuoteSource,
    flashQuote,
    onQuoteFocusResult,
  };
  const handledFocus = useRef<number>(undefined);
  useEffect(() => {
    if (
      quoteFocus === undefined ||
      !forkPointsReady ||
      handledFocus.current === quoteFocus.nonce
    ) {
      return;
    }
    handledFocus.current = quoteFocus.nonce;
    const { quote, chatId, nonce } = quoteFocus;
    const show = (messageId: string | undefined, loaded = false) => {
      if (messageId !== undefined)
        latest.current.flashQuote(messageId, quote, loaded);
      latest.current.onQuoteFocusResult?.(nonce, messageId !== undefined);
    };
    // 読み込んでいない引用元の代わりに、分岐点の回答を示さない
    if (!latest.current.maybeOlder(quote))
      show(latest.current.quoteSourceIn(quote, chatId));
    else
      void latest.current
        .loadQuoteSource(quote, chatId)
        .then((messageId) => show(messageId, true));
  }, [quoteFocus, forkPointsReady]);

  // サイドチャットで質問した箇所に、紫の破線の下線を引く（メインのチャットだけ。#239）
  const sideQuotes = useRef<
    { range: Range; chatId: string; question: string }[]
  >([]);
  /**
   * ポインターを重ねている紫の破線と、そのサイドチャットで最初に送った質問（プレビューに出す。#266）。
   * left / top / bottom は、ポインターの下にある破線の行の位置（画面の座標）。
   */
  const [hoveredSideQuote, setHoveredSideQuote] = useState<{
    chatId: string;
    question: string;
    left: number;
    top: number;
    bottom: number;
  }>();
  const onSideQuote = hoveredSideQuote !== undefined;
  const quoteKey = JSON.stringify(
    forkPointList.flatMap((point) =>
      point.quotes.map((quote) => ({ messageId: point.messageId, ...quote })),
    ),
  );
  // 開いているサイドチャットの起点の破線は、カラムと同じ色で強調する（#267）
  const originKey = JSON.stringify(sideQuoteOrigins ?? []);
  // 引用して分岐した会話が生成中なら、その範囲は生成中の下線にする（#359）
  const generatingKey = branches
    .filter((branch) => isGeneratingStatus(branch.status))
    .map((branch) => branch.id)
    .join(",");
  useEffect(() => {
    const container = transcript.current;
    if (container === null || !("highlights" in CSS)) return;
    const origins = JSON.parse(originKey) as {
      chatId: string;
      color: number;
    }[];
    const quotes = JSON.parse(quoteKey) as {
      messageId: string;
      chatId: string;
      text: string;
      range?: QuoteRange;
      question: string;
    }[];
    const generating = new Set(generatingKey.split(","));
    const highlighter = createQuoteHighlighter(container);
    let frame = 0;
    const update = () => {
      frame = 0;
      sideQuotes.current = quotes.flatMap((quote) => {
        const element = container.querySelector(
          `[data-assistant-message="${CSS.escape(quote.messageId)}"]`,
        );
        const range =
          element == null ? undefined : findQuoteRange(element, quote);
        return range === undefined
          ? []
          : [{ range, chatId: quote.chatId, question: quote.question }];
      });
      highlighter.set(
        sideQuotes.current.map(({ range, chatId }) => ({
          range,
          generating: generating.has(chatId),
          color: origins.find((origin) => origin.chatId === chatId)?.color,
        })),
      );
    };
    update();
    if (quotes.length === 0) return;
    // 回答の描画（用語のリンク・開閉・生成）で本文の DOM が変わったら引き直す
    const observer = new MutationObserver(() => {
      if (frame === 0) frame = requestAnimationFrame(update);
    });
    observer.observe(container, {
      subtree: true,
      childList: true,
      characterData: true,
    });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      sideQuotes.current = [];
      highlighter.clear();
      setHoveredSideQuote(undefined);
    };
  }, [quoteKey, originKey, generatingKey]);
  /** 画面上の位置にある、サイドで質問した箇所。 */
  const sideQuoteAt = (x: number, y: number) =>
    quoteAtPoint(sideQuotes.current, x, y);

  // 表示中の会話を Claude Desktop で開き、外で足された発言を知らせる（#244）
  const latestCompaction = liveChat.lastCompactedMessageId;
  const readCompaction = useRef(chat.lastCompactedMessageId);
  useEffect(() => {
    if (
      latestCompaction === null ||
      readCompaction.current === latestCompaction
    )
      return;
    let cancelled = false;
    void refetchMessages()
      .then((result) => {
        if (cancelled) return;
        const saved = new Map(
          result.messages.map((message) => [
            message.id,
            message.metadata?.automaticCompaction,
          ]),
        );
        setMessages((current) =>
          current.map((message) => {
            const automaticCompaction = saved.get(message.id);
            return automaticCompaction === undefined
              ? message
              : {
                  ...message,
                  metadata: { ...message.metadata, automaticCompaction },
                };
          }),
        );
        readCompaction.current = latestCompaction;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [refetchMessages, latestCompaction, setMessages]);
  const chatBusy =
    busy ||
    liveChat.status === "running" ||
    liveChat.status === "awaiting_approval";
  const usesWorktree = liveChat.cwd.includes(".monet-worktree-");
  const usesClaudeCode = agent === "claude-code";
  const sessionSync = useSessionSync(
    api,
    usesClaudeCode ? chat.id : undefined,
    chatBusy,
    popupDocument,
  );
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailsButton = useRef<HTMLButtonElement>(null);
  const closeDetails = () => {
    setDetailsOpen(false);
    detailsButton.current?.focus({ preventScroll: true });
  };
  /** Claude Desktop で開いた結果。開いた会話のときだけ出す。 */
  const [desktopResult, setDesktopResult] = useState<{
    chatId: string;
    kind: "info" | "error";
    text: string;
  }>();
  const desktopNotice =
    desktopResult?.chatId === chat.id ? desktopResult : undefined;
  const setDesktopNotice = (
    notice: { kind: "info" | "error"; text: string } | undefined,
  ) =>
    setDesktopResult(
      notice === undefined ? undefined : { ...notice, chatId: chat.id },
    );
  const [openingDesktop, setOpeningDesktop] = useState(false);
  const desktopBlocker = !liveChat.hasSession
    ? "この会話にはまだ Claude Code のセッションがありません。最初のメッセージを送ってから開けます。"
    : liveChat.status === "awaiting_approval"
      ? "承認待ちの会話は Claude Desktop で開けません。承認か拒否をしてから開いてください。"
      : chatBusy
        ? "生成中の会話は Claude Desktop で開けません。回答が終わってから開いてください。"
        : undefined;
  /** 開けたら true。開けなかった理由は案内に出す。 */
  const openInDesktop = async (): Promise<boolean> => {
    setOpeningDesktop(true);
    setDesktopNotice(undefined);
    try {
      await api.chats.openInDesktop({ id: chat.id });
      setDesktopNotice({
        kind: "info",
        text: "Claude Desktop でこの会話を開きました。Desktop で続けた発言は Monet には表示されません。",
      });
      return true;
    } catch (error) {
      setDesktopNotice({
        kind: "error",
        text:
          error instanceof Error
            ? error.message
            : "Claude Desktop で開けませんでした。",
      });
      return false;
    } finally {
      setOpeningDesktop(false);
    }
  };

  // 分岐のマージ（#481）。分岐した会話の操作メニューから、取り込み先を選んで要約を取り込む
  const [merging, setMerging] = useState(false);
  const [mergeNotice, setMergeNotice] = useState<string>();
  /** ヘッダーの「…」の操作。分岐した会話のマージ（#481）と、メインのスレッドの所属タスクの変更（#510）。 */
  const [autoCompactChoice, setAutoCompactChoice] = useState<boolean>();
  const [savingAutoCompact, setSavingAutoCompact] = useState(false);
  const [autoCompactError, setAutoCompactError] = useState<string>();
  const autoCompact = autoCompactChoice ?? liveChat.autoCompact;
  useEffect(() => {
    if (liveChat.autoCompact === autoCompactChoice)
      setAutoCompactChoice(undefined);
  }, [liveChat.autoCompact, autoCompactChoice]);

  const toggleAutoCompact = async () => {
    setSavingAutoCompact(true);
    setAutoCompactError(undefined);
    try {
      const saved = await api.chats.setAutoCompaction({
        id: chat.id,
        enabled: !autoCompact,
      });
      setAutoCompactChoice(saved.autoCompact);
      onActivity?.();
    } catch (error) {
      setAutoCompactError(
        error instanceof Error
          ? error.message
          : "自動コンパクションの設定を保存できませんでした。",
      );
    } finally {
      setSavingAutoCompact(false);
    }
  };

  const conversationActions: DropdownMenuItem[] = [
    ...(onChangeTask !== undefined &&
    !isCos(liveChat) &&
    liveChat.managesTaskId === null &&
    liveChat.wikiPageId === null
      ? [
          {
            label: "所属タスクを変更",
            icon: <FolderInput aria-hidden />,
            title: "この会話を含むスレッド全体の所属タスクを変更します",
            onSelect: () => onChangeTask(liveChat.id, popupDocument),
          },
        ]
      : []),
    ...(chat.parentId === null
      ? []
      : [
          {
            label: "分岐をマージ",
            icon: <GitMerge aria-hidden />,
            onSelect: () => {
              setMergeNotice(undefined);
              setMerging(true);
            },
            ...(branchFrom === undefined
              ? {}
              : {
                  disabled: true,
                  title:
                    "分岐の起点を選んでいる間はマージできません。取り消してから選んでください。",
                }),
          },
        ]),
    ...(agent !== "codex"
      ? [
          {
            label: autoCompact
              ? "自動コンパクションをオフにする"
              : "キャッシュ切れ5分前の自動コンパクションをオンにする",
            onSelect: () => void toggleAutoCompact(),
            disabled: savingAutoCompact,
          },
        ]
      : []),
  ];
  const conversationMenu =
    conversationActions.length > 0 &&
    headerSlot != null &&
    createPortal(
      <DropdownMenu
        label="会話の操作"
        icon={<Ellipsis aria-hidden />}
        items={conversationActions}
      />,
      headerSlot,
    );
  const mergeDialog = (
    <MergeBranchDialog
      api={api}
      source={liveChat}
      open={merging}
      onOpenChange={setMerging}
      onMerged={(target) => {
        notifyChatUpdated(liveChat.id);
        notifyChatUpdated(target.id);
        onActivity?.();
        if (!side && onSelectBranch !== undefined) {
          // 取り込み先を開き、末尾に足した要約を見せる
          onSelectBranch(target.id);
          return;
        }
        setMergeNotice(
          `「${branchLabel(target)}」にマージしました。その会話で次に送るときに、要約を AI へ渡します。`,
        );
      }}
    />
  );

  // 会話の切り替えは、画面上部のヘッダーに出す（#234）
  const branchMenu =
    headerSlot != null &&
    createPortal(
      <>
        {usesClaudeCode && (
          <OpenInDesktopButton
            blocker={desktopBlocker}
            opening={openingDesktop}
            onOpen={() => void openInDesktop()}
            onBlocked={(reason) =>
              setDesktopNotice({ kind: "error", text: reason })
            }
          />
        )}
        <Button
          ref={detailsButton}
          type="button"
          variant={detailsOpen ? "secondary" : "outline"}
          size="icon"
          className={cn("size-8", detailsOpen && "relative z-40")}
          aria-haspopup="dialog"
          data-session-details-toggle
          aria-label="セッション詳細"
          aria-pressed={detailsOpen}
          title="セッション詳細"
          onClick={() => (detailsOpen ? closeDetails() : setDetailsOpen(true))}
        >
          <Info className="text-muted-foreground" aria-hidden />
        </Button>
        {!side && branches.length > 1 && (
          <BranchMenu
            current={liveChat}
            branches={branches}
            unread={unreadChatIds}
            disabled={branchFrom !== undefined}
            onSelect={(id) => onSelectBranch?.(id)}
            onOpenSide={onOpenSideBranch}
            onArchive={onArchiveBranch}
            onOpenGraph={onOpenGraph}
          />
        )}
      </>,
      headerSlot,
    );

  return (
    <WikiTermsContext.Provider value={wikiTerms}>
      {branchMenu}
      {detailsOpen && (
        <SessionDetails
          api={api}
          chat={liveChat}
          task={task}
          environment={environment}
          relatedLinkPatterns={relatedLinkPatterns}
          wikiRevision={wikiRevision}
          onClose={closeDetails}
          trigger={detailsButton.current}
          onOpenTask={
            onOpenTask === undefined
              ? undefined
              : (id) => {
                  closeDetails();
                  onOpenTask(id);
                }
          }
          onOpenWikiPage={
            (onOpenDetailsWikiPage ?? onOpenWikiPane) === undefined
              ? undefined
              : (taskId, pageId) => {
                  closeDetails();
                  if (onOpenDetailsWikiPage !== undefined)
                    onOpenDetailsWikiPage(taskId, pageId);
                  else
                    onOpenWikiPane?.(taskId, pageId, { chatId: liveChat.id });
                }
          }
        />
      )}
      {conversationMenu}
      {mergeDialog}
      {autoCompactError !== undefined && (
        <p role="alert" className="mx-auto px-4 py-2 text-destructive text-sm">
          {autoCompactError}
        </p>
      )}
      {selection !== undefined && selectedAnswer !== undefined && (
        <SelectionPopup
          selection={selection}
          ask={{
            onClick: undefined,
            title: "選んだ部分を引用して質問します（続ける会話を選べます）",
          }}
          askChoices={askChoices}
          createPage={{
            onClick: undefined,
            title:
              createPageBlocker ??
              "選んだ語句のノートを AI で作ります（作成先を選べます）",
          }}
          createPageChoices={createPageChoices}
        />
      )}
      {/* クリックやフォーカスで移った会話を、コマンドパレットの操作の対象にする（#285） */}
      <div
        ref={root}
        className="flex min-h-0 min-w-0 flex-1 flex-col"
        onPointerDownCapture={activateChat}
        onFocusCapture={activateChat}
      >
        {/* biome-ignore lint/a11y/noStaticElementInteractions: 下線を押すとサイドチャットを開く。キーボードでは「この回答から分岐」から開ける */}
        {/* biome-ignore lint/a11y/useKeyWithClickEvents: 同上 */}
        <div
          ref={transcript}
          className={cn(
            "flex-1 overflow-y-auto [container-type:size]",
            onSideQuote && "cursor-pointer",
          )}
          onMouseMove={(event) => {
            const quote = sideQuoteAt(event.clientX, event.clientY);
            if (quote === undefined) {
              if (hoveredSideQuote !== undefined) {
                setHoveredSideQuote(undefined);
              }
              return;
            }
            if (hoveredSideQuote?.chatId === quote.chatId) return;
            setHoveredSideQuote({
              chatId: quote.chatId,
              question: quote.question,
              ...lineRectAt(quote.range, event.clientX, event.clientY),
            });
          }}
          onMouseLeave={() => setHoveredSideQuote(undefined)}
          onScroll={() => {
            if (hoveredSideQuote !== undefined) setHoveredSideQuote(undefined);
          }}
          onContextMenu={(event) => {
            if (!desktop || event.defaultPrevented) return;
            const link = (event.target as Element).closest?.<HTMLAnchorElement>(
              "[data-message-id] a[href]",
            );
            if (!link) return;
            const url = messageLink(link.href, location.origin);
            if (!url) return;
            event.preventDefault();
            desktop.postMessage({ kind: "linkMenu", url });
          }}
          onClick={(event) => {
            // 文字を選んでいる途中のクリックでは開かない
            if (
              event.currentTarget.ownerDocument.getSelection()?.isCollapsed ===
              false
            )
              return;
            const quote = sideQuoteAt(event.clientX, event.clientY);
            if (quote !== undefined) {
              setHoveredSideQuote(undefined);
              onOpenSideBranch?.(quote.chatId, {
                kind: "sideQuote",
                chatId: quote.chatId,
              });
            }
          }}
        >
          {hoveredSideQuote !== undefined && (
            <SideQuotePreview {...hoveredSideQuote} />
          )}
          <div
            ref={transcriptContent}
            className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-6"
          >
            {hasOlder && (
              <div className="flex h-7 items-center justify-center gap-2 text-muted-foreground text-xs">
                {olderStatus === "failed" ? (
                  <>
                    <span role="alert" className="text-destructive">
                      前のメッセージを読み込めませんでした。
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7"
                      onClick={retryOlder}
                    >
                      再試行
                    </Button>
                  </>
                ) : (
                  <span role="status">前のメッセージを読み込み中…</span>
                )}
              </div>
            )}
            {!side && chat.wikiPageId !== null && (
              <WikiSourceNote
                api={api}
                pageId={chat.wikiPageId}
                onOpen={
                  chat.taskId === null || openWikiPage === undefined
                    ? undefined
                    : () => {
                        if (chat.taskId !== null && chat.wikiPageId !== null) {
                          openWikiPage(chat.taskId, chat.wikiPageId, {
                            chatId: chat.id,
                          });
                        }
                      }
                }
              />
            )}
            {shownTurns.map(({ turn, contents }) => {
              const { question, start } = turn;
              const { answerStart, visibleAnswers, answers, merged, pending } =
                contents;
              const open = question === undefined || isOpen(question.id);
              const answerId = `answer-${question?.id ?? visibleAnswers[0]?.id}`;
              const hasAnswer =
                answers.length > 0 || (busy && turn === latestTurn);
              // 閉じている回答は、「回答を開く」の代わりに要約を出す
              const outcome = outcomeOf(answers);
              const summary = open ? undefined : outcome?.summary;
              // 折りたたんだ通知だけのターンは、余白も回答の操作も残さない
              const folded =
                question !== undefined && !hasAnswer && isFolded(question.id);
              const hidden =
                folded &&
                [question, ...merged.map(({ message }) => message)].every(
                  ({ id }) => isFolded(id) && noticeFolds.get(id)?.key !== id,
                );
              return (
                <div
                  key={question?.id ?? visibleAnswers[0]?.id}
                  hidden={hidden}
                  className="flex flex-col gap-3"
                >
                  {question !== undefined && renderMessage(question, start)}
                  <div
                    hidden={folded}
                    className="flex flex-col gap-1 empty:hidden"
                  >
                    {question !== undefined && hasAnswer && (
                      <AnswerDisclosureButton
                        open={open}
                        answerId={answerId}
                        summary={summary}
                        unread={isUnreadAnswer(question)}
                        onToggle={() => setOpen(question.id, !open)}
                      />
                    )}
                    {outcome?.summaryError !== undefined && (
                      <p className="text-destructive text-xs" role="status">
                        回答の要約に失敗しました。{outcome.summaryError}
                      </p>
                    )}
                    {!open && (
                      <CollapsedAnswerActions
                        answers={answers}
                        currentTaskId={liveChat.taskId}
                        branchControl={
                          <>
                            {branchControl(answers)}
                            <CopyMessageButton
                              text={answers
                                .map(textOf)
                                .filter(Boolean)
                                .join("\n\n")}
                              label="回答をコピー"
                            />
                          </>
                        }
                      />
                    )}
                  </div>
                  {hasAnswer && (
                    <div id={answerId} hidden={!open}>
                      <div className="flex flex-col gap-4">
                        {answers.map((message) =>
                          renderMessage(
                            message,
                            answerStart + visibleAnswers.indexOf(message),
                          ),
                        )}
                      </div>
                    </div>
                  )}
                  {answers
                    .filter(
                      (message) =>
                        message.metadata?.automaticCompaction !== undefined ||
                        liveChat.lastCompactedMessageId === message.id,
                    )
                    .map((message) => (
                      <div
                        key={message.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-muted-foreground text-xs"
                      >
                        <span>自動コンパクション</span>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={createBlockerOf([message]) !== undefined}
                          onClick={() => startBranch(message.id)}
                        >
                          <GitBranch aria-hidden className="size-3.5" />
                          要約前から分岐
                        </Button>
                      </div>
                    ))}
                  {merged.map(({ message, index }) =>
                    renderMessage(message, index),
                  )}
                  {pending.map((data) =>
                    data.toolName === ASK_USER_QUESTION_TOOL ? (
                      <QuestionCard
                        key={data.approvalId}
                        approval={data}
                        onAnswer={(answers) =>
                          respond(data.approvalId, { answers })
                        }
                        onDismiss={() =>
                          respond(data.approvalId, {
                            unanswered: "dismissed",
                          })
                        }
                      />
                    ) : (
                      <ApprovalCard
                        key={data.approvalId}
                        approval={data}
                        onForm={(answers, grantApp) =>
                          respond(data.approvalId, { answers, grantApp })
                        }
                        onRespond={(behavior, reason, grantDirectories) =>
                          respond(data.approvalId, {
                            behavior,
                            ...(reason === undefined
                              ? {}
                              : { message: reason }),
                            ...(grantDirectories === true
                              ? { grantDirectories }
                              : {}),
                          })
                        }
                      />
                    ),
                  )}
                </div>
              );
            })}
            {retry && (
              <div
                role="status"
                className="space-y-1 rounded-lg border bg-muted/40 p-3 text-sm"
              >
                <p className="font-medium">
                  再試行を待っています
                  {retry.attempt &&
                    `（${retry.attempt}${retry.maximum ? `/${retry.maximum}` : ""} 回目）`}
                  {retry.retryAt !== undefined &&
                    ` · ${new Date(retry.retryAt).toLocaleTimeString("ja-JP")} ごろ`}
                </p>
                <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {retry.message}
                </p>
                <p className="text-muted-foreground">
                  今の回答を止めてすぐに送信すると、再試行の待ち時間が最初からになります。
                </p>
              </div>
            )}
            {branchFrom === undefined && (
              <ReplyInbox
                key={`replies:${chat.id}`}
                api={api}
                id={chat.id}
                header={headerSlot}
                open={onOpenSideBranch ?? onOpenChat ?? onSelectBranch}
                status={liveChat.status}
                clarificationAnswerId={
                  !isCos(liveChat) &&
                  liveChat.status === "idle" &&
                  !chatBusy &&
                  !queueing &&
                  queueState?.items.length === 0 &&
                  messages.at(-1)?.role === "assistant"
                    ? messages.at(-1)?.id
                    : undefined
                }
                excludedClarifications={
                  isCos(liveChat) ? [] : excludedClarifications
                }
                onQuestionsChange={setClarificationQuestions}
                onAnswered={(sent) => {
                  requestNotificationPermission();
                  for (const item of sent) {
                    if (item.chatId === chat.id) queue.track(item.queuedId);
                  }
                  if (sent.some((item) => item.chatId === chat.id)) {
                    void queue.refresh();
                  }
                  void onActivity?.();
                }}
              />
            )}
            {isCos(liveChat) ? (
              branchFrom === undefined && (
                <CosActions
                  onDelegations={onDelegations}
                  headerSlot={headerSlot}
                  onOpenSide={onOpenSideBranch}
                  key={chat.id}
                  api={api}
                  chatId={chat.id}
                  busy={chatBusy}
                  onActivity={onActivity}
                />
              )
            ) : (
              <ThreadRecommendedActions
                key={`thread-recommendations:${chat.id}`}
                api={api}
                chatId={chat.id}
                taskId={liveChat.taskId}
                enabled={
                  liveChat.managesTaskId === null &&
                  liveChat.archivedAt === null &&
                  liveChat.branchArchivedAt === null &&
                  task?.archivedAt == null &&
                  !chatBusy &&
                  !queueing &&
                  queueState?.items.length === 0 &&
                  branchFrom === undefined &&
                  messages.some(
                    (message) =>
                      message.role === "assistant" &&
                      !geminiQuestionOf(message),
                  )
                }
                basis={JSON.stringify([
                  chat.id,
                  messages.at(-1)?.id ?? null,
                  messageCount,
                  liveChat.status,
                  liveChat.updatedAt,
                  liveChat.taskId,
                  liveChat.taskId === null ? taskMatchBasis : undefined,
                  task?.name,
                  task?.description,
                  task?.status,
                  task?.progressNote,
                ])}
                clarificationQuestions={clarificationQuestions}
                onMatchedClarifications={setExcludedClarifications}
                onRetitle={
                  suggestRetitle
                    ? async () => {
                        await api.chats.generateTitle({ id: chat.id });
                        await Promise.resolve(onActivity?.()).catch(() => {});
                      }
                    : undefined
                }
                onRun={runRecommendation}
                onOpenSideRun={onOpenSideBranch}
                sideRunBlocker={
                  onOpenSideBranch === undefined
                    ? "サイドチャットを開けません。"
                    : branchSendBlocker
                }
                onInsert={(prompt) => {
                  openComposer();
                  composer.current?.appendDraft(prompt);
                }}
              />
            )}
            {branchFrom !== undefined && (
              <div
                role="status"
                className="flex items-center justify-between gap-2 rounded-md border border-dashed px-3 py-2 text-sm"
              >
                <span className="flex min-w-0 items-start gap-2">
                  <GitBranch className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span>
                      {side && branchToSide
                        ? "この回答の続きとして分岐します。入力欄から送信すると、新しい子サイドチャットで生成します（今の回答はそのまま続きます）。"
                        : side
                          ? "この回答の続きとして分岐します。入力欄から送信すると、同じスレッドに新しい会話ができます。"
                          : branchToSide
                            ? "この回答の続きとして分岐します。メインの入力欄から送信すると、新しい会話をサイドチャットで生成します（メインの回答はそのまま続きます）。"
                            : "この回答の続きとして分岐します。メインの入力欄から送信すると、新しい会話ができます。"}
                    </span>
                    {branchOrigin !== undefined && (
                      <span
                        className="truncate text-muted-foreground text-xs"
                        data-testid="branch-origin"
                      >
                        起点の回答:{" "}
                        {snippetOf(branchOrigin, 60) || "（本文なし）"}
                      </span>
                    )}
                  </span>
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={creatingBranch}
                  onClick={cancelBranch}
                >
                  <X className="size-3.5" />
                  取り消す
                </Button>
              </div>
            )}
            {branchError !== undefined && (
              <p className="text-destructive text-sm" role="alert">
                {branchError}
              </p>
            )}
            {sessionSync.unimported > 0 && (
              <UnimportedNotice
                prompts={sessionSync.unimported}
                checking={sessionSync.checking}
                onRecheck={() => void sessionSync.check()}
              />
            )}
            {mergeNotice !== undefined && (
              <div
                role="status"
                className="flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm"
              >
                <GitMerge
                  className="size-4 shrink-0 text-muted-foreground"
                  aria-hidden
                />
                <span className="min-w-0 flex-1">{mergeNotice}</span>
                <Button
                  size="icon"
                  variant="ghost"
                  className="size-7"
                  aria-label="閉じる"
                  onClick={() => setMergeNotice(undefined)}
                >
                  <X className="size-3.5" aria-hidden />
                </Button>
              </div>
            )}
            {desktopNotice !== undefined && (
              <DesktopNotice
                notice={desktopNotice}
                onClose={() => setDesktopNotice(undefined)}
              />
            )}
            {error !== undefined &&
              // 読み直したあとは、質問の下に同じことを出している
              messages.findLast(({ role }) => role === "user")?.metadata
                ?.answerSaveFailure === undefined &&
              !messages
                .at(-1)
                ?.parts.some(
                  (part) =>
                    (part.type === "data-codex-writer-conflict" ||
                      part.type === "data-claude-resume-anchor-missing" ||
                      part.type === "data-sleep-interrupted") &&
                    part.data.message === error.message,
                ) && (
                <p className="text-destructive text-sm" role="alert">
                  {error.message}
                </p>
              )}
          </div>
        </div>
        <div ref={composerArea} className="px-4 pt-2 pb-3">
          {queueState !== undefined && <WorktreeWarning state={queueState} />}
          {queueState !== undefined && (
            <QueuePanel
              state={queueState}
              onUpdate={(id, text) =>
                queueAction(() => api.queue.update({ id, text }))
              }
              onRemove={(id) => {
                queue.forget(id);
                return queueAction(() => api.queue.remove({ id }));
              }}
              onRelease={(id) => queueAction(() => api.queue.release({ id }))}
              onSendNow={(id) =>
                queueAction(async () => {
                  requestNotificationPermission();
                  const sent = await api.queue.sendItemNow({ id });
                  markInterruptedAnswer();
                  queue.track(sent.id);
                })
              }
              onSteer={(id) => queueAction(() => api.queue.steer({ id }))}
              onResume={() =>
                queueAction(() => api.queue.resume({ chatId: chat.id }))
              }
              onMerge={(ids) =>
                queueAction(async () => {
                  const kept = await api.queue.merge({ chatId: chat.id, ids });
                  // マージで消えた予約は、送られたものとして扱わない
                  for (const id of ids) if (id !== kept.id) queue.forget(id);
                })
              }
            />
          )}
          {queueError !== undefined && (
            <p
              className="mx-auto mb-2 max-w-3xl text-destructive text-sm"
              role="alert"
            >
              {queueError}
            </p>
          )}
          {(pendingNoteRef ?? fixedNoteRef) !== undefined && (
            <div className="mx-auto mb-2 max-w-3xl">
              <NoteRefBlock
                note={(pendingNoteRef ?? fixedNoteRef) as NoteRefData}
                onClear={
                  pendingNoteRef === undefined
                    ? undefined
                    : () => setPendingNoteRef(undefined)
                }
              />
            </div>
          )}
          {quote !== undefined && (
            <div className="mx-auto mb-2 flex max-w-3xl items-start gap-1">
              <QuoteBlock text={quote.text} />
              {(pendingQuote === undefined || onClearQuote !== undefined) && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-7 shrink-0"
                  aria-label="引用を外す"
                  onClick={clearQuote}
                >
                  <X className="size-3.5" aria-hidden />
                </Button>
              )}
            </div>
          )}
          {generatingTerms.length > 0 && (
            <NoteApprovals api={api} chatId={chat.id} />
          )}
          {!composerOpen && (
            <div className="mx-auto flex max-w-3xl items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5 rounded-full"
                data-testid="open-composer"
                data-busy={busy ? "" : undefined}
                title="入力欄を開いて、この会話の続きを書く"
                onClick={openComposer}
              >
                <MessageSquarePlus aria-hidden className="size-4" />
                メッセージを追加
              </Button>
              {busy && (
                <Button
                  variant="outline"
                  size="sm"
                  className="gap-1.5 rounded-full"
                  onClick={() => void onStop()}
                >
                  <Square aria-hidden className="size-3 fill-current" />
                  停止
                </Button>
              )}
            </div>
          )}
          {unavailableAgent !== undefined && (
            <AgentUnavailableNotice
              agent={unavailableAgent}
              status={agentStatusOf(agents, unavailableAgent)}
              onDismiss={() => setUnavailableAgent(undefined)}
            />
          )}
          {agentError !== undefined && (
            <p
              className="mx-auto mb-2 max-w-3xl text-destructive text-sm"
              role="alert"
            >
              {agentError}
            </p>
          )}
          <Dialog
            open={agentWarning !== undefined}
            onOpenChange={(open) => {
              if (!open) setAgentWarning(undefined);
            }}
            title={
              agentWarning === undefined
                ? "AI を切り替える"
                : `${AGENT_NAMES[agentWarning.next]} に切り替える`
            }
            description={
              agentWarning === undefined
                ? undefined
                : `キャッシュの残りは約 ${agentWarning.minutes} 分です。AI を切り替えると、次の送信ではこれまでのやり取りをキャッシュなしで読み込むため、時間とトークンが多くかかります。`
            }
          >
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setAgentWarning(undefined)}
              >
                キャンセル
              </Button>
              <Button
                type="button"
                onClick={() => {
                  if (agentWarning !== undefined)
                    void changeAgent(agentWarning.next);
                }}
              >
                切り替える
              </Button>
            </DialogFooter>
          </Dialog>
          <Composer
            ref={composer}
            hidden={!composerOpen}
            onCollapse={() => setComposerOpen(false)}
            // 画面を移っても・再読み込みしても、会話ごとに書きかけを残す（#490）
            draftKey={
              branchFrom === undefined
                ? chatDraftKey(chat.id)
                : branchComposerDraftKey(chat.id, branchFrom)
            }
            hasDraftReference={
              quote !== undefined || pendingNoteRef !== undefined
            }
            onDiscardDraft={() => {
              quoteSent();
              if (branchFrom !== undefined) cancelBranch();
            }}
            busy={busy}
            sendWhileBusy={branchFrom !== undefined && branchToSide}
            pending={
              creatingBranch ||
              switchingAgent ||
              batchSending ||
              needsGeminiOlder
            }
            quoteBatch={
              batchActive
                ? {
                    pairs: branchBatchActive ? branchPairs : quotePairs,
                    focusedId: focusedPair,
                    error: batchError,
                    onEdit: (id, question) =>
                      branchBatchActive
                        ? updateBranchPairs(
                            editQuotePair(branchPairs, id, question),
                          )
                        : updatePairs(
                            editQuotePair(pairsRef.current, id, question),
                          ),
                    onRemove: (id) =>
                      branchBatchActive
                        ? updateBranchPairs(removeQuotePair(branchPairs, id))
                        : updatePairs(removeQuotePair(pairsRef.current, id)),
                    onClear: () =>
                      branchBatchActive
                        ? updateBranchPairs([])
                        : updatePairs([]),
                  }
                : undefined
            }
            messageLabel={side ? "サイドチャットのメッセージ" : "メッセージ"}
            slashCommands={slashCommands.items}
            slashCommandsLoading={slashCommands.loading}
            gemini={gemini}
            geminiApi={api}
            onGemini={async (input) => {
              const saved = await api.chat.recordGemini({
                ...input,
                chatId: chat.id,
              });
              setMessages((current) =>
                current.some((m) => m.id === saved.id)
                  ? current
                  : [...current, saved],
              );
              cancelBranch();
              onActivity?.();
            }}
            geminiContext={
              gemini && !unsent
                ? {
                    history: geminiHistory([
                      ...(omitted > 0 ? (geminiOlder?.messages ?? []) : []),
                      ...messages.slice(0, visibleCount),
                    ]),
                    summarize: () =>
                      api.chat.summarizeForGemini({
                        chatId: chat.id,
                        untilMessageId: messages[visibleCount - 1]?.id ?? "",
                      }),
                  }
                : undefined
            }
            localCommand={
              agent === "claude-code" && liveChat.taskId === null
                ? {
                    name: "add-dir",
                    argumentHint: "<path>",
                    description: "このスレッドに追加のディレクトリを登録する",
                    run: async (argument) => {
                      const path = argument
                        .replace(/^(["'])(.+)\1$/, "$2")
                        .trim();
                      if (path === "")
                        throw new Error(
                          "追加するディレクトリのパスを指定してください。",
                        );
                      const saved = await api.chats.addDirectory({
                        id: chat.id,
                        path,
                      });
                      onChatChange?.(saved.chat);
                      return saved.added
                        ? `ディレクトリを追加しました: ${saved.path}`
                        : `このスレッドで指定済みのディレクトリです: ${saved.path}`;
                    },
                  }
                : undefined
            }
            branchSend={
              onOpenSideBranch !== undefined
                ? { blocker: branchSendBlocker, onSubmit: sendToBranch }
                : undefined
            }
            queueing={queueing && branchFrom === undefined}
            toolbar={
              <>
                <AgentPicker
                  agent={agent}
                  agents={agents}
                  disabled={
                    busy ||
                    switchingAgent ||
                    (queueState?.items.length ?? 0) > 0
                  }
                  {...(busy ||
                  switchingAgent ||
                  (queueState?.items.length ?? 0) > 0
                    ? {
                        disabledReason:
                          "生成・切り替え・予約の完了後にAIを変更できます",
                      }
                    : {})}
                  gemini={gemini}
                  {...(geminiUnavailableReason === undefined
                    ? { onGeminiChange: setGemini }
                    : { geminiUnavailableReason })}
                  currentOnly={branchFrom !== undefined}
                  onChange={chooseAgent}
                />
                {!gemini && (
                  <ModelPicker
                    models={agentModels}
                    model={settings.model}
                    effort={settings.effort}
                    showFastMode={agent === "codex"}
                    claudeFastMode={agent === "claude-code"}
                    fastMode={settings.fastMode}
                    disabled={busy || switchingAgent}
                    onChange={(next, changed) => {
                      pickedSettings.current = true;
                      setSettings(
                        selectRunSettings({
                          agent,
                          current: settings,
                          next,
                          changed,
                          models: agentModels,
                          defaults: chatDefaults,
                        }),
                      );
                    }}
                  />
                )}
              </>
            }
            onSubmit={submit}
            onQueue={enqueue}
            onSendNow={sendNow}
            onStop={onStop}
          />
          <div className="relative mx-auto mt-1.5 flex max-w-3xl flex-wrap items-center justify-between gap-x-3 gap-y-1 px-2">
            {/* worktree を使うスレッドでは、環境名とブランチ名を 1 つのまとまりにして、ブランチ名から縮める */}
            <div
              className={
                usesWorktree
                  ? "flex min-w-0 flex-1 basis-40 items-center gap-x-3"
                  : "contents"
              }
            >
              {liveChat.taskId === null && !isCos(liveChat) ? (
                <ThreadDirectoriesPopover
                  api={api}
                  chat={liveChat}
                  environment={environment}
                  onChange={onChatChange}
                  onOpenWikiPage={
                    onOpenWikiPane === undefined
                      ? undefined
                      : (pageId) =>
                          onOpenWikiPane(null, pageId, { chatId: chat.id })
                  }
                />
              ) : environment !== undefined ? (
                <EnvironmentPopover
                  environment={environment}
                  cwd={cwd ?? chat.cwd}
                  taskDirectories={task?.additionalDirectories}
                  onEditTask={
                    task === undefined || onEditTaskSettings === undefined
                      ? undefined
                      : () => onEditTaskSettings(task.id)
                  }
                  onEdit={
                    onEditEnvironment === undefined
                      ? undefined
                      : () => onEditEnvironment(environment.id)
                  }
                />
              ) : cwd === undefined || cwd === "" ? (
                <span />
              ) : (
                <span
                  className="flex min-w-0 items-center gap-1 text-muted-foreground text-xs"
                  title={cwd}
                >
                  <Folder className="size-3.5 shrink-0" aria-hidden />
                  <span className="truncate">{folderName(cwd)}</span>
                </span>
              )}
              {usesWorktree && (
                <CosWorktree
                  key={chat.id}
                  api={api}
                  chatId={chat.id}
                  busy={chatBusy}
                />
              )}
            </div>
            <span className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-x-3 gap-y-1">
              <ComputerUseApps
                key={`computer-use-${chat.id}`}
                api={api}
                chatId={chat.id}
                activity={`${messageCount}:${status}`}
              />
              {showRateLimit && !gemini && (
                <RateLimitBadge
                  api={api}
                  agent={agent}
                  activity={`${messageCount}:${status}`}
                />
              )}
              <PromptCacheTimer
                agent={agent}
                messages={messages}
                model={settings.model}
                busy={busy}
                autoCompacting={liveChat.autoCompacting ?? false}
                autoCompactionStartsAt={
                  autoCompact ? liveChat.autoCompactionStartsAt : undefined
                }
              />
              <UsageTotal messages={messages} older={olderUsage} />
            </span>
          </div>
        </div>
      </div>
    </WikiTermsContext.Provider>
  );
};

function ReceiptHistory({
  count,
  children,
}: {
  count: number;
  children: () => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="mt-1 text-muted-foreground text-xs"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-ring">
        過去の結果（{count}件）
      </summary>
      {open && (
        <div className="mt-2 space-y-2 text-foreground">{children()}</div>
      )}
    </details>
  );
}
