import { describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";
import { Result } from "@praha/byethrow";
import type { AgentStatuses } from "../../src/agents/status.ts";
import {
  parseAgentDefaults,
  resolveAgentDefaults,
} from "../../src/chat/agent-defaults.ts";
import { createApprovalBroker } from "../../src/chat/approval-broker.ts";
import type { AgentDefaults } from "../../src/chat/chat-defaults.ts";
import { createChatService } from "../../src/chat/chat-service.ts";
import { RunnerRegistry } from "../../src/chat/runner-registry.ts";
import { createChatRepository } from "../../src/db/chat-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import { createPreferencesRepository } from "../../src/db/preferences-repository.ts";
import { monetMcpServer } from "../../src/mcp/command.ts";
import { router } from "../../src/router.ts";
import { createRecommendationStarter } from "../../src/task/auto-start.ts";
import { createScriptedQuery } from "../e2e/scripted-query.ts";
import { createTestContext, TEST_AGENTS } from "../helpers/context.ts";

const unwrap = <T>(result: Result.Result<T, unknown>): T => {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
};

const CODEX_READY: AgentStatuses = {
  codex: {
    state: "ready",
    models: [
      {
        value: "gpt-6.2-astra",
        displayName: "GPT-6.2 Astra",
        description: "",
        supportsEffort: true,
        supportedEffortLevels: ["low", "medium", "high"],
      },
      {
        value: "gpt-6.2-sol",
        displayName: "GPT-6.2 Sol",
        description: "",
      },
    ],
  },
  copilot: {
    state: "unavailable",
    reason: "GitHub Copilot CLI が見つかりません。",
    setup: ["GitHub Copilot CLI をインストールする"],
  },
};

describe("既定の AI とモデル（#554）", () => {
  test("保存値は形が正しいときだけ読む", () => {
    expect(
      parseAgentDefaults({ agent: "codex", model: "gpt-test", effort: "high" }),
    ).toEqual({ agent: "codex", model: "gpt-test", effort: "high" });
    expect(
      parseAgentDefaults({ agent: "claude-code", model: "opus", effort: null }),
    ).toEqual({ agent: "claude-code", model: "opus", effort: null });
    expect(parseAgentDefaults(undefined)).toBeNull();
    expect(
      parseAgentDefaults({ agent: "gemini", model: "x", effort: null }),
    ).toBeNull();
    expect(
      parseAgentDefaults({ agent: "codex", model: "", effort: null }),
    ).toBeNull();
  });

  test("使えない AI は理由を返し、無くなったモデル・使えない effort は一覧に合わせる", () => {
    const codex = (model: string, effort: AgentDefaults["effort"]) =>
      resolveAgentDefaults({ agent: "codex", model, effort }, CODEX_READY);
    expect(unwrap(codex("gpt-6.2-astra", "high"))).toEqual({
      agent: "codex",
      model: "gpt-6.2-astra",
      effort: "high",
    });
    // effort が使えないモデル
    expect(unwrap(codex("gpt-6.2-sol", "high")).effort).toBeNull();
    // 一覧に無いモデルは先頭のモデルにする
    expect(unwrap(codex("gpt-5", "high"))).toEqual({
      agent: "codex",
      model: "gpt-6.2-astra",
      effort: null,
    });
    const copilot = resolveAgentDefaults(
      { agent: "copilot", model: "gpt-x", effort: null },
      CODEX_READY,
    );
    expect(Result.isFailure(copilot)).toBe(true);
    if (Result.isFailure(copilot)) {
      expect(copilot.error).toContain("GitHub Copilot");
      expect(copilot.error).toContain("GitHub Copilot CLI が見つかりません。");
    }
    // Claude Code はいつも使える
    expect(
      unwrap(
        resolveAgentDefaults(
          { agent: "claude-code", model: "opus", effort: "max" },
          CODEX_READY,
        ),
      ),
    ).toEqual({ agent: "claude-code", model: "opus", effort: "max" });
  });

  test("未設定なら Claude Code と最後に選んだモデルを使い、設定したら再起動後も引き継ぐ", () => {
    const { db } = unwrap(openDatabase(":memory:"));
    const preferences = createPreferencesRepository(db);
    expect(unwrap(preferences.agentDefaults())).toBeNull();
    expect(unwrap(preferences.runDefaults())).toEqual({
      agent: "claude-code",
      model: "default",
      effort: null,
    });
    unwrap(preferences.saveChatDefaults({ model: "opus", effort: "high" }));
    expect(unwrap(preferences.runDefaults())).toEqual({
      agent: "claude-code",
      model: "opus",
      effort: "high",
    });
    unwrap(
      preferences.saveAgentDefaults({
        agent: "codex",
        model: "gpt-6.2-astra",
        effort: "low",
      }),
    );
    // 別のリポジトリ（再起動後）からも読める
    const reopened = createPreferencesRepository(db);
    expect(unwrap(reopened.runDefaults())).toEqual({
      agent: "codex",
      model: "gpt-6.2-astra",
      effort: "low",
    });
    // Claude Code のモデルを選び直しても、既定の AI とモデルは変えない
    unwrap(reopened.saveChatDefaults({ model: "haiku", effort: null }));
    expect(unwrap(reopened.runDefaults()).agent).toBe("codex");
  });

  test("API で保存する。使えない AI は保存しない", async () => {
    const { context } = createTestContext({ query: createScriptedQuery() });
    const client = createRouterClient(router, { context });
    expect(await client.preferences.agentDefaults()).toBeNull();
    await client.preferences.setAgentDefaults({
      agent: "codex",
      model: "gpt-test",
      effort: "medium",
    });
    expect(await client.preferences.agentDefaults()).toEqual({
      agent: "codex",
      model: "gpt-test",
      effort: "medium",
    });
    // TEST_AGENTS の Copilot は使えない
    expect(TEST_AGENTS.copilot.state).toBe("unavailable");
    await expect(
      client.preferences.setAgentDefaults({
        agent: "copilot",
        model: "gpt-x",
        effort: null,
      }),
    ).rejects.toThrow("GitHub Copilot CLI");
    expect((await client.preferences.agentDefaults())?.agent).toBe("codex");
  });
});

describe("推奨アクションの自動実行（#483・#554）", () => {
  const setup = (agents: AgentStatuses) => {
    const { db } = unwrap(openDatabase(":memory:"));
    const preferences = createPreferencesRepository(db);
    const started: unknown[] = [];
    const generated: string[] = [];
    const start = createRecommendationStarter({
      recommendations: {
        generateNow: async (taskId: string) => {
          generated.push(taskId);
          return Result.succeed([
            { id: "a1", title: "調べる", prompt: "調べてください" },
          ]);
        },
        keepForCurrentMaterial: () => {},
        recordRun: () => {},
      } as unknown as Parameters<
        typeof createRecommendationStarter
      >[0]["recommendations"],
      preferences,
      agents: { get: () => agents, ready: Promise.resolve() },
      chatService: {
        startInTask: (input) => {
          started.push(input);
          return Result.succeed({ chatId: input.chatId }) as never;
        },
      },
      environments: { directoriesOfTask: () => Result.succeed(["/work"]) },
      cwd: "/cwd",
    });
    return { preferences, start, started, generated };
  };

  test("始める時点の既定の AI とモデルで、新しいスレッドを始める", async () => {
    const { preferences, start, started } = setup(CODEX_READY);
    unwrap(
      preferences.saveAgentDefaults({
        agent: "codex",
        model: "gpt-6.2-astra",
        effort: "high",
      }),
    );
    unwrap(await start("task-1"));
    expect(started[0]).toMatchObject({
      taskId: "task-1",
      cwd: "/work",
      agent: "codex",
      model: "gpt-6.2-astra",
      effort: "high",
    });
    // 設定し直すと、次の自動実行から新しい設定を使う
    unwrap(
      preferences.saveAgentDefaults({
        agent: "claude-code",
        model: "opus",
        effort: null,
      }),
    );
    unwrap(await start("task-2"));
    expect(started[1]).toMatchObject({
      agent: "claude-code",
      model: "opus",
      effort: null,
    });
  });

  test("既定の AI が使えなければ、推奨アクションを作らずに理由を返す", async () => {
    const { preferences, start, started, generated } = setup(CODEX_READY);
    unwrap(
      preferences.saveAgentDefaults({
        agent: "copilot",
        model: "gpt-x",
        effort: null,
      }),
    );
    const result = await start("task-1");
    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) {
      expect(result.error.message).toContain(
        "既定の AI（GitHub Copilot）を使えません",
      );
    }
    expect(started).toEqual([]);
    expect(generated).toEqual([]);
  });
});

