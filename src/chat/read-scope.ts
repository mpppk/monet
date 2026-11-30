import { homedir } from "node:os";
import path from "node:path";

/** 会話が扱えるディレクトリ（作業ディレクトリと、環境の追加のディレクトリ）。 */
export type Workspace = {
  cwd: string;
  additionalDirectories: readonly string[];
};

/** パスを読むツール。承認なしで許可するのは、対象が会話のディレクトリの中にあるときだけ。 */
export const PATH_READ_TOOLS: ReadonlySet<string> = new Set([
  "Read",
  "Glob",
  "Grep",
]);

const expandHome = (target: string, home: string): string =>
  target === "~"
    ? home
    : target.startsWith("~/") || target.startsWith(`~${path.sep}`)
      ? path.join(home, target.slice(2))
      : target;

const isInside = (target: string, root: string): boolean => {
  const relative = path.relative(root, target);
  return (
    relative === "" ||
    (relative !== ".." &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative))
  );
};

/**
 * Glob の pattern のうち、パスとして解決しても判断できないもの。
 * `..` を含むものと、`{a,/b}` のように中かっこの中で絶対パスを書いたものは、外を指しうるとみなす。
 */
const patternMayEscape = (pattern: string): boolean =>
  /[{,]\s*(\/|\\|~|[A-Za-z]:)/.test(pattern) ||
  pattern.split(/[\\/{},]/).some((segment) => segment.trim() === "..");

/**
 * 読み取り系のツールの対象が、会話のディレクトリの中に収まっているか。
 * 判断できない入力（文字列でないパスなど）は外とみなし、承認を求める。
 *
 * - Read: `file_path`
 * - Glob: `path`（省略時は作業ディレクトリ）と `pattern`
 * - Grep: `path`（省略時は作業ディレクトリ）
 * - どのツールでも、Claude Code が渡す `blockedPath`
 */
export const isReadInWorkspace = (params: {
  toolName: string;
  input: Record<string, unknown>;
  blockedPath: string | undefined;
  workspace: Workspace;
  home?: string;
}): boolean => {
  const { toolName, input, blockedPath, workspace } = params;
  const home = params.home ?? homedir();
  const roots = [workspace.cwd, ...workspace.additionalDirectories].map(
    (root) => path.resolve(expandHome(root, home)),
  );
  const resolve = (target: string) =>
    path.resolve(workspace.cwd, expandHome(target, home));
  const inside = (target: unknown): boolean =>
    typeof target === "string" &&
    target !== "" &&
    roots.some((root) => isInside(resolve(target), root));
  const optionalInside = (target: unknown): boolean =>
    target === undefined || inside(target);

  if (blockedPath !== undefined && !inside(blockedPath)) {
    return false;
  }
  switch (toolName) {
    case "Read":
      return inside(input.file_path);
    case "Glob": {
      if (!optionalInside(input.path)) return false;
      const pattern = input.pattern;
      if (typeof pattern !== "string" || patternMayEscape(pattern)) {
        return false;
      }
      // 相対の pattern は起点（path か作業ディレクトリ）の中だけを指す
      return path.isAbsolute(expandHome(pattern, home))
        ? inside(pattern)
        : true;
    }
    case "Grep":
      return optionalInside(input.path);
    default:
      return false;
  }
};
