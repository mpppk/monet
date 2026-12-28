import { useCallback, useEffect, useRef, useState } from "react";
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

// Navigation API のない WebKit では、monet が追加した履歴だけをたどる。
// 戻った位置で再読み込みしても進めるよう、末尾も現在のエントリに保存する。
const position = (): { index: number; end: number } =>
  window.history.state?.monetHistory ?? { index: 0, end: 0 };

type Target = string | -1 | 1;
const historyTargets = (
  navigation: Navigation | undefined,
): { back: Target | undefined; forward: Target | undefined } | undefined => {
  if (navigation === undefined) {
    const { index, end } = position();
    return {
      back: index > 0 ? -1 : undefined,
      forward: index < end ? 1 : undefined,
    };
  }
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
  const end = useRef(position().end);
  const push = useCallback((next: string, state?: object) => {
    if (navigation !== undefined) {
      window.history.pushState(state ?? null, "", next);
      return;
    }
    const index = position().index + 1;
    window.history.pushState(
      { ...state, monetHistory: { index, end: index } },
      "",
      next,
    );
    end.current = index;
    setTargets(historyTargets(navigation));
  }, []);

  useEffect(() => {
    if (navigation === undefined) {
      const onPopState = () => {
        const { index } = position();
        window.history.replaceState(
          {
            ...window.history.state,
            monetHistory: { index, end: end.current },
          },
          "",
        );
        setTargets(historyTargets(navigation));
      };
      window.addEventListener("popstate", onPopState);
      return () => window.removeEventListener("popstate", onPopState);
    }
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
    push,
    traverse: (key: Target | undefined) => {
      if (typeof key === "number") return window.history.go(key);
      if (key === undefined || navigation === undefined) return;
      const { committed, finished } = navigation.traverseTo(key);
      // ボタンを連打したりブラウザ側から移動したりすると、移動中の操作が取り消される。
      void Promise.all([committed, finished]).catch(() => {});
    },
  };
};
