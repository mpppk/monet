import { expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { focusChromeTab } from "../../src/server/chrome-focus.ts";
import { PwaWindowError } from "../../src/server/pwa-window.ts";

test("macOS 以外では AppleScript を実行しない", async () => {
  expect(
    await focusChromeTab(42, "linux", async () => {
      throw Error("unexpected");
    }),
  ).toEqual(Result.succeed("unsupported"));
});
test("Chrome のタブ選択、閉じたタブ、操作拒否を区別する", async () => {
  for (const status of ["focused", "missing"] as const) {
    expect(
      await focusChromeTab(42, "darwin", async (script) => {
        expect(script).toContain('is "42"');
        return Result.succeed(`${status}\n`);
      }),
    ).toEqual(Result.succeed(status));
  }
  const denied = Result.fail(new PwaWindowError({ detail: "拒否" }));
  expect(await focusChromeTab(42, "darwin", async () => denied)).toEqual(
    denied,
  );
});
