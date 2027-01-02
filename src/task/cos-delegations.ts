import { isDeepStrictEqual } from "node:util";
import { Result } from "@praha/byethrow";
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  type SQLWrapper,
  sql,
} from "drizzle-orm";
import * as z from "zod";
import { ASK_USER_QUESTION_TOOL } from "../chat/ask-user-question.ts";
import {
  BRANCH_SUMMARY_PART,
  MERGE_RECEIPT_PART,
} from "../chat/branch-summary.ts";
import type { ChatMessageMetadata, TurnOrigin } from "../chat/chat-service.ts";
import { isCos } from "../chat/cos.ts";
import { type MessageSender, SENDER_PART } from "../chat/message-sender.ts";
import { questionTextOf } from "../chat/quote.ts";
import {
  COS_ACTION_NOTE_TITLE,
  THREAD_NOTE_PART,
} from "../chat/thread-note.ts";
import { excerptOf } from "../chat/thread-preview.ts";
import { DatabaseError } from "../db/chat-repository.ts";
import type { Db } from "../db/index.ts";
import {
  type ChatRow,
  type ChatStatus,
  chats,
  environments,
  cosDelegations as jobs,
  messages,
  queuedMessages,
  TASK_STATUSES,
  type TaskRow,
  tags,
  taskChecklistItems,
  taskLinks,
  tasks,
  taskTags,
  threadWorkSummaries,
} from "../db/schema.ts";
import type { TaskRepository } from "../db/task-repository.ts";
import {
  type Achieved,
  achievedSchema,
  completionItems,
  noticeOf,
  verifyAchieved,
} from "./cos-achieved.ts";
import {
  readAuto,
  releaseAuto,
  saveAuto,
  startsRequested,
} from "./cos-auto-entries.ts";
import { routineWaitOf } from "./cos-routine-wait.ts";
import { evidenceProblem, MAX_STARTS_PER_ANSWER } from "./cos-start.ts";
import {
  inspectWorktree,
  matchesWorktree,
  prepareWorktree,
  type Workspace,
  worktreeBase,
} from "./git-worktree.ts";
import {
  MAX_PREREQUISITES,
  prerequisitesOf,
  type SavedIds,
  sameIds,
  toIds,
} from "./prerequisite-ids.ts";
import { queueRevision } from "./queue-revision.ts";
import { type OpenReplies, openReplies } from "./reply-inbox.ts";
import { toOffsetIso } from "./snooze.ts";
import { type LinkMention, linkTargetOf } from "./task-link-target.ts";
import { appendThreadNote } from "./thread-notes.ts";
import type { createThreadSubmit } from "./thread-requests.ts";

const field = z.string().trim().min(1).max(2000);
export const proposalSchema = z
  .object({
    task_id: z.string().min(1).optional(),
    new_task: z.string().trim().min(1).max(100).optional(),
    chat_id: z.string().min(1).optional(),
    title: z.string().trim().min(1).max(100),
    prompt: z.string().trim().min(1).max(12000),
    background: field,
    sources: field,
    completion: field,
    exclusions: field,
    after_task_ids: z
      .array(z.string().min(1))
      .max(MAX_PREREQUISITES)
      .optional(),
    after_reason: z.string().trim().min(1).max(200).optional(),
  })
  .strict();
type ProposalContent = z.infer<typeof proposalSchema>;
/** 提案の JSON に足す項目。どれも持たない以前の提案は、書き換えも取り下げもしていないものとして扱う。 */
export type Proposal = ProposalContent & {
  /** 前提タスクを 1 件だけ指定できた頃の値。読むときは prerequisitesOf を使う。 */
  after_task_id?: string;
  workspace?: Workspace;
  /** CoS による書き換え（#1230）。比べられるように、直前の版だけを残す。 */
  revision?: {
    number: number;
    /** 提案の ID。同じ書き換えをした別の提案と JSON が一致して、一意制約に当たるのを防ぐ。 */
    of: string;
    previous: ProposalContent;
    /** 書き換えで自動委任を解除し、まだ登録し直していない。 */
    autoReleased: boolean;
    /** 書き換えた日時。#1347 より前の書き換えには無い。 */
    at?: number;
  };
  /** CoS による取り下げ。利用者の見送りは dismissed だけで、これを持たない。 */
  withdrawn?: {
    reason: string;
    at: number;
    autoReleased: boolean;
    /** 別の会話で達成済みと確かめて外したときの根拠（#1347）。 */
    achieved?: Achieved;
  };
  /** 利用者が取り下げから戻した日時。あれば、達成済みとして自動では外さない（#1347）。 */
  restoredAt?: number;
  /** 書き換え・取り下げで解除した自動委任に、利用者が選んでいた前提タスク。登録し直すときの初期値にする。 */
  selectedAfter?: SavedIds;
  /** 同じく、利用者が選んでいた worktree を使うかどうか。 */
  selectedWorktree?: boolean;
  /** 開始に失敗するまでに作ったタスク。依頼先を変えてから戻しても、重複して作らない。 */
  createdTaskId?: string;
  /** CoS が確認なしで開始を登録した根拠（#1254）。書き換え・手動の開始・利用者による登録で外す。 */
  start?: { quote: string; questionId: string };
  /**
   * CoS が登録した開始を利用者が取り消したときの、登録した質問と、
   * 会話の最新の質問・予約。どれも取り消しより前の発言なので、その回答ではどの作業も登録し直さない。
   */
  startCancelled?: string[];
  /** CoS が登録した開始を、始まる前に確認待ちへ戻した理由。 */
  startHeld?: string;
  /** 送信したあとで、依頼を登録した回答が再生成・編集でやり直された。 */
  superseded?: true;
  /**
   * 送信したあとで、担当が前提の完了を待っている。全部そろったら、同じ担当に続きを一度だけ送って外す。
   * id は続きの質問の id にもなり、重ねて送られるのを防ぐ。
   */
  waiting?: {
    id: string;
    after: string[];
    /** 前提待ちを登録した回答の質問。止められたら待つのをやめる。 */
    questionId: string;
    note?: string;
    /** 続きを送れなかった理由。あれば自動では送り直さない。 */
    error?: string;
  };
  /** 担当に送った質問の id（#1244）。この依頼への回答かを見分ける。 */
  messageId?: string;
};
export const revisionOf = (p: Proposal) => p.revision?.number ?? 0;
const contentOf = ({
  workspace: _workspace,
  revision: _revision,
  withdrawn: _withdrawn,
  restoredAt: _restoredAt,
  selectedAfter: _selectedAfter,
  selectedWorktree: _selectedWorktree,
  createdTaskId: _createdTaskId,
  start: _start,
  startHeld: _startHeld,
  startCancelled: _startCancelled,
  superseded: _superseded,
  messageId: _messageId,
  waiting: _waiting,
  after_task_id,
  after_task_ids,
  ...content
}: Proposal): ProposalContent => {
  const ids = prerequisitesOf({ after_task_id, after_task_ids });
  return { ...content, ...(ids.length ? { after_task_ids: ids } : {}) };
};
/** 提案の内容が同じか。前提の並びの違いは無視する。 */
const sameContent = (a: ProposalContent, b: ProposalContent) =>
  sameIds(prerequisitesOf(a), prerequisitesOf(b)) &&
  isDeepStrictEqual(
    { ...a, after_task_ids: undefined },
    { ...b, after_task_ids: undefined },
  );

export const scopeSchema = z
  .object({
    task_id: z.string().min(1).optional(),
    proposal_id: z.string().min(1).optional(),
    chat_id: z.string().min(1).optional(),
    offset: z.number().int().nonnegative().optional(),
    archived: z.boolean().optional(),
    task_ids: z.array(z.string().min(1)).min(1).max(20).optional(),
    status: z
      .array(z.enum([...TASK_STATUSES, "unfinished"]))
      .min(1)
      .optional(),
  })
  .strict();
/** 自動委任で、開始の直前に作った worktree か、作れなかった理由。 */
export type Prepared =
  | { cwd: string; workspace: Workspace }
  | { error: string };
// 登録・書き換え・取り下げを 1 つのツールで受ける。定義は毎回コンテキストに載るため、ツールを増やさない。
export const proposeSchema = proposalSchema
  .partial()
  .extend({
    proposal_id: z.string().min(1).optional(),
    withdraw_reason: z.string().trim().min(1).max(300).optional(),
    chat_id: z.string().min(1).nullable().optional(),
    after_task_ids: z
      .array(z.string().min(1))
      .max(MAX_PREREQUISITES)
      .nullable()
      .optional(),
    after_task_id: z
      .string()
      .min(1)
      .nullable()
      .optional()
      .describe("旧形式。after_task_ids を使う"),
    after_reason: z.string().trim().min(1).max(200).nullable().optional(),
    start_quote: z.string().trim().min(1).max(500).optional(),
    achieved: achievedSchema.optional(),
  })
  .strict();
export const COS_TASKS_DESCRIPTION =
  "この環境のタスクの一覧。各タスクの status は仕事の状態、workers は会話ごとの状況（omitted_workers は省いた会話の数）で、state の「回答終了」は仕事の完了を意味しない。last_answer は最後の回答の短い要約、open_questions は確認できた未回答の質問の数（無くても質問が無いとは限らない）、queued は予約の件数。progress は抜粋なので、書き換える前に task_id で全文を読む。details_omitted は workers と progress を省いた印。status（複数可。unfinished は完了以外）で tasks だけを絞り込める。この会話の未開始の提案（proposals）と依頼先の会話の予約（queues。paused は一時停止中）も返す。一覧で足りなければ、task_ids に必要なタスクだけをまとめて指定して詳細（description は目的・完了条件）を読む（20 件まで。remaining_task_ids があれば続けて指定）。task_id は 1 件の進捗・関連リンク・会話の状態と回答、proposal_id は未開始の提案の全文、chat_id はその会話の最後の質問と回答の全文（続きは next_offset を offset に指定）、archived: true はアーカイブ済みのタスクの一覧。";
const PROPOSE_WORK =
  "作業を提案する。新規は title・prompt・background・sources・completion・exclusions と、同じ環境の task_id または new_task（新規タスク名）の一方が必須。task_id は、目的と完了条件が依頼に合うタスク（同じ目的の続き・検証・修正なら完了済みでもよい）か、利用者が指定したタスクにする。同じ画面やキーワードに関わるだけのタスクは使わず、別々に完了を判断できる独立した目的は、合うタスクがなければ目的ごとに new_task に分ける。同じ目的のタスクか未開始の提案があれば、重ねて作らない。タスクを決めたあと、独立した新しい作業では、タスクに会話があっても chat_id を省く（開始時に、そのタスクに新しいスレッドを 1 つ作る。ほかの会話の内容は伝わらないので、必要な背景を background と sources に書く）。前に頼んだ作業の続き・修正では、その作業をした元の会話の chat_id を指定する。先に終わっている必要がある作業があるときだけ、前提の既存タスクをすべて after_task_ids、理由を after_reason に指定（全部の完了を待つ。「全タスク完了後」なら、cos_tasks で確かめた対象を 1 件ずつ列挙し、依頼先自身は除く）。未開始の提案を書き換えるときは proposal_id と変える項目だけを渡す（after_task_ids は一覧ごと置き換え。chat_id・after_task_ids・after_reason は null で外せる）。取り下げるときは proposal_id と withdraw_reason だけを渡す。";
