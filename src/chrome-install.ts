import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import { version } from "./version.ts";

export type Files = Record<string, string>;
declare const MONET_CHROME_FILES: Files | null;
export const bundled =
  typeof MONET_CHROME_FILES === "undefined" ? null : MONET_CHROME_FILES;

class ChromeInstallError extends ErrorFactory({
  name: "ChromeInstallError",
  message: (fields) => `Chrome 拡張を更新できませんでした。 ${fields.detail}`,
  fields: ErrorFactory.fields<{ detail: string }>(),
}) {}

const marker = "monet-managed-version";

/** 拡張の管理先。画面や CLI の引数では変えられない。 */
export function chromePaths(xdg = process.env.XDG_DATA_HOME) {
  const base =
    xdg && isAbsolute(xdg) ? xdg : join(homedir(), ".local", "share");
  const root = join(base, "monet");
  return {
    root,
    dir: join(root, "chrome"),
    previous: join(root, "chrome.previous"),
  };
}

/** monet が管理しているフォルダなら、その版。 */
export function managedVersion(dir: string) {
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return;
  const path = join(dir, marker);
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) return;
  const current = readFileSync(path, "utf8");
  return /^\d+\.\d+\.\d+$/.test(current) ? current : undefined;
}

export function syncChrome(
  mode: "install" | "update" | "startup",
  files: Files | null = bundled,
  target = version,
  xdg = process.env.XDG_DATA_HOME,
) {
  const auto = mode === "startup";
  const fail = (detail: string) =>
    Result.fail(new ChromeInstallError({ detail }));
  if (!files)
    return auto
      ? Result.succeed(undefined)
      : fail("安定版の monet バイナリを使ってください。");
  const { root, dir, previous } = chromePaths(xdg);
  const result = Result.try({
    try: () => {
      // 前回の差し替え中にプロセスが終了した場合は退避版を戻す。
      if (
        !lstatSync(dir, { throwIfNoEntry: false }) &&
        managedVersion(previous)
      )
        renameSync(previous, dir);
      const current = managedVersion(dir);
      if (!current) {
        if (auto) return undefined;
        if (mode === "update") return false;
        if (lstatSync(dir, { throwIfNoEntry: false })) return false;
      }
      const instructions = `chrome://extensions/ でデベロッパー モードを有効にし、「パッケージ化されていない拡張機能を読み込む」で次を選択してください。\n${dir}`;
      if (current && Bun.semver.order(current, target) >= 0)
        return auto
          ? undefined
          : {
              message: `Chrome 拡張 v${current} は更新不要です。\n${mode === "install" ? instructions : dir}`,
            };
      mkdirSync(root, { recursive: true });
      const staging = mkdtempSync(join(root, "chrome-"));
      try {
        for (const [name, data] of Object.entries(files))
          writeFileSync(join(staging, name), Buffer.from(data, "base64"));
        writeFileSync(join(staging, marker), target);
        if (current) {
          if (lstatSync(previous, { throwIfNoEntry: false }))
            return { blocked: previous };
          renameSync(dir, previous);
        }
        try {
          renameSync(staging, dir);
        } catch (error) {
          if (current) renameSync(previous, dir);
          throw error;
        }
        if (current) rmSync(previous, { recursive: true });
      } finally {
        rmSync(staging, { recursive: true, force: true });
      }
      return current
        ? {
            message: `Chrome 拡張を v${current} から v${target} に更新しました。chrome://extensions/ で monet を再読み込みしてください。`,
            updatedTo: target,
          }
        : {
            message: `Chrome 拡張 v${target} を展開しました。\n${instructions}`,
          };
    },
    catch: (cause) => new ChromeInstallError({ detail: String(cause), cause }),
  });
  if (Result.isFailure(result)) return result;
  if (result.value && "blocked" in result.value)
    return fail(
      `前回の更新の退避先が残っています。中身を確認し、別の場所へ移してからやり直してください。 ${result.value.blocked}`,
    );
  if (result.value === false)
    return fail(
      mode === "update"
        ? "先に monet chrome install を実行してください。"
        : `管理対象外のパスです。 ${dir}`,
    );
  return Result.succeed(result.value);
}
