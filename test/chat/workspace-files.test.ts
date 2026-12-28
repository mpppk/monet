import { expect, test } from "bun:test";
import {
  mkdir,
  mkdtemp,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { workspaceFiles } from "../../src/chat/workspace-files.ts";

test("許可したディレクトリ順に実在するファイルを返し、開くときにも範囲を確認する", async () => {
  const root = await mkdtemp(join(tmpdir(), "monet-files-"));
  try {
    const cwd = join(root, "work"),
      extra = join(root, "extra");
    await mkdir(cwd);
    await mkdir(extra);
    const file = join(cwd, "a.ts"),
      other = join(extra, "a.ts"),
      secret = join(root, "secret.txt");
    await writeFile(file, "abc");
    await writeFile(other, "def");
    await writeFile(secret, "secret");
    const files = await workspaceFiles({ cwd, additionalDirectories: [extra] });
    const matches = await files.matches([
      "a.ts",
      "missing.ts",
      "../secret.txt",
      secret,
      cwd,
    ]);
    expect(matches.map((m) => m.paths)).toEqual([
      [file, other],
      [],
      [],
      [],
      [],
    ]);
    expect((await files.read(other)).text).toBe("def");
    expect((await files.read("../secret.txt")).error).toContain("範囲外");
    expect((await files.read(secret)).text).toBeUndefined();
    await unlink(file);
    expect((await files.read(file)).error).toContain("見つからない");
    await symlink(secret, file);
    expect((await files.read(file)).error).toContain("範囲外");
    await writeFile(other, Buffer.from([0, 1]));
    expect((await files.read(other)).error).toContain("テキスト");
    await writeFile(other, "あ".repeat(50000));
    const large = await files.read(other);
    expect(large.truncated).toBe(true);
    expect(large.text).toBe("あ".repeat(Math.floor((128 * 1024) / 3)));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
