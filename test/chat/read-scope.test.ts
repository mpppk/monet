import { describe, expect, test } from "bun:test";
import { isReadInWorkspace } from "../../src/chat/read-scope.ts";

const workspace = { cwd: "/work/repo", additionalDirectories: ["/docs"] };

const check = (
  toolName: string,
  input: Record<string, unknown>,
  blockedPath?: string,
) =>
  isReadInWorkspace({
    toolName,
    input,
    blockedPath,
    workspace,
    home: "/home/u",
  });

describe("isReadInWorkspace", () => {
  test("Read は作業ディレクトリと追加のディレクトリの中だけ", () => {
    expect(check("Read", { file_path: "/work/repo/src/a.ts" })).toBe(true);
    expect(check("Read", { file_path: "src/a.ts" })).toBe(true);
    expect(check("Read", { file_path: "/docs/x.md" })).toBe(true);
    expect(check("Read", { file_path: "/work/repo" })).toBe(true);
    expect(check("Read", { file_path: "/home/u/.ssh/id_ed25519" })).toBe(false);
    expect(check("Read", { file_path: "~/.aws/credentials" })).toBe(false);
    expect(check("Read", { file_path: "../other/.env" })).toBe(false);
    expect(check("Read", { file_path: "/work/repo/../other/.env" })).toBe(
      false,
    );
    // 名前が前方一致するだけの隣のディレクトリは外
    expect(check("Read", { file_path: "/work/repo-secrets/.env" })).toBe(false);
    expect(check("Read", { file_path: "..foo" })).toBe(true);
  });

  test("パスが分からない入力は外とみなす", () => {
    expect(check("Read", {})).toBe(false);
    expect(check("Read", { file_path: 1 })).toBe(false);
    expect(check("Glob", {})).toBe(false);
    expect(check("Bash", { command: "cat a" })).toBe(false);
  });

  test("Glob は起点と pattern の両方を見る", () => {
    expect(check("Glob", { pattern: "**/*.ts" })).toBe(true);
    expect(check("Glob", { pattern: "*.md", path: "/docs" })).toBe(true);
    expect(check("Glob", { pattern: "/work/repo/src/**" })).toBe(true);
    expect(check("Glob", { pattern: "*", path: "/home/u" })).toBe(false);
    expect(check("Glob", { pattern: "/home/u/.ssh/*" })).toBe(false);
    expect(check("Glob", { pattern: "~/.ssh/*" })).toBe(false);
    expect(check("Glob", { pattern: "../../**" })).toBe(false);
    expect(check("Glob", { pattern: "/work/repo/../../**" })).toBe(false);
    expect(check("Glob", { pattern: "{src,/etc}/**" })).toBe(false);
    expect(check("Glob", { pattern: "/work/repo/{a,~/.ssh}" })).toBe(false);
  });

  test("Grep は path（省略時は作業ディレクトリ）を見る", () => {
    expect(check("Grep", { pattern: "token" })).toBe(true);
    expect(check("Grep", { pattern: "token", path: "src" })).toBe(true);
    expect(check("Grep", { pattern: "token", path: "/home/u" })).toBe(false);
    expect(check("Grep", { pattern: "token", path: "~" })).toBe(false);
  });

  test("Claude Code が外として渡した blockedPath があれば外", () => {
    expect(check("Grep", { pattern: "x" }, "/home/u/.netrc")).toBe(false);
    expect(check("Read", { file_path: "a.ts" }, "/work/repo/a.ts")).toBe(true);
  });
});
