/**
 * Codex が回答の本文に書く制御用記法（`::名前{属性="値"}` の 1 行）の読み取り。
 *
 * Codex のデスクトップアプリ向けの記法で、App Server は本文の文字列としてそのまま渡してくる。
 * monet では表示だけを変え、保存した本文は変えない。記法に書かれた操作も行わない。
 *
 * 意味と属性を確かめられた記法だけを受け付ける。知らない名前・属性、必須の属性が無い、値の形が違う、
 * 書きかけなどは undefined を返し、呼び出し側は元の文字列のまま表示する。
 */
import { fromMarkdown } from "mdast-util-from-markdown";
import { mathFromMarkdown } from "mdast-util-math";
import { math } from "micromark-extension-math";
import { z } from "zod";

const text = z.string().refine((value) => value.trim() !== "");
const integer = z
  .string()
  .regex(/^\d{1,9}$/)
  .transform(Number);
const webUrl = z.string().refine((value) => {
  const url = URL.parse(value);
  return url?.protocol === "https:" || url?.protocol === "http:";
});
const gitAttributes = z.strictObject({
  cwd: text,
  branch: text.optional(),
  url: webUrl.optional(),
  isDraft: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional(),
});

/** 対応する記法の名前と属性。 */
const SCHEMAS = {
  /** ブラウザ操作の終了（中断・失敗したときも同じ記法で、結果はタイトルに書かれる）。 */
  "browser-complete": z.strictObject({ title: text }),
  /** オートメーションの結果の見出しと要約。 */
  "inbox-item": z.strictObject({ title: text, summary: text.optional() }),
  /** コードの行に付けるレビューのコメント。 */
  "code-comment": z.strictObject({
    title: text,
    body: text,
    file: text,
    start: integer.optional(),
    end: integer.optional(),
    priority: integer.optional(),
    confidence: text.optional(),
  }),
  "git-stage": gitAttributes,
  "git-commit": gitAttributes,
  "git-create-branch": gitAttributes,
  "git-push": gitAttributes,
  "git-create-pr": gitAttributes,
  /** Codex が作った別のスレッド。 */
  "created-thread": z
    .strictObject({
      threadId: text.optional(),
      clientThreadId: text.optional(),
      kind: text.optional(),
    })
    .refine(
      ({ threadId, clientThreadId }) =>
        (threadId === undefined) !== (clientThreadId === undefined),
    ),
  /** Codex が作ったテンプレートのスキル。 */
  "artifact-template": z.strictObject({
    skill_name: text,
    skill_directory: text,
    display_name: text,
    artifact_kind: text,
    archive_link: text,
  }),
  /** Codex のデスクトップアプリだけが表示できる図。 */
  "codex-inline-vis": z.strictObject({ file: text, threadId: text.optional() }),
} as const;

type DirectiveName = keyof typeof SCHEMAS;
export type CodexDirective = {
  [Name in DirectiveName]: {
    name: Name;
    attributes: z.output<(typeof SCHEMAS)[Name]>;
  };
}[DirectiveName];

const NAMES = Object.keys(SCHEMAS) as DirectiveName[];
const isDirectiveName = (name: string): name is DirectiveName =>
  Object.hasOwn(SCHEMAS, name);

const VALUE = String.raw`"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'`;
const DIRECTIVE = new RegExp(
  String.raw`^::([a-z][a-z-]*)\{((?:\s*[A-Za-z_]\w*=(?:${VALUE})(?=[\s}]))*)\s*\}$`,
);
const ATTRIBUTE = new RegExp(String.raw`([A-Za-z_]\w*)=(${VALUE})`, "g");
/** 閉じていない `{…`（属性の途中で終わっているもの）。 */
const OPEN_DIRECTIVE = new RegExp(
  String.raw`^::([a-z][a-z-]*)\{(?:\s*[A-Za-z_]\w*=(?:${VALUE})(?=\s|$))*\s*(?:[A-Za-z_]\w*(?:=(?:"(?:\\.|[^"\\])*\\?|'(?:\\.|[^'\\])*\\?)?)?)?$`,
);

