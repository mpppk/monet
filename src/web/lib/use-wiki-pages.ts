import { useCallback, useEffect, useRef, useState } from "react";
import type { WikiPageDto } from "../../router.ts";
import type { ApiClient } from "./orpc.ts";

const LOAD_ERROR = "Wiki を読み込めませんでした。";

/** タスク・環境の Wiki のページ一覧。切り替え中は以前の Wiki を表示しない。 */
export const useWikiPages = (
  api: ApiClient,
  taskId: string | undefined,
  environmentWiki = false,
  wikiId?: string | null,
) => {
  const scope = JSON.stringify([taskId, environmentWiki, wikiId]);
  const [state, setState] = useState<{
    scope: string;
    pages: WikiPageDto[] | undefined;
    loadError: string | undefined;
  }>();
  const currentScope = useRef(scope);
  currentScope.current = scope;
  const sequence = useRef(0);

  const refresh = useCallback(async () => {
    if (taskId === undefined || wikiId === null) return;
    const request = ++sequence.current;
    try {
      const pages = await api.wiki.list({ taskId, environmentWiki });
      if (currentScope.current === scope && request === sequence.current) {
        setState({ scope, pages, loadError: undefined });
      }
    } catch {
      if (currentScope.current === scope && request === sequence.current) {
        setState((previous) => ({
          scope,
          pages: previous?.scope === scope ? previous.pages : undefined,
          loadError: LOAD_ERROR,
        }));
      }
    }
  }, [api, taskId, environmentWiki, wikiId, scope]);

  useEffect(() => void refresh(), [refresh]);

  const current = state?.scope === scope ? state : undefined;
  return { pages: current?.pages, loadError: current?.loadError, refresh };
};
