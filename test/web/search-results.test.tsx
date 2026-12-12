import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { TaskHit } from "../../src/db/search-repository.ts";
import type { TaskDto, WikiDto } from "../../src/router.ts";
import { SearchResults } from "../../src/web/components/search-results.tsx";

const taskHit = (n: number): TaskHit => ({
  taskId: `t${n}`,
  name: `検索対象 ${n}`,
  environmentId: "e1",
  status: "in_progress",
  archived: false,
  matchedIn: "name",
});

const render = (
  result: Parameters<typeof SearchResults>[0]["result"],
  tasks: TaskDto[] = [],
) =>
  renderToStaticMarkup(
    <SearchResults
      chats={[]}
      tasks={tasks}
      environments={[
        {
          id: "e1",
          name: "業務",
          wikiId: "w1",
          wikiName: "業務の Wiki",
          directories: [],
          description: "",
          taskCount: 1,
        },
        {
          id: "e2",
          name: "検証",
          wikiId: "w1",
          wikiName: "業務の Wiki",
          directories: [],
          description: "",
          taskCount: 0,
        },
      ]}
      wikis={[{ id: "w1", name: "業務の Wiki", taskCount: 1 } as WikiDto]}
      currentTaskId={undefined}
      query="検索"
      result={result}
      error={undefined}
      onOpen={() => {}}
      onOpenTask={() => {}}
      onOpenPage={() => {}}
    />,
  );

describe("SearchResults（#365）", () => {
  test("見出しごとに最初の件数だけ出し、残りは「さらに表示」にする。一致の無い見出しは出さない", () => {
    const html = render({
      titles: [],
      messages: [],
      tasks: [1, 2, 3, 4, 5, 6].map(taskHit),
      pages: [],
    });
    expect(html).toContain("タスク（6）");
    expect(html.match(/data-search-task=/g)).toHaveLength(5);
    expect(html).toContain("さらに表示（残り 1 件）");
    expect(html).toContain("業務・進行中");
    expect(html).not.toContain("ノート（");
    expect(html).not.toContain("スレッド（");
  });

  test("ノートには Wiki の名前（共有していれば環境の名前も）を添え、参照するタスクが無ければ押せない", () => {
    const html = render({
      titles: [],
      messages: [],
      tasks: [],
      pages: [
        {
          pageId: "p1",
          wikiId: "w1",
          title: "検索の設計",
          matchedIn: "title",
        },
      ],
    });
    expect(html).toContain("業務の Wiki（業務、検証）");
    expect(html).toContain("この Wiki を参照するタスクが無いため開けません");
    expect(html).not.toContain("data-search-page");
  });
});
