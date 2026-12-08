import type { ChatUIMessage } from "../chat/chat-service.ts";
import { WIKI_TOOL_NAMES } from "./tool-names.ts";

export type WikiToolUse = { pageId: string; kind: "read" | "write" };
export type WikiUseKind = "reference" | WikiToolUse["kind"];
export type SessionWikiNote = {
  id: string;
  title: string;
  kinds: WikiUseKind[];
};

/** メタデータを追加する前の回答では、保存済みの成功したツール結果を使う。 */
const legacyToolUses = (message: Pick<ChatUIMessage, "parts">): WikiToolUse[] =>
  message.parts.flatMap((part): WikiToolUse[] => {
    if (part.type !== "dynamic-tool" || part.state !== "output-available") {
      return [];
    }
    if (part.toolName === WIKI_TOOL_NAMES.createPage) {
      // 新規作成の入力には ID が無い。結果の冒頭にある作成済みノートの ID を読む。
      const pageId =
        typeof part.output === "string"
          ? /^[\s\S]*?」を作成しました（id: ([0-9a-f-]{36})）。/i.exec(
              part.output,
            )?.[1]
          : undefined;
      return pageId === undefined ? [] : [{ pageId, kind: "write" }];
    }
    if (
      part.toolName !== WIKI_TOOL_NAMES.readPage &&
      part.toolName !== WIKI_TOOL_NAMES.updatePage &&
      part.toolName !== WIKI_TOOL_NAMES.editPage
    ) {
      return [];
    }
    const input = part.input;
    if (
      typeof input !== "object" ||
      input === null ||
      !("id" in input) ||
      typeof input.id !== "string"
    ) {
      return [];
    }
    return [
      {
        pageId: input.id,
        kind: part.toolName === WIKI_TOOL_NAMES.readPage ? "read" : "write",
      },
    ];
  });

/** 最近使った順でノートを並べ、同じノートの使い方を一つにまとめる。 */
export const wikiUsesOf = (
  messages: readonly Pick<ChatUIMessage, "metadata" | "parts">[],
): Map<string, Set<WikiUseKind>> => {
  const pages = new Map<string, Set<WikiUseKind>>();
  const add = (pageId: string, kind: WikiUseKind) => {
    const kinds = pages.get(pageId) ?? new Set<WikiUseKind>();
    kinds.add(kind);
    pages.set(pageId, kinds);
  };
  for (const message of [...messages].reverse()) {
    for (const use of message.metadata?.wikiToolUses ??
      legacyToolUses(message)) {
      add(use.pageId, use.kind);
    }
    for (const page of message.metadata?.wiki?.pages ?? []) {
      add(page.id, "reference");
    }
  }
  return pages;
};
