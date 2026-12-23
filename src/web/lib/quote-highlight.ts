import { ORIGIN_COLORS, quoteHighlightName } from "./column-origin.ts";

/**
 * 引用して質問した範囲の下線（#239, #359）。CSS Custom Highlight API で、本文の DOM は変えずに引く。
 *
 * メインのチャットの回答と、ノートの本文（Wiki 画面・サイドパネル）が同時に引くことがあるので、
 * 引く側ごとに範囲を預かり、まとめて 1 つの Highlight にする（名前は styles.css と合わせる）。
 * 引用した質問の会話が生成中なら、生成中の Highlight に分ける。
 */

/** 通常の下線（紫の破線）。 */
export const SIDE_QUOTE_HIGHLIGHT = "monet-side-quote";
/** 生成中の下線（色の明滅と背景の光）。 */
export const SIDE_QUOTE_GENERATING_HIGHLIGHT = "monet-side-quote-generating";
/**
 * 生成中の下線がある要素に付ける属性。下線の色・背景のアニメーションは、この要素で
 * カスタムプロパティを動かして、ハイライトから参照する（::highlight() では animation が効かないため）。
 */
export const QUOTE_GENERATING_ATTRIBUTE = "data-quote-generating";

/** 会話の状態のうち、引用した範囲を「生成中」に見せるもの（承認待ちも回答はまだ終わっていない）。 */
export const isGeneratingStatus = (status: string): boolean =>
  status === "running" || status === "awaiting_approval";

export type QuoteHighlightEntry = {
  range: Range;
  generating: boolean;
  color?: number | undefined;
};

// Highlight registries are document-local, including a popped-out pane.
const ownersByDocument = new WeakMap<
  Document,
  Map<symbol, readonly QuoteHighlightEntry[]>
>();

const apply = (
  ownerDocument: Document,
  owners: Map<symbol, readonly QuoteHighlightEntry[]>,
) => {
  const view = ownerDocument.defaultView;
  if (!view || !("highlights" in view.CSS)) return;
  const all = [...owners.values()].flat();
  const set = (name: string, ranges: Range[]) => {
    if (ranges.length === 0) view.CSS.highlights.delete(name);
    else view.CSS.highlights.set(name, new view.Highlight(...ranges));
  };
  for (const [name, generating] of [
    [SIDE_QUOTE_HIGHLIGHT, false],
    [SIDE_QUOTE_GENERATING_HIGHLIGHT, true],
  ] as const) {
    set(
      name,
      all
        .filter((entry) => entry.generating === generating)
        .map((entry) => entry.range),
    );
  }
  for (let color = 1; color <= ORIGIN_COLORS; color++) {
    set(
      quoteHighlightName(color),
      all.filter((entry) => entry.color === color).map((entry) => entry.range),
    );
  }
};

/**
 * 下線を引く側（メインのチャット・ノートの本文）を 1 つ作る。set で範囲を差し替え、clear で外す。
 * container を渡すと、生成中の下線があるあいだ、その要素に QUOTE_GENERATING_ATTRIBUTE を付ける。
 */
export const createQuoteHighlighter = (container?: Element) => {
  const id = Symbol("quote-highlighter");
  const ownerDocument = container?.ownerDocument ?? document;
  const owners =
    ownersByDocument.get(ownerDocument) ??
    new Map<symbol, readonly QuoteHighlightEntry[]>();
  ownersByDocument.set(ownerDocument, owners);
  const mark = (generating: boolean) =>
    container?.toggleAttribute(QUOTE_GENERATING_ATTRIBUTE, generating);
  return {
    set: (entries: readonly QuoteHighlightEntry[]) => {
      if (entries.length === 0) owners.delete(id);
      else owners.set(id, entries);
      mark(entries.some((entry) => entry.generating));
      apply(ownerDocument, owners);
    },
    clear: () => {
      owners.delete(id);
      mark(false);
      apply(ownerDocument, owners);
    },
  };
};
