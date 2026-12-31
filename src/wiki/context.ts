import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import type { DatabaseError } from "../db/chat-repository.ts";
import type { WikiPageRow } from "../db/schema.ts";
import {
  activeWikiIdsOf,
  TaskNotFoundError,
  type TaskRepository,
  taskWikiModeOf,
  wikiIdOf,
} from "../db/task-repository.ts";
import {
  type ScopedWikiPage,
  WikiPageNotFoundError,
  type WikiRepository,
} from "../db/wiki-repository.ts";
import { MAX_RELEVANT_PAGES, selectRelevantPages } from "./match.ts";
import { buildReferenceText, type ReferencePage } from "./reference.ts";
import {
  type WikiReferenceSnapshot,
  wikiReferenceSnapshot,
} from "./reference-snapshot.ts";

import { normalizeTerm } from "./terms.ts";

/** 1 ターン分の参照資料と、渡したページ（回答の metadata に残し、引用をリンクにする）。 */
export type WikiContext = {
  text: string;
  /** 明示的に開いたページが属する Wiki。 */
  wikiId?: string;
  /** 未所属スレッドのスレッド限定ノートを参照するときは null（#407）。 */
  taskId: string | null;
  pages: { id: string; title: string }[];
  reference?: WikiReferenceSnapshot;
  excerpted?: boolean;
};

/** 参照資料の取得対象（#407）。文字列は後方互換のため taskId として扱う。 */
export type WikiContextTarget =
  | string
  | {
      groupId: string;
      taskId: string | null;
      environmentWikiId?: string | null | undefined;
    };

export type WikiContextBuilder = (
  target: WikiContextTarget,
  question: string,
  /**
   * 必ず参照資料に入れるノート（質問に引用したノート。#556）。会話から参照できる範囲
   * （スレッド限定・タスク限定・利用中の Wiki）にあるものだけを、ほかのノートより先に入れる。
   */
  pinnedPageIds?: readonly string[],
) => WikiContext | undefined;

type CandidatePage = WikiPageRow & {
  redirectedPageIds?: string[];
  scope?: ScopedWikiPage["scope"] | undefined;
  sourceLabel?: string | undefined;
};

/**
 * 同名のノート（タイトルの正規化一致）があるときは先の要素（範囲が狭いノート）を優先する。
 * ただし、環境の Wiki とタスク限定 Wiki を併用しているときは、それぞれの同名ノートを別々に見分けられるよう両方残す（#550）。
 */
const dedupeByPriority = (
  pages: readonly CandidatePage[],
  dualWiki: boolean,
): CandidatePage[] => {
  const seenNonWiki = new Set<string>();
  const seenByWiki = new Set<string>();
  const unique: CandidatePage[] = [];
  for (const page of pages) {
    const titleKey = normalizeTerm(page.title);
    const isWikiScope = page.scope === undefined || page.scope === "wiki";
    if (!isWikiScope) {
      if (seenNonWiki.has(titleKey)) continue;
      seenNonWiki.add(titleKey);
      unique.push(page);
      continue;
    }
    if (seenNonWiki.has(titleKey)) continue;
    const wikiKey = dualWiki ? `${page.wikiId}:${titleKey}` : titleKey;
    if (seenByWiki.has(wikiKey)) continue;
    seenByWiki.add(wikiKey);
    unique.push(page);
  }
  return unique;
};

/**
 * 質問に関係するノート（スレッド限定・タスク限定・利用中の Wiki）を選び、参照資料にする（#407、#550）。
 * 関係するページが無いとき、読み込みに失敗したときは undefined（通常どおり生成する）。
 */
