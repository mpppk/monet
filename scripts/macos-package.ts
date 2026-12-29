#!/usr/bin/env bun
/**
 * macOS アプリをビルドし、配布する ZIP を作って確かめる。
 * macos.yml（PR での確認）と scripts/release-macos.ts（手元からのリリース）で共通に使う。
 *
 *   bun scripts/macos-package.ts [ビルドするソースのディレクトリ]
 *
 * ソースはこのスクリプトより古いタグでもよい。`bun install` の前に動くので、依存パッケージは import しない。
 *
 * 利用者が monet を使っている Mac でも実行するので、起動の確認は次のように切り離す。
 * - DB・ホーム・ポートは一時的なものを使う（サーバーは起動時に ~/.local/share の Chrome 拡張も更新する）
 * - バンドル ID を変えた複製を起動する（同じ ID だと、ショートカットの設定や通知の許可を共有してしまう）
 */
import { existsSync, statSync } from "node:fs";
import { cp, mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { APP_ASSET, appVersion } from "../src/app-update.ts";

const SMOKE_ID = "com.github.mpppk.monet.smoke";
const LAUNCH_TIMEOUT_MS = 60_000;

const source = path.resolve(process.argv[2] ?? ".");
const dist = path.join(source, "dist");
const built = path.join(dist, "monet.app");
const zip = path.join(dist, APP_ASSET);
const verify = path.join(dist, "verify");
const extracted = path.join(verify, "monet.app");

const step = (name: string) => console.log(`\n== ${name}`);

let running: Bun.Subprocess | undefined;

const run = async (cmd: string[]) => {
  const proc = Bun.spawn(cmd, {
    cwd: source,
    // build.sh が呼ぶ bun も、このスクリプトを動かしている bun に揃える
    env: {
      ...process.env,
      PATH: `${path.dirname(process.execPath)}:${process.env.PATH}`,
    },
    stdin: "ignore",
    stdout: "inherit",
    stderr: "inherit",
  });
  running = proc;
  if ((await proc.exited) !== 0) throw new Error(`失敗: ${cmd.join(" ")}`);
};

const checkSignature = (app: string) =>
  run(["/usr/bin/codesign", "--verify", "--deep", "--strict", app]);

const freePort = async () => {
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () => new Response(),
  });
  const { port } = server;
  await server.stop(true);
  return port;
};

const childrenOf = (pid: number) =>
  Bun.spawnSync(["/usr/bin/pgrep", "-P", String(pid)])
    .stdout.toString()
    .split("\n")
    .filter(Boolean)
    .map(Number);

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** 起動の確認用に、バンドル ID を変え、URL スキームとサービスの登録を外した複製を作る。 */
const makeSmokeApp = async (app: string) => {
  await cp(extracted, app, { recursive: true });
  const plist = path.join(app, "Contents/Info.plist");
  const plutil = "/usr/bin/plutil";
  await run([
    plutil,
    "-replace",
    "CFBundleIdentifier",
    "-string",
    SMOKE_ID,
    plist,
  ]);
  for (const key of ["CFBundleURLTypes", "NSServices"])
    await run([plutil, "-remove", key, plist]);
  await run(["/usr/bin/codesign", "--force", "--sign", "-", app]);
};

/** 起動の確認で作ったもの。中断したときも片付けられるよう、関数の外で覚えておく。 */
const smoke = {
  temp: undefined as string | undefined,
  app: undefined as Bun.Subprocess | undefined,
  // アプリだけが落ちると親が変わって探せなくなるので、見つけたサーバーは覚え続ける
  servers: new Set<number>(),
};

const cleanUpSmoke = async () => {
  if (!smoke.temp) return;
  const servers = [...smoke.servers];
  // アプリをシグナルで止めると同梱サーバーが残るので、アプリ、サーバーの順に止める
  if (smoke.app) {
    if (smoke.app.exitCode === null && smoke.app.signalCode === null)
      servers.push(...childrenOf(smoke.app.pid));
    smoke.app.kill("SIGKILL");
    await smoke.app.exited;
  }
  for (const pid of servers) if (isAlive(pid)) process.kill(pid, "SIGTERM");
  for (let i = 0; i < 20 && servers.some(isAlive); i++) await Bun.sleep(250);
  for (const pid of servers) if (isAlive(pid)) process.kill(pid, "SIGKILL");
  await rm(smoke.temp, { recursive: true, force: true });
  // 確認用の ID で macOS が作った設定とキャッシュだけを消す
  Bun.spawnSync(["/usr/bin/defaults", "delete", SMOKE_ID]);
  const library = path.join(homedir(), "Library");
  for (const item of [
    `Preferences/${SMOKE_ID}.plist`,
    ...["Caches", "HTTPStorages", "WebKit"].map((dir) => `${dir}/${SMOKE_ID}`),
  ])
    await rm(path.join(library, item), { recursive: true, force: true });
};

let interrupted = false;
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, async () => {
    if (interrupted) return;
    interrupted = true;
    running?.kill();
    await cleanUpSmoke();
    process.exit(130);
  });

