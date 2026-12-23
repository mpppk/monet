import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readlink } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { gitCommitOf } from "./git-commit.ts";

const exec = promisify(execFile);
export type EvaluationVersion = {
  commit: string | null;
  changes: { path: string; hash: string | null }[];
  incomplete?: boolean;
  /** Actual saved case/settings hash, independently of the local definition worktree. */
  definition?: {
    hash: string;
    commit: string | null;
    changes: { path: string; hash: string | null }[];
    incomplete?: boolean;
  };
};
export async function evaluationVersion(
  cwd: string,
): Promise<EvaluationVersion | null> {
  const git = async (...args: string[]) =>
    (
      await exec("git", args, {
        cwd,
        timeout: 5000,
        maxBuffer: 8 * 1024 * 1024,
      })
    ).stdout;
  const commit = await gitCommitOf(cwd);
  try {
    const root = (await git("rev-parse", "--show-toplevel")).trimEnd();
    const changes: EvaluationVersion["changes"] = [];
    const status = await git(
      "status",
      "--porcelain=v1",
      "-z",
      "--no-renames",
      "--untracked-files=all",
    );
    const paths: string[] = [];
    for (const entry of status.split("\0").filter(Boolean)) {
      const path = entry.slice(3);
      const full = join(root, path);
      if (entry.slice(0, 2).includes("D")) {
        changes.push({ path, hash: null });
        continue;
      }
      const file = await lstat(full);
      if (file.isSymbolicLink())
        changes.push({
          path,
          hash: createHash("sha256")
            .update(await readlink(full))
            .digest("hex"),
        });
      else if (file.isFile()) paths.push(path);
    }
    for (let i = 0; i < paths.length; i += 100) {
      const group = paths.slice(i, i + 100);
      const hashes = (
        await git("-C", root, "hash-object", "--no-filters", "--", ...group)
      )
        .trim()
        .split("\n");
      for (const [index, path] of group.entries())
        changes.push({ path, hash: hashes[index] ?? null });
    }
    return { commit, changes };
  } catch {
    return commit ? { commit, changes: [], incomplete: true } : null;
  }
}
