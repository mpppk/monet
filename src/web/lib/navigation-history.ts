import { useEffect, useState } from "react";
import {
  chatIdFromPath,
  isArchivedTaskListPath,
  isTaskListPath,
  taskIdFromPath,
  wikiFromPath,
} from "./route.ts";

const isMonetPath = (path: string): boolean =>
  path === "/" ||
  chatIdFromPath(path) !== undefined ||
  taskIdFromPath(path) !== undefined ||
  wikiFromPath(path) !== undefined ||
  isTaskListPath(path) ||
  isArchivedTaskListPath(path);

/** ハッシュだけが違う履歴は同じ画面なので飛ばす。monet 外の画面に当たったらそこで止める。 */
const historyTarget = (
  entries: NavigationHistoryEntry[],
  current: NavigationHistoryEntry,
  step: -1 | 1,
) => {
  if (current.url === null) return undefined;
  const here = new URL(current.url);
  for (let index = current.index + step; index >= 0; index += step) {
    const entry = entries[index];
    if (entry === undefined || entry.url === null) return undefined;
    const target = new URL(entry.url);
    if (target.origin !== here.origin || !isMonetPath(target.pathname)) {
      return undefined;
    }
    if (target.pathname !== here.pathname) return entry.key;
  }
  return undefined;
};

const historyTargets = (navigation: Navigation | undefined) => {
  const current = navigation?.currentEntry;
  if (current == null || navigation === undefined) return undefined;
  const entries = navigation.entries();
  return {
    back: historyTarget(entries, current, -1),
    forward: historyTarget(entries, current, 1),
  };
};

/** ブラウザ側で移動した場合も、同じ履歴からボタンの行き先を更新する。 */
export const useNavigationHistory = () => {
  const navigation = window.navigation;
  const [targets, setTargets] = useState(() => historyTargets(navigation));
  useEffect(() => {
    if (navigation === undefined) return;
    const update = () => setTargets(historyTargets(navigation));
    navigation.addEventListener("currententrychange", update);
    window.addEventListener("pageshow", update);
    update();
    return () => {
      navigation.removeEventListener("currententrychange", update);
      window.removeEventListener("pageshow", update);
    };
  }, []);

  return {
    targets,
    traverse: (key: string | undefined) => {
      if (key === undefined || navigation === undefined) return;
      const { committed, finished } = navigation.traverseTo(key);
      // ボタンを連打したりブラウザ側から移動したりすると、移動中の操作が取り消される。
      void Promise.all([committed, finished]).catch(() => {});
    },
  };
};
