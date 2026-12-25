import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Result } from "@praha/byethrow";
import {
  inspectWorktree,
  matchesWorktree,
  prepareWorktree,
  worktreeBase,
} from "../../src/task/git-worktree.ts";

function unwrap<T>(result: Result.Result<T, unknown>) {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
}
test("Git管理外・基点変更時・同名がある場合は開始せず、独立した作業場所に残る成果を検査する", async () => {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "monet-git-")));
  const root = join(tmp, "source");
  mkdirSync(root);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
      { cwd },
    );
  try {
    expect(Result.isFailure(await worktreeBase(root))).toBe(true);
    git(root, "init", "-b", "main");
    writeFileSync(join(root, "tracked"), "base");
    git(root, "add", "tracked");
    git(root, "commit", "-m", "init");
    const base = unwrap(await worktreeBase(root));
    const id = crypto.randomUUID();
    expect(
      Result.isFailure(
        await prepareWorktree(root, id, { ...base, commit: "old" }),
      ),
    ).toBe(true);
    const first = unwrap(await prepareWorktree(root, id, base));
    const second = unwrap(
      await prepareWorktree(root, crypto.randomUUID(), base),
    );
    expect(matchesWorktree(first.path, first.branch)).toBe(true);
    expect(matchesWorktree(second.path, first.branch)).toBe(false);
    git(first.path, "commit", "--allow-empty", "-m", "work");
    writeFileSync(join(first.path, "tracked"), "changed");
    writeFileSync(join(first.path, "new"), "new");
    expect(Result.isFailure(await prepareWorktree(root, id, base))).toBe(true);
    expect(unwrap(await inspectWorktree(first))).toEqual({
      changed: true,
      untracked: true,
      unmerged: 1,
    });
    expect(unwrap(await inspectWorktree(second))).toEqual({
      changed: false,
      untracked: false,
      unmerged: 0,
    });
    expect(readFileSync(join(first.path, "tracked"), "utf8")).toBe("changed");
    expect(readFileSync(join(second.path, "tracked"), "utf8")).toBe("base");
    expect(readFileSync(join(root, "tracked"), "utf8")).toBe("base");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
