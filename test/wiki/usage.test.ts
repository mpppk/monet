import { expect, test } from "bun:test";
import type { ChatUIMessage } from "../../src/chat/chat-service.ts";
import { WIKI_TOOL_NAMES } from "../../src/wiki/tool-names.ts";
import { wikiUsesOf } from "../../src/wiki/usage.ts";

test("保存済みのツール結果と参照資料を合わせ、同じノートを重複させない", () => {
  const created = "2cdb5a60-57e6-49da-86e3-ae776372e3de";
  const successful = (
    toolName: string,
    input: object,
    output: string,
  ): ChatUIMessage["parts"][number] => ({
    type: "dynamic-tool",
    state: "output-available",
    toolCallId: crypto.randomUUID(),
    toolName,
    input,
    output,
  });
  const uses = wikiUsesOf([
    {
      parts: [
        successful(
          WIKI_TOOL_NAMES.createPage,
          { title: "運用ノート" },
          `タスク限定ノート「運用ノート」を作成しました（id: ${created}）。`,
        ),
        successful(WIKI_TOOL_NAMES.updatePage, { id: created }, "更新"),
        successful(WIKI_TOOL_NAMES.listPages, {}, "一覧"),
        {
          type: "dynamic-tool",
          state: "output-error",
          toolCallId: "failed",
          toolName: WIKI_TOOL_NAMES.readPage,
          input: { id: "unread" },
          errorText: "ノートが見つかりません",
        },
      ],
    },
    {
      parts: [successful(WIKI_TOOL_NAMES.readPage, { id: created }, "本文")],
      metadata: {
        wiki: { pages: [{ id: created, title: "運用ノート" }] },
      },
    },
  ]);
  expect(uses).toEqual(
    new Map([[created, new Set(["read", "reference", "write"])]]),
  );
});
