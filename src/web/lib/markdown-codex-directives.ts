import type { Element, Root } from "hast";
import {
  type CodexDirectiveBlock,
  replaceCodexDirectives,
} from "../../chat/codex-directives.ts";

/** 記法を表示する要素の名前。marker 属性に目印を持つ。 */
export const CODEX_DIRECTIVE_TAG = "codex-directive";

const MARKER = /^codexdirective[a-z0-9]+n\d+$/;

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

const replaceMarkers = <T extends Root | Element>(parent: T): void => {
  parent.children = parent.children.map((node) => {
    if (node.type !== "element") return node;
    const [child] = node.children;
    if (
      node.tagName !== "p" ||
      child?.type !== "text" ||
      !MARKER.test(child.value)
    ) {
      replaceMarkers(node);
      return node;
    }
    return {
      type: "element",
      tagName: CODEX_DIRECTIVE_TAG,
      properties: { marker: child.value },
      children: [],
    } satisfies Element;
  }) as T["children"];
};

/**
 * 目印の段落を要素にする。独自の要素はサニタイズで落ちるので、安全化のあとに使う。
 * 本文に閉じていない HTML（`<details>` など）があると、続く段落はその中に入るので、子孫も調べる。
 * 目印が本物か（markCodexDirectives が付けたものか）は、表示するときに確かめる。
 */
export const rehypeCodexDirectives = () => (tree: Root) => {
  replaceMarkers(tree);
};
