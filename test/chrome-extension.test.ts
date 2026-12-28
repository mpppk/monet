import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRouterClient } from "@orpc/server";
import { Result } from "@praha/byethrow";
import { newer, pendingVersion } from "../chrome/update.js";
import { createChromeExtension } from "../src/chrome-extension.ts";
import { syncChrome } from "../src/chrome-install.ts";
import { router } from "../src/router.ts";
import { startServer } from "../src/server/server.ts";
import index from "../src/web/index.html";
import { extensionLaunchUrl } from "../src/web/lib/token.ts";
import { createTestContext } from "./helpers/context.ts";

let base: string;
let dir: string;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "monet-extension-"));
  dir = join(base, "monet", "chrome");
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const files = { "manifest.json": btoa("{}") };
const create = (
  options: Parameters<typeof createChromeExtension>[0] = {},
  opened: string[][] = [],
) =>
  createChromeExtension({
    files,
    target: "1.1.0",
    xdg: base,
    platform: "darwin",
    open: async (args) => {
      opened.push(args);
      return true;
    },
    ...options,
  });
const stateOf = (extension: ReturnType<typeof create>) =>
  Result.unwrap(extension.status()).state;

test("状態を区別し、導入と更新は CLI と同じ管理先に行う", async () => {
  const extension = create();
  expect(stateOf(extension)).toBe("missing");
  expect(stateOf(create({ files: null }))).toBe("unsupported");

  syncChrome("install", files, "1.0.0", base);
  expect(Result.unwrap(extension.status())).toMatchObject({
    state: "outdated",
    version: "1.0.0",
    bundled: "1.1.0",
    dir,
  });
  expect(Result.unwrap(await extension.install())).toMatchObject({
    state: "installed",
    version: "1.1.0",
  });
  expect(readFileSync(join(dir, "monet-managed-version"), "utf8")).toBe(
    "1.1.0",
  );
});

test("管理対象外のフォルダには上書きしない", async () => {
  mkdirSync(dir, { recursive: true });
  const extension = create();
  expect(stateOf(extension)).toBe("unmanaged");
  expect(Result.isFailure(await extension.install())).toBe(true);
});

test("起動時の更新だけが新しい版を返し、知らせは閉じるまで残る", () => {
  const startup = (version: string) =>
    Result.unwrap(syncChrome("startup", files, version, base))?.updatedTo;
  expect(startup("1.0.0")).toBeUndefined();
  syncChrome("install", files, "1.0.0", base);
  expect(startup("1.0.0")).toBeUndefined();
  const extension = create({ updatedTo: startup("1.1.0") });
  expect(Result.unwrap(extension.status()).updatedTo).toBe("1.1.0");
  extension.dismissUpdate();
  expect(Result.unwrap(extension.status()).updatedTo).toBeNull();
});

test("開く対象は決まった場所だけで、macOS 以外や失敗ではエラーにする", async () => {
  const opened: string[][] = [];
  const extension = create({}, opened);
  await extension.reveal();
  await extension.openPage();
  expect(opened).toEqual([
    ["-R", dir],
    ["-a", "Google Chrome", "chrome://extensions/"],
  ]);
  expect(
    Result.isFailure(await create({ platform: "linux" }, opened).reveal()),
  ).toBe(true);
  expect(opened).toHaveLength(2);
  expect(
    Result.isFailure(await create({ open: async () => false }).openPage()),
  ).toBe(true);
});

test("LAN 接続からは、状態の確認も操作もできない", async () => {
  const { context } = createTestContext({});
  const opened: string[][] = [];
  const chromeExtension = create({}, opened);
  const lan = createRouterClient(router, {
    context: { ...context, chromeExtension },
  });
  expect((await lan.system.status()).canManageChromeExtension).toBe(false);
  for (const operation of [
    "status",
    "install",
    "reveal",
    "openPage",
    "dismissUpdate",
  ] as const)
    await expect(lan.chrome.extension[operation]()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  expect(opened).toEqual([]);
  expect(stateOf(chromeExtension)).toBe("missing");

  const local = createRouterClient(router, {
    context: { ...context, chromeExtension, localChrome: true },
  });
  expect((await local.system.status()).canManageChromeExtension).toBe(true);
  expect((await local.chrome.extension.install()).state).toBe("installed");
});

test("サーバが LAN 用に渡す経路では、認証済みの端末でも操作できない", async () => {
  const { context } = createTestContext({});
  const chromeExtension = create();
  let lan: ((request: Request) => Promise<Response>) | undefined;
  const server = Result.unwrap(
    startServer({
      port: 0,
      token: "test-token",
      router,
      index,
      sqlite: new Database(":memory:"),
      context: { ...context, chromeExtension },
      createMobile: (_db, _index, rpc) => {
        lan = rpc;
        return { stop() {}, manage: () => Promise.reject() } as never;
      },
    }),
  );
  const origin = new URL(server.url).origin;
  const request = (operation: string) =>
    new Request(`${origin}/orpc/chrome/extension/${operation}`, {
      method: "POST",
      headers: {
        authorization: "Bearer test-token",
        "content-type": "application/json",
      },
      body: "{}",
    });
  try {
    for (const operation of [
      "status",
      "install",
      "reveal",
      "openPage",
      "dismissUpdate",
    ])
      expect((await lan?.(request(operation)))?.status).toBe(403);
    expect(stateOf(chromeExtension)).toBe("missing");
    expect((await fetch(request("status"))).status).toBe(200);
  } finally {
    await server.stop();
  }
});

test("接続用の URL は、今も有効なトークンを持つ画面だけが作れる", async () => {
  const origin = "http://127.0.0.1:4000";
  const storage = (token: string | null) => ({ getItem: () => token });
  const requests: RequestInit[] = [];
  const respond = (status: number) => async (_: string, init: RequestInit) => {
    requests.push(init);
    return new Response(null, { status });
  };
  expect(await extensionLaunchUrl(origin, storage("abc"), respond(200))).toBe(
    `${origin}/#token=abc`,
  );
  // Cookie で通ってしまうと、前回の起動のトークンを有効と見誤る
  expect(requests[0]?.credentials).toBe("omit");
  expect(
    await extensionLaunchUrl(origin, storage("old"), respond(401)),
  ).toBeUndefined();
  expect(
    await extensionLaunchUrl(origin, storage(null), respond(200)),
  ).toBeUndefined();
  expect(requests).toHaveLength(2);
});

test("パネルは、管理先に動いている版より新しい版があるときだけ更新を案内する", async () => {
  expect(newer("0.10.0", "0.9.9")).toBe(true);
  expect(newer("0.9.9", "0.10.0")).toBe(false);
  expect(newer("1.0.0", "1.0.0")).toBe(false);
  const reader =
    (marker: string | undefined, version: string) => async (name: string) => {
      if (name === "manifest.json") return JSON.stringify({ version });
      if (marker === undefined) throw new Error("not found");
      return marker;
    };
  expect(await pendingVersion(reader("1.1.0", "1.1.0"), "1.0.0")).toBe("1.1.0");
  expect(
    await pendingVersion(reader("1.1.0", "1.1.0"), "1.1.0"),
  ).toBeUndefined();
  // ストア版や手で展開した拡張には目印が無い
  expect(
    await pendingVersion(reader(undefined, "1.1.0"), "1.0.0"),
  ).toBeUndefined();
  // 目印と manifest の版が違うフォルダは、再読み込みしても目印の版にならない
  expect(
    await pendingVersion(reader("1.1.0", "1.0.0"), "1.0.0"),
  ).toBeUndefined();
});
