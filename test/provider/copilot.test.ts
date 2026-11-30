import { describe, expect, mock, test } from "bun:test";
import type { Model } from "@microsoft/copilot-sdk";
import { probeCopilot } from "../../src/agents/status.ts";
import type { CopilotConnection } from "../../src/provider/copilot/client.ts";

const client = (overrides: Partial<CopilotConnection>): CopilotConnection => ({
  start: mock(async () => {}),
  stop: mock(async () => []),
  forceStop: mock(async () => {}),
  getAuthStatus: mock(async () => ({ isAuthenticated: false })),
  listModels: mock(async () => []),
  createSession: mock(async () => {
    throw new Error("unexpected createSession");
  }),
  resumeSession: mock(async () => {
    throw new Error("unexpected resumeSession");
  }),
  ...overrides,
});

const model = {
  id: "copilot-test",
  name: "Copilot Test",
  capabilities: {
    supports: { reasoningEffort: true },
    limits: {},
  },
  supportedReasoningEfforts: ["high", "low", "unknown"],
} satisfies Model;

describe("Copilot CLI の起動とモデル一覧", () => {
  test("CLI が無いときは起動せず、インストール手順を出す", async () => {
    const createClient = mock(() => client({}));
    const result = await probeCopilot({ which: () => null, createClient });
    expect(result).toMatchObject({
      state: "unavailable",
      reason: expect.stringContaining("見つかりません"),
    });
    expect(createClient).not.toHaveBeenCalled();
  });

  test("未ログインならモデル一覧を取得せず、接続を閉じる", async () => {
    const connection = client({});
    const result = await probeCopilot({
      which: () => "/test/copilot",
      createClient: () => connection,
    });
    expect(result).toMatchObject({
      state: "unavailable",
      reason: expect.stringContaining("ログインしていません"),
    });
    expect(connection.listModels).not.toHaveBeenCalled();
    expect(connection.stop).toHaveBeenCalledTimes(1);
  });

  test("利用できないモデルを除外し、対応する推論設定を返す", async () => {
    const connection = client({
      getAuthStatus: mock(async () => ({ isAuthenticated: true })),
      listModels: mock(async () => [
        model,
        { ...model, id: "disabled", policy: { state: "disabled" as const } },
      ]),
    });
    const result = await probeCopilot({
      which: () => "/test/copilot",
      createClient: () => connection,
    });
    expect(result).toEqual({
      state: "ready",
      models: [
        {
          value: "copilot-test",
          displayName: "Copilot Test",
          description: "",
          supportsEffort: true,
          supportedEffortLevels: ["low", "high"],
        },
      ],
    });
    expect(connection.stop).toHaveBeenCalledTimes(1);
  });
});
