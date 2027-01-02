import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { TaskLinkDto } from "../../src/router.ts";
import {
  filterRelatedLinks,
  partitionRelatedLinks,
  RelatedLinksList,
} from "../../src/web/components/related-links-list.tsx";

const makeLink = (
  index: number,
  overrides: Partial<TaskLinkDto> = {},
): TaskLinkDto => ({
  id: `link-${index}`,
  taskId: "task-1",
  url: `https://example.com/item-${index}`,
  label: `リンク${index}`,
  description: null,
  pinOrder: null,
  ...overrides,
});

describe("partitionRelatedLinks (#784)", () => {
  test("通常リンクが 5 件以下かつパターン一致なしのときはすべて初期表示し、折りたたまない", () => {
    const links = [1, 2, 3, 4, 5].map((i) => makeLink(i));
    const { visible, folded } = partitionRelatedLinks(links, []);
    expect(visible.map((l) => l.id)).toEqual([
      "link-1",
      "link-2",
      "link-3",
      "link-4",
      "link-5",
    ]);
    expect(folded).toEqual([]);
  });

  test("通常リンクが 6 件以上のときは先頭 5 件を初期表示し、6 件目以降を折りたたむ", () => {
    const links = [1, 2, 3, 4, 5, 6, 7].map((i) => makeLink(i));
    const { visible, folded } = partitionRelatedLinks(links, []);
    expect(visible.map((l) => l.id)).toEqual([
      "link-1",
      "link-2",
      "link-3",
      "link-4",
      "link-5",
    ]);
    expect(folded.map((l) => l.id)).toEqual(["link-6", "link-7"]);
  });

  test("ピン留めを直近順に先頭へ並べ、合計最大 5 件まで初期表示する", () => {
    const links = [
      makeLink(1),
      makeLink(2, { pinOrder: 1 }),
      makeLink(3),
      makeLink(4, { pinOrder: 3 }),
      makeLink(5),
      makeLink(6),
      makeLink(7),
    ];
    const { visible, folded } = partitionRelatedLinks(links, []);
    expect(visible.map((l) => l.id)).toEqual([
      "link-4",
      "link-2",
      "link-1",
      "link-3",
      "link-5",
    ]);
    expect(folded.map((l) => l.id)).toEqual(["link-6", "link-7"]);
  });

  test("ピン留めが 6 件以上のときも初期表示は最大 5 件とし、6 件目以降は折りたたむ", () => {
    const links = [1, 2, 3, 4, 5, 6, 7].map((i) =>
      makeLink(i, { pinOrder: i }),
    );
    const { visible, folded } = partitionRelatedLinks(links, []);
    expect(visible.map((l) => l.id)).toEqual([
      "link-7",
      "link-6",
      "link-5",
      "link-4",
      "link-3",
    ]);
    expect(folded.map((l) => l.id)).toEqual(["link-2", "link-1"]);
  });

  test("URL パターン一致リンクは通常リンクが 5 件未満でも繰り上げず折りたたむ", () => {
    const links = [
      makeLink(1),
      makeLink(2),
      makeLink(3, { url: "https://fold.example.com/a" }),
      makeLink(4, { url: "https://fold.example.com/b" }),
    ];
    const { visible, folded } = partitionRelatedLinks(links, [
      "https://fold.example.com/*",
    ]);
    expect(visible.map((l) => l.id)).toEqual(["link-1", "link-2"]);
    expect(folded.map((l) => l.id)).toEqual(["link-3", "link-4"]);
  });

  test("6 件目以降のリンクと URL パターン一致リンクを合算し、6 件目以降 → パターン一致の順に並べる", () => {
    const links = [
      makeLink(1),
      makeLink(2, { url: "https://fold.example.com/a" }),
      makeLink(3),
      makeLink(4),
      makeLink(5),
      makeLink(6),
      makeLink(7),
      makeLink(8, { url: "https://fold.example.com/b" }),
    ];
    const { visible, folded } = partitionRelatedLinks(links, [
      "https://fold.example.com/*",
    ]);
    expect(visible.map((l) => l.id)).toEqual([
      "link-1",
      "link-3",
      "link-4",
      "link-5",
      "link-6",
    ]);
    expect(folded.map((l) => l.id)).toEqual(["link-7", "link-2", "link-8"]);
  });
});

