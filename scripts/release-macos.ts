#!/usr/bin/env bun
/**
 * CD が作った下書きの Release に、手元の Mac でビルドした macOS アプリを足して公開する。
 *
 *   bun run release:macos v0.72.0
 *
 * 公開するまでは下書きのままなので、途中で失敗しても同じコマンドでやり直せる。
 */
import { rmSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import { APP_ASSET } from "../src/app-update.ts";
import {
  assetNameFor,
  compareVersions,
  REPOSITORY,
  sha256,
} from "../src/update.ts";

const CHECKSUMS = "checksums.txt";
/** checksums.txt を差し替える途中で止まっても失わないよう、先にこの名前で置いてから改名する。 */
const NEXT_CHECKSUMS = "checksums.next.txt";
const POLL_MS = 15_000;
/** Release ワークフローの直後は CD の実行がまだ一覧に出ないことがある。 */
const CD_APPEAR_MS = 2 * 60_000;
const WAIT_LIMIT_MS = 60 * 60_000;

export type Asset = { id: number; name: string; state: string };
export type Release = {
  id: number;
  tag: string;
  draft: boolean;
  assets: Asset[];
};
export type CdRun = {
  title: string;
  branch: string;
  status: string;
  conclusion: string | null;
  createdAt: string;
  url: string;
};

/** GitHub とのやり取り。失敗したら throw する（呼び出し側で Result に変換する）。 */
export type GitHub = {
  releases: (tag: string) => Promise<Release[]>;
  release: (id: number) => Promise<Release>;
  /** 公開済みで最新のタグ。まだ無ければ undefined。 */
  latestTag: () => Promise<string | undefined>;
  cdRuns: () => Promise<CdRun[]>;
  download: (asset: Asset) => Promise<ArrayBuffer>;
  upload: (release: Release, name: string, data: ArrayBuffer) => Promise<void>;
  rename: (asset: Asset, name: string) => Promise<void>;
  remove: (asset: Asset) => Promise<void>;
  publish: (release: Release) => Promise<void>;
};

export type Deps = {
  github: GitHub;
  /** タグをビルドして確かめ、配布する ZIP を返す。 */
  build: (tag: string) => Promise<ArrayBuffer>;
  log: (message: string) => void;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
};

export class ReleaseBlockedError extends ErrorFactory({
  name: "ReleaseBlockedError",
  message: (fields) => fields.reason,
  fields: ErrorFactory.fields<{
    code:
      | "invalid-tag"
      | "already-published"
      | "newer-release"
      | "duplicate-drafts"
      | "cd-not-found"
      | "cd-failed"
      | "cd-timeout"
      | "draft-not-found"
      | "missing-assets"
      | "unexpected-assets"
      | "checksum-mismatch"
      | "draft-changed"
      | "not-latest";
    reason: string;
  }>(),
}) {}

export class ReleaseStepError extends ErrorFactory({
  name: "ReleaseStepError",
  message: (fields) => `${fields.step}に失敗しました。${fields.detail}`,
  fields: ErrorFactory.fields<{ step: string; detail: string }>(),
}) {}

type ReleaseError = ReleaseBlockedError | ReleaseStepError;

const blocked = (code: ReleaseBlockedError["code"], reason: string) =>
  Result.fail(new ReleaseBlockedError({ code, reason }));

const attempt = <T>(
  step: string,
  fn: () => Promise<T>,
): Result.ResultAsync<T, ReleaseStepError> =>
  Result.try({
    try: fn,
    catch: (cause) =>
      new ReleaseStepError({
        step,
        detail: cause instanceof Error ? cause.message : String(cause),
        cause,
      }),
  });

/** CD が下書きに付ける成果物（checksums.txt を除く）。プレリリースには Chrome 拡張が無い。 */
export const cdAssetNames = (tag: string): string[] => [
  ...(
    [
      ["linux", "x64"],
      ["linux", "arm64"],
      ["darwin", "arm64"],
      ["win32", "x64"],
    ] as const
  ).flatMap(([platform, arch]) => {
    const name = assetNameFor(platform, arch);
    return Result.isSuccess(name) ? [name.value] : [];
  }),
  ...(tag.includes("-") ? [] : ["monet-chrome.zip", "monet-chrome-store.zip"]),
];

/** このタグの CD の実行。タグから起動した古い cd.yml には、タグの入った実行名が無い。 */
export const cdRunsFor = (runs: CdRun[], tag: string): CdRun[] =>
  runs
    .filter((run) =>
      run.title.startsWith("CD ")
        ? run.title === `CD ${tag}`
        : run.branch === tag,
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

const uploaded = (release: Release, name: string) =>
  release.assets.find((a) => a.name === name && a.state === "uploaded");

/** 古い版を公開して、最新版を前に戻してしまわないか。 */
const ensureNewest = (
  tag: string,
  latest: string | undefined,
): Result.Result<void, ReleaseBlockedError> =>
  latest !== undefined && compareVersions(latest, tag) > 0
    ? blocked(
        "newer-release",
        `${tag} より新しい ${latest} が公開されています。`,
      )
    : Result.succeed(undefined);

/** 下書きが揃ったかを決める。待てば揃う可能性があるときだけ waiting を返す。 */
export const inspectDraft = (
  tag: string,
  releases: Release[],
  latest: string | undefined,
  allRuns: CdRun[],
): Result.Result<
  | { kind: "ready"; release: Release }
  | { kind: "waiting"; reason: "not-started" | "running" },
  ReleaseBlockedError
> => {
  if (releases.some((r) => !r.draft))
    return blocked("already-published", `${tag} はすでに公開されています。`);
  const newest = ensureNewest(tag, latest);
  if (Result.isFailure(newest)) return newest;
  if (releases.length > 1)
    return blocked(
      "duplicate-drafts",
      `${tag} の下書きが ${releases.length} 件あります。GitHub で 1 件にしてからやり直してください。`,
    );
  const runs = cdRunsFor(allRuns, tag);
  const [run] = runs;
  if (!run) return Result.succeed({ kind: "waiting", reason: "not-started" });
  if (runs.some((r) => r.status !== "completed"))
    return Result.succeed({ kind: "waiting", reason: "running" });
  if (run.conclusion !== "success")
    return blocked(
      "cd-failed",
      `CD が成功していません（${run.conclusion}）: ${run.url}`,
    );
  const [release] = releases;
  if (!release)
    return blocked(
      "draft-not-found",
      `CD は成功していますが、${tag} の下書きが見つかりません。gh が書き込み権限のあるアカウントでログインしているかも確認してください: ${run.url}`,
    );
  const missing = cdAssetNames(tag).filter((name) => !uploaded(release, name));
  if (!uploaded(release, CHECKSUMS) && !uploaded(release, NEXT_CHECKSUMS))
    missing.push(CHECKSUMS);
  if (missing.length > 0)
    return blocked(
      "missing-assets",
      `下書きの成果物が足りません: ${missing.join(", ")}`,
    );
  return Result.succeed({ kind: "ready", release });
};

/** checksums.txt（sha256sum の出力）を読む。形式が違えば undefined。 */
const parseChecksums = (text: string): Map<string, string> | undefined => {
  const entries = new Map<string, string>();
  for (const line of text.split("\n").filter(Boolean)) {
    const match = /^([0-9a-f]{64}) [ *](\S+)$/.exec(line);
    if (!match?.[1] || !match[2] || entries.has(match[2])) return undefined;
    entries.set(match[2], match[1]);
  }
  return entries;
};

/** 成果物が names とちょうど同じで、すべて checksums.txt と一致するか。 */
export const verifyChecksums = (
  text: string,
  files: Map<string, ArrayBuffer>,
  names: string[],
): Result.Result<void, ReleaseBlockedError> => {
  const entries = parseChecksums(text);
  if (!entries)
    return blocked("checksum-mismatch", `${CHECKSUMS} の形式が違います。`);
  const unexpected = [...files.keys(), ...entries.keys()].filter(
    (name) => !names.includes(name),
  );
  if (unexpected.length > 0)
    return blocked(
      "unexpected-assets",
      `想定していない成果物があります: ${[...new Set(unexpected)].join(", ")}`,
    );
  const bad = names.filter((name) => {
    const data = files.get(name);
    return data === undefined || entries.get(name) !== sha256(data);
  });
  return bad.length > 0
    ? blocked(
        "checksum-mismatch",
        `${CHECKSUMS} と一致しません: ${bad.join(", ")}`,
      )
    : Result.succeed(undefined);
};

const withoutApp = (checksums: string) =>
  checksums
    .split("\n")
    .filter((line) => line !== "" && !/[ *]monet-app-\S+$/.test(line));

/** macOS アプリの行を足す（やり直しなら置き換える）。 */
export const addAppChecksum = (checksums: string, zip: ArrayBuffer): string =>
  `${[...withoutApp(checksums), `${sha256(zip)}  ${APP_ASSET}`]
    .sort((a, b) => a.slice(66).localeCompare(b.slice(66), "en"))
    .join("\n")}\n`;

const waitForDraft = async (
  tag: string,
  { github, log, now, sleep }: Deps,
): Result.ResultAsync<Release, ReleaseError> => {
  const start = now();
  let last = "";
  for (;;) {
    const state = await attempt("リリースと CD の確認", () =>
      // CD の状態を先に読む（先に下書きを読むと、その間に CD が終わったときに見落とす）
      github
        .cdRuns()
        .then(async (runs) =>
          inspectDraft(
            tag,
            await github.releases(tag),
            await github.latestTag(),
            runs,
          ),
        ),
    );
    if (Result.isFailure(state)) return state;
    const draft = state.value;
    if (Result.isFailure(draft)) return draft;
    if (draft.value.kind === "ready")
      return Result.succeed(draft.value.release);
    const { reason } = draft.value;
    const waited = now() - start;
    if (reason === "not-started" && waited >= CD_APPEAR_MS)
      return blocked("cd-not-found", `${tag} の CD の実行が見つかりません。`);
    if (waited >= WAIT_LIMIT_MS)
      return blocked("cd-timeout", "CD が時間内に終わりませんでした。");
    if (reason !== last)
      log(
        reason === "running"
          ? "CD が終わるのを待っています…"
          : "CD の開始を待っています…",
      );
    last = reason;
    await sleep(POLL_MS);
  }
};

const downloadAll = (github: GitHub, assets: Asset[]) =>
  attempt("成果物のダウンロード", async () => {
    const files = new Map<string, ArrayBuffer>();
    for (const asset of assets)
      files.set(asset.name, await github.download(asset));
    return files;
  });

const decode = (data: ArrayBuffer | undefined) =>
  new TextDecoder().decode(data ?? new ArrayBuffer(0));

const signature = (assets: Asset[]) =>
  assets
    .map((a) => `${a.id}:${a.name}:${a.state}`)
    .sort()
    .join("\n");

/** 確かめたときから下書きが変わっていないか。 */
const ensureUnchanged = async (
  github: GitHub,
  before: Release,
): Result.ResultAsync<Release, ReleaseError> => {
  const current = await attempt("下書きの再確認", () =>
    github.release(before.id),
  );
  if (Result.isFailure(current)) return current;
  return current.value.draft &&
    current.value.tag === before.tag &&
    signature(current.value.assets) === signature(before.assets)
    ? current
    : blocked(
        "draft-changed",
        "作業中に下書きが変わりました。状態を確認してからやり直してください。",
      );
};

/** 下書きの ZIP と checksums.txt を差し替える。どこで止まっても、次の実行でやり直せる順に行う。 */
const replaceAssets = (
  github: GitHub,
  release: Release,
  zip: ArrayBuffer,
  checksums: string,
) =>
  attempt("アップロード", async () => {
    const removeNamed = async (assets: Asset[], name: string) => {
      for (const asset of assets)
        if (asset.name === name) await github.remove(asset);
    };
    await removeNamed(release.assets, APP_ASSET);
    await github.upload(release, APP_ASSET, zip);
    // checksums.txt が無いときは次の名前のものが唯一の原本なので、先に正式な名前へ戻す
    const next = uploaded(release, NEXT_CHECKSUMS);
    if (uploaded(release, CHECKSUMS))
      await removeNamed(release.assets, NEXT_CHECKSUMS);
    else if (next) {
      await removeNamed(release.assets, CHECKSUMS);
      await github.rename(next, CHECKSUMS);
    }
    const data = new TextEncoder().encode(checksums).buffer as ArrayBuffer;
    await github.upload(release, NEXT_CHECKSUMS, data);
    const { assets } = await github.release(release.id);
    const uploadedNext = uploaded({ ...release, assets }, NEXT_CHECKSUMS);
    if (!uploadedNext) throw new Error(`${NEXT_CHECKSUMS} がありません。`);
    await removeNamed(assets, CHECKSUMS);
    await github.rename(uploadedNext, CHECKSUMS);
    return github.release(release.id);
  });

export const releaseMacos = async (
  tag: string,
  deps: Deps,
): Result.ResultAsync<void, ReleaseError> => {
  const { github, log } = deps;
  if (!/^v\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(tag))
    return blocked("invalid-tag", "タグを v0.72.0 の形で指定してください。");

  const ready = await waitForDraft(tag, deps);
  if (Result.isFailure(ready)) return ready;
  const draft = ready.value;

  log("下書きの成果物を checksums.txt と照合しています…");
  const names = cdAssetNames(tag);
  const checksumsAsset =
    uploaded(draft, CHECKSUMS) ?? uploaded(draft, NEXT_CHECKSUMS);
  // 前回の途中で残ったもの（アプリと差し替え用の checksums）は照合せずに作り直す
  const files = await downloadAll(
    github,
    draft.assets.filter(
      (a) => ![APP_ASSET, CHECKSUMS, NEXT_CHECKSUMS].includes(a.name),
    ),
  );
  if (Result.isFailure(files)) return files;
  const original = await attempt("checksums.txt のダウンロード", async () =>
    decode(checksumsAsset && (await github.download(checksumsAsset))),
  );
  if (Result.isFailure(original)) return original;
  const base = verifyChecksums(
    withoutApp(original.value).join("\n"),
    files.value,
    names,
  );
  if (Result.isFailure(base)) return base;

  log(`${tag} の macOS アプリをビルドして確かめます…`);
  const zip = await attempt("macOS アプリのビルドと確認", () =>
    deps.build(tag),
  );
  if (Result.isFailure(zip)) return zip;

  const unchanged = await ensureUnchanged(github, draft);
  if (Result.isFailure(unchanged)) return unchanged;

  log("macOS アプリと checksums.txt をアップロードしています…");
  const checksums = addAppChecksum(original.value, zip.value);
  const replaced = await replaceAssets(github, draft, zip.value, checksums);
  if (Result.isFailure(replaced)) return replaced;

  log("アップロードした成果物を取得し直して照合しています…");
  const final = await downloadAll(github, replaced.value.assets);
  if (Result.isFailure(final)) return final;
  const finalChecksums = decode(final.value.get(CHECKSUMS));
  final.value.delete(CHECKSUMS);
  if (finalChecksums !== checksums)
    return blocked(
      "checksum-mismatch",
      `アップロードした ${CHECKSUMS} が手元と一致しません。`,
    );
  const verified = verifyChecksums(finalChecksums, final.value, [
    ...names,
    APP_ASSET,
  ]);
  if (Result.isFailure(verified)) return verified;

  const beforePublish = await ensureUnchanged(github, replaced.value);
  if (Result.isFailure(beforePublish)) return beforePublish;
  const current = await attempt("最新版の確認", () => github.latestTag());
  if (Result.isFailure(current)) return current;
  const newest = ensureNewest(tag, current.value);
  if (Result.isFailure(newest)) return newest;
  const published = await attempt("公開", () => github.publish(draft));
  if (Result.isFailure(published)) return published;
  const latest = await attempt("公開後の確認", async () => {
    // 公開が一覧に反映されるまで少しかかることがある
    let current = await github.latestTag();
    for (let i = 0; i < 5 && current !== tag; i++) {
      await deps.sleep(3000);
      current = await github.latestTag();
    }
    return current;
  });
  if (Result.isFailure(latest)) return latest;
  if (latest.value !== tag)
    return blocked(
      "not-latest",
      `公開しましたが、最新版が ${latest.value} のままです。GitHub で確認してください。`,
    );
  log(`公開しました: https://github.com/${REPOSITORY}/releases/tag/${tag}`);
  return Result.succeed(undefined);
};

const capture = async (cmd: string[], cwd?: string): Promise<ArrayBuffer> => {
  const proc = Bun.spawn(cmd, {
    cwd,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).arrayBuffer(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0)
    throw new Error(`${cmd.slice(0, 3).join(" ")}: ${stderr.trim()}`);
  return stdout;
};

/** 中断したときに片付けるもの。 */
const tempDirs = new Set<string>();
let building: Bun.Subprocess | undefined;

const inTempDir = async <T>(fn: (dir: string) => Promise<T>): Promise<T> => {
  const dir = await mkdtemp(path.join(tmpdir(), "monet-release-"));
  tempDirs.add(dir);
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
    tempDirs.delete(dir);
  }
};

type ApiRelease = {
  id: number;
  tag_name: string;
  draft: boolean;
  assets: Asset[];
};

const toRelease = (r: ApiRelease): Release => ({
  id: r.id,
  tag: r.tag_name,
  draft: r.draft,
  assets: r.assets.map(({ id, name, state }) => ({ id, name, state })),
});

const ghCli = (): GitHub => {
  const repo = `repos/${REPOSITORY}`;
  const json = async <T>(...args: string[]): Promise<T> =>
    JSON.parse(decode(await capture(["gh", ...args])));
  return {
    releases: async (tag) =>
      (
        await json<ApiRelease[][]>(
          "api",
          "--paginate",
          "--slurp",
          `${repo}/releases?per_page=100`,
        )
      )
        .flat()
        .filter((r) => r.tag_name === tag)
        .map(toRelease),
    release: async (id) =>
      toRelease(await json<ApiRelease>("api", `${repo}/releases/${id}`)),
    latestTag: async () =>
      (
        await json<{ tagName: string; isLatest: boolean }[]>(
          "release",
          "list",
          "--repo",
          REPOSITORY,
          "--exclude-drafts",
          "--limit",
          "100",
          "--json",
          "tagName,isLatest",
        )
      ).find((r) => r.isLatest)?.tagName,
    cdRuns: async () =>
      (
        await json<
          {
            displayTitle: string;
            headBranch: string;
            status: string;
            conclusion: string | null;
            createdAt: string;
            url: string;
          }[]
        >(
          "run",
          "list",
          "--repo",
          REPOSITORY,
          "--workflow",
          "cd.yml",
          "--limit",
          "100",
          "--json",
          "displayTitle,headBranch,status,conclusion,createdAt,url",
        )
      ).map(({ displayTitle, headBranch, ...run }) => ({
        ...run,
        title: displayTitle,
        branch: headBranch,
      })),
    download: (asset) =>
      capture([
        "gh",
        "api",
        "-H",
        "Accept: application/octet-stream",
        `${repo}/releases/assets/${asset.id}`,
      ]),
    upload: (release, name, data) =>
      inTempDir(async (dir) => {
        const file = path.join(dir, name);
        await Bun.write(file, data);
        await capture([
          "gh",
          "release",
          "upload",
          release.tag,
          file,
          "--repo",
          REPOSITORY,
        ]);
      }),
    rename: async (asset, name) => {
      await capture([
        "gh",
        "api",
        "-X",
        "PATCH",
        `${repo}/releases/assets/${asset.id}`,
        "-f",
        `name=${name}`,
      ]);
    },
    remove: async (asset) => {
      await capture([
        "gh",
        "api",
        "-X",
        "DELETE",
        `${repo}/releases/assets/${asset.id}`,
      ]);
    },
    publish: async (release) => {
      await capture([
        "gh",
        "api",
        "-X",
        "PATCH",
        `${repo}/releases/${release.id}`,
        "-F",
        "draft=false",
        "-f",
        "make_latest=true",
      ]);
    },
  };
};

const fetchOk = async (url: string) => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response;
};

/** 指定した版の Bun を公式のリリースから取得し、SHA-256 を確かめて実行ファイルのパスを返す。 */
const installBun = async (version: string, dir: string): Promise<string> => {
  const base = `https://github.com/oven-sh/bun/releases/download/bun-v${version}`;
  const name = "bun-darwin-aarch64.zip";
  const [sums, data] = await Promise.all([
    fetchOk(`${base}/SHASUMS256.txt`).then((r) => r.text()),
    fetchOk(`${base}/${name}`).then((r) => r.arrayBuffer()),
  ]);
  if (parseChecksums(sums)?.get(name) !== sha256(data))
    throw new Error(`Bun ${version} のチェックサムが一致しません。`);
  const zip = path.join(dir, name);
  await Bun.write(zip, data);
  await capture(["/usr/bin/ditto", "-x", "-k", zip, dir]);
  return path.join(dir, "bun-darwin-aarch64", "bun");
};

/** タグを GitHub から一時ディレクトリに取り出してビルドする（手元の変更やタグは使わない）。 */
export const buildTag = (tag: string): Promise<ArrayBuffer> =>
  inTempDir(async (dir) => {
    const source = path.join(dir, "source");
    const tools = path.join(dir, "tools");
    await mkdir(source);
    await mkdir(tools);
    await capture(["git", "init", "--quiet"], source);
    await capture(
      [
        "git",
        "fetch",
        "--quiet",
        "--depth=1",
        `https://github.com/${REPOSITORY}.git`,
        `refs/tags/${tag}`,
      ],
      source,
    );
    await capture(["git", "checkout", "--quiet", "FETCH_HEAD"], source);
    const pkg: { version: string; packageManager: string } = await Bun.file(
      path.join(source, "package.json"),
    ).json();
    if (`v${pkg.version}` !== tag)
      throw new Error(`package.json の版（${pkg.version}）がタグと違います。`);
    const bunVersion = /^bun@(\d+\.\d+\.\d+)$/.exec(pkg.packageManager)?.[1];
    if (!bunVersion)
      throw new Error(`Bun の版を読めません（${pkg.packageManager}）。`);
    const bun = await installBun(bunVersion, tools);
    const proc = Bun.spawn(
      [bun, path.join(import.meta.dir, "macos-package.ts"), source],
      {
        cwd: source,
        // 手元の環境変数（BUN_TARGET・MONET_* など）をビルドに持ち込まない
        env: {
          PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
          HOME: process.env.HOME,
          TMPDIR: tmpdir(),
          LANG: "en_US.UTF-8",
        },
        stdin: "ignore",
        stdout: "inherit",
        stderr: "inherit",
      },
    );
    building = proc;
    if ((await proc.exited) !== 0)
      throw new Error("上の出力を確認してください。");
    return Bun.file(path.join(source, "dist", APP_ASSET)).arrayBuffer();
  });

if (import.meta.main) {
  const [tag, ...rest] = process.argv.slice(2);
  if (tag === undefined || rest.length > 0) {
    console.error("usage: bun run release:macos <tag>（例: v0.72.0）");
    process.exit(1);
  }
  if (process.platform !== "darwin" || process.arch !== "arm64") {
    console.error("Apple Silicon 搭載の Mac で実行してください。");
    process.exit(1);
  }
  let interrupted = false;
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.on(signal, async () => {
      if (interrupted) return;
      interrupted = true;
      building?.kill("SIGTERM");
      await building?.exited;
      for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
      console.error("中断しました。");
      process.exit(130);
    });
  const result = await releaseMacos(tag, {
    github: ghCli(),
    build: buildTag,
    log: console.log,
    sleep: Bun.sleep,
    now: Date.now,
  });
  if (Result.isFailure(result)) {
    console.error(result.error.message);
    process.exit(1);
  }
}
