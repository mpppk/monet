import { Result } from "@praha/byethrow";
import type { WikiPageRow } from "../db/schema.ts";
import {
  activeWikiIdsOf,
  type TaskRepository,
  usesEnvironmentWiki,
  usesTaskWiki,
  wikiIdOf,
} from "../db/task-repository.ts";
import type { WikiRepository } from "../db/wiki-repository.ts";
import type { UsageScope } from "../usage/kinds.ts";
import { buildTermExtractionPrompt, parseTermCandidates } from "./terms.ts";

/** タスクのスレッドで回答が最後まで終わったこと。 */
export type AnswerCompleted = {
  chatId: string;
  taskId: string;
  wikiId?: string;
  /** 回答（assistant メッセージ）の id。 */
  messageId: string;
  question: string;
  answer: string;
};

/**
 * 回答から用語ページを作る処理（#80、#550）。回答の保存とは切り離して後から動かし、失敗しても例外を投げない。
 * 自動作成を止めたタスクでは何もしない（モデルも呼ばない）。
 * 環境の Wiki とタスク限定 Wiki を併用しているときは、用語ごとに文脈に合う Wiki へ保存する。
 */
export const createTermPageWriter =
  (deps: {
    tasks: Pick<TaskRepository, "getTask">;
    wiki: Pick<WikiRepository, "listPages" | "createTermPages">;
    /**
     * 回答したタスクが属する環境の説明（#160）。Wiki を共有していても、回答した環境のものを使う。
     * 読めなければ説明なしとして続ける。
     */
    descriptionOf?: (taskId: string) => string | undefined;
    /** 用語抽出のモデル呼び出し（プロンプトを受け取り、出力の文字列を返す）。 */
    extract: (prompt: string, scope?: UsageScope) => Promise<string>;
    onError?: (error: unknown) => void;
  }) =>
  async (event: AnswerCompleted): Promise<WikiPageRow[]> => {
    const onError =
      deps.onError ??
      ((error: unknown) =>
        console.warn("用語ページを自動作成できませんでした:", error));
    try {
      const task = deps.tasks.getTask(event.taskId);
      if (Result.isFailure(task)) {
        onError(task.error);
        return [];
      }
      if (!task.value.autoTerms || event.answer.trim() === "") {
        return [];
      }
      const allowedIds = new Set([
        ...activeWikiIdsOf(task.value),
        ...(wikiIdOf(task.value, true) === null
          ? []
          : [wikiIdOf(task.value, true) as string]),
      ]);
      const envWikiId = usesEnvironmentWiki(task.value)
        ? task.value.wikiId
        : null;
      const taskWikiId = usesTaskWiki(task.value)
        ? task.value.taskWikiId
        : null;

      // ページ会話などで明示的に wikiId が指定されている場合は、その Wiki に作る
      if (event.wikiId !== undefined) {
        if (!allowedIds.has(event.wikiId)) return [];
        return await writeSingleWiki(deps, event, event.wikiId, onError);
      }

      // 両方を利用中（かつ環境にも Wiki がある）ときは、用語ごとに作成先を選ぶ（#550）
      if (
        envWikiId !== null &&
        taskWikiId !== null &&
        envWikiId !== taskWikiId
      ) {
        const envPages = deps.wiki.listPages(envWikiId);
        if (Result.isFailure(envPages)) {
          onError(envPages.error);
          return [];
        }
        const taskPages = deps.wiki.listPages(taskWikiId);
        if (Result.isFailure(taskPages)) {
          onError(taskPages.error);
          return [];
        }
        const existing = [...envPages.value, ...taskPages.value].flatMap(
          (page) => [page.title, ...page.aliases],
        );
        const output = await deps.extract(
          buildTermExtractionPrompt({
            question: event.question,
            answer: event.answer,
            existing,
            description: deps.descriptionOf?.(event.taskId) ?? "",
            chooseDestination: true,
            taskName: task.value.name,
            taskDescription: task.value.description,
          }),
          { taskId: event.taskId, chatId: event.chatId },
        );
        const candidates = parseTermCandidates(output, {
          answer: event.answer,
          existing,
          chooseDestination: true,
        });
        if (candidates.length === 0) return [];
        const envCandidates = candidates.filter(
          (candidate) => candidate.destination === "environment",
        );
        const taskCandidates = candidates.filter(
          (candidate) => candidate.destination !== "environment",
        );
        const created: WikiPageRow[] = [];
        const origin = { chatId: event.chatId, messageId: event.messageId };
        if (envCandidates.length > 0) {
          const result = deps.wiki.createTermPages(
            envWikiId,
            envCandidates,
            origin,
          );
          if (Result.isFailure(result)) onError(result.error);
          else created.push(...result.value);
        }
        if (taskCandidates.length > 0) {
          const result = deps.wiki.createTermPages(
            taskWikiId,
            taskCandidates,
            origin,
          );
          if (Result.isFailure(result)) onError(result.error);
          else created.push(...result.value);
        }
        return created;
      }

      const singleWikiId = taskWikiId ?? envWikiId;
      // Wiki を使わない環境のタスクでは作らない（#232）
      if (singleWikiId === null) return [];
      return await writeSingleWiki(deps, event, singleWikiId, onError);
    } catch (error) {
      onError(error);
      return [];
    }
  };

const writeSingleWiki = async (
  deps: {
    wiki: Pick<WikiRepository, "listPages" | "createTermPages">;
    descriptionOf?: (taskId: string) => string | undefined;
    extract: (prompt: string, scope?: UsageScope) => Promise<string>;
  },
  event: AnswerCompleted,
  wikiId: string,
  onError: (error: unknown) => void,
): Promise<WikiPageRow[]> => {
  const pages = deps.wiki.listPages(wikiId);
  if (Result.isFailure(pages)) {
    onError(pages.error);
    return [];
  }
  const existing = pages.value.flatMap((page) => [page.title, ...page.aliases]);
  const output = await deps.extract(
    buildTermExtractionPrompt({
      question: event.question,
      answer: event.answer,
      existing,
      description: deps.descriptionOf?.(event.taskId) ?? "",
    }),
    { taskId: event.taskId, chatId: event.chatId },
  );
  const candidates = parseTermCandidates(output, {
    answer: event.answer,
    existing,
  });
  if (candidates.length === 0) {
    return [];
  }
  const created = deps.wiki.createTermPages(wikiId, candidates, {
    chatId: event.chatId,
    messageId: event.messageId,
  });
  if (Result.isFailure(created)) {
    onError(created.error);
    return [];
  }
  return created.value;
};
