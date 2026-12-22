import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import path from "node:path";
import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import type { NewMessage } from "../db/chat-repository.ts";
import { isPrompt, type TranscriptEntry } from "./sessions.ts";

export class TeleportError extends ErrorFactory({
  name: "TeleportError",
  message: ({ reason }) => reason,
  fields: ErrorFactory.fields<{ reason: string }>(),
}) {}

const CLOUD_SESSION_ID_PATTERN = "[a-z][a-z0-9]{1,15}_[A-Za-z0-9_-]{1,200}";

/** Claude Code が受け付ける ID / URL に限定し、余計な CLI 引数として解釈させない。 */
export const cloudSessionId = (value: string): string | undefined => {
  const input = value.trim();
  const valid = new RegExp(`^${CLOUD_SESSION_ID_PATTERN}$`);
  if (valid.test(input)) return input;
  try {
    const url = new URL(input);
    if (url.origin !== "https://claude.ai" || url.username || url.password)
      return undefined;
    const id = new RegExp(`^/code/(${CLOUD_SESSION_ID_PATTERN})/?$`).exec(
      url.pathname,
    )?.[1];
    return id;
  } catch {
    return undefined;
  }
};

const git = async (cwd: string, args: string[]) => {
  const child = Bun.spawn(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
  });
  const [code, stdout] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  if (code !== 0) throw new Error("Git operation failed");
  return stdout.trim();
};

const resolveDestination = async (location: string): Promise<string> => {
  try {
    return await realpath(location);
  } catch (error) {
    if ((error as { code?: string }).code !== "ENOENT") throw error;
    const parent = path.dirname(location);
    if (parent === location) throw error;
    return path.join(await resolveDestination(parent), path.basename(location));
  }
};

export type TeleportCheckout = (
  cwd: string,
) => Promise<Result.Result<string, TeleportError>>;

/**
 * Claude Code は teleport で Git ブランチをチェックアウトする。元の作業ツリーと Git refs
 * を共有しない専用 clone を永続ディレクトリに作り、元の origin を設定する。
 * Git のエラーには remote URL 等が含まれうるので画面には固定の理由を返す。
 */
export const createTeleportCheckout =
  (directory: string): TeleportCheckout =>
  async (cwd) => {
    let created: string | undefined;
    try {
      const root = await git(cwd, ["rev-parse", "--show-toplevel"]);
      if (
        await git(root, ["status", "--porcelain", "--untracked-files=normal"])
      )
        return Result.fail(
          new TeleportError({
            reason:
              "取り込み先のリポジトリに未コミットの変更があります。変更を保存してからやり直してください。",
          }),
        );
      const origin = await git(root, ["remote", "get-url", "origin"]);
      if (!origin)
        return Result.fail(
          new TeleportError({
            reason: "取り込み先リポジトリに origin がありません。",
          }),
        );
      const repoPath = await realpath(root);
      const destination = await resolveDestination(path.resolve(directory));
      const relative = path.relative(repoPath, destination);
      if (
        relative === "" ||
        (!relative.startsWith(".." + path.sep) &&
          relative !== ".." &&
          !path.isAbsolute(relative))
      )
        return Result.fail(
          new TeleportError({
            reason:
              "取り込み用データディレクトリが元のリポジトリ内にあります。外部のデータディレクトリを設定してください。",
          }),
        );
      await mkdir(destination, { recursive: true, mode: 0o700 });
      created = await mkdtemp(path.join(destination, "session-"));
      const checkout = path.join(created, "checkout");
      await git(root, [
        "-c",
        "core.hooksPath=/dev/null",
        "clone",
        "--no-local",
        "--no-hardlinks",
        "--",
        root,
        checkout,
      ]);
      await git(checkout, ["remote", "set-url", "origin", origin]);
      // 元と同じコミットの clean clone から開始する。クラウド側のブランチへの切替は SDK に任せる。
      if (
        await git(checkout, [
          "status",
          "--porcelain",
          "--untracked-files=normal",
        ])
      )
        throw new Error("Clone is not clean");
      return Result.succeed(checkout);
    } catch (cause) {
      if (created !== undefined)
        await rm(created, { recursive: true, force: true }).catch(() => {});
      return Result.fail(
        new TeleportError({
          reason:
            "取り込み専用の作業ディレクトリを作成できませんでした。環境の先頭のディレクトリが origin のある Git リポジトリか確かめてください。",
          cause,
        }),
      );
    }
  };

const textBlocks = (entry: TranscriptEntry): string[] => {
  const content = (entry.message as { content?: unknown } | null)?.content;
  if (typeof content === "string")
    return content.trim() === "" ? [] : [content];
  if (!Array.isArray(content)) return [];
  return content.flatMap((part) =>
    typeof part === "object" &&
    part !== null &&
    part.type === "text" &&
    typeof part.text === "string" &&
    part.text.trim() !== ""
      ? [part.text]
      : [],
  );
};

/**
 * 最初の local 質問から後ろは Monet がそのまま保存する。
 * SDK の最後の assistant UUID と直前の user prompt を両方照合できたときだけ、
 * それより前の取得可能なクラウド履歴を取り込む。メタ・ツール結果は質問として保存しない。
 */
export const teleportHistory = (
  transcript: readonly TranscriptEntry[],
  lastAssistantUuid: string,
  question: string,
): NewMessage[] | undefined => {
  const end = transcript.findIndex(
    (entry) => entry.type === "assistant" && entry.uuid === lastAssistantUuid,
  );
  if (end < 0) return undefined;
  const firstLocal = transcript.slice(0, end).findLastIndex(isPrompt);
  if (firstLocal < 0) return undefined;
  const anchor = transcript[firstLocal];
  if (!anchor || textBlocks(anchor).at(-1)?.trim() !== question.trim())
    return undefined;
  const history: NewMessage[] = [];
  for (const entry of transcript.slice(0, firstLocal)) {
    if (entry.is_meta || (entry.type !== "assistant" && !isPrompt(entry)))
      continue;
    const text = textBlocks(entry);
    if (!text.length && entry.type === "user")
      text.push("（テキスト以外の質問はクラウド側で確認してください。）");
    const prior = history.at(-1);
    if (entry.type === "assistant" && prior?.role === "assistant") {
      prior.parts.push(...text.map((value) => ({ type: "text", text: value })));
      prior.sdkUuid = entry.uuid;
      continue;
    }
    if (!text.length) continue;
    history.push({
      id: crypto.randomUUID(),
      role: entry.type === "assistant" ? "assistant" : "user",
      parts: text.map((value) => ({ type: "text", text: value })),
      sdkUuid: entry.type === "assistant" ? entry.uuid : null,
    });
  }
  return history;
};