/** 1 行の記法を読む。対応していない・正しくない記法は undefined。 */
export const parseCodexDirective = (
  line: string,
): CodexDirective | undefined => {
  const [, name, source] = DIRECTIVE.exec(line.trim()) ?? [];
  if (name === undefined || source === undefined || !isDirectiveName(name))
    return undefined;
  const attributes = new Map<string, string>();
  for (const [, key, quoted] of source.matchAll(ATTRIBUTE)) {
    if (key === undefined || quoted === undefined || attributes.has(key))
      return undefined;
    attributes.set(key, quoted.slice(1, -1).replace(/\\(["'\\])/g, "$1"));
  }
  const parsed = SCHEMAS[name].safeParse(Object.fromEntries(attributes));
  return parsed.success
    ? ({ name, attributes: parsed.data } as CodexDirective)
    : undefined;
};

/** 対応する記法の書きかけ（ストリーミングで続きが届く可能性がある）か。 */
export const isPartialCodexDirective = (line: string): boolean => {
  const value = line.trim();
  if (/^::[a-z-]*$/.test(value))
    return NAMES.some((name) => name.startsWith(value.slice(2)));
  const name = OPEN_DIRECTIVE.exec(value)?.[1];
  return name !== undefined && isDirectiveName(name);
};

export type CodexDirectiveBlock =
  | { kind: "directive"; directive: CodexDirective; source: string }
  | { kind: "pending"; source: string };

/** 本文の表示（@streamdown/math）と同じ数式の構文で読む。`$` 1 つは数式にしない。 */
const parseMarkdown = (source: string) =>
  fromMarkdown(source, {
    extensions: [math({ singleDollarTextMath: false })],
    mdastExtensions: [mathFromMarkdown()],
  });

/** 記法の候補の行（字下げが 4 つ以上ならコード）。無ければ Markdown を解析しない。 */
const CANDIDATE = /^ {0,3}::[a-z-]*(?:\{|\s*$)/m;

/**
 * 本文のうち、最上位の段落で 1 行を占める記法を、replace が返す文字列の行に置き換える。
 * コード・数式・引用・リスト・見出しの中や、文の途中にある記法は、例や引用とみなして触らない。
 * 末尾の書きかけも pending として渡す（replace が undefined を返した行は変えない）。
 */
export const replaceCodexDirectives = (
  source: string,
  replace: (block: CodexDirectiveBlock) => string | undefined,
): string => {
  if (!CANDIDATE.test(source)) return source;
  // 改行も残して分ける（置き換えない行は元の文字列のまま返す）
  const lines = source.split(/(?<=\r\n|\r(?!\n)|\n)/);
  let changed = false;
  for (const node of parseMarkdown(source).children) {
    if (node.type !== "paragraph" || node.position === undefined) continue;
    // コード・リンク・強調などが行をまたぐときは、その途中の行を触らない
    const spans = node.children.flatMap(({ type, position }) =>
      type === "text" || type === "break" || position === undefined
        ? []
        : [[position.start.line, position.end.line] as const],
    );
    for (let n = node.position.start.line; n <= node.position.end.line; n++) {
      const raw = lines[n - 1] ?? "";
      if (spans.some(([from, to]) => from < to && from <= n && n <= to))
        continue;
      const directive = parseCodexDirective(raw);
      const block: CodexDirectiveBlock | undefined =
        directive !== undefined
          ? { kind: "directive", directive, source: raw.trim() }
          : n === lines.length && isPartialCodexDirective(raw)
            ? { kind: "pending", source: raw.trim() }
            : undefined;
      const replaced = block && replace(block);
      if (replaced === undefined) continue;
      lines[n - 1] = replaced + (/[\r\n]+$/.exec(raw)?.[0] ?? "");
      changed = true;
    }
  }
  return changed ? lines.join("") : source;
};

const GIT_LABELS = {
  "git-stage": "変更をステージ",
  "git-commit": "コミットを作成",
  "git-create-branch": "ブランチを作成",
  "git-push": "プッシュ",
  "git-create-pr": "PR を作成",
} as const;

/** 記法の見出し（一覧の抜粋と、本文の表示で使う）。 */
export const codexDirectiveLabel = (directive: CodexDirective): string => {
  switch (directive.name) {
    case "browser-complete":
    case "inbox-item":
    case "code-comment":
      return directive.attributes.title;
    case "git-create-pr":
      return directive.attributes.isDraft === true
        ? "ドラフト PR を作成"
        : GIT_LABELS[directive.name];
    case "git-stage":
    case "git-commit":
    case "git-create-branch":
    case "git-push":
      return GIT_LABELS[directive.name];
    case "created-thread":
      return directive.attributes.threadId === undefined
        ? "Codex のスレッドを準備中"
        : "Codex のスレッドを作成";
    case "artifact-template":
      return directive.attributes.display_name;
    case "codex-inline-vis":
      return "Codex の図（monet では表示できません）";
  }
};

/** 書式の無い抜粋に使う本文。記法の行を見出しだけにし、ほかは元の文字列のまま返す。 */
export const codexDirectivesToText = (source: string): string =>
  replaceCodexDirectives(source, (block) =>
    block.kind === "directive"
      ? codexDirectiveLabel(block.directive)
      : undefined,
  );

/** Codex の回答か（途中で AI を切り替えた会話でも、回答ごとに判定する）。 */
export const isCodexAnswer = (message: {
  role: string;
  metadata?: unknown;
}): boolean => {
  if (message.role !== "assistant") return false;
  const metadata = message.metadata as
    | { agent?: unknown; codex?: unknown }
    | null
    | undefined;
  // agent を記録する前に保存した回答は、Codex のターンの位置を持つかで見分ける
  return metadata?.agent === undefined
    ? metadata?.codex !== undefined
    : metadata.agent === "codex";
};
