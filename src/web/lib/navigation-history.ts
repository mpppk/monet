import { useSyncExternalStore } from "react";
import {
  chatIdFromPath,
  isArchivedTaskListPath,
  isTaskListPath,
  taskIdFromPath,
  wikiFromPath,
} from "./route.ts";

/**
 * ヘッダーの「戻る」「進む」のために、monet の画面の履歴と現在の位置を覚える。
 *
 * Navigation API の一覧は、macOS 版の WKWebView（nonPersistent のデータストア）では
 * pushState のあとも更新されない。そのため History API だけで追い、位置を各エントリの state に残す。
 * Navigation API は、ほかの文書から移ってきたときに前後の履歴を知るためだけに使う（同じ文書の中の移動や再読み込みには使わない）。
 */
type Position = {
  /** 現在のエントリの番号。古いエントリが捨てられても変えない。 */
  index: number;
  /** paths[0] の番号。 */
  base: number;
  /** 連続する履歴のパス（ハッシュだけが違うものも 1 件ずつ持つ）。 */
  paths: string[];
};

const isMonetPath = (path: string): boolean =>
  path === "/" ||
  chatIdFromPath(path) !== undefined ||
  taskIdFromPath(path) !== undefined ||
  wikiFromPath(path) !== undefined ||
  isTaskListPath(path) ||
  isArchivedTaskListPath(path);

/** 隣の画面までの移動量。同じパスの履歴は飛ばし、monet 外の画面に当たったらそこで止める。 */
export const historyDelta = (
  { index, base, paths }: Position,
  step: -1 | 1,
): number | undefined => {
  const here = index - base;
  for (let at = here + step; ; at += step) {
    const path = paths[at];
    if (path === undefined || !isMonetPath(path)) return undefined;
    if (path !== paths[here]) return at - here;
  }
};

/** エントリの state に残した位置。今の URL と合わないものは使わない。 */
const stored = (): Position | undefined => {
  const value: Position | undefined = window.history.state?.monetHistory;
  return value?.paths?.[value.index - value.base] === window.location.pathname
    ? value
    : undefined;
};

/** ほかの文書（monet 外のページを含む）から移ってきたときの位置。 */
const arrived = (): Position => {
  const saved = stored();
  const entry = window.navigation?.currentEntry;
  if (entry != null && entry.index >= 0) {
    // 同じオリジンで連続する履歴だけが入る。読めない URL は monet 外として扱う
    const paths = window.navigation
      .entries()
      .map(({ url }) => (url === null ? "" : new URL(url).pathname));
    if (paths[entry.index] === window.location.pathname) {
      // 同じ文書のほかのエントリに残した番号とそろえる
      const index = saved?.index ?? entry.index;
      return { index, base: index - entry.index, paths };
    }
  }
  if (saved === undefined) {
    return { index: 0, base: 0, paths: [window.location.pathname] };
  }
  // 離れている間に、先の履歴が monet 外のページに置き換わったかもしれない
  return {
    ...saved,
    paths: saved.paths.slice(0, saved.index - saved.base + 1),
  };
};

let position: Position | undefined;
/** 移動を頼んでから終わるまでの間。連打で行き過ぎて monet の外に出ないようにする。 */
let traversing: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

const settle = () => {
  clearTimeout(traversing);
  traversing = undefined;
};

const update = (next: Position) => {
  settle();
  position = next;
  for (const listener of listeners) listener();
};

/** 現在のエントリの state に位置を残し、画面に知らせる。 */
const save = (next: Position) => {
  window.history.replaceState(
    { ...window.history.state, monetHistory: next },
    "",
  );
  update(next);
};

const currentPosition = (): Position => {
  if (position !== undefined) return position;
  const [entry] = performance.getEntriesByType("navigation");
  const reloaded = (entry as PerformanceNavigationTiming | undefined)?.type;
  position = (reloaded === "reload" ? stored() : undefined) ?? arrived();
  window.history.replaceState(
    { ...window.history.state, monetHistory: position },
    "",
  );
  return position;
};

/** `index` のエントリの次に、新しいエントリを足した位置。 */
const appended = (from: Position, index: number, path: string): Position => {
  const paths = [...from.paths.slice(0, index - from.base + 1), path];
  // ブラウザは古いエントリを捨てる。残っている数より多くは覚えない
  const dropped = Math.max(0, paths.length - window.history.length);
  return {
    index: index + 1,
    base: from.base + dropped,
    paths: paths.slice(dropped),
  };
};

/** 新しい画面を履歴に足す。 */
export const pushHistory = (url: string, state?: object | null) => {
  const from = currentPosition();
  // 移動した直後（popstate の処理中）でも、実際にいるエントリの次に足す
  const index = window.history.state?.monetHistory?.index ?? from.index;
  window.history.pushState(state ?? null, "", url);
  save(appended(from, index, window.location.pathname));
};

/** 履歴を増やさずに、現在の画面を別の画面に置き換える。 */
export const replaceHistory = (url: string) => {
  const { index, base, paths } = currentPosition();
  window.history.replaceState(null, "", url);
  save({
    index,
    base,
    paths: paths.with(index - base, window.location.pathname),
  });
};

const onMove = () => {
  const from = currentPosition();
  const index: number | undefined = window.history.state?.monetHistory?.index;
  if (index === undefined) {
    // ページ内リンクは、位置を持たないエントリを足す
    save(appended(from, from.index, window.location.pathname));
  } else if (from.paths[index - from.base] === window.location.pathname) {
    save({ ...from, index });
  } else {
    save(arrived());
  }
};

const onPageShow = (event: PageTransitionEvent) => {
  // 別のページから、保存されていた画面のまま戻ってきた
  if (event.persisted) save(arrived());
};

const subscribe = (listener: () => void) => {
  if (listeners.size === 0) {
    window.addEventListener("popstate", onMove);
    window.addEventListener("hashchange", onMove);
    window.addEventListener("pageshow", onPageShow);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    window.removeEventListener("popstate", onMove);
    window.removeEventListener("hashchange", onMove);
    window.removeEventListener("pageshow", onPageShow);
  };
};

const traverse = (delta: number | undefined) => {
  if (delta === undefined || traversing !== undefined) return;
  // 移動が取り消されると popstate が来ないので、しばらくしたら次の操作を受け付ける
  traversing = setTimeout(settle, 1_000);
  window.history.go(delta);
};

/** ブラウザ側で移動した場合も、同じ履歴からボタンの行き先を更新する。 */
export const useNavigationHistory = () => {
  const current = useSyncExternalStore(subscribe, currentPosition);
  return {
    targets: {
      back: historyDelta(current, -1),
      forward: historyDelta(current, 1),
    },
    traverse,
  };
};
