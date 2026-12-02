import { describe, expect, test } from "bun:test";
import { renderToString } from "react-dom/server";
import type { ChatUIMessage } from "../../src/chat/chat-service.ts";
import type { ChatDto } from "../../src/router.ts";
import { BranchFromHere } from "../../src/web/components/branch-menu.tsx";
import {
  type BranchPoint,
  branchPointsOf,
  forkOriginOf,
  snippetOf,
} from "../../src/web/lib/branch-points.ts";

const chatDto = (id: string, title: string): ChatDto => ({
  id,
  groupId: "g",
  parentId: "root",
  forkMessageId: null,
  inheritedCount: 0,
  branchTitle: title,
  lastSelectedAt: null,
  archivedAt: null,
  taskId: null,
  wikiPageId: null,
  title,
  agent: "claude-code",
  model: "sonnet",
  effort: null,
  cwd: "/w",
  status: "idle",
  createdAt: new Date(0),
  updatedAt: new Date(0),
  managesTaskId: null,
  hasSession: true,
});

const answer = (id: string, text: string, branchable = true): ChatUIMessage =>
  ({
    id,
    role: "assistant",
    parts: [{ type: "text", text }],
    ...(branchable
      ? { metadata: { claudeCode: { lastAssistantUuid: `uuid-${id}` } } }
      : {}),
  }) as ChatUIMessage;

const question = (id: string): ChatUIMessage =>
  ({
    id,
    role: "user",
    parts: [{ type: "text", text: "質問" }],
  }) as ChatUIMessage;

describe("branchPointsOf（#242）", () => {
  test("同じターンの複数の回答は、既存の分岐と新規作成の起点をそれぞれの回答に対応させる", () => {
    const forks: Record<string, ChatDto[]> = {
      a1: [chatDto("b1", "一つ目から")],
      a2: [chatDto("b2", "二つ目から"), chatDto("b3", "二つ目から 2")],
    };
    const created: string[] = [];
    const points = branchPointsOf(
      [
        question("q"),
        answer("a1", "最初の回答"),
        answer("a2", "二つ目の回答"),
        // 分岐元の位置が分からず、分岐も無い回答は起点にしない
        answer("a3", "途中の回答", false),
      ],
      {
        forksOf: (id) => forks[id] ?? [],
        onCreate: (id) => created.push(id),
      },
    );
    expect(points.map((p) => p.messageId)).toEqual(["a1", "a2"]);
    expect(points.map((p) => p.label)).toEqual([
      "回答 1「最初の回答」",
      "回答 2「二つ目の回答」",
    ]);
    expect(points.map((p) => p.forks.map((c) => c.id))).toEqual([
      ["b1"],
      ["b2", "b3"],
    ]);
    points[1]?.onCreate?.();
    points[0]?.onCreate?.();
    expect(created).toEqual(["a2", "a1"]);
  });

  test("分岐元の位置が分からない回答でも、分岐があれば開ける（新規作成はできない）", () => {
    const [point] = branchPointsOf([answer("a", "古い回答", false)], {
      forksOf: () => [chatDto("b", "分岐")],
      onCreate: () => {},
    });
    expect(point?.forks).toHaveLength(1);
    expect(point?.onCreate).toBeUndefined();
  });

  test("生成中など新しい分岐を作れないときは、新規作成の起点を持たない", () => {
    const [point] = branchPointsOf([answer("a", "回答")], {
      forksOf: () => [],
      onCreate: undefined,
    });
    expect(point?.onCreate).toBeUndefined();
  });

  test("会話の末尾の回答は、分岐元の位置が分からなくても続きを書く起点にする（#287）", () => {
    let continued = 0;
    const points = branchPointsOf(
      [answer("a1", "途中", false), answer("a2", "末尾", false)],
      {
        forksOf: () => [],
        onCreate: () => {},
        tail: { messageId: "a2", onContinue: () => continued++ },
      },
    );
    expect(points.map((p) => p.messageId)).toEqual(["a2"]);
    expect(points[0]?.onCreate).toBeUndefined();
    points[0]?.onContinue?.();
    expect(continued).toBe(1);
  });

  test("書き出しは長ければ省略し、本文が無ければ空", () => {
    expect(snippetOf(answer("a", "あいうえおかきくけこ"), 5)).toBe(
      "「あいうえお…」",
    );
    expect(snippetOf(answer("a", "  "), 5)).toBe("");
  });
});

