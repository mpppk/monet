import { ExternalLink, Pin, Search, X } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import type { TaskLinkDto } from "../../router.ts";
import { filterRelatedLinks } from "../../task/filter-related-links.ts";
import { createRelatedLinkMatcher } from "../../task/related-link-patterns.ts";
import { useGitHubItemStatus } from "../lib/github-status.ts";
import type { ApiClient } from "../lib/orpc.ts";
import {
  type FocusOpenTab,
  useOpenChromeTabs,
} from "../lib/use-open-chrome-tabs.ts";
import { GitHubStatusGlyph } from "./github-status-icon.tsx";
import { Button } from "./ui/button.tsx";
import { HelpTooltip } from "./ui/help-tooltip.tsx";

export const RelatedLinkIcon = ({
  link,
  className,
}: {
  link: TaskLinkDto;
  className: string;
}) => {
  const githubStatus = useGitHubItemStatus(link.url);
  if (link.pinOrder !== null) {
    if (githubStatus === undefined) {
      return <Pin aria-hidden className={className} />;
    }
    return (
      <span className="inline-flex shrink-0 items-center gap-1">
        <Pin aria-hidden className={className} />
        <GitHubStatusGlyph
          status={githubStatus}
          variant="list"
          className={className}
        />
      </span>
    );
  }
  if (githubStatus !== undefined) {
    return (
      <GitHubStatusGlyph
        status={githubStatus}
        variant="list"
        className={className}
      />
    );
  }
  return <ExternalLink aria-hidden className={className} />;
};

export const INITIAL_RELATED_LINKS_LIMIT = 5;

/** ピン留め → 通常の順に並べたリンクと、URL パターンに一致して畳むリンクに分ける。 */
export const orderRelatedLinks = (
  links: readonly TaskLinkDto[],
  patterns: readonly string[],
): { ordered: TaskLinkDto[]; patternFolded: TaskLinkDto[] } => {
  const isFolded = createRelatedLinkMatcher(patterns);
  const pinned: TaskLinkDto[] = [];
  const normal: TaskLinkDto[] = [];
  const patternFolded: TaskLinkDto[] = [];
  for (const link of links) {
    if (link.pinOrder !== null) pinned.push(link);
    else (isFolded(link.url) ? patternFolded : normal).push(link);
  }
  pinned.sort((a, b) => (b.pinOrder ?? 0) - (a.pinOrder ?? 0));
  return { ordered: [...pinned, ...normal], patternFolded };
};

export const partitionRelatedLinks = (
  links: readonly TaskLinkDto[],
  patterns: readonly string[],
  limit = INITIAL_RELATED_LINKS_LIMIT,
): { visible: TaskLinkDto[]; folded: TaskLinkDto[] } => {
  const { ordered, patternFolded } = orderRelatedLinks(links, patterns);
  return {
    visible: ordered.slice(0, limit),
    folded: [...ordered.slice(limit), ...patternFolded],
  };
};

export { filterRelatedLinks };

