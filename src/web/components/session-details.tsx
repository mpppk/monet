import * as Dialog from "@radix-ui/react-dialog";
import { BookOpen, ChevronRight, LayoutDashboard, X } from "lucide-react";
import { useEffect, useId, useState } from "react";
import type { ChatUIMessage } from "../../chat/chat-service.ts";
import type { ContextUsage } from "../../db/schema.ts";
import type {
  ChatDto,
  EnvironmentDto,
  TaskDto,
  TaskLinkDto,
} from "../../router.ts";
import type { SessionWikiNote, WikiUseKind } from "../../wiki/usage.ts";
import { branchLabel } from "../lib/groups.ts";
import type { ApiClient } from "../lib/orpc.ts";
import {
  type PromptCacheBreakdown,
  promptCacheBreakdown,
} from "../lib/prompt-cache.ts";
import {
  formatDateTime,
  TASK_STATUS_CLASSES,
  TASK_STATUS_LABELS,
} from "../lib/task-status.ts";
import { cn } from "../lib/utils.ts";
import { AGENT_NAMES } from "./agent-picker.tsx";
import { useColumnDocument } from "./column-window.tsx";
import { RelatedLinkWithPreview } from "./link-preview.tsx";
import {
  orderRelatedLinks,
  RelatedLinkIcon,
  RelatedLinksList,
} from "./related-links-list.tsx";
import { Button } from "./ui/button.tsx";

const formatTokens = (tokens: number) => tokens.toLocaleString("ja-JP");

const WIKI_USE_LABELS: Record<WikiUseKind, string> = {
  reference: "参照資料として渡した",
  read: "Claude が読んだ",
  write: "Claude が作成・編集した",
};

/** カテゴリの表示名。SDK の英語名は、id が分かるものだけ日本語にする。 */
const CATEGORY_LABELS: Record<string, string> = {
  system_prompt: "システム指示",
  system_tools: "ツール",
  system_tools_deferred: "ツール（遅延読み込み）",
  mcp_tools: "MCP ツール",
  mcp_tools_deferred: "MCP ツール（遅延読み込み）",
  mcp_instructions: "MCP の指示",
  custom_agents: "エージェント",
  memory_files: "メモリ（CLAUDE.md など）",
  skills: "スキル",
  messages: "会話履歴",
  autocompact_buffer: "自動圧縮の予備",
  compact_buffer: "圧縮の予備",
  free_space: "空き",
};

/**
 * コンテキストの内訳（システム指示・ツールなど）。長いので、ふだんは畳んでおき、
 * 「内訳」を押したときだけ出す。
 */
