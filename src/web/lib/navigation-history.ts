import { useSyncExternalStore } from "react";
import {
  chatIdFromPath,
  isArchivedTaskListPath,
  isTaskListPath,
  taskIdFromPath,
  wikiFromPath,
} from "./route.ts";
import { rememberScroll, restoreScroll, startFresh } from "./scroll-memory.ts";

/**
 * ヘッダーの「戻る」「進む」のために、monet の画面の履歴と現在の位置を覚える。
 *
 * Navigation API の一覧は、macOS 版の WKWebView（nonPersistent のデータストア）では
 * pushState のあとも更新されない。そのため History API だけで追い、位置を各エントリの state に残す。
 * 別の文書へ移っても続けられるよう、最後にいた位置は sessionStorage にも残す。
 * Navigation API は、別の文書から移ってきたときに、この記録と矛盾しない場合だけ使う。
 */
type Position = {
  /** 続いている履歴の印。monet 外のページを挟んだら変わり、番号を比べられない。 */
  run: number;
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
  { index, base, paths }: Omit<Position, "run">,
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

/** `index` のエントリの次に、新しいエントリを足した位置。 */
const appended = (from: Position, index: number, path: string): Position => {
  const paths = [...from.paths.slice(0, index - from.base + 1), path];
  // ブラウザは古いエントリを捨てる。残っている数より多くは覚えない
  const dropped = Math.max(0, paths.length - window.history.length);
  return {
    run: from.run,
    index: index + 1,
    base: from.base + dropped,
    paths: paths.slice(dropped),
  };
};

const LAST_KEY = "monet.history";
type Last = Position & {
  /** 離れたときの、オリジンを除いた URL。 */
  url: string;
  /** 押したリンクの行き先。ここから直接移ったことを、次の文書で確かめる。 */
  next?: string;
};

const relativeUrl = ({
  pathname,
  search,
  hash,
}: Pick<Location, "pathname" | "search" | "hash">) => pathname + search + hash;
const currentUrl = () => relativeUrl(window.location);

const lastPosition = (): Last | undefined => {
  try {
    return JSON.parse(sessionStorage.getItem(LAST_KEY) ?? "null") ?? undefined;
  } catch {
    return undefined;
  }
};

/** 別の文書から移ってきたときに、記録だけで確かに言える範囲の位置。 */
const known = (apiIndex: number | undefined): Position | undefined => {
  const path = window.location.pathname;
  const saved = stored();
  const last = lastPosition();
  if (saved !== undefined) {
    // 最後にいた位置までの履歴は変わらない。その先は、monet 外のページに置き換わったかもしれない
    const from =
      last?.run === saved.run && last.paths[saved.index - last.base] === path
        ? last
        : saved;
    const end = Math.max(from.index, saved.index);
    return {
      run: saved.run,
      index: saved.index,
      base: from.base,
      paths: from.paths.slice(0, end - from.base + 1),
    };
  }
  // 1 つ前が monet のページだと分かるときだけ、最後にいた位置の続きにする。
  // WKWebView の一覧は、ページ内で戻った後の読み込みで現在の 1 件だけになることがある
  const url = currentUrl();
  if (last === undefined || !((apiIndex ?? 0) > 0 || last.next === url)) {
    return undefined;
  }
  // 同じ URL を開くと、履歴を足さずに置き換わる
  return last.url === url
    ? { run: last.run, index: last.index, base: last.base, paths: last.paths }
    : appended(last, last.index, path);
};

/** 別の文書（monet 外のページを含む）から移ってきたときの位置。`proven` は確かめ済みの範囲。 */
const arrived = (proven?: Position): Position => {
  const entry = window.navigation?.currentEntry;
  // 同じオリジンで連続する履歴だけが入る。読めない URL は monet 外として扱う
  const paths = (entry == null ? [] : window.navigation.entries()).map(
    ({ url }) => (url === null ? "" : new URL(url).pathname),
  );
  const apiIndex =
    paths[entry?.index ?? -1] === window.location.pathname
      ? entry?.index
      : undefined;
  const from = proven ?? known(apiIndex);
  if (apiIndex !== undefined) {
    const index = from?.index ?? apiIndex;
    const base = index - apiIndex;
    // WKWebView の一覧には、前の文書が pushState で足した履歴が入らない
    if (
      from === undefined ||
      from.paths.every((path, at) => paths[from.base + at - base] === path)
    ) {
      return { run: from?.run ?? Math.random(), index, base, paths };
    }
  }
  return (
    from ?? {
      run: Math.random(),
      index: 0,
      base: 0,
      paths: [window.location.pathname],
    }
  );
};

let position: Position | undefined;
/** 現在のエントリの ID。同じ番号に別の画面を足し直しても変わるので、スクロール位置のキーにする。 */
let entryId = "";
/** 移動を頼んでから終わるまでの間。連打で行き過ぎて monet の外に出ないようにする。 */
let traversing: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

const settle = () => {
  clearTimeout(traversing);
  traversing = undefined;
};

/** 次の文書のために、最後にいた位置を残す。 */
const remember = (next?: string) => {
  if (position === undefined) return;
  try {
    const last: Last = { ...position, url: currentUrl(), next };
    sessionStorage.setItem(LAST_KEY, JSON.stringify(last));
  } catch {
    // 保存できなくても、同じ文書の中の移動は続けられる
  }
};

/** 現在のエントリを離れる前に、スクロール位置を覚える。 */
const leave = () => {
  const path = position?.paths[position.index - position.base];
  if (path !== undefined) rememberScroll(entryId, path);
};

/** 位置を、現在のエントリの state と、次の文書のための記録に残す。 */
const store = (next: Position) => {
  position = next;
  entryId = window.history.state?.monetEntry ?? crypto.randomUUID();
  window.history.replaceState(
    { ...window.history.state, monetHistory: next, monetEntry: entryId },
    "",
  );
  remember();
};

const notify = () => {
  for (const listener of listeners) listener();
};

/** 位置を残し、画面に知らせる。 */
const save = (next: Position) => {
  settle();
  store(next);
  notify();
};

const currentPosition = (): Position => {
  if (position !== undefined) return position;
  const [entry] = performance.getEntriesByType("navigation");
  const type = (entry as PerformanceNavigationTiming | undefined)?.type;
  const next = (type === "reload" ? stored() : undefined) ?? arrived();
  store(next);
  // 読み直しや、同じ URL を開き直したときは、state が残っていても復元しない
  if (type === "back_forward") restoreScroll(entryId, window.location.pathname);
  return next;
};

/** 新しい画面を履歴に足す。 */
export const pushHistory = (url: string, state?: object | null) => {
  const from = currentPosition();
  // 移動した直後（popstate の処理中）でも、実際にいるエントリの次に足す
  const index = window.history.state?.monetHistory?.index ?? from.index;
  leave();
  // 移動を取りやめたときの state には、元のエントリの ID が入っている
  window.history.pushState({ ...state, monetEntry: undefined }, "", url);
  startFresh();
  save(appended(from, index, window.location.pathname));
};

/** 履歴を増やさずに、現在の画面を別の画面に置き換える。 */
export const replaceHistory = (url: string) => {
  const { run, index, base, paths } = currentPosition();
  window.history.replaceState(null, "", url);
  startFresh();
  save({
    run,
    index,
    base,
    paths: paths.with(index - base, window.location.pathname),
  });
};

const moved = (): Position => {
  const from = currentPosition();
  const index: number | undefined = window.history.state?.monetHistory?.index;
  if (index === undefined) {
    // ページ内リンクは、位置を持たないエントリを足す
    return appended(from, from.index, window.location.pathname);
  }
  return from.paths[index - from.base] === window.location.pathname
    ? { ...from, index }
    : arrived();
};

const onMove = () => {
  settle();
  const from = currentPosition();
  const next = moved();
  // ハッシュが変わると popstate と hashchange の両方が届く。移ったときに 1 回だけ扱う
  const changed = window.history.state?.monetEntry !== entryId;
  // ページ内リンクは、ここに来る前にスクロールしている。押したとき（onClick）に覚えてある
  if (
    changed &&
    (window.history.state?.monetHistory !== undefined ||
      from.paths[from.index - from.base] !== window.location.pathname)
  )
    leave();
  store(next);
  if (changed) restoreScroll(entryId, window.location.pathname);
  // 先に知らせると、画面が古いパスと新しい history.state の組で描かれ、
  // ノートの裏で保っている会話が作り直される。画面側の popstate の処理が済んでから知らせる
  setTimeout(notify);
};

const onPageShow = (event: PageTransitionEvent) => {
  if (!event.persisted) return;
  // 別のページから、保存されていた画面のまま戻ってきた。WKWebView の一覧はまだ古く、
  // monet 外に置き換わった先の履歴を含むことがあるので、少し待ってから読む
  const safe = known(undefined) ?? arrived();
  save(safe);
  // WKWebView は、保存していた画面の中のスクロール領域を先頭に戻す
  restoreScroll(entryId, window.location.pathname);
  setTimeout(() => {
    if (position === safe) save(arrived(safe));
  }, 500);
};

/** 回答の中の会話へのリンクなど、同じタブで読み込み直すリンク。 */
const onClick = (event: MouseEvent) => {
  const link =
    event.target instanceof Element ? event.target.closest("a") : null;
  if (
    link === null ||
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey ||
    (link.target !== "" && link.target !== "_self") ||
    link.origin !== window.location.origin
  ) {
    return;
  }
  leave();
  remember(relativeUrl(link));
};

// 画面が replaceState でクエリだけを変えることがあるので、離れるときの URL に直す
const onPageHide = () => {
  leave();
  remember(lastPosition()?.next);
};

const subscribe = (listener: () => void) => {
  if (listeners.size === 0) {
    window.addEventListener("popstate", onMove);
    window.addEventListener("hashchange", onMove);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("click", onClick);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    window.removeEventListener("popstate", onMove);
    window.removeEventListener("hashchange", onMove);
    window.removeEventListener("pageshow", onPageShow);
    window.removeEventListener("pagehide", onPageHide);
    window.removeEventListener("click", onClick);
  };
};

const traverse = (delta: number | undefined) => {
  if (delta === undefined || traversing !== undefined) return;
  // 移動が取り消されると popstate が来ないので、しばらくしたら次の操作を受け付ける
  traversing = setTimeout(settle, 3_000);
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
