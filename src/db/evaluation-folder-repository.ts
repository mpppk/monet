import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import { and, eq } from "drizzle-orm";
import {
  importedEvaluationCase,
  portableEvaluationCase,
  prettyEvaluationFile,
  redactPaths,
  restoreEvaluationBundlePaths,
} from "../chat/evaluation-bundle.ts";
import {
  type FolderEntry,
  type FolderKind,
  folderEntry,
  folderHash,
  folderPath,
  validateFolderEntries,
} from "../chat/evaluation-folder-format.ts";
import {
  diskFingerprint,
  evaluationDirectory,
  readEvaluationFolder,
  writeEvaluationFolder,
} from "../chat/evaluation-folder-fs.ts";
import type { Db } from "./index.ts";
import {
  evaluationCases as cases,
  environments,
  evaluators,
  evaluationFolders as folders,
  evaluationSetCases as members,
  evaluationSets as sets,
} from "./schema.ts";

type Tx = Pick<Db, "select" | "insert" | "update" | "delete">;
type Binding = typeof folders.$inferSelect;
type Baseline = Binding["baseline"];
type Mode = "import" | "export";
type Change = { path: string; action: "add" | "update" | "delete" };
type Local = FolderEntry & { dbId: string };

export class EvaluationFolderError extends ErrorFactory({
  name: "EvaluationFolderError",
  message: (f) => f.detail,
  fields: ErrorFactory.fields<{ detail: string }>(),
}) {}
const run = <T>(fn: () => T) =>
  Result.try({
    try: fn,
    catch: (cause) =>
      new EvaluationFolderError({
        detail:
          cause instanceof Error
            ? cause.message
            : "評価フォルダの操作に失敗しました。",
        cause,
      }),
  });
const binding = (tx: Tx, environmentId: string) =>
  tx
    .select()
    .from(folders)
    .where(eq(folders.environmentId, environmentId))
    .get();
const requireBinding = (tx: Tx, environmentId: string) => {
  const row = binding(tx, environmentId);
  if (!row) throw new Error("評価データフォルダを設定してください。");
  return row;
};
const environmentOf = (tx: Tx, id: string) => {
  const environment = tx
    .select()
    .from(environments)
    .where(eq(environments.id, id))
    .get();
  if (!environment) throw new Error("環境がありません。");
  return environment;
};
const environmentEntries = (tx: Tx, config: Binding) => {
  const { environmentId, baseline } = config;
  const environment = environmentOf(tx, environmentId);
  const caseRows = tx
    .select()
    .from(cases)
    .where(
      and(
        eq(cases.environmentId, environmentId),
        eq(cases.folderArchived, false),
      ),
    )
    .all();
  const setRows = tx
    .select()
    .from(sets)
    .where(
      and(
        eq(sets.environmentId, environmentId),
        eq(sets.folderArchived, false),
      ),
    )
    .all();
  const ruleRows = tx
    .select()
    .from(evaluators)
    .where(
      and(
        eq(evaluators.environmentId, environmentId),
        eq(evaluators.folderArchived, false),
      ),
    )
    .all();
  const files = new Map<string, Local>();
  const keyFor = (kind: FolderKind, id: string) => {
    const existing = Object.entries(baseline).find(
      ([path, row]) => path.startsWith(`${kind}/`) && row.dbId === id,
    );
    return existing ? existing[0].slice(kind.length + 1, -5) : id;
  };
  const paths = [
    ...environment.directories,
    ...caseRows.map((row) => row.snapshot.context.cwd),
  ];
  const add = (kind: FolderKind, id: string, value: unknown) => {
    const path = folderPath(kind, keyFor(kind, id));
    if (files.has(path)) throw new Error("評価ファイルのIDが重複しています。");
    files.set(path, {
      ...folderEntry(path, prettyEvaluationFile(value)),
      dbId: id,
    });
  };
  for (const row of caseRows)
    add("cases", row.id, {
      schemaVersion: 1,
      case: {
        ...portableEvaluationCase(row, paths),
        key: keyFor("cases", row.id),
      },
    });
  for (const row of ruleRows)
    add("evaluators", row.id, {
      schemaVersion: 1,
      evaluator: {
        key: keyFor("evaluators", row.id),
        config: redactPaths(row.config, paths),
      },
    });
  for (const row of setRows) {
    const links = tx
      .select()
      .from(members)
      .where(eq(members.setId, row.id))
      .orderBy(members.addedAt, members.caseId)
      .all();
    const { evaluatorIds, cwd: _cwd, ...plan } = row.plan;
    const set = redactPaths(
      {
        name: row.name,
        description: row.description,
        judgeAgent: row.judgeAgent,
        judgeModel: row.judgeModel,
        defaultRepeat: row.defaultRepeat,
        plan,
      },
      paths,
    );
    add("sets", row.id, {
      schemaVersion: 1,
      key: keyFor("sets", row.id),
      set,
      cases: links.map((link) => keyFor("cases", link.caseId)),
      evaluators: (evaluatorIds ?? []).map((id) => keyFor("evaluators", id)),
    });
  }
  validateFolderEntries(files);
  return files;
};

