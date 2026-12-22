/**
 * 回答本文の Wiki 引用（`[タイトル](wiki:ページID)`）を扱う。
 * リンクにするのは、そのターンで参照資料として渡したページだけ。
 */
import { WIKI_LINK_PREFIX } from "./reference.ts";
import { markdownLinks } from "./sections.ts";

/** 画面内リンクにした引用の href（Markdown のリンク安全化で消されない、ページ内のフラグメント）。 */
export const WIKI_HREF_PREFIX = "#wiki-";

export const WIKI_LINK = /\[([^\]\n]+)\]\(\s*wiki:([^)\s]+)\s*\)/g;

/** 引用されたページ ID のうち、渡したページに含まれるもの（重複なし、出てきた順）。 */
export const citedPageIds = (
  text: string,
  allowed: ReadonlySet<string>,
): string[] => [
  ...new Set(
    [...text.matchAll(WIKI_LINK)]
      .map((match) => (match[2] ?? "").split("#")[0] ?? "")
      .filter((id) => allowed.has(id)),
  ),
];

/**
 * 引用を画面内リンクに書き換える。渡していないページ ID の引用はリンクにせず、文字だけ残す。
 */
export const linkWikiCitations = (
  text: string,
  allowed: ReadonlySet<string>,
): string =>
  text.includes(WIKI_LINK_PREFIX)
    ? text.replace(WIKI_LINK, (_, label: string, id: string) =>
        allowed.has(id.split("#")[0] ?? "")
          ? `[${label}](${WIKI_HREF_PREFIX}${encodeURIComponent(id)})`
          : label,
      )
    : text;

/** ノート本文では明示リンクのラベルを用語リンクとして再解釈しない。
 * 閲覧範囲外・削除済みの ID は、描画時に通常のラベルとして扱う。
 */
export const linkNoteCitations = (text: string): string => {
  if (!text.includes(WIKI_LINK_PREFIX)) return text;
  let result = text;
  for (const link of markdownLinks(text).toReversed()) {
    if (!link.url.startsWith(WIKI_LINK_PREFIX)) continue;
    const id = link.url.slice(WIKI_LINK_PREFIX.length);
    result =
      result.slice(0, link.start) +
      `[${link.rawLabel}](${WIKI_HREF_PREFIX}${encodeURIComponent(id)}${link.tail})` +
      result.slice(link.end);
  }
  return result;
};

/**
 * 画面内リンクの href からページ ID を取り出す。
 * Markdown の安全化でフラグメントに `user-content-` が付く（`#user-content-wiki-<id>`）ので、それも受け付ける。
 */
export const pageIdFromHref = (
  href: string | undefined,
): string | undefined => {
  const match = /^#(?:user-content-)?wiki-(.+)$/.exec(href ?? "");
  try {
    return match?.[1] === undefined
      ? undefined
      : decodeURIComponent(match[1]).split("#")[0];
  } catch {
    return undefined;
  }
};

/** セクション付きの画面内 Wiki リンクからフラグメントを読む。 */
export const sectionFromHref = (
  href: string | undefined,
): string | undefined => {
  const match = /^#(?:user-content-)?wiki-(.+)$/.exec(href ?? "");
  if (!match?.[1]) return undefined;
  try {
    const [, ...fragment] = decodeURIComponent(match[1]).split("#");
    return fragment.length === 0
      ? undefined
      : decodeURIComponent(fragment.join("#"));
  } catch {
    return undefined;
  }
};