export const PROPOSE_WORK_DESCRIPTION = `${PROPOSE_WORK}利用者の開始操作まで実行しない。`;
/** はっきり依頼した作業を確認なしで開始する環境での説明（#1254）。 */
export const PROPOSE_WORK_START_DESCRIPTION = `${PROPOSE_WORK}利用者が実行をはっきり頼んだ作業だけ、根拠にした今回の利用者の発言を start_quote にそのまま抜き出すと、確認なしで開始を登録する（登録済みの提案は proposal_id と start_quote だけでよい）。start_quote が無ければ、利用者の開始操作まで実行しない。`;
/** 一覧で返す件数の上限。 */
const MAX_LISTED = 50;
const MAX_ARCHIVED = 200;
const MAX_WITHDRAWN = 20;
const MAX_FINISHED = 50;
/** 1 回の知らせで照合する提案の件数。 */
const MAX_TIDY = 30;
/** 一覧の 1 タスクで返す担当の会話の数と、進捗メモ・最後の回答の要約の長さ。 */
const MAX_WORKERS = 3;
const LISTED_PROGRESS = 120;
const LISTED_ANSWER = 100;
/** task_ids でまとめて返す詳細の上限。全体の長さを超えたら、残りの ID を返す。 */
const BATCH_LENGTH = 20_000;
const BATCH_TEXT = 1000;
const BATCH_ANSWER = 300;
const BATCH_ITEMS = 20;
/** タスクの詳細で返す回答の先頭と、chat_id を指定したときに 1 回で返す回答の長さ。 */
const ANSWER_EXCERPT = 800;
const ANSWER_PAGE = 12_000;
/** CoS が担当に直接送ったものを、担当ごとに返す件数と本文の長さ。 */
const MAX_SENT = 5;
/** 担当の予約のうち、送る順に返す件数と本文の長さ。 */
const MAX_QUEUED = 10;
const MAX_QUEUED_TEXT = 200;
const MAX_SENT_TEXT = 1000;
const missing = "この環境で利用できる依頼先が見つかりません。";
export const sourceOf = (db: Db, id: string) => {
  const row = db.select().from(chats).where(eq(chats.id, id)).get();
  return row && isCos(row) && !row.archivedAt && !row.branchArchivedAt
    ? row.environmentId
    : null;
};
export const activeTask = (env: string) =>
  and(eq(tasks.environmentId, env), isNull(tasks.archivedAt));
export const worker = and(
  isNull(chats.managesTaskId),
  isNull(chats.wikiPageId),
  isNull(chats.archivedAt),
  isNull(chats.branchArchivedAt),
);
export const destination = (
  db: Db,
  env: string,
  taskId: string,
  chatId?: string,
) => {
  const task = db
    .select()
    .from(tasks)
    .where(and(activeTask(env), eq(tasks.id, taskId)))
    .get();
  if (!task) return;
  const chat = chatId
    ? db
        .select()
        .from(chats)
        .where(and(worker, eq(chats.taskId, taskId), eq(chats.id, chatId)))
        .get()
    : undefined;
  if (chatId && !chat) return;
  return { task, chat };
};

/** この環境の担当の会話と、そのタスク。どちらかが無ければ undefined。 */
export const workerOf = (db: Db, env: string, chatId: unknown) => {
  if (typeof chatId !== "string") return undefined;
  const row = db
    .select({ taskId: chats.taskId })
    .from(chats)
    .where(eq(chats.id, chatId))
    .get();
  const found = row?.taskId
    ? destination(db, env, row.taskId, chatId)
    : undefined;
  return found?.chat ? { task: found.task, chat: found.chat } : undefined;
};

/**
 * タスクの担当の会話。CoS から依頼を送った会話があればそれだけ、無ければタスクの会話すべてを、
 * 作った順（新しいものが先）に返す。選んでいる間に、回答の更新で並びを変えない。
 * CoS から依頼できない会話（アーカイブ済み・ノートについての会話など）は含めない。
 */
export const workersOfTask = (db: Db, env: string, taskId: string) => {
  const all = db
    .select({
      id: chats.id,
      title: chats.title,
      parentId: chats.parentId,
      branchTitle: chats.branchTitle,
      status: chats.status,
    })
    .from(chats)
    .innerJoin(tasks, eq(tasks.id, chats.taskId))
    .where(and(worker, activeTask(env), eq(chats.taskId, taskId)))
    .orderBy(desc(chats.createdAt), asc(chats.id))
    .all();
  const sent = new Set(
    db
      .select({ chatId: jobs.chatId })
      .from(jobs)
      .where(
        and(
          eq(jobs.environmentId, env),
          eq(jobs.taskId, taskId),
          isNotNull(jobs.chatId),
        ),
      )
      .all()
      .map(({ chatId }) => chatId),
  );
  const delegated = all.filter(({ id }) => sent.has(id));
  return delegated.length ? delegated : all;
};

/**
 * 前提タスクに指定できない理由。AI が直せるように、何が問題かを返す。
 * known は、書き換える前から付いていた前提。完了してアーカイブされていても、付けたままにできる。
 */
const prerequisiteError = (
  db: Db,
  env: string,
  p: ProposalContent,
  taskId = p.task_id,
  known: readonly string[] = [],
) => {
  const ids = prerequisitesOf(p);
  if (!ids.length)
    return p.after_reason
      ? "after_reason は after_task_ids と一緒に指定してください。"
      : null;
  if (taskId && ids.includes(taskId))
    return "提案先と同じタスクは前提タスクに指定できません。";
  return prerequisiteProblem(
    db,
    env,
    ids,
    (task) => known.includes(task.id) && task.status === "done",
    "cos_tasks",
  );
};
/** この環境で前提にできないタスクがあれば、その理由。allowed は、アーカイブ済みでも使えるか。 */
export const prerequisiteProblem = (
  db: Db,
  env: string,
  ids: readonly string[],
  allowed: (task: Pick<TaskRow, "id" | "status">) => boolean,
  lister: string,
) => {
  const found = db
    .select({
      id: tasks.id,
      name: tasks.name,
      status: tasks.status,
      archivedAt: tasks.archivedAt,
    })
    .from(tasks)
    .where(and(eq(tasks.environmentId, env), inArray(tasks.id, [...ids])))
    .all();
  // 別の環境のタスクは、存在することも伝えない
  const absent = ids.filter((id) => !found.some((task) => task.id === id));
  if (absent.length)
    return `前提タスクがこの環境に見つかりません（${absent.join("、")}）。${lister} で返る task_id を指定してください。`;
  const archived = found.filter((task) => task.archivedAt && !allowed(task));
  return archived.length
    ? `アーカイブ済みのタスクは前提タスクに指定できません（${archived.map(({ name }) => name).join("、")}）。`
    : null;
};
/** 「全タスク完了後」のような一覧から、依頼先自身を除く。自身だけなら除かず、検証で断る。 */
const withoutSelf = (
  p: ProposalContent,
  taskId: string | null | undefined,
): ProposalContent => {
  const ids = prerequisitesOf(p).filter((id) => id !== taskId);
  return ids.length ? { ...p, after_task_ids: ids } : p;
};
/** 前提を 1 件だけ渡す以前の形を、一覧にそろえる。 */
const withPrerequisiteList = <
  T extends {
    after_task_id?: string | null | undefined;
    after_task_ids?: string[] | null | undefined;
  },
>({
  after_task_id,
  ...input
}: T) => {
  if (after_task_id === undefined) return input;
  return input.after_task_ids === undefined
    ? { ...input, after_task_ids: after_task_id && [after_task_id] }
    : "after_task_ids と after_task_id は、どちらか一方だけを指定してください。";
};

/** 登録と書き換えで共通の検証。AI が直せるように、何が問題かを返す。 */
const proposalError = (
  db: Db,
  env: string,
  p: ProposalContent,
  taskId = p.task_id,
  known: readonly string[] = [],
) => {
  if (Boolean(p.task_id) === Boolean(p.new_task))
    return "task_id と new_task は、どちらか一方だけを指定してください。";
  if (!p.task_id && p.chat_id)
    return "chat_id は task_id と一緒に指定してください。不要なら null で外してください。";
  if (p.task_id && !destination(db, env, p.task_id)) return missing;
  if (p.task_id && !destination(db, env, p.task_id, p.chat_id))
    return "chat_id の会話は、このタスクの依頼先として利用できません。指定し直すか、null で外してください。";
  return prerequisiteError(db, env, p, taskId, known);
};
const parseContent = (input: object) => {
  const parsed = proposalSchema.safeParse(
    Object.fromEntries(
      Object.entries(input).flatMap(([key, value]) => {
        if (value == null) return [];
        if (key !== "after_task_ids") return [[key, value]];
        const ids = toIds(value);
        return ids.length ? [[key, ids]] : [];
      }),
    ),
  );
  return parsed.success
    ? parsed.data
    : `指定を確認してください: ${[...new Set(parsed.error.issues.map((i) => i.path.join(".") || i.message))].join("、")}`;
};

type SteerPart = {
  type?: unknown;
  data?: { text?: unknown; sender?: MessageSender };
};
/** この CoS が担当の会話に直接送ったもの（#1237）。新しい順。 */
const sentByCos = (db: Db, sourceId: string, chatId: string) => {
  // 送った質問か、生成中の回答に差し込まれたもの
  const marked = (parts: SQLWrapper) => sql`EXISTS (
    SELECT 1 FROM json_each(${parts}) AS part
    WHERE (json_extract(part.value, '$.type') = ${SENDER_PART}
        AND json_extract(part.value, '$.data.chatId') = ${sourceId})
      OR (json_extract(part.value, '$.type') = 'data-steer'
        AND json_extract(part.value, '$.data.sender.chatId') = ${sourceId}))`;
  const texts = (parts: readonly unknown[]) => {
    const steered = (parts as SteerPart[]).flatMap((part) =>
      part?.type === "data-steer" &&
      part.data?.sender?.by === "cos" &&
      part.data.sender.chatId === sourceId &&
      typeof part.data.text === "string"
        ? [part.data.text]
        : [],
    );
    return (steered.length ? steered : [questionTextOf(parts)]).map((text) =>
      text.slice(0, MAX_SENT_TEXT),
    );
  };
  const queued = db
    .select()
    .from(queuedMessages)
    .where(and(eq(queuedMessages.chatId, chatId), marked(queuedMessages.parts)))
    .orderBy(desc(queuedMessages.position))
    .limit(MAX_SENT)
    .all()
    .flatMap((row) =>
      texts(row.parts).map((text) => ({
        state: row.status === "held" ? "送信済みか不明" : "予約中",
        at: row.createdAt.toISOString(),
        text,
      })),
    );
  const sent = db
    .select()
    .from(messages)
    .where(and(eq(messages.chatId, chatId), marked(messages.parts)))
    .orderBy(desc(messages.seq))
    .limit(MAX_SENT)
    .all()
    .flatMap((row) =>
      texts(row.parts)
        .toReversed()
        .map((text) => ({
          state: "送信済み",
          at: row.createdAt.toISOString(),
          text,
        })),
    );
  return [...queued, ...sent].slice(0, MAX_SENT);
};

/** 担当の会話の予約。無ければ undefined。 */
export const queueOf = (db: Db, chat: { id: string; queuePaused: boolean }) => {
  const rows = db
    .select()
    .from(queuedMessages)
    .where(eq(queuedMessages.chatId, chat.id))
    .orderBy(asc(queuedMessages.position))
    .all();
  if (rows.length === 0) return undefined;
  const unconfirmed = rows.filter((row) => row.status !== "pending").length;
  return {
    paused: chat.queuePaused,
    pending: rows.length - unconfirmed,
    // 送信済みか確認できない予約
    ...(unconfirmed > 0 ? { unconfirmed } : {}),
    revision: queueRevision(rows),
    items: rows.slice(0, MAX_QUEUED).map((row) => ({
      ...(row.status === "pending" ? {} : { state: "送信済みか不明" }),
      text: questionTextOf(row.parts).slice(0, MAX_QUEUED_TEXT),
    })),
  };
};

/** 担当の会話の稼働状態。「回答終了」は回答の生成が終わっただけで、仕事の完了とは限らない。 */
const workerState = (
  status: ChatStatus,
  waiting: OpenReplies | undefined,
  last: { role: string; aborted: boolean } | undefined,
) => {
  if (status === "awaiting_approval")
    return waiting?.asking ? "利用者の回答待ち" : "承認待ち";
  if (status === "running") return "稼働中";
  // 答えの残る質問は open_questions で分かるので、エラーを隠さない
  if (status === "error") return "エラーで停止";
  if (waiting?.questions) return "利用者の回答待ち";
  if (!last) return "未開始";
  if (last.role === "user") return "未回答で停止";
  return last.aborted ? "回答を中断" : "回答終了";
};

/** monet が会話の末尾に足す記録（発言でも回答でもない）を除く条件。 */
export const spoken = sql`NOT EXISTS (
  SELECT 1 FROM json_each(${messages.parts}) AS part
  WHERE json_extract(part.value, '$.type') IN (${THREAD_NOTE_PART}, ${BRANCH_SUMMARY_PART}, ${MERGE_RECEIPT_PART}))`;

