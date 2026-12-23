import { expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";
import { Result } from "@praha/byethrow";
import {
  type EvaluationBundle,
  evaluationBundleFromFiles,
  evaluationBundleZip,
  parseEvaluationBundleZip,
} from "../../src/chat/evaluation-bundle.ts";
import { redactEvaluationCredentials } from "../../src/chat/evaluation-redaction.ts";
import { createEvaluationCaseRepository } from "../../src/db/evaluation-case-repository.ts";
import { createEvaluationRunRepository } from "../../src/db/evaluation-run-repository.ts";
import { evaluators } from "../../src/db/schema.ts";
import { router } from "../../src/router.ts";
import { createTestContext } from "../helpers/context.ts";

const bundle: EvaluationBundle = {
  schemaVersion: 1,
  set: {
    name: "共通セット",
    description: "サンプル",
    defaultRepeat: 2,
    judgeAgent: "claude-code",
    judgeModel: "haiku",
    plan: {
      candidates: [],
      concurrency: 1,
      minRate: 80,
      collection: { enabled: true, condition: "訂正" },
    },
  },
  cases: [
    {
      key: "sample-case",
      name: "質問",
      expected: "答え",
      snapshot: {
        history: [],
        question: { role: "user", text: "質問", tools: [] },
        originalAnswer: [{ role: "assistant", text: "答え", tools: [] }],
        context: {
          agent: "claude-code",
          model: "haiku",
          task: "",
          references: [],
          tools: [],
        },
      },
    },
  ],
  evaluators: [
    {
      key: "sample-eval",
      config: {
        name: "文字列評価器",
        description: "",
        enabled: true,
        rule: { kind: "contains", text: "答え" },
      },
    },
  ],
};

test("安定したZIP、フォルダの編集、破損・余分なパス・重複・認証情報を拒否する", () => {
  const zip = evaluationBundleZip(bundle);
  expect(evaluationBundleZip(bundle)).toEqual(zip);
  expect(parseEvaluationBundleZip(zip)).toEqual(bundle);
  const broken = zip.slice();
  broken[55] = (broken[55] ?? 0) ^ 1;
  expect(() => parseEvaluationBundleZip(broken)).toThrow();
  expect(() => parseEvaluationBundleZip(zip.slice(0, -1))).toThrow();
  const files = new Map([
    [
      "evaluation-set.json",
      JSON.stringify({
        schemaVersion: 1,
        set: bundle.set,
        cases: ["sample-case"],
        evaluators: ["sample-eval"],
      }),
    ],
    [
      "cases/sample-case.json",
      JSON.stringify({ ...bundle.cases[0], expected: "新しい期待値" }),
    ],
    ["evaluators/sample-eval.json", JSON.stringify(bundle.evaluators[0])],
  ]);
  expect(evaluationBundleFromFiles(files).cases[0]?.expected).toBe(
    "新しい期待値",
  );
  expect(() =>
    evaluationBundleFromFiles(new Map([...files, ["../unsafe.json", "{}"]])),
  ).toThrow();
  expect(() =>
    evaluationBundleFromFiles(
      new Map([...files].filter(([key]) => key !== "cases/sample-case.json")),
    ),
  ).toThrow();
  expect(() =>
    evaluationBundleZip({
      ...bundle,
      cases: [...bundle.cases, ...bundle.cases],
    }),
  ).toThrow();
  const secret = "ghp_" + "a".repeat(36);
  expect(() =>
    evaluationBundleZip({
      ...bundle,
      set: { ...bundle.set, description: secret },
    }),
  ).toThrow();
  const privateKey = [
    "-----BEGIN PRIVATE KEY-----",
    "synthetic-key",
    "-----END PRIVATE KEY-----",
  ].join("\n");
  const unsafe = { ...bundle, set: { ...bundle.set, description: privateKey } };
  expect(() => evaluationBundleZip(unsafe)).toThrow();
  expect(() =>
    evaluationBundleZip(redactEvaluationCredentials(unsafe).content),
  ).not.toThrow();
});

test("評価セットを別環境に読み込む際に元リンクとパスを除去し、別IDと新しい評価器を割り当てる", async () => {
  const { db, context, sqlite } = createTestContext();
  try {
    const repository = createEvaluationCaseRepository(db);
    const runs = createEvaluationRunRepository(db);
    context.evaluationCases = {
      repository,
      runs: undefined,
    };
    const api = createRouterClient(router, { context });
    const source = Result.unwrap(
      context.environments.createEnvironment({
        name: "元環境",
        directories: ["/old/private/workspace"],
      }),
    );
    const target = Result.unwrap(
      context.environments.createEnvironment({
        name: "先環境",
        directories: ["/tmp/target-workspace"],
      }),
    );
    const rule = bundle.evaluators[0];
    const item = bundle.cases[0];
    if (!rule || !item) throw new Error("fixture");
    db.insert(evaluators)
      .values({
        id: "original-eval",
        environmentId: source.id,
        version: 3,
        config: rule.config,
      })
      .run();
    const row = Result.unwrap(
      repository.create(source.id, {
        name: item.name,
        expected: item.expected,
        snapshot: {
          ...item.snapshot,
          source: { chatId: "original-chat", answerId: "original-answer" },
          question: {
            ...item.snapshot.question,
            text: "/old/private/workspace/README.md",
          },
          context: {
            ...item.snapshot.context,
            environment: "元環境",
            cwd: "/old/private/workspace",
            gitCommit: "oldcommit",
            capturedAtGeneration: true,
          },
        },
      }),
    );
    const set = await api.evaluationSets.create({
      environmentId: source.id,
      settings: {
        ...bundle.set,
        plan: { ...bundle.set.plan, evaluatorIds: ["original-eval"] },
      },
    });
    await api.evaluationSets.addCases({ id: set.id, caseIds: [row.id] });
    await expect(
      api.evaluationSets.exportBundle({ id: set.id, environmentId: target.id }),
    ).rejects.toThrow();
    const exported = await api.evaluationSets.exportBundle({
      id: set.id,
      environmentId: source.id,
    });
    expect(JSON.stringify(exported)).not.toMatch(
      /original-chat|original-answer|oldcommit|\/old\/private\/workspace|元環境/,
    );
    const parsed = parseEvaluationBundleZip(evaluationBundleZip(exported));
    expect(parsed.cases[0]?.snapshot.question.text).toBe(
      "{{MONET_EVALUATION_WORKSPACE}}/README.md",
    );
    const imported = await api.evaluationSets.importBundle({
      environmentId: target.id,
      name: set.name,
      bundle: parsed,
    });
    const copy = Result.unwrap(repository.sets.get(imported.id));
    expect(copy?.id).not.toBe(set.id);
    expect(copy?.entries[0]?.id).not.toBe(row.id);
    expect(copy?.entries[0]?.snapshot).toMatchObject({
      question: { text: "/tmp/target-workspace/README.md" },
      context: {
        cwd: "/tmp/target-workspace",
        environment: "先環境",
        gitCommit: null,
      },
    });
    expect(copy?.entries[0]?.snapshot.source).toBeUndefined();
    expect(copy?.plan.collection).toEqual({
      enabled: false,
      condition: "訂正",
    });
    expect(copy?.plan.evaluatorIds?.[0]).not.toBe("original-eval");
    const targetRules = Result.unwrap(runs.evaluators(target.id));
    expect(targetRules).toHaveLength(1);
    expect(targetRules[0]?.config).toEqual(rule.config);
    await expect(
      api.evaluationSets.importBundle({
        environmentId: target.id,
        name: set.name,
        bundle: parsed,
      }),
    ).rejects.toThrow();
    expect(Result.unwrap(repository.list(target.id))).toHaveLength(1);
    expect(Result.unwrap(runs.evaluators(target.id))).toHaveLength(1);
    expect(Result.unwrap(repository.sets.get(set.id))?.entries[0]?.id).toBe(
      row.id,
    );
  } finally {
    sqlite.close();
  }
});
