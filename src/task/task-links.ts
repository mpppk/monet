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

/** 画面内リンクにしたタスクへのリンクの href。 */
export const TASK_HREF_PREFIX = "#task-";

const TASK_LINK = /\[([^\]\n]+)\]\(\s*task:([^)\s]+)\s*\)/g;
/** コード（フェンスで囲んだブロックと、インラインのコード）。書きかけのフェンスは末尾まで。 */
const CODE = /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`)/;

/**
 * タスクへのリンクを画面内リンクに書き換える。知らないタスク ID（削除したタスク・推測した ID）は
 * リンクにせず、文字だけ残す。コードの中は書き換えない。書きかけ（閉じていない）の印はそのまま。
 */
export const linkTaskMentions = (
  text: string,
  known: ReadonlySet<string>,
): string =>
  text.includes("task:")
    ? text
        .split(CODE)
        .map((segment, i) =>
          // split に捕獲グループがあるので、奇数番目がコード
          i % 2 === 1
            ? segment
            : segment.replace(TASK_LINK, (_, label: string, id: string) =>
                known.has(id)
                  ? `[${label}](${TASK_HREF_PREFIX}${encodeURIComponent(id)})`
                  : label,
              ),
        )
        .join("")
    : text;

/**
 * 画面内リンクの href からタスク ID を取り出す。
 * Markdown の安全化でフラグメントに `user-content-` が付く（`#user-content-task-<id>`）ので、それも受け付ける。
 */
export const taskIdFromHref = (
  href: string | undefined,
): string | undefined => {
  const match = /^#(?:user-content-)?task-(.+)$/.exec(href ?? "");
  if (match?.[1] === undefined) return undefined;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return undefined;
  }
};
