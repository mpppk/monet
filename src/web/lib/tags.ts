import { createContext, useCallback, useEffect, useState } from "react";
import type { TagDto } from "../../router.ts";
import type { ApiClient } from "./orpc.ts";

/** タグの一覧（#361）と、読み直す関数。アプリ全体で 1 つ持つ。 */
export type TagList = { tags: TagDto[]; refresh: () => Promise<void> };

export const TagsContext = createContext<TagList>({
  tags: [],
  refresh: async () => {},
});

/** タグの一覧を読む。タグを変えたら refresh で読み直す。 */
export const useTagList = (api: ApiClient): TagList => {
  const [tags, setTags] = useState<TagDto[]>([]);
  const refresh = useCallback(async () => {
    setTags(await api.tags.list());
  }, [api]);
  useEffect(() => {
    void refresh().catch(() => {
      // 読めなくてもタスクは使える
    });
  }, [refresh]);
  return { tags, refresh };
};
