/**
 * URL のパスと画面の対応。
 *
 * - `/`: 未所属のスレッド一覧
 * - `/t/<taskId>`: タスクのスレッド一覧
 * - `/c/<chatId>`: 会話（一覧はそのスレッドの所属先）
 * - `/t/<taskId>/wiki[/<pageId>]`: タスクの Wiki
 * - `/t/<taskId>/environment-wiki[/<pageId>]`: 所属する環境の Wiki
 * - `/tasks`: タスク一覧（`?status=` で絞り込み）
 * - `/tasks/archived`: アーカイブしたタスクの一覧（#241）
 *
 * 「プロジェクト」だったころの `/p/...` と `/projects` も読めるようにする（古いリンク用）。
 */
export const chatIdFromPath = (pathname: string): string | undefined =>
  /^\/c\/([^/]+)\/?$/.exec(pathname)?.[1];

export const taskIdFromPath = (pathname: string): string | undefined =>
  /^\/[tp]\/([^/]+)\/?$/.exec(pathname)?.[1];

export const pathForChat = (chatId: string | undefined): string =>
  chatId === undefined ? "/" : `/c/${encodeURIComponent(chatId)}`;

export const pathForTask = (taskId: string | null): string =>
  taskId === null ? "/" : `/t/${encodeURIComponent(taskId)}`;

/** AI が使う Chrome のタブグループに置く「monet に戻る」タブのクエリ（#565）。 */
export const CHROME_RETURN_PARAM = "return";
export const CHROME_RETURN_VALUE = "chrome";

export const pathForTaskReturnTab = (taskId: string): string =>
  `${pathForTask(taskId)}?${CHROME_RETURN_PARAM}=${CHROME_RETURN_VALUE}`;

export const isChromeReturnTab = (search: string): boolean =>
  new URLSearchParams(search).get(CHROME_RETURN_PARAM) === CHROME_RETURN_VALUE;

export const returnTabTitle = (taskName: string | undefined): string => {
  const trimmed = taskName?.trim() ?? "";
  return trimmed === "" ? "monet に戻る" : `monet に戻る — ${trimmed}`;
};

/** `/t/<taskId>/wiki` と `/t/<taskId>/wiki/<pageId>`。 */
export const wikiFromPath = (
  pathname: string,
):
  | { taskId: string; pageId?: string; environmentWiki?: boolean }
  | undefined => {
  const match =
    /^\/[tp]\/([^/]+)\/(wiki|environment-wiki)(?:\/([^/]+))?\/?$/.exec(
      pathname,
    );
  if (match === null) return undefined;
  const [, taskId = "", view, pageId] = match;
  return {
    taskId,
    ...(view === "environment-wiki" ? { environmentWiki: true } : {}),
    ...(pageId === undefined ? {} : { pageId }),
  };
};

export const pathForWiki = (
  taskId: string,
  pageId?: string,
  environmentWiki = false,
): string =>
  `/t/${encodeURIComponent(taskId)}/${environmentWiki ? "environment-wiki" : "wiki"}${pageId === undefined ? "" : `/${encodeURIComponent(pageId)}`}`;

export const TASK_LIST_PATH = "/tasks";

export const isTaskListPath = (pathname: string): boolean =>
  /^\/(tasks|projects)\/?$/.test(pathname);

export const ARCHIVED_TASK_LIST_PATH = "/tasks/archived";

export const isArchivedTaskListPath = (pathname: string): boolean =>
  /^\/tasks\/archived\/?$/.test(pathname);
