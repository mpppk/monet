/**
 * 画面を離れる直前のスクロール位置を履歴のエントリごとに覚え、戻る・進むで復元する。
 *
 * エントリは、navigation-history.ts が history.state に残す ID で区別する。同じ会話を何度開いても混ざらない。
 * 位置は sessionStorage に置き、ページを読み込み直す移動のあとも使えるようにする。
 */
export type ScrollPosition = {
  top: number;
  /** 一番上に見えていた発言と、その上端の位置。前の発言の高さや件数が変わっても、同じ箇所を表示する。 */
  anchor?: { messageId: string; offset: number };
  /** 位置と一緒に戻す表示の状態（開いていた回答など）。 */
  details?: unknown;
};

/** スクロール領域。画面の主な領域のキーは、その画面のパスにする。 */
export type ScrollView = {
  key: string;
  element: HTMLElement;
  capture: () => ScrollPosition;
  restore: (position: ScrollPosition) => void;
};

type Positions = Record<string, ScrollPosition>;
type Entries = Record<string, { path: string; views: Positions }>;

const STORAGE_KEY = "monet.scroll";
/** ブラウザが残す履歴の数（WebKit は 100 件）に合わせる。 */
const MAX_ENTRIES = 100;
/** 戻った画面の主な領域が出てから、横のペインが読み込まれるのを待つ時間。 */
const PANE_WAIT_MS = 3_000;

const read = (): Entries => {
  try {
    return JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "null") ?? {};
  } catch {
    return {};
  }
};

const views = new Set<ScrollView>();
/** 今のエントリで、まだ復元が済んでいない位置。 */
let pending: Positions = {};
/** pending のエントリのパス。 */
let pendingPath: string | undefined;

const isRegistered = (key: string) =>
  [...views].some((view) => view.key === key);

/** 画面が出たあとも現れないペインの位置は捨てる。あとから新しく開いたときに使わない。 */
const dropUnusedLater = () => {
  const waiting = pending;
  setTimeout(() => {
    if (pending !== waiting) return;
    for (const key of Object.keys(pending))
      if (!isRegistered(key)) delete pending[key];
  }, PANE_WAIT_MS);
};

const isInMainWindow = (view: ScrollView) =>
  view.element.ownerDocument === document;

const restore = (view: ScrollView) => {
  const position = pending[view.key];
  if (position === undefined) return;
  if (isInMainWindow(view)) view.restore(position);
  // 別ウィンドウで読んでいる領域は動かさない。元のウィンドウに戻しても、その位置のままにする
  else delete pending[view.key];
};

/** エントリを離れる前に、見えている領域の位置を覚える。 */
export const rememberScroll = (entry: string, path: string) => {
  const shown = [...views].filter(
    (view) => isInMainWindow(view) && view.element.clientHeight > 0,
  );
  // 前の画面がまだ残っている、または読み込み中なら、覚えてある位置を保つ
  if (!shown.some(({ key }) => key === path)) return;
  const positions: Positions = {};
  for (const view of shown) positions[view.key] = view.capture();
  const { [entry]: _, ...rest } = read();
  // 復元が済む前に離れた領域は、途中の位置で上書きしない
  const entries: Entries = {
    ...rest,
    [entry]: { path, views: { ...positions, ...pending } },
  };
  try {
    sessionStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(
        Object.fromEntries(Object.entries(entries).slice(-MAX_ENTRIES)),
      ),
    );
  } catch {
    // 保存できなければ、位置を復元しないだけで移動は続けられる
  }
};

/** 新しい画面を開いた。覚えてある位置は使わない。 */
export const startFresh = () => {
  pending = {};
};

/** 戻る・進むでエントリに移った。表示中の領域と、これから表示する領域の位置を戻す。 */
export const restoreScroll = (entry: string, path: string) => {
  const saved = read()[entry];
  pending = saved?.path === path ? { ...saved.views } : {};
  pendingPath = path;
  for (const view of views) restore(view);
  if (isRegistered(path)) dropUnusedLater();
};

/** これから戻す位置の基準の発言。会話の一部だけを読み込むとき、この発言までを含める。 */
export const pendingAnchor = (key: string): string | undefined =>
  pending[key]?.anchor?.messageId;

/** 復元が済んだ、または利用者が操作した。 */
export const finishRestore = (key: string, position: ScrollPosition) => {
  if (pending[key] === position) delete pending[key];
};

/** 領域を登録する。戻る・進むのあとに表示された領域なら、位置を戻す。 */
export const registerScrollView = (view: ScrollView) => {
  views.add(view);
  restore(view);
  if (view.key === pendingPath) dropUnusedLater();
  return () => {
    views.delete(view);
    // 画面を表示したままペインを閉じたら、開き直しても戻さない。画面ごと切り替わる途中なら、
    // 移った先の主な領域がまだ無いので残す
    const position = pending[view.key];
    if (
      position === undefined ||
      pendingPath === undefined ||
      !isRegistered(pendingPath)
    )
      return;
    setTimeout(() => {
      // StrictMode は、同じ領域をすぐに登録し直す
      if (!isRegistered(view.key)) finishRestore(view.key, position);
    });
  };
};