const difference = (
  before: FolderEntry | undefined,
  after: FolderEntry | undefined,
): Change["action"] | undefined =>
  before?.hash === after?.hash
    ? undefined
    : !before
      ? "add"
      : !after
        ? "delete"
        : "update";

const plan = (tx: Tx, environmentId: string, mode: Mode) => {
  const config = requireBinding(tx, environmentId);
  const disk = readEvaluationFolder(config.directory);
  const local = environmentEntries(tx, config);
  const next = new Map<string, FolderEntry>(local);
  const changes: Change[] = [];
  const conflicts: string[] = [];
  const paths = [
    ...new Set([
      ...local.keys(),
      ...disk.keys(),
      ...Object.keys(config.baseline),
    ]),
  ].sort();
  for (const path of paths) {
    const old = config.baseline[path];
    const current = local.get(path);
    const external = disk.get(path);
    const saved = old?.hash ?? undefined;
    if (mode === "export") {
      // Do not overwrite a different disk edit (including formatting-only changes).
      if (
        current?.hash !== external?.hash &&
        (external?.hash !== saved ||
          external?.rawHash !== (old?.rawHash ?? undefined))
      ) {
        conflicts.push(path);
        continue;
      }
      const action = difference(external, current);
      if (action) changes.push({ path, action });
    } else {
      // Import changes made since the last sync; do not discard unsaved local edits.
      if (external?.hash === saved) continue;
      if (current?.hash !== saved && current?.hash !== external?.hash) {
        conflicts.push(path);
        continue;
      }
      if (external) next.set(path, external);
      else next.delete(path);
      const action = difference(current, external);
      if (action) changes.push({ path, action });
    }
  }
  if (mode === "import" && !conflicts.length) validateFolderEntries(next);
  const fingerprint = folderHash(
    JSON.stringify({
      directory: config.directory,
      mode,
      baseline: config.baseline,
      disk: diskFingerprint(disk),
      local: [...local]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([path, row]) => [path, row.hash, row.dbId]),
    }),
  );
  return { config, disk, local, next, changes, conflicts, fingerprint };
};

