/**
 * 回答の本文の、monet のタスクへのリンク（`[タスク名](task:<タスクID>)`。#363）。
 * Wiki の引用（#79）と同じく、Claude に印を書いてもらい、画面で画面内リンク（`#task-<id>`）にする。
 * フラグメントにするのは、Markdown のリンクの安全化で消されないため。
 * サーバ（システムプロンプト）と Web UI の両方で使うので、ほかに依存しない。
 */

/** Claude にタスクへのリンクの書き方を伝える指示（システムプロンプトに足す）。 */
export const TASK_LINK_INSTRUCTIONS = [
  "monet のタスクに言及するときは、タスク名を `[タスク名](task:<タスクID>)` の形のリンクにしてください。",
  "タスク ID は、ツールの結果（list_tasks・get_task など）や、参照情報（<task-context>）に含まれていたものだけを使い、推測で作らないでください。ID が分からないタスクは、名前だけを書きます。",
].join("\n");

/**
 * CoS の会話で足す指示。同じタスクに担当の会話が複数あっても、リンクごとに話題の会話を開けるようにする。
 * 会話の ID が無いリンク（以前の回答や、書き漏らし）は、開くときに文脈から選ぶ（task-link-target.ts）。
 */
export const COS_TASK_LINK_INSTRUCTIONS =
  "タスク名をリンクにして特定の担当の会話・依頼・出来事に触れるときは、その会話のchat_idを足して`[タスク名](task:<タスクID>?chat=<chat_id>)`と書きます。同じタスクでも、話題ごとにその作業をした会話のchat_idを使います。chat_idはツールの結果か知らせにあったものだけを使い、まだ会話が無い提案や、どの会話か決まらないときは付けません。";

/** 画面内リンクにしたタスクへのリンクの href。 */
export const TASK_HREF_PREFIX = "#task-";

const TASK_LINK = /\[([^\]\n]+)\]\(\s*task:([^)\s]+)\s*\)/g;
/** コード（フェンスで囲んだブロックと、インラインのコード）。書きかけのフェンスは末尾まで。 */
const CODE = /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`)/;

/** リンク先の `<タスクID>` か `<タスクID>?chat=<会話のID>`。 */
const parseTarget = (target: string) => {
  const [taskId = "", query] = target.split("?", 2);
  const chatId = /(?:^|&)chat=([^&]+)/.exec(query ?? "")?.[1];
  return { taskId, ...(chatId === undefined ? {} : { chatId }) };
};

/**
 * タスクへのリンクを画面内リンクに書き換える。知らないタスク ID（削除したタスク・推測した ID）は
 * リンクにせず、文字だけ残す。コードの中は書き換えない。書きかけ（閉じていない）の印はそのまま。
 * numbered なら、本文の何番目のリンクか（0 始まり）を href に足し、押したリンクの文脈を読めるようにする。
 */
export const linkTaskMentions = (
  text: string,
  known: ReadonlySet<string>,
  numbered = false,
): string => {
  if (!text.includes("task:")) return text;
  let index = 0;
  return text
    .split(CODE)
    .map((segment, i) =>
      // split に捕獲グループがあるので、奇数番目がコード
      i % 2 === 1
        ? segment
        : segment.replace(TASK_LINK, (_, label: string, target: string) => {
            const { taskId } = parseTarget(target);
            const n = index++;
            return known.has(taskId)
              ? `[${label}](${TASK_HREF_PREFIX}${encodeURIComponent(taskId)}${numbered ? `/${n}` : ""})`
              : label;
          }),
    )
    .join("");
};

/**
 * 画面内リンクの href から、タスク ID と、あれば本文の何番目のリンクかを取り出す。
 * Markdown の安全化でフラグメントに `user-content-` が付く（`#user-content-task-<id>`）ので、それも受け付ける。
 */
export const taskLinkFromHref = (
  href: string | undefined,
): { taskId: string; index?: number } | undefined => {
  const match = /^#(?:user-content-)?task-([^/]+)(?:\/(\d+))?$/.exec(
    href ?? "",
  );
  if (match?.[1] === undefined) return undefined;
  try {
    return {
      taskId: decodeURIComponent(match[1]),
      ...(match[2] === undefined ? {} : { index: Number(match[2]) }),
    };
  } catch {
    return undefined;
  }
};

/** 回答の中の 1 つのリンクと、その周りの文。会話を選ぶ手掛かりにする。 */
export type TaskMention = {
  taskId: string;
  /** リンクに書かれた会話の ID。 */
  chatId?: string;
  /**
   * 会話ではなくタスクそのものを指すとみられるリンク。会話の ID が無く、同じ回答のほかのリンクには
   * 付いているか、「タスク全体」などと書いてある。狭い範囲の文だけを手掛かりにする。
   */
  bare?: true;
  /** そのリンクについて述べた範囲。狭い順（節・文・行）。 */
  near: string[];
  /** 項目の親子・見出し・直前の段落。近い順。 */
  around: string[];
};

type Link = ReturnType<typeof parseTarget> & { start: number; end: number };

