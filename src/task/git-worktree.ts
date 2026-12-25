import { execFile, execFileSync } from "node:child_process";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import * as z from "zod";

export class WorktreeError extends ErrorFactory({
  name: "WorktreeError",
  message: ({ reason }) => reason,
  fields: ErrorFactory.fields<{ reason: string }>(),
}) {}

const execute = promisify(execFile);
const git = async (cwd: string, ...args: string[]) =>
  (
    await execute("git", args, {
      cwd,
      timeout: 30000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    })
  ).stdout.trimEnd();
const failure = (reason: string) => () => new WorktreeError({ reason });
export const baseSchema = z.object({
  root: z.string(),
  ref: z.string(),
  commit: z.string(),
});
export type Base = z.infer<typeof baseSchema>;
export const worktreeBase = (cwd: string) =>
  Result.try({
    try: async () => {
      const root = await git(cwd, "rev-parse", "--show-toplevel");
      const ref = await git(root, "symbolic-ref", "HEAD");
      const commit = await git(root, "rev-parse", "--verify", ref);
      return { root, ref, commit };
    },
    catch: failure("Git のリポジトリと基点のブランチを確認できません。"),
  });

export const worktreeBranch = (cwd: string) => {
  const id = /^\.monet-worktree-([0-9a-f-]{36})$/.exec(basename(cwd))?.[1];
  return id ? `monet/${id}` : undefined;
};

// 追加指示でも、消失した worktree や別のブランチでは生成を始めない。
export function matchesWorktree(cwd: string, branch: string) {
  try {
    const output = execFileSync(
      "git",
      ["rev-parse", "--show-toplevel", "--abbrev-ref", "HEAD"],
      {
        cwd,
        encoding: "utf8",
        timeout: 3000,
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    return output.trimEnd() === `${cwd}\n${branch}`;
  } catch {
    return false;
  }
}

export async function prepareWorktree(
  cwd: string,
  id: string,
  confirmed: Base,
) {
  const base = await worktreeBase(cwd);
  if (Result.isFailure(base)) return base;
  const { root, ref, commit } = base.value;
  if (
    root !== confirmed.root ||
    ref !== confirmed.ref ||
    commit !== confirmed.commit ||
    !z.uuid().safeParse(id).success
  )
    return Result.fail(
      new WorktreeError({
        reason: "基点が変わりました。もう一度確認してください。",
      }),
    );
  const path = join(dirname(root), `.monet-worktree-${id}`);
  const branch = `monet/${id}`;
  return Result.try({
    try: async () => {
      // -f や -B は使用しない。再試行で既存の作業場所を上書きしない。
      await git(root, "worktree", "add", "-b", branch, path, commit);
      return { path, branch, root, ref, commit };
    },
    catch: failure(
      `worktree を作成できません。既存の作業場所と権限を確認してください（${path}）。`,
    ),
  });
}

export type Workspace = Base & { path: string; branch: string };
export const inspectWorktree = (workspace: Workspace) =>
  Result.try({
    try: async () => {
      const { path, ref } = workspace;
      const status = await git(
        path,
        "status",
        "--porcelain=v1",
        "-z",
        "--untracked-files=normal",
      );
      const entries = status.split("\0").filter(Boolean);
      const count = await git(path, "rev-list", "--count", `${ref}..HEAD`);
      return {
        changed: entries.some((line) => !line.startsWith("??")),
        untracked: entries.some((line) => line.startsWith("??")),
        unmerged: Number(count),
      };
    },
    catch: failure(
      "変更と未統合コミットを確認できません。作業場所は保持しています。",
    ),
  });
