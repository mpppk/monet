import { z } from "zod";
import { readStoredZip, writeStoredZip } from "../archive/stored-zip.ts";
import type { EvaluationCaseRow, EvaluationSetRow } from "../db/schema.ts";
import type { EvaluationContent } from "./evaluation-cases.ts";
import {
  toolMatchFields,
  toolMatchMode,
  toolRequirements,
} from "./evaluation-input.ts";
import {
  type EvaluationJson,
  hasEvaluationCredentials,
} from "./evaluation-redaction.ts";
import { type Evaluator, evaluatorConfig } from "./evaluator-config.ts";

export const MAX_EVALUATION_BUNDLE_BYTES = 16 * 1024 * 1024;
const maxCases = 200;
const maxEvaluators = 30;
const maxCaseCharacters = 100_000;
export const evaluationFileId = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/u);
const agent = z.enum(["claude-code", "codex", "copilot"]);
const model = z.string().min(1).max(200);
const text = z.string().max(maxCaseCharacters);
const tool = z
  .strictObject({
    toolName: z.string().min(1).max(200),
    input: z.json().optional(),
    output: z.json().optional(),
    errorText: text.optional(),
    match: toolMatchMode.optional(),
    matchFields: toolMatchFields.optional(),
  })
  .superRefine((value, ctx) => {
    if (
      value.match === "fields" &&
      (!value.matchFields?.length || value.input === undefined)
    )
      ctx.addIssue({
        code: "custom",
        message: "照合する入力と項目を指定してください。",
      });
  });
const message = z.strictObject({
  role: z.enum(["user", "assistant"]),
  text,
  tools: z.array(tool).max(1000),
});
const portableSnapshot = z.strictObject({
  requiredTools: toolRequirements.optional(),
  manual: z.boolean().optional(),
  history: z.array(message).max(1000),
  question: message.refine((m) => m.role === "user"),
  originalAnswer: z.array(message).max(1000),
  context: z.strictObject({
    agent,
    model,
    task: text,
    references: z.array(text).max(1000),
    referenceExcerpts: z.array(text).max(1000).optional(),
    tools: z.array(z.string().min(1).max(200)).max(1000),
    toolDefinitions: z
      .array(
        z.strictObject({
          name: z.string().min(1).max(200),
          description: text.optional(),
          inputSchema: z.record(z.string(), z.json()).optional(),
        }),
      )
      .max(1000)
      .optional(),
  }),
});
export const caseSchema = z
  .strictObject({
    key: evaluationFileId,
    name: z.string().trim().min(1).max(200),
    expected: z
      .string()
      .min(1)
      .max(20_000)
      .refine((v) => v.trim().length > 0),
    snapshot: portableSnapshot,
  })
  .refine(
    (value) => [...JSON.stringify(value)].length <= maxCaseCharacters,
    "評価ケースは10万文字以内にしてください。",
  );
export const evaluatorSchema = z.strictObject({
  key: evaluationFileId,
  config: evaluatorConfig,
});
export const setSchema = z.strictObject({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(5000),
  judgeAgent: agent,
  judgeModel: model,
  defaultRepeat: z.number().int().min(1).max(10),
  plan: z.strictObject({
    collection: z
      .strictObject({ enabled: z.boolean(), condition: z.string().max(1000) })
      .optional(),
    candidates: z
      .array(
        z.strictObject({
          agent,
          model,
          effort: z.enum(["default", "low", "medium", "high", "xhigh"]),
        }),
      )
      .max(12)
      .refine(
        (items) =>
          new Set(items.map((c) => JSON.stringify(c))).size === items.length,
      ),
    minRate: z.number().min(0).max(100).nullable(),
    concurrency: z.number().int().min(1).max(10),
  }),
});
export const evaluationBundleSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    set: setSchema,
    cases: z.array(caseSchema).max(maxCases),
    evaluators: z.array(evaluatorSchema).max(maxEvaluators),
  })
  .superRefine((bundle, ctx) => {
    if (
      new Set(bundle.cases.map((c) => c.key)).size !== bundle.cases.length ||
      new Set(bundle.evaluators.map((e) => e.key)).size !==
        bundle.evaluators.length
    )
      ctx.addIssue({
        code: "custom",
        message: "重複した評価ケース・評価器があります。",
      });
    const serialized = JSON.stringify(bundle);
    if (
      new TextEncoder().encode(serialized).length > MAX_EVALUATION_BUNDLE_BYTES
    )
      ctx.addIssue({
        code: "custom",
        message: "評価セットのサイズ上限を超えています。",
      });
    // 伏せ漏れの全検出は不可能だが、既知の認証情報形式は書き出し/取り込みとも拒否する。
    if (hasEvaluationCredentials(bundle))
      ctx.addIssue({
        code: "custom",
        message: "認証情報らしい文字列が残っています。伏せ直してください。",
      });
  });
