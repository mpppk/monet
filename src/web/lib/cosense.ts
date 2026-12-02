/** Cosense（Scrapbox）コードブロックのインライン要素（#410）。 */
export type CosenseInline =
  | { kind: "text"; text: string }
  | { kind: "bold"; text: string };

/** 箇条書き 1 項目。インデントが深い後続の行を children に持つ。 */
export type CosenseListItem = {
  depth: number;
  inlines: CosenseInline[];
  children: CosenseListItem[];
};

/** Cosense コードブロックのブロック要素。元の行順を保つ。 */
export type CosenseBlockNode =
  | { kind: "line"; inlines: CosenseInline[] }
  | { kind: "blank" }
  | { kind: "list"; items: CosenseListItem[] };

// [* 太字] と [[太字]] だけを太字にし、それ以外の記法は文字として残す
const BOLD_PATTERN = /\[\[([^[\]]+)\]\]|\[\* ([^[\]]+)\]/g;

/** 行内の `[* 太字]` と `[[太字]]` を太字と平文に分ける。 */
export const parseCosenseInline = (line: string): CosenseInline[] => {
  const parts: CosenseInline[] = [];
  let cursor = 0;
  for (const match of line.matchAll(BOLD_PATTERN)) {
    const raw = match[0];
    const boldText = match[1] ?? match[2];
    if (boldText === undefined || boldText.trim() === "") continue;
    if (match.index > cursor) {
      parts.push({ kind: "text", text: line.slice(cursor, match.index) });
    }
    parts.push({ kind: "bold", text: boldText });
    cursor = match.index + raw.length;
  }
  if (cursor < line.length) {
    parts.push({ kind: "text", text: line.slice(cursor) });
  }
  return parts;
};

const INDENT_PATTERN = /^[ \t\u3000]+/;

/**
 * Cosense 記法のテキストを、通常行・空行・階層付き箇条書きに分解する（#410）。
 *
 * - 行頭のスペース（半角・全角）やタブでインデントされた行は箇条書きにする
 * - インデントの文字数を深さとして、親子関係をネストした木にする
 * - 通常の行と空行は元の順序で保つ
 */
export const parseCosense = (source: string): CosenseBlockNode[] => {
  const normalized = source.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
  // コードブロック末尾に付く改行 1 つだけは除く（途中の空行はそのまま残す）
  const body = normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized;
  if (body === "") return [];

  const blocks: CosenseBlockNode[] = [];
  let currentList: CosenseListItem[] | undefined;
  let stack: CosenseListItem[] = [];

  const flushList = () => {
    if (currentList !== undefined) {
      blocks.push({ kind: "list", items: currentList });
      currentList = undefined;
      stack = [];
    }
  };

  for (const line of body.split("\n")) {
    const indentMatch = INDENT_PATTERN.exec(line);
    const depth = indentMatch === null ? 0 : indentMatch[0].length;
    const content = line.slice(depth);

    if (content === "") {
      flushList();
      blocks.push({ kind: "blank" });
      continue;
    }

    if (depth === 0) {
      flushList();
      blocks.push({ kind: "line", inlines: parseCosenseInline(content) });
      continue;
    }

    if (currentList === undefined) {
      currentList = [];
      stack = [];
    }
    while (stack.length > 0 && (stack.at(-1)?.depth ?? 0) >= depth) {
      stack.pop();
    }
    const item: CosenseListItem = {
      depth,
      inlines: parseCosenseInline(content),
      children: [],
    };
    const parent = stack.at(-1);
    if (parent === undefined) {
      currentList.push(item);
    } else {
      parent.children.push(item);
    }
    stack.push(item);
  }

  flushList();
  return blocks;
};
