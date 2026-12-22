import { useEffect, useState } from "react";
import type { WikiPageDto } from "../../router.ts";
import type { PathGraphItem } from "../components/path-graph.tsx";
import {
  type ConversationGraphDestination,
  conversationNode,
} from "./conversation-graph.ts";
import type { ChatGroup } from "./groups.ts";
import type { ApiClient } from "./orpc.ts";

type Origin = {
  chatId: string;
  pageId: string;
  taskId: string | null;
};
export type QuestionOrigin = Origin & {
  note?: Pick<WikiPageDto, "id" | "title" | "wikiKind" | "scope"> | undefined;
  question?: string | undefined;
  loading?: boolean | undefined;
};

const originsOf = (groups: readonly ChatGroup[]): Origin[] =>
  groups.flatMap((group) => {
    const root =
      group.branches.find((chat) => chat.id === group.groupId) ??
      group.branches.find((chat) => chat.parentId === null) ??
      group.primary;
    return root.wikiPageId === null
      ? []
      : [{ chatId: root.id, pageId: root.wikiPageId, taskId: root.taskId }];
  });

const questionText = (parts: readonly unknown[]) =>
  parts
    .flatMap((part) =>
      typeof part === "object" &&
      part !== null &&
      "type" in part &&
      part.type === "text" &&
      "text" in part &&
      typeof part.text === "string"
        ? [part.text]
        : [],
    )
    .join(" ")
    .trim();

const labelOfQuestion = (question?: string) =>
  question
    ? `質問「${Array.from(question).slice(0, 80).join("")}${Array.from(question).length > 80 ? "…" : ""}」`
    : "ノートについての質問";

/** 同じタスクの Wiki とタスク限定ノートからだけ起点を解決する。古い ID はマージ先に対応させる。 */
export const useNoteQuestionOrigins = (
  api: ApiClient,
  groups: readonly ChatGroup[],
  enabled: boolean,
  refreshSignal: unknown,
): ReadonlyMap<string, QuestionOrigin> => {
  const raw = originsOf(groups);
  // 同じグループ配列が再生成されても再取得のループにならないよう、ID と更新日時をキーにする。
  const signature = JSON.stringify(
    raw.map((origin) => [
      origin,
      groups.find((group) =>
        group.branches.some((chat) => chat.id === origin.chatId),
      )?.primary.updatedAt,
    ]),
  );
  const [loaded, setLoaded] = useState<{
    signature: string;
    entries: QuestionOrigin[];
  }>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: Wiki の更新を再取得の契機にする
  useEffect(() => {
    if (!enabled) return;
    const origins = (JSON.parse(signature) as [Origin, unknown][]).map(
      ([origin]) => origin,
    );
    let active = true;
    const load = async () => {
      const taskIds = [
        ...new Set(
          origins.flatMap((origin) =>
            origin.taskId === null ? [] : [origin.taskId],
          ),
        ),
      ];
      const byTask = new Map(
        await Promise.all(
          taskIds.map(async (taskId) => {
            const [pages, environmentPages, taskPages] = await Promise.all([
              api.wiki.list({ taskId }).catch(() => []),
              api.wiki.list({ taskId, environmentWiki: true }).catch(() => []),
              api.wiki.taskPages({ taskId }).catch(() => []),
            ]);
            return [
              taskId,
              [...pages, ...environmentPages, ...taskPages],
            ] as const;
          }),
        ),
      );
      const targetGroups = new Map<
        string,
        Promise<Awaited<ReturnType<ApiClient["wiki"]["quoteQuestions"]>>>
      >();
      const entries = await Promise.all(
        origins.map(async (origin): Promise<QuestionOrigin> => {
          const note =
            origin.taskId === null
              ? undefined
              : byTask
                  .get(origin.taskId)
                  ?.find(
                    (page) =>
                      page.id === origin.pageId ||
                      page.redirectedPageIds?.includes(origin.pageId),
                  );
          let question: string | undefined;
          if (note !== undefined && origin.taskId !== null) {
            const key = JSON.stringify([origin.taskId, note.id]);
            let questions = targetGroups.get(key);
            if (questions === undefined) {
              questions = api.wiki
                .quoteQuestions({ taskId: origin.taskId, pageId: note.id })
                .catch(() => []);
              targetGroups.set(key, questions);
            }
            const first = (await questions).find(
              (entry) => entry.chat.id === origin.chatId,
            )?.messages[0];
            if (first) question = questionText(first.parts);
          }
          if (!question) {
            const chat = await api.chats
              .get({ id: origin.chatId })
              .catch(() => undefined);
            const first = chat?.messages.find(
              (message) => message.role === "user",
            );
            if (first) question = questionText(first.parts);
          }
          return { ...origin, note, question };
        }),
      );
      if (active) setLoaded({ signature, entries });
    };
    void load();
    return () => {
      active = false;
    };
  }, [api, enabled, signature, refreshSignal]);
  const entries =
    loaded?.signature === signature
      ? loaded.entries
      : raw.map((origin) => ({ ...origin, loading: true }));
  return new Map(
    entries.map((origin) => [conversationNode(origin.chatId), origin]),
  );
};