/** 会話の最後の発言と、最後の回答の短い要約。保存済みの要約が無ければ本文の先頭を使う。 */
const latestOf = (db: Db, chatId: string) => {
  const latest = (role?: "assistant") =>
    db
      .select({
        role: messages.role,
        parts: messages.parts,
        metadata: messages.metadata,
      })
      .from(messages)
      .where(
        and(
          eq(messages.chatId, chatId),
          role ? eq(messages.role, role) : undefined,
          spoken,
        ),
      )
      .orderBy(desc(messages.seq))
      .get();
  const last = latest();
  const answer = last?.role === "assistant" ? last : latest("assistant");
  const metadata = answer?.metadata as ChatMessageMetadata | null | undefined;
  return {
    last: last && {
      role: last.role,
      aborted: (last.metadata as ChatMessageMetadata | null)?.aborted === true,
    },
    answer: answer
      ? excerptOf(
          metadata?.summary?.trim() || questionTextOf(answer.parts),
          LISTED_ANSWER,
        )
      : "",
  };
};

/**
 * 一覧に出す、タスクごとの担当の状況。利用者の対応が要るもの・動いているもの・予約があるものを先に、
 * 残りの枠に最近の会話を 1 つだけ出す。省いた会話は件数を返す。
 */
const createOverview = (db: Db, env: string) => {
  const waiting = openReplies(db, env);
  const queued = new Map(
    db
      .select({ chatId: queuedMessages.chatId, count: count() })
      .from(queuedMessages)
      .groupBy(queuedMessages.chatId)
      .all()
      .map((row) => [row.chatId, row.count]),
  );
  const rows = db
    .select({
      id: chats.id,
      taskId: chats.taskId,
      title: chats.title,
      status: chats.status,
      queuePaused: chats.queuePaused,
    })
    .from(chats)
    .innerJoin(tasks, eq(tasks.id, chats.taskId))
    .where(and(worker, activeTask(env)))
    .orderBy(desc(chats.updatedAt), asc(chats.id))
    .all();
  const byTask = Map.groupBy(rows, (row) => row.taskId);
  const rank = (chat: (typeof rows)[number]) => {
    if (chat.status === "awaiting_approval") return 0;
    if (waiting.get(chat.id)?.questions) return 1;
    if (chat.status === "error") return 2;
    if (chat.status === "running") return 3;
    return queued.has(chat.id) ? 4 : 5;
  };
  return {
    /** 担当のどれかが、待っているか動いているか、予約を持っている。 */
    busy: (taskId: string) =>
      (byTask.get(taskId) ?? []).some((chat) => rank(chat) < 5),
    workers: (taskId: string) => {
      const all = byTask.get(taskId) ?? [];
      const recent = all[0];
      const picked = all
        .filter((chat) => rank(chat) < 5 || chat === recent)
        .toSorted((a, b) => rank(a) - rank(b))
        .slice(0, MAX_WORKERS);
      if (!picked.length) return {};
      return {
        workers: picked.map((chat) => {
          const { last, answer } = latestOf(db, chat.id);
          const replies = waiting.get(chat.id);
          return {
            chat_id: chat.id,
            // 続きを頼む会話を取り違えないよう、どの作業の会話かを示す
            ...(chat.title ? { title: chat.title } : {}),
            state: workerState(chat.status, replies, last),
            ...(replies?.questions
              ? { open_questions: replies.questions }
              : {}),
            ...(queued.has(chat.id)
              ? {
                  queued: queued.get(chat.id),
                  ...(chat.queuePaused ? { queue_paused: true } : {}),
                }
              : {}),
            ...(answer ? { last_answer: answer } : {}),
          };
        }),
        ...(all.length > picked.length
          ? { omitted_workers: all.length - picked.length }
          : {}),
      };
    },
  };
};

/** まとめて返す詳細から、空の項目を除き、長い項目を切る。全文は task_id か chat_id で読む。 */
const compactDetail = (detail: object) =>
  Object.fromEntries(
    Object.entries(detail).flatMap(([key, value]): [string, unknown][] => {
      if (value == null || value === "") return [];
      if (typeof value === "string")
        return value.length > BATCH_TEXT
          ? [
              [key, value.slice(0, BATCH_TEXT)],
              [`${key}_truncated`, true],
            ]
          : [[key, value]];
      if (!Array.isArray(value)) return [[key, value]];
      if (!value.length) return [];
      return [
        [key, value.slice(0, BATCH_ITEMS)],
        ...(value.length > BATCH_ITEMS
          ? [
              [`omitted_${key}`, value.length - BATCH_ITEMS] as [
                string,
                unknown,
              ],
            ]
          : []),
      ];
    }),
  );

/** 担当の最後の質問と、その回答の全文。まだ回答が無ければ、回答は空。 */
const lastTurn = (db: Db, chatId: string) => {
  const questionBefore = (seq = Number.MAX_SAFE_INTEGER) =>
    db
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.chatId, chatId),
          eq(messages.role, "user"),
          lt(messages.seq, seq),
        ),
      )
      .orderBy(desc(messages.seq))
      .get();
  const answerOf = (from = -1, to = Number.MAX_SAFE_INTEGER) =>
    db
      .select({ parts: messages.parts })
      .from(messages)
      .where(
        and(
          eq(messages.chatId, chatId),
          eq(messages.role, "assistant"),
          gt(messages.seq, from),
          lt(messages.seq, to),
        ),
      )
      .orderBy(asc(messages.seq))
      .all()
      .map(({ parts }) => questionTextOf(parts))
      .filter((text) => text !== "")
      .join("\n\n");
  const last = questionBefore();
  const text = last ? questionTextOf(last.parts) : "";
  // 生成中・失敗などで回答がまだ無ければ、本文のある回答まで遡る
  for (
    let question = last, end: number | undefined;
    question;
    end = question.seq, question = questionBefore(end)
  ) {
    const answer = answerOf(question.seq, end);
    if (answer !== "")
      return {
        question: questionTextOf(question.parts),
        answer,
        ...(question === last ? {} : { waiting: text }),
      };
  }
  return { question: text, answer: last ? "" : answerOf() };
};

type Job = typeof jobs.$inferSelect;
/**
 * 達成済みとして自動で外せる状態の提案か（#1347）。開始を登録済み・送信済み・開始に失敗したものと、
 * タスクや worktree を作ったもの、利用者が取り下げから戻したものは、利用者に任せる。
 */
const isTidyable = (db: Db, row: Job) =>
  !row.chatId &&
  !row.dismissed &&
  !row.error &&
  !row.proposal.workspace &&
  !row.proposal.createdTaskId &&
  !(row.taskId && row.proposal.new_task) &&
  row.proposal.restoredAt === undefined &&
  !readAuto(db, row.environmentId).entries.some(({ id }) => id === row.id) &&
  (!row.taskId ||
    !!destination(db, row.environmentId, row.taskId, row.proposal.chat_id));
/** 知らせに添える、達成済みかを照合する提案。新しい順。 */
export const tidyCandidates = (db: Db, sourceId: string) =>
  db
    .select()
    .from(jobs)
    .where(
      and(
        eq(jobs.sourceId, sourceId),
        eq(jobs.environmentId, sourceOf(db, sourceId) ?? ""),
        eq(jobs.dismissed, false),
        isNull(jobs.chatId),
      ),
    )
    .orderBy(desc(jobs.createdAt))
    .all()
    .filter((row) => isTidyable(db, row))
    .slice(0, MAX_TIDY)
    .map((row) => ({
      id: row.id,
      revision: revisionOf(row.proposal),
      title: row.proposal.title,
      completion: excerptOf(row.proposal.completion, 200),
    }));
const taskLabel = (db: Db, env: string, id: string) =>
  destination(db, env, id)?.task.name ??
  "見つかりません（削除・アーカイブなど）";
const destinationLabel = (db: Db, env: string, p: ProposalContent) =>
  p.task_id
    ? taskLabel(db, env, p.task_id)
    : `新規タスク「${p.new_task ?? ""}」`;
const FIELD_LABELS = {
  title: "タイトル",
  prompt: "依頼内容",
  background: "背景",
  sources: "出典",
  completion: "完了条件",
  exclusions: "対象外",
  after_reason: "前提の理由",
} as const;
/** 直前の版からの変更。ID ではなく、画面で読める名前で返す。 */
const changesOf = (db: Db, env: string, p: Proposal) => {
  const previous = p.revision?.previous;
  if (!previous) return [];
  const chat = (c: ProposalContent) =>
    c.chat_id && c.task_id
      ? (destination(db, env, c.task_id, c.chat_id)?.chat?.title ??
        "見つからないスレッド")
      : "新規スレッド";
  const after = (c: ProposalContent) =>
    prerequisitesOf(c)
      .map((id) => taskLabel(db, env, id))
      .join("、") || "なし";
  const labels = Object.entries(FIELD_LABELS) as [
    keyof typeof FIELD_LABELS,
    string,
  ][];
  return [
    ...(previous.task_id !== p.task_id || previous.new_task !== p.new_task
      ? [
          {
            label: "タスク",
            before: destinationLabel(db, env, previous),
            after: destinationLabel(db, env, p),
          },
        ]
      : []),
    ...(previous.chat_id !== p.chat_id
      ? [{ label: "スレッド", before: chat(previous), after: chat(p) }]
      : []),
    ...(!sameIds(prerequisitesOf(previous), prerequisitesOf(p))
      ? [{ label: "前提タスク", before: after(previous), after: after(p) }]
      : []),
    ...labels.flatMap(([key, label]) =>
      previous[key] === p[key]
        ? []
        : [{ label, before: previous[key] ?? "なし", after: p[key] ?? "なし" }],
    ),
  ];
};

/**
 * 画面で見ていた提案を、そのまま始められない理由（#1230）。
 * revision は画面に出ていた版。送信と同じ書き込みロックの中で確かめる。
 */
export const startBlocker = (
  db: Db,
  sourceId: string,
  id: string,
  revision: number,
  action: string,
) => {
  const row = db
    .select()
    .from(jobs)
    .where(
      and(
        eq(jobs.sourceId, sourceId),
        eq(jobs.environmentId, sourceOf(db, sourceId) ?? ""),
        eq(jobs.id, id),
      ),
    )
    .get();
  if (!row || (row.dismissed && !row.proposal.withdrawn)) return missing;
  if (row.dismissed)
    return `CoS が取り下げた提案のため、${action}しませんでした。必要なら、推奨アクションの「完了・取り下げ履歴」から元に戻してください。`;
  return !row.chatId && revisionOf(row.proposal) !== revision
    ? `CoS が内容を書き換えたため、${action}しませんでした。表示を最新にしたので、内容を確認してからもう一度操作してください。`
    : null;
};

