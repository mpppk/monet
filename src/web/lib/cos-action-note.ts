import {
  THREAD_NOTE_ACTION_KINDS,
  type ThreadNoteAction,
  type ThreadNoteEntry,
} from "../../chat/thread-note.ts";

/** 「アクション名」に続ける言葉。 */
export const COS_ACTION_PHRASES: Record<ThreadNoteAction["kind"], string> = {
  started: "を開始",
  failed: "の開始に失敗",
  dismissed: "を見送り",
  restored: "の取り下げを元に戻した",
  held: "を確認待ちに戻した",
  waiting: "は前提の完了を待っています",
  resumed: "の続きを自動で再開",
  unwaited: "の前提待ちを終了",
  achieved: "は別の会話で達成済みのため整理",
};

/** #1274 より前の記録の、本文の始まり。 */
const LABELS: Record<ThreadNoteAction["kind"], RegExp> = {
  started: /^開始（(?:手動|自動委任|CoS が確認なしで開始)(?:・予約)?）: /,
  failed: /^開始失敗（(?:手動|自動委任|CoS が確認なしで開始)）: /,
  dismissed: /^見送り: /,
  restored: /^取り下げを元に戻した: /,
  held: /^CoS が登録した開始を確認待ちに戻した: /,
  waiting: /^前提待ち: /,
  resumed: /^前提の完了後に再開(?:（予約）)?: /,
  unwaited: /^前提待ちを終了: /,
  achieved: /^達成済みのため整理: /,
};

const isKind = (value: unknown): value is ThreadNoteAction["kind"] =>
  THREAD_NOTE_ACTION_KINDS.some((kind) => kind === value);

/** 保存された値は型どおりとは限らない（読み込むときに、記録ごと捨てないようここで確かめる）。 */
const isAction = (action: ThreadNoteAction): boolean =>
  typeof action === "object" &&
  action !== null &&
  isKind(action.kind) &&
  typeof action.title === "string" &&
  (action.taskName === undefined || typeof action.taskName === "string") &&
  (action.reason === undefined || typeof action.reason === "string");

/**
 * 文字列だけで保存された記録を読む。「 / 」で区切った並びが、書き込むときの形
 * （アクション名 / タスク / 理由か根拠）と一致するときだけ値を返す。
 */
const parse = ({
  key,
  text,
}: ThreadNoteEntry): ThreadNoteAction | undefined => {
  const kind = key.slice(key.lastIndexOf(":") + 1);
  if (!isKind(kind)) return undefined;
  const label = LABELS[kind].exec(text)?.[0];
  if (label === undefined) return undefined;
  const [title, task, ...others] = text.slice(label.length).split(" / ");
  const taskName = /^(?:新規)?タスク「(.+)」$/.exec(task ?? "")?.[1];
  if (!title || taskName === undefined) return undefined;
  const rest = others.join(" / ");
  if (kind === "failed" || kind === "held") {
    const reason = /^理由: (.+)$/s.exec(rest)?.[1];
    return reason === undefined ? undefined : { kind, title, taskName, reason };
  }
  const expected =
    kind === "started" && label.includes("CoS")
      ? /^根拠の発言「.*」$/s.test(rest)
      : others.length === 0;
  return expected ? { kind, title, taskName } : undefined;
};

/** 推奨アクションの記録 1 件を、短く出すための値。確実に読み取れなければ undefined（元の文のまま出す）。 */
export const cosActionOf = (
  entry: ThreadNoteEntry,
): ThreadNoteAction | undefined =>
  entry.action === undefined
    ? parse(entry)
    : isAction(entry.action)
      ? entry.action
      : undefined;