describe("filterRelatedLinks (#1019)", () => {
  const links = [
    makeLink(1, {
      label: "API 仕様書",
      description: "認証について",
      url: "https://example.com/docs/auth",
    }),
    makeLink(2, { label: null, description: null }),
    makeLink(3, {
      label: "API 設計",
      url: "https://another.example.com/issues/1019",
      pinOrder: 1,
      description: "認証の変更",
    }),
  ];

  test("表示名・URL・説明から大文字小文字を区別せず全検索語を照合する", () => {
    expect(
      filterRelatedLinks(links, "api　認証").map((link) => link.id),
    ).toEqual(["link-1", "link-3"]);
    expect(
      filterRelatedLinks(links, "API 1019 変更").map((link) => link.id),
    ).toEqual(["link-3"]);
    expect(
      filterRelatedLinks(links, "docs Auth 仕様").map((link) => link.id),
    ).toEqual(["link-1"]);
    expect(filterRelatedLinks(links, "API 存在しない")).toEqual([]);
    expect(filterRelatedLinks(links, "ITEM-2").map((link) => link.id)).toEqual([
      "link-2",
    ]);
    expect(filterRelatedLinks(links, "  ")).toEqual(links);
  });

  test("120件を超える場合も折りたたみ・ピン留めを含む順序を維持する", () => {
    const many = Array.from({ length: 123 }, (_, i) =>
      makeLink(i, {
        label: i === 122 ? "資料 対象" : "資料",
        ...(i === 10 ? { pinOrder: 3 } : {}),
        ...(i === 122 ? { url: "https://fold.example.com/doc" } : {}),
      }),
    );
    const { visible, folded } = partitionRelatedLinks(many, [
      "https://fold.example.com/*",
    ]);
    const ordered = [...visible, ...folded];
    expect(filterRelatedLinks(ordered, "資料").length).toBe(123);
    expect(filterRelatedLinks(ordered, "資料")[0]?.id).toBe("link-10");
    expect(filterRelatedLinks(ordered, "対象").map((link) => link.id)).toEqual([
      "link-122",
    ]);
  });
});

describe("RelatedLinksList (#784)", () => {
  test("6 件目以降とパターン一致リンクの合算件数を「他N件」に表示する", () => {
    const links = [
      makeLink(1),
      makeLink(2),
      makeLink(3),
      makeLink(4),
      makeLink(5),
      makeLink(6),
      makeLink(7, { url: "https://fold.example.com/a" }),
    ];
    const html = renderToStaticMarkup(
      <RelatedLinksList
        links={links}
        patterns={["https://fold.example.com/*"]}
        renderLink={(link) => <li key={link.id}>{link.label}</li>}
      />,
    );
    expect(html).toContain("他2件");
    expect(html).toContain("<details>");
  });

  test("折りたたむリンクがなければ「他N件」を出さない", () => {
    const links = [1, 2, 3, 4, 5].map((i) => makeLink(i));
    const html = renderToStaticMarkup(
      <RelatedLinksList
        links={links}
        patterns={[]}
        renderLink={(link) => <li key={link.id}>{link.label}</li>}
      />,
    );
    expect(html).not.toContain("<details>");
    expect(html).not.toContain("他");
  });

  test("表示件数を指定すると、超えた分は「他N件」に含めずパターン一致だけを畳む", () => {
    const links = [
      ...[1, 2, 3, 4, 5, 6, 7].map((i) => makeLink(i)),
      makeLink(8, { url: "https://fold.example.com/a" }),
    ];
    const render = (visibleLimit: number) =>
      renderToStaticMarkup(
        <RelatedLinksList
          links={links}
          patterns={["https://fold.example.com/*"]}
          visibleLimit={visibleLimit}
          renderLink={(link) => <li key={link.id}>{link.label}</li>}
        />,
      );
    expect(render(5)).toContain("他1件");
    expect(render(5)).not.toContain("リンク6");
    expect(render(10)).toContain("リンク7");
  });
});
