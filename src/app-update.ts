import { existsSync } from "node:fs";
import { lstat, mkdtemp, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

export const APP_ASSET = "monet-app-darwin-arm64.zip";

// 同梱サーバーからは、移動・改名されていても自分を含むアプリだけを更新する。
export const enclosingApp = (execPath: string) =>
  /^(.*\.app)\/Contents\/MacOS\/[^/]+$/i.exec(execPath)?.[1];

export const installedApp = (execPath: string) =>
  enclosingApp(execPath) ??
  [
    path.join(homedir(), "Applications/monet.app"),
    "/Applications/monet.app",
  ].find(existsSync);

const run = (cmd: string[]) => {
  const result = Bun.spawnSync(cmd);
  if (result.exitCode !== 0)
    throw new Error(result.stderr.toString().trim() || cmd[0]);
  return result.stdout.toString().trim();
};

export const appVersion = async (app: string) => {
  if (!(await lstat(app)).isDirectory())
    throw new Error("アプリの実体を指定してください。");
  const read = (key: string) =>
    run([
      "/usr/bin/plutil",
      "-extract",
      key,
      "raw",
      "-o",
      "-",
      path.join(app, "Contents/Info.plist"),
    ]);
  const version = read("CFBundleShortVersionString");
  if (
    read("CFBundleIdentifier") !== "com.github.mpppk.monet" ||
    !/^\d+\.\d+\.\d+$/.test(version)
  )
    throw new Error(`monet アプリを確認できませんでした（${app}）。`);
  return version;
};

const extractVerified = async (
  dir: string,
  data: ArrayBuffer,
  staged: string,
  version: string,
) => {
  const zip = path.join(dir, APP_ASSET);
  await Bun.write(zip, data);
  run(["/usr/bin/ditto", "-x", "-k", zip, dir]);
  run(["/usr/bin/codesign", "--verify", "--deep", "--strict", staged]);
  if ((await appVersion(staged)) !== version)
    throw new Error(
      "アプリのバージョンが確認時と異なります。再確認してください。",
    );
};

export const installApp = async (
  app: string,
  data: ArrayBuffer,
  version: string,
  previous: string,
) => {
  // 同じボリュームで展開し、検証が済むまで使用中のアプリには触れない。
  const dir = await mkdtemp(path.join(path.dirname(app), ".monet-update-"));
  const staged = path.join(dir, "monet.app");
  const backup = path.join(dir, "previous.app");
  try {
    await extractVerified(dir, data, staged, version);
    if ((await appVersion(app)) !== previous)
      throw new Error("更新中にアプリが変わりました。再確認してください。");
    await replaceApp(app, staged, backup);
  } finally {
    // 復元にも失敗した場合は、退避した旧版を削除しない。
    if (!existsSync(backup)) await rm(dir, { recursive: true, force: true });
  }
};

export const replaceApp = async (
  app: string,
  staged: string,
  backup: string,
) => {
  await rename(app, backup);
  try {
    await rename(staged, app);
  } catch (error) {
    await rename(backup, app).catch(() => {
      throw new Error(`元のアプリを ${backup} に退避しました。`);
    });
    throw error;
  }
  await rm(backup, { recursive: true, force: true });
};
