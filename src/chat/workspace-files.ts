import { constants } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { Workspace } from "./read-scope.ts";

const maxBytes = 128 * 1024;
const outside = "会話のディレクトリの範囲外です。";
const missing = "ファイルが見つからないか、読み取れません。";
const binary = "テキストファイルではありません。";
const inside = (root: string, target: string) => {
  const rel = path.relative(root, target);
  return (
    rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
  );
};

const expand = (value: string) =>
  value.startsWith("~/") ? path.join(homedir(), value.slice(2)) : value;

/** ルートは会話の設定だけから求める。ファイルの読み直しでも毎回検証する。 */
export const workspaceFiles = async (workspace: Workspace) => {
  const roots = (
    await Promise.all(
      [...new Set([workspace.cwd, ...workspace.additionalDirectories])].map(
        async (value) => {
          const root = expand(value);
          if (!path.isAbsolute(root)) return;
          const canonical = await realpath(root).catch(() => undefined);
          if (canonical) return { root, canonical };
        },
      ),
    )
  ).filter((root) => root !== undefined);

  const resolve = async (requested: string) => {
    const paths = new Set<string>();
    let error = outside;
    if (!requested.split(/[\\/]/).includes("..") && !requested.includes("\0")) {
      for (const { root, canonical } of roots) {
        const candidate = path.resolve(root, expand(requested));
        if (!inside(root, candidate) && !inside(canonical, candidate)) continue;
        error = missing;
        const target = await realpath(candidate).catch(() => undefined);
        if (!target) continue;
        if (!inside(canonical, target)) {
          error = outside;
          continue;
        }
        if ((await stat(target).catch(() => undefined))?.isFile())
          paths.add(target);
      }
    }
    return { paths: [...paths], error };
  };
  return {
    matches: async (requests: string[]) =>
      Promise.all(
        [...new Set(requests)].map(async (requested) => ({
          requested,
          paths: (await resolve(requested)).paths,
        })),
      ),
    read: async (requested: string) => {
      const { paths, error } = await resolve(requested);
      const target = paths[0];
      if (!target) return { error };
      try {
        const file = await open(
          target,
          constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        );
        try {
          const info = await file.stat();
          if (!info.isFile()) return { error: missing };
          // 検証後に親ディレクトリが差し替わっても、範囲と開いたファイルの同一性を再確認する。
          if ((await realpath(target)) !== target) return { error: outside };
          const current = await stat(target);
          if (current.dev !== info.dev || current.ino !== info.ino)
            return { error: outside };
          const bytes = Buffer.alloc(maxBytes + 1);
          const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
          const truncated = bytesRead > maxBytes;
          const data = bytes.subarray(0, Math.min(maxBytes, bytesRead));
          if (data.includes(0)) return { error: binary };
          try {
            const text = new TextDecoder("utf-8", { fatal: true }).decode(
              data,
              { stream: truncated },
            );
            return { text, truncated, modified: info.mtimeMs };
          } catch {
            return { error: binary };
          }
        } finally {
          await file.close();
        }
      } catch {
        return { error: missing };
      }
    },
  };
};
