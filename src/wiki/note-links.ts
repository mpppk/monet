import type { WikiScope } from "../db/schema.ts";
import type { TermEntry } from "./term-matcher.ts";

type NoteLinkPage = {
  id: string;
  wikiId: string;
  scope: WikiScope;
  title: string;
  aliases: string[];
  redirectedPageIds?: string[];
};

/** 公開範囲を解決済みの一覧の順序をそのまま用語リンクの優先順にする。 */
export const noteTermEntries = (
  pages: readonly NoteLinkPage[],
  excludePageId: string,
): TermEntry[] =>
  pages
    .filter((page) => page.id !== excludePageId)
    .map((page) => ({ pageId: page.id, names: [page.title, ...page.aliases] }));

/**
 * ノートの明示リンクは、閲覧者が参照できる一覧のうち、
 * 同じ Wiki・タスク限定ノート・タスク限定ノートから参照する Wiki を対象とする。
 * 対象一覧自体の認可は呼び出し側で行う。
 */
export const canCiteNote = (
  source: Pick<NoteLinkPage, "wikiId" | "scope">,
  page: Pick<NoteLinkPage, "wikiId" | "scope">,
): boolean =>
  page.wikiId === source.wikiId ||
  page.scope === "task" ||
  (source.scope === "task" && page.scope === "wiki");

export const noteCitationPageIds = (
  source: Pick<NoteLinkPage, "wikiId" | "scope">,
  pages: readonly NoteLinkPage[],
): Set<string> =>
  new Set(
    pages
      .filter((page) => canCiteNote(source, page))
      .flatMap((page) => [page.id, ...(page.redirectedPageIds ?? [])]),
  );
