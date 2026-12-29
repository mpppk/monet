import { describe, expect, test } from "bun:test";
import { renderToString } from "react-dom/server";
import { Markdown } from "../../src/web/components/markdown.tsx";
import { createTermMatcher } from "../../src/wiki/term-matcher.ts";

const html = (text: string, streaming = false) =>
  renderToString(
    <Markdown
      text={text}
      streaming={streaming}
      cosenseLinks
      codexDirectives={{ streaming }}
    />,
  );
const plain = (value: string) =>
  value
    .replace(/<[^>]+>/g, "")
    .replaceAll("&quot;", '"')
    .replaceAll("&#x27;", "'")
    .replaceAll("&amp;", "&");
const line = '::browser-complete{title="Checked monet queue access"}';

describe("Codex の制御用記法の表示", () => {
  test("ブラウザ操作の終了を、成否を示さないアイコンと元のタイトルにする", () => {
    const failed = html(
      '::browser-complete{title="終了しました ブラウザ接続不可"}',
    );
    expect(plain(failed)).toBe("終了しました ブラウザ接続不可");
    expect(failed).not.toMatch(/完了|check/);
    const result = html(line);
    expect(result).toContain('data-codex-directive="browser-complete"');
    expect(result).toContain('aria-label="ブラウザ操作"');
    expect(plain(result)).toBe("Checked monet queue access");
  });

  test("前後の本文・書式・リンク・改行を残す", () => {
    const result = html(
      `**前** a@example.com\n続き\n${line}\n[後](https://example.com)\n\n- 項目`,
    );
    expect(result.match(/data-codex-directive=/g)).toHaveLength(1);
    expect(result).toContain('data-streamdown="strong"');
    expect(result.match(/data-streamdown="link"/g)).toHaveLength(2);
    expect(result.match(/<br\s*\/?>/g)).toHaveLength(1);
    expect(plain(result).replace(/\s+/g, " ").trim()).toBe(
      "前 a@example.com 続きChecked monet queue access後 項目",
    );
  });

  test.each([
    "a_b *c",
    "**x",
    "`code` $HOME と $5",
    "https://example.com/a_b と www.example.com",
    "<b>x</b> &amp;",
    "[a](b",
    "~~x {y}",
  ])("タイトルの文字を Markdown として解釈しない: %s", (title) => {
    const label = /<p(?: [^>]*)?>(.*)<\/p>/.exec(
      html(`::browser-complete{title="${title}"}`),
    )?.[1];
    expect(label).toBe(renderToString(title));
  });

  test.each([
    `\`\`\`text\n${line}\n\`\`\``,
    `    ${line}`,
    `\`${line}\``,
    `\`例\n${line}\n終わり\``,
    `> ${line}`,
    `- 例\n  ${line}`,
    `記法は ${line} です`,
    '::unknown{title="a"}',
    '::browser-complete{title="a" extra="b"}',
    '::browser-complete{title="a"',
  ])("例・引用・未知・不正な記法は変えない: %s", (source) => {
    const result = html(source);
    expect(result).not.toContain("data-codex-directive");
    expect(plain(result)).toContain("::");
    expect(plain(result)).toContain('title="');
  });

  test.each([
    `$$\n${line}\n$$`,
    `$$\nx\n\n${line}\n\ny\n$$`,
    `$$ b\n${line}`,
    `$$\nx\n${line}`,
    `前 $$a\n${line}\nb$$ 後`,
  ])("数式の中の記法は変えず、内部の目印も出さない: %s", (source) => {
    for (const streaming of [false, true]) {
      const result = html(source, streaming);
      expect(result).toBe(
        renderToString(
          <Markdown text={source} streaming={streaming} cosenseLinks />,
        ),
      );
    }
  });

  test("数式のあとの記法は表示を変え、$ 1 つは数式とみなさない", () => {
    for (const source of [`$$\nx\n$$\n\n${line}`, `$5\n${line}\n$6`])
      expect(html(source).match(/data-codex-directive=/g)).toHaveLength(1);
  });

  test("書きかけの Markdown や HTML に続いても、内部の目印を出さない", () => {
    const before = [
      "**b",
      "`b",
      "a $$ b",
      "[a](b",
      "<div>",
      "<details>\n",
      "- **b",
      "<title> を変更",
      "# 結果\n\n<title> を変更",
      "<select>",
      "<iframe>",
      "<plaintext>",
      "a\r",
    ];
    for (const start of before)
      for (const gap of ["\n", "\n\n"])
        for (const end of ["", "\nz", "\n\n**z", "\n$$"])
          for (const streaming of [false, true]) {
            const source = `${start}${gap}${line}${end}`;
            expect([source, html(source, streaming)]).toEqual([
              source,
              expect.not.stringContaining("codexdirective"),
            ]);
          }
  });

  test("段落にならない HTML のあとでは、元の記法の文字列を残す", () => {
    for (const streaming of [false, true])
      expect(
        plain(html(`<title> を変更\n\n${line}\n\n以上`, streaming)),
      ).toContain(line);
    // 本文に書かれていた、目印に似た文字列は変えない
    expect(plain(html(`codexdirectiveabcn0 です\n\n${line}`))).toContain(
      "codexdirectiveabcn0 です",
    );
  });

  test("本文の変換は、記法の属性には行わない", () => {
    const result = renderToString(
      <Markdown
        text={`old\n\n::browser-complete{title="old"}`}
        transform={(text) => text.replaceAll("old", "new")}
        codexDirectives={{ streaming: false }}
      />,
    );
    expect(plain(result)).toBe("newold");
  });

  test("生成中は書きかけの記法を出さず、本文は出す", () => {
    for (const end of [5, 18, 19, 25, 30, line.length - 1]) {
      const result = plain(html(`確認中\n\n${line.slice(0, end)}`, true));
      expect(result).toBe("確認中");
    }
    expect(plain(html("::unknown{", true))).toContain("::unknown{");
    expect(plain(html(line, true))).toBe("Checked monet queue access");
  });

  test("指定しない本文と、HTML で書いた要素は変えない", () => {
    expect(plain(renderToString(<Markdown text={line} />))).toContain(
      "::browser-complete{",
    );
    expect(
      html('<codex-directive data-codex-directive="x">a</codex-directive>'),
    ).not.toContain("data-codex-directive");
  });

  test("用語のリンクと併用できる", () => {
    const result = renderToString(
      <Markdown
        text={`monet の確認\n\n${line}`}
        termMatcher={createTermMatcher([{ pageId: "p", names: ["monet"] }])}
        codexDirectives={{ streaming: false }}
      />,
    );
    expect(result).toContain("data-codex-directive");
    expect(plain(result)).toBe("monet の確認Checked monet queue access");
  });

  test("ほかの記法も必要な情報を残す", () => {
    const cases: [string, string[]][] = [
      ['::inbox-item{title="件名" summary="要約"}', ["件名", "要約"]],
      [
        '::code-comment{title="誤り" body="直す" file="/r/a.ts" start="3" end="4" priority="1"}',
        ["誤り", "直す", "/r/a.ts:3-4", "優先度 P1"],
      ],
      ['::git-stage{cwd="/r"}', ["変更をステージ", "/r"]],
      ['::git-commit{cwd="/r"}', ["コミットを作成", "/r"]],
      ['::git-create-branch{cwd="/r" branch="b"}', ["ブランチを作成", "b"]],
      ['::git-push{cwd="/r" branch="b"}', ["プッシュ", "b", "/r"]],
      [
        '::git-create-pr{cwd="/r" branch="b" url="https://example.com/p/1" isDraft="true"}',
        ["ドラフト PR を作成", "https://example.com/p/1"],
      ],
      ['::created-thread{threadId="t-1"}', ["Codex のスレッドを作成", "t-1"]],
      [
        '::artifact-template{skill_name="s" skill_directory="/d" display_name="議事録" artifact_kind="document" archive_link="[Preview](sandbox:/mnt/skill.zip)"}',
        ["議事録", "document・s", "/d", "[Preview](sandbox:/mnt/skill.zip)"],
      ],
      ['::codex-inline-vis{file="chart.html"}', ["Codex の図", "chart.html"]],
    ];
    for (const [source, expected] of cases) {
      const result = html(source);
      expect(result).toContain("data-codex-directive");
      for (const value of expected) expect(plain(result)).toContain(value);
    }
  });
});
