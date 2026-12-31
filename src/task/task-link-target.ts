/**
 * CoS の回答のタスクへのリンクから、どの会話を開くかを選ぶ。
 *
 * 手掛かりを確かなものから順に当て、候補を 1 つまで絞る。更新順は使わない（あとから会話が動いても、
 * 同じリンクの行き先が変わらないように）。
 *
 * 1. リンクに書かれた会話の ID
 * 2. リンクのすぐ近くの文にある、会話・依頼の ID、アクション名・会話の名前、内容の言葉
 * 3. その回答のきっかけになった出来事・送信・依頼が指す会話
 * 4. 項目の親子・見出し・直前の段落と、利用者の質問
 *
 * まだ会話の無い提案も候補に入れ、ほかの会話と取り違えないようにする。提案を指すリンクと、
 * タスク全体を指すなどで 1 つに決まらないリンクは、会話を開かずにタスクの画面に任せる。
 */
import { and, asc, desc, eq, lte } from "drizzle-orm";
import { senderOf } from "../chat/message-sender.ts";
import { questionTextOf } from "../chat/quote.ts";
import type { Db } from "../db/index.ts";
import {
  chats,
  cosDelegations as jobs,
  messages,
  tasks,
  threadWorkSummaries,
} from "../db/schema.ts";
import { activeTask, spoken, worker } from "./cos-delegations.ts";
import type { TaskMention } from "./task-links.ts";

export type LinkMention = {
  taskId: string;
  messageId?: string | undefined;
  chatId?: string | undefined;
  bare?: boolean | undefined;
} & Pick<TaskMention, "near" | "around">;

type Candidate = {
  /** 会話の ID。まだ会話の無い提案なら null。 */
  chatId: string | null;
  /** 会話とその依頼の ID。 */
  ids: string[];
  /** 会話の名前とアクション名。 */
  names: string[];
  /** 依頼の本文や回答など、内容を表す文。 */
  body: string;
};

const BODY_LENGTH = 1500;
/** どの会話の話にも出てくる言葉。一致しても手掛かりにしない。 */
const GENERIC =
  /タスク|スレッド|会話|担当|依頼|作業|回答|報告|確認|状況|状態|現在|予定|対応|未着手|進行中|要確認|保留|完了|終了|開始|承認|待ち/g;

/** 比べるための形。記号と空白は区切りにする。 */
const normalize = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
const compact = (text: string) => normalize(text).replaceAll(" ", "");

/** 英数字は語ごと、日本語は 2 文字ずつ。ひらがなだけの組は、助詞などが多いので使わない。 */
const wordsOf = (text: string): Set<string> =>
  new Set(
    normalize(text)
      .match(/[a-z0-9]+|[^a-z0-9 ]+/g)
      ?.flatMap((run) =>
        /^[a-z0-9]/.test(run)
          ? run.length > 1
            ? [run]
            : []
          : [...run].flatMap((char, i, all) => {
              const pair = char + (all[i + 1] ?? "");
              return i + 1 < all.length && !/^\p{Script=Hiragana}+$/u.test(pair)
                ? [pair]
                : [];
            }),
      ),
  );

/** 名前に出た言葉は、本文に出た言葉より強い手掛かりとして数える。 */
const NAME_WEIGHT = 3;
const MIN_SCORE = 3;
/** 1 番の点のこの割合に届く候補は、差が付いていないとみなして残す。 */
const CLOSE = 0.5;

