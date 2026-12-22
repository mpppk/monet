import { BookOpen, Filter, ListTodo, Search, X } from "lucide-react";
import { type ReactNode, useEffect, useId, useState } from "react";
import type { MessageHit, Snippet } from "../../db/search-repository.ts";
import type {
  ChatDto,
  EnvironmentDto,
  TaskDto,
  WikiDto,
} from "../../router.ts";
import { SEARCH_KINDS, type SearchFilters } from "../../search/filters.ts";
import { branchLabel, groupChats } from "../lib/groups.ts";
import { noteTaskFor } from "../lib/note-target.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { TASK_STATUS_LABELS, TASK_STATUS_ORDER } from "../lib/task-status.ts";
import { Button } from "./ui/button.tsx";
import { HelpTooltip } from "./ui/help-tooltip.tsx";

export type SearchResult = Awaited<ReturnType<ApiClient["search"]["query"]>>;

const DEBOUNCE_MS = 250;
const KIND_LABELS = { task: "タスク", note: "ノート", thread: "スレッド" };

const toggleFilterValue = <T,>(values: readonly T[], value: T): T[] =>
  values.includes(value)
    ? values.filter((item) => item !== value)
    : [...values, value];

/** 検索欄。入力が止まったら探す。 */
export const SearchBox = ({
  id,
  value,
  onChange,
  onClose,
  filters,
  onFiltersChange,
}: {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  filters: SearchFilters;
  onFiltersChange: (filters: SearchFilters) => void;
  /** 欄を閉じる。restoreFocus なら検索ボタンにフォーカスを戻す。 */
  onClose: (restoreFocus: boolean) => void;
}) => {
  const [showFilters, setShowFilters] = useState(false);
  const filtersId = useId();
  const kinds = filters.kinds ?? SEARCH_KINDS;
  const statuses = filters.statuses ?? TASK_STATUS_ORDER;
  const close = (restoreFocus: boolean) => {
    onChange("");
    onClose(restoreFocus);
  };
  return (
    <div id={id} className="relative px-3 pb-2">
      <Search className="pointer-events-none absolute top-2 left-5 size-4 text-muted-foreground" />
      <input
        type="search"
        className={`h-8 w-full min-w-0 rounded-md border bg-background pl-8 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-search-cancel-button]:hidden ${value === "" ? "pr-9" : "pr-16"}`}
        placeholder="スレッド・タスク・ノートを検索"
        aria-label="検索"
        // biome-ignore lint/a11y/noAutofocus: 検索ボタンを押した直後に入力できるようにする
        autoFocus
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") close(true);
        }}
        onBlur={(event) => {
          // 何も入れずに離れたら閉じる（消すボタンへの移動は除く）
          const next = event.relatedTarget;
          if (
            value === "" &&
            !(
              next instanceof Node &&
              event.currentTarget.parentElement?.contains(next)
            )
          ) {
            close(false);
          }
        }}
      />
      <div className="absolute top-0 right-4 flex h-8 items-center">
        {value !== "" && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7 text-muted-foreground"
            aria-label="検索を消す"
            title="検索を消す"
            onClick={() => close(true)}
          >
            <X aria-hidden />
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-7 text-muted-foreground aria-expanded:bg-accent aria-expanded:text-accent-foreground"
          aria-label="検索条件"
          title="検索条件"
          aria-expanded={showFilters}
          aria-controls={filtersId}
          // 入力欄が空のままでも、クリックによる blur で検索欄を閉じない。
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setShowFilters((open) => !open)}
        >
          <Filter aria-hidden />
        </Button>
      </div>
      {showFilters && (
        <div
          id={filtersId}
          className="mt-1 grid gap-2 rounded-md border px-2 py-2 text-xs"
        >
          <fieldset>
            <legend className="font-medium">検索対象</legend>
            <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1.5">
              {SEARCH_KINDS.map((kind) => (
                <label key={kind} className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={kinds.includes(kind)}
                    onChange={() =>
                      onFiltersChange({
                        ...filters,
                        kinds: toggleFilterValue(kinds, kind),
                      })
                    }
                  />
                  {KIND_LABELS[kind]}
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset>
            <legend className="flex items-center gap-1 font-medium">
              タスクの状態
              <HelpTooltip label="タスクの状態">
                スレッドは所属タスクの状態で絞ります。ノートはこの条件に関係なく検索します。
              </HelpTooltip>
            </legend>
            <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1.5">
              {TASK_STATUS_ORDER.map((status) => (
                <label key={status} className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={statuses.includes(status)}
                    onChange={() =>
                      onFiltersChange({
                        ...filters,
                        statuses: toggleFilterValue(statuses, status),
                      })
                    }
                  />
                  {TASK_STATUS_LABELS[status]}
                </label>
              ))}
            </div>
          </fieldset>
          <label className="flex items-center gap-1">
            <input
              type="checkbox"
              checked={filters.includeUnassigned !== false}
              onChange={(event) =>
                onFiltersChange({
                  ...filters,
                  includeUnassigned: event.target.checked,
                })
              }
            />
            未所属のスレッドを含める
          </label>
          <label className="flex items-center gap-1">
            <input
              type="checkbox"
              checked={filters.includeArchived !== false}
              onChange={(event) =>
                onFiltersChange({
                  ...filters,
                  includeArchived: event.target.checked,
                })
              }
            />
            アーカイブ済みを含める
          </label>
        </div>
      )}
    </div>
  );
};

/** 入力が止まってから検索する。 */
export const useSearch = (
  query: string,
  filters: SearchFilters,
  search: (q: string, filters: SearchFilters) => Promise<SearchResult>,
) => {
  const [response, setResponse] = useState<{
    q: string;
    filters: SearchFilters;
    result?: SearchResult;
    error?: string;
  }>();
  const q = query.trim();
  useEffect(() => {
    if (q === "") {
      setResponse(undefined);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      search(q, filters)
        .then((next) => {
          if (cancelled) return;
          setResponse({ q, filters, result: next });
        })
        .catch((e: unknown) => {
          if (!cancelled) {
            setResponse({
              q,
              filters,
              error: e instanceof Error ? e.message : "検索できませんでした。",
            });
          }
        });
    }, DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [q, search, filters]);
  const current =
    response?.q === q && response.filters === filters ? response : undefined;
  return {
    result: current?.result,
    error: current?.error,
  };
};

const SnippetText = ({ snippet }: { snippet: Snippet }) => (
  <span className="line-clamp-3 break-words text-muted-foreground text-xs">
    {snippet.before}
    <mark className="rounded-sm bg-amber-300/60 px-0.5 text-foreground dark:bg-amber-500/40">
      {snippet.match}
    </mark>
    {snippet.after}
  </span>
);

const asciiLower = (text: string) =>
  text.replace(/[A-Z]/g, (c) => c.toLowerCase());

/** 一致箇所を強調する（英字の大文字・小文字は区別しない）。 */
const Highlighted = ({ text, query }: { text: string; query: string }) => {
  const q = query.trim();
  const index = asciiLower(text).indexOf(asciiLower(q));
  if (q === "" || index < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, index)}
      <mark className="rounded-sm bg-amber-300/60 px-0.5 dark:bg-amber-500/40">
        {text.slice(index, index + q.length)}
      </mark>
      {text.slice(index + q.length)}
    </>
  );
};

