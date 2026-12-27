/**
 * タスク概要の推奨アクション生成で使う、参照専用の読み取りツールと権限ガード（#864）。
 *
 * 候補生成を担当する Claude Code・Codex・Copilot が、タスク環境の作業ディレクトリや
 * スキルディレクトリ内の `SKILL.md` 本文を必要に応じて読み取れるようにしつつ、
 * ファイル変更・コマンド実行・外部サービスへの書き込みは一切許さない。
 */
import { constants, statSync } from "node:fs";
import { open, readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { CanUseTool } from "@anthropic-ai/claude-agent-sdk";
import { defineTool } from "@microsoft/copilot-sdk";
import { z } from "zod";
import type { CodexIsolatedTool } from "../provider/codex/codex-language-model.ts";

/** Claude Code の推奨アクション生成で許可する組み込みの読み取り専用ツール。 */
export const READ_ONLY_RECOMMENDATION_TOOLS = ["Read", "Glob", "Grep"] as const;

const READ_ONLY_TOOL_SET = new Set<string>(READ_ONLY_RECOMMENDATION_TOOLS);
const MAX_READ_BYTES = 32_768;
const MAX_LIST_ENTRIES = 300;

export type RecommendationReadScope = {
  cwd?: string | undefined;
  additionalDirectories?: readonly string[] | undefined;
  home?: string | undefined;
};

const existingDirectory = (path: string | undefined): string | undefined => {
  if (path === undefined || path.trim() === "") return undefined;
  try {
    const resolved = resolve(path);
    return statSync(resolved).isDirectory() ? resolved : undefined;
  } catch {
    return undefined;
  }
};

/** 候補生成中に読み取りを許可するルートディレクトリ一覧（タスク環境 + 利用者のスキルディレクトリ）。 */
export const allowedRecommendationReadRoots = (
  scope: RecommendationReadScope,
): string[] => {
  const home = scope.home ?? homedir();
  const candidates = [
    scope.cwd,
    ...(scope.additionalDirectories ?? []),
    join(home, ".claude", "skills"),
    join(home, ".agents", "skills"),
    join(home, ".codex", "skills"),
  ];
  const roots: string[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const dir = existingDirectory(candidate);
    if (dir === undefined || seen.has(dir)) continue;
    seen.add(dir);
    roots.push(dir);
  }
  return roots;
};

const expandPath = (
  requested: string,
  cwd: string | undefined,
  home: string,
): string => {
  if (requested === "~") return home;
  if (requested.startsWith("~/")) return join(home, requested.slice(2));
  if (isAbsolute(requested)) return resolve(requested);
  return cwd === undefined ? resolve(requested) : resolve(cwd, requested);
};

const isWithinRoot = (root: string, target: string): boolean => {
  const offset = relative(root, target);
  return (
    offset !== ".." && !offset.startsWith(`..${sep}`) && !isAbsolute(offset)
  );
};

/** 要求されたパスが許可ルート配下に実在するか解決して返す（シンボリックリンク経由の脱出も拒否）。 */
export const resolveAllowedReadPath = async (
  scope: RecommendationReadScope,
  requested: string,
): Promise<string> => {
  const home = scope.home ?? homedir();
  const cwd = existingDirectory(scope.cwd);
  const roots = allowedRecommendationReadRoots({ ...scope, cwd, home });
  if (roots.length === 0) {
    throw new Error("読み取り可能な作業ディレクトリがありません。");
  }
  const canonicalRoots = await Promise.all(
    roots.map((root) => realpath(root).catch(() => root)),
  );
  const expanded = expandPath(requested, cwd, home);
  const target = await realpath(expanded);
  if (!canonicalRoots.some((root) => isWithinRoot(root, target))) {
    throw new Error(
      "許可された作業ディレクトリ・スキルディレクトリの範囲外です。",
    );
  }
  return target;
};

/** 許可ルート配下のテキストファイルを読む（最大 32KB、バイナリ・リンク追跡は拒否）。 */
export const readRecommendationFile = async (
  scope: RecommendationReadScope,
  requestedPath: string,
): Promise<string> => {
  const target = await resolveAllowedReadPath(scope, requestedPath);
  const file = await open(
    target,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    if (!(await file.stat()).isFile()) {
      throw new Error("テキストファイルを指定してください。");
    }
    const buffer = Buffer.alloc(MAX_READ_BYTES + 1);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    const bytes = buffer.subarray(0, Math.min(bytesRead, MAX_READ_BYTES));
    if (bytes.includes(0)) {
      throw new Error("テキストファイルを指定してください。");
    }
    return (
      bytes.toString("utf8") +
      (bytesRead > MAX_READ_BYTES ? "\n…（以下省略）" : "")
    );
  } finally {
    await file.close();
  }
};

/** 許可ルート配下のディレクトリ項目を一覧する。 */
export const listRecommendationDirectory = async (
  scope: RecommendationReadScope,
  requestedPath: string,
): Promise<string[]> => {
  const target = await resolveAllowedReadPath(scope, requestedPath);
  const entries = await readdir(target, { withFileTypes: true });
  return entries
    .slice(0, MAX_LIST_ENTRIES)
    .map((entry) => entry.name + (entry.isDirectory() ? "/" : ""));
};

const requestedPathOfToolInput = (
  toolName: string,
  input: Record<string, unknown>,
): string | undefined => {
  if (toolName === "Read") {
    return typeof input.file_path === "string" ? input.file_path : undefined;
  }
  if (toolName === "Glob" || toolName === "Grep") {
    return typeof input.path === "string" && input.path.trim() !== ""
      ? input.path
      : undefined;
  }
  return undefined;
};

const DENY_MESSAGE =
  "推奨アクションの生成中は参照専用の読み取りツールのみ使用できます。ファイル変更や外部サービスへの書き込みは実行スレッドで行ってください。";

/**
 * Claude Code の推奨アクション生成で使う `canUseTool` ガード（#864）。
 * Read / Glob / Grep かつ許可ルート配下の参照だけを許可し、それ以外の変更・コマンド・外部操作はすべて拒否する。
 */
export const createReadOnlyRecommendationCanUseTool =
  (scope: RecommendationReadScope): CanUseTool =>
  async (toolName, input) => {
    if (!READ_ONLY_TOOL_SET.has(toolName)) {
      return { behavior: "deny", message: DENY_MESSAGE };
    }
    const requested = requestedPathOfToolInput(toolName, input);
    if (requested === undefined) {
      if (toolName === "Read") {
        return { behavior: "deny", message: DENY_MESSAGE };
      }
      if (existingDirectory(scope.cwd) === undefined) {
        return { behavior: "deny", message: DENY_MESSAGE };
      }
      return { behavior: "allow", updatedInput: input };
    }
    try {
      await resolveAllowedReadPath(scope, requested);
      return { behavior: "allow", updatedInput: input };
    } catch {
      return {
        behavior: "deny",
        message:
          "許可された作業ディレクトリ・スキルディレクトリの範囲外は読み取れません。",
      };
    }
  };

const readFileSchema = z.object({ path: z.string() });
const listDirSchema = z.object({ path: z.string() });

const runReadFile = async (scope: RecommendationReadScope, input: unknown) => {
  const parsed = readFileSchema.safeParse(input);
  if (!parsed.success) {
    return { text: "path を文字列で指定してください。", isError: true };
  }
  try {
    return {
      text: await readRecommendationFile(scope, parsed.data.path),
      isError: false,
    };
  } catch (error) {
    return {
      text:
        error instanceof Error
          ? error.message
          : "テキストファイルを読めませんでした。",
      isError: true,
    };
  }
};

const runListDir = async (scope: RecommendationReadScope, input: unknown) => {
  const parsed = listDirSchema.safeParse(input);
  if (!parsed.success) {
    return { text: "path を文字列で指定してください。", isError: true };
  }
  try {
    return {
      text: JSON.stringify(
        await listRecommendationDirectory(scope, parsed.data.path),
      ),
      isError: false,
    };
  } catch (error) {
    return {
      text:
        error instanceof Error
          ? error.message
          : "フォルダを一覧できませんでした。",
      isError: true,
    };
  }
};

/** Codex の推奨アクション生成で使う参照専用ツール（`isolatedTools` 経由で完全隔離実行）。 */
export const createCodexRecommendationTools = (
  scope: RecommendationReadScope,
): CodexIsolatedTool[] => [
  {
    name: "recommendation_read_file",
    description:
      "作業ディレクトリまたはスキルディレクトリ内のテキストファイル（SKILL.md など）を読み取る。",
    inputSchema: z.toJSONSchema(readFileSchema),
    run: (input) => runReadFile(scope, input),
  },
  {
    name: "recommendation_list_directory",
    description: "作業ディレクトリまたはスキルディレクトリ内の項目を一覧する。",
    inputSchema: z.toJSONSchema(listDirSchema),
    run: (input) => runListDir(scope, input),
  },
];

/** Copilot の推奨アクション生成で使う参照専用ツール。 */
export const createCopilotRecommendationTools = (
  scope: RecommendationReadScope,
) => [
  defineTool("recommendation_read_file", {
    description:
      "作業ディレクトリまたはスキルディレクトリ内のテキストファイル（SKILL.md など）を読み取る。",
    parameters: z.toJSONSchema(readFileSchema),
    skipPermission: true,
    handler: async (input) => {
      const output = await runReadFile(scope, input);
      return {
        resultType: output.isError ? "failure" : "success",
        textResultForLlm: output.text,
        skipLargeOutputProcessing: true,
      };
    },
  }),
  defineTool("recommendation_list_directory", {
    description: "作業ディレクトリまたはスキルディレクトリ内の項目を一覧する。",
    parameters: z.toJSONSchema(listDirSchema),
    skipPermission: true,
    handler: async (input) => {
      const output = await runListDir(scope, input);
      return {
        resultType: output.isError ? "failure" : "success",
        textResultForLlm: output.text,
        skipLargeOutputProcessing: true,
      };
    },
  }),
];
