import { expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";
import { Result } from "@praha/byethrow";
import { generateText } from "ai";
import type { EvaluationSnapshot } from "../../src/chat/evaluation-cases.ts";
import { createEvaluationRuns } from "../../src/chat/evaluation-runs.ts";
import {
  EVALUATION_RESPONSE_TIMEOUT_MS,
  withEvaluationTimeout,
} from "../../src/chat/evaluation-timeout.ts";
import { createEvaluationCaseRepository } from "../../src/db/evaluation-case-repository.ts";
import { createEvaluationRunRepository } from "../../src/db/evaluation-run-repository.ts";
import { createClaudeCode } from "../../src/provider/index.ts";
import { router } from "../../src/router.ts";
import { createTestContext } from "../helpers/context.ts";
import { waitFor } from "../helpers/wait-for.ts";
import { createFakeQuery, loadFixture } from "../provider/fake-query.ts";

const partial = {
  text: "途中までの答え",
  toolCalls: [{ name: "Read", input: { file_path: "example.txt" } }],
  turns: 1,
  usage: null,
};
const snapshot: EvaluationSnapshot = {
  history: [],
  question: { role: "user", text: "質問", tools: [] },
  originalAnswer: [],
  context: {
    environment: "検証",
    agent: "claude-code",
    model: "haiku",
    task: "",
    references: [],
    tools: [],
    cwd: ".",
    gitCommit: null,
  },
};

test("評価の上限は300秒、正常終了・通常の失敗はそのまま", async () => {
  expect(EVALUATION_RESPONSE_TIMEOUT_MS).toBe(300_000);
  const cause = new Error("生成できない");
  expect(await withEvaluationTimeout(async () => partial, 1000)).toBe(partial);
  await expect(
    withEvaluationTimeout(async () => {
      throw cause;
    }, 1000),
  ).rejects.toBe(cause);
});

test("Claude Code が中断時も正常終了を返す場合に部分回答を保持する", async () => {
  const { query } = createFakeQuery(await loadFixture("abort"));
  const model = createClaudeCode({
    query: (args) =>
      (async function* () {
        for await (const message of query(args)) {
          yield message;
          if (
            message.type === "stream_event" &&
            message.event.type === "content_block_delta"
          ) {
            await Bun.sleep(650);
          }
        }
      })(),
  })("haiku");
  await expect(
    withEvaluationTimeout(async (abortSignal) => {
      const result = await generateText({
        model,
        prompt: "hi",
        abortSignal,
        maxRetries: 0,
      });
      return { ...partial, text: result.text };
    }, 500),
  ).rejects.toMatchObject({
    name: "EvaluationTimeoutError",
    generation: { text: expect.stringMatching(/.+/) },
  });
});

test("時間切れを採点せずエラー・部分回答を記録し、不合格・エラーのみで再実行する", async () => {
  const { db, context, sqlite } = createTestContext();
  try {
    const repository = createEvaluationCaseRepository(db);
    const judges: string[] = [];
    const seen = new Set<string>();
    let followups = 0;
    const runs = createEvaluationRuns({
      repository: createEvaluationRunRepository(db),
      generate: (entry) =>
        withEvaluationTimeout(async () => {
          if (entry.name !== "正常" && !seen.has(entry.id)) {
            seen.add(entry.id);
            await Bun.sleep(30);
            if (entry.name === "例外") throw new Error("中断例外");
            return partial;
          }
          return { ...partial, text: "完成", sessionId: "session" };
        }, 10),
      judge: async (prompt) => {
        judges.push(JSON.parse(prompt).answer);
        return JSON.stringify({ passed: true, reason: "完成" });
      },
      followup: async () => {
        const result = await withEvaluationTimeout(async () => {
          if (++followups === 1) {
            await Bun.sleep(30);
            return partial;
          }
          return { ...partial, text: "追加質問の答え" };
        }, 10);
        return result.text;
      },
    });
    context.evaluationCases = {
      repository,
      runs,
      generateEntities: async () => "",
    };
    const api = createRouterClient(router, { context });
    const [complete, timedOut, aborted] = ["正常", "途中", "例外"].map((name) =>
      Result.unwrap(
        repository.create(null, { name, expected: "完成", snapshot }),
      ),
    );
    if (!complete || !timedOut || !aborted) throw new Error("missing cases");
    const { id } = await api.evaluationSets.create({
      environmentId: null,
      settings: { name: "検証", defaultRepeat: 1 },
    });
    await api.evaluationSets.addCases({
      id,
      caseIds: [complete.id, timedOut.id, aborted.id],
    });
    const list = () => Result.unwrap(runs.batches(null));
    expect((await api.evaluationSets.run({ id })).started).toBe(3);
    await waitFor(() => list()[0]?.status === "done");
    const first = await api.evaluationBatches.get({ id: list()[0]?.id ?? "" });
    const trial = (caseId: string) =>
      first.runs.find((run) => run.caseId === caseId)?.trials[0];
    const timeoutTrial = trial(timedOut.id);
    const abortedTrial = trial(aborted.id);
    const successTrial = trial(complete.id);
    expect(judges).toEqual(["完成"]);
    expect(successTrial?.score?.passed).toBe(true);
    expect(timeoutTrial?.attempt).toMatchObject({
      answer: partial.text,
      toolCalls: partial.toolCalls,
      error: "時間内に回答が終わりませんでした（上限 0.01 秒）。",
    });
    expect(timeoutTrial?.score).toBeNull();
    expect(abortedTrial?.attempt).toMatchObject({
      answer: "",
      error: "時間内に回答が終わりませんでした（上限 0.01 秒）。",
    });
    expect(abortedTrial?.score).toBeNull();
    if (!successTrial) throw new Error("missing completed trial");
    const ask = {
      caseId: complete.id,
      attemptId: successTrial.attempt.id,
      question: "理由は？",
    };
    await expect(api.evaluationCases.ask(ask)).rejects.toThrow(
      "時間内に回答が終わりませんでした",
    );
    expect(await api.evaluationCases.ask(ask)).toEqual([
      { question: ask.question, answer: "追加質問の答え" },
    ]);
    expect((await api.evaluationSets.failed({ id })).sort()).toEqual(
      [timedOut.id, aborted.id].sort(),
    );
    expect(
      (await api.evaluationSets.run({ id, failedOnly: true })).started,
    ).toBe(2);
    await waitFor(
      () => list()[0]?.id !== first.id && list()[0]?.status === "done",
    );
    expect(judges).toEqual(["完成", "完成", "完成"]);
    expect(await api.evaluationSets.failed({ id })).toEqual([]);
  } finally {
    sqlite.close();
  }
});
