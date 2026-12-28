/**
 * 個人用の Chrome 拡張を、画面から導入・更新するための操作。
 * 展開と更新は CLI・起動時と同じ syncChrome を使う。場所は呼び出し元から受け取らない。
 */
import { lstatSync } from "node:fs";
import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import {
  bundled,
  chromePaths,
  type Files,
  managedVersion,
  syncChrome,
} from "./chrome-install.ts";
import { version } from "./version.ts";

export const EXTENSIONS_PAGE = "chrome://extensions/";

export class ChromeExtensionError extends ErrorFactory({
  name: "ChromeExtensionError",
  message: ({ detail }) => detail,
  fields: ErrorFactory.fields<{ detail: string }>(),
}) {}

export type ChromeExtensionStatus = {
  /**
   * unsupported: 拡張を同梱していない（開発版など）、missing: 未導入、installed: 導入済み、
   * outdated: 同梱の版のほうが新しい、unmanaged: 同じ場所に管理対象外のフォルダがある
   */
  state: "unsupported" | "missing" | "installed" | "outdated" | "unmanaged";
  /** 管理先の版。 */
  version: string | null;
  /** 同梱の版。 */
  bundled: string;
  dir: string;
  /** Finder と Chrome を開けるか（macOS だけ）。 */
  canOpen: boolean;
  /** 起動時に更新した版。利用者が知らせを閉じるまで残す。 */
  updatedTo: string | null;
};

export type ChromeExtension = ReturnType<typeof createChromeExtension>;

const spawnOpen = async (args: string[]) => {
  const process = Bun.spawn(["/usr/bin/open", ...args], {
    stdout: "ignore",
    stderr: "ignore",
  });
  return (await process.exited) === 0;
};

export const createChromeExtension = ({
  updatedTo,
  files = bundled,
  target = version,
  xdg = process.env.XDG_DATA_HOME,
  platform = process.platform,
  open = spawnOpen,
}: {
  updatedTo?: string | undefined;
  files?: Files | null;
  target?: string;
  xdg?: string | undefined;
  platform?: NodeJS.Platform;
  open?: (args: string[]) => Promise<boolean>;
} = {}) => {
  let notice = updatedTo ?? null;
  const { dir } = chromePaths(xdg);
  const canOpen = platform === "darwin";

  const status = () =>
    Result.try({
      try: (): ChromeExtensionStatus => {
        const current = managedVersion(dir) ?? null;
        const state = !files
          ? "unsupported"
          : current !== null
            ? Bun.semver.order(current, target) < 0
              ? "outdated"
              : "installed"
            : lstatSync(dir, { throwIfNoEntry: false })
              ? "unmanaged"
              : "missing";
        return {
          state,
          version: current,
          bundled: target,
          dir,
          canOpen,
          updatedTo: notice,
        };
      },
      catch: (cause) =>
        new ChromeExtensionError({
          detail: "Chrome 拡張の状態を確認できませんでした。",
          cause,
        }),
    });

  const run = async (args: string[], detail: string) => {
    const opened = canOpen && (await open(args).catch(() => false));
    return opened
      ? Result.succeed()
      : Result.fail(new ChromeExtensionError({ detail }));
  };

  return {
    status,
    install: () =>
      Result.pipe(
        syncChrome("install", files, target, xdg),
        Result.andThen(status),
      ),
    reveal: () => run(["-R", dir], "Finder でフォルダを表示できませんでした。"),
    openPage: () =>
      run(
        ["-a", "Google Chrome", EXTENSIONS_PAGE],
        "Chrome を開けませんでした。アドレスをコピーして Chrome で開いてください。",
      ),
    dismissUpdate: () => {
      notice = null;
    },
  };
};
