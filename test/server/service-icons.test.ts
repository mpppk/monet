import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Result } from "@praha/byethrow";
import { router } from "../../src/router.ts";
import { startServer } from "../../src/server/server.ts";
import {
  createSlackIconCache,
  SLACK_ICON_PATH,
  SLACK_MARK_URL,
} from "../../src/server/service-icons.ts";
import { createTestContext } from "../helpers/context.ts";

/** PNG の先頭 8 バイトと、適当な中身。 */
const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4,
]);

const dirs: string[] = [];
const tempDir = async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "monet-icons-"));
  dirs.push(dir);
  return dir;
};
afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

/** 呼ばれた URL を記録する fetch。 */
const fakeFetch = (respond: () => Response | Promise<Response>) => {
  const calls: string[] = [];
  const fetch = async (url: string) => {
    calls.push(url);
    return respond();
  };
  return { fetch, calls };
};

describe("Slack のアイコンのキャッシュ（#297）", () => {
  test("Slack から一度だけ取得してディスクに保存し、再起動後もファイルから返す", async () => {
    const cacheDir = path.join(await tempDir(), "cache");
    const first = fakeFetch(() => new Response(PNG));
    const cache = createSlackIconCache({ cacheDir, fetch: first.fetch });
    // 同時に来た要求でも、取得は 1 回
    const [a, b] = await Promise.all([cache.get(), cache.get()]);
    expect(Result.isSuccess(a) && Result.isSuccess(b)).toBe(true);
    expect(first.calls).toEqual([SLACK_MARK_URL]);
    expect(await readdir(cacheDir)).toHaveLength(1);
    const response = await cache.response();
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable",
    );
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(PNG);
    expect(first.calls).toHaveLength(1);

    // サーバを起動し直しても、取り直さない
    const second = fakeFetch(() => new Response("never", { status: 500 }));
    const restarted = createSlackIconCache({ cacheDir, fetch: second.fetch });
    const again = await restarted.get();
    expect(Result.isSuccess(again) && again.value).toEqual(PNG);
    expect(second.calls).toEqual([]);
  });

  test("取得に失敗したら 503（キャッシュさせない）を返し、しばらく取り直さない", async () => {
    let now = 0;
    let ok = false;
    const { fetch, calls } = fakeFetch(() =>
      ok ? new Response(PNG) : new Response("forbidden", { status: 403 }),
    );
    const cache = createSlackIconCache({
      cacheDir: await tempDir(),
      fetch,
      retryAfterMs: 60_000,
      now: () => now,
    });
    const failed = await cache.response();
    expect(failed.status).toBe(503);
    expect(failed.headers.get("cache-control")).toBe("no-store");
    ok = true;
    now = 30_000;
    expect((await cache.response()).status).toBe(503);
    expect(calls).toHaveLength(1);
    now = 61_000;
    expect((await cache.response()).status).toBe(200);
    expect(calls).toHaveLength(2);
  });

  test("PNG でないもの・通信の失敗は使わない", async () => {
    const html = fakeFetch(() => new Response("<html></html>"));
    const cacheDir = await tempDir();
    const result = await createSlackIconCache({
      cacheDir,
      fetch: html.fetch,
    }).get();
    expect(Result.isFailure(result)).toBe(true);
    expect(await readdir(cacheDir)).toEqual([]);

    const offline = createSlackIconCache({
      cacheDir,
      fetch: () => Promise.reject(new Error("getaddrinfo ENOTFOUND")),
    });
    const error = await offline.get();
    expect(Result.isFailure(error) && error.error.message).toContain(
      "ENOTFOUND",
    );
  });
});

describe("Slack のアイコンの配信（#297）", () => {
  test("同じオリジンの URL で、トークンなしで返す。設定が無ければ 404", async () => {
    const { fetch } = fakeFetch(() => new Response(PNG));
    const withIcon = startServer({
      port: 0,
      token: "secret",
      router,
      context: createTestContext().context,
      slackIcon: createSlackIconCache({ cacheDir: undefined, fetch }),
    });
    const without = startServer({
      port: 0,
      token: "secret",
      router,
      context: createTestContext().context,
    });
    if (Result.isFailure(withIcon)) throw withIcon.error;
    if (Result.isFailure(without)) throw without.error;
    try {
      const ok = await globalThis.fetch(
        `http://127.0.0.1:${withIcon.value.port}${SLACK_ICON_PATH}`,
      );
      expect(ok.status).toBe(200);
      expect(ok.headers.get("cache-control")).toContain("immutable");
      expect(new Uint8Array(await ok.arrayBuffer())).toEqual(PNG);
      const missing = await globalThis.fetch(
        `http://127.0.0.1:${without.value.port}${SLACK_ICON_PATH}`,
      );
      expect(missing.status).toBe(404);
    } finally {
      await withIcon.value.stop();
      await without.value.stop();
    }
  });
});