/** 見出しごとに、最初に出す件数。残りは「さらに表示」で出す。 */
const SECTION_INITIAL = { tasks: 5, pages: 5, threads: 20 } as const;

/** 検索結果の見出し（#365）。件数が多ければ「さらに表示」で残りを出す。 */
const Section = <T,>({
  title,
  items,
  initial,
  render,
}: {
  title: string;
  items: readonly T[];
  initial: number;
  render: (item: T) => ReactNode;
}) => {
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  if (items.length === 0) return null;
  const shown = expanded ? items : items.slice(0, initial);
  const rest = items.length - shown.length;
  return (
    <section aria-labelledby={id} className="flex flex-col gap-1">
      <h3
        id={id}
        className="px-2 pt-1 font-medium text-[11px] text-muted-foreground"
      >
        {title}（{items.length}）
      </h3>
      <ul className="flex flex-col gap-1">{shown.map(render)}</ul>
      {rest > 0 && (
        <button
          type="button"
          className="self-start rounded-md px-2 py-0.5 text-muted-foreground text-xs hover:bg-sidebar-accent hover:text-foreground"
          onClick={() => setExpanded(true)}
        >
          さらに表示（残り {rest} 件）
        </button>
      )}
    </section>
  );
};

/**
 * 検索結果（#115, #365）。「タスク」「ノート」「スレッド」の見出しに分けて並べる。
 * スレッドはスレッドごとにまとめ、一致した発言の抜粋を出す。
 */
