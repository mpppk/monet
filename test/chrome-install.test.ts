import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Result } from "@praha/byethrow";
import { syncChrome } from "../src/chrome-install.ts";
import { runCli } from "../src/cli.ts";

let base: string;
let dir: string;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "monet-extension-"));
  dir = join(base, "monet", "chrome");
});
afterEach(() => rmSync(base, { recursive: true, force: true }));
function sync(mode: "startup" | "install" | "update", version: string) {
  return syncChrome(
    mode,
    { "manifest.json": Buffer.from(version).toString("base64") },
    version,
    base,
  );
}
const read = () => readFileSync(join(dir, "manifest.json"), "utf8");

test("未導入なら起動時に作らず、install 後は新しい版だけに更新する", () => {
  sync("startup", "1.0.0");
  expect(Result.isFailure(sync("update", "1.0.0"))).toBe(true);
  expect(existsSync(dir)).toBe(false);
  expect(Result.isSuccess(sync("install", "1.9.0"))).toBe(true);
  expect(read()).toBe("1.9.0");
  writeFileSync(join(dir, "obsolete.js"), "");
  sync("startup", "1.9.0");
  expect(existsSync(join(dir, "obsolete.js"))).toBe(true);
  sync("startup", "1.10.0");
  expect(read()).toBe("1.10.0");
  expect(existsSync(join(dir, "obsolete.js"))).toBe(false);
  sync("startup", "1.9.0");
  expect(read()).toBe("1.10.0");
  sync("update", "2.0.0");
  expect(read()).toBe("2.0.0");
});
test("手動の展開先には上書きしない", () => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "manifest.json"), "manual");
  sync("startup", "1.0.0");
  expect(Result.isFailure(sync("install", "1.0.0"))).toBe(true);
  expect(read()).toBe("manual");
});
test("展開失敗では旧版を残し、退避中に中断されても復旧する", () => {
  sync("install", "1.0.0");
  expect(
    Result.isFailure(
      syncChrome("startup", { "missing/file": "" }, "2.0.0", base),
    ),
  ).toBe(true);
  expect(read()).toBe("1.0.0");
  renameSync(dir, `${dir}.previous`);
  sync("startup", "1.0.0");
  expect(read()).toBe("1.0.0");
});
test("ソース実行は自動更新せず、CLI は余分な引数を拒否する", async () => {
  sync("install", "1.0.0");
  syncChrome("startup", null, "2.0.0", base);
  expect(read()).toBe("1.0.0");
  expect(
    Result.isFailure(await runCli(["chrome", "install", "extra"], "monet")),
  ).toBe(true);
});
