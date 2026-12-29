import { describe, expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import {
  type Asset,
  addAppChecksum,
  type CdRun,
  cdAssetNames,
  cdRunsFor,
  type Deps,
  type GitHub,
  type Release,
  releaseMacos,
} from "../../scripts/release-macos.ts";
import { APP_ASSET } from "../../src/app-update.ts";
import { findChecksum, sha256 } from "../../src/update.ts";

const TAG = "v0.72.0";
const bytes = (text: string) =>
  new TextEncoder().encode(text).buffer as ArrayBuffer;
const text = (data: ArrayBuffer | undefined) =>
  new TextDecoder().decode(data ?? new ArrayBuffer(0));

const run = (over: Partial<CdRun> = {}): CdRun => ({
  title: `CD ${TAG}`,
  branch: "main",
  status: "completed",
  conclusion: "success",
  createdAt: "2026-12-29T02:00:00Z",
  url: "https://example.com/run",
  ...over,
});

/** GitHub の代わり。書き込みを記録し、指定した書き込みで 1 回だけ失敗させられる。 */
const setup = (options: { tag?: string; draft?: boolean } = {}) => {
  const tag = options.tag ?? TAG;
  let nextId = 1;
  let clock = 0;
  const data = new Map<number, ArrayBuffer>();
  const state = {
    releases: [] as Release[],
    latest: "v0.71.0" as string | undefined,
    runs: [run({ title: `CD ${tag}` })],
    writes: [] as string[],
    builds: 0,
    failAt: undefined as string | undefined,
    onSleep: () => {},
    onBuild: () => {},
    corruptUpload: false,
  };
  const add = (release: Release, name: string, body: ArrayBuffer) => {
    if (release.assets.some((a) => a.name === name))
      throw new Error(`already_exists: ${name}`);
    const asset: Asset = { id: nextId++, name, state: "uploaded" };
    data.set(asset.id, body);
    release.assets.push(asset);
  };
  const release: Release = {
    id: 1000,
    tag,
    draft: options.draft ?? true,
    assets: [],
  };
  const names = cdAssetNames(tag);
  for (const name of names) add(release, name, bytes(name));
  add(
    release,
    "checksums.txt",
    bytes(names.map((n) => `${sha256(bytes(n))}  ${n}\n`).join("")),
  );
  state.releases.push(release);

  const write = (action: string) => {
    if (state.failAt === action) {
      state.failAt = undefined;
      throw new Error(`HTTP 500（${action}）`);
    }
    state.writes.push(action);
  };
  const assetIn = (asset: Asset) => {
    const found = release.assets.find((a) => a.id === asset.id);
    if (!found) throw new Error("HTTP 404");
    return found;
  };
  const github: GitHub = {
    releases: async () => structuredClone(state.releases),
    release: async (id) => {
      const found = state.releases.find((r) => r.id === id);
      if (!found) throw new Error("HTTP 404");
      return structuredClone(found);
    },
    latestTag: async () => state.latest,
    cdRuns: async () => state.runs,
    download: async (asset) => data.get(asset.id) ?? new ArrayBuffer(0),
    upload: async (_release, name, body) => {
      write(`upload ${name}`);
      add(release, name, state.corruptUpload ? bytes("broken") : body);
    },
    rename: async (asset, name) => {
      write(`rename ${asset.name}`);
      if (release.assets.some((a) => a.name === name))
        throw new Error("already_exists");
      assetIn(asset).name = name;
    },
    remove: async (asset) => {
      write(`remove ${asset.name}`);
      assetIn(asset);
      release.assets = release.assets.filter((a) => a.id !== asset.id);
    },
    publish: async () => {
      write("publish");
      release.draft = false;
      state.latest = tag;
    },
  };
  const deps: Deps = {
    github,
    build: async () => {
      state.builds++;
      state.onBuild();
      return bytes(`app ${state.builds}`);
    },
    log: () => {},
    sleep: async (ms) => {
      clock += ms;
      state.onSleep();
    },
    now: () => clock,
  };
  const body = (name: string) => {
    const asset = release.assets.find((a) => a.name === name);
    return asset && data.get(asset.id);
  };
  const replace = (name: string, value: string) => {
    const asset = release.assets.find((a) => a.name === name);
    if (asset) data.set(asset.id, bytes(value));
  };
  const drop = (name: string) => {
    release.assets = release.assets.filter((a) => a.name !== name);
  };
  return { state, release, deps, body, replace, drop, add };
};

const codeOf = (result: Awaited<ReturnType<typeof releaseMacos>>) =>
  Result.isSuccess(result)
    ? "ok"
    : "code" in result.error
      ? result.error.code
      : result.error.name;

const expectPublished = (t: ReturnType<typeof setup>, tag = TAG) => {
  expect(t.release.draft).toBe(false);
  expect(t.release.assets.map((a) => a.name).sort()).toEqual(
    [...cdAssetNames(tag), APP_ASSET, "checksums.txt"].sort(),
  );
  const checksums = text(t.body("checksums.txt"));
  for (const name of [...cdAssetNames(tag), APP_ASSET])
    expect(findChecksum(checksums, name)).toBe(
      sha256(t.body(name) ?? bytes("")),
    );
  expect(checksums.trim().split("\n")).toHaveLength(
    cdAssetNames(tag).length + 1,
  );
};

test("macOS アプリと checksums を足してから公開する", async () => {
  const t = setup();
  expect(codeOf(await releaseMacos(TAG, t.deps))).toBe("ok");
  expectPublished(t);
  expect(t.state.writes.at(-1)).toBe("publish");
});

test("プレリリースでは Chrome 拡張を求めない", async () => {
  const t = setup({ tag: "v0.73.0-beta.1" });
  expect(cdAssetNames("v0.73.0-beta.1")).not.toContain("monet-chrome.zip");
  expect(codeOf(await releaseMacos("v0.73.0-beta.1", t.deps))).toBe("ok");
  expectPublished(t, "v0.73.0-beta.1");
});

describe("何も変えずに止まる", () => {
  const cases: [string, string, (t: ReturnType<typeof setup>) => void][] = [
    ["公開済み", "already-published", (t) => (t.release.draft = false)],
    ["新しい版が公開済み", "newer-release", (t) => (t.state.latest = "v1.0.0")],
    [
      "下書きが 2 件",
      "duplicate-drafts",
      (t) => t.state.releases.push({ ...t.release, id: 1001 }),
    ],
    [
      "CD が失敗",
      "cd-failed",
      (t) => (t.state.runs = [run({ conclusion: "failure" })]),
    ],
    [
      "成功のあとの CD が失敗",
      "cd-failed",
      (t) => {
        t.state.runs = [
          run(),
          run({ conclusion: "failure", createdAt: "2026-12-29T03:00:00Z" }),
        ];
      },
    ],
    ["CD が無い", "cd-not-found", (t) => (t.state.runs = [])],
    [
      "CD が終わらない",
      "cd-timeout",
      (t) => (t.state.runs = [run({ status: "queued", conclusion: null })]),
    ],
    ["下書きが無い", "draft-not-found", (t) => (t.state.releases = [])],
    ["成果物の不足", "missing-assets", (t) => t.drop("monet-windows-x64.zip")],
    [
      "アップロードが途中の成果物",
      "missing-assets",
      (t) => {
        for (const a of t.release.assets) a.state = "starter";
      },
    ],
    ["checksums.txt の不足", "missing-assets", (t) => t.drop("checksums.txt")],
    [
      "チェックサムの不一致",
      "checksum-mismatch",
      (t) => t.replace("monet-linux-x64.tar.gz", "broken"),
    ],
    [
      "checksums.txt の形式違い",
      "checksum-mismatch",
      (t) => t.replace("checksums.txt", "<html>"),
    ],
    [
      "想定外の成果物",
      "unexpected-assets",
      (t) => t.add(t.release, "extra.zip", bytes("x")),
    ],
  ];
  test.each(cases)("%s", async (_name, code, arrange) => {
    const t = setup();
    arrange(t);
    expect(codeOf(await releaseMacos(TAG, t.deps))).toBe(code);
    expect(t.state.writes).toEqual([]);
    expect(t.state.builds).toBe(0);
  });

  test("タグの形式違い", async () => {
    const t = setup();
    expect(codeOf(await releaseMacos("0.72.0", t.deps))).toBe("invalid-tag");
  });

  test("ビルドの失敗", async () => {
    const t = setup();
    t.deps.build = () => Promise.reject(new Error("codesign"));
    expect(codeOf(await releaseMacos(TAG, t.deps))).toBe("ReleaseStepError");
    expect(t.state.writes).toEqual([]);
  });

  test("ビルド中に下書きが変わった", async () => {
    const t = setup();
    t.state.onBuild = () => t.add(t.release, "late.zip", bytes("x"));
    expect(codeOf(await releaseMacos(TAG, t.deps))).toBe("draft-changed");
    expect(t.state.writes).toEqual([]);
  });
});

test("ビルド中に新しい版が公開されたら公開しない", async () => {
  const t = setup();
  t.state.onBuild = () => {
    t.state.latest = "v0.73.0";
  };
  expect(codeOf(await releaseMacos(TAG, t.deps))).toBe("newer-release");
  expect(t.release.draft).toBe(true);
});

test("公開の直前に下書きが変わったら公開しない", async () => {
  const t = setup();
  const { release } = t.deps.github;
  let reads = 0;
  t.deps.github.release = (id) => {
    // 1: ビルド後、2・3: アップロード中、4: 公開の直前
    if (++reads === 4) t.add(t.release, "late.zip", bytes("x"));
    return release(id);
  };
  expect(codeOf(await releaseMacos(TAG, t.deps))).toBe("draft-changed");
  expect(t.release.draft).toBe(true);
});

test("公開しても最新版にならなければ知らせる", async () => {
  const t = setup();
  t.deps.github.latestTag = async () => "v0.71.0";
  expect(codeOf(await releaseMacos(TAG, t.deps))).toBe("not-latest");
});

test("アップロードが途中で切れた成果物が残っていても、差し替える", async () => {
  const t = setup();
  for (const name of [APP_ASSET, "checksums.next.txt"]) {
    t.add(t.release, name, bytes("part"));
    const asset = t.release.assets.at(-1);
    if (asset) asset.state = "starter";
  }
  expect(codeOf(await releaseMacos(TAG, t.deps))).toBe("ok");
  expectPublished(t);
});

test("CD が終わるまで待つ", async () => {
  const t = setup();
  t.state.runs = [];
  let count = 0;
  t.state.onSleep = () => {
    count++;
    t.state.runs = [
      count < 3 ? run({ status: "in_progress", conclusion: null }) : run(),
    ];
  };
  expect(codeOf(await releaseMacos(TAG, t.deps))).toBe("ok");
  expect(count).toBe(3);
});

test("アップロードしたものが壊れていたら公開しない", async () => {
  const t = setup();
  t.state.corruptUpload = true;
  expect(codeOf(await releaseMacos(TAG, t.deps))).toBe("checksum-mismatch");
  expect(t.release.draft).toBe(true);
});

describe("途中で失敗しても、下書きのまま残ってやり直せる", () => {
  test.each([
    `upload ${APP_ASSET}`,
    "upload checksums.next.txt",
    "remove checksums.txt",
    "rename checksums.next.txt",
    "publish",
  ])("%s", async (failAt) => {
    const t = setup();
    t.state.failAt = failAt;
    expect(codeOf(await releaseMacos(TAG, t.deps))).toBe("ReleaseStepError");
    expect(t.release.draft).toBe(true);
    expect(codeOf(await releaseMacos(TAG, t.deps))).toBe("ok");
    expect(t.state.builds).toBe(2);
    expectPublished(t);
  });

  test("差し替えの直前と、やり直しの差し替え中に続けて失敗", async () => {
    const t = setup();
    for (const failAt of [
      "rename checksums.next.txt",
      "rename checksums.next.txt",
      "upload checksums.next.txt",
    ]) {
      t.state.failAt = failAt;
      expect(codeOf(await releaseMacos(TAG, t.deps))).toBe("ReleaseStepError");
    }
    expect(codeOf(await releaseMacos(TAG, t.deps))).toBe("ok");
    expectPublished(t);
  });
});

test("対象のタグの CD だけを新しい順に見る", () => {
  const old = run({
    title: "CD",
    branch: TAG,
    conclusion: "failure",
    createdAt: "2026-12-29T00:11:53Z",
  });
  const other = run({ title: "CD v0.71.0", branch: TAG });
  const current = run();
  expect(cdRunsFor([old, other, current], TAG)).toEqual([current, old]);
});

test("checksums.txt の macOS アプリの行は 1 行だけにする", () => {
  const first = addAppChecksum(`${"a".repeat(64)}  z.zip\n`, bytes("1"));
  const second = addAppChecksum(first, bytes("2"));
  expect(second).toBe(
    `${sha256(bytes("2"))}  ${APP_ASSET}\n${"a".repeat(64)}  z.zip\n`,
  );
});
