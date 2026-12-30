/**
 * CoS の AI を起動するきっかけ（イベント。#1244）の保存。環境ごとに app_state へ 1 件で持つ。
 * 再起動しても失われず、別のプロセス（`monet mcp`）からも足せるよう、メモリには持たない。
 */
import { eq, like } from "drizzle-orm";
import * as z from "zod";
import { cosChatId, isCos } from "../chat/cos.ts";
import {
  isThreadNoteEntry,
  type ThreadNoteEntry,
} from "../chat/thread-note.ts";
import type { Db } from "../db/index.ts";
import { appState, chats } from "../db/schema.ts";
import { readAuto } from "./cos-auto-entries.ts";

const KEY_PREFIX = "cos-events:";

const cosEvent = z.object({
  kind: z.enum([
    /** 担当の回答が終わった。 */
    "finished",
    /** 担当がエラーで止まった。 */
    "failed",
    /** 担当が monet の終了で途中で止まった。 */
    "interrupted",
    /** 担当が質問への答えを待っている。 */
    "question",
    /** 担当がツール実行の承認を待っている。 */
    "approval",
    /** タスクが、利用者以外の操作で「要確認」になった。 */
    "review",
  ]),
  taskId: z.string(),
  /** 担当の会話。review では、状態を変えた会話（会話からの変更のとき）。 */
  chatId: z.string().optional(),
  questionId: z.string().optional(),
  approvalId: z.string().optional(),
  /** 起きた日時（ミリ秒）。 */
  at: z.number(),
  /** 自動の報告の生成中に `monet mcp` から変えられたとき、その報告の質問。報告自身の変更かもしれない。 */
  during: z.string().optional(),
  /** 再起動で途切れて、送り直した回数。 */
  retries: z.number().default(0),
  /** 会話に記録した、この出来事。v0.74.0 以前に残したものや、記録できなかったものには無い。 */
  entry: z.custom<ThreadNoteEntry>(isThreadNoteEntry).optional(),
});
export type CosEvent = z.infer<typeof cosEvent>;

/** 1 日 1 回の報告で伝えた、タスクごとの値と、そのときの最後の変更の ID（cos-daily.ts）。 */
const dailyTold = z.record(
  z.string(),
  z.record(
    z.string(),
    z.object({ value: z.string().nullable(), rev: z.string().optional() }),
  ),
);
export type DailyTold = z.infer<typeof dailyTold>;

const inflight = z.object({
  messageId: z.string(),
  events: z.array(cosEvent),
  /** イベントを送ったときの、1 日 1 回の報告の材料。答えている間の変化を見分ける。 */
  seen: dailyTold.optional(),
  /** 1 日 1 回の報告（#1261）のとき。 */
  daily: z.object({ told: dailyTold, retries: z.number() }).optional(),
});

const cosEventState = z.object({
  /** まだ CoS に送っていないイベント。 */
  pending: z.array(cosEvent).default([]),
  /** CoS からの依頼に答えている担当の会話と、その質問、知らせた承認。 */
  watching: z
    .record(
      z.string(),
      z.object({ questionId: z.string(), approvals: z.array(z.string()) }),
    )
    .default({}),
  /** 今 CoS が答えているイベント。 */
  inflight: inflight.nullable().default(null),
  /** 最後まで終わらなかった報告。利用者が再生成して終われば、伝えたことにする。 */
  unfinished: inflight.nullable().default(null),
  /** イベントで回答を始めた日時（上限の判定に使う）。 */
  starts: z.array(z.number()).default([]),
  /** 順番や CoS の回答の終了を待っている、1 日 1 回の報告（#1261）。retries は送り直した回数。 */
  daily: z.object({ retries: z.number() }).nullable().default(null),
  /** 最後に 1 日 1 回の報告を始めた日時。同じ日に 2 回始めない。 */
  dailyAt: z.number().nullable().default(null),
});
export type CosEventState = z.infer<typeof cosEventState>;

const parse = (value: unknown): CosEventState => {
  const saved = cosEventState.safeParse(value ?? {});
  return saved.success ? saved.data : cosEventState.parse({});
};

/** イベントの記録がある環境と、その内容。 */
export const listCosEventStates = (
  db: Db,
): { env: string; state: CosEventState }[] =>
  db
    .select()
    .from(appState)
    .where(like(appState.key, `${KEY_PREFIX}%`))
    .all()
    .map(({ key, value }) => ({
      env: key.slice(KEY_PREFIX.length),
      state: parse(value),
    }));

