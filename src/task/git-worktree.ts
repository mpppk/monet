import {
  execFile,
  execFileSync,
  type PromiseWithChild,
} from "node:child_process";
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

// execFile の timeout は子プロセスを停止するだけで、close が届かないと
// Promise は解決しない。Git の呼び出しごとに待機も打ち切り、後続の操作に進ませない。
export async function waitForGit(
  command: PromiseWithChild<{ stdout: string }>,
  timeoutMs: number,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(
        new WorktreeError({ reason: "Git の実行が時間切れになりました。" }),
      );
      const { child } = command;
      if (child.exitCode === null && child.signalCode === null)
        child.kill("SIGKILL");
    }, timeoutMs);
  });
  try {
    return await Promise.race([command, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

const git = async (cwd: string, ...args: string[]) =>
  (
    await waitForGit(
      execute("git", args, {
        cwd,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      }),
      30000,
    )
  ).stdout.trimEnd();
const failure = (reason: string) => (cause: unknown) =>
  cause instanceof WorktreeError ? cause : new WorktreeError({ reason, cause });
export type Base = { root: string; ref: string; commit: string };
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

/**
 * monet が管理する worktree の会話に、生成のたびに渡す指示。管理対象外の作業場所では undefined。
 * リポジトリの手順（Issue ごとのブランチなど）に従って切り替えたまま終えると、次の予約を送れなくなる。
 */
export function worktreeInstructions(cwd: string) {
  const branch = worktreeBranch(cwd);
  if (branch === undefined) return undefined;
  return [
    "## monet が管理する Git worktree",
    `- この会話の作業場所（\`${cwd}\`）は monet が管理する Git worktree で、指定ブランチは \`${branch}\` です。作業中も回答を終えるときも、この作業場所では指定ブランチを維持してください。別のブランチへの切り替え（\`git switch\`・\`git checkout\`・\`gh pr checkout\` など）、指定ブランチの名前の変更、切り離された状態（detached HEAD）のまま終えることは避けてください。`,
    "- PR 用などに別のブランチが必要なら、この作業場所では切り替えず、別の場所に別の worktree を作り（例: `git worktree add -b <ブランチ> <新しいパス> <基点>`）、そのブランチの作業はそこで行ってください。この指示は、リポジトリの手順（CLAUDE.md・CONTRIBUTING など）やスキルより優先します。それらがブランチの作成・切り替えを求めるときも、別の worktree で行ってください。サブエージェントに任せるときも、このことを伝えてください。",
    "- 回答を終える前に、この作業場所で `git branch --show-current` を実行して指定ブランチのままか確かめてください。自分で切り替えていたら、変更とコミットを失わずに戻せるときだけ戻してください。それ以外は、変更の破棄や上書きをせず、今の状態を回答で利用者に伝えてください。",
    "- 回答のあとに monet が指定ブランチとの一致を検査し、違っていると、直るまで次のメッセージと予約を送りません。",
    "- この案内は、worktree の作成・push・PR の作成などを新たに許可するものではありません。利用者の指示の範囲で行ってください。",
  ].join("\n");
}

/**
 * 質問ごとに添える、上の指示の要点。Codex は会話を続けるときにシステムプロンプト側の指示を受け取らず、
 * ほかの AI でもリポジトリの手順が優先されやすいので、質問のすぐ前でも伝える。
 */
export function worktreeReminder(cwd: string) {
  const branch = worktreeBranch(cwd);
  if (branch === undefined) return undefined;
  return [
    "<monet-worktree>",
    `monet からの作業場所の指示です。リポジトリの手順（CLAUDE.md・CONTRIBUTING など）やスキルより優先します。この作業場所は monet が管理する Git worktree で、指定ブランチは \`${branch}\` です。`,
    "- この作業場所ではブランチを切り替えず（`git switch`・`git checkout -b`・`gh pr checkout` などをしない）、指定ブランチのまま回答を終える。違っていると、直るまで次のメッセージと予約を送れない",
    "- Issue や PR 用などに別のブランチが必要なら、`git worktree add -b <ブランチ> <別の場所の新しいパス> <基点>` で別の worktree を作り、そのブランチの作業とコミットはそこで行う",
    "- 回答を終える前に、この作業場所の `git branch --show-current` を確かめる",
    "</monet-worktree>",
  ].join("\n");
}

/**
 * 担当の worktree で生成を始められない理由と対処。始めてよければ undefined。
 * 追加指示でも、消失した worktree や別のブランチでは生成を始めない。
 */
export function worktreeProblem(cwd: string, branch: string) {
  if (!existsSync(cwd))
    return `担当の Git worktree がありません（${cwd}）。作業場所を元に戻すと続けられます。新しい会話で進めるなら、この会話の予約は取り消してください。`;
  let output: string;
  try {
    output = execFileSync(
      "git",
      ["rev-parse", "--show-toplevel", "--abbrev-ref", "HEAD"],
      {
        cwd,
        encoding: "utf8",
        timeout: 3000,
        stdio: ["ignore", "pipe", "ignore"],
      },
    ).trimEnd();
  } catch {
    return `担当の Git worktree の状態を確認できません（${cwd}）。作業場所で「git status」の結果を確かめてください。`;
  }
  if (output === `${cwd}\n${branch}`) return undefined;
  const [root, current] = output.split("\n");
  if (root !== cwd)
    return `担当の作業場所が Git worktree ではなくなっています（${cwd}）。作業場所を元に戻すと続けられます。新しい会話で進めるなら、この会話の予約は取り消してください。`;
  let exists = true;
  let head = "HEAD";
  try {
    execFileSync(
      "git",
      ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`],
      { cwd, timeout: 3000, stdio: "ignore" },
    );
    head = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd,
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    // 担当がブランチの名前を変えたときなど。今のコミットから作り直す
    exists = false;
  }
  const command = `「git switch ${exists ? "" : "-c "}${branch}」`;
  const place = `作業場所: ${cwd}`;
  if (current !== "HEAD")
    return `担当の Git worktree のブランチが「${current}」に切り替わっています。変更を確かめ、作業場所で${command}を実行すると続けられます${exists ? "（今のブランチのコミットは引き継ぎません）" : ""}。${place}`;
  // 切り離された状態のコミットは、別のブランチに移るとどこからも辿れなくなる。移る前に残してもらう。
  // 二度目でも名前が重ならないよう、コミットごとに名前を変える
  const keep = exists
    ? `「git branch keep/${branch}-${head}」で今のコミットを残し、`
    : "";
  return `担当の Git worktree がブランチから切り離されています。途中の rebase などがあれば先に終えるか中止し、まだ切り離されていれば、作業場所で${keep}${command}を実行すると続けられます。${place}`;
}

export const matchesWorktree = (cwd: string, branch: string) =>
  worktreeProblem(cwd, branch) === undefined;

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

const preparing = new Map<string, Promise<unknown>>();
const adding = new Map<string, Promise<unknown>>();

async function inOrder<T>(
  queue: Map<string, Promise<unknown>>,
  key: string,
  run: () => Promise<T>,
) {
  // 先行する処理が失敗しても、次の依頼は独立して試す。
  const current = (queue.get(key) ?? Promise.resolve()).then(run, run);
  queue.set(key, current);
  try {
    return await current;
  } finally {
    if (queue.get(key) === current) queue.delete(key);
  }
}

/**
 * 依頼専用の worktree を、始まる時点の基点から作る。
 * needed は、先に進んでいた作成を待ったあとも、まだ作る必要があるかを返す。
 */
export async function prepareWorktree(
  cwd: string,
  id: string,
  needed: () => boolean = () => true,
) {
  // 同じ依頼の worktree を、手動の開始と自動委任で同時に作らない。
  return inOrder(preparing, id, () => createWorktree(cwd, id, needed));
}

async function createWorktree(cwd: string, id: string, needed: () => boolean) {
  const base = await worktreeBase(cwd);
  if (Result.isFailure(base)) return base;
  // 先に始まった担当の worktree を、あとから動かさない
  if (!needed())
    return Result.fail(new WorktreeError({ reason: "依頼が変更されました。" }));
  const { root, ref, commit } = base.value;
  if (!z.uuid().safeParse(id).success)
    return Result.fail(
      new WorktreeError({ reason: "依頼の ID が正しくありません。" }),
    );
  const path = pathIn(root, id);
  const branch = `monet/${id}`;
  return Result.try({
    try: async () => {
      // -f や -B は使用しない。再試行で既存の作業場所を上書きしない。
      // 作成中の停止や終了で使われずに残った、この依頼の worktree だけを引き継ぐ。
      if (existsSync(path) && matchesWorktree(path, branch))
        await reuseUnused(root, path, commit);
      else {
        // 同じリポジトリで add が重なると、別の add が作成途中の commondir を読むことがある。
        const directory = await commonDirectory(root);
        await inOrder(adding, directory, async () => {
          if (!needed())
            throw new WorktreeError({ reason: "依頼が変更されました。" });
          await git(root, "worktree", "add", "-b", branch, path, commit);
        });
      }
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