/** 文に合う候補だけを残す。手掛かりが無ければ、そのまま返す。 */
const narrow = (
  pool: Candidate[],
  text: string,
  taskName: string,
): Candidate[] => {
  if (pool.length < 2) return pool;
  const byId = pool.filter(({ ids }) => ids.some((id) => text.includes(id)));
  if (byId.length) return byId;

  // タスク名はどの会話にも当てはまるので、手掛かりから除く
  const task = compact(taskName);
  const whole = compact(text);
  const rest = task ? whole.replaceAll(task, " ") : whole;
  const named = pool.map((candidate) => ({
    candidate,
    names: candidate.names
      .map(compact)
      .filter(
        (name) =>
          name.length > 1 &&
          name !== task &&
          (task && name.includes(task) ? whole : rest).includes(name),
      ),
  }));
  const found = named.flatMap(({ names }) => names);
  // 「公開」と「公開の検証」のように、ほかの名前の一部でしかない一致は除く
  const byName = named.filter(({ names }) =>
    names.some(
      (name) => !found.some((other) => other !== name && other.includes(name)),
    ),
  );
  if (byName.length) {
    const kept = byName.map(({ candidate }) => candidate);
    if (kept.length < pool.length) return narrow(kept, text, taskName);
  }

  const words = wordsOf(
    normalize(text)
      .replaceAll(normalize(taskName) || "\n", " ")
      .replace(GENERIC, " "),
  );
  const indexed = pool.map((candidate) => ({
    candidate,
    names: wordsOf(candidate.names.join("\n")),
    body: wordsOf(candidate.body),
  }));
  const scores = indexed.map(() => 0);
  for (const word of words) {
    const hits = indexed.map(({ names, body }) =>
      names.has(word) ? NAME_WEIGHT : body.has(word) ? 1 : 0,
    );
    const count = hits.filter(Boolean).length;
    // 全部の候補に出る言葉は 0、1 つにだけ出る言葉は 1
    const rarity = (pool.length - count) / (pool.length - 1);
    hits.forEach((hit, i) => {
      scores[i] = (scores[i] ?? 0) + hit * rarity;
    });
  }
  const top = Math.max(...scores);
  return top < MIN_SCORE
    ? pool
    : pool.filter((_, i) => (scores[i] ?? 0) >= top * CLOSE);
};

/** リンクのある回答の、時刻と直前の質問。生成中でまだ保存していなければ、会話の最後の質問。 */
const turnOf = (db: Db, sourceId: string, messageId: string | undefined) => {
  const answer = messageId
    ? db
        .select()
        .from(messages)
        .where(and(eq(messages.id, messageId), eq(messages.chatId, sourceId)))
        .get()
    : undefined;
  const question = db
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.chatId, sourceId),
        eq(messages.role, "user"),
        answer ? lte(messages.seq, answer.seq) : undefined,
      ),
    )
    .orderBy(desc(messages.seq))
    .get();
  return { answer, question, at: answer?.createdAt ?? new Date() };
};

/**
 * 回答のきっかけになった出来事と、回答の中のツールの指定にある ID。結果の一覧と、
 * 状況を読んだだけの会話は、話題とは限らないので使わない。
 */
const mentionedIds = ({ answer, question }: ReturnType<typeof turnOf>) => {
  const sender = question ? senderOf(question.parts) : undefined;
  const inputs = (answer?.parts ?? []).map((value) => {
    const part = value as { toolName?: unknown; input?: unknown } | null;
    return String(part?.toolName ?? "").endsWith("cos_tasks")
      ? ""
      : JSON.stringify(part?.input ?? "");
  });
  return [
    ...(sender?.by === "event" ? sender.targets : []).map(
      ({ chatId }) => chatId ?? "",
    ),
    ...inputs,
  ].join("\n");
};

const candidatesOf = (db: Db, env: string, taskId: string) =>
  db
    .select({
      id: chats.id,
      title: chats.title,
      branchTitle: chats.branchTitle,
      parentId: chats.parentId,
      groupId: chats.groupId,
      taskName: tasks.name,
      summary: threadWorkSummaries.summary,
      summaryAt: threadWorkSummaries.updatedAt,
    })
    .from(chats)
    .innerJoin(tasks, eq(tasks.id, chats.taskId))
    .leftJoin(threadWorkSummaries, eq(threadWorkSummaries.chatId, chats.id))
    // CoS が扱える会話と同じ条件（同じ環境で、アーカイブ・ノートについての会話などを除く）
    .where(and(worker, activeTask(env), eq(tasks.id, taskId)))
    .orderBy(asc(chats.createdAt), asc(chats.id))
    .all();

/** 会話の最初の質問と、回答の時点での最後の質問・回答。 */
const talkOf = (db: Db, chatId: string, at: Date) => {
  const read = (role: "user" | "assistant", first = false) =>
    db
      .select({ parts: messages.parts })
      .from(messages)
      .where(
        and(
          eq(messages.chatId, chatId),
          eq(messages.role, role),
          lte(messages.createdAt, at),
          spoken,
        ),
      )
      .orderBy(first ? asc(messages.seq) : desc(messages.seq))
      .get();
  return [read("user", true), read("user"), read("assistant")].map((row) =>
    row ? questionTextOf(row.parts).slice(0, BODY_LENGTH) : "",
  );
};

