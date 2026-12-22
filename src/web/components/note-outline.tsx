import { ChevronRight, Link2, ListTree } from "lucide-react";
import { type RefObject, useEffect, useId, useState } from "react";
import type { WikiPageDto } from "../../router.ts";
import { noteHeadings, wikiSectionHref } from "../../wiki/sections.ts";
import { cn } from "../lib/utils.ts";

/** アウトラインの 1 項目（本文の見出し）。 */
export type OutlineItem = { level: number; text: string };

const HEADINGS = "h1, h2, h3, h4, h5, h6";

/** 本文の見出しを上から順に取り出す（描画した本文から取るので、Markdown の解釈とずれない）。 */
export const headingsIn = (root: ParentNode): HTMLElement[] => [
  ...root.querySelectorAll<HTMLElement>(HEADINGS),
];

const itemOf = (heading: HTMLElement): OutlineItem => ({
  level: Number(heading.tagName.slice(1)),
  text: heading.textContent?.trim() ?? "",
});

/**
 * ノートのアウトライン（#353）。本文の Markdown の見出しを上から順に並べ、レベルに応じて字下げする。
 * 開いた直後は閉じておき、見出しが無いノートでは出さない。見出しを選ぶと、ノートを表示している
 * パネルの中で、その見出しの位置までスクロールする（同じ名前の見出しも、それぞれの位置に移る）。
 */
export const NoteOutline = ({
  body,
  text,
  page,
}: {
  /** 本文を描画している要素。 */
  body: RefObject<HTMLElement | null>;
  /** 本文の Markdown（変わったら見出しを取り直す）。 */
  text: string;
  page?: WikiPageDto;
}) => {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<OutlineItem[]>([]);
  const id = useId();
  // biome-ignore lint/correctness/useExhaustiveDependencies: 本文が変わったら取り直す
  useEffect(() => {
    const root = body.current;
    if (root === null) {
      setItems([]);
      return;
    }
    const collect = () => {
      const next = headingsIn(root).map(itemOf);
      setItems((current) =>
        JSON.stringify(current) === JSON.stringify(next) ? current : next,
      );
    };
    collect();
    // 用語のリンクなどで本文の描画があとから変わっても追う
    const observer = new MutationObserver(collect);
    observer.observe(root, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [body, text]);

  if (items.length === 0) return null;
  const minLevel = Math.min(...items.map((item) => item.level));
  const jump = (index: number) => {
    const target =
      body.current === null ? undefined : headingsIn(body.current)[index];
    target?.scrollIntoView({ block: "start", behavior: "smooth" });
  };
  return (
    <nav aria-label="アウトライン" className="text-sm" data-note-outline>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        className="flex items-center gap-1.5 rounded-md px-1 py-0.5 text-muted-foreground text-xs hover:bg-accent/60 hover:text-foreground"
        onClick={() => setOpen(!open)}
      >
        <ChevronRight
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 transition-transform",
            open && "rotate-90",
          )}
        />
        <ListTree aria-hidden className="size-3.5 shrink-0" />
        アウトライン（{items.length}）
      </button>
      <ol
        id={id}
        hidden={!open}
        className="mt-1 flex flex-col gap-0.5 border-l pl-2"
      >
        {items.map((item, index) => (
          <li
            // biome-ignore lint/suspicious/noArrayIndexKey: 同じ名前の見出しもあるので位置で見分ける
            key={index}
            style={{ paddingLeft: `${(item.level - minLevel) * 0.875}rem` }}
          >
            <div className="flex items-center gap-1">
              <button
                type="button"
                className="min-w-0 flex-1 truncate rounded px-1 py-0.5 text-left hover:bg-accent/60"
                title={item.text}
                onClick={() => jump(index)}
              >
                {item.text || "（見出し）"}
              </button>
              {page &&
                (() => {
                  const heading = noteHeadings(
                    page.body,
                    page.id,
                    page.sections ?? [],
                  )[index];
                  return (
                    heading && (
                      <button
                        type="button"
                        aria-label={`${heading.title}へのリンクをコピー（アウトライン）`}
                        title="セクションへのリンクをコピー"
                        className="rounded p-1 text-muted-foreground hover:bg-accent"
                        onClick={() => {
                          void navigator.clipboard
                            .writeText(
                              `[${heading.title}](${wikiSectionHref(page.id, heading.anchor)})`,
                            )
                            .catch(() => {});
                        }}
                      >
                        <Link2 className="size-3" aria-hidden />
                      </button>
                    )
                  );
                })()}
            </div>
          </li>
        ))}
      </ol>
    </nav>
  );
};
