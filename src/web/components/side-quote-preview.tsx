import { createPortal } from "react-dom";

/**
 * 画面上の位置にある、引用して質問した範囲（#239, #359）。メインのチャットとノートの本文で使う。
 */
export const quoteAtPoint = <T extends { range: Range }>(
  entries: readonly T[],
  x: number,
  y: number,
): T | undefined => {
  if (entries.length === 0) return undefined;
  const caret = document.caretPositionFromPoint?.(x, y);
  const node =
    caret?.offsetNode ?? document.caretRangeFromPoint?.(x, y)?.startContainer;
  const offset =
    caret?.offset ?? document.caretRangeFromPoint?.(x, y)?.startOffset ?? 0;
  if (node == null) return undefined;
  return entries.find(({ range }) => {
    try {
      return range.isPointInRange(node, offset);
    } catch {
      return false;
    }
  });
};

/** 範囲のうち、ポインターの下にある行の位置（複数行に渡るときは、その行に添える）。 */
export const lineRectAt = (range: Range, x: number, y: number) => {
  const rect =
    [...range.getClientRects()].find(
      (r) => y >= r.top && y <= r.bottom && x >= r.left && x <= r.right,
    ) ?? range.getBoundingClientRect();
  return { left: rect.left, top: rect.top, bottom: rect.bottom };
};

/**
 * 紫の破線にポインターを重ねたときの、そのサイドチャットで最初に送った質問のプレビュー（#266）。
 * 破線の行の下（画面の下端に近ければ上）に出す。押すと破線のクリックでサイドチャットを開く。
 */
export const SideQuotePreview = ({
  chatId,
  question,
  left,
  top,
  bottom,
}: {
  chatId: string;
  question: string;
  left: number;
  top: number;
  bottom: number;
}) => {
  const below = bottom + 160 < window.innerHeight;
  const width = Math.min(352, window.innerWidth - 16);
  return createPortal(
    <div
      role="tooltip"
      data-side-quote-preview={chatId}
      className="pointer-events-none fixed z-50 flex flex-col gap-1 rounded-md border bg-popover px-3 py-2 text-popover-foreground text-sm shadow-lg"
      style={{
        left: Math.max(8, Math.min(left, window.innerWidth - width - 8)),
        width,
        ...(below
          ? { top: bottom + 6 }
          : { bottom: window.innerHeight - top + 6 }),
      }}
    >
      <span className="text-muted-foreground text-xs">
        サイドで質問した内容（押すと開きます）
      </span>
      <span className="line-clamp-4 whitespace-pre-wrap break-words">
        {question === "" ? "（質問の本文はありません）" : question}
      </span>
    </div>,
    document.body,
  );
};