export type EvaluationBundle = z.infer<typeof evaluationBundleSchema>;
const workspacePlaceholder = "{{MONET_EVALUATION_WORKSPACE}}";
const replaceTree = <T>(value: T, from: string, to: string): T => {
  const visit = (item: EvaluationJson): EvaluationJson => {
    if (typeof item === "string") return item.replaceAll(from, to);
    if (Array.isArray(item)) return item.map(visit);
    if (item === null || typeof item !== "object") return item;
    const entries = Object.entries(item).map(
      ([key, child]) => [key.replaceAll(from, to), visit(child)] as const,
    );
    if (new Set(entries.map(([key]) => key)).size !== entries.length)
      throw new Error("パスの置き換えで項目名が重複します。");
    return Object.fromEntries(entries);
  };
  return visit(value as EvaluationJson) as T;
};
export const redactPaths = <T>(value: T, directories: readonly string[]) =>
  [...new Set(directories)]
    .filter((path) => path.length > 1 && /^(?:\/|[A-Za-z]:[\\/])/u.test(path))
    .sort((a, b) => b.length - a.length)
    .reduce(
      (item, path) => replaceTree(item, path, workspacePlaceholder),
      value,
    );
export const restoreEvaluationBundlePaths = <T>(value: T, cwd: string) =>
  replaceTree(value, workspacePlaceholder, cwd);

export const portableEvaluationCase = (
  { id: key, name, expected, snapshot }: EvaluationCaseRow,
  paths: readonly string[],
) => {
  const { source: _source, context, ...messages } = snapshot;
  const {
    cwd: _cwd,
    environment: _environment,
    gitCommit: _commit,
    capturedAtGeneration: _captured,
    ...portable
  } = context;
  return caseSchema.parse({
    ...redactPaths(
      { key, name, expected, snapshot: { ...messages, context: portable } },
      paths,
    ),
    key,
  });
};

export const portableEvaluationBundle = (
  set: EvaluationSetRow,
  cases: readonly EvaluationCaseRow[],
  evaluators: readonly Evaluator[],
  directories: readonly string[] = [],
): EvaluationBundle => {
  const { collection, evaluatorIds, cwd: _cwd, ...plan } = set.plan;
  const byId = new Map(evaluators.map((e) => [e.id, e]));
  const picked = [...new Set(evaluatorIds ?? [])].map((key) => {
    const e = byId.get(key);
    if (!e)
      throw new Error(
        "参照する評価器が見つかりません。セットを確認してください。",
      );
    return { key: e.id, config: e.config };
  });
  const paths = [
    ...directories,
    ...cases.map(({ snapshot }) => snapshot.context.cwd),
  ];
  return evaluationBundleSchema.parse({
    schemaVersion: 1,
    set: redactPaths(
      {
        name: set.name,
        description: set.description,
        judgeAgent: set.judgeAgent,
        judgeModel: set.judgeModel,
        defaultRepeat: set.defaultRepeat,
        plan: { ...plan, ...(collection ? { collection } : {}) },
      },
      paths,
    ),
    cases: cases.map((entry) => portableEvaluationCase(entry, paths)),
    evaluators: picked.map(({ key, config }) => ({
      key,
      config: redactPaths(config, paths),
    })),
  });
};

