import { expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { geminiConversationId } from "../../src/chat/gemini-question.ts";
import {
  focusChromeTab,
  focusGeminiConversationTab,
  openChromeTab,
} from "../../src/server/chrome-focus.ts";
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

test("geminiConversationId は /u/<n>/ の有無やクエリ・ハッシュを吸収して会話 ID を返す（#791）", () => {
  expect(geminiConversationId("https://gemini.google.com/app/abc-123")).toBe(
    "abc-123",
  );
  expect(
    geminiConversationId("https://gemini.google.com/u/2/app/abc-123?hl=ja#top"),
  ).toBe("abc-123");
  expect(geminiConversationId("https://gemini.google.com/app")).toBeNull();
  expect(
    geminiConversationId("https://gemini.google.com.evil.test/app/abc"),
  ).toBeNull();
});

test("focusGeminiConversationTab は URL を AppleScript に埋め込まずに同じ会話のタブを前面に出す（#791）", async () => {
  const targetUrl = "https://gemini.google.com/app/conv-42";
  expect(
    await focusGeminiConversationTab(targetUrl, "linux", async () => {
      throw Error("unexpected");
    }),
  ).toEqual(Result.succeed("unsupported"));

  const scripts: string[] = [];
  const focused = await focusGeminiConversationTab(
    targetUrl,
    "darwin",
    async (script) => {
      scripts.push(script);
      expect(script).not.toContain(targetUrl);
      expect(script).not.toContain("conv-42");
      if (scripts.length === 1) {
        return Result.succeed(
          [
            "10\thttps://example.com/",
            "77\thttps://gemini.google.com/u/1/app/conv-42?hl=ja#bottom",
          ].join("\n"),
        );
      }
      expect(script).toContain('is "77"');
      return Result.succeed("focused\n");
    },
  );
  expect(focused).toEqual(Result.succeed("focused"));
  expect(scripts).toHaveLength(2);

  // 該当タブが無ければ missing（focusChromeTab は呼ばない）
  let calls = 0;
  const missing = await focusGeminiConversationTab(
    targetUrl,
    "darwin",
    async () => {
      calls += 1;
      return Result.succeed("10\thttps://gemini.google.com/app/other\n");
    },
  );
  expect(missing).toEqual(Result.succeed("missing"));
  expect(calls).toBe(1);

  // AppleScript 失敗時は失敗を返す
  const denied = Result.fail(new PwaWindowError({ detail: "拒否" }));
  expect(
    await focusGeminiConversationTab(targetUrl, "darwin", async () => denied),
  ).toEqual(denied);
});

test("開き直す URL は引数で渡し、正のタブ ID だけを受け取る", async () => {
  const url = "https://example.org/?q=%22#part";
  expect(
    await openChromeTab(url, "darwin", async (script, arg) => {
      expect(script).not.toContain(url);
      expect(arg).toBe(url);
      return Result.succeed("73\n");
    }),
  ).toBe(73);
  for (const value of ["0", "-1", "1e2", "bad"])
    expect(
      await openChromeTab(url, "darwin", async () => Result.succeed(value)),
    ).toBeNull();
  for (const value of ["javascript:alert(1)", "file:///tmp", "bad"])
    expect(
      await openChromeTab(value, "darwin", async () => {
        throw Error("unexpected");
      }),
    ).toBeNull();
});