const launch = async () => {
  const temp = await mkdtemp(path.join(tmpdir(), "monet-smoke-"));
  smoke.temp = temp;
  const app = path.join(temp, "monet.app");
  const db = path.join(temp, "smoke.sqlite");
  const home = path.join(temp, "home");
  try {
    await makeSmokeApp(app);
    await mkdir(home);
    // サーバーは起動時に AI の CLI を探して動かす。手元に入っているものを使わせない
    const bin = path.join(temp, "bin");
    await mkdir(bin);
    for (const name of ["claude", "codex", "copilot", "gh"])
      await symlink("/usr/bin/false", path.join(bin, name));
    const port = await freePort();
    const proc = Bun.spawn(
      // 引数で渡した設定が優先されるので、ショートカットは登録されない
      [path.join(app, "Contents/MacOS/monet"), "-quickKey", "0"],
      {
        cwd: temp,
        env: {
          PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
          TMPDIR: tmpdir(),
          HOME: home,
          XDG_DATA_HOME: path.join(home, "data"),
          MONET_DB: db,
          MONET_PORT: String(port),
          MONET_NO_NOTIFY: "1",
        },
        stdin: "ignore",
        stdout: "inherit",
        stderr: "inherit",
      },
    );
    smoke.app = proc;
    const deadline = Date.now() + LAUNCH_TIMEOUT_MS;
    for (;;) {
      for (const pid of childrenOf(proc.pid)) smoke.servers.add(pid);
      if (proc.exitCode !== null || proc.signalCode !== null)
        throw new Error("アプリが起動直後に終了しました。");
      const mode = await fetch(`http://127.0.0.1:${port}/auth-mode`, {
        signal: AbortSignal.timeout(5000),
      })
        .then((response) => (response.ok ? response.json() : undefined))
        .catch(() => undefined);
      if (mode?.tokenRequired === true) break;
      if (mode !== undefined)
        throw new Error("アクセストークンが必須になっていません。");
      if (Date.now() > deadline)
        throw new Error("アプリのサーバーが応答しません。");
      await Bun.sleep(500);
    }
    const children = childrenOf(proc.pid);
    for (const pid of children) smoke.servers.add(pid);
    if (!existsSync(db) || statSync(db).size === 0)
      throw new Error("一時的な DB が作られていません。");
    if (children.length === 0 || !children.every(isAlive))
      throw new Error("同梱サーバーが動いていません。");
    if (proc.exitCode !== null || proc.signalCode !== null)
      throw new Error("アプリが終了しました。");
  } finally {
    await cleanUpSmoke();
  }
};

if (process.platform !== "darwin" || process.arch !== "arm64")
  throw new Error("Apple Silicon 搭載の Mac で実行してください。");
const pkg: { version: string; packageManager: string } = await Bun.file(
  path.join(source, "package.json"),
).json();
// Bun 本体がバイナリに埋め込まれるので、指定と違う版ではビルドしない
if (pkg.packageManager !== `bun@${Bun.version}`)
  throw new Error(
    `Bun の版が違います（指定: ${pkg.packageManager}、実行中: bun@${Bun.version}）。`,
  );

step("ビルド");
for (const old of [built, zip, verify])
  await rm(old, { recursive: true, force: true });
await run([process.execPath, "install", "--frozen-lockfile"]);
await run([process.execPath, "run", "build:macos"]);

step("ZIP の作成と展開後の確認");
// 手元の macOS が付ける拡張属性を含めると「._」のファイルになり、ditto 以外で展開したときに署名が壊れる
await run([
  "/usr/bin/ditto",
  "-c",
  "-k",
  "--norsrc",
  "--noextattr",
  "--noqtn",
  "--keepParent",
  built,
  zip,
]);
await run(["/usr/bin/unzip", "-q", zip, "-d", verify]);
await checkSignature(extracted);
await rm(verify, { recursive: true, force: true });
// アプリの更新機能と同じ展開方法
await run(["/usr/bin/ditto", "-x", "-k", zip, verify]);
await checkSignature(extracted);
const server = path.join(extracted, "Contents/MacOS/monet-server");
const reported = Bun.spawnSync([server, "--version"]).stdout.toString().trim();
if (reported !== pkg.version)
  throw new Error(
    `monet-server の版が違います（${reported || "取得できません"}）。`,
  );
console.log(`monet-server ${reported}`);

step("テスト用アプリの置き換え");
await run([
  "/usr/bin/plutil",
  "-replace",
  "CFBundleShortVersionString",
  "-string",
  "0.0.0",
  path.join(extracted, "Contents/Info.plist"),
]);
// 更新の処理は、ビルドするソースのものを使う
const { installApp }: typeof import("../src/app-update.ts") = await import(
  path.join(source, "src/app-update.ts")
);
const version = await appVersion(built);
await installApp(
  extracted,
  await Bun.file(zip).arrayBuffer(),
  version,
  "0.0.0",
);
if ((await appVersion(extracted)) !== version)
  throw new Error("置き換えたアプリの版が違います。");
await checkSignature(extracted);

step("一時的な DB とポートでの起動");
await launch();
console.log(`\n確認しました: ${zip}`);
