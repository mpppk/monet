import { describe, expect, test } from "bun:test";
import type { ChatUIMessage } from "../../src/chat/chat-service.ts";
import {
  codexDirectivesToText,
  isCodexAnswer,
  isPartialCodexDirective,
  parseCodexDirective,
} from "../../src/chat/codex-directives.ts";
import { threadPreviewOf } from "../../src/chat/thread-preview.ts";
import { snippetOf } from "../../src/web/lib/branch-points.ts";

describe("Codex の制御用記法", () => {
  test("確認できた記法の属性を読む", () => {
    expect(
      parseCodexDirective(
        '::browser-complete{title="Checked monet queue access"}',
      ),
    ).toEqual({
      name: "browser-complete",
      attributes: { title: "Checked monet queue access" },
    });
    expect(
      parseCodexDirective(
        '::git-create-pr{cwd="/repo" branch="feat/a" url="https://github.com/a/b/pull/1" isDraft="true"}',
      )?.attributes,
    ).toEqual({
      cwd: "/repo",
      branch: "feat/a",
      url: "https://github.com/a/b/pull/1",
      isDraft: true,
    });
    expect(
      parseCodexDirective(
        '::code-comment{title="[P1] \\"x\\" と {y}" body=\'本文\' file="/a b/c.ts" start="3" end="5"}',
      )?.attributes,
    ).toEqual({
      title: '[P1] "x" と {y}',
      body: "本文",
      file: "/a b/c.ts",
      start: 3,
      end: 5,
    });
  });

  test.each([
    '::unknown{title="a"}',
    "::browser-complete{}",
    '::browser-complete{title=" "}',
    "::browser-complete{title=a}",
    '::browser-complete{title="a" extra="b"}',
    '::browser-complete{title="a" title="b"}',
    '::inbox-item{title="a",summary="b"}',
    '::inbox-item{title="a"summary="b"}',
    ':browser-complete{title="a"}',
    ':::browser-complete{title="a"}',
    '文中の ::browser-complete{title="a"}',
    '::browser-complete{title="a"} の説明',
    '::git-push{branch="main"}',
    '::git-create-pr{cwd="/r" url="javascript:alert(1)"}',
    '::code-comment{title="a" body="b" file="c" start="x"}',
    '::created-thread{threadId="a" clientThreadId="b"}',
    '::toString{title="a"}',
    '::archive-thread{reason="x"}',
  ])("未知・不正な記法は読まない: %s", (line) => {
    expect(parseCodexDirective(line)).toBeUndefined();
  });

  test("対応する記法の書きかけだけを見分ける", () => {
    const full = '::browser-complete{title="Checked \\"a\\" b"}';
    for (let i = 2; i < full.length; i++)
      expect([
        full.slice(0, i),
        isPartialCodexDirective(full.slice(0, i)),
      ]).toEqual([full.slice(0, i), true]);
    for (const line of [
      full,
      "::unknown",
      '::unknown{title="',
      "::browser-complete{title=x",
      '::browser-complete{title="a",',
      "std::vector",
    ])
      expect([line, isPartialCodexDirective(line)]).toEqual([line, false]);
  });

  test("抜粋では見出しだけにし、コード・引用・リストの例は残す", () => {
    const line = '::browser-complete{title="Checked access"}';
    expect(codexDirectivesToText(`前\n${line}\n後`)).toBe(
      "前\nChecked access\n後",
    );
    for (const source of [
      `\`\`\`\n${line}\n\`\`\``,
      `    ${line}`,
      `> ${line}`,
      `- ${line}`,
      `\`${line}\``,
      `\`a\n${line}\nb\``,
      `$$\n${line}\n$$`,
    ])
      expect(codexDirectivesToText(source)).toBe(source);
  });

  test("回答のプレビューと分岐の見出しは Codex の回答だけで変え、元のメッセージは変えない", () => {
    const parts = [
      { type: "text" as const, text: '::browser-complete{title="Checked"}' },
      { type: "text" as const, text: "終わりました。" },
    ];
    const message = (agent: "codex" | "claude-code"): ChatUIMessage => ({
      id: "a",
      role: "assistant",
      parts: structuredClone(parts),
      metadata: { agent },
    });
    const codex = message("codex");
    expect(threadPreviewOf("t", [codex]).answer?.text).toBe(
      "Checked 終わりました。",
    );
    expect(snippetOf(codex, 100)).toBe("「Checked 終わりました。」");
    expect(codex.parts).toEqual(parts);
    expect(snippetOf(message("claude-code"), 100)).toContain(
      "::browser-complete{",
    );
  });

  test("Codex の回答だけを対象にする", () => {
    expect(isCodexAnswer({ role: "user", metadata: { agent: "codex" } })).toBe(
      false,
    );
    expect(
      isCodexAnswer({
        role: "assistant",
        metadata: { codex: { turnId: "t" } },
      }),
    ).toBe(true);
    expect(
      isCodexAnswer({ role: "assistant", metadata: { agent: "claude-code" } }),
    ).toBe(false);
    expect(isCodexAnswer({ role: "assistant", metadata: null })).toBe(false);
  });
});