/** 開く会話の ID。対応する会話が無い・決まらなければ null。 */
export const linkTargetOf = (
  db: Db,
  env: string,
  sourceId: string,
  mention: LinkMention,
): string | null => {
  const rows = candidatesOf(db, env, mention.taskId);
  const [first] = rows;
  if (first === undefined) return null;
  if (rows.some(({ id }) => id === mention.chatId))
    return mention.chatId ?? null;

  const turn = turnOf(db, sourceId, mention.messageId);
  const requests = db
    .select()
    .from(jobs)
    .where(
      and(
        eq(jobs.environmentId, env),
        eq(jobs.taskId, mention.taskId),
        // 回答のあとに頼んだ作業は、回答の話題ではない
        lte(jobs.createdAt, turn.at.getTime()),
      ),
    )
    .orderBy(desc(jobs.createdAt))
    .all()
    .map((row) => ({
      ...row,
      // 既存の会話に頼む提案は、始める前でもその会話の話題
      chatId: row.chatId ?? row.proposal.chat_id ?? null,
      fromTurn: row.questionId === turn.question?.id,
    }));
  const bodyOf = ({ proposal }: (typeof requests)[number]) =>
    [proposal.prompt, proposal.background, proposal.completion].map((text) =>
      text.slice(0, BODY_LENGTH),
    );
  let pool: Candidate[] = [
    ...rows.map((row) => {
      const own = requests.filter(({ chatId }) => chatId === row.id);
      return {
        chatId: row.id,
        ids: [row.id, ...own.map(({ id }) => id)],
        names: [
          row.title,
          row.branchTitle ?? "",
          ...own.map(({ proposal }) => proposal.title),
        ],
        body: [
          ...own.flatMap(bodyOf),
          row.summary && row.summaryAt && row.summaryAt <= turn.at
            ? row.summary.slice(0, BODY_LENGTH)
            : "",
          ...talkOf(db, row.id, turn.at),
        ].join("\n"),
      };
    }),
    // 見送り・取り下げの済んだ提案は、その回答で登録したものだけを話題の候補にする
    ...requests
      .filter(
        ({ chatId, dismissed, fromTurn }) =>
          chatId === null && (!dismissed || fromTurn),
      )
      .map((row) => ({
        chatId: null,
        ids: [row.id],
        names: [row.proposal.title],
        body: bodyOf(row).join("\n"),
      })),
  ];
  const { taskName } = first;
  for (const text of mention.near) pool = narrow(pool, text, taskName);

  const mentioned = mentionedIds(turn);
  const involved = pool.filter(
    ({ chatId, ids }) =>
      // タスクそのものを指すリンクは、回答のきっかけになった会話の話題とは限らない
      !(mention.bare && chatId !== null) &&
      ids.some(
        (value) =>
          mentioned.includes(value) ||
          requests.some(({ id, fromTurn }) => fromTurn && id === value),
      ),
  );
  if (involved.length) pool = involved;

  const asked =
    !mention.bare &&
    turn.question &&
    senderOf(turn.question.parts)?.by !== "event"
      ? questionTextOf(turn.question.parts).slice(0, BODY_LENGTH)
      : "";
  for (const text of [...mention.around, asked])
    pool = narrow(pool, text, taskName);

  const left = rows.filter(({ id }) =>
    pool.some(({ chatId }) => chatId === id),
  );
  // タスクに会話が 1 つだけなら、提案の話だと分かったとき以外はその会話を開く
  if (rows.length > 1 && left.length < pool.length) return null;
  // 同じスレッドの中で分岐した会話どうしなら、最後に依頼した会話か、元の会話を開く
  if (new Set(left.map(({ groupId }) => groupId)).size !== 1) return null;
  const ids = new Set(left.map(({ id }) => id));
  return (
    requests.find(({ chatId }) => chatId !== null && ids.has(chatId))?.chatId ??
    left.find(({ parentId }) => parentId === null)?.id ??
    left[0]?.id ??
    null
  );
};
