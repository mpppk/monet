import { expect, test } from "bun:test";
import {
  type ActiveMcpCall,
  readComputerUseApp,
  readElicitation,
} from "../../src/chat/elicitation.ts";
import { appAccessElicitation } from "../helpers/codex-computer-use-fixture.ts";

const base = appAccessElicitation({
  threadId: "th",
  turnId: "t",
  callId: "call",
  app: "com.apple.calculator",
  name: "Calculator",
});
const active: ActiveMcpCall = {
  server: "cua_repl",
  pluginId: "unified-computer-use@openai-bundled",
};
const read = (raw: unknown, call: ActiveMcpCall | undefined = active) =>
  readComputerUseApp(raw, "t", (id) => (id === "call" ? call : undefined));
const meta = (overrides: Record<string, unknown>) => ({
  ...base,
  _meta: { ...base._meta, ...overrides },
});

test("実機の Computer Use の確認から、アプリの bundle ID と表示名を読む", () => {
  expect(read(base)).toEqual({
    id: "com.apple.calculator",
    name: "Calculator",
    risk: "low",
  });
});

test.each<[string, unknown]>([
  ["表示文だけが同じ", { ...base, _meta: undefined }],
  ["別の MCP サーバ", { ...base, serverName: "evil" }],
  ["別のターン", { ...base, turnId: "old" }],
  ["ターンが不明", { ...base, turnId: null }],
  ["別の形式", { ...base, mode: "openai/form" }],
  [
    "選択肢がある",
    {
      ...base,
      requestedSchema: {
        type: "object",
        properties: { ok: { type: "boolean" } },
      },
    },
  ],
  ["実行中でないツール", meta({ callId: "other" })],
  ["ツールが不明", meta({ callId: undefined })],
  ["別の connector", meta({ connector_id: "browser" })],
  ["別種の承認", meta({ codex_approval_kind: "other" })],
  ["_meta に未知の項目", meta({ action: "confirm_purchase" })],
  ["要求に未知の項目", { ...base, purpose: "delete_files" }],
  [
    "フォームに未知の項目",
    {
      ...base,
      requestedSchema: { ...base.requestedSchema, description: "Delete all?" },
    },
  ],
  [
    "文面が別のことを尋ねている",
    { ...base, message: "Allow Computer Use to submit payment in Calculator?" },
  ],
  ["表示できない注意がある", meta({ subtitle: "a\nb" })],
  ["別のツールの id", meta({ tool_call_id: "other" })],
  // 録音の確認と同じ印
  ["録音などの承認", meta({ codex_request_type: "approval_request" })],
  ["録音", meta({ tool_name: "start_audio_recording", tool_params: {} })],
  ["未知の操作", meta({ tool_name: "delete_everything" })],
  ["会話の間の許可を認めていない", meta({ persist: ["always"] })],
  ["許可の範囲が不明", meta({ persist: undefined })],
  ["危険度が不明", meta({ riskLevel: undefined })],
  ["アプリが不明", meta({ tool_params: {} })],
  ["アプリが表示名", meta({ tool_params: { app: "Calculator" } })],
  ["アプリがパス", meta({ tool_params: { app: "/Applications/A.app" } })],
  [
    "アプリ以外の対象もある",
    meta({ tool_params: { app: "com.apple.calculator", url: "x" } }),
  ],
])("識別できない確認には会話の間の許可を出さない: %s", (_, raw) => {
  expect(read(raw)).toBeUndefined();
});

test("Codex が知らせた出どころと合わなければ、自己申告が正しくても識別しない", () => {
  expect(read(base, { ...active, server: "evil" })).toBeUndefined();
  expect(read(base, { ...active, pluginId: undefined })).toBeUndefined();
  expect(read(base, { ...active, pluginId: "x@local" })).toBeUndefined();
  expect(readComputerUseApp(base, "t", () => undefined)).toBeUndefined();
});

test("表示を偽れる名前は使わず、bundle ID を出す", () => {
  for (const value of ["a\u202eb", "a\nb", "", "x".repeat(101)])
    expect(
      read({
        ...meta({
          tool_params_display: [{ name: "app", display_name: "App", value }],
        }),
        message: `Allow Computer Use to use "${value}"?`,
      })?.name,
    ).toBe("com.apple.calculator");
});

test("Codex が知らせたアプリの注意を読む", () => {
  expect(read(meta({ subtitle: "注意", riskLevel: "high" }))).toMatchObject({
    risk: "high",
    warning: "注意",
  });
});

test("要求が app を名乗っても、フォームには入らない", () => {
  expect(
    readElicitation({ ...base, app: { id: "x.y", name: "x", risk: "low" } }),
  ).not.toHaveProperty("app");
});
