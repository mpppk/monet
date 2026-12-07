import { describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";
import { Result } from "@praha/byethrow";
import type { AgentStatuses } from "../../src/agents/status.ts";
import {
  parseAgentDefaults,
  resolveAgentDefaults,
} from "../../src/chat/agent-defaults.ts";
import type { AgentDefaults } from "../../src/chat/chat-defaults.ts";
import { createQueueDispatcher } from "../../src/chat/queue-dispatcher.ts";
import { createChatRepository } from "../../src/db/chat-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import { createPreferencesRepository } from "../../src/db/preferences-repository.ts";
import { createQueueRepository } from "../../src/db/queue-repository.ts";
import { createTaskRepository } from "../../src/db/task-repository.ts";
import { monetMcpServer } from "../../src/mcp/command.ts";
import { router } from "../../src/router.ts";
import { createRecommendationStarter } from "../../src/task/auto-start.ts";
import { createManagerChatDefaults } from "../../src/task/task-events.ts";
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

describe("タスク管理スレッドの AI とモデル（#391・#554）", () => {
  const setup = () => {
    const { db } = unwrap(openDatabase(":memory:"));
    const chats = createChatRepository(db);
    const tasks = createTaskRepository(db);
    const preferences = createPreferencesRepository(db);
    const task = unwrap(tasks.createTask({ name: "リリース" }));
    const manager = unwrap(
      chats.getOrCreateManagerChat({
        taskId: task.id,
        title: "タスク管理スレッド（リリース）",
        cwd: "/work",
      }),
    );
    unwrap(chats.updateChat(manager.id, { sessionId: "claude-session" }));
    let agents = CODEX_READY;
    const unavailable: string[] = [];
    const apply = createManagerChatDefaults({
      chats,
      defaults: preferences.runDefaults,
      resolve: (defaults) => resolveAgentDefaults(defaults, agents),
      onUnavailable: (_chatId, reason) => unavailable.push(reason),
    });
    return {
      db,
      chats,
      tasks,
      preferences,
      task,
      manager,
      apply,
      unavailable,
      setAgents: (next: AgentStatuses) => {
        agents = next;
      },
    };
  };

  test("AI が変わったら新しいセッションで始め、同じ AI ならモデルだけ変える", () => {
    const { chats, preferences, manager, apply } = setup();
    unwrap(
      preferences.saveAgentDefaults({
        agent: "codex",
        model: "gpt-6.2-astra",
        effort: "medium",
      }),
    );
    apply(manager.id);
    let row = unwrap(chats.getChatRow(manager.id));
    expect(row).toMatchObject({
      agent: "codex",
      model: "gpt-6.2-astra",
      effort: "medium",
      sessionId: null,
      managesTaskId: manager.managesTaskId,
    });
    // Codex で回答したあと、同じ AI でモデルを変える（セッションは続ける）
    unwrap(chats.updateChat(manager.id, { sessionId: "codex-thread" }));
    unwrap(
      preferences.saveAgentDefaults({
        agent: "codex",
        model: "gpt-6.2-sol",
        effort: null,
      }),
    );
    apply(manager.id);
    row = unwrap(chats.getChatRow(manager.id));
    expect(row).toMatchObject({
      agent: "codex",
      model: "gpt-6.2-sol",
      effort: null,
      sessionId: "codex-thread",
    });
  });

  test("既定の AI が使えなければ、いまの AI とモデルのまま送り、理由を渡す。ふつうの会話は変えない", () => {
    const { chats, preferences, manager, apply, unavailable, setAgents, task } =
      setup();
    unwrap(
      preferences.saveAgentDefaults({
        agent: "codex",
        model: "gpt-6.2-astra",
        effort: null,
      }),
    );
    setAgents({
      ...CODEX_READY,
      codex: {
        state: "unavailable",
        reason: "Codex がありません。",
        setup: [],
      },
    });
    apply(manager.id);
    expect(unwrap(chats.getChatRow(manager.id))).toMatchObject({
      agent: "claude-code",
      sessionId: "claude-session",
    });
    expect(unavailable[0]).toContain("Codex がありません。");

    const normal = unwrap(
      chats.createChat({ cwd: "/work", taskId: task.id, model: "opus" }),
    );
    setAgents(CODEX_READY);
    apply(normal.id);
    expect(unwrap(chats.getChatRow(normal.id))).toMatchObject({
      agent: "claude-code",
      model: "opus",
    });
  });

  test("予約を送る直前に当て、送る会話で使う", () => {
    const { db, chats, preferences, manager, apply } = setup();
    const queue = createQueueRepository(db);
    unwrap(
      preferences.saveAgentDefaults({
        agent: "codex",
        model: "gpt-6.2-astra",
        effort: null,
      }),
    );
    unwrap(
      queue.add({
        id: "event-1",
        chatId: manager.id,
        parts: [{ type: "text", text: "イベント" }],
      }),
    );
    const sent: { agent: string; model: string }[] = [];
    const dispatcher = createQueueDispatcher({
      queue,
      registry: { get: () => undefined },
      chatService: {
        send: (input) => {
          const row = unwrap(chats.getChatRow(input.chatId));
          sent.push({ agent: row.agent, model: row.model });
          return Result.succeed({}) as never;
        },
        stop: () => false,
      },
      beforeSend: apply,
    });
    expect(dispatcher.dispatch(manager.id)).toBe(true);
    expect(sent).toEqual([{ agent: "codex", model: "gpt-6.2-astra" }]);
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
