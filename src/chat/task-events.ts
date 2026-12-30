/**
 * タスクイベント（CoS の会話に残す、タスクの状態の変更と担当の状況）の、記録と自動の報告のつながり。
 *
 * 出来事は、起きたときに記録（`data-thread-note`）へ 1 回だけ書く。自動の報告を始めるときは、対象の出来事を
 * 知らせのメッセージ（送信元が event）の entries に持たせ、同じ key の記録は表示にも AI にも重ねて出さない。
 * 記録そのものは消さないので、知らせを保存できなかったときや、知らせより前から分岐したときは、また表示される。
 * サーバと Web UI の両方で使う。
 */
import { type MessageSender, senderOf } from "./message-sender.ts";
import {
  type ThreadNoteData,
  type ThreadNoteEntry,
  threadNoteOf,
} from "./thread-note.ts";

type MessageLike = { role: string; parts: readonly unknown[] };

/** 自動の報告を始めた知らせの対象。知らせでない・対象を持たない（以前の）メッセージなら undefined。 */
export const eventEntriesOf = ({
  role,
  parts,
}: MessageLike): ThreadNoteEntry[] | undefined => {
  if (role !== "user") return undefined;
  const sender = senderOf(parts);
  return sender?.by === "event" ? sender.entries : undefined;
};

/** これから送る知らせに書いてある出来事の key。記録と重ねて AI に渡さないために使う。 */
export const askedKeysOf = (
  sender: MessageSender | undefined,
): ReadonlySet<string> =>
  new Set(sender?.by === "event" ? sender.entries?.map(({ key }) => key) : []);

/** 記録から keys の出来事を除く。一覧が空になれば undefined。 */
export const withoutEntries = (
  note: ThreadNoteData,
  keys: ReadonlySet<string>,
): ThreadNoteData | undefined => {
  if (!note.entries?.some(({ key }) => keys.has(key))) return note;
  const entries = note.entries.filter(({ key }) => !keys.has(key));
  return entries.length === 0 ? undefined : { ...note, entries };
};

export type ShownTaskEvents<T> = {
  /** あとの知らせで出す出来事を除いた記録。値が undefined なら、その記録は出さない。 */
  notes: Map<T, ThreadNoteData | undefined>;
  /** 前の知らせで出していない出来事と、出した（途切れてやり直した）件数。 */
  events: Map<T, { entries: ThreadNoteEntry[]; repeated: number }>;
};

/** 会話の中で、それぞれの出来事を 1 回だけ出すための振り分け。messages は古い順。 */
export const shownTaskEvents = <T extends MessageLike>(
  messages: readonly T[],
): ShownTaskEvents<T> => {
  const events: ShownTaskEvents<T>["events"] = new Map();
  const told = new Set<string>();
  for (const message of messages) {
    const all = eventEntriesOf(message);
    if (all === undefined) continue;
    const entries = all.filter(({ key }) => !told.has(key));
    events.set(message, { entries, repeated: all.length - entries.length });
    for (const { key } of entries) told.add(key);
  }
  const notes: ShownTaskEvents<T>["notes"] = new Map();
  // 知らせより後ろの記録は隠さないので、後ろから見て、あとにある知らせの分だけを除く
  const later = new Set<string>();
  for (const message of messages.toReversed()) {
    for (const { key } of eventEntriesOf(message) ?? []) later.add(key);
    const note =
      message.role === "assistant" ? threadNoteOf(message.parts) : undefined;
    if (note !== undefined) notes.set(message, withoutEntries(note, later));
  }
  return { notes, events };
};