export const RelatedLinksList = ({
  links,
  patterns,
  renderLink,
  api,
  heading,
  editingLinkId,
  visibleLimit,
}: {
  links: readonly TaskLinkDto[];
  patterns: readonly string[];
  api?: ApiClient;
  /** タスク概要で使う見出し。セッション詳細にも同じ検索を置く。 */
  heading?: ReactNode;
  /** 保存前の編集フォームを、検索条件変更によってアンマウントしない。 */
  editingLinkId?: string | undefined;
  /**
   * 表示する件数を親が決めるときに指定する（セッション詳細の「もっと見る」）。超えた分は
   * 「他N件」に含めず、URL パターンに一致したリンクだけを畳む。検索の対象は変わらない。
   */
  visibleLimit?: number | undefined;
  renderLink: (link: TaskLinkDto, focus: FocusOpenTab | undefined) => ReactNode;
}) => {
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const searchId = useId();
  const editing = editingLinkId !== undefined;
  const searching = searchOpen && query.trim() !== "";
  useEffect(() => {
    if (searchOpen) input.current?.focus();
  }, [searchOpen]);
  const close = () => {
    if (editing) return;
    setSearchOpen(false);
    setQuery("");
    toggle.current?.focus();
  };
  const focusFor = useOpenChromeTabs(api, links);
  const render = (link: TaskLinkDto) => renderLink(link, focusFor(link.url));
  const { ordered: unfolded, patternFolded } = orderRelatedLinks(
    links,
    patterns,
  );
  const ordered = [...unfolded, ...patternFolded];
  const { visible, folded } =
    visibleLimit === undefined
      ? partitionRelatedLinks(links, patterns)
      : { visible: unfolded.slice(0, visibleLimit), folded: patternFolded };
  const matched = searching ? filterRelatedLinks(ordered, query) : [];
  const matchedIds = new Set(matched.map((link) => link.id));
  // 表示名の自動更新などで一致しなくなっても、編集中の行は残す。
  const results = ordered.filter(
    (link) => matchedIds.has(link.id) || link.id === editingLinkId,
  );
  const retainedEditor = editing && searching && !matchedIds.has(editingLinkId);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 items-center gap-1.5">
        {heading ?? <span className="font-medium text-sm">関連リンク</span>}
        <Button
          ref={toggle}
          type="button"
          variant="ghost"
          size="icon"
          className="size-7"
          title={editing ? "リンクを編集しています" : "関連リンクを検索"}
          aria-label="関連リンクを検索"
          aria-expanded={searchOpen}
          aria-controls={searchOpen ? searchId : undefined}
          disabled={editing}
          onClick={() => {
            if (searchOpen) close();
            else setSearchOpen(true);
          }}
        >
          <Search aria-hidden className="size-4" />
        </Button>
      </div>
      {searchOpen && (
        <div id={searchId} className="flex min-w-0 flex-col gap-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <input
              ref={input}
              data-related-link-search-input=""
              type="search"
              className="min-w-0 flex-1 rounded-md border bg-background px-2 py-1.5 text-sm [&::-webkit-search-cancel-button]:hidden"
              aria-label="関連リンクの検索語"
              placeholder="表示名・URL・説明を検索"
              value={query}
              disabled={editing}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                // セッション詳細では Esc で検索欄だけを閉じる。
                if (event.key === "Escape" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  event.stopPropagation();
                  close();
                }
              }}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-7"
              title="検索をクリア"
              aria-label="関連リンクの検索をクリア"
              disabled={editing}
              onClick={close}
            >
              <X aria-hidden className="size-4" />
            </Button>
            <HelpTooltip label="関連リンクの検索">
              表示名・URL・説明を検索します。空白で区切るとすべての語に一致するリンクだけを表示します。
            </HelpTooltip>
          </div>
          {editing && (
            <p className="text-muted-foreground text-xs">
              関連リンクの編集中は検索条件を変更できません。
            </p>
          )}
          {searching && (
            <p role="status" className="text-muted-foreground text-xs">
              {matched.length}件 / {links.length}件
            </p>
          )}
          {retainedEditor && (
            <p className="text-muted-foreground text-xs">
              編集中のリンクを残しています。
            </p>
          )}
        </div>
      )}
      <ul aria-label="関連リンク" className="flex flex-col gap-1">
        {searching ? (
          results.length === 0 ? (
            <li className="text-muted-foreground text-sm">
              一致する関連リンクがありません。
            </li>
          ) : (
            results.map(render)
          )
        ) : (
          <>
            {visible.map(render)}
            {folded.length > 0 && (
              <li>
                <details
                  open={expanded}
                  onToggle={(event) => setExpanded(event.currentTarget.open)}
                >
                  <summary className="w-fit cursor-pointer rounded-sm px-2 py-1 text-muted-foreground text-sm hover:bg-accent">
                    他{folded.length}件
                  </summary>
                  <ul className="mt-1 flex flex-col gap-1">
                    {folded.map(render)}
                  </ul>
                </details>
              </li>
            )}
          </>
        )}
      </ul>
    </div>
  );
};
