import { Link2 } from "lucide-react";
import { type RefObject, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { WikiPageDto } from "../../router.ts";
import type { NoteBacklink } from "../../wiki/backlinks.tsx";
import {
  noteHeadings,
  renameSectionHeading,
  resolveSection,
  wikiSectionHref,
} from "../../wiki/sections.ts";
import {
  listenNoteSection,
  requestNoteSourceLink,
  takeNoteSection,
} from "../lib/note-section-navigation.ts";
import type { NoteReadScope } from "./note-backlinks.tsx";
import { headingsIn } from "./note-outline.tsx";
import { Button } from "./ui/button.tsx";

export const NoteSectionControls = ({
  page,
  body,
  scope,
  onUpdated,
  onOpen,
}: {
  page: WikiPageDto;
  body: RefObject<HTMLDivElement | null>;
  scope?: NoteReadScope | undefined;
  onUpdated?: ((page: WikiPageDto) => void) | undefined;
  onOpen?: ((source: NoteBacklink) => void) | undefined;
}) => {
  const [selected, setSelected] = useState<string>();
  const [expanded, setExpanded] = useState(false);
  const [title, setTitle] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [hovered, setHovered] = useState<{
    index: number;
    left: number;
    top: number;
    document: Document;
  }>();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const keep = () => {
    if (timer.current !== undefined) {
      clearTimeout(timer.current);
      timer.current = undefined;
    }
  };
  const leave = () => {
    keep();
    timer.current = setTimeout(() => setHovered(undefined), 220);
  };
  const key = JSON.stringify([
    page.id,
    scope?.taskId,
    scope?.sourceChatId,
    scope?.environmentWiki,
  ]);
  const [refState, setRefs] = useState<{ key: string; rows: NoteBacklink[] }>();
  const refs = refState?.key === key ? refState.rows : [];
  const sections = noteHeadings(page.body, page.id, page.sections ?? []);
  const active = sections.find((h) => h.id === selected);
  const pageRef = useRef(page);
  pageRef.current = page;
  const handled = useRef(0);
  const contents = useRef(sections);
  contents.current = sections;
  // biome-ignore lint/correctness/useExhaustiveDependencies: 表示ノートと本文変更で見出しを付け直す。
  useEffect(() => {
    setSelected(undefined);
    setError("");
    setMessage("");
    const navigate = () => {
      const value = pageRef.current;
      const request = takeNoteSection([
        value.id,
        ...(value.redirectedPageIds ?? []),
      ]);
      if (!request || request.serial === handled.current) return;
      handled.current = request.serial;
      if (request.sourceLink !== undefined) {
        const link = request.sourceLink;
        const owner = body.current?.ownerDocument.defaultView;
        owner?.requestAnimationFrame(() => {
          const all = Array.from(
            body.current?.querySelectorAll<HTMLElement>(
              "a[data-wiki-page][data-wiki-section]",
            ) ?? [],
          );
          const node = all.filter(
            (n) =>
              n.dataset.wikiPage === link.pageId &&
              n.dataset.wikiSection === link.anchor,
          )[link.index];
          if (!node) {
            setMessage("参照元のリンクが見つかりません。");
            return;
          }
          node.scrollIntoView({ block: "center", behavior: "smooth" });
          node.dataset.sectionHighlighted = "";
          owner.setTimeout(() => {
            delete node.dataset.sectionHighlighted;
          }, 1800);
        });
        return;
      }
      const targetAnchor =
        request.pageId === value.id
          ? request.anchor
          : value.redirectedSections?.find(
              (r) => r.pageId === request.pageId && r.anchor === request.anchor,
            )?.targetAnchor;
      const target =
        targetAnchor === undefined
          ? undefined
          : resolveSection(contents.current, targetAnchor);
      if (!target) {
        setMessage("リンク先のセクションが見つかりません。");
        return;
      }
      // 本文とアウトラインが描画された次のフレームに、対象ペインだけスクロールする。
      const index = contents.current.findIndex((h) => h.id === target.id);
      const owner = body.current?.ownerDocument.defaultView;
      owner?.requestAnimationFrame(() => {
        const node =
          body.current === null ? undefined : headingsIn(body.current)[index];
        if (!node) {
          setMessage("リンク先のセクションが見つかりません。");
          return;
        }
        node.scrollIntoView({ block: "start", behavior: "smooth" });
        node.dataset.sectionHighlighted = "";
        owner.setTimeout(() => {
          delete node.dataset.sectionHighlighted;
        }, 1800);
      });
    };
    const unsubscribe = listenNoteSection(navigate);
    navigate();
    return unsubscribe;
  }, [page.id, page.body, body]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: API・表示範囲が変われば参照索引を取得し直す。
  useEffect(() => {
    if (!scope) return;
    let active = true;
    const load = () =>
      scope.api.wiki
        .backlinks({
          pageId: page.id,
          taskId: scope.taskId,
          sourceChatId: scope.sourceChatId,
          environmentWiki: scope.environmentWiki,
        })
        .then(
          (rows) => {
            if (active) setRefs({ key, rows });
          },
          () => {
            if (active) setRefs({ key, rows: [] });
          },
        );
    void load();
    const timer = setInterval(() => void load(), 10000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [
    key,
    scope?.api,
    scope?.taskId,
    scope?.sourceChatId,
    scope?.environmentWiki,
    page.id,
    page.updatedAt,
  ]);
  const copy = async (anchor: string, title: string) => {
    try {
      await navigator.clipboard.writeText(
        `[${title.replace(/([\\[\]])/g, "\\$1")}](${wikiSectionHref(page.id, anchor)})`,
      );
      setMessage("セクションへのリンクをコピーしました。");
    } catch {
      setError("リンクをコピーできませんでした。");
    }
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: 本文変更時に見出しへフォーカス導線を設定し直す。
  useEffect(() => {
    const root = body.current,
      owner = root?.ownerDocument.defaultView;
    if (!root || !owner) return;
    const headings = () => headingsIn(root);
    const install = () => {
      for (const node of headings()) node.tabIndex = 0;
    };
    install();
    const observer = new MutationObserver(install);
    observer.observe(root, { childList: true, subtree: true });
    const show = (event: Event) => {
      const target = event.target;
      if (!(target instanceof owner.Element)) return;
      const node = target.closest("h1,h2,h3,h4,h5,h6");
      if (!node || !root.contains(node)) return;
      const index = headings().findIndex((h) => h === node);
      if (index < 0) return;
      const rect = node.getBoundingClientRect();
      keep();
      setHovered({
        index,
        left: Math.max(0, Math.min(rect.right - 27, owner.innerWidth - 28)),
        top: Math.max(0, rect.top),
        document: root.ownerDocument,
      });
    };
    const hide = () => leave();
    const keydown = (event: KeyboardEvent) => {
      if (
        event.key !== "Enter" ||
        event.isComposing ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        !(event.target instanceof owner.HTMLElement)
      )
        return;
      const index = headings().findIndex((h) => h === event.target);
      const h = contents.current[index];
      if (h) {
        event.preventDefault();
        void copy(h.anchor, h.title);
      }
    };
    root.addEventListener("mouseover", show);
    root.addEventListener("focusin", show);
    root.addEventListener("mouseleave", hide);
    root.addEventListener("focusout", hide);
    root.addEventListener("keydown", keydown);
    owner.addEventListener("scroll", hide, true);
    return () => {
      observer.disconnect();
      keep();
      setHovered(undefined);
      root.removeEventListener("mouseover", show);
      root.removeEventListener("focusin", show);
      root.removeEventListener("mouseleave", hide);
      root.removeEventListener("focusout", hide);
      root.removeEventListener("keydown", keydown);
      owner.removeEventListener("scroll", hide, true);
    };
  }, [body, page.id, page.body]);
  const rename = async () => {
    if (!active || !scope || !title.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      const body = renameSectionHeading(page.body, active, title);
      const next = await scope.api.wiki.update({
        id: page.id,
        title: page.title,
        aliases: page.aliases,
        body,
        expectedUpdatedAt: new Date(page.updatedAt).getTime(),
      });
      onUpdated?.(next);
      setSelected(undefined);
      setMessage("見出しを変更しました。");
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "ノートを保存できませんでした。",
      );
    } finally {
      setBusy(false);
    }
  };
  const unresolved = refs.flatMap((row) =>
    (row.unresolvedSections ?? []).map((ref) => ({ row, ref })),
  );
  if (!sections.length && !message && !unresolved.length) return null;
  return (
    <section aria-label="セクション" className="space-y-1 text-sm">
      {hovered &&
        sections[hovered.index] &&
        createPortal(
          <button
            type="button"
            aria-label={`${sections[hovered.index]?.title}へのリンクをコピー（見出し）`}
            title="セクションへのリンクをコピー"
            className="fixed z-50 rounded border bg-background p-1.5 text-muted-foreground shadow-sm hover:bg-accent focus-visible:outline-ring"
            style={{ left: hovered.left, top: hovered.top }}
            onMouseEnter={keep}
            onMouseLeave={leave}
            onFocus={keep}
            onBlur={leave}
            onClick={() => {
              const h = sections[hovered.index];
              if (h) void copy(h.anchor, h.title);
            }}
          >
            <Link2 className="size-3.5" aria-hidden />
          </button>,
          hovered.document.body,
        )}
      {sections.length > 0 && (
        <button
          type="button"
          aria-expanded={expanded}
          className="text-muted-foreground text-xs"
          onClick={() => setExpanded(!expanded)}
        >
          セクションのリンク・参照（{sections.length}）
        </button>
      )}
      {expanded &&
        sections.map((h, i) => {
          const sources = refs.flatMap((row) => {
            const target = row.sections?.find((x) => x.anchor === h.anchor);
            return target ? [{ row, target }] : [];
          });
          const count = sources.reduce((sum, r) => sum + r.target.count, 0);
          return (
            <div key={h.id} className="rounded border px-2 py-1">
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  className="min-w-0 flex-1 truncate text-left"
                  onClick={() => {
                    if (body.current)
                      headingsIn(body.current)[i]?.scrollIntoView({
                        block: "start",
                        behavior: "smooth",
                      });
                  }}
                >
                  {h.title}
                </button>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`${h.title}へのリンクをコピー`}
                  onClick={() => void copy(h.anchor, h.title)}
                >
                  リンクをコピー
                </Button>
                {scope && onUpdated && (
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`${h.title}の名前を変更`}
                    onClick={() => {
                      setSelected(h.id);
                      setTitle(h.title);
                    }}
                  >
                    名前を変更
                  </Button>
                )}
                <span className="text-muted-foreground text-xs">
                  {count} 件の参照
                </span>
              </div>
              {selected === h.id && (
                <form
                  className="flex items-center gap-1"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void rename();
                  }}
                >
                  <input
                    aria-label="新しい見出し名"
                    className="min-w-0 flex-1 rounded border bg-background px-1"
                    value={title}
                    onChange={(event) => setTitle(event.target.value)}
                  />
                  <Button
                    size="sm"
                    type="submit"
                    disabled={busy || !title.trim()}
                  >
                    変更
                  </Button>
                  <Button
                    size="sm"
                    type="button"
                    variant="ghost"
                    onClick={() => setSelected(undefined)}
                  >
                    キャンセル
                  </Button>
                </form>
              )}
              {sources.length > 0 && (
                <details>
                  <summary className="cursor-pointer text-muted-foreground text-xs">
                    参照元
                  </summary>
                  {sources.map(({ row, target }) => (
                    <div key={row.pageId} className="pl-2">
                      <button
                        type="button"
                        disabled={!onOpen}
                        className="text-primary underline"
                        onClick={() => onOpen?.(row)}
                      >
                        {row.title}（{target.count}）
                      </button>
                      {target.excerpts.map((e) => (
                        <button
                          type="button"
                          disabled={!onOpen}
                          key={JSON.stringify(e)}
                          className="block text-left text-muted-foreground text-xs"
                          onClick={() => {
                            if (e.sourceLink)
                              requestNoteSourceLink(row.pageId, e.sourceLink);
                            onOpen?.(row);
                          }}
                        >
                          {e.before}
                          <mark>{e.text}</mark>
                          {e.after}
                        </button>
                      ))}
                    </div>
                  ))}
                </details>
              )}
            </div>
          );
        })}
      {unresolved.length > 0 && (
        <details className="rounded border px-2 py-1 text-xs text-muted-foreground">
          <summary className="cursor-pointer text-destructive">
            リンク先の見出しが見つからない参照（
            {unresolved.reduce((sum, x) => sum + x.ref.count, 0)}件）
          </summary>
          <p>
            見出しの削除や曖昧な編集により自動更新しなかった参照です。参照元を開き、適切なセクションのリンクをコピーして修正できます。
          </p>
          {unresolved.map(({ row, ref }) => (
            <div key={JSON.stringify([row.pageId, ref.anchor])}>
              <button
                type="button"
                disabled={!onOpen}
                className="text-primary underline"
                onClick={() => {
                  const first = ref.excerpts[0]?.sourceLink;
                  if (first) requestNoteSourceLink(row.pageId, first);
                  onOpen?.(row);
                }}
              >
                {row.title} #{ref.anchor}（{ref.count}）
              </button>
            </div>
          ))}
        </details>
      )}
      {message && (
        <p role="status" className="text-muted-foreground text-xs">
          {message}
        </p>
      )}
      {error && (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      )}
    </section>
  );
};