export const createWikiContextBuilder =
  (
    wiki: Pick<WikiRepository, "listPages"> &
      Partial<Pick<WikiRepository, "listAccessiblePages">>,
    tasks: Pick<TaskRepository, "getTask">,
    onError: (error: unknown) => void = (error) =>
      console.warn("Wiki の参照資料を作れませんでした:", error),
  ): WikiContextBuilder =>
  (target, question, pinnedPageIds = []) => {
    try {
      const groupId = typeof target === "string" ? undefined : target.groupId;
      const taskId = typeof target === "string" ? target : target.taskId;
      let activeWikiIds: string[] = [];
      let dualWiki = false;
      let taskPrivateWikiId: string | null = null;
      let environmentWikiId: string | null = null;
      if (taskId !== null) {
        const task = tasks.getTask(taskId);
        if (Result.isFailure(task)) {
          onError(task.error);
          return undefined;
        }
        activeWikiIds = activeWikiIdsOf(task.value);
        dualWiki =
          taskWikiModeOf(task.value) === "both" && activeWikiIds.length > 1;
        taskPrivateWikiId = task.value.taskWikiId;
        environmentWikiId = task.value.wikiId;
      } else if (
        typeof target !== "string" &&
        target.environmentWikiId != null
      ) {
        activeWikiIds = [target.environmentWikiId];
      }
      let pagesResult: Result.Result<CandidatePage[], DatabaseError>;
      if (groupId !== undefined && wiki.listAccessiblePages !== undefined) {
        pagesResult = wiki.listAccessiblePages({
          groupId,
          taskId,
          activeWikiId: activeWikiIds[0] ?? null,
          activeWikiIds,
        });
      } else {
        if (activeWikiIds.length === 0) return undefined;
        const collected: CandidatePage[] = [];
        for (const wikiId of activeWikiIds) {
          const listed = wiki.listPages(wikiId);
          if (Result.isFailure(listed)) {
            onError(listed.error);
            return undefined;
          }
          collected.push(...listed.value);
        }
        pagesResult = Result.succeed(collected);
      }
      if (Result.isFailure(pagesResult)) {
        onError(pagesResult.error);
        return undefined;
      }
      const labeled: CandidatePage[] = dualWiki
        ? pagesResult.value.map((page) => {
            if (page.scope !== undefined && page.scope !== "wiki") return page;
            const sourceLabel =
              page.wikiId === taskPrivateWikiId
                ? "タスク限定 Wiki"
                : page.wikiId === environmentWikiId
                  ? "環境の Wiki"
                  : undefined;
            return sourceLabel === undefined ? page : { ...page, sourceLabel };
          })
        : pagesResult.value;
      const pinned = [
        ...new Map(
          [...new Set(pinnedPageIds)].flatMap((id) => {
            const page = labeled.find(
              (row) => row.id === id || row.redirectedPageIds?.includes(id),
            );
            return page === undefined ? [] : [[page.id, page] as const];
          }),
        ).values(),
      ];
      const pinnedIds = new Set(pinned.map((page) => page.id));
      const pinnedTitles = new Set(
        pinned.map((page) => normalizeTerm(page.title)),
      );
      const pinnedByWiki = new Set(
        pinned.map((page) => `${page.wikiId}:${normalizeTerm(page.title)}`),
      );
      const candidates = dedupeByPriority(
        labeled.filter((page) => {
          if (pinnedIds.has(page.id)) return false;
          const titleKey = normalizeTerm(page.title);
          if (dualWiki && (page.scope === undefined || page.scope === "wiki")) {
            return !pinnedByWiki.has(`${page.wikiId}:${titleKey}`);
          }
          return !pinnedTitles.has(titleKey);
        }),
        dualWiki,
      );
      if (candidates.length === 0 && pinned.length === 0) return undefined;
      const selected: ReferencePage[] = [
        ...pinned,
        ...selectRelevantPages(candidates, question).slice(
          0,
          Math.max(0, MAX_RELEVANT_PAGES - pinned.length),
        ),
      ];
      // 会話では各 AI に CITATION_INSTRUCTIONS を別途渡す。
      const reference = buildReferenceText(selected, undefined, "system");
      return reference === undefined
        ? undefined
        : {
            text: reference.text,
            taskId,
            pages: reference.pages.map(({ id, title }) => ({ id, title })),
            reference: wikiReferenceSnapshot(reference, false),
          };
    } catch (error) {
      onError(error);
      return undefined;
    }
  };

export class WikiPageUnavailableError extends ErrorFactory({
  name: "WikiPageUnavailableError",
  message:
    "このノートを参照できません。削除されたか、このタスクの Wiki に属していません。",
}) {}

export type WikiPageReader = (
  taskId: string,
  pageId: string,
  scope?: "task" | "environment" | "page",
) => Result.Result<WikiPageRow, DatabaseError | WikiPageUnavailableError>;

/**
 * 明示的な参照は、送信時点でページがタスクの利用する Wiki か、そのタスクのタスク限定ノート（#442）に
 * 属するときだけ許可する。タスク限定ノートは、タスクが Wiki を使っていなくても読める。
 */
export const createWikiPageReader =
  (
    wiki: Pick<WikiRepository, "getPage" | "findTaskScopeWiki">,
    tasks: Pick<TaskRepository, "getTask">,
  ): WikiPageReader =>
  (taskId, pageId, scope = "task") =>
    Result.pipe(
      Result.do(),
      Result.bind("task", () => tasks.getTask(taskId)),
      Result.bind("page", () => wiki.getPage(pageId)),
      Result.bind("taskScopeWikiId", () => wiki.findTaskScopeWiki(taskId)),
      Result.andThen(({ task, page, taskScopeWikiId }) =>
        activeWikiIdsOf(task, scope === "environment").includes(page.wikiId) ||
        (scope === "page" && page.wikiId === wikiIdOf(task, true)) ||
        (scope !== "environment" && page.wikiId === taskScopeWikiId)
          ? Result.succeed(page)
          : Result.fail(new WikiPageUnavailableError()),
      ),
      Result.mapError((error) =>
        error instanceof WikiPageNotFoundError ||
        error instanceof TaskNotFoundError
          ? new WikiPageUnavailableError({ cause: error })
          : error,
      ),
    );

export const wikiPageContext = (
  taskId: string,
  page: WikiPageRow,
  question: string,
): WikiContext | undefined => {
  const reference = buildReferenceText([page], question, "system");
  if (reference === undefined) return undefined;
  return {
    text: reference.text,
    wikiId: page.wikiId,
    taskId,
    pages: [{ id: page.id, title: page.title }],
    reference: wikiReferenceSnapshot(reference, true),
    ...(reference.excerpted ? { excerpted: true } : {}),
  };
};
