import { expect, test } from "bun:test";
import { execFile, execFileSync } from "node:child_process";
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
import { promisify } from "node:util";
import { Result } from "@praha/byethrow";
import {
  inspectWorktree,
  matchesWorktree,
  prepareWorktree,
  WorktreeError,
  waitForGit,
  worktreeBase,
} from "../../src/task/git-worktree.ts";

function unwrap<T>(result: Result.Result<T, unknown>) {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
}
test("Git管理外・不正なID・同名がある場合は開始せず、独立した作業場所に残る成果を検査する", async () => {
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
    const id = crypto.randomUUID();
    expect(Result.isFailure(await prepareWorktree(root, "../other"))).toBe(
      true,
    );
    const first = unwrap(await prepareWorktree(root, id));
    const second = unwrap(await prepareWorktree(root, crypto.randomUUID()));
    expect(matchesWorktree(first.path, first.branch)).toBe(true);
    expect(matchesWorktree(second.path, first.branch)).toBe(false);
    git(first.path, "commit", "--allow-empty", "-m", "work");
    writeFileSync(join(first.path, "tracked"), "changed");
    writeFileSync(join(first.path, "new"), "new");
    expect(Result.isFailure(await prepareWorktree(root, id))).toBe(true);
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

test("Git の終了通知が欠けても待機を打ち切り、実行中のプロセスだけを止める", async () => {
  const execute = promisify(execFile);
  const finished = execute("git", ["--version"]);
  // 実行は成功しても execFile のコールバックだけが呼ばれない状況を作る。
  finished.child.removeAllListeners("close");
  await expect(waitForGit(finished, 200)).rejects.toBeInstanceOf(WorktreeError);
  expect(finished.child.exitCode).toBe(0);
  expect(finished.child.killed).toBe(false);

  const running = execute(process.execPath, ["-e", "await Bun.sleep(10000)"]);
  await expect(waitForGit(running, 50)).rejects.toBeInstanceOf(WorktreeError);
  expect(running.child.killed).toBe(true);
});

test("同じリポジトリへの worktree add は別の依頼でも重ねない", async () => {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "monet-add-")));
  const root = join(tmp, "source");
  try {
    execFileSync("git", ["init", "-q", "-b", "main", root]);
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "commit",
        "--allow-empty",
        "-m",
        "base",
      ],
      { cwd: root },
    );
    mkdirSync(join(root, ".git/hooks"), { recursive: true });
    // 別の add のフックがまだ動いていれば失敗させる。
    writeFileSync(
      join(root, ".git/hooks/post-checkout"),
      `#!/bin/sh
mkdir ../adding || exit 1
sleep 0.2
rmdir ../adding
`,
      { mode: 0o755 },
    );
    const results = await Promise.all(
      Array.from({ length: 3 }, () =>
        prepareWorktree(root, crypto.randomUUID()),
      ),
    );
    expect(new Set(results.map((result) => unwrap(result).path)).size).toBe(3);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
