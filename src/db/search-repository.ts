import { Result } from "@praha/byethrow";
import { type SQL, sql } from "drizzle-orm";
import { SEARCH_KINDS, type SearchFilters } from "../search/filters.ts";
import { slackMessageKey } from "../search/slack-permalink.ts";
import { DatabaseError } from "./chat-repository.ts";
import type { Db } from "./index.ts";
import type { TaskRow } from "./schema.ts";

/** 検索で一致した発言（#115）。 */
export type MessageHit = {
  chatId: string;
  groupId: string;
  messageId: string;
  role: "user" | "assistant";
  snippet: Snippet;
};

/** 一致した会話タイトル。 */
export type TitleHit = { chatId: string; groupId: string; title: string };

/** 名前または関連リンクが一致したタスク（#365）。 */
export type TaskHit = {
  taskId: string;
  name: string;
  environmentId: string | null;
  status: TaskRow["status"];
  archived: boolean;
  matchedIn: "name" | "link";
  matchedLink?: string;
};

/** タイトル・別名・本文が一致したノート（#365）。 */
export type PageHit = {
  pageId: string;
  wikiId: string;
  title: string;
  /** どこが一致したか（タイトル → 別名 → 本文の順に見る）。 */
  matchedIn: "title" | "alias" | "body";
  /** 一致した別名（matchedIn が alias のとき）。 */
  alias?: string;
  /** 本文の一致箇所の抜粋（matchedIn が body のとき）。 */
  snippet?: Snippet;
};

/** 一致箇所の前後を切り出した抜粋。 */
export type Snippet = { before: string; match: string; after: string };

/** SQLite の lower() と同じく、英字（ASCII）だけ小文字にする。長さは変わらない。 */
const asciiLower = (text: string) =>
  text.replace(/[A-Z]/g, (c) => c.toLowerCase());

const SNIPPET_CONTEXT = 40;

/** 本文から一致箇所の前後を切り出す。改行は空白にする。 */
export const makeSnippet = (text: string, query: string): Snippet => {
  const flat = text.replace(/\s+/g, " ");
  const index = asciiLower(flat).indexOf(asciiLower(query));
  if (index < 0) {
    return { before: "", match: "", after: flat.slice(0, SNIPPET_CONTEXT * 2) };
  }
  const start = Math.max(0, index - SNIPPET_CONTEXT);
  const end = Math.min(flat.length, index + query.length + SNIPPET_CONTEXT);
  return {
    before: `${start > 0 ? "…" : ""}${flat.slice(start, index)}`,
    match: flat.slice(index, index + query.length),
    after: `${flat.slice(index + query.length, end)}${end < flat.length ? "…" : ""}`,
  };
};

/** 見出し（タスク・ノート）ごとの件数の上限。 */
const SECTION_LIMIT = 50;

