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

/** Claude in Chrome のファイルの添付（#513）。ツールの側で、セッションが読めるファイルかを確かめる。 */
export const CHROME_FILE_UPLOAD_TOOL = "mcp__claude-in-chrome__file_upload";

/** Glob の pattern のうち、ワイルドカードより前の固定の部分（ディレクトリ）。 */
const staticPrefixOf = (pattern: string): string => {
  const segments = pattern.split(/[\\/]/);
  const fixed: string[] = [];
  for (const segment of segments) {
    if (/[*?[\]{}]/.test(segment)) break;
    fixed.push(segment);
  }
  // 最後まで固定ならファイルを指すので、その親
  return fixed.length === segments.length
    ? path.dirname(fixed.join(path.sep))
    : fixed.join(path.sep) || path.sep;
};

/**
 * 承認のカードで「このフォルダへのアクセスを許可」として足せるディレクトリ（#513）。
 * 会話のディレクトリの外を指す読み取り（Read・Glob・Grep）と Claude in Chrome の添付では、
 * 対象の親ディレクトリ（Glob・Grep の起点はそのディレクトリ）を返す。Claude Code が suggestions に
 * addDirectories を入れてきたら、そのディレクトリも足す。足すものが無ければ空。
 *
 * isFile は、Grep の起点がファイルかを確かめる（ファイルならその親を足す）。
 */
export const directoriesToGrant = (params: {
  toolName: string;
  input: Record<string, unknown>;
  suggestions?: readonly { type: string; directories?: unknown }[] | undefined;
  workspace: Workspace;
  home?: string;
  isFile?: (target: string) => boolean;
}): string[] => {
  const { toolName, input, workspace } = params;
  const home = params.home ?? homedir();
  const roots = [workspace.cwd, ...workspace.additionalDirectories].map(
    (root) => path.resolve(expandHome(root, home)),
  );
  const resolve = (target: string) =>
    path.resolve(workspace.cwd, expandHome(target, home));
  const outside = (target: string) =>
    !roots.some((root) => isInside(target, root));
  const candidates: string[] = [];
  const addParentOf = (target: unknown) => {
    if (typeof target !== "string" || target === "") return;
    const resolved = resolve(target);
    if (outside(resolved)) candidates.push(path.dirname(resolved));
  };
  const addDirectory = (target: unknown) => {
    if (typeof target !== "string" || target === "") return;
    const resolved = resolve(target);
    if (!outside(resolved)) return;
    candidates.push(
      params.isFile?.(resolved) === true ? path.dirname(resolved) : resolved,
    );
  };
  switch (toolName) {
    case "Read":
      addParentOf(input.file_path);
      break;
    case "Grep":
      addDirectory(input.path);
      break;
    case "Glob":
      if (input.path !== undefined) addDirectory(input.path);
      else if (
        typeof input.pattern === "string" &&
        path.isAbsolute(expandHome(input.pattern, home))
      ) {
        addDirectory(staticPrefixOf(expandHome(input.pattern, home)));
      }
      break;
    case CHROME_FILE_UPLOAD_TOOL:
      if (Array.isArray(input.paths)) {
        for (const target of input.paths) addParentOf(target);
      }
      break;
  }
  for (const suggestion of params.suggestions ?? []) {
    if (
      suggestion.type === "addDirectories" &&
      Array.isArray(suggestion.directories)
    ) {
      for (const directory of suggestion.directories) addDirectory(directory);
    }
  }
  return [...new Set(candidates)];
};