const linksOf = (text: string): Link[] => {
  let offset = 0;
  return text.split(CODE).flatMap((segment, i) => {
    const base = offset;
    offset += segment.length;
    return i % 2 === 1
      ? []
      : [...segment.matchAll(TASK_LINK)].map((match) => ({
          ...parseTarget(match[2] ?? ""),
          start: base + match.index,
          end: base + match.index + match[0].length,
        }));
  });
};

const MAX_CONTEXT = 1000;
/** リンクの記法は表示名だけにする。長すぎる文は先頭だけを使う。 */
const plain = (text: string) =>
  text.replace(TASK_LINK, "$1").trim().slice(0, MAX_CONTEXT);
const hasWords = (text: string) => /[\p{L}\p{N}]/u.test(text);
const indentOf = (line: string) => /^\s*/.exec(line)?.[0].length ?? 0;
const HEADING = /^#{1,6}\s/;
/** 「タスク全体」「タスクの状態」など、個別の作業ではなくタスクについて述べる言葉。 */
const WHOLE_TASK = /タスク(?:の)?(?:全体|自体|そのもの|状態)/;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s/;

/**
 * 1 つの文に複数のリンクがあるときに、そのリンクについて述べた節。
 * 「公開は[T]、検証は[T]」のように話題が前にあれば読点で、「[T]の公開と[T]の検証」のように
 * リンクのあとに話題が続く文なら次のリンクまでで区切る。
 */
const clauseOf = (text: string, from: number, to: number, link: Link) => {
  const peers = linksOf(text).filter(
    ({ start, end }) => start >= from && end <= to,
  );
  const at = peers.findIndex(({ start }) => start === link.start);
  const before = peers[at - 1];
  const after = peers[at + 1];
  const leads =
    !hasWords(text.slice(from, peers[0]?.start).replace(LIST_ITEM, "")) ||
    (peers.length > 1 && text.startsWith("の", peers[0]?.end));
  if (leads) return text.slice(link.start, after?.start ?? to);
  const comma = after
    ? text.slice(link.end, after.start).search(/[、,;；]/)
    : -1;
  return text.slice(
    before?.end ?? from,
    after ? link.end + Math.max(comma, 0) : to,
  );
};

/** 本文の index 番目のリンクと、その周りの文。番号は linkTaskMentions の numbered と同じ。 */
export const taskMentionAt = (
  text: string,
  index: number,
): TaskMention | undefined => {
  const links = linksOf(text);
  const link = links[index];
  if (link === undefined) return undefined;
  const lineStart = text.lastIndexOf("\n", link.start - 1) + 1;
  const newline = text.indexOf("\n", link.end);
  const lineEnd = newline < 0 ? text.length : newline;
  const line = text.slice(lineStart, lineEnd);
  const stop = (part: string) => part.search(/[。！？!?]/);
  let from = lineStart;
  for (
    let next = stop(text.slice(from, link.start));
    next >= 0;
    next = stop(text.slice(from, link.start))
  )
    from += next + 1;
  const end = stop(text.slice(link.end, lineEnd));
  const to = end < 0 ? lineEnd : link.end + end;

  const lines = text.split("\n");
  const row = text.slice(0, lineStart).split("\n").length - 1;
  const other = (value: string) => linksOf(value).length > 0;
  // 項目の中身（子の項目と続きの行）。ほかのリンクがある行は、そのリンクの話題とみなして除く
  const children: string[] = [];
  if (LIST_ITEM.test(line))
    for (const value of lines.slice(row + 1)) {
      if (value.trim() === "") continue;
      if (indentOf(value) <= indentOf(line)) break;
      if (!other(value)) children.push(value);
    }
  // 親の項目
  const parents: string[] = [];
  let depth = indentOf(line);
  let heading: string | undefined;
  let lead: string | undefined;
  for (const value of lines.slice(0, row).toReversed()) {
    if (value.trim() === "") continue;
    if (HEADING.test(value)) {
      heading = value;
      break;
    }
    if (LIST_ITEM.test(line) && indentOf(value) < depth) {
      parents.push(value);
      depth = indentOf(value);
    }
    // 項目の一覧の前置きか、直前の段落
    if (!LIST_ITEM.test(value) && !value.startsWith("|") && !other(value))
      lead ??= value;
  }
  const unique = (values: (string | undefined)[]) => [
    ...new Set(values.map((value) => plain(value ?? "")).filter(hasWords)),
  ];
  const sentence = text.slice(from, to);
  const bare =
    link.chatId === undefined &&
    (links.some(({ chatId }) => chatId !== undefined) ||
      WHOLE_TASK.test(sentence));
  const near = unique([
    clauseOf(text, from, to, link),
    sentence,
    bare ? undefined : line,
  ]);
  return {
    taskId: link.taskId,
    ...(link.chatId === undefined ? {} : { chatId: link.chatId }),
    ...(bare ? { bare } : {}),
    near,
    around: unique([
      children.join("\n"),
      ...parents,
      heading,
      bare ? undefined : lead,
    ])
      .filter((value) => !near.includes(value))
      .slice(0, 8),
  };
};
