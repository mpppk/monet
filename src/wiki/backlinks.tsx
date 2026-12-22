import { cjk } from "@streamdown/cjk";
import { math } from "@streamdown/math";
import type { Root, RootContent, Text } from "hast";
import { renderToStaticMarkup } from "react-dom/server";
import remarkBreaks from "remark-breaks";
import {
  defaultRehypePlugins,
  defaultRemarkPlugins,
  Streamdown,
} from "streamdown";
import type { WikiScope } from "../db/schema.ts";
import {
  isSkippedProseElement,
  transformProse,
} from "../web/lib/rehype-prose.ts";
import { linkNoteCitations, pageIdFromHref } from "./citations.ts";
import { canCiteNote, noteTermEntries } from "./note-links.ts";
import {
  noteHeadings,
  resolveSection,
  type SectionState,
  sectionLinks,
} from "./sections.ts";
import { createTermMatcher } from "./term-matcher.ts";

export type BacklinkPage = {
  id: string;
  wikiId: string;
  scope: WikiScope;
  title: string;
  aliases: string[];
  redirectedPageIds?: string[];
  body: string;
  sections?: SectionState[];
  redirectedSections?: {
    pageId: string;
    anchor: string;
    targetAnchor: string;
  }[];
};

export type BacklinkExcerpt = {
  before: string;
  text: string;
  after: string;
  sourceLink?: { pageId: string; anchor: string; index: number };
};

export type NoteBacklink = {
  pageId: string;
  title: string;
  scope: WikiScope;
  count: number;
  excerpts: BacklinkExcerpt[];
  sections?: { anchor: string; count: number; excerpts: BacklinkExcerpt[] }[];
  unresolvedSections?: {
    anchor: string;
    count: number;
    excerpts: BacklinkExcerpt[];
  }[];
};

type Segment = {
  start: number;
  end: number;
  pageId?: string;
};
type ParsedBlock = { text: string; segments: Segment[] };

const MAX_CONTEXT = 48;
const MAX_MATCH = 160;
const MAX_EXCERPTS = 20;
const clean = (text: string) => text.replace(/\s+/g, " ");
const excerptOf = (
  source: string,
  start: number,
  end: number,
): BacklinkExcerpt => ({
  before: `${start > MAX_CONTEXT ? "…" : ""}${clean(source.slice(Math.max(0, start - MAX_CONTEXT), start))}`,
  text: `${clean(source.slice(start, Math.min(end, start + MAX_MATCH)))}${end - start > MAX_MATCH ? "…" : ""}`,
  after: `${clean(source.slice(end, end + MAX_CONTEXT))}${end + MAX_CONTEXT < source.length ? "…" : ""}`,
});

/**
 * Streamdown の実際の Markdown パーサ・安全化の後の木を解析する。
 * 用語リンクと同じ transformProse が選ぶテキストと、明示リンクを別々に保存する。
 * レンダリングを必要としないので、取得後は子要素を除いて HTML の生成を抑える。
 */
const parseBlocks = (body: string): ParsedBlock[] => {
  const blocks: ParsedBlock[] = [];
  // 不明・範囲外の ID の引用ラベルを用語として重複計上しないよう、先にすべての
  // 明示的引用をリンク形にする。実際に数える ID は後で認可済み一覧で絞る。
  const collect = () => (tree: Root) => {
    const prose = new Set<Text>();
    transformProse(tree, (node) => {
      prose.add(node);
      return undefined;
    });
    // 明示リンクでもコードや数式内のタグは対象外。transformProse と同じ除外規則を使う。
    const linkNodes = new Set<RootContent>();
    const collectLinks = (node: Root | RootContent) => {
      if (node.type === "element" && node.tagName === "a") {
        linkNodes.add(node);
        return;
      }
      if (node.type === "element" && isSkippedProseElement(node)) return;
      if (node.type === "root" || node.type === "element") {
        for (const child of node.children) collectLinks(child);
      }
    };
    collectLinks(tree);
    let text = "";
    const segments: Segment[] = [];
    const visit = (node: Root | RootContent) => {
      if (node.type === "text") {
        const start = text.length;
        text += node.value;
        if (prose.has(node)) segments.push({ start, end: text.length });
        return;
      }
      if (node.type !== "root" && node.type !== "element") return;
      const start = text.length;
      for (const child of node.children) visit(child);
      if (node.type === "element" && linkNodes.has(node)) {
        const href = node.properties.href;
        try {
          const pageId =
            typeof href === "string" ? pageIdFromHref(href) : undefined;
          if (pageId !== undefined)
            segments.push({ start, end: text.length, pageId });
        } catch {
          // 壊れた URL エンコードのリンクは有効な参照ではない。
        }
      }
    };
    visit(tree);
    if (segments.length)
      blocks.push({
        text,
        segments: segments.sort((a, b) => a.start - b.start),
      });
    tree.children = [];
  };
  renderToStaticMarkup(
    <Streamdown
      plugins={{ math, cjk }}
      remarkPlugins={[...Object.values(defaultRemarkPlugins), remarkBreaks]}
      rehypePlugins={[...Object.values(defaultRehypePlugins), collect]}
    >
      {linkNoteCitations(body)}
    </Streamdown>,
  );
  return blocks;
};