// MCP には環境内の照会と下書きだけを公開する。送信は画面で確認された依頼 ID から行う。
export const cosTools = (db: Db, sourceId: string, turn?: TurnOrigin) => {
  // 文字列を返したら、AI に見せるエラーとして扱う
  const run = async (
    fn: (env: string) => object | string | undefined,
    behavior: "deferred" | "immediate" = "deferred",
  ) => {
    const result = Result.try({
      try: () =>
        db.transaction(
          (tx) => {
            const env = sourceOf(tx, sourceId);
            return env ? fn(env) : undefined;
          },
          { behavior },
        ),
      catch: (cause) => new DatabaseError({ cause }),
    });
    const value = Result.isSuccess(result)
      ? (result.value ?? missing)
      : "処理できず、何も変更していません。cos_tasks で状態を確かめてから、もう一度試してください。";
    const isError = typeof value === "string";
    return {
      content: [
        {
          type: "text" as const,
          text: isError
            ? value
            : JSON.stringify(value).replaceAll("<", "\\u003c"),
        },
      ],
      isError,
    };
  };
  /** この会話が登録した未開始の提案。使えなければ、AI が次の行動を選べる理由を返す。 */
  const openJob = (env: string, id: string): Job | string => {
    const row = db
      .select()
      .from(jobs)
      .where(and(eq(jobs.environmentId, env), eq(jobs.id, id)))
      .get();
    // 別の環境の提案は、存在することも伝えない
    if (!row)
      return "提案が見つかりません。cos_tasks の proposals にある proposal_id を指定してください。";
    if (row.sourceId !== sourceId)
      return "別の会話が登録した提案のため、この会話からは扱えません。";
    if (row.chatId)
      return `すでに送信済みのため変更できません。この依頼の続き・修正は、送信先の chat_id（${row.chatId}）を指定して新しく提案してください。`;
    if (row.proposal.withdrawn)
      return "すでに取り下げた提案です。元に戻せるのは利用者だけです。";
    if (row.dismissed)
      return "利用者が見送った提案のため、変更も復元もできません。必要かどうかを利用者に確かめてください。";
    return row;
  };
  /** 依頼先のタスクや会話が使えなくなった提案は、画面に出ない。 */
  const hidden = (row: Pick<Job, "taskId" | "proposal">, env: string) =>
    !!row.taskId && !destination(db, env, row.taskId, row.proposal.chat_id);
  const stateOf = (
    row: Pick<Job, "id" | "taskId" | "error" | "proposal">,
    env: string,
  ) =>
    hidden(row, env)
      ? "依頼先を利用できないため画面に出ていない"
      : row.error
        ? "開始失敗"
        : readAuto(db, env).entries.some(
              (e) => e.id === row.id && e.revision === revisionOf(row.proposal),
            )
          ? row.proposal.start
            ? "開始を登録済み（条件を待って自動で始まる）"
            : "自動委任で待機中"
          : "確認待ち";
  const openJobs = (env: string) =>
    db
      .select()
      .from(jobs)
      .where(
        and(
          eq(jobs.sourceId, sourceId),
          eq(jobs.environmentId, env),
          eq(jobs.dismissed, false),
          isNull(jobs.chatId),
        ),
      )
      .orderBy(desc(jobs.createdAt))
      .all();
  const nameOf = (env: string, row: Job) =>
    row.taskId
      ? taskLabel(db, env, row.taskId)
      : destinationLabel(db, env, row.proposal);

  /** 達成済みとして外す前の確認（#1347）。外せるなら残す根拠、外せなければ理由を返す。 */
  const checkAchieved = (
    env: string,
    row: Job,
    input: z.infer<typeof achievedSchema> | undefined,
  ): Achieved | string | undefined => {
    const notice = noticeOf(db, sourceId, turn);
    if (!notice || !turn)
      return (
        input &&
        "achieved は、自動の知らせに手順があるときだけ使えます。利用者に頼まれた取り下げでは省いてください。何も変更していません。"
      );
    const problem =
      input === undefined
        ? "自動の知らせへの回答では、achieved で達成の根拠を示したときだけ取り下げられます"
        : turn.mixed() || !isTidyable(db, row)
          ? "確認待ちのままの提案ではないか、利用者が元に戻した提案です"
          : verifyAchieved(db, {
              notice,
              noticeId: turn.questionId,
              proposal: {
                id: row.id,
                revision: revisionOf(row.proposal),
                since: row.proposal.revision?.at ?? row.createdAt,
                completion: row.proposal.completion,
                chatId: row.proposal.chat_id,
              },
              worker: workerOf(db, env, input.chat_id)?.chat,
              input,
            });
    return typeof problem === "string"
      ? `提案を残しました（${problem}）。何も変更していません。`
      : problem;
  };
  const withdraw = (
    env: string,
    row: Job,
    reason: string,
    achieved?: Achieved,
  ) => {
    const released = releaseAuto(db, env, row.id);
    const autoReleased = !!released;
    const { start: _, startHeld: _held, ...proposal } = row.proposal;
    db.update(jobs)
      .set({
        dismissed: true,
        proposal: {
          ...proposal,
          ...(released
            ? {
                selectedAfter: released.after,
                selectedWorktree: released.worktree,
              }
            : {}),
          withdrawn: {
            reason,
            at: Date.now(),
            autoReleased,
            ...(achieved ? { achieved } : {}),
          },
        },
      })
      .where(eq(jobs.id, row.id))
      .run();
    // 利用者に頼まれた取り下げは回答で伝わるが、自動で外したものは会話の記録にも残す
    if (achieved)
      recordOutcome(
        db,
        row,
        row.taskId,
        {
          kind: "achieved",
          reason: oneLine(reason, 300),
          chatId: achieved.chatId,
        },
        true,
      );
    return {
      message: `提案を取り下げました。${
        hidden(row, env)
          ? "依頼先を利用できないため、画面には出ていません。"
          : "利用者は推奨アクションから元に戻せます。"
      }${autoReleased ? "自動委任も解除しました。" : ""}${
        row.taskId && row.proposal.new_task
          ? "開始に失敗したときに作成したタスクは残っています。"
          : ""
      }`,
      proposal_id: row.id,
      auto_released: autoReleased,
    };
  };
  const rewrite = (
    env: string,
    row: Job,
    patch: Omit<
      z.infer<typeof proposeSchema>,
      | "after_task_id"
      | "proposal_id"
      | "withdraw_reason"
      | "start_quote"
      | "achieved"
    >,
  ) => {
    const current = contentOf(row.proposal);
    const given = Object.fromEntries(
      Object.entries(patch).filter(([, value]) => value !== undefined),
    );
    if (!Object.keys(given).length)
      return "変える項目を指定してください。取り下げるときは withdraw_reason を指定してください。";
    const parsed = parseContent({
      ...current,
      // 委任先は、既存のタスクか新規タスクのどちらか一方
      ...(patch.task_id ? { new_task: null } : {}),
      ...(patch.new_task ? { task_id: null } : {}),
      // 前提を外したら、その理由も外す
      ...(patch.after_task_ids !== undefined && !patch.after_task_ids?.length
        ? { after_reason: null }
        : {}),
      ...given,
    });
    if (typeof parsed === "string") return parsed;
    let next = withoutSelf(
      parsed,
      parsed.task_id ?? (parsed.new_task ? row.taskId : null),
    );
    const before = prerequisitesOf(current);
    const sameAfter = sameIds(before, prerequisitesOf(next));
    // 並びだけの違いでは書き換えない（登録済みの自動委任も解除しない）
    if (sameAfter && before.length) next = { ...next, after_task_ids: before };
    if (isDeepStrictEqual(next, current))
      return {
        message: "内容が同じため、変更していません。",
        proposal_id: row.id,
        auto_released: false,
      };
    if (
      patch.after_task_ids?.length &&
      current.after_reason &&
      !sameAfter &&
      patch.after_reason === undefined
    )
      return "前提タスクを変えるときは、after_reason も指定してください。不要なら null で外してください。";
    const moved =
      next.task_id !== current.task_id ||
      next.new_task !== current.new_task ||
      next.chat_id !== current.chat_id;
    if (moved && row.proposal.workspace)
      return "作業用の worktree を作成済みのため、依頼先（task_id・new_task・chat_id）は変更できません。ほかの項目は変更できます。";
    // 開始に失敗するまでに作ったタスクは使い続け、重複して作らない
    let taskId = next.task_id ?? null;
    const made = current.new_task ? row.taskId : null;
    const createdTaskId = made ?? row.proposal.createdTaskId;
    if (next.new_task && made) {
      const created = destination(db, env, made);
      if (created && next.new_task !== current.new_task)
        return `前の開始で新規タスク「${created.task.name}」を作成済みのため、new_task は変更できません。別のタスクに依頼するなら task_id を指定してください。`;
      if (!created && !patch.new_task)
        return "前の開始で作成したタスクが見つかりません。task_id か new_task で依頼先を指定し直してください。";
      if (created) taskId = made;
    } else if (
      next.new_task &&
      createdTaskId &&
      destination(db, env, createdTaskId)?.task.name === next.new_task
    )
      // 別の依頼先から、作成済みの新規タスクに戻した
      taskId = createdTaskId;
    next = withoutSelf(next, taskId);
    const error = proposalError(db, env, next, taskId ?? undefined, before);
    if (error) return error;
    const same = openJobs(env).find(
      (other) =>
        other.id !== row.id && sameContent(contentOf(other.proposal), next),
    );
    if (same)
      return `同じ内容の提案があります（proposal_id: ${same.id}）。1つにまとめるなら、片方を取り下げてください。`;
    const entry = releaseAuto(db, env, row.id);
    const released = !!entry;
    // 前提そのものを書き換えたとき以外は、利用者が選んだ前提を引き継ぐ
    const chosen = entry ? entry.after : row.proposal.selectedAfter;
    const kept = toIds(chosen).filter((id) => id !== taskId);
    const keepsAfter =
      chosen !== undefined &&
      sameAfter &&
      (kept.length > 0 || !toIds(chosen).length);
    const selectedWorktree = entry
      ? entry.worktree
      : row.proposal.selectedWorktree;
    const proposal: Proposal = {
      ...next,
      ...(keepsAfter ? { selectedAfter: kept } : {}),
      // 担当を既存・新規の間で変えたら、作業場所の選び直しになる
      ...(selectedWorktree !== undefined && !next.chat_id === !current.chat_id
        ? { selectedWorktree }
        : {}),
      ...(createdTaskId ? { createdTaskId } : {}),
      ...(row.proposal.startCancelled
        ? { startCancelled: row.proposal.startCancelled }
        : {}),
      ...(row.proposal.workspace ? { workspace: row.proposal.workspace } : {}),
      ...(row.proposal.restoredAt === undefined
        ? {}
        : { restoredAt: row.proposal.restoredAt }),
      revision: {
        number: revisionOf(row.proposal) + 1,
        of: row.id,
        previous: current,
        autoReleased: released || !!row.proposal.revision?.autoReleased,
        at: Date.now(),
      },
    };
    db.update(jobs)
      .set({ proposal, taskId, error: null })
      .where(eq(jobs.id, row.id))
      .run();
    return {
      message: `提案を書き換えました。開始は利用者が選びます。${
        released
          ? "自動委任は解除しました。利用者が確認して登録し直すまで始まりません。"
          : ""
      }`,
      proposal_id: row.id,
      changed: changesOf(db, env, proposal).map(({ label }) => label),
      auto_released: released,
    };
  };
  /** 確認なしの開始を登録できない理由（#1254）。 */
  const startProblem = (env: string, row: Job, quote: string) => {
    if (!startsRequested(db, env))
      return "この環境は、開始の前に毎回確認する設定です";
    const evidence = evidenceProblem(db, sourceId, turn, quote);
    if (evidence) return evidence;
    if (hidden(row, env)) return "依頼先を利用できません";
    if (row.error)
      return "前の開始に失敗しています。利用者が理由を確かめてから再試行します";
    const questionId = turn?.questionId;
    const all = db.select().from(jobs).where(eq(jobs.sourceId, sourceId)).all();
    if (
      all.some(
        ({ proposal }) =>
          questionId && proposal.startCancelled?.includes(questionId),
      )
    )
      return "この質問のあとで、CoS が登録した開始を利用者が取り消しました";
    const others = all.filter(({ id }) => id !== row.id);
    const { entries } = readAuto(db, env);
    const same = others.find(
      (other) =>
        // 確認を待っているだけの提案は、二重に始まらないので止めない
        (other.chatId ||
          (!other.dismissed && entries.some(({ id }) => id === other.id))) &&
        sameContent(contentOf(other.proposal), contentOf(row.proposal)),
    );
    if (same)
      return `同じ内容の提案が${same.chatId ? "送信済みです" : "すでに開始を待っています"}（proposal_id: ${same.id}）`;
    // 質問のやり直しで文面が変わると、同じ作業かを内容では見分けられない
    if (
      others.some(
        ({ proposal, questionId: asked }) =>
          proposal.superseded &&
          (asked === questionId || proposal.start?.questionId === questionId),
      )
    )
      return "やり直す前の回答で始めた作業があります。重複しないかを利用者が確かめます";
    return others.filter(
      ({ proposal }) => proposal.start?.questionId === questionId,
    ).length >= MAX_STARTS_PER_ANSWER
      ? `1 回の回答で確認なしに開始できるのは ${MAX_STARTS_PER_ANSWER} 件までです`
      : undefined;
  };
  /** 提案の開始を自動委任に登録する（#1254）。始めるのは、この回答が最後まで終わったあと。 */
  const requestStart = (env: string, id: string, quote: string) => {
    const row = db.select().from(jobs).where(eq(jobs.id, id)).get();
    if (!row) return { start: "not_registered", message: missing };
    if (row.chatId)
      return {
        start: "already_sent",
        message: "すでに依頼先の会話へ送信済みです。新しくは開始しません。",
      };
    const auto = readAuto(db, env);
    if (
      auto.entries.some(
        (e) => e.id === id && e.revision === revisionOf(row.proposal),
      )
    )
      return {
        start: "registered",
        message: "すでに登録済みです。条件がそろうと自動で始まります。",
      };
    const problem = startProblem(env, row, quote);
    if (problem || !turn)
      return {
        start: "needs_confirmation",
        message: `確認なしでは開始しません（${problem}）。提案は推奨アクションで利用者の確認を待っています。回答でそう伝えてください。`,
      };
    const {
      selectedAfter,
      selectedWorktree,
      startHeld: _,
      revision,
      ...proposal
    } = row.proposal;
    saveAuto(db, env, {
      ...auto,
      entries: [
        ...auto.entries.filter((e) => e.id !== id),
        {
          id,
          after:
            selectedAfter === undefined
              ? prerequisitesOf(proposal)
              : toIds(selectedAfter),
          revision: revisionOf(row.proposal),
          worktree:
            !proposal.chat_id &&
            (!!proposal.workspace || (selectedWorktree ?? auto.worktree)),
        },
      ],
    });
    db.update(jobs)
      .set({
        proposal: {
          ...proposal,
          ...(revision
            ? { revision: { ...revision, autoReleased: false } }
            : {}),
          start: { quote, questionId: turn.questionId },
        },
      })
      .where(eq(jobs.id, id))
      .run();
    return {
      start: "registered",
      message:
        "開始を登録しました。この回答が終わったあと、前提タスク・同時実行数・利用枠・作業場所の条件がそろうと自動で始まります。まだ始まっていないので、開始済みとは伝えないでください。",
    };
  };
  const afterOf = (env: string, ids: string[], reason?: string) =>
    ids.length
      ? {
          after_tasks: ids.map((id) => ({
            task_id: id,
            name: taskLabel(db, env, id),
          })),
          ...(reason ? { after_reason: reason } : {}),
        }
      : {};
  /** タスクの詳細。この環境に無ければ undefined。 */
  const taskDetail = (env: string, task_id: string) => {
    const target = destination(db, env, task_id);
    if (!target) return;
    const threads = db
      .select({
        chat_id: chats.id,
        thread_id: chats.groupId,
        title: chats.title,
        status: chats.status,
        queuePaused: chats.queuePaused,
        summary: threadWorkSummaries.summary,
      })
      .from(chats)
      .leftJoin(threadWorkSummaries, eq(chats.id, threadWorkSummaries.chatId))
      .where(and(worker, eq(chats.taskId, task_id)))
      .orderBy(desc(chats.updatedAt))
      .all();
    return {
      name: target.task.name,
      status: target.task.status,
      description: target.task.description,
      progress: target.task.progressNote,
      due: target.task.dueDate,
      snoozed_until: target.task.snoozedUntil
        ? toOffsetIso(target.task.snoozedUntil)
        : null,
      now: toOffsetIso(new Date()),
      tags: db
        .select({ title: tags.title })
        .from(taskTags)
        .innerJoin(tags, eq(tags.id, taskTags.tagId))
        .where(eq(taskTags.taskId, task_id))
        .all()
        .map(({ title }) => title),
      links: db
        .select({
          id: taskLinks.id,
          url: taskLinks.url,
          label: taskLinks.label,
        })
        .from(taskLinks)
        .where(eq(taskLinks.taskId, task_id))
        .all(),
      checklist: db
        .select({
          id: taskChecklistItems.id,
          body: taskChecklistItems.body,
          done: taskChecklistItems.done,
        })
        .from(taskChecklistItems)
        .where(eq(taskChecklistItems.taskId, task_id))
        // 画面と同じ並び（「一番上の項目」などの指定で取り違えないように）
        .orderBy(
          asc(taskChecklistItems.position),
          asc(taskChecklistItems.createdAt),
        )
        .all(),
      delegations: db
        .select({
          id: jobs.id,
          taskId: jobs.taskId,
          proposal: jobs.proposal,
          chat_id: jobs.chatId,
          error: jobs.error,
        })
        .from(jobs)
        .where(
          and(
            eq(jobs.sourceId, sourceId),
            eq(jobs.taskId, task_id),
            eq(jobs.environmentId, env),
            eq(jobs.dismissed, false),
          ),
        )
        .orderBy(desc(jobs.createdAt))
        .limit(20)
        .all()
        .filter(
          (d) => !d.chat_id || threads.some((t) => t.chat_id === d.chat_id),
        )
        .map((d) => ({
          ...(d.chat_id ? {} : { proposal_id: d.id }),
          title: d.proposal.title,
          chat_id: d.chat_id,
          state: d.chat_id
            ? d.proposal.waiting
              ? d.proposal.waiting.error
                ? "前提の完了後に再開できなかった"
                : "前提待ち（全部の完了後に、同じ会話で自動で再開）"
              : "送信済み"
            : stateOf(d, env),
          ...afterOf(
            env,
            d.chat_id
              ? (d.proposal.waiting?.after ?? [])
              : prerequisitesOf(d.proposal),
            d.chat_id ? undefined : d.proposal.after_reason,
          ),
        })),
      threads: threads.map(({ queuePaused, ...t }) => {
        const last = db
          .select({ parts: messages.parts })
          .from(messages)
          .where(
            and(
              eq(messages.chatId, t.chat_id),
              eq(messages.role, "assistant"),
              spoken,
            ),
          )
          .orderBy(desc(messages.seq))
          .get();
        const answer = last ? questionTextOf(last.parts) : undefined;
        const sent = sentByCos(db, sourceId, t.chat_id);
        const queue = queueOf(db, { id: t.chat_id, queuePaused });
        return {
          ...t,
          answer: answer?.slice(0, ANSWER_EXCERPT),
          // 続きは chat_id を指定して読む
          ...((answer?.length ?? 0) > ANSWER_EXCERPT
            ? { answer_truncated: true }
            : {}),
          ...(queue ? { queue } : {}),
          ...(sent.length ? { sent_by_cos: sent } : {}),
        };
      }),
    };
  };
  /** 複数のタスクの詳細。見つからない ID は、別の環境のものかどうかを区別せずに返す。 */
  const taskDetails = (env: string, ids: string[]) => {
    const found: object[] = [];
    const notFound: string[] = [];
    let length = 0;
    let next = 0;
    for (; next < ids.length && length < BATCH_LENGTH; next++) {
      const id = ids[next] as string;
      const detail = taskDetail(env, id);
      if (!detail) {
        notFound.push(id);
        continue;
      }
      const { now: _now, threads, ...rest } = detail;
      const item = {
        task_id: id,
        ...compactDetail({
          ...rest,
          threads: threads.map(
            ({ sent_by_cos: _sent, answer, queue, ...thread }) => {
              const { items: _items, ...counts } = queue ?? {};
              return {
                ...thread,
                summary: thread.summary ?? undefined,
                answer: answer?.slice(0, BATCH_ANSWER),
                ...((answer?.length ?? 0) > BATCH_ANSWER
                  ? { answer_truncated: true }
                  : {}),
                ...(queue ? { queue: counts } : {}),
              };
            },
          ),
        }),
      };
      const size = JSON.stringify(item).length;
      // 1 件目は長くても返し、次の呼び出しで必ず先へ進めるようにする
      if (found.length && length + size > BATCH_LENGTH) break;
      length += size;
      found.push(item);
    }
    const remaining = ids.slice(next);
    if (!found.length) return missing;
    return {
      now: toOffsetIso(new Date()),
      tasks: found,
      ...(notFound.length ? { not_found: notFound } : {}),
      ...(remaining.length ? { remaining_task_ids: remaining } : {}),
    };
  };
  return {
    inspect: ({
      task_id,
      proposal_id,
      chat_id,
      offset = 0,
      archived = false,
      task_ids,
      status,
    }: z.infer<typeof scopeSchema>) =>
      run((env) => {
        // 黙ってどちらかを無視すると、絞り込めたと取り違える
        if (
          (task_ids || status) &&
          (task_id || proposal_id || chat_id || (task_ids && status))
        )
          return "task_ids と status は、どちらか一方だけを、task_id・proposal_id・chat_id とは別に指定してください。";
        if (task_ids) return taskDetails(env, [...new Set(task_ids)]);
        if (chat_id) {
          const found = workerOf(db, env, chat_id);
          if (!found || (task_id && task_id !== found.task.id))
            return "指定した会話がこの環境に見つかりません。cos_tasks に task_id を指定して、threads の chat_id を確かめてください。";
          const { question, answer, waiting } = lastTurn(db, chat_id);
          const end = offset + ANSWER_PAGE;
          return {
            chat_id,
            task_id: found.task.id,
            task_name: found.task.name,
            title: found.chat.title,
            status: found.chat.status,
            question: question.slice(0, 2000),
            // まだ回答の無い質問。answer はその前の質問への回答
            ...(waiting === undefined
              ? {}
              : { unanswered_question: waiting.slice(0, 2000) }),
            answer: answer.slice(offset, end),
            ...(answer.length > end ? { next_offset: end } : {}),
            queue: queueOf(db, found.chat),
            sent_by_cos: sentByCos(db, sourceId, chat_id),
          };
        }
        if (proposal_id) {
          const row = openJob(env, proposal_id);
          return typeof row === "string"
            ? row
            : {
                proposal_id: row.id,
                state: stateOf(row, env),
                error: row.error ?? undefined,
                start_held: row.proposal.startHeld,
                destination: nameOf(env, row),
                ...contentOf(row.proposal),
                worktree: row.proposal.workspace?.branch,
                // 達成済みかを照合する回答でだけ、根拠を示す単位を返す
                ...(noticeOf(db, sourceId, turn)?.tidy
                  ? {
                      completion_items: completionItems(
                        row.proposal.completion,
                      ),
                    }
                  : {}),
              };
        }
        if (!task_id) {
          const open = openJobs(env);
          const every = db
            .select({
              task_id: tasks.id,
              name: tasks.name,
              status: tasks.status,
              progress: tasks.progressNote,
              due: tasks.dueDate,
            })
            .from(tasks)
            .where(
              archived
                ? and(eq(tasks.environmentId, env), isNotNull(tasks.archivedAt))
                : activeTask(env),
            )
            .orderBy(desc(tasks.updatedAt))
            .all();
          const all = status
            ? every.filter(
                (task) =>
                  status.includes(task.status) ||
                  (status.includes("unfinished") && task.status !== "done"),
              )
            : every;
          if (archived)
            return {
              archived_tasks: all
                .slice(0, MAX_ARCHIVED)
                .map(({ task_id, name, status }) => ({
                  task_id,
                  name,
                  status,
                })),
              ...(all.length > MAX_ARCHIVED
                ? { omitted: all.length - MAX_ARCHIVED }
                : {}),
            };
          const queued = db
            .select({ chat: chats, task: tasks.name })
            .from(chats)
            .innerJoin(tasks, eq(tasks.id, chats.taskId))
            .where(
              and(
                worker,
                activeTask(env),
                inArray(
                  chats.id,
                  db.select({ id: queuedMessages.chatId }).from(queuedMessages),
                ),
              ),
            )
            // 止まっているものを先に
            .orderBy(desc(chats.queuePaused), desc(chats.updatedAt))
            .all();
          const overview = createOverview(db, env);
          // 件数が多いときも名前と状態はすべて返し、担当の状況は対応が要るものから上限まで付ける
          const priority = (task: (typeof all)[number]) =>
            overview.busy(task.task_id) ? 0 : task.status === "done" ? 2 : 1;
          const detailed = new Set(
            all
              .toSorted((a, b) => priority(a) - priority(b))
              .slice(0, MAX_LISTED),
          );
          return {
            tasks: all.map((task) => {
              const { task_id, name, status, progress, due } = task;
              const base = { task_id, name, status, ...(due ? { due } : {}) };
              if (!detailed.has(task))
                return { ...base, details_omitted: true };
              return {
                ...base,
                ...(progress.trim()
                  ? { progress: excerptOf(progress, LISTED_PROGRESS) }
                  : {}),
                ...overview.workers(task_id),
              };
            }),
            // 絞り込みで省いたタスクがあることを、件数で示す
            status_counts: Object.fromEntries(
              TASK_STATUSES.flatMap((value) => {
                const n = every.filter((t) => t.status === value).length;
                return n ? [[value, n]] : [];
              }),
            ),
            // 担当の予約。本文は task_id か chat_id を指定して読む
            ...(queued.length
              ? {
                  queues: queued.slice(0, MAX_LISTED).map(({ chat, task }) => {
                    const { items: _items, ...queue } = queueOf(db, chat) ?? {};
                    return {
                      chat_id: chat.id,
                      task_id: chat.taskId,
                      task,
                      title: chat.title,
                      status: chat.status,
                      ...queue,
                    };
                  }),
                }
              : {}),
            ...(queued.length > MAX_LISTED
              ? { omitted_queues: queued.length - MAX_LISTED }
              : {}),
            // 全文は proposal_id で 1 件ずつ読む
            proposals: open.slice(0, MAX_LISTED).map((row) => ({
              proposal_id: row.id,
              title: row.proposal.title,
              destination: nameOf(env, row),
              state: stateOf(row, env),
            })),
            ...(open.length > MAX_LISTED
              ? { omitted_proposals: open.length - MAX_LISTED }
              : {}),
          };
        }
        return taskDetail(env, task_id);
      }),
    propose: (input: z.input<typeof proposeSchema>) =>
      run((env) => {
        const listed = withPrerequisiteList(input);
        if (typeof listed === "string") return listed;
        const {
          proposal_id,
          withdraw_reason,
          start_quote,
          achieved,
          ...fields
        } = listed;
        const changes = Object.values(fields).some((v) => v !== undefined);
        if (achieved && !(proposal_id && withdraw_reason))
          return "achieved は proposal_id・withdraw_reason と一緒に指定してください。";
        if (proposal_id) {
          const row = openJob(env, proposal_id);
          if (typeof row === "string") return row;
          if (withdraw_reason === undefined) {
            if (start_quote === undefined) return rewrite(env, row, fields);
            const changed = changes
              ? rewrite(env, row, fields)
              : { proposal_id: row.id };
            return typeof changed === "string"
              ? changed
              : { ...changed, ...requestStart(env, row.id, start_quote) };
          }
          if (changes || start_quote !== undefined)
            return "取り下げるときは proposal_id と withdraw_reason だけを指定してください。";
          const evidence = checkAchieved(env, row, achieved);
          return typeof evidence === "string"
            ? evidence
            : withdraw(env, row, withdraw_reason, evidence);
        }
        if (withdraw_reason !== undefined)
          return "取り下げる提案の proposal_id を指定してください。";
        const parsed = parseContent(fields);
        if (typeof parsed === "string") return parsed;
        const p = withoutSelf(parsed, parsed.task_id);
        const error = proposalError(db, env, p);
        if (error) return error;
        const question = db
          .select({ id: messages.id })
          .from(messages)
          .where(and(eq(messages.chatId, sourceId), eq(messages.role, "user")))
          .orderBy(desc(messages.seq))
          .get();
        if (!question) return;
        const registered = (id: string) => ({
          proposal_id: id,
          ...(start_quote === undefined
            ? confirmation
            : requestStart(env, id, start_quote)),
        });
        const confirmation = {
          message: `推奨アクションに登録しました。開始は利用者が選びます。${
            prerequisitesOf(p).length
              ? "前提タスクは初期値として表示します。利用者が自動委任を選ぶとすべての完了を待ちますが、手動では未完了でも開始できます。"
              : ""
          }`,
        };
        // 生成中に worktree を付けて開始すると保存した提案が変わるので、内容だけで重複を確かめる
        const same = db
          .select()
          .from(jobs)
          .where(
            and(eq(jobs.sourceId, sourceId), eq(jobs.questionId, question.id)),
          )
          .all()
          .concat(
            // 前の質問で提案して確認を待っている作業を頼まれたら、それを始める（#1254）
            start_quote === undefined ? [] : openJobs(env),
          )
          .find((row) => sameContent(contentOf(row.proposal), p));
        if (same?.dismissed && !same.chatId)
          return same.proposal.withdrawn
            ? "同じ内容の提案を取り下げ済みのため、登録していません。利用者が推奨アクションから元に戻せます。"
            : "同じ内容の提案を利用者が見送ったため、登録していません。";
        if (same) return registered(same.id);
        const id = crypto.randomUUID();
        db.insert(jobs)
          .values({
            id,
            sourceId,
            questionId: question.id,
            environmentId: env,
            proposal: p,
            taskId: p.task_id ?? null,
            createdAt: Date.now(),
          })
          .run();
        return registered(id);
      }, "immediate"),
  };
};