export const SearchResults = ({
  chats,
  tasks,
  environments,
  wikis,
  currentTaskId,
  query,
  result,
  error,
  onOpen,
  onOpenTask,
  onOpenPage,
}: {
  chats: ChatDto[];
  tasks: readonly TaskDto[];
  environments: readonly EnvironmentDto[];
  wikis: readonly WikiDto[];
  /** いま開いている画面のタスク（ノートを開く先に優先する）。 */
  currentTaskId: string | null | undefined;
  query: string;
  result: SearchResult | undefined;
  error: string | undefined;
  onOpen: (chatId: string, messageId?: string) => void;
  onOpenTask: (taskId: string) => void;
  /** ノートを、そのノートの Wiki を参照するタスクの Wiki 画面で開く。 */
  onOpenPage: (
    taskId: string,
    pageId: string,
    environmentWiki?: boolean,
  ) => void;
}) => {
  if (error !== undefined) {
    return (
      <p className="px-2 py-4 text-destructive text-sm" role="alert">
        {error}
      </p>
    );
  }
  if (result === undefined) {
    return <p className="px-2 py-4 text-muted-foreground text-sm">検索中…</p>;
  }
  const groups = new Map(groupChats(chats).map((g) => [g.groupId, g]));
  const order: string[] = [];
  const hits = new Map<string, MessageHit[]>();
  const titled = new Set<string>();
  for (const title of result.titles) {
    if (!order.includes(title.groupId)) order.push(title.groupId);
    titled.add(title.groupId);
  }
  for (const hit of result.messages) {
    if (!order.includes(hit.groupId)) order.push(hit.groupId);
    hits.set(hit.groupId, [...(hits.get(hit.groupId) ?? []), hit]);
  }
  const shown = order.filter((groupId) => groups.has(groupId));
  if (
    shown.length === 0 &&
    result.tasks.length === 0 &&
    result.pages.length === 0
  ) {
    return (
      <p className="px-2 py-4 text-muted-foreground text-sm">
        見つかりませんでした。
      </p>
    );
  }
  const environmentName = (id: string | null) =>
    environments.find((environment) => environment.id === id)?.name;
  /** ノートの Wiki の名前。複数の環境で共有していれば、環境の名前も添える。 */
  const wikiLabel = (wikiId: string) => {
    const name = wikis.find((wiki) => wiki.id === wikiId)?.name ?? "Wiki";
    const sharing = environments.filter((e) => e.wikiId === wikiId);
    return sharing.length > 1
      ? `${name}（${sharing.map((e) => e.name).join("、")}）`
      : name;
  };
  return (
    <div className="flex flex-col gap-3">
      <Section
        title="タスク"
        items={result.tasks}
        initial={SECTION_INITIAL.tasks}
        render={(hit) => (
          <li key={hit.taskId}>
            <button
              type="button"
              data-search-task={hit.taskId}
              className="flex w-full flex-col gap-0.5 rounded-md px-2 py-1 text-left hover:bg-sidebar-accent"
              onClick={() => onOpenTask(hit.taskId)}
            >
              <span className="flex min-w-0 items-center gap-1.5 text-sm">
                <ListTodo
                  aria-hidden
                  className="size-3.5 shrink-0 text-muted-foreground"
                />
                <span className="truncate font-medium">
                  <Highlighted text={hit.name} query={query} />
                </span>
                {hit.archived && (
                  <span className="shrink-0 rounded border px-1 text-[10px] text-muted-foreground">
                    アーカイブ済み
                  </span>
                )}
              </span>
              <span className="truncate pl-5 text-[11px] text-muted-foreground">
                {[
                  hit.matchedIn === "link"
                    ? `関連リンクで一致: ${hit.matchedLink}`
                    : undefined,
                  environmentName(hit.environmentId),
                  TASK_STATUS_LABELS[hit.status],
                ]
                  .filter((part) => part !== undefined)
                  .join("・")}
              </span>
            </button>
          </li>
        )}
      />
      <Section
        title="ノート"
        items={result.pages}
        initial={SECTION_INITIAL.pages}
        render={(hit) => {
          const owner = noteTaskFor(hit.wikiId, tasks, currentTaskId);
          const environmentTask =
            owner === undefined
              ? noteTaskFor(
                  hit.wikiId,
                  tasks.map((task) => ({
                    ...task,
                    wikiId: task.environmentWikiId,
                  })),
                  currentTaskId,
                )
              : undefined;
          const task = owner ?? environmentTask;
          const content = (
            <>
              <span className="flex min-w-0 items-center gap-1.5 text-sm">
                <BookOpen
                  aria-hidden
                  className="size-3.5 shrink-0 text-muted-foreground"
                />
                <span className="truncate font-medium">
                  {hit.matchedIn === "title" ? (
                    <Highlighted text={hit.title} query={query} />
                  ) : (
                    hit.title
                  )}
                </span>
              </span>
              <span className="truncate pl-5 text-[11px] text-muted-foreground">
                {owner !== undefined && owner.wikiMode !== "environment"
                  ? `${owner.name}${owner.wikiMode === "both" ? "（タスク限定 Wiki）" : ""}`
                  : wikiLabel(hit.wikiId)}
                {task === undefined &&
                  "・この Wiki を参照するタスクが無いため開けません"}
              </span>
              {hit.alias !== undefined && (
                <span className="truncate pl-5 text-muted-foreground text-xs">
                  別名: <Highlighted text={hit.alias} query={query} />
                </span>
              )}
              {hit.snippet !== undefined && (
                <span className="pl-5">
                  <SnippetText snippet={hit.snippet} />
                </span>
              )}
            </>
          );
          return (
            <li key={hit.pageId}>
              {task === undefined ? (
                <div className="flex flex-col gap-0.5 px-2 py-1 opacity-70">
                  {content}
                </div>
              ) : (
                <button
                  type="button"
                  data-search-page={hit.pageId}
                  className="flex w-full flex-col gap-0.5 rounded-md px-2 py-1 text-left hover:bg-sidebar-accent"
                  onClick={() =>
                    onOpenPage(
                      task.id,
                      hit.pageId,
                      environmentTask !== undefined,
                    )
                  }
                >
                  {content}
                </button>
              )}
            </li>
          );
        }}
      />
      <Section
        title="スレッド"
        items={shown}
        initial={SECTION_INITIAL.threads}
        render={(groupId) => {
          const group = groups.get(groupId);
          if (group === undefined) return null;
          const title = group.primary.title || "新しいスレッド";
          return (
            <li key={groupId} className="flex flex-col gap-0.5">
              <button
                type="button"
                className="truncate rounded-md px-2 py-1 text-left font-medium text-sm hover:bg-sidebar-accent"
                onClick={() => onOpen(group.primary.id)}
              >
                {titled.has(groupId) ? (
                  <Highlighted text={title} query={query} />
                ) : (
                  title
                )}
              </button>
              {(hits.get(groupId) ?? []).slice(0, 5).map((hit) => {
                const chat = group.branches.find((c) => c.id === hit.chatId);
                const branch =
                  group.branches.length > 1 && chat !== undefined
                    ? `・${branchLabel(chat)}`
                    : "";
                return (
                  <button
                    key={hit.messageId}
                    type="button"
                    className="flex flex-col gap-0.5 rounded-md py-1 pr-2 pl-4 text-left hover:bg-sidebar-accent"
                    onClick={() => onOpen(hit.chatId, hit.messageId)}
                  >
                    <span className="text-[10px] text-muted-foreground">
                      {hit.role === "user" ? "あなた" : "回答"}
                      {branch}
                    </span>
                    <SnippetText snippet={hit.snippet} />
                  </button>
                );
              })}
            </li>
          );
        }}
      />
    </div>
  );
};
