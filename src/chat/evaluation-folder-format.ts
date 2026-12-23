import { createHash } from "node:crypto";
import { z } from "zod";
import {
  caseSchema,
  evaluationFileId,
  evaluatorSchema,
  MAX_EVALUATION_BUNDLE_BYTES,
  prettyEvaluationFile,
  setSchema,
} from "./evaluation-bundle.ts";
import { hasEvaluationCredentials } from "./evaluation-redaction.ts";

export const folderSetSchema = z.strictObject({
  schemaVersion: z.literal(1),
  key: evaluationFileId,
  set: setSchema,
  cases: z.array(evaluationFileId).max(1000),
  evaluators: z.array(evaluationFileId).max(1000),
});
export const folderCaseSchema = z.strictObject({
  schemaVersion: z.literal(1),
  case: caseSchema,
});
export const folderEvaluatorSchema = z.strictObject({
  schemaVersion: z.literal(1),
  evaluator: evaluatorSchema,
});
export const folderSchemas = {
  sets: folderSetSchema,
  cases: folderCaseSchema,
  evaluators: folderEvaluatorSchema,
};
export type FolderKind = keyof typeof folderSchemas;
export type FolderValue =
  | { kind: "sets"; data: z.infer<typeof folderSetSchema> }
  | { kind: "cases"; data: z.infer<typeof folderCaseSchema> }
  | { kind: "evaluators"; data: z.infer<typeof folderEvaluatorSchema> };
export type FolderEntry = FolderValue & {
  path: string;
  key: string;
  hash: string;
  text: string;
  rawHash: string;
};
export const folderHash = (s: string) =>
  createHash("sha256").update(s).digest("hex");
export const folderPath = (kind: FolderKind, key: string) => {
  evaluationFileId.parse(key);
  return `${kind}/${key}.json`;
};
export const folderPathParts = (path: string) => {
  const match = /^(sets|cases|evaluators)\/([a-zA-Z0-9_-]{1,80})\.json$/u.exec(
    path,
  );
  if (!match) throw new Error("評価ファイル名が不正です。");
  return { kind: match[1] as FolderKind, key: match[2] as string };
};
export function folderEntry(path: string, raw: string): FolderEntry {
  const { kind, key } = folderPathParts(path);
  let input: unknown;
  try {
    input = JSON.parse(raw);
  } catch {
    throw new Error("評価ファイルが正しい JSON ではありません。");
  }
  const value: FolderValue =
    kind === "sets"
      ? { kind, data: folderSetSchema.parse(input) }
      : kind === "cases"
        ? { kind, data: folderCaseSchema.parse(input) }
        : { kind, data: folderEvaluatorSchema.parse(input) };
  const actual =
    value.kind === "sets"
      ? value.data.key
      : value.kind === "cases"
        ? value.data.case.key
        : value.data.evaluator.key;
  if (actual !== key || hasEvaluationCredentials(value.data))
    throw new Error("評価ファイルの識別子または認証情報を確認してください。");
  const text = prettyEvaluationFile(value.data);
  return {
    ...value,
    path,
    key,
    text,
    hash: folderHash(text),
    rawHash: folderHash(raw),
  };
}
export const validateFolderEntries = (
  files: ReadonlyMap<string, FolderEntry>,
) => {
  if (
    files.size > 1200 ||
    [...files.values()].reduce(
      (sum, file) => sum + Buffer.byteLength(file.text),
      0,
    ) > MAX_EVALUATION_BUNDLE_BYTES
  )
    throw new Error("評価フォルダのファイル数・サイズの上限を超えています。");
  for (const file of files.values()) {
    if (file.kind !== "sets") continue;
    for (const [kind, keys] of [
      ["cases", file.data.cases],
      ["evaluators", file.data.evaluators],
    ] as const) {
      if (
        new Set(keys).size !== keys.length ||
        keys.some((key) => !files.has(folderPath(kind, key)))
      )
        throw new Error("評価セットの参照が重複または欠損しています。");
    }
  }
};