const applyImport = (tx: Tx, p: ReturnType<typeof plan>) => {
  const environment = environmentOf(tx, p.config.environmentId);
  const environmentId = environment.id;
  const cwd = environment.directories[0] ?? p.config.directory;
  const ids = new Map<string, string>();
  for (const [path, entry] of p.next) {
    const existing = p.local.get(path)?.dbId ?? p.config.baseline[path]?.dbId;
    const found =
      entry.kind === "sets"
        ? tx
            .select()
            .from(sets)
            .where(eq(sets.id, existing ?? entry.key))
            .get()
        : entry.kind === "cases"
          ? tx
              .select()
              .from(cases)
              .where(eq(cases.id, existing ?? entry.key))
              .get()
          : tx
              .select()
              .from(evaluators)
              .where(eq(evaluators.id, existing ?? entry.key))
              .get();
    ids.set(
      path,
      found && found.environmentId !== environmentId
        ? crypto.randomUUID()
        : (existing ?? entry.key),
    );
  }
  const idFor = (path: string) => {
    const id = ids.get(path);
    if (!id) throw new Error("評価セットの参照先がありません。");
    return id;
  };
  const now = Date.now();
  // Restore cases and evaluators before sets so reference foreign keys stay valid.
  for (const { path, action } of p.changes) {
    const file = p.next.get(path);
    const current = p.local.get(path);
    if (action === "delete" && current) {
      if (current.kind === "cases")
        tx.update(cases)
          .set({ folderArchived: true })
          .where(eq(cases.id, current.dbId))
          .run();
      else if (current.kind === "evaluators")
        tx.update(evaluators)
          .set({ folderArchived: true })
          .where(eq(evaluators.id, current.dbId))
          .run();
      else
        tx.update(sets)
          .set({ folderArchived: true })
          .where(eq(sets.id, current.dbId))
          .run();
      continue;
    }
    if (!file || file.kind === "sets") continue;
    const id = idFor(path);
    if (file.kind === "cases") {
      const previous = tx.select().from(cases).where(eq(cases.id, id)).get();
      const source = previous?.snapshot.source;
      const context = previous?.snapshot.context;
      const content = importedEvaluationCase(
        file.data.case,
        environment.name,
        context?.cwd ?? cwd,
      );
      const snapshot = {
        ...content.snapshot,
        ...(source ? { source } : {}),
        context: {
          ...content.snapshot.context,
          ...(context ? { gitCommit: context.gitCommit } : {}),
          ...(context?.capturedAtGeneration
            ? { capturedAtGeneration: true as const }
            : {}),
        },
      };
      const values = {
        ...content,
        snapshot,
        folderArchived: false,
        updatedAt: new Date(
          Math.max(now, (previous?.updatedAt.getTime() ?? 0) + 1),
        ),
      };
      if (previous) tx.update(cases).set(values).where(eq(cases.id, id)).run();
      else
        tx.insert(cases)
          .values({ ...values, id, environmentId })
          .run();
    } else {
      const previous = tx
        .select()
        .from(evaluators)
        .where(eq(evaluators.id, id))
        .get();
      const values = {
        config: restoreEvaluationBundlePaths(file.data.evaluator.config, cwd),
        folderArchived: false,
        version: (previous?.version ?? 0) + 1,
      };
      if (previous)
        tx.update(evaluators).set(values).where(eq(evaluators.id, id)).run();
      else
        tx.insert(evaluators)
          .values({ ...values, id, environmentId })
          .run();
    }
  }
  for (const { path, action } of p.changes) {
    const file = p.next.get(path);
    if (action === "delete" || !file || file.kind !== "sets") continue;
    const id = idFor(path);
    const previous = tx.select().from(sets).where(eq(sets.id, id)).get();
    const { plan, ...settings } = restoreEvaluationBundlePaths(
      file.data.set,
      cwd,
    );
    const values = {
      ...settings,
      folderArchived: false,
      updatedAt: new Date(
        Math.max(now, (previous?.updatedAt.getTime() ?? 0) + 1),
      ),
      plan: {
        ...plan,
        ...(previous?.plan.cwd ? { cwd: previous.plan.cwd } : {}),
        evaluatorIds: file.data.evaluators.map((key) =>
          idFor(folderPath("evaluators", key)),
        ),
      },
    };
    if (previous) tx.update(sets).set(values).where(eq(sets.id, id)).run();
    else
      tx.insert(sets)
        .values({ ...values, id, environmentId, createdAt: new Date(now) })
        .run();
    tx.delete(members).where(eq(members.setId, id)).run();
    if (file.data.cases.length)
      tx.insert(members)
        .values(
          file.data.cases.map((key, index) => ({
            setId: id,
            caseId: idFor(folderPath("cases", key)),
            addedAt: new Date(now + index),
          })),
        )
        .run();
  }
  // Retain the IDs of removed files so a later restore points to the same history.
  const baseline: Baseline = {};
  for (const [path, entry] of Object.entries(p.config.baseline))
    baseline[path] = { ...entry, hash: null, rawHash: null };
  for (const [path, entry] of p.disk)
    baseline[path] = {
      hash: entry.hash,
      rawHash: entry.rawHash,
      dbId: ids.get(path) ?? p.config.baseline[path]?.dbId ?? idFor(path),
    };
  return baseline;
};

