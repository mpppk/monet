import { expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";
import { router } from "../../src/router.ts";
import { createScriptedQuery } from "../e2e/scripted-query.ts";
import { createTestContext } from "../helpers/context.ts";

test("最後に選んだモデルと effort を保存し、上書きする（#164）", async () => {
  const { context } = createTestContext({ query: createScriptedQuery() });
  const client = createRouterClient(router, { context });
  expect(await client.preferences.chatDefaults()).toBeNull();

  await client.preferences.setChatDefaults({ model: "opus", effort: "high" });
  expect(await client.preferences.chatDefaults()).toEqual({
    model: "opus",
    effort: "high",
  });

  await client.preferences.setChatDefaults({ model: "haiku", effort: null });
  expect(await client.preferences.chatDefaults()).toEqual({
    model: "haiku",
    effort: null,
  });
});

test("不正な effort は保存しない", async () => {
  const { context } = createTestContext({ query: createScriptedQuery() });
  const client = createRouterClient(router, { context });
  await expect(
    client.preferences.setChatDefaults({
      model: "opus",
      effort: "extreme" as "high",
    }),
  ).rejects.toThrow();
  expect(await client.preferences.chatDefaults()).toBeNull();
});

test("推奨アクションの生成設定は実行時の既定モデルと独立して保存する", async () => {
  const { context } = createTestContext({ query: createScriptedQuery() });
  const { preferences } = createRouterClient(router, { context });
  expect(await preferences.recommendationModel()).toEqual({
    agent: "claude-code",
    model: "auto-light",
  });
  const value = { agent: "codex" as const, model: "auto-mid" };
  await preferences.setRecommendationModel(value);
  expect(await preferences.recommendationModel()).toEqual(value);
  expect(await preferences.agentDefaults()).toBeNull();
});

test("スリープ防止設定（preventIdleSleep）は既定でオンで、オフに保存できる（#848）", async () => {
  const { context } = createTestContext({ query: createScriptedQuery() });
  const { preferences } = createRouterClient(router, { context });
  expect(await preferences.preventIdleSleep()).toBe(true);
  await preferences.setPreventIdleSleep({ enabled: false });
  expect(await preferences.preventIdleSleep()).toBe(false);
  await preferences.setPreventIdleSleep({ enabled: true });
  expect(await preferences.preventIdleSleep()).toBe(true);
});
