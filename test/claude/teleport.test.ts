import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Result } from "@praha/byethrow";
import type { TranscriptEntry } from "../../src/claude/sessions.ts";
import {
  cloudSessionId,
  createTeleportCheckout,
  teleportHistory,
} from "../../src/claude/teleport.ts";

test("Claude Code の ID と URL だけを許可する", () => {
  expect(cloudSessionId(" cse_ABC-123 ")).toBe("cse_ABC-123");
  expect(cloudSessionId("cshk_01DXdg7rHPEaYwUB")).toBe("cshk_01DXdg7rHPEaYwUB");
  expect(cloudSessionId("https://claude.ai/code/session_abc?foo=1")).toBe(
    "session_abc",
  );
  expect(cloudSessionId("https://claude.ai/code/cshk_01DXdg7rHPEaYwUB")).toBe(
    "cshk_01DXdg7rHPEaYwUB",
  );
  expect(cloudSessionId("https://claude.ai/code/cse_ABC-123/")).toBe(
    "cse_ABC-123",
  );
  for (const invalid of [
    "--teleport",
    "cse_abc --debug",
    "https://evil.test/code/session_abc",
    "https://claude.ai@evil.test/code/session_abc",
    "https://claude.ai/code/session_abc/other",
  ])
    expect(cloudSessionId(invalid)).toBeUndefined();
});

test("専用 clone で元のファイルと Git の refs を変更しない、dirty・リポジトリ内出力は拒否", async () => {
  const temp = await mkdtemp(path.join(tmpdir(), "monet-teleport-test-"));
  try {
    const source = path.join(temp, "source");
    await mkdir(source);
    const git = (cwd: string, ...args: string[]) => {
      const output = Bun.spawnSync(["git", ...args], {
        cwd,
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(output.success).toBe(true);
      return output.stdout.toString().trim();
    };
    git(source, "init", "-b", "main");
    git(source, "config", "user.email", "test@example.invalid");
    git(source, "config", "user.name", "Test");
    await writeFile(path.join(source, "example.txt"), "元の内容");
    git(source, "add", "example.txt");
    git(source, "commit", "-m", "fixture");
    git(
      source,
      "remote",
      "add",
      "origin",
      "https://github.com/example/example.git",
    );
    const before = git(source, "show-ref");
    const invalid = await createTeleportCheckout(path.join(source, "data"))(
      source,
    );
    expect(Result.isFailure(invalid)).toBe(true);
    const created = await createTeleportCheckout(path.join(temp, "local"))(
      source,
    );
    expect(Result.isSuccess(created)).toBe(true);
    if (Result.isFailure(created)) throw created.error;
    const checkout = created.value;
    expect(git(checkout, "remote", "get-url", "origin")).toBe(
      "https://github.com/example/example.git",
    );
    expect(git(checkout, "rev-parse", "HEAD")).toBe(
      git(source, "rev-parse", "HEAD"),
    );
    git(checkout, "checkout", "-b", "cloud-branch");
    await writeFile(path.join(checkout, "example.txt"), "別の内容");
    expect(await readFile(path.join(source, "example.txt"), "utf8")).toBe(
      "元の内容",
    );
    expect(git(source, "show-ref")).toBe(before);
    expect(git(source, "status", "--porcelain")).toBe("");
    await writeFile(path.join(source, "example.txt"), "保存前の変更");
    const dirty = await createTeleportCheckout(path.join(temp, "local"))(
      source,
    );
    expect(Result.isFailure(dirty)).toBe(true);
    if (Result.isFailure(dirty))
      expect(dirty.error.message).toContain("未コミット");
    expect(await readFile(path.join(source, "example.txt"), "utf8")).toBe(
      "保存前の変更",
    );
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("最後の SDK 回答と質問を照合し、以前の履歴のみを取り込む", () => {
  const row = (
    type: TranscriptEntry["type"],
    uuid: string,
    content: unknown,
  ): TranscriptEntry => ({ type, uuid, message: { content } });
  const records = [
    row("user", "old-q", "以前の質問"),
    row("assistant", "old-a1", [{ type: "text", text: "以前の回答" }]),
    row("user", "tool", [{ type: "tool_result", content: "内部" }]),
    row("assistant", "old-a2", [{ type: "text", text: "補足" }]),
    row("user", "new-q", [
      { type: "text", text: "参照資料" },
      { type: "text", text: "続けて" },
    ]),
    row("assistant", "new-a", "新しい回答"),
  ];
  const result = teleportHistory(records, "new-a", "続けて");
  expect(
    result?.map((x) => ({ role: x.role, parts: x.parts, sdkUuid: x.sdkUuid })),
  ).toEqual([
    {
      role: "user",
      parts: [{ type: "text", text: "以前の質問" }],
      sdkUuid: null,
    },
    {
      role: "assistant",
      parts: [
        { type: "text", text: "以前の回答" },
        { type: "text", text: "補足" },
      ],
      sdkUuid: "old-a2",
    },
  ]);
  expect(teleportHistory(records, "missing", "続けて")).toBeUndefined();
  expect(teleportHistory(records, "new-a", "違う質問")).toBeUndefined();
});
