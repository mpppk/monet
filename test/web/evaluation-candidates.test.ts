import { expect, test } from "bun:test";
import { candidateResults } from "../../src/web/lib/evaluation-candidates.ts";

test("全回合格と合格率下限で最安候補が変わる。費用不明は対象外", () => {
  const candidates = ["small", "large", "unknown"].map((model) => ({
    agent: "claude-code" as const,
    model,
    effort: "default" as const,
  }));
  const runs = ["a", "b"].map((caseId) => ({
    caseId,
    trials: [1, 1, 3, 3, null, null].map((costUsd, position) => ({
      attempt: {
        position,
        durationMs: 100 + position * 10,
        usage: {
          inputTokens: 100,
          outputTokens: 10,
          cacheReadTokens: 0,
          cacheCreationTokens: 0,
          costUsd,
        },
      },
      score: { passed: caseId !== "a" || position !== 0 },
    })),
  }));
  const strict = candidateResults(runs, candidates, 2, null);
  expect(strict.map((c) => c.best)).toEqual([false, true, false]);
  expect(strict[0]).toMatchObject({
    rate: 0.75,
    passK: 0.5,
    cost: 4,
    average: 105,
  });
  expect(strict[2]).toMatchObject({ tokens: 440, cost: null });
  expect(candidateResults(runs, candidates, 2, 75).map((c) => c.best)).toEqual([
    true,
    false,
    false,
  ]);
  expect(candidateResults(runs, candidates, 3, 0).every((c) => !c.best)).toBe(
    true,
  );
});
