import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import {
  cloudThreadLinks,
  createCloudSender,
  parseCloudAcknowledgement,
  parseCloudThreadId,
} from "../../src/claude/cloud-thread.ts";

const fixture = fileURLToPath(
  new URL("../fixtures/cloud-cli.ts", import.meta.url),
);

test("許可された既存セッションURLとIDだけが登録可能", () => {
  expect(parseCloudThreadId(" cse_a-z_2 ")).toBe("cse_a-z_2");
  expect(parseCloudThreadId("https://claude.ai/code/session_x/")).toBe(
    "session_x",
  );
  expect(
    parseCloudThreadId("https://claude.ai/code/session_x?from=cli&m=0"),
  ).toBe("session_x");
  for (const value of [
    "https://evil.invalid/code/session_x",
    "https://claude.ai.evil.invalid/code/session_x",
    "https://claude.ai@evil.invalid/code/session_x",
    "https://evil@claude.ai/code/session_x",
    "http://claude.ai/code/session_x",
    "https://claude.ai:443/code/session_x",
    "https://claude.ai/code/session_x#secret",
    "https://claude.ai/code/session_x?from=cli#secret",
    "https://claude.ai/code/%73ession_x",
    "https://claude.ai/code/a/../session_x",
    "--environment",
    "session_x --cloud",
    "xyz_other",
    "session_",
    "cse_a\nabc",
  ])
    expect(parseCloudThreadId(value)).toBeUndefined();
  expect(cloudThreadLinks("session_x")).toEqual({
    browser: "https://claude.ai/code/session_x",
    desktop: "claude://claude.ai/code/session_x",
  });
  expect(cloudThreadLinks("javascript:alert(0)")).toBeUndefined();
});

test("CLIの受付は存在するIDと安全な正規URLの両方を照合する", () => {
  expect(
    parseCloudAcknowledgement(
      "cse_x",
      JSON.stringify({
        ok: true,
        session_id: "cse_x",
        url: "https://claude.ai/code/session_x",
      }),
    ),
  ).toEqual({ status: "submitted", canonicalId: "session_x" });
  expect(
    parseCloudAcknowledgement(
      "session_x",
      JSON.stringify({
        ok: true,
        session_id: "cse_x",
        url: "https://claude.ai/code/session_x",
      }),
    ),
  ).toEqual({ status: "submitted", canonicalId: "session_x" });
  expect(
    parseCloudAcknowledgement(
      "session_x",
      JSON.stringify({
        ok: true,
        session_id: "session_x",
        url: "https://claude.ai/code/session_x?from=cli&m=0",
      }),
    ),
  ).toEqual({ status: "submitted", canonicalId: "session_x" });
  for (const data of [
    { ok: false, session_id: "cse_x", url: "https://claude.ai/code/session_x" },
    {
      ok: true,
      session_id: "cse_x",
      url: "https://evil.invalid/code/session_x",
    },
    { ok: true, session_id: "cse_y", url: "https://claude.ai/code/session_y" },
    {
      ok: true,
      session_id: "cse_x",
      url: "https://claude.ai/code/session_x#secret",
    },
    {
      ok: true,
      session_id: "cse_x",
      url: "session_x",
    },
  ])
    expect(
      parseCloudAcknowledgement("cse_x", JSON.stringify(data)).status,
    ).toBe("unknown");
});

test("CLI argvを分離して送信し、一時的なエラーや過大な出力を記録する", async () => {
  const send = createCloudSender(fixture);
  expect(
    await send(
      "cse_fixture",
      "--environment ; $(echo should-not-execute)\n日本語",
    ),
  ).toEqual({ status: "submitted", canonicalId: "session_fixture" });
  expect(await send("session_fixture", "fixture failure")).toMatchObject({
    status: "failed",
    reason: expect.stringContaining("7"),
  });
  for (const question of [
    "fixture malformed",
    "fixture mismatched",
    "fixture oversized",
  ])
    expect((await send("session_fixture", question)).status).toBe("unknown");
  expect(
    (await createCloudSender(fixture, 25)("session_fixture", "fixture timeout"))
      .status,
  ).toBe("unknown");
  expect(
    (await createCloudSender(undefined)("session_fixture", "test")).status,
  ).toBe("failed");
  expect((await send("--environment", "test")).status).toBe("failed");
});
