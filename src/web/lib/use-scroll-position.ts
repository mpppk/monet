import { type RefObject, useCallback, useLayoutEffect, useRef } from "react";
import {
  finishRestore,
  registerScrollView,
  type ScrollPosition,
} from "./scroll-memory.ts";

/** 開いてから、遅れて表示された図などに合わせて位置を保つ時間。 */
const SETTLE_MS = 10_000;
/**
 * 開いてから、読み込んだ発言（生成中の回答の、それまでの分）に合わせる時間。以降の生成は追わない。
 * これより早く隠れた会話（画面の読み込み中に一瞬だけ見えたものなど）は、まだ見ていないとみなす。
 */
const CATCH_UP_MS = 1_000;
/** 小数のスクロール位置の誤差。 */
const TOLERANCE_PX = 2;

const messagesIn = (view: HTMLElement) =>
  view.querySelectorAll<HTMLElement>("[data-message-id]");
/** スクロール領域の上端から見た、要素の上端の位置。 */
export const topIn = (view: HTMLElement, element: HTMLElement) =>
  element.getBoundingClientRect().top - view.getBoundingClientRect().top;

/** 表示されている発言。 */
export const messageElement = (
  view: HTMLElement,
  messageId: string,
): HTMLElement | undefined =>
  [...messagesIn(view)].find(
    (element) =>
      element.dataset.messageId === messageId &&
      element.getClientRects().length > 0,
  );

export const capture = (view: HTMLElement): ScrollPosition => {
  const { top } = view.getBoundingClientRect();
  for (const message of messagesIn(view)) {
    // 上端に固定された質問（#853）は、スクロールしても動かないので基準にできない
    if (message.dataset.stickyQuestion === "true") continue;
    if (message.getBoundingClientRect().bottom <= top) continue;
    if (message.getClientRects().length === 0) continue;
    const messageId = message.dataset.messageId ?? "";
    return {
      top: view.scrollTop,
      anchor: { messageId, offset: topIn(view, message) },
    };
  }
  return { top: view.scrollTop };
};

const place = (view: HTMLElement, position: ScrollPosition | undefined) => {
  if (position === undefined) {
    view.scrollTop = view.scrollHeight;
    return;
  }
  const { anchor } = position;
  const message =
    anchor === undefined ? undefined : messageElement(view, anchor.messageId);
  if (anchor === undefined || message === undefined)
    view.scrollTop = position.top;
  else view.scrollTop += topIn(view, message) - anchor.offset;
};

/**
 * 画面を開いたときのスクロール位置を決める。
 *
 * 戻る・進むで開いたら、離れたときの位置を表示する。それ以外では、会話は一番下（最新のメッセージ。#1259）、
 * ほかの画面は何もしない。
 *
 * 描画の前に位置を合わせるので、先頭は見えない。隠れた状態で開いたら、初めて見えたときに合わせる。
 * 開いた直後に高さが変わってもその位置を保ち、次のどれかで終える。終えたあとは位置を動かさない。
 * - 利用者のスクロール・クリック・キー操作
 * - 特定の発言への移動（skip か、返り値の関数）
 * - 発言の追加・生成（CATCH_UP_MS より後）
 * - 見ていた画面が隠れたとき、または SETTLE_MS の経過
 */
export const useScrollPosition = <Details = undefined>({
  memoryKey,
  root,
  viewport,
  content,
  owner = document,
  openAtBottom = false,
  skip = false,
  revision = "",
  details,
  onRestore,
  held,
}: {
  /** 位置を覚えるキー。画面の主な領域なら、その画面のパス。undefined の間は覚えない。 */
  memoryKey: string | undefined;
  /** 利用者の操作を受け取る範囲（会話と入力欄）。省くとスクロール領域。 */
  root?: RefObject<HTMLElement | null> | undefined;
  /** スクロール領域。 */
  viewport: RefObject<HTMLElement | null>;
  /** スクロール領域の中身。 */
  content: RefObject<HTMLElement | null>;
  /** 画面を表示しているウィンドウの document。 */
  owner?: Document;
  /** 新しく開いたとき、一番下を表示するか。 */
  openAtBottom?: boolean;
  /** 特定の発言を表示するために開いたか。 */
  skip?: boolean;
  /** 発言が増えたり伸びたりすると変わる値。 */
  revision?: string;
  /** 位置と一緒に覚える表示の状態。 */
  details?: () => Details;
  /** 位置を戻す前に、一緒に覚えた表示の状態を戻す。 */
  onRestore?: (details: Details, position: ScrollPosition) => void;
  /** 位置を保っている間だけ true にする。ほかに位置を動かす処理が、譲るために見る。 */
  held?: RefObject<boolean>;
}): (() => void) => {
  const ownHeld = useRef(openAtBottom);
  const active = held ?? ownHeld;
  /** 戻している位置。undefined なら一番下を保つ。 */
  const target = useRef<{ key: string; position: ScrollPosition }>(undefined);
  /** 初めて描画された時刻。 */
  const shownAt = useRef<number>(undefined);
  /** 高さの変化と操作の監視をやめる。 */
  const release = useRef<() => void>(undefined);
  const latest = useRef({ details, onRestore, skip });
  latest.current = { details, onRestore, skip };

  const stop = useCallback(() => {
    active.current = false;
    if (target.current === undefined) return;
    finishRestore(target.current.key, target.current.position);
    target.current = undefined;
  }, [active]);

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

  const hold = useCallback(() => {
    release.current?.();
    const view = viewport.current;
    const rootEl = root === undefined ? view : root.current;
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
    let placed = 0;
    const pin = () => {
      place(view, target.current?.position);
      placed = view.scrollTop;
      size = sizeOf();
    };
    const listeners = new AbortController();
    const finish = () => {
      stop();
      release.current?.();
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
      (event) => {
        if (
          event.target === view &&
          size === sizeOf() &&
          Math.abs(view.scrollTop - placed) > TOLERANCE_PX
        )
          interacted();
      },
      options,
    );
    if (view.clientHeight > 0) pin();
    observer.observe(view);
    observer.observe(contentEl);
    release.current = () => {
      observer.disconnect();
      listeners.abort();
      release.current = undefined;
    };
  }, [root, viewport, content, owner, stop, isSeen, active]);

  useLayoutEffect(() => {
    hold();
    return () => release.current?.();
  }, [hold]);

  useLayoutEffect(() => {
    const element = viewport.current;
    // 同じ領域で別のノートなどに移った。前の画面の位置は使わない
    if (target.current !== undefined && target.current.key !== memoryKey) {
      stop();
      release.current?.();
    }
    if (memoryKey === undefined || element === null) return;
    return registerScrollView({
      key: memoryKey,
      element,
      capture: () => ({
        ...capture(element),
        details: latest.current.details?.(),
      }),
      restore: (position) => {
        // 検索結果などから開いた発言を優先する
        if (latest.current.skip) {
          finishRestore(memoryKey, position);
          return;
        }
        target.current = { key: memoryKey, position };
        active.current = true;
        shownAt.current = undefined;
        if (position.details !== undefined)
          latest.current.onRestore?.(position.details as Details, position);
        hold();
      },
    });
  }, [memoryKey, viewport, hold, stop, active]);

  return stop;
};