const exportBaseline = (p: ReturnType<typeof plan>): Baseline => {
  const baseline: Baseline = {};
  for (const [path, entry] of Object.entries(p.config.baseline))
    baseline[path] = { ...entry, hash: null, rawHash: null };
  for (const [path, entry] of p.local)
    baseline[path] = {
      hash: entry.hash,
      rawHash:
        p.disk.get(path)?.hash === entry.hash
          ? (p.disk.get(path)?.rawHash ?? entry.rawHash)
          : entry.rawHash,
      dbId: entry.dbId,
    };
  return baseline;
};

export const createEvaluationFolderRepository = (db: Db) => ({
  get: (environmentId: string) =>
    run(() => binding(db, environmentId)?.directory ?? null),
  configure: (environmentId: string, directory: string | null) =>
    run(() =>
      db.transaction((tx) => {
        environmentOf(tx, environmentId);
        if (directory === null) {
          tx.delete(folders)
            .where(eq(folders.environmentId, environmentId))
            .run();
          return null;
        }
        evaluationDirectory(directory);
        const used = tx
          .select()
          .from(folders)
          .where(eq(folders.directory, directory))
          .get();
        if (used && used.environmentId !== environmentId)
          throw new Error("別の環境がこの評価フォルダを使用しています。");
        const old = binding(tx, environmentId);
        const baseline =
          old?.directory === directory
            ? old.baseline
            : Object.fromEntries(
                Object.entries(old?.baseline ?? {}).map(([path, row]) => [
                  path,
                  { ...row, hash: null, rawHash: null },
                ]),
              );
        tx.insert(folders)
          .values({ environmentId, directory, baseline })
          .onConflictDoUpdate({
            target: folders.environmentId,
            set: { directory, baseline },
          })
          .run();
        return directory;
      }),
    ),
  preview: (environmentId: string, mode: Mode) =>
    run(() =>
      db.transaction((tx) => {
        const { changes, conflicts, fingerprint } = plan(
          tx,
          environmentId,
          mode,
        );
        return { changes, conflicts, fingerprint };
      }),
    ),
  apply: (environmentId: string, mode: Mode, fingerprint: string) =>
    run(() => {
      if (mode === "import") {
        return db.transaction((tx) => {
          const p = plan(tx, environmentId, mode);
          if (p.fingerprint !== fingerprint || p.conflicts.length)
            throw new Error(
              "評価フォルダの内容が変更されました。差分を確認し直してください。",
            );
          const baseline = applyImport(tx, p);
          if (
            diskFingerprint(readEvaluationFolder(p.config.directory)) !==
            diskFingerprint(p.disk)
          )
            throw new Error("評価ファイルが変更されました。");
          tx.update(folders)
            .set({ baseline })
            .where(eq(folders.environmentId, environmentId))
            .run();
          return p.changes;
        });
      }
      // Filesystem rollback encloses the database commit, not merely the transaction body.
      const p = db.transaction((tx) => plan(tx, environmentId, mode));
      if (p.fingerprint !== fingerprint || p.conflicts.length)
        throw new Error(
          "評価フォルダの内容が変更されました。差分を確認し直してください。",
        );
      const baseline = exportBaseline(p);
      writeEvaluationFolder(p.config.directory, p.disk, p.local, () => {
        db.transaction((tx) => {
          const latest = requireBinding(tx, environmentId);
          const current = environmentEntries(tx, latest);
          if (
            JSON.stringify(
              [...current]
                .map(([path, entry]) => [path, entry.hash, entry.dbId])
                .sort(),
            ) !==
              JSON.stringify(
                [...p.local]
                  .map(([path, entry]) => [path, entry.hash, entry.dbId])
                  .sort(),
              ) ||
            JSON.stringify(latest) !== JSON.stringify(p.config)
          )
            throw new Error("評価の定義が変更されました。");
          tx.update(folders)
            .set({ baseline })
            .where(eq(folders.environmentId, environmentId))
            .run();
        });
      });
      return p.changes;
    }),
});
