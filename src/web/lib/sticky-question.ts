/**
 * 最後の送信メッセージをターン内の上端に固定するかの判定（#853）。
 *
 * - 本文が折り返しを含めて 3 行相当以内
 * - かつ、固定する領域全体がチャット表示領域の高さの 20% 以内
 * の両方を満たす場合のみ固定する。
 */

export const MAX_STICKY_QUESTION_LINES = 3;
export const MAX_STICKY_QUESTION_VIEWPORT_RATIO = 0.2;
/** サブピクセル丸め誤差の許容幅（px）。 */
const HEIGHT_EPSILON_PX = 1;

/** `getComputedStyle` の lineHeight / fontSize から 1 行の高さを px で求める。 */
export const parseLineHeightPx = (
  lineHeight: string,
  fontSize: string,
): number => {
  const parsedLineHeight = Number.parseFloat(lineHeight);
  if (Number.isFinite(parsedLineHeight) && parsedLineHeight > 0) {
    return parsedLineHeight;
  }
  const parsedFontSize = Number.parseFloat(fontSize);
  if (Number.isFinite(parsedFontSize) && parsedFontSize > 0) {
    return parsedFontSize * 1.5;
  }
  return 24;
};

export type StickyQuestionMetrics = {
  /** 固定した状態のメッセージ領域全体の高さ（px）。 */
  stickyContainerHeight: number;
  /** チャット表示領域（スクロールコンテナ）の高さ（px）。 */
  viewportHeight: number;
  /** 本文要素の正味コンテンツ高さ（padding / border を除く px）。本文が無い場合は undefined。 */
  bodyContentHeight?: number | undefined;
  /** 本文要素の 1 行の高さ（px）。本文が無い場合は undefined。 */
  lineHeight?: number | undefined;
  /** 編集用テキストエリアが表示中か。 */
  editing?: boolean | undefined;
};

/** 計測した描画高さから、最後の送信メッセージを上端に固定してよいか判定する（#853）。 */
export const shouldStickLastQuestion = (
  metrics: StickyQuestionMetrics,
): boolean => {
  if (metrics.editing === true) return false;
  if (
    !Number.isFinite(metrics.viewportHeight) ||
    metrics.viewportHeight <= 0 ||
    !Number.isFinite(metrics.stickyContainerHeight) ||
    metrics.stickyContainerHeight <= 0
  ) {
    return false;
  }
  const maxViewportHeight =
    metrics.viewportHeight * MAX_STICKY_QUESTION_VIEWPORT_RATIO +
    HEIGHT_EPSILON_PX;
  if (metrics.stickyContainerHeight > maxViewportHeight) {
    return false;
  }
  if (
    metrics.bodyContentHeight !== undefined &&
    metrics.lineHeight !== undefined &&
    metrics.lineHeight > 0
  ) {
    const maxBodyHeight =
      metrics.lineHeight * MAX_STICKY_QUESTION_LINES + HEIGHT_EPSILON_PX;
    if (metrics.bodyContentHeight > maxBodyHeight) {
      return false;
    }
  }
  return true;
};

/** 固定時（`py-2`）に追加される上下パディングの合計（px）。 */
const STICKY_VERTICAL_PADDING_PX = 16;

/** DOM 要素から実描画高さを計測して固定可否を判定する（#853）。 */
export const measureStickyLastQuestion = (
  questionEl: HTMLElement,
  viewportEl: HTMLElement,
  currentlySticky: boolean,
): boolean => {
  if (questionEl.querySelector("textarea") !== null) {
    return false;
  }
  const viewportHeight = viewportEl.clientHeight;
  const rawHeight = questionEl.getBoundingClientRect().height;
  // 非固定時は、固定したときに加わる py-2 分を見込んで判定し、境界付近の振動を防ぐ
  const stickyContainerHeight =
    rawHeight + (currentlySticky ? 0 : STICKY_VERTICAL_PADDING_PX);
  const bodyEl = questionEl.querySelector<HTMLElement>(
    "[data-user-message-body]",
  );
  if (bodyEl === null) {
    return shouldStickLastQuestion({
      stickyContainerHeight,
      viewportHeight,
    });
  }
  const style = getComputedStyle(bodyEl);
  const lineHeight = parseLineHeightPx(style.lineHeight, style.fontSize);
  const paddingY =
    (Number.parseFloat(style.paddingTop) || 0) +
    (Number.parseFloat(style.paddingBottom) || 0);
  const borderY =
    (Number.parseFloat(style.borderTopWidth) || 0) +
    (Number.parseFloat(style.borderBottomWidth) || 0);
  const bodyContentHeight = Math.max(
    0,
    bodyEl.getBoundingClientRect().height - paddingY - borderY,
  );
  return shouldStickLastQuestion({
    stickyContainerHeight,
    viewportHeight,
    bodyContentHeight,
    lineHeight,
  });
};