describe("Codex・Copilot に渡す monet mcp（#554）", () => {
  test("開発時はスクリプトを付け、単一の実行ファイルでは mcp だけを渡す", () => {
    expect(
      monetMcpServer("/data/db.sqlite", {
        argv: ["/usr/bin/bun", "/repo/src/index.ts"],
        execPath: "/usr/bin/bun",
      }),
    ).toEqual({
      command: "/usr/bin/bun",
      args: ["/repo/src/index.ts", "mcp"],
      env: { MONET_DB: "/data/db.sqlite" },
    });
    expect(
      monetMcpServer("/data/db.sqlite", {
        argv: ["/usr/local/bin/monet", "/$bunfs/root/monet"],
        execPath: "/usr/local/bin/monet",
      }),
    ).toEqual({
      command: "/usr/local/bin/monet",
      args: ["mcp"],
      env: { MONET_DB: "/data/db.sqlite" },
    });
    expect(
      monetMcpServer("C:\\db.sqlite", {
        argv: ["C:\\monet.exe", "B:/~BUN/root/monet.ts"],
        execPath: "C:\\monet.exe",
      }).args,
    ).toEqual(["mcp"]);
  });
});

describe("Codex Fast モードの既定値と会話への保存", () => {
  const CODEX_WITH_FAST: AgentStatuses = {
    codex: {
      state: "ready",
      models: [
        {
          value: "gpt-6.2-astra",
          displayName: "GPT-6.2 Astra",
          description: "",
          supportsEffort: true,
          supportedEffortLevels: ["low", "medium", "high"],
          supportsFastMode: true,
        },
        {
          value: "gpt-6.2-sol",
          displayName: "GPT-6.2 Sol",
          description: "",
          supportsFastMode: false,
        },
      ],
    },
    copilot: {
      state: "unavailable",
      reason: "GitHub Copilot CLI が見つかりません。",
      setup: [],
    },
  };

  test("parseAgentDefaults と resolveAgentDefaults は Codex の fastMode を正しく扱う", () => {
    expect(
      parseAgentDefaults({
        agent: "codex",
        model: "gpt-6.2-astra",
        effort: "high",
        fastMode: true,
      }),
    ).toEqual({
      agent: "codex",
      model: "gpt-6.2-astra",
      effort: "high",
      fastMode: true,
    });
    // fastMode: false や Claude Code の fastMode: true は省略される
    expect(
      parseAgentDefaults({
        agent: "codex",
        model: "gpt-6.2-astra",
        effort: null,
        fastMode: false,
      }),
    ).toEqual({
      agent: "codex",
      model: "gpt-6.2-astra",
      effort: null,
    });
    expect(
      parseAgentDefaults({
        agent: "claude-code",
        model: "opus",
        effort: null,
        fastMode: true,
      }),
    ).toEqual({
      agent: "claude-code",
      model: "opus",
      effort: null,
    });
    // 型が壊れていれば null
    expect(
      parseAgentDefaults({
        agent: "codex",
        model: "gpt-6.2-astra",
        effort: null,
        fastMode: "yes",
      }),
    ).toBeNull();

    // Fast 対応モデルは維持、非対応モデルは落とす
    expect(
      unwrap(
        resolveAgentDefaults(
          {
            agent: "codex",
            model: "gpt-6.2-astra",
            effort: "high",
            fastMode: true,
          },
          CODEX_WITH_FAST,
        ),
      ),
    ).toEqual({
      agent: "codex",
      model: "gpt-6.2-astra",
      effort: "high",
      fastMode: true,
    });
    expect(
      unwrap(
        resolveAgentDefaults(
          {
            agent: "codex",
            model: "gpt-6.2-sol",
            effort: null,
            fastMode: true,
          },
          CODEX_WITH_FAST,
        ),
      ),
    ).toEqual({
      agent: "codex",
      model: "gpt-6.2-sol",
      effort: null,
    });
  });

  test("API で Codex の既定 fastMode と会話ごとの fastMode を保存・切り替えできる", async () => {
    const { context } = createTestContext({ query: createScriptedQuery() });
    const client = createRouterClient(router, { context });

    await client.preferences.setAgentDefaults({
      agent: "codex",
      model: "gpt-test",
      effort: "medium",
      fastMode: true,
    });
    expect(await client.preferences.agentDefaults()).toEqual({
      agent: "codex",
      model: "gpt-test",
      effort: "medium",
      fastMode: true,
    });

    const codexChat = await client.chats.create({
      agent: "codex",
      model: "gpt-test",
      fastMode: true,
    });
    expect(codexChat.fastMode).toBe(true);

    // Claude Code に切り替えると fastMode は false に戻る
    const switchedToClaude = await client.chats.setAgent({
      id: codexChat.id,
      agent: "claude-code",
      model: "sonnet",
      effort: null,
      fastMode: true,
    });
    expect(switchedToClaude.fastMode).toBe(false);

    // Codex に戻すときに fastMode: true を指定できる
    const switchedToCodex = await client.chats.setAgent({
      id: codexChat.id,
      agent: "codex",
      model: "gpt-test",
      effort: null,
      fastMode: true,
    });
    expect(switchedToCodex.fastMode).toBe(true);
  });

  test("Codex の会話で送信ごとに fastMode を切り替えると DB に保存され providerOptions に渡る", async () => {
    const received: (boolean | undefined)[] = [];
    const { db } = unwrap(openDatabase(":memory:"));
    const chats = createChatRepository(db);
    const service = createChatService({
      chats,
      registry: new RunnerRegistry(),
      approvals: createApprovalBroker(),
      languageModel: (modelId) =>
        ({
          specificationVersion: "v4",
          provider: "codex",
          modelId,
          supportedUrls: {},
          doGenerate: async () => {
            throw new Error("unused");
          },
          doStream: async (options: {
            providerOptions?: Record<string, Record<string, unknown>>;
          }) => {
            const raw = options.providerOptions?.["claude-code"] as
              | { fastMode?: boolean }
              | undefined;
            received.push(raw?.fastMode);
            return {
              stream: new ReadableStream({
                start(controller) {
                  controller.enqueue({ type: "stream-start", warnings: [] });
                  controller.enqueue({
                    type: "raw",
                    rawValue: {
                      type: "system",
                      subtype: "init",
                      session_id: "codex-thread-1",
                    },
                  });
                  controller.enqueue({ type: "text-start", id: "t1" });
                  controller.enqueue({
                    type: "text-delta",
                    id: "t1",
                    delta: "ok",
                  });
                  controller.enqueue({ type: "text-end", id: "t1" });
                  controller.enqueue({
                    type: "finish",
                    finishReason: { unified: "stop", raw: "completed" },
                    usage: {
                      inputTokens: {
                        total: 1,
                        noCache: 1,
                        cacheRead: 0,
                        cacheWrite: 0,
                      },
                      outputTokens: { total: 1, text: 1, reasoning: 0 },
                    },
                  });
                  controller.close();
                },
              }),
            };
          },
        }) as never,
    });
    const created = unwrap(
      chats.createChat({
        cwd: "/tmp",
        agent: "codex",
        model: "gpt-test",
        fastMode: false,
      }),
    );
    expect(created.fastMode).toBe(false);

    // 1 回目: fastMode: true で送信
    const first = unwrap(
      service.send({
        chatId: created.id,
        model: "gpt-test",
        effort: null,
        fastMode: true,
        message: {
          id: crypto.randomUUID(),
          role: "user",
          parts: [{ type: "text", text: "1回目" }],
        },
      }),
    );
    await first.done;
    expect(unwrap(chats.getChatRow(created.id)).fastMode).toBe(true);

    // 2 回目: fastMode: false で標準速度に切り替え
    const second = unwrap(
      service.send({
        chatId: created.id,
        model: "gpt-test",
        effort: null,
        fastMode: false,
        message: {
          id: crypto.randomUUID(),
          role: "user",
          parts: [{ type: "text", text: "2回目" }],
        },
      }),
    );
    await second.done;
    expect(unwrap(chats.getChatRow(created.id)).fastMode).toBe(false);
    expect(received).toEqual([true, false]);
  });
});