// 通知の到着順には依存せず、担当の現在の状態と最新のターンを毎回読む。
function workerReport(
  db: Db,
  chat: ChatRow,
  pending: readonly { toolName: string }[],
) {
  const latest = db
    .select({
      id: messages.id,
      role: messages.role,
      parts: messages.parts,
      metadata: messages.metadata,
    })
    .from(messages)
    // 中断のあとに足された monet の記録を、終わった回答と取り違えない
    .where(and(eq(messages.chatId, chat.id), spoken))
    .orderBy(desc(messages.seq))
    .get();
  const queued = !!db
    .select({ id: queuedMessages.id })
    .from(queuedMessages)
    .where(eq(queuedMessages.chatId, chat.id))
    .get();
  const answer =
    latest?.role === "assistant" ? questionTextOf(latest.parts) : "";
  const interrupted =
    (latest?.metadata as { aborted?: boolean } | null)?.aborted === true ||
    latest?.parts.some(
      (part) =>
        (part as { type?: string } | null)?.type === "data-sleep-interrupted",
    );
  const state =
    chat.status === "error"
      ? "エラー"
      : chat.status === "awaiting_approval"
        ? pending.some((item) => item.toolName === ASK_USER_QUESTION_TOOL)
          ? "入力待ち"
          : "承認待ち"
        : chat.status === "running"
          ? "生成中"
          : interrupted || latest?.role === "user"
            ? "中断"
            : latest
              ? "回答終了"
              : queued
                ? "予約中"
                : "入力待ち";
  // 最終回答の結論を優先し、見出しがないときには末尾の段落を使う。要約用の生成は行わない。
  const paragraphs = answer.split(/\n\s*\n/).filter(Boolean);
  const conclusion =
    paragraphs.findLast((line) =>
      /^(?:#+\s*)?(?:結論|まとめ|結果)/.test(line),
    ) ??
    paragraphs.at(-1) ??
    "";
  const excerpt = conclusion
    .replace(/^#+\s*/, "")
    .split(/(?<=[。！？])|\n/)
    .filter(Boolean)
    .slice(0, 2)
    .join("");
  return {
    state,
    queued,
    /** 予約が一時停止していて、利用者が再開するまで送られない。 */
    paused: queued && chat.queuePaused && chat.status === "idle",
    answer,
    answerId: latest?.role === "assistant" ? latest.id : null,
    summary: excerpt.length > 160 ? `${excerpt.slice(0, 159)}…` : excerpt,
  };
}

const oneLine = (text: string, max: number) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};
type Outcome =
  | { kind: "started"; chatId: string; queued: boolean }
  | { kind: "failed"; error: string }
  | { kind: "dismissed" }
  | { kind: "restored" }
  | { kind: "achieved"; reason: string; chatId: string }
  | { kind: "held"; reason: string }
  | { kind: "waiting"; reason: string; chatId: string; key: string }
  | { kind: "resumed"; queued: boolean; chatId: string; key: string }
  | { kind: "unwaited"; reason: string; chatId: string; key: string };

/**
 * 推奨アクションの開始・見送り・開始失敗を、依頼元の CoS の会話に記録する（#1214）。
 * AI は起動せず、次に利用者が送るときに渡る。記録できなくても、担当への送信には影響させない。
 */
export const recordOutcome = (
  db: Db,
  row: typeof jobs.$inferSelect,
  taskId: string | null,
  outcome: Outcome,
  automatic: boolean,
) => {
  const result = Result.pipe(
    Result.try({
      try: () =>
        taskId
          ? db
              .select({ name: tasks.name })
              .from(tasks)
              .where(eq(tasks.id, taskId))
              .get()?.name
          : undefined,
      catch: (cause) => new DatabaseError({ cause }),
    }),
    Result.andThen((name) => {
      const start = automatic ? row.proposal.start : undefined;
      const by = start
        ? "CoS が確認なしで開始"
        : automatic
          ? "自動委任"
          : "手動";
      const label =
        outcome.kind === "started"
          ? `開始（${by}${outcome.queued ? "・予約" : ""}）`
          : outcome.kind === "failed"
            ? `開始失敗（${by}）`
            : outcome.kind === "restored"
              ? "取り下げを元に戻した"
              : outcome.kind === "held"
                ? "CoS が登録した開始を確認待ちに戻した"
                : outcome.kind === "achieved"
                  ? "達成済みのため整理"
                  : outcome.kind === "waiting"
                    ? "前提待ち"
                    : outcome.kind === "resumed"
                      ? `前提の完了後に再開${outcome.queued ? "（予約）" : ""}`
                      : outcome.kind === "unwaited"
                        ? "前提待ちを終了"
                        : "見送り";
      // まだ作っていないタスクを、既存のタスクと読み違えないようにする
      const kindLabel = name ? "タスク" : "新規タスク";
      const taskName = name ?? row.proposal.new_task;
      const title = oneLine(row.proposal.title, 100);
      const task = taskName ? oneLine(taskName, 100) : undefined;
      const reason =
        outcome.kind === "failed"
          ? oneLine(outcome.error, 200)
          : "reason" in outcome
            ? outcome.reason
            : undefined;
      return appendThreadNote(
        db,
        row.sourceId,
        {
          kind: "note",
          title: COS_ACTION_NOTE_TITLE,
          entries: [
            {
              // 前提待ちは同じ依頼で繰り返せるので、待つたびに分ける
              key: `${row.id}:${"key" in outcome ? `${outcome.key}:` : ""}${outcome.kind}`,
              text: [
                `${label}: ${title}`,
                ...(task ? [`${kindLabel}「${task}」`] : []),
                ...(reason === undefined ? [] : [`理由: ${reason}`]),
                ...(start && outcome.kind === "started"
                  ? [`根拠の発言「${oneLine(start.quote, 200)}」`]
                  : []),
              ].join(" / "),
              action: {
                kind: outcome.kind,
                title,
                ...(task ? { taskName: task } : {}),
                ...(reason === undefined ? {} : { reason }),
              },
              ...(taskId ? { taskId } : {}),
              ...("chatId" in outcome ? { chatId: outcome.chatId } : {}),
            },
          ],
          createdAt: new Date().toISOString(),
        },
        // 利用者が自分で押した操作は、未読として知らせない
        { unread: automatic },
      );
    }),
  );
  if (Result.isFailure(result))
    console.warn(
      "推奨アクションの実行を CoS の会話に記録できませんでした:",
      result.error,
    );
};

/**
 * 依頼文に添える、状態の扱い（#1256）。依頼の開始を利用者が選んだことを、この変更への同意として扱う。
 * CoS 以外の会話にも効く TASK_TOOL_INSTRUCTIONS（利用者が求めたときだけ変える）は緩めず、依頼ごとに伝える。
 */
const statusHandling = (waiting: boolean) =>
  [
    "タスクの状態の扱い: 利用者はこの依頼を始めるとき、このタスクの状態を次のとおり update_task で変えることも求めています。",
    // 担当に渡すタスクの情報は、monet が状態を変える前に作られる。予約の間に利用者が変えることもある
    "- 開始に合わせて、monet がこのタスクを「進行中」にした（「保留」なら変えていない）。最初に渡された情報の状態は古いことがあるので、今の状態は get_task で確かめる",
    "- ほかのタスクの完了を待たないと進められないときは、「保留」や「要確認」にせず、wait_for_prerequisites に待つタスクをすべて指定して回答を終える。全部が「完了」になると、monet がこの会話に続きを一度だけ送る。このツールが無ければ、待っていることを回答に書いて終える",
    waiting
      ? "- このタスクには、あとから自動で始まる別の依頼が残っている。この依頼の完了条件を満たしても「完了」にはしない"
      : "- 完了条件をすべて満たし、このタスクに残りの作業（ほかのスレッドの分を含む）が無いことを確かめたら「完了」（done）にする",
    "- 利用者の判断・確認・質問への答えを待つときは、待つ前に「要確認」（needs_review）にする。答えを受けて再開したら「進行中」（in_progress）に戻す",
    "- 一部だけ終わったとき、確かめられないときは状態を変えず、残りを回答に書く",
    "- タスクが「保留」のときは、どの場合も状態を変えない",
    "- 変えてよいのはこのタスクの状態だけ。ほかのタスクの状態は変えない",
  ].join("\n");

/**
 * 同じタスクに、自動委任か前提待ちで待機中の別の依頼があるか。先に「完了」にすると、このタスクを前提にする作業が早く始まる。
 * 確認待ちの提案は、始まるとは限らないので数えない。
 */
const hasWaiting = (db: Db, env: string, taskId: string, id: string) => {
  const { entries } = readAuto(db, env);
  return db
    .select()
    .from(jobs)
    .where(
      and(
        eq(jobs.environmentId, env),
        eq(jobs.taskId, taskId),
        eq(jobs.dismissed, false),
      ),
    )
    .all()
    .some(
      (row) =>
        row.id !== id &&
        (row.chatId
          ? // 送れなかった前提待ちは、もう自動では始まらない
            !!row.proposal.waiting && !row.proposal.waiting.error
          : entries.some(
              (e) => e.id === row.id && e.revision === revisionOf(row.proposal),
            )),
    );
};

/**
 * 担当に送信できた依頼のタスクを「進行中」にする（#1256）。「保留」（スヌーズ中を含む）は利用者の判断なので変えない。
 * 変更できなくても、送信は成功のままにする。
 */
const markInProgress = (
  repository: TaskRepository,
  { id, status }: Pick<TaskRow, "id" | "status">,
  sourceId: string,
) => {
  if (status === "in_progress" || status === "on_hold") return;
  const result = repository.updateProgress(
    id,
    { status: "in_progress" },
    // CoS の会話には「開始」の記録が残るので、出どころの会話を渡して重ねて書かないようにする
    { source: "auto", chatId: sourceId },
  );
  if (Result.isFailure(result))
    console.warn(
      "開始したタスクの状態を「進行中」にできませんでした:",
      result.error,
    );
};

/** 依頼文に添える、前提タスクの一覧。 */
const prerequisiteLines = (db: Db, env: string, ids: readonly string[]) =>
  ids.length
    ? [
        `前提タスク: ${ids
          .map((id) => {
            const task = db
              .select({ name: tasks.name, status: tasks.status })
              .from(tasks)
              .where(and(eq(tasks.environmentId, env), eq(tasks.id, id)))
              .get();
            return task
              ? `「${task.name}」（task_id: ${id}、${task.status === "done" ? "完了" : "未完了"}）`
              : `見つからないタスク（task_id: ${id}）`;
          })
          .join("、")}`,
      ]
    : [];

/** 担当の前提待ちを終える。続きは送らない。書き込みのトランザクションの中で呼ぶ。 */
export const endWaiting = (
  db: Db,
  row: Job,
  reason: string,
  automatic: boolean,
) => {
  const { waiting, ...proposal } = row.proposal;
  if (!waiting || !row.chatId) return;
  db.update(jobs).set({ proposal }).where(eq(jobs.id, row.id)).run();
  recordOutcome(
    db,
    row,
    row.taskId,
    { kind: "unwaited", reason, chatId: row.chatId, key: waiting.id },
    automatic,
  );
};

/** 利用者が、CoS の登録した開始を取り消した提案。 */
export const cancelStart = (
  db: Db,
  sourceId: string,
  { start, ...proposal }: Proposal,
): Proposal => {
  if (!start) return proposal;
  const latest = db
    .select({ id: messages.id })
    .from(messages)
    .where(and(eq(messages.chatId, sourceId), eq(messages.role, "user")))
    .orderBy(desc(messages.seq))
    .get();
  // 予約は、同じ ID のまま質問になる
  const queued = db
    .select({ id: queuedMessages.id })
    .from(queuedMessages)
    .where(eq(queuedMessages.chatId, sourceId))
    .all();
  return {
    ...proposal,
    startCancelled: [
      start.questionId,
      ...(latest ? [latest.id] : []),
      ...queued.map(({ id }) => id),
    ],
  };
};

/** CoS が登録した開始を、始まる前に確認待ちへ戻す（#1254）。書き込みのトランザクションの中で呼ぶ。 */
export const holdStart = (db: Db, id: string, reason: string, note = true) => {
  const row = db.select().from(jobs).where(eq(jobs.id, id)).get();
  if (!row?.proposal.start || row.chatId) return;
  const released = releaseAuto(db, row.environmentId, id);
  if (!released) return;
  const { start: _, ...proposal } = row.proposal;
  db.update(jobs)
    .set({
      proposal: {
        ...proposal,
        selectedAfter: released.after,
        selectedWorktree: released.worktree,
        startHeld: reason,
      },
    })
    .where(eq(jobs.id, id))
    .run();
  if (note) recordOutcome(db, row, row.taskId, { kind: "held", reason }, true);
};

/** 再生成・編集で回答を捨てるとき、その回答が登録した開始を戻し、送信済みの依頼に印を付ける（#1254）。 */
export const discardAnswers = (
  db: Db,
  sourceId: string,
  questionIds: readonly string[],
) => {
  return Result.try({
    try: () =>
      db.transaction(
        (tx) => {
          const rows = tx
            .select()
            .from(jobs)
            .where(eq(jobs.sourceId, sourceId))
            .all();
          // 担当の回答をやり直すと、その回答が登録した前提待ちも無くなる
          for (const row of tx
            .select()
            .from(jobs)
            .where(eq(jobs.chatId, sourceId))
            .all())
            if (questionIds.includes(row.proposal.waiting?.questionId ?? ""))
              endWaiting(
                tx,
                row,
                "登録した回答を再生成・編集でやり直したため",
                true,
              );
          for (const row of rows) {
            const started = row.proposal.start?.questionId;
            if (
              !questionIds.includes(row.questionId) &&
              (started === undefined || !questionIds.includes(started))
            )
              continue;
            if (row.chatId)
              tx.update(jobs)
                .set({ proposal: { ...row.proposal, superseded: true } })
                .where(eq(jobs.id, row.id))
                .run();
            else if (started !== undefined && questionIds.includes(started))
              // 記録も捨てる回答と一緒に消えるので、カードだけで知らせる
              holdStart(
                tx,
                row.id,
                "登録した回答を再生成・編集でやり直したため",
                false,
              );
          }
        },
        { behavior: "immediate" },
      ),
    catch: (cause) => new DatabaseError({ cause }),
  });
};

const isWithdrawn = and(
  eq(jobs.dismissed, true),
  isNull(jobs.chatId),
  sql`json_extract(${jobs.proposal}, '$.withdrawn') IS NOT NULL`,
);

export const createCosDelegations = (
  db: Db,
  repository: TaskRepository,
  submit: ReturnType<typeof createThreadSubmit>,
  onCreated?: (id: string) => void,
) => {
  const forSource = (sourceId: string) =>
    and(
      eq(jobs.sourceId, sourceId),
      eq(jobs.environmentId, sourceOf(db, sourceId) ?? ""),
      eq(jobs.dismissed, false),
    );
  const job = (sourceId: string, id: string) =>
    db
      .select()
      .from(jobs)
      .where(and(forSource(sourceId), eq(jobs.id, id)))
      .get();
  /** まだ送信も worktree の保存もしていないか。取り下げた提案も、元に戻したあとのために含める。 */
  const unprepared = (id: string) => {
    const row = db.select().from(jobs).where(eq(jobs.id, id)).get();
    return !!row && !row.chatId && !row.proposal.workspace;
  };
  const baseDirectory = (sourceId: string, id: string) => {
    const row = job(sourceId, id);
    if (
      !row ||
      row.chatId ||
      row.proposal.chat_id ||
      row.proposal.workspace ||
      (row.taskId && !destination(db, row.environmentId, row.taskId))
    )
      return;
    return db
      .select()
      .from(environments)
      .where(eq(environments.id, row.environmentId))
      .get()?.directories[0];
  };
  return {
    linkTarget: (sourceId: string, mention: LinkMention) => {
      const env = sourceOf(db, sourceId);
      return env ? linkTargetOf(db, env, sourceId, mention) : null;
    },
    saveProgress: (sourceId: string, requestId: string, answerId: string) =>
      db.transaction(
        (tx) => {
          const row = tx
            .select()
            .from(jobs)
            .where(and(forSource(sourceId), eq(jobs.id, requestId)))
            .get();
          if (!row?.taskId || !row.chatId) return false;
          const target = destination(
            tx,
            row.environmentId,
            row.taskId,
            row.chatId,
          );
          if (!target?.chat) return false;
          const report = workerReport(tx, target.chat, []);
          if (
            report.state !== "回答終了" ||
            !report.summary ||
            report.answerId !== answerId
          )
            return false;
          const entry = `【${row.proposal.title}】${report.summary}`;
          const previous = target.task.progressNote;
          if (previous.split("\n").includes(entry)) return true;
          return Result.isSuccess(
            repository.updateProgress(row.taskId, {
              progressNote: [previous, entry].filter(Boolean).join("\n"),
            }),
          );
        },
        { behavior: "immediate" },
      ),
    list: (
      sourceId: string,
      pendingFor: (id: string) => readonly { toolName: string }[] = () => [],
    ) =>
      db
        .select()
        .from(jobs)
        .where(forSource(sourceId))
        .orderBy(desc(jobs.createdAt))
        .all()
        .flatMap((row) => {
          const target = row.taskId
            ? destination(
                db,
                row.environmentId,
                row.taskId,
                row.chatId ?? row.proposal.chat_id,
              )
            : undefined;
          if (row.taskId && !target) return [];
          const report =
            row.chatId && target?.chat
              ? workerReport(db, target.chat, pendingFor(row.chatId))
              : null;
          return [
            {
              ...row,
              report,
              /** 担当がルーティンで実行条件を確認しながら待っているか。表示だけに使う。 */
              routineWait:
                row.chatId &&
                target &&
                report?.state === "回答終了" &&
                !report.queued
                  ? routineWaitOf(db, {
                      chatId: row.chatId,
                      messageId: row.proposal.messageId,
                      taskStatus: target.task.status,
                    })
                  : null,
              taskName: target?.task.name ?? row.proposal.new_task,
              taskStatus: target?.task.status ?? null,
              chatName: target?.chat?.title,
              revision: revisionOf(row.proposal),
              /** 提案に付いた前提タスク。 */
              after: prerequisitesOf(row.proposal),
              changes: row.chatId
                ? []
                : changesOf(db, row.environmentId, row.proposal),
            },
          ];
        }),
    /**
     * 送信したあとでタスクが完了し、一覧から外れた依頼。完了したかはタスクの状態だけで決める。
     * アーカイブしたタスクの分も、あとから確かめられるように含める。
     */
    finished: (sourceId: string) => {
      const env = sourceOf(db, sourceId);
      if (!env) return [];
      return (
        db
          .select({
            id: jobs.id,
            proposal: jobs.proposal,
            taskName: tasks.name,
            archivedAt: tasks.archivedAt,
            chatId: chats.id,
          })
          .from(jobs)
          .innerJoin(tasks, eq(tasks.id, jobs.taskId))
          // 開ける会話だけをつなぐ
          .leftJoin(
            chats,
            and(
              eq(chats.id, jobs.chatId),
              eq(chats.taskId, jobs.taskId),
              worker,
            ),
          )
          .where(
            and(
              forSource(sourceId),
              isNotNull(jobs.chatId),
              eq(tasks.environmentId, env),
              eq(tasks.status, "done"),
            ),
          )
          .orderBy(desc(jobs.createdAt))
          .limit(MAX_FINISHED)
          .all()
          .map(({ proposal, archivedAt, ...row }) => ({
            ...row,
            title: proposal.title,
            archived: archivedAt !== null,
          }))
      );
    },
    /** CoS が取り下げ、利用者が元に戻せる提案。 */
    withdrawn: (sourceId: string) => {
      const env = sourceOf(db, sourceId);
      if (!env) return [];
      return db
        .select()
        .from(jobs)
        .where(
          and(
            eq(jobs.sourceId, sourceId),
            eq(jobs.environmentId, env),
            isWithdrawn,
          ),
        )
        .orderBy(desc(sql`json_extract(${jobs.proposal}, '$.withdrawn.at')`))
        .limit(MAX_WITHDRAWN)
        .all()
        .flatMap((row) => {
          const { withdrawn } = row.proposal;
          const evidence =
            withdrawn?.achieved &&
            workerOf(db, env, withdrawn.achieved.chatId)?.chat;
          const target = row.taskId
            ? destination(db, env, row.taskId, row.proposal.chat_id)
            : undefined;
          if (!withdrawn || (row.taskId && !target)) return [];
          return [
            {
              id: row.id,
              title: row.proposal.title,
              taskName: target?.task.name ?? row.proposal.new_task,
              ...withdrawn,
              /** 達成した会話。開けなければ undefined。 */
              achievedChat: evidence && {
                id: evidence.id,
                title: evidence.title || "新しいスレッド",
              },
            },
          ];
        });
    },
    /** 取り下げた提案を確認待ちに戻す。自動委任の登録は戻さない。 */
    restore: (sourceId: string, id: string) =>
      db.transaction(
        (tx) => {
          const row = tx
            .select()
            .from(jobs)
            .where(
              and(
                eq(jobs.sourceId, sourceId),
                eq(jobs.environmentId, sourceOf(tx, sourceId) ?? ""),
                eq(jobs.id, id),
                isWithdrawn,
              ),
            )
            .get();
          if (!row) return false;
          const { withdrawn: _, ...proposal } = row.proposal;
          releaseAuto(tx, row.environmentId, id);
          tx.update(jobs)
            .set({
              dismissed: false,
              error: null,
              proposal: { ...proposal, restoredAt: Date.now() },
            })
            .where(eq(jobs.id, id))
            .run();
          recordOutcome(tx, row, row.taskId, { kind: "restored" }, false);
          return true;
        },
        { behavior: "immediate" },
      ),
    /**
     * revision は画面で見ていた版。違う内容では送信しない。
     * canStart は自動委任だけが渡す。渡されたら、利用者の操作ではない開始として記録する。
     */
    act: (
      sourceId: string,
      id: string,
      dismiss: boolean,
      revision = 0,
      canStart?: () => boolean,
      prepared?: Prepared,
    ) =>
      db.transaction(
        (tx) => {
          const where = and(forSource(sourceId), eq(jobs.id, id));
          const row = tx.select().from(jobs).where(where).get();
          const blocked = startBlocker(
            tx,
            sourceId,
            id,
            revision,
            dismiss ? "見送りに" : "開始",
          );
          if (!row) return { error: blocked ?? missing };
          // 見送りは元に戻せないので、見ていない内容は見送りにもしない
          if (dismiss && blocked) return { error: blocked };
          // 送信済みの依頼を外すと担当の追跡も止まる。古い画面から押されても残す（#1224）。
          if (dismiss && row.chatId)
            return { error: "すでに送信済みのため、見送りにしませんでした。" };
          if (dismiss) {
            tx.update(jobs)
              .set({
                dismissed: true,
                proposal: cancelStart(tx, row.sourceId, row.proposal),
              })
              .where(where)
              .run();
            recordOutcome(tx, row, row.taskId, { kind: "dismissed" }, false);
            return { error: null };
          }
          if (row.chatId) return { error: null };
          if (blocked) return { error: canStart ? null : blocked };
          if (canStart && !canStart()) return { error: null };
          let p = row.proposal;
          const automatic = canStart !== undefined;
          if (!automatic && (p.start || p.startHeld)) {
            // 利用者が自分で始めたので、CoS が開始したとは残さない
            const { start: _, startHeld: _held, ...rest } = p;
            p = rest;
            tx.update(jobs).set({ proposal: p }).where(where).run();
          }
          let taskId = row.taskId;
          const fail = (error: string) => {
            tx.update(jobs).set({ error }).where(where).run();
            recordOutcome(
              tx,
              row,
              taskId,
              { kind: "failed", error },
              automatic,
            );
            return { error };
          };
          if (prepared && "error" in prepared) return fail(prepared.error);
          if (prepared) {
            // 作成中に環境のディレクトリや依頼が変わったら送らず、次の確認でやり直す
            if (baseDirectory(sourceId, id) !== prepared.cwd)
              return { error: null };
            p = { ...p, workspace: prepared.workspace };
            tx.update(jobs).set({ proposal: p }).where(where).run();
          }
          if (
            p.workspace &&
            !matchesWorktree(p.workspace.path, p.workspace.branch)
          )
            return fail("worktree とブランチを確認できません。");
          if (!taskId && p.new_task) {
            const made = repository.createTask({
              name: p.new_task,
              description: p.completion,
              environmentId: row.environmentId,
            });
            if (Result.isFailure(made))
              return fail("タスクを作成できませんでした。");
            taskId = made.value.id;
            tx.update(jobs).set({ taskId }).where(where).run();
            onCreated?.(taskId);
          }
          if (!taskId) return fail(missing);
          const target = destination(tx, row.environmentId, taskId, p.chat_id);
          if (!target) return fail(missing);
          const prompt = [
            p.prompt,
            `背景: ${p.background}`,
            `出典: ${p.sources}`,
            `完了条件: ${p.completion}`,
            `対象外: ${p.exclusions}`,
            ...prerequisiteLines(
              tx,
              row.environmentId,
              readAuto(tx, row.environmentId).entries.find(
                (e) => e.id === id && e.revision === revisionOf(p),
              )?.after ??
                (p.selectedAfter === undefined
                  ? prerequisitesOf(p)
                  : toIds(p.selectedAfter)),
            ),
            statusHandling(hasWaiting(tx, row.environmentId, taskId, id)),
          ].join("\n");
          const messageId = crypto.randomUUID();
          const sent = submit(
            target.chat
              ? {
                  thread_id: target.chat.groupId,
                  chat_id: target.chat.id,
                  prompt,
                }
              : { task_id: taskId, title: p.title, prompt },
            p.workspace?.path,
            messageId,
          );
          if ("error" in sent) return fail(sent.error);
          tx.update(jobs)
            .set({
              chatId: sent.chat_id,
              threadId: sent.thread_id,
              queued: sent.queued,
              error: null,
              proposal: { ...p, messageId },
            })
            .where(where)
            .run();
          recordOutcome(
            tx,
            row,
            taskId,
            {
              kind: "started",
              chatId: sent.chat_id,
              queued: sent.queued,
            },
            automatic,
          );
          markInProgress(repository, target.task, sourceId);
          return { error: null };
        },
        { behavior: "immediate" },
      ),
    /**
     * 前提がそろった担当に、続きを一度だけ送る。前提待ちを外すのと送信を同じトランザクションで行うので、
     * 再起動や別の確認と重なっても、送るのは 1 回だけになる。送れなければ理由を残し、送り直さない。
     */
    resume: (id: string, waitId: string, canResume: () => boolean) =>
      db.transaction(
        (tx) => {
          const row = tx.select().from(jobs).where(eq(jobs.id, id)).get();
          if (!row?.taskId || !row.chatId || row.dismissed) return false;
          const { waiting, ...proposal } = row.proposal;
          if (!waiting || waiting.id !== waitId || waiting.error) return false;
          if (!canResume()) return false;
          const target = destination(
            tx,
            row.environmentId,
            row.taskId,
            row.chatId,
          );
          if (!target?.chat) return false;
          const save = (next: Proposal, queued = row.queued) =>
            tx
              .update(jobs)
              .set({ proposal: next, queued })
              .where(eq(jobs.id, id))
              .run();
          // 予約を取り消したあとに残った一時停止で、続きを止めない（予約があれば canResume が待たせる）
          tx.update(chats)
            .set({ queuePaused: false })
            .where(eq(chats.id, target.chat.id))
            .run();
          const sent = submit(
            {
              thread_id: target.chat.groupId,
              chat_id: target.chat.id,
              prompt: [
                `前提タスクがすべて完了したので、前提待ちにしていた依頼「${proposal.title}」の続きを進めてください。（前提待ちの登録に合わせて、monet が自動で送りました）`,
                ...prerequisiteLines(tx, row.environmentId, waiting.after),
                ...(waiting.note
                  ? [`前提待ちにしたときのメモ: ${waiting.note}`]
                  : []),
                "依頼の範囲・完了条件・対象外は、はじめの依頼のままです。済んだ作業は繰り返さないでください。",
                "この送信は、利用者の承認・確認・質問への回答の代わりにはなりません。必要なら、これまでどおり利用者に確かめてください。",
                statusHandling(
                  hasWaiting(tx, row.environmentId, row.taskId, id),
                ),
              ].join("\n"),
            },
            undefined,
            waiting.id,
          );
          if ("error" in sent) {
            save({
              ...row.proposal,
              waiting: { ...waiting, error: sent.error },
            });
            recordOutcome(
              tx,
              row,
              row.taskId,
              {
                kind: "failed",
                error: `前提の完了後に続きを送れませんでした。${sent.error}`,
              },
              true,
            );
            return false;
          }
          save({ ...proposal, messageId: waiting.id }, sent.queued);
          recordOutcome(
            tx,
            row,
            row.taskId,
            {
              kind: "resumed",
              queued: sent.queued,
              chatId: row.chatId,
              key: waiting.id,
            },
            true,
          );
          markInProgress(repository, target.task, row.sourceId);
          return true;
        },
        { behavior: "immediate" },
      ),
    preview: async (sourceId: string, id: string) => {
      const cwd = baseDirectory(sourceId, id);
      if (!cwd) return { error: missing };
      const base = await worktreeBase(cwd);
      return Result.isFailure(base)
        ? { error: base.error.message }
        : { base: base.value };
    },
    /** 始まる時点の基点から worktree を作る。依頼への保存は、送信と同じトランザクションで act が行う。 */
    prepareLatest: async (sourceId: string, id: string): Promise<Prepared> => {
      const cwd = baseDirectory(sourceId, id);
      if (!cwd) return { error: missing };
      const made = await prepareWorktree(cwd, id, () => unprepared(id));
      return Result.isFailure(made)
        ? { error: made.error.message }
        : { cwd, workspace: made.value };
    },
    /** 手動の開始のために、始まる時点の基点から worktree を作って依頼に残す。 */
    prepare: async (sourceId: string, id: string, revision = 0) => {
      const blocked = startBlocker(db, sourceId, id, revision, "開始");
      if (blocked) return blocked;
      // 自動委任や別の画面が先に始めていたら、送信済みとして扱う（act は何もしない）
      const sent = () => !!job(sourceId, id)?.chatId;
      if (sent()) return null;
      const cwd = baseDirectory(sourceId, id);
      if (!cwd) return missing;
      const made = await prepareWorktree(cwd, id, () => unprepared(id));
      if (sent()) return null;
      if (Result.isFailure(made)) {
        const error = made.error.message;
        // 別の画面が先に準備・開始していたら、失敗とは記録しない
        db.transaction(
          () => {
            const row = job(sourceId, id);
            if (row && baseDirectory(sourceId, id) === cwd)
              recordOutcome(
                db,
                row,
                row.taskId,
                { kind: "failed", error },
                false,
              );
          },
          { behavior: "immediate" },
        );
        return error;
      }
      return db.transaction(
        (tx) => {
          // 作成中に取り下げられても、元に戻したあとで同じ worktree を使えるように残す
          const row = tx.select().from(jobs).where(eq(jobs.id, id)).get();
          if (row?.chatId) return null;
          const withdrawn = !!row?.proposal.withdrawn;
          if (
            !row ||
            (withdrawn
              ? row.proposal.workspace || row.proposal.chat_id
              : baseDirectory(sourceId, id) !== cwd)
          )
            return `依頼が変更されました。作成した worktree は保持しています（${made.value.path}）。`;
          tx.update(jobs)
            .set({ proposal: { ...row.proposal, workspace: made.value } })
            .where(eq(jobs.id, id))
            .run();
          return startBlocker(tx, sourceId, id, revision, "開始");
        },
        { behavior: "immediate" },
      );
    },
    inspect: async (chatId: string) => {
      const chat = db.select().from(chats).where(eq(chats.id, chatId)).get();
      if (!chat?.taskId) return null;
      // 依頼に残るのは担当の会話の ID だけなので、分岐した会話でも見つかるように、
      // 分岐で引き継ぐタスクと作業ディレクトリで照合する（#1252）
      const row = db
        .select()
        .from(jobs)
        .where(and(eq(jobs.taskId, chat.taskId), isNotNull(jobs.chatId)))
        .all()
        .find((item) => item.proposal.workspace?.path === chat.cwd);
      const workspace = row?.proposal.workspace;
      if (
        !row ||
        !workspace ||
        !destination(db, row.environmentId, chat.taskId, chatId)
      )
        return null;
      const status = matchesWorktree(workspace.path, workspace.branch)
        ? await inspectWorktree(workspace)
        : null;
      return {
        workspace,
        status: status && Result.isSuccess(status) ? status.value : null,
      };
    },
  };
};
