import { Result } from "@praha/byethrow";
import { and, eq, isNull } from "drizzle-orm";
import { cosChatId } from "../chat/cos.ts";
import { DatabaseError } from "../db/chat-repository.ts";
import {
  appState,
  chats,
  cosDelegations,
  type Db,
  queuedMessages,
  tasks,
} from "../db/index.ts";
import { appendThreadNote } from "../task/thread-notes.ts";

const DAY = 24 * 60 * 60 * 1000;
// 担当ごとの最終更新を通知済みの印にする。記録に失敗した場合は次回に再試行する。
export const patrolCos = (
  db: Db,
  env: string,
  waiting: ReadonlySet<string>,
  now: number,
) =>
  Result.try({
    try: () =>
      db.transaction(
        (tx) => {
          const id = cosChatId(env);
          const key = `cos-patrol:${env}`;
          const seen = new Map(
            Object.entries(
              (tx.select().from(appState).where(eq(appState.key, key)).get()
                ?.value ?? {}) as Record<string, number>,
            ),
          );
          const next = new Map<string, number>();
          const stalled: string[] = [];
          const counts = { 保留: 0, スヌーズ: 0, 返事待ち: 0, 通知済み: 0 };
          const targets = tx
            .selectDistinct({ chat: chats, task: tasks })
            .from(cosDelegations)
            .innerJoin(chats, eq(cosDelegations.chatId, chats.id))
            .innerJoin(tasks, eq(chats.taskId, tasks.id))
            .where(
              and(
                eq(cosDelegations.environmentId, env),
                eq(cosDelegations.taskId, tasks.id),
                eq(tasks.environmentId, env),
                eq(cosDelegations.dismissed, false),
                isNull(chats.archivedAt),
                isNull(chats.branchArchivedAt),
                isNull(tasks.archivedAt),
                isNull(chats.wikiPageId),
                isNull(chats.managesTaskId),
              ),
            )
            .all();
          for (const { chat, task } of targets) {
            if (task.status === "done") continue;
            if (task.status === "on_hold") {
              counts.保留++;
              continue;
            }
            if (task.snoozedUntil && task.snoozedUntil.getTime() > now) {
              counts.スヌーズ++;
              continue;
            }
            if (
              task.status === "needs_review" ||
              chat.status === "awaiting_approval" ||
              waiting.has(chat.id)
            ) {
              counts.返事待ち++;
              continue;
            }
            if (
              chat.status === "running" ||
              tx
                .select({ id: queuedMessages.id })
                .from(queuedMessages)
                .where(eq(queuedMessages.chatId, chat.id))
                .get()
            )
              continue;
            const at = Math.max(
              chat.updatedAt.getTime(),
              task.progressUpdatedAt?.getTime() ?? 0,
            );
            if (now - at < DAY) continue;
            next.set(chat.id, at);
            if (seen.get(chat.id) === at) {
              counts.通知済み++;
              continue;
            }
            stalled.push(
              `・${task.name} / ${chat.title || "新しいスレッド"}（${Math.floor((now - at) / 3600000)}時間更新なし）`,
            );
          }
          if (stalled.length) {
            const result = appendThreadNote(tx, id, {
              kind: "watch_routine",
              sourceLabel: "CoSの見回り",
              title: "更新のない会話があります",
              body: stalled.join("\n"),
              createdAt: new Date(now).toISOString(),
            });
            if (Result.isFailure(result) || !result.value.written)
              return { ok: false, detail: "CoSに記録できませんでした。" };
          }
          const row = {
            key,
            value: Object.fromEntries(next),
            updatedAt: new Date(now),
          };
          tx.insert(appState)
            .values(row)
            .onConflictDoUpdate({
              target: appState.key,
              set: { value: row.value, updatedAt: row.updatedAt },
            })
            .run();
          return {
            ok: true,
            detail: [
              `新しい停滞 ${stalled.length}件`,
              ...Object.entries(counts).map(
                ([label, count]) => `${label} ${count}件`,
              ),
            ].join(" ・ "),
          };
        },
        { behavior: "immediate" },
      ),
    catch: (cause) => new DatabaseError({ cause }),
  });