const ContextBreakdown = ({
  categories,
}: {
  categories: ContextUsage["categories"];
}) => {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        className="flex w-fit items-center gap-1 rounded-sm text-muted-foreground text-xs outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => setOpen((current) => !current)}
      >
        <ChevronRight
          aria-hidden
          className={cn("size-3.5 transition-transform", open && "rotate-90")}
        />
        内訳
      </button>
      {open && (
        <table id={id} className="w-full text-xs">
          <caption className="sr-only">コンテキストの内訳</caption>
          <tbody>
            {categories.map((category) => (
              <tr
                key={category.id ?? category.name}
                className={cn(
                  category.kind !== "used" && "text-muted-foreground",
                )}
              >
                <th scope="row" className="py-0.5 text-left font-normal">
                  {(category.id === undefined
                    ? undefined
                    : CATEGORY_LABELS[category.id]) ?? category.name}
                </th>
                <td className="py-0.5 text-right tabular-nums">
                  {formatTokens(category.tokens)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
};

/**
 * 最後のモデルリクエストのプロンプトキャッシュの内訳（#516）。キャッシュはプレフィックス単位なので、
 * コンテキストの内訳（カテゴリ）とは分けて出す。
 */
const PromptCacheRows = ({ cache }: { cache: PromptCacheBreakdown }) => {
  if (cache.state === "none") return null;
  return (
    <div className="flex flex-col gap-1" data-testid="prompt-cache-breakdown">
      <p className="text-xs">キャッシュ（最後のリクエスト）</p>
      {cache.state === "unknown" ? (
        <p className="text-muted-foreground text-xs">
          この会話ではキャッシュの情報を取得できていません。
        </p>
      ) : (
        <>
          <table className="w-full text-xs">
            <caption className="sr-only">
              最後のリクエストのプロンプトキャッシュ
            </caption>
            <tbody>
              {cache.rows.map((row) => (
                <tr key={`${row.label}-${row.note ?? ""}`}>
                  <th scope="row" className="py-0.5 text-left font-normal">
                    {row.label}
                    {row.note !== undefined && (
                      <span className="text-muted-foreground">
                        （{row.note}）
                      </span>
                    )}
                  </th>
                  <td className="py-0.5 text-right tabular-nums">
                    {formatTokens(row.tokens)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-muted-foreground text-xs">
            最後の回答の、最後のモデルリクエストの値です（ツールを呼んで何度もリクエストした回答でも、途中の値は出しません）。
          </p>
        </>
      )}
    </div>
  );
};

const ContextSection = ({
  usage,
  cache,
}: {
  usage: ContextUsage | null | undefined;
  cache: PromptCacheBreakdown | undefined;
}) => (
  <section aria-labelledby="details-context" className="flex flex-col gap-2">
    <h3 id="details-context" className="font-medium text-sm">
      コンテキスト
    </h3>
    {usage === undefined ? (
      <p className="text-muted-foreground text-sm">読み込み中…</p>
    ) : usage === null ? (
      <p className="text-muted-foreground text-sm" data-testid="context-usage">
        未取得（回答が終わると取得します）
      </p>
    ) : (
      <div className="flex flex-col gap-2" data-testid="context-usage">
        <p className="text-sm">
          <span className="font-medium tabular-nums">
            {formatTokens(usage.totalTokens)}
          </span>
          <span className="text-muted-foreground">
            {" "}
            / {formatTokens(usage.maxTokens)} トークン（
            {usage.percentage.toFixed(1)}%）
          </span>
        </p>
        <div aria-hidden className="h-2 overflow-hidden rounded-full bg-muted">
          <div
            className={cn(
              "h-full rounded-full",
              usage.percentage >= 80 ? "bg-amber-500" : "bg-sky-500",
            )}
            style={{ width: `${Math.min(100, usage.percentage)}%` }}
          />
        </div>
        {usage.categories.length > 0 && (
          <ContextBreakdown categories={usage.categories} />
        )}
        <p className="text-muted-foreground text-xs">
          {formatDateTime(usage.capturedAt)} の回答のあとに取得（内訳は概算・
          {usage.model}）
        </p>
      </div>
    )}
    {cache !== undefined && <PromptCacheRows cache={cache} />}
  </section>
);

/** 「タスク・参照」の参照を最初に出す件数と、「もっと見る」で足す件数。 */
const REFERENCES_PAGE_SIZE = 5;

/**
 * タスクと、参照（関連リンク → Wiki ノートの順）。参照は両方を合わせて 5 件ずつ出す。
 * URL パターンで畳む関連リンクは「他N件」に残し、件数に含めない。
 */
const TaskReferences = ({
  api,
  chat,
  task,
  links,
  pages,
  relatedLinkPatterns,
  onOpenTask,
  onOpenWikiPage,
}: {
  api: ApiClient;
  chat: ChatDto;
  task: TaskDto | undefined;
  links: readonly TaskLinkDto[];
  pages: readonly SessionWikiNote[];
  relatedLinkPatterns: readonly string[];
  onOpenTask: ((taskId: string) => void) | undefined;
  onOpenWikiPage: ((taskId: string | null, pageId: string) => void) | undefined;
}) => {
  const [limit, setLimit] = useState(REFERENCES_PAGE_SIZE);
  const linkCount =
    task === undefined
      ? 0
      : orderRelatedLinks(links, relatedLinkPatterns).ordered.length;
  const total = linkCount + pages.length;
  const visiblePages = pages.slice(0, Math.max(0, limit - linkCount));
  return (
    <section aria-labelledby="details-task" className="flex flex-col gap-2">
      <h3 id="details-task" className="font-medium text-sm">
        タスク・参照
      </h3>
      {task === undefined ? (
        <p className="text-muted-foreground text-sm">
          このスレッドはタスクに属していません。
        </p>
      ) : (
        <div className="flex flex-col gap-2 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            {onOpenTask === undefined ? (
              <span className="font-medium">{task.name}</span>
            ) : (
              <button
                type="button"
                className="flex items-center gap-1 font-medium text-primary hover:underline"
                onClick={() => onOpenTask(task.id)}
              >
                <LayoutDashboard aria-hidden className="size-3.5" />
                {task.name}
              </button>
            )}
            <span
              className={cn(
                "rounded-full px-2 py-0.5 text-xs",
                TASK_STATUS_CLASSES[task.status],
              )}
            >
              {TASK_STATUS_LABELS[task.status]}
            </span>
          </div>
          {links.length > 0 && (
            <RelatedLinksList
              api={api}
              key={task.id}
              links={links}
              patterns={relatedLinkPatterns}
              visibleLimit={limit}
              renderLink={(link, focus) => (
                <li key={link.id}>
                  <RelatedLinkWithPreview
                    focusTab={focus}
                    api={api}
                    url={link.url}
                    description={link.description}
                    className="block"
                    linkClassName="flex items-center gap-1 break-all text-primary hover:underline"
                  >
                    <RelatedLinkIcon
                      link={link}
                      className="size-3.5 shrink-0"
                    />
                    {link.label ?? link.url}
                  </RelatedLinkWithPreview>
                </li>
              )}
            />
          )}
        </div>
      )}
      {(pages.length === 0 || visiblePages.length > 0) && (
        <div className="flex flex-col gap-1 text-sm">
          <p className="text-muted-foreground text-xs">
            この会話で使った Wiki ノート
          </p>
          {pages.length === 0 ? (
            <p className="text-muted-foreground text-sm">まだありません。</p>
          ) : (
            <ul
              aria-label="この会話で使った Wiki ノート"
              className="flex flex-col gap-1"
            >
              {visiblePages.map((page) => (
                <li key={page.id} className="flex flex-col items-start gap-0.5">
                  <button
                    type="button"
                    className="flex items-center gap-1 text-left text-primary hover:underline disabled:text-foreground disabled:no-underline"
                    disabled={onOpenWikiPage === undefined}
                    onClick={() => onOpenWikiPage?.(chat.taskId, page.id)}
                  >
                    <BookOpen aria-hidden className="size-3.5 shrink-0" />
                    {page.title}
                  </button>
                  <span className="pl-[1.125rem] text-muted-foreground text-xs">
                    {page.kinds.map((kind) => WIKI_USE_LABELS[kind]).join("・")}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {total > limit && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="self-start text-muted-foreground"
          onClick={() => setLimit(limit + REFERENCES_PAGE_SIZE)}
        >
          もっと見る
        </Button>
      )}
    </section>
  );
};

/**
 * セッション詳細（#245）。右側のドロワーに、表示中の会話のコンテキストの使用量・モデル・環境・
 * タスク・参照した Wiki ノートを出す。開くだけで、メッセージの送信や生成はしない。
 */
export const SessionDetails = ({
  api,
  chat,
  task,
  relatedLinkPatterns,
  environment,
  wikiRevision,
  onClose,
  trigger,
  onOpenTask,
  onOpenWikiPage,
}: {
  api: ApiClient;
  /** 表示中の会話。開いた位置に関わらず実際の会話を対象にする。 */
  chat: ChatDto;
  task: TaskDto | undefined;
  relatedLinkPatterns: readonly string[];
  environment: EnvironmentDto | undefined;
  wikiRevision: number;
  onClose: () => void;
  trigger?: HTMLButtonElement | null | undefined;
  onOpenTask?: ((taskId: string) => void) | undefined;
  onOpenWikiPage?:
    | ((taskId: string | null, pageId: string) => void)
    | undefined;
}) => {
  const popupDocument = useColumnDocument();
  const wikiScope = JSON.stringify([
    chat.taskId,
    chat.environmentId,
    task?.wikiMode,
    task?.environmentWikiId,
    task?.taskWikiId,
    environment?.wikiId,
  ]);
  /** 読み込んだ会話と、その使用量・参照したノート。別の会話のものは出さない。 */
  const [loaded, setLoaded] = useState<{
    chatId: string;
    wikiScope: string;
    usage: ContextUsage | null;
    pages: SessionWikiNote[];
    cache: PromptCacheBreakdown;
  }>();
  const usage = loaded?.chatId === chat.id ? loaded.usage : undefined;
  const cache = loaded?.chatId === chat.id ? loaded.cache : undefined;
  const pages =
    loaded?.chatId === chat.id && loaded.wikiScope === wikiScope
      ? loaded.pages
      : [];
  const [loadedLinks, setLoadedLinks] = useState<{
    taskId: string;
    links: TaskLinkDto[];
  }>();
  const updatedAt = new Date(chat.updatedAt).getTime();
  const idle = chat.status === "idle" || chat.status === "error";

  // 会話を切り替えたとき・送信や回答で会話が変わったとき・生成が終わったときに読み直す
  const chatId = chat.id;
  useEffect(() => {
    let cancelled = false;
    // 生成が終わったときにも読み直す（idle は依存に入れて、変わったら走らせる）
    void idle;
    void updatedAt;
    void wikiRevision;
    Promise.all([
      api.chats.contextUsage({ id: chatId }),
      api.chats.get({ id: chatId, includeWikiUsage: true }),
    ])
      .then(([nextUsage, { messages, wikiUsage }]) => {
        if (cancelled) return;
        setLoaded({
          chatId,
          wikiScope,
          usage: nextUsage,
          pages: wikiUsage ?? [],
          cache: promptCacheBreakdown(messages as ChatUIMessage[]),
        });
      })
      .catch(() => {
        if (!cancelled)
          setLoaded({
            chatId,
            wikiScope,
            usage: null,
            pages: [],
            cache: { state: "none" },
          });
      });
    return () => {
      cancelled = true;
    };
  }, [api, chatId, updatedAt, idle, wikiRevision, wikiScope]);

  const taskId = task?.id;
  const taskUpdatedAt =
    task === undefined ? undefined : new Date(task.updatedAt).getTime();
  const links =
    loadedLinks?.taskId === taskId ? (loadedLinks?.links ?? []) : [];
  // リンク追加・更新・削除・表示名の生成完了でも task.updatedAt が変わる。
  // biome-ignore lint/correctness/useExhaustiveDependencies: taskUpdatedAt はリンクの更新を検知する
  useEffect(() => {
    if (taskId === undefined) {
      setLoadedLinks(undefined);
      return;
    }
    let cancelled = false;
    api.links
      .list({ taskId })
      .then((next) => {
        if (!cancelled) setLoadedLinks({ taskId, links: next });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [api, taskId, taskUpdatedAt]);

  const panel = (
    <aside
      aria-label="セッション詳細"
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <header className="flex shrink-0 items-center justify-between gap-2 border-b px-4 py-2">
        <div className="min-w-0">
          <Dialog.Title className="font-medium text-sm">
            セッション詳細
          </Dialog.Title>
          <p
            className="truncate text-muted-foreground text-xs"
            title={chat.title}
          >
            {branchLabel(chat)}
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon"
          className="size-7 shrink-0"
          aria-label="セッション詳細を閉じる"
          onClick={onClose}
        >
          <X className="size-4" />
        </Button>
      </header>
      <div className="flex flex-1 flex-col gap-6 overflow-y-auto p-4">
        <ContextSection usage={usage} cache={cache} />

        <section
          aria-labelledby="details-session"
          className="flex flex-col gap-2"
        >
          <h3 id="details-session" className="font-medium text-sm">
            会話・環境
          </h3>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
            <dt className="text-muted-foreground">AI</dt>
            <dd>{AGENT_NAMES[chat.agent]}</dd>
            <dt className="text-muted-foreground">モデル</dt>
            <dd className="min-w-0 break-words">
              {chat.model}
              {(() => {
                const details = [
                  ...(chat.effort === null ? [] : [`effort: ${chat.effort}`]),
                  ...(chat.fastMode
                    ? [chat.agent === "claude-code" ? "Fast（指定）" : "Fast"]
                    : []),
                ];
                return details.length === 0 ? "" : `（${details.join("・")}）`;
              })()}
            </dd>
            <dt className="text-muted-foreground">環境</dt>
            <dd className="min-w-0 break-words">
              {environment?.name ?? "（未所属）"}
            </dd>
            <dt className="text-muted-foreground">作業ディレクトリ</dt>
            <dd className="min-w-0 break-all font-mono text-xs">{chat.cwd}</dd>
          </dl>
        </section>

        <TaskReferences
          // 会話を切り替えたら、表示件数・検索を初期状態に戻す
          key={chat.id}
          api={api}
          chat={chat}
          task={task}
          links={links}
          pages={pages}
          relatedLinkPatterns={relatedLinkPatterns}
          onOpenTask={onOpenTask}
          onOpenWikiPage={onOpenWikiPage}
        />
      </div>
    </aside>
  );
  return (
    <Dialog.Root
      open
      modal={false}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal container={popupDocument?.body ?? null}>
        <div
          aria-hidden
          className="fixed inset-0 z-30 bg-black/20"
          data-session-backdrop
        />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed bottom-0 top-12 right-0 z-40 flex w-[min(28rem,calc(100vw-1.5rem))] border-l bg-background shadow-xl outline-none"
          onEscapeKeyDown={(event) => {
            if (
              event.target instanceof
                (popupDocument?.defaultView?.Element ?? Element) &&
              event.target.matches("[data-related-link-search-input]")
            ) {
              event.preventDefault();
            }
          }}
          onInteractOutside={(event) => {
            // ヘッダーのトグルではボタン自身が閉じる。二重に反転させない。
            if (
              event.target instanceof
                (popupDocument?.defaultView?.Element ?? Element) &&
              event.target.closest("[data-session-details-toggle]") === trigger
            )
              event.preventDefault();
          }}
          onCloseAutoFocus={(event) => event.preventDefault()}
        >
          {panel}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
