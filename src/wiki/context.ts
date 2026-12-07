import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import type { DatabaseError } from "../db/chat-repository.ts";
import type { WikiPageRow } from "../db/schema.ts";
import {
  TaskNotFoundError,
  type TaskRepository,
  wikiIdOf,
} from "../db/task-repository.ts";
import {
  WikiPageNotFoundError,
  type WikiRepository,
} from "../db/wiki-repository.ts";
import { MAX_RELEVANT_PAGES, selectRelevantPages } from "./match.ts";
import { buildReferenceText } from "./reference.ts";

import { normalizeTerm } from "./terms.ts";

/** 1 ターン分の参照資料と、渡したページ（回答の metadata に残し、引用をリンクにする）。 */
export type WikiContext = {
  text: string;
  /** 明示的に開いたページが属する Wiki。 */
  wikiId?: string;
  /** 未所属スレッドのスレッド限定ノートを参照するときは null（#407）。 */
  taskId: string | null;
  pages: { id: string; title: string }[];
  excerpted?: boolean;
};

/** 参照資料の取得対象（#407）。文字列は後方互換のため taskId として扱う。 */
export type WikiContextTarget =
  | string
  | { groupId: string; taskId: string | null };

export type WikiContextBuilder = (
  target: WikiContextTarget,
  question: string,
  /**
   * 必ず参照資料に入れるノート（質問に引用したノート。#556）。会話から参照できる範囲
   * （スレッド限定・タスク限定・利用中の Wiki）にあるものだけを、ほかのノートより先に入れる。
   */
  pinnedPageIds?: readonly string[],
) => WikiContext | undefined;

/** 同名のノート（タイトルの正規化一致）があるときは先の要素（範囲が狭いノート）を優先する。 */
const dedupeByPriority = (pages: readonly WikiPageRow[]): WikiPageRow[] => {
  const seen = new Set<string>();
  const unique: WikiPageRow[] = [];
  for (const page of pages) {
    const key = normalizeTerm(page.title);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(page);
  }
  return unique;
};

/**
 * 質問に関係するノート（スレッド限定・タスク限定・利用中の Wiki）を選び、参照資料にする（#407）。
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
      let activeWikiId: string | null = null;
      if (taskId !== null) {
        const task = tasks.getTask(taskId);
        if (Result.isFailure(task)) {
          onError(task.error);
          return undefined;
        }
        activeWikiId = wikiIdOf(task.value);
      }
      let pagesResult: Result.Result<WikiPageRow[], DatabaseError>;
      if (groupId !== undefined && wiki.listAccessiblePages !== undefined) {
        pagesResult = wiki.listAccessiblePages({
          groupId,
          taskId,
          activeWikiId,
        });
      } else {
        if (activeWikiId === null) return undefined;
        pagesResult = wiki.listPages(activeWikiId);
      }
      if (Result.isFailure(pagesResult)) {
        onError(pagesResult.error);
        return undefined;
      }
      const pinned = [...new Set(pinnedPageIds)].flatMap((id) => {
        const page = pagesResult.value.find((row) => row.id === id);
        return page === undefined ? [] : [page];
      });
      const pinnedIds = new Set(pinned.map((page) => page.id));
      const pinnedTitles = new Set(
        pinned.map((page) => normalizeTerm(page.title)),
      );
      const candidates = dedupeByPriority(
        pagesResult.value.filter(
          (page) =>
            !pinnedIds.has(page.id) &&
            !pinnedTitles.has(normalizeTerm(page.title)),
        ),
      );
      if (candidates.length === 0 && pinned.length === 0) return undefined;
      const reference = buildReferenceText([
        ...pinned,
        ...selectRelevantPages(candidates, question).slice(
          0,
          Math.max(0, MAX_RELEVANT_PAGES - pinned.length),
        ),
      ]);
      return reference === undefined
        ? undefined
        : {
            text: reference.text,
            taskId,
            pages: reference.pages.map(({ id, title }) => ({ id, title })),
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
 * 明示的な参照は、送信時点でページがタスクの Wiki か、そのタスクのタスク限定ノート（#442）に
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
        page.wikiId === wikiIdOf(task, scope === "environment") ||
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
  const reference = buildReferenceText([page], question);
  if (reference === undefined) return undefined;
  return {
    text: reference.text,
    wikiId: page.wikiId,
    taskId,
    pages: [{ id: page.id, title: page.title }],
    ...(reference.excerpted ? { excerpted: true } : {}),
  };
};
