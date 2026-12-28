/**
 * 廃止したタスク管理スレッド（#313・#391。#1243 で廃止）の後始末。サーバの起動のたびに呼ぶ。
 *
 * 会話（chats.manages_task_id）とそのやり取りは残し、タスクの概要から開いて読める。
 * 送り終えていないイベントと、以前の「変更の依頼」（#372）だけを、あとから送られないように片付ける。
 */
import { Result } from "@praha/byethrow";
import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { DatabaseError } from "../db/chat-repository.ts";
import type { Db } from "../db/index.ts";
import {
  appState,
  chats,
  queuedMessages,
  taskStatusRequests,
} from "../db/schema.ts";

/** 以前の自動送信の本文（スキルの指定があれば、その呼び出しの行から）。 */
const QUEUED_EVENT =
  /(?:^\/[^\n]+\n)?^\[monet:task-event\][^\n]*\n<monet-task-event>\n[\s\S]*?\n<\/monet-task-event>/gm;
/** 以前の自動送信の設定（app_state）。 */
const SETTINGS_KEY = "task_events";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** 以前の「変更の依頼」のうち、結果の出ていないものを取り消し、画面にも出さない。依頼の記録は残す。 */
const retireStatusRequests = (tx: Tx, now: Date): number => {
  const active = tx
    .select({ id: taskStatusRequests.id })
    .from(taskStatusRequests)
    .where(inArray(taskStatusRequests.state, ["queued", "sent"]))
    .all()
    .map((row) => row.id);
  if (active.length > 0) {
    tx.delete(queuedMessages).where(inArray(queuedMessages.id, active)).run();
    tx.update(taskStatusRequests)
      .set({ state: "cancelled", resolvedAt: now })
      .where(inArray(taskStatusRequests.id, active))
      .run();
  }
  tx.update(taskStatusRequests)
    .set({ dismissedAt: now })
    .where(
      and(
        eq(taskStatusRequests.state, "failed"),
        isNull(taskStatusRequests.dismissedAt),
      ),
    )
    .run();
  return active.length;
};

/**
 * 予約から、monet が自動で積んだイベントを取り除く。
 * 利用者が書いた予約は残し、イベントとマージした予約（#444）からはイベントの部分だけを除く。
 */
const retireQueuedEvents = (tx: Tx): number => {
  const managers = tx
    .select({ id: chats.id })
    .from(chats)
    .where(isNotNull(chats.managesTaskId));
  const items = tx
    .select()
    .from(queuedMessages)
    .where(inArray(queuedMessages.chatId, managers))
    .all();
  let retired = 0;
  const emptied = new Set<string>();
  for (const { id, chatId, parts } of items) {
    let found = 0;
    const kept = parts.flatMap((part) => {
      const { type, text } = part as { type?: unknown; text?: unknown };
      if (type !== "text" || typeof text !== "string") return [part];
      const rest = text.replace(QUEUED_EVENT, () => {
        found++;
        return "";
      });
      if (rest === text) return [part];
      return rest.trim() === ""
        ? []
        : [{ ...(part as object), text: rest.trim() }];
    });
    if (found === 0) continue;
    retired += found;
    if (kept.length > 0) {
      tx.update(queuedMessages)
        .set({ parts: kept, updatedAt: new Date() })
        .where(eq(queuedMessages.id, id))
        .run();
      continue;
    }
    tx.delete(queuedMessages).where(eq(queuedMessages.id, id)).run();
    emptied.add(chatId);
  }
  // 予約が無くなった会話は、一時停止も解く（利用者があとで送る予約が止まったままにならないように）
  for (const chatId of emptied) {
    const left = tx
      .select({ id: queuedMessages.id })
      .from(queuedMessages)
      .where(eq(queuedMessages.chatId, chatId))
      .get();
    if (left === undefined)
      tx.update(chats)
        .set({ queuePaused: false })
        .where(eq(chats.id, chatId))
        .run();
  }
  return retired;
};

/** 片付けた依頼とイベントの数を返す。 */
export const retireTaskManager = (
  db: Db,
  now: Date = new Date(),
): Result.Result<{ requests: number; events: number }, DatabaseError> =>
  Result.try({
    try: () =>
      db.transaction(
        (tx) => {
          // 更新前の版で動き続けている `monet mcp` は、この設定を見てイベントを積むので、先に止める
          tx.update(appState)
            .set({
              value: sql`json_set(${appState.value}, '$.enabled', json('false'))`,
              updatedAt: now,
            })
            .where(
              and(
                eq(appState.key, SETTINGS_KEY),
                sql`json_extract(${appState.value}, '$.enabled') = 1`,
              ),
            )
            .run();
          return {
            requests: retireStatusRequests(tx, now),
            events: retireQueuedEvents(tx),
          };
        },
        { behavior: "immediate" },
      ),
    catch: (cause) => new DatabaseError({ cause }),
  });
