import { type RefObject, useCallback, useLayoutEffect, useRef } from "react";

/** 開いてから、遅れて表示された図などに合わせて一番下を保つ時間。 */
const SETTLE_MS = 10_000;
/**
 * 開いてから、読み込んだ発言（生成中の回答の、それまでの分）に合わせる時間。以降の生成は追わない。
 * これより早く隠れた会話（画面の読み込み中に一瞬だけ見えたものなど）は、まだ見ていないとみなす。
 */
const CATCH_UP_MS = 1_000;
/** 小数のスクロール位置の誤差。 */
const TOLERANCE_PX = 2;

/**
 * 会話を開いたとき、一番下（最新のメッセージ）を表示する（#1259）。
 *
 * 描画の前に位置を合わせるので、先頭は見えない。隠れた状態で開いたら、初めて見えたときに合わせる。
 * 開いた直後に高さが変わっても一番下を保ち、次のどれかで終える。終えたあとは位置を動かさない。
 * - 利用者のスクロール・クリック・キー操作
 * - 特定の発言への移動（skip か、返り値の関数）
 * - 発言の追加・生成（CATCH_UP_MS より後）
 * - 見ていた会話が隠れたとき、または SETTLE_MS の経過
 */
export const useOpenAtBottom = ({
  root,
  viewport,
  content,
  owner,
  skip,
  revision,
}: {
  /** 利用者の操作を受け取る範囲（会話と入力欄）。 */
  root: RefObject<HTMLElement | null>;
  /** スクロール領域。 */
  viewport: RefObject<HTMLElement | null>;
  /** スクロール領域の中身。 */
  content: RefObject<HTMLElement | null>;
  /** 会話を表示しているウィンドウの document。 */
  owner: Document;
  /** 特定の発言を表示するために開いたか。 */
  skip: boolean;
  /** 発言が増えたり伸びたりすると変わる値。 */
  revision: string;
}): (() => void) => {
  const active = useRef(true);
  /** 初めて描画された時刻。 */
  const shownAt = useRef<number>(undefined);
  const stop = useCallback(() => {
    active.current = false;
  }, []);

  useLayoutEffect(() => {
    if (skip) stop();
  }, [skip, stop]);

  /** 開いてから CATCH_UP_MS を過ぎたか。 */
  const isSeen = useCallback(
    () =>
      shownAt.current !== undefined &&
      performance.now() - shownAt.current > CATCH_UP_MS,
    [],
  );

  const lastRevision = useRef(revision);
  useLayoutEffect(() => {
    if (lastRevision.current === revision) return;
    lastRevision.current = revision;
    if (isSeen()) stop();
  }, [revision, stop, isSeen]);

  useLayoutEffect(() => {
    const rootEl = root.current;
    const view = viewport.current;
    const contentEl = content.current;
    const win = owner.defaultView;
    if (
      !active.current ||
      rootEl === null ||
      view === null ||
      contentEl === null ||
      win === null
    )
      return;
    const sizeOf = () => `${view.scrollHeight}:${view.clientHeight}`;
    let size = "";
    const pin = () => {
      view.scrollTop = view.scrollHeight;
      size = sizeOf();
    };
    const listeners = new AbortController();
    const finish = () => {
      stop();
      observer.disconnect();
      listeners.abort();
    };
    // 描画の直前（レイアウトの後）に呼ばれる
    const observer = new (win as Window & typeof globalThis).ResizeObserver(
      () => {
        if (!active.current) return finish();
        if (view.clientHeight === 0) {
          if (isSeen()) finish();
          else shownAt.current = undefined;
          return;
        }
        shownAt.current ??= performance.now();
        if (performance.now() - shownAt.current > SETTLE_MS) return finish();
        pin();
      },
    );
    const interacted = () => {
      if (shownAt.current !== undefined) finish();
    };
    const options = {
      capture: true,
      passive: true,
      signal: listeners.signal,
    };
    for (const type of ["pointerdown", "wheel", "touchstart"])
      rootEl.addEventListener(type, interacted, options);
    owner.addEventListener(
      "keydown",
      (event) => {
        // 会話を開いたキーを押し続けている分は、開いた会話への操作とみなさない
        if (!event.repeat) interacted();
      },
      options,
    );
    // スクロールバーなどの操作。高さが変わった影響なら、このあと合わせ直す
    view.addEventListener(
      "scroll",
      () => {
        const rest = view.scrollHeight - view.scrollTop - view.clientHeight;
        if (size === sizeOf() && rest > TOLERANCE_PX) interacted();
      },
      options,
    );
    if (view.clientHeight > 0) pin();
    observer.observe(view);
    observer.observe(contentEl);
    return () => {
      observer.disconnect();
      listeners.abort();
    };
  }, [root, viewport, content, owner, stop, isSeen]);

  return stop;
};