describe("BranchFromHere（#242, #287）", () => {
  const props = {
    current: chatDto("root", "元の会話"),
    branches: [],
    unread: new Set<string>(),
    disabled: false,
    onSelect: () => {},
  };
  const point = (
    forks: ChatDto[],
    creatable = true,
    tail = false,
  ): BranchPoint => ({
    messageId: "a",
    label: "回答 1",
    forks,
    onCreate: creatable ? () => {} : undefined,
    ...(tail ? { onContinue: () => {} } : {}),
  });

  test("途中の回答で分岐が無ければ、メニューを挟まない「ここから分岐」（アイコンだけで件数は出さない）", () => {
    const html = renderToString(
      <BranchFromHere {...props} points={[point([])]} />,
    );
    expect(html).toContain('aria-label="ここから分岐"');
    expect(html).not.toContain("aria-haspopup");
    expect(html).not.toMatch(/>ここから分岐</);
    expect(html).not.toMatch(/>0</);
  });

  test("分岐があれば、メニューを開くアイコンの隣に件数を出す", () => {
    const html = renderToString(
      <BranchFromHere
        {...props}
        points={[point([chatDto("b1", "x"), chatDto("b2", "y")])]}
      />,
    );
    expect(html).toContain('aria-label="ここから分岐"');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('data-fork-count="2"');
    expect(html).not.toMatch(/>ここから分岐</);
    expect(html).not.toContain("lucide-chevron-down");
    expect(html).toMatch(/>2</);
  });

  test("閉じたターンでは、複数の回答の分岐の合計を出す", () => {
    const html = renderToString(
      <BranchFromHere
        {...props}
        points={[
          point([chatDto("b1", "x")]),
          {
            ...point([chatDto("b2", "y"), chatDto("b3", "z")]),
            messageId: "c",
          },
        ]}
      />,
    );
    expect(html).toContain('data-fork-count="3"');
    expect(html).toMatch(/>3</);
  });

  test("会話の末尾の回答は、分岐が無くてもメニューを開く（続きを書くか、新しい分岐を作る）", () => {
    const html = renderToString(
      <BranchFromHere {...props} points={[point([], true, true)]} />,
    );
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('data-fork-count="0"');
    expect(html).not.toMatch(/>0</);
  });

  test("生成中で新しく作れなければ、押せないアイコンにする", () => {
    const html = renderToString(
      <BranchFromHere
        {...props}
        points={[point([], false)]}
        createBlocker="生成中です"
      />,
    );
    expect(html).toContain('aria-label="ここから分岐"');
    expect(html).toContain("disabled");
    expect(html).toContain('title="生成中です"');
  });

  test("起点が無ければ出さない", () => {
    expect(renderToString(<BranchFromHere {...props} points={[]} />)).toBe("");
  });
});

describe("forkOriginOf（#292）", () => {
  const chat = (
    id: string,
    parentId: string | null,
    inheritedCount: number,
  ): ChatDto => ({ ...chatDto(id, id), parentId, inheritedCount });
  // 元の会話 R: [q1, A, q2, a2]。B は A から（2 件を引き継ぐ）: [q1, A, qB, aB]
  const root = chat("R", null, 0);
  const b = chat("B", "R", 2);
  const branches = [root, b];

  test("親で新しく作られた回答から分岐したなら、親を返す", () => {
    expect(forkOriginOf(chat("D", "B", 4), branches)?.id).toBe("B");
  });

  test("親に引き継いだ回答から分岐したなら、その回答が作られた会話までたどる", () => {
    expect(forkOriginOf(chat("C", "B", 2), branches)?.id).toBe("R");
    // 複数段: D（B の aB から）に引き継いだ A から分岐
    const d = chat("D", "B", 4);
    expect(forkOriginOf(chat("E", "D", 2), [...branches, d])?.id).toBe("R");
    // D に引き継いだ aB から分岐したなら B
    expect(forkOriginOf(chat("F", "D", 4), [...branches, d])?.id).toBe("B");
  });

  test("元の会話・分岐元が見つからない会話は undefined", () => {
    expect(forkOriginOf(root, branches)).toBeUndefined();
    expect(forkOriginOf(chat("X", "missing", 2), branches)).toBeUndefined();
  });
});