/** 会話の木を保ったまま、ノート起点の質問スレッドだけを起点ノート配下にまとめる。 */
export const attachNoteQuestionRoots = ({
  root,
  items,
  targets,
  origins,
  activeChatRoot,
  currentNote,
  representedChats = new Map(),
}: {
  root: PathGraphItem;
  items: readonly PathGraphItem[];
  targets: ReadonlyMap<string, ConversationGraphDestination>;
  origins: ReadonlyMap<string, QuestionOrigin>;
  activeChatRoot?: string | undefined;
  currentNote?: { id: string } | undefined;
  representedChats?: ReadonlyMap<string, string>;
}) => {
  const rows = [root, ...items];
  const byKey = new Map(rows.map((row) => [row.key, row]));
  const destinations = new Map(targets);
  // 他のスレッドの会話を既に表示中のサイドカラムで表現している場合は、その会話ノードを
  // 二重に描かず、分岐・ノートなどの子孫を実際のカラムに結び直す。
  const replaced = new Map(
    [...representedChats].filter(
      ([from, to]) => from !== to && byKey.has(from) && byKey.has(to),
    ),
  );
  const emptyForks = new Set(
    rows
      .filter(
        (row) =>
          row.kind === "fork" &&
          !rows.some(
            (child) => child.parentKey === row.key && !replaced.has(child.key),
          ),
      )
      .map((row) => row.key),
  );
  for (const key of [...replaced.keys(), ...emptyForks])
    destinations.delete(key);
  const children = new Map<
    string | undefined,
    { row: PathGraphItem; increment: number }[]
  >();
  const notes = new Map<string, PathGraphItem>();
  if (currentNote !== undefined) notes.set(root.key, root);
  const add = (row: PathGraphItem, increment: number) => {
    const inner = children.get(row.parentKey) ?? [];
    inner.push({ row, increment });
    children.set(row.parentKey, inner);
  };
  for (const item of rows) {
    if (replaced.has(item.key) || emptyForks.has(item.key)) continue;
    const origin =
      item.kind === "root" && item.parentKey === undefined
        ? origins.get(item.key)
        : undefined;
    if (origin === undefined) {
      const parent =
        item.parentKey === undefined ? undefined : byKey.get(item.parentKey);
      add(
        {
          ...item,
          parentKey:
            item.parentKey === undefined
              ? undefined
              : (replaced.get(item.parentKey) ?? item.parentKey),
        },
        parent === undefined ? item.depth : item.depth - parent.depth,
      );
      continue;
    }
    const pageId = origin.note?.id ?? origin.pageId;
    const isCurrentNote =
      currentNote !== undefined && currentNote.id === pageId;
    const noteKey = isCurrentNote ? root.key : `note:${pageId}`;
    let note = notes.get(noteKey);
    const active = item.key === activeChatRoot || item.onPath;
    if (note === undefined) {
      note = {
        key: noteKey,
        kind: "wiki",
        parentKey: undefined,
        label:
          origin.note === undefined
            ? origin.loading
              ? "ノートを読み込み中…"
              : "参照できないノート"
            : `ノート「${origin.note.title}」`,
        depth: 0,
        onPath: active,
        disabled: origin.note === undefined || origin.taskId === null,
      };
      notes.set(noteKey, note);
      add(note, 0);
      if (origin.note !== undefined && origin.taskId !== null)
        destinations.set(noteKey, {
          kind: "note",
          pageId: origin.note.id,
          taskId: origin.taskId,
          environmentWiki: origin.note.wikiKind === "environment",
        });
    } else if (active && !isCurrentNote) {
      note.onPath = true;
    }
    add(
      {
        ...item,
        kind: "question",
        label: labelOfQuestion(origin.question),
        parentKey: noteKey,
        onPath: active,
      },
      1,
    );
  }
  const ordered: PathGraphItem[] = [];
  const visited = new Set<string>();
  const walk = (parentKey: string | undefined, depth: number) => {
    for (const { row, increment } of children.get(parentKey) ?? []) {
      if (visited.has(row.key)) continue;
      visited.add(row.key);
      const next = { ...row, depth: depth + increment };
      ordered.push(next);
      walk(row.key, next.depth);
    }
  };
  walk(undefined, 0);
  const [first = root, ...rest] = ordered;
  return { root: first, items: rest, targets: destinations };
};