export const importedEvaluationCase = (
  item: EvaluationBundle["cases"][number],
  environment: string,
  cwd: string,
): EvaluationContent => {
  const { key: _key, ...content } = item;
  const restored = restoreEvaluationBundlePaths(content, cwd);
  return {
    ...restored,
    snapshot: {
      ...restored.snapshot,
      context: {
        ...restored.snapshot.context,
        cwd,
        environment,
        gitCommit: null,
      },
    },
  };
};
const limits = {
  maxBytes: MAX_EVALUATION_BUNDLE_BYTES,
  maxEntries: maxCases + maxEvaluators + 1,
  validName: (name: string) =>
    /^(?:evaluation-set\.json|(?:cases|evaluators)\/[a-zA-Z0-9_-]{1,80}\.json)$/u.test(
      name,
    ),
};
const manifestSchema = z.strictObject({
  schemaVersion: z.literal(1),
  set: setSchema,
  cases: z.array(evaluationFileId).max(maxCases),
  evaluators: z.array(evaluationFileId).max(maxEvaluators),
});
const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => [key, canonical(item)]),
  );
};
export const prettyEvaluationFile = (value: unknown) =>
  `${JSON.stringify(canonical(value), null, 2)}\n`;
export const evaluationBundleZip = (bundle: EvaluationBundle) => {
  const value = evaluationBundleSchema.parse(bundle);
  return writeStoredZip(
    [
      {
        name: "evaluation-set.json",
        body: prettyEvaluationFile({
          schemaVersion: 1,
          set: value.set,
          cases: value.cases.map((c) => c.key),
          evaluators: value.evaluators.map((e) => e.key),
        }),
      },
      ...value.cases.map((entry) => ({
        name: `cases/${entry.key}.json`,
        body: prettyEvaluationFile(entry),
      })),
      ...value.evaluators.map((entry) => ({
        name: `evaluators/${entry.key}.json`,
        body: prettyEvaluationFile(entry),
      })),
    ],
    limits,
  );
};
export const evaluationBundleFromFiles = (
  files: ReadonlyMap<string, string>,
): EvaluationBundle => {
  if (
    files.size > limits.maxEntries ||
    [...files.keys()].some((key) => !limits.validName(key)) ||
    [...files.values()].reduce(
      (size, value) => size + new TextEncoder().encode(value).length,
      0,
    ) > limits.maxBytes
  )
    throw new Error("評価セットのファイル形式・サイズを確認してください。");
  const manifest = manifestSchema.parse(
    JSON.parse(files.get("evaluation-set.json") ?? ""),
  );
  if (files.size !== 1 + manifest.cases.length + manifest.evaluators.length)
    throw new Error("評価セットのファイル数と一覧が一致しません。");
  const cases = manifest.cases.map((key) => {
    const value = caseSchema.parse(
      JSON.parse(files.get(`cases/${key}.json`) ?? ""),
    );
    if (value.key !== key)
      throw new Error("評価ケースの識別子が一致しません。");
    return value;
  });
  const evaluators = manifest.evaluators.map((key) => {
    const value = evaluatorSchema.parse(
      JSON.parse(files.get(`evaluators/${key}.json`) ?? ""),
    );
    if (value.key !== key) throw new Error("評価器の識別子が一致しません。");
    return value;
  });
  return evaluationBundleSchema.parse({
    schemaVersion: 1,
    set: manifest.set,
    cases,
    evaluators,
  });
};
export const parseEvaluationBundleZip = (bytes: Uint8Array) =>
  evaluationBundleFromFiles(readStoredZip(bytes, limits));