/** 読んでから書くまでに別のプロセスに割り込まれないように、内容を変える。 */
export const changeCosEvents = <T>(
  db: Db,
  env: string,
  change: (state: CosEventState, tx: Db) => T,
): T =>
  db.transaction(
    (tx) => {
      const key = KEY_PREFIX + env;
      const stored = tx
        .select()
        .from(appState)
        .where(eq(appState.key, key))
        .get()?.value;
      const state = parse(stored);
      const before = JSON.stringify(state);
      const result = change(state, tx);
      if (JSON.stringify(state) !== before) {
        const row = { key, value: state, updatedAt: new Date() };
        tx.insert(appState)
          .values(row)
          .onConflictDoUpdate({ target: appState.key, set: row })
          .run();
      }
      return result;
    },
    { behavior: "immediate" },
  );

const OWNER_KEY = "cos-event-owner";
const eventOwner = z.object({
  id: z.string(),
  pid: z.number(),
  /** 担当している間、増やし続ける数。 */
  beat: z.number(),
});
export type CosEventOwner = z.infer<typeof eventOwner>;

/** 自動の報告を担当するサーバ。書き込みのロックを取らずに読む。 */
export const readCosEventOwner = (db: Db): CosEventOwner | undefined => {
  const saved = eventOwner.safeParse(
    db.select().from(appState).where(eq(appState.key, OWNER_KEY)).get()?.value,
  );
  return saved.success ? saved.data : undefined;
};

/**
 * 自動の報告を担当するサーバを読み、必要なら変える。同じ DB で monet を 2 つ動かしても、
 * 報告や再起動後の復元が二重にならないよう、1 つだけが担当する。
 */
export const changeCosEventOwner = (
  db: Db,
  change: (owner: CosEventOwner | undefined) => CosEventOwner | undefined,
) =>
  db.transaction(
    (tx) => {
      const next = change(readCosEventOwner(tx));
      if (next === undefined) return;
      const row = { key: OWNER_KEY, value: next, updatedAt: new Date() };
      tx.insert(appState)
        .values(row)
        .onConflictDoUpdate({ target: appState.key, set: row })
        .run();
    },
    { behavior: "immediate" },
  );

/** 使える状態の、環境の CoS の会話。まだ開いていない・アーカイブ済みなら undefined。 */
export const activeCosOf = (db: Db, env: string) => {
  const row = db
    .select()
    .from(chats)
    .where(eq(chats.id, cosChatId(env)))
    .get();
  return row && isCos(row) && !row.archivedAt && !row.branchArchivedAt
    ? row
    : undefined;
};

/** 同じ担当・同じタスクの古いイベントは、新しいものに置き換える。同時に待っている承認は、どれも残す。置き換えたものを返す。 */
export const putCosEvent = (
  state: CosEventState,
  event: CosEvent,
): CosEvent[] => {
  const same = (other: CosEvent) =>
    event.kind === "review" || other.kind === "review"
      ? other.kind === event.kind && other.taskId === event.taskId
      : other.chatId === event.chatId &&
        (event.approvalId === undefined ||
          other.approvalId === undefined ||
          event.approvalId === other.approvalId);
  const replaced = state.pending.filter(same);
  state.pending = [...state.pending.filter((other) => !same(other)), event];
  return replaced;
};

/** タスクが利用者以外の操作で「要確認」になった。会話からの変更なら chatId を渡す。 */
export const queueReviewEvent = (
  db: Db,
  env: string,
  input: {
    taskId: string;
    chatId?: string | undefined;
    /** `monet mcp`（別のプロセス）からの変更。どの会話が変えたかは分からない。 */
    external: boolean;
    at: number;
    /** 会話に記録した、状態の変更。 */
    entry: ThreadNoteEntry | undefined;
  },
) => {
  if (!readAuto(db, env).events || activeCosOf(db, env) === undefined) return;
  changeCosEvents(db, env, (state) => {
    putCosEvent(state, {
      kind: "review",
      taskId: input.taskId,
      ...(input.chatId === undefined ? {} : { chatId: input.chatId }),
      ...(input.external && state.inflight !== null
        ? { during: state.inflight.messageId }
        : {}),
      at: input.at,
      retries: 0,
      ...(input.entry === undefined ? {} : { entry: input.entry }),
    });
  });
};
