import { expect, test } from "bun:test";
import type { PathGraphItem } from "../../src/web/components/path-graph.tsx";
import type { ConversationGraphDestination } from "../../src/web/lib/conversation-graph.ts";
import {
  attachNoteQuestionRoots,
  type QuestionOrigin,
} from "../../src/web/lib/note-question-roots.ts";

const row = (
  key: string,
  parentKey?: string,
  options: Partial<PathGraphItem> = {},
): PathGraphItem => ({
  key,
  parentKey,
  depth: parentKey === undefined ? 0 : 1,
  onPath: false,
  kind: parentKey === undefined ? "root" : "branch",
  label: key,
  ...options,
});
const q = (
  chatId: string,
  pageId: string,
  question: string,
  canonical?: string,
): QuestionOrigin => ({
  chatId,
  pageId,
  taskId: "task",
  question,
  note: {
    id: canonical ?? pageId,
    title: canonical ?? pageId,
    scope: "wiki",
    wikiKind: "task",
  },
});
const origins = new Map([
  ["conversation:a1", q("a1", "a", "Aの一問目")],
  ["conversation:a2", q("a2", "old-a", "Aの二問目", "a")],
  ["conversation:b", q("b", "b", "Bの質問")],
  [
    "conversation:missing",
    {
      chatId: "missing",
      taskId: "task",
      pageId: "gone",
      question: "残った会話",
    },
  ],
]);
const a1 = row("conversation:a1", undefined, {
  archiveTarget: { kind: "thread", id: "a1" },
});
const fork = row("fork:a1", "conversation:a1", { kind: "fork", depth: 0 });
const branch = row("conversation:branch", "fork:a1", {
  depth: 1,
  archived: true,
});
const hidden = row("hidden-column", "conversation:branch", {
  depth: 2,
  kind: "wiki",
  closed: true,
  rememberedPath: true,
});
const a2 = row("conversation:a2");
const b = row("conversation:b");
const ordinary = row("conversation:ordinary");
const missing = row("conversation:missing");
const targets = new Map<string, ConversationGraphDestination>([
  ["conversation:a1", { kind: "conversation", chatId: "a1" }],
  ["conversation:branch", { kind: "conversation", chatId: "branch" }],
  [
    "hidden-column",
    { kind: "column", chatId: "branch", columnKey: "hidden-column" },
  ],
]);
test("ノートごとに質問をまとめ、マージされた旧IDを同じ根に合流させる", () => {
  const result = attachNoteQuestionRoots({
    root: a1,
    items: [fork, branch, hidden, a2, b, ordinary, missing],
    targets,
    origins,
    activeChatRoot: a1.key,
  });
  const rows = [result.root, ...result.items];
  expect(rows.map((r) => r.key)).toEqual([
    "note:a",
    a1.key,
    fork.key,
    branch.key,
    hidden.key,
    a2.key,
    "note:b",
    b.key,
    ordinary.key,
    "note:gone",
    missing.key,
  ]);
  expect(rows.find((r) => r.key === a1.key)).toMatchObject({
    kind: "question",
    parentKey: "note:a",
    depth: 1,
    onPath: true,
    label: "質問「Aの一問目」",
    archiveTarget: { kind: "thread", id: "a1" },
  });
  expect(rows.find((r) => r.key === fork.key)).toMatchObject({
    depth: 1,
    parentKey: a1.key,
  });
  expect(rows.find((r) => r.key === branch.key)).toMatchObject({
    depth: 2,
    parentKey: fork.key,
    archived: true,
  });
  expect(rows.find((r) => r.key === hidden.key)).toMatchObject({
    depth: 3,
    closed: true,
    rememberedPath: true,
  });
  expect(rows.find((r) => r.key === a2.key)).toMatchObject({
    depth: 1,
    parentKey: "note:a",
  });
  expect(rows.find((r) => r.key === ordinary.key)).toMatchObject({
    kind: "root",
    depth: 0,
    parentKey: undefined,
  });
  expect(rows.find((r) => r.key === "note:gone")).toMatchObject({
    kind: "wiki",
    disabled: true,
    label: "参照できないノート",
  });
  expect(result.targets.has("note:gone")).toBe(false);
  expect(result.targets.get("note:a")).toEqual({
    kind: "note",
    pageId: "a",
    taskId: "task",
    environmentWiki: false,
  });
  expect(result.targets.get(hidden.key)).toEqual(targets.get(hidden.key));
});
test("ノート自身の根を再利用し、表示中のサイド会話ノードとその子孫を重複させない", () => {
  const note = row("note:a", undefined, {
    kind: "wiki",
    onPath: true,
    label: "A",
  });
  const side = row("side:a1", note.key, { kind: "side-chat", onPath: true });
  const result = attachNoteQuestionRoots({
    root: note,
    items: [side, a1, fork, branch, hidden, a2, b],
    targets,
    origins,
    currentNote: { id: "a" },
    representedChats: new Map([[a1.key, side.key]]),
  });
  const rows = [result.root, ...result.items];
  expect(rows.filter((r) => r.key === "note:a")).toHaveLength(1);
  expect(rows.some((r) => r.key === a1.key)).toBe(false);
  expect(rows.find((r) => r.key === fork.key)).toMatchObject({
    parentKey: side.key,
    depth: 1,
  });
  expect(rows.find((r) => r.key === a2.key)).toMatchObject({
    parentKey: note.key,
    depth: 1,
  });
  expect(result.targets.has(a1.key)).toBe(false);
});
