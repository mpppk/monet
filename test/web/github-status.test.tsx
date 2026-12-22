import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup, renderToString } from "react-dom/server";
import type { TaskLinkDto } from "../../src/router.ts";
import { GitHubStatusGlyph } from "../../src/web/components/github-status-icon.tsx";
import { Markdown } from "../../src/web/components/markdown.tsx";
import { RelatedLinkIcon } from "../../src/web/components/related-links-list.tsx";
import {
  clearGitHubStatusCache,
  seedGitHubStatusCache,
} from "../../src/web/lib/github-status.ts";

const makeLink = (overrides: Partial<TaskLinkDto> = {}): TaskLinkDto => ({
  id: "link-1",
  taskId: "task-1",
  url: "https://github.com/mpppk/monet/pull/10",
  label: "PR #10",
  description: null,
  pinOrder: null,
  ...overrides,
});

afterEach(() => {
  clearGitHubStatusCache();
});

describe("GitHubStatusGlyph", () => {
  test("PR の Open / Draft / Merged / Closed をそれぞれ異なる状態・ラベルで描画する", () => {
    const cases = [
      { state: "open", label: "PR（Open）", color: "text-emerald-600" },
      { state: "draft", label: "PR（Draft）", color: "text-muted-foreground" },
      { state: "merged", label: "PR（Merged）", color: "text-purple-600" },
      { state: "closed", label: "PR（Closed）", color: "text-red-600" },
    ] as const;

    for (const item of cases) {
      const html = renderToStaticMarkup(
        <GitHubStatusGlyph status={{ kind: "pull", state: item.state }} />,
      );
      expect(html).toContain('data-github-kind="pull"');
      expect(html).toContain(`data-github-status="${item.state}"`);
      expect(html).toContain(`title="${item.label}"`);
      expect(html).toContain(`aria-label="${item.label}"`);
      expect(html).toContain(item.color);
    }
  });

  test("Issue の Open / Closed / Not planned をそれぞれ描画する", () => {
    const cases = [
      { state: "open", label: "Issue（Open）", color: "text-emerald-600" },
      { state: "closed", label: "Issue（Closed）", color: "text-purple-600" },
      {
        state: "not_planned",
        label: "Issue（Not planned）",
        color: "text-muted-foreground",
      },
    ] as const;

    for (const item of cases) {
      const html = renderToStaticMarkup(
        <GitHubStatusGlyph status={{ kind: "issue", state: item.state }} />,
      );
      expect(html).toContain('data-github-kind="issue"');
      expect(html).toContain(`data-github-status="${item.state}"`);
      expect(html).toContain(`title="${item.label}"`);
      expect(html).toContain(`aria-label="${item.label}"`);
      expect(html).toContain(item.color);
    }
  });
});

describe("Markdown の GitHub 状態アイコン", () => {
  test("PR / Issue リンクには状態アイコンを付け、通常のリポジトリリンクには付けない", () => {
    seedGitHubStatusCache("https://github.com/mpppk/monet/pull/100", {
      kind: "pull",
      state: "merged",
    });
    seedGitHubStatusCache("https://github.com/mpppk/monet/issues/200", {
      kind: "issue",
      state: "open",
    });

    const html = renderToString(
      <Markdown
        text={
          "[PR #100](https://github.com/mpppk/monet/pull/100) と [Issue #200](https://github.com/mpppk/monet/issues/200) と [Repo](https://github.com/mpppk/monet)"
        }
      />,
    );

    expect(html).toContain('data-github-kind="pull"');
    expect(html).toContain('data-github-status="merged"');
    expect(html).toContain('data-github-kind="issue"');
    expect(html).toContain('data-github-status="open"');
    expect(html.match(/data-github-status=/g)).toHaveLength(2);
  });
});

describe("RelatedLinkIcon の GitHub 状態アイコン", () => {
  test("未ピン留めの GitHub PR リンクは状態アイコンを表示し、未取得時は ExternalLink を表示する", () => {
    const withoutStatus = renderToStaticMarkup(
      <RelatedLinkIcon
        link={makeLink()}
        className="size-3.5 shrink-0 text-muted-foreground"
      />,
    );
    expect(withoutStatus).not.toContain("data-github-status");
    expect(withoutStatus).toContain("lucide-external-link");

    seedGitHubStatusCache("https://github.com/mpppk/monet/pull/10", {
      kind: "pull",
      state: "open",
    });
    const withStatus = renderToStaticMarkup(
      <RelatedLinkIcon
        link={makeLink()}
        className="size-3.5 shrink-0 text-muted-foreground"
      />,
    );
    expect(withStatus).toContain('data-github-kind="pull"');
    expect(withStatus).toContain('data-github-status="open"');
    expect(withStatus).toContain("text-emerald-600");
    expect(withStatus).not.toContain("lucide-external-link");
  });

  test("ピン留め済みの GitHub PR リンクはピンアイコンと状態アイコンの両方を表示する", () => {
    seedGitHubStatusCache("https://github.com/mpppk/monet/pull/10", {
      kind: "pull",
      state: "closed",
    });
    const html = renderToStaticMarkup(
      <RelatedLinkIcon
        link={makeLink({ pinOrder: 1 })}
        className="size-3.5 shrink-0 text-muted-foreground"
      />,
    );
    expect(html).toContain("lucide-pin");
    expect(html).toContain('data-github-kind="pull"');
    expect(html).toContain('data-github-status="closed"');
  });
});