/** 保存した会話・タスク・ノートの検索（#115, #365）。 */
export const createSearchRepository = (db: Db) => ({
  /**
   * 会話タイトルと、発言のテキストを部分一致で探す（英字の大文字・小文字は区別しない）。
   * 分岐した会話が引き継いだ発言（分岐元の写し）は除く。発言は新しい順。
   * タスク名（アーカイブ済みも含む。更新の新しい順）と、すべての Wiki のノートのタイトル・別名・本文
   * （タイトル・別名の一致を本文だけの一致より先に）も同じ要領で探す（#365）。
   */
  search: (
    query: string,
    limit = 100,
    filters: SearchFilters = {},
  ): Result.Result<
    {
      titles: TitleHit[];
      messages: MessageHit[];
      tasks: TaskHit[];
      pages: PageHit[];
    },
    DatabaseError
  > =>
    Result.try({
      try: () => {
        const kinds = filters.kinds ?? SEARCH_KINDS;
        const statusMatches = (column: SQL) => {
          if (filters.statuses === undefined) return sql`true`;
          if (filters.statuses.length === 0) return sql`false`;
          const statuses = sql.join(
            filters.statuses.map((status) => sql`${status}`),
            sql`, `,
          );
          return sql`${column} IN (${statuses})`;
        };
        const taskMatches = sql`
          ${statusMatches(sql`t.status`)}
          AND (${filters.includeArchived !== false} OR t.archived_at IS NULL)
        `;
        const threadMatches = sql`
          (${filters.includeArchived !== false} OR c.archived_at IS NULL)
          AND (
            (c.task_id IS NULL AND ${filters.includeUnassigned !== false})
            OR (c.task_id IS NOT NULL AND ${taskMatches})
          )
        `;
        const titles = !kinds.includes("thread")
          ? []
          : db.all<TitleHit>(sql`
          SELECT c.id AS chatId, c.group_id AS groupId, c.title
          FROM chats c
          LEFT JOIN tasks t ON t.id = c.task_id
          -- タスク管理スレッド（#391）は検索に出さない
          WHERE c.title <> '' AND instr(lower(c.title), lower(${query})) > 0
            AND c.manages_task_id IS NULL AND ${threadMatches}
          ORDER BY c.updated_at DESC
        `);
        const rows = !kinds.includes("thread")
          ? []
          : db.all<{
              chatId: string;
              groupId: string;
              messageId: string;
              role: "user" | "assistant";
              text: string;
            }>(sql`
          WITH ordered AS (
            SELECT
              id, chat_id, role, parts, created_at,
              ROW_NUMBER() OVER (PARTITION BY chat_id ORDER BY seq) - 1 AS idx
            FROM messages
          )
          SELECT
            o.chat_id AS chatId,
            c.group_id AS groupId,
            o.id AS messageId,
            o.role AS role,
            json_extract(p.value, '$.text') AS text
          FROM ordered o
          JOIN chats c ON c.id = o.chat_id
          LEFT JOIN tasks t ON t.id = c.task_id
          JOIN json_each(o.parts) p
          WHERE o.idx >= c.inherited_count
            AND c.manages_task_id IS NULL
            AND ${threadMatches}
            AND json_extract(p.value, '$.type') = 'text'
            AND instr(lower(json_extract(p.value, '$.text')), lower(${query})) > 0
          ORDER BY o.created_at DESC, o.id
          LIMIT ${limit * 2}
        `);
        const seen = new Set<string>();
        const messages: MessageHit[] = [];
        for (const row of rows) {
          if (seen.has(row.messageId)) continue;
          seen.add(row.messageId);
          messages.push({
            chatId: row.chatId,
            groupId: row.groupId,
            messageId: row.messageId,
            role: row.role,
            snippet: makeSnippet(row.text, query),
          });
          if (messages.length >= limit) break;
        }
        const slackKey = kinds.includes("task")
          ? slackMessageKey(query)
          : undefined;
        // Slack の場合だけパスで候補を絞り、ホストとメッセージの完全一致を確かめる。
        const linkMatches =
          slackKey === undefined
            ? sql`instr(lower(l.url), lower(${query})) > 0`
            : sql`l.id IN (SELECT value FROM json_each(${JSON.stringify(
                db
                  .all<{ id: string; url: string }>(
                    sql`SELECT id, url FROM task_links WHERE instr(url, ${slackKey}) > 0`,
                  )
                  .filter((link) => slackMessageKey(link.url) === slackKey)
                  .map((link) => link.id),
              )}))`;
        const tasks: TaskHit[] = !kinds.includes("task")
          ? []
          : db
              .all<
                Omit<TaskHit, "archived" | "matchedIn" | "matchedLink"> & {
                  archived: number;
                  link: string | null;
                }
              >(sql`
            WITH hits AS MATERIALIZED (
              SELECT t.id AS taskId, t.name, t.environment_id AS environmentId, t.status,
                t.archived_at IS NOT NULL AS archived, t.updated_at,
                instr(lower(t.name), lower(${query})) AS nameMatch,
                (SELECT coalesce(l.label, l.url) FROM task_links l
                 WHERE l.task_id = t.id AND ${linkMatches}
                 ORDER BY l.id LIMIT 1) AS link
              FROM tasks t WHERE ${taskMatches}
            )
            SELECT taskId, name, environmentId, status, archived,
              CASE WHEN nameMatch = 0 THEN link END AS link
            FROM hits WHERE nameMatch > 0 OR link IS NOT NULL
            ORDER BY updated_at DESC LIMIT ${SECTION_LIMIT}
          `)
              .map(({ archived, link, ...row }) => ({
                ...row,
                archived: archived === 1,
                ...(link === null
                  ? { matchedIn: "name" as const }
                  : { matchedIn: "link" as const, matchedLink: link }),
              }));
        const pageRows = !kinds.includes("note")
          ? []
          : db.all<{
              pageId: string;
              wikiId: string;
              title: string;
              body: string;
              alias: string | null;
              rank: number;
            }>(sql`
          SELECT * FROM (
            SELECT
              p.id AS pageId,
              p.wiki_id AS wikiId,
              p.title AS title,
              p.body AS body,
              (
                SELECT a.value FROM json_each(p.aliases) a
                WHERE instr(lower(a.value), lower(${query})) > 0
                LIMIT 1
              ) AS alias,
              CASE
                WHEN instr(lower(p.title), lower(${query})) > 0 THEN 0
                WHEN EXISTS (
                  SELECT 1 FROM json_each(p.aliases) a
                  WHERE instr(lower(a.value), lower(${query})) > 0
                ) THEN 1
                WHEN instr(lower(p.body), lower(${query})) > 0 THEN 2
                ELSE 3
              END AS rank,
              p.updated_at AS updatedAt
            FROM wiki_pages p
            JOIN wikis w ON w.id = p.wiki_id
            WHERE p.merged_into_page_id IS NULL AND w.scope = 'wiki' AND (w.task_private = 0 OR EXISTS (
              SELECT 1 FROM tasks t
              WHERE t.task_wiki_id = p.wiki_id AND t.wiki_mode IN ('task', 'both')
            ))
          )
          WHERE rank < 3
          ORDER BY rank, updatedAt DESC
          LIMIT ${SECTION_LIMIT}
        `);
        const pages = pageRows.map((row): PageHit => {
          const base = {
            pageId: row.pageId,
            wikiId: row.wikiId,
            title: row.title,
          };
          if (row.rank === 0) return { ...base, matchedIn: "title" };
          if (row.rank === 1 && row.alias !== null) {
            return { ...base, matchedIn: "alias", alias: row.alias };
          }
          return {
            ...base,
            matchedIn: "body",
            snippet: makeSnippet(row.body, query),
          };
        });
        return { titles, messages, tasks, pages };
      },
      catch: (cause) => new DatabaseError({ cause }),
    }),
});

export type SearchRepository = ReturnType<typeof createSearchRepository>;
