import { execFile, execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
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

const pathIn = (root: string, id: string) =>
  join(dirname(root), `.monet-worktree-${id}`);

/** これから作る worktree の場所。作業場所の重なりを、作る前に判定するために使う。 */
export function plannedWorktree(cwd: string, id: string) {
  let root: string;
  try {
    root = realpathSync(cwd);
  } catch {
    return pathIn(cwd, id);
  }
  for (let dir = root; ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return pathIn(dir, id);
    if (dir === dirname(dir)) return pathIn(root, id);
  }
}

const commonDirectory = (cwd: string) =>
  git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir");

/**
 * 同じ依頼のために作ったまま使っていない worktree を、今の基点に進める。
 * 作業の跡（変更・未追跡ファイル・基点に無いコミット）があれば触らずに失敗する。
 */
async function reuseUnused(root: string, path: string, commit: string) {
  if ((await commonDirectory(root)) !== (await commonDirectory(path)))
    throw new Error("another repository");
  // reset は無視対象のファイルを断りなく上書きするので、進めるときは無視対象も無いことを確かめる
  const moving = (await git(path, "rev-parse", "HEAD")) !== commit;
  const status = await git(
    path,
    "status",
    "--porcelain=v1",
    ...(moving ? ["--ignored"] : []),
  );
  const own = await git(path, "rev-list", "--count", `${commit}..HEAD`);
  if (status !== "" || own !== "0") throw new Error("used");
  if (moving) await git(path, "reset", "--keep", commit);
}

// 同じ依頼の worktree を、手動の開始と自動委任で同時に作らない。
const preparing = new Map<string, Promise<unknown>>();

/**
 * 依頼専用の worktree を作る。confirmed は利用者が画面で確認した基点で、変わっていたら失敗する。
 * 自動委任では null を渡し、始まる時点の基点を使う。
 * needed は、先に進んでいた作成を待ったあとも、まだ作る必要があるかを返す。
 */
export async function prepareWorktree(
  cwd: string,
  id: string,
  confirmed: Base | null,
  needed: () => boolean = () => true,
) {
  const previous = preparing.get(id);
  const current = (async () => {
    await previous;
    return createWorktree(cwd, id, confirmed, needed);
  })();
  preparing.set(id, current);
  try {
    return await current;
  } finally {
    if (preparing.get(id) === current) preparing.delete(id);
  }
}

async function createWorktree(
  cwd: string,
  id: string,
  confirmed: Base | null,
  needed: () => boolean,
) {
  const base = await worktreeBase(cwd);
  if (Result.isFailure(base)) return base;
  // 先に始まった担当の worktree を、あとから動かさない
  if (!needed())
    return Result.fail(new WorktreeError({ reason: "依頼が変更されました。" }));
  const { root, ref, commit } = base.value;
  if (
    (confirmed &&
      (root !== confirmed.root ||
        ref !== confirmed.ref ||
        commit !== confirmed.commit)) ||
    !z.uuid().safeParse(id).success
  )
    return Result.fail(
      new WorktreeError({
        reason: "基点が変わりました。もう一度確認してください。",
      }),
    );
  const path = pathIn(root, id);
  const branch = `monet/${id}`;
  return Result.try({
    try: async () => {
      // -f や -B は使用しない。再試行で既存の作業場所を上書きしない。
      // 作成中の停止や終了で使われずに残った、この依頼の worktree だけを引き継ぐ。
      if (existsSync(path) && matchesWorktree(path, branch))
        await reuseUnused(root, path, commit);
      else await git(root, "worktree", "add", "-b", branch, path, commit);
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