/** parseBlocks の解析は本文だけで決まるため、名前の変更時も再利用できる。 */
const parsed = new Map<string, { blocks: ParsedBlock[]; size: number }>();
let parsedSize = 0;
const MAX_CACHE_CHARS = 4_000_000;
const blocksFor = (body: string) => {
  const previous = parsed.get(body);
  if (previous !== undefined) {
    parsed.delete(body);
    parsed.set(body, previous);
    return previous.blocks;
  }
  const blocks = parseBlocks(body);
  // 大きなノートや大量の版を無制限に保持しない。
  const size =
    body.length +
    blocks.reduce(
      (sum, block) => sum + block.text.length + block.segments.length * 32,
      0,
    );
  if (size < 200_000) {
    while (parsed.size >= 1000 || parsedSize + size > MAX_CACHE_CHARS) {
      const first = parsed.keys().next().value;
      if (first === undefined) break;
      parsedSize -= parsed.get(first)?.size ?? 0;
      parsed.delete(first);
    }
    parsed.set(body, { blocks, size });
    parsedSize += size;
  }
  return blocks;
};

/** ソースごとの実際の用語リンクの照合範囲を与え、対象へのリンクだけを集める。 */
export const noteBacklinks = (
  targetId: string,
  sources: readonly BacklinkPage[],
  pagesForSource: (source: BacklinkPage) => readonly BacklinkPage[],
): NoteBacklink[] => {
  const results: NoteBacklink[] = [];
  const matchers = new Map<
    readonly BacklinkPage[],
    {
      match: ReturnType<typeof createTermMatcher>;
      target: BacklinkPage | undefined;
    }
  >();
  for (const source of sources) {
    if (source.id === targetId || source.body.trim() === "") continue;
    const pages = pagesForSource(source);
    let matcher = matchers.get(pages);
    if (matcher === undefined) {
      matcher = {
        match: createTermMatcher(noteTermEntries(pages, "")),
        target: pages.find((page) => page.id === targetId),
      };
      matchers.set(pages, matcher);
    }
    if (matcher.target === undefined) continue;
    const allowed = canCiteNote(source, matcher.target);
    let count = 0;
    const excerpts: BacklinkExcerpt[] = [];
    const add = (block: ParsedBlock, start: number, end: number) => {
      count++;
      if (excerpts.length < MAX_EXCERPTS)
        excerpts.push(excerptOf(block.text, start, end));
    };
    for (const block of blocksFor(source.body)) {
      for (const segment of block.segments) {
        if (segment.pageId !== undefined) {
          if (
            (segment.pageId === targetId ||
              matcher.target.redirectedPageIds?.includes(segment.pageId)) &&
            allowed
          ) {
            add(block, segment.start, segment.end);
          }
          continue;
        }
        for (const term of matcher.match(
          block.text.slice(segment.start, segment.end),
          source.id,
        )) {
          if (term.pageId === targetId)
            add(block, segment.start + term.start, segment.start + term.end);
        }
      }
    }
    const bySection = new Map<
      string,
      { anchor: string; count: number; excerpts: BacklinkExcerpt[] }
    >();
    const unresolved = new Map<
      string,
      { anchor: string; count: number; excerpts: BacklinkExcerpt[] }
    >();
    if (allowed) {
      const headings = noteHeadings(
        matcher.target.body,
        matcher.target.id,
        matcher.target.sections ?? [],
      );
      const indexes = new Map<string, number>();
      for (const link of sectionLinks(source.body)) {
        if (link.pageId === undefined) continue;
        const key = JSON.stringify([link.pageId, link.anchor]);
        const index = indexes.get(key) ?? 0;
        indexes.set(key, index + 1);
        const anchor =
          link.pageId === targetId
            ? link.anchor
            : matcher.target.redirectedSections?.find(
                (r) => r.pageId === link.pageId && r.anchor === link.anchor,
              )?.targetAnchor;
        if (
          link.pageId !== targetId &&
          !matcher.target.redirectedPageIds?.includes(link.pageId)
        )
          continue;
        const target =
          anchor === undefined ? undefined : resolveSection(headings, anchor);
        const map = target ? bySection : unresolved;
        const keyAnchor = target?.anchor ?? link.anchor;
        const entry = map.get(keyAnchor) ?? {
          anchor: keyAnchor,
          count: 0,
          excerpts: [],
        };
        entry.count++;
        if (entry.excerpts.length < MAX_EXCERPTS)
          entry.excerpts.push({
            ...excerptOf(source.body, link.start, link.end),
            sourceLink: { pageId: link.pageId, anchor: link.anchor, index },
          });
        map.set(keyAnchor, entry);
      }
    }
    if (count > 0 || bySection.size > 0 || unresolved.size > 0)
      results.push({
        pageId: source.id,
        title: source.title,
        scope: source.scope,
        count,
        excerpts,
        ...(bySection.size ? { sections: [...bySection.values()] } : {}),
        ...(unresolved.size
          ? { unresolvedSections: [...unresolved.values()] }
          : {}),
      });
  }
  return results;
};
