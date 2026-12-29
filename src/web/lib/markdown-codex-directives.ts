import type { Element, ElementContent, Root, Text } from "hast";
import {
  type CodexDirectiveBlock,
  replaceCodexDirectives,
} from "../../chat/codex-directives.ts";

/** 記法を表示する要素の名前。marker 属性に目印を持ち、inline なら文の途中にある。 */
export const CODEX_DIRECTIVE_TAG = "codex-directive";

const MARKER = /^codexdirective[a-z0-9]+n\d+$/;
const MARKERS = /(codexdirective[a-z0-9]+n\d+)/;

/** 目印に使う、本文から推測できない文字列。 */
export const createCodexDirectiveNonce = (): string =>
  Math.random().toString(36).slice(2);

/**
 * 記法の行を、目印だけの段落に置き換える。
 * Streamdown は解析の前に書きかけの Markdown を補う（`*` などを足す）ので、その前の本文で行う。
 */
export const markCodexDirectives = (
  text: string,
  nonce: string,
): { text: string; blocks: ReadonlyMap<string, CodexDirectiveBlock> } => {
  const blocks = new Map<string, CodexDirectiveBlock>();
  return {
    text: replaceCodexDirectives(text, (block) => {
      const marker = `codexdirective${nonce}n${blocks.size}`;
      blocks.set(marker, block);
      return `\n${marker}\n`;
    }),
    blocks,
  };
};

const directiveElement = (marker: string, inline: boolean): Element => ({
  type: "element",
  tagName: CODEX_DIRECTIVE_TAG,
  properties: { marker, ...(inline ? { inline: true } : {}) },
  children: [],
});

const splitMarkers = (node: Text): (Text | Element)[] =>
  MARKERS.test(node.value)
    ? node.value
        .split(MARKERS)
        .filter((value) => value !== "")
        .map((value) =>
          MARKER.test(value)
            ? directiveElement(value, true)
            : { type: "text", value },
        )
    : [node];

const replaceMarkers = (parent: Root | Element): void => {
  parent.children = (parent.children as ElementContent[]).flatMap(
    (node): ElementContent[] => {
      if (node.type === "text") return splitMarkers(node);
      if (node.type !== "element") return [node];
      const [child] = node.children;
      if (
        node.tagName === "p" &&
        child?.type === "text" &&
        MARKER.test(child.value)
      )
        return [directiveElement(child.value, false)];
      replaceMarkers(node);
      return [node];
    },
  );
};

/**
 * 目印を要素にする。独自の要素はサニタイズで落ちるので、安全化のあとに使う。
 * 本文に閉じていない HTML（`<details>` など）があると、続く段落はその中に入るので、子孫も調べる。
 * `<title>` などのあとは段落にならず、文字列の途中に目印が残る。そこでは元の文字列を表示する。
 * 目印が本物か（markCodexDirectives が付けたものか）は、表示するときに確かめる。
 */
export const rehypeCodexDirectives = () => (tree: Root) => {
  replaceMarkers(tree);
};
