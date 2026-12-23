import {
  closeSync,
  constants,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { MAX_EVALUATION_BUNDLE_BYTES } from "./evaluation-bundle.ts";
import {
  type FolderEntry,
  folderEntry,
  folderHash,
  folderPathParts,
  folderSchemas,
  validateFolderEntries,
} from "./evaluation-folder-format.ts";

const missing = (cause: unknown) =>
  (cause as NodeJS.ErrnoException)?.code === "ENOENT";
const stat = (path: string) => {
  try {
    return lstatSync(path);
  } catch (cause) {
    if (missing(cause)) return undefined;
    throw cause;
  }
};
export const evaluationDirectory = (directory: string) => {
  if (
    !isAbsolute(directory) ||
    resolve(directory) !== directory ||
    !stat(directory)?.isDirectory() ||
    realpathSync(directory) !== directory
  )
    throw new Error(
      "実体の絶対ディレクトリを指定してください（シンボリックリンク不可）。",
    );
  return directory;
};
const child = (root: string, kind: string, create = false) => {
  evaluationDirectory(root);
  const dir = join(root, kind);
  let found = stat(dir);
  if (!found && create) {
    mkdirSync(dir, { mode: 0o700 });
    found = stat(dir);
  }
  if (!found) return undefined;
  if (!found.isDirectory() || realpathSync(dir) !== dir)
    throw new Error("評価フォルダ内のディレクトリが不正です。");
  return dir;
};
const read = (path: string) => {
  const before = stat(path);
  if (!before) return undefined;
  if (
    !before.isFile() ||
    realpathSync(path) !== path ||
    before.size > MAX_EVALUATION_BUNDLE_BYTES
  )
    throw new Error("通常の評価JSONファイルを指定してください。");
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const open = fstatSync(fd);
    if (
      !open.isFile() ||
      open.ino !== before.ino ||
      open.dev !== before.dev ||
      open.size > MAX_EVALUATION_BUNDLE_BYTES
    )
      throw new Error("読み取り対象が変更されました。");
    const bytes = Buffer.alloc(open.size + 1);
    let size = 0;
    while (size < bytes.length) {
      const count = readSync(fd, bytes, size, bytes.length - size, size);
      if (!count) break;
      size += count;
    }
    if (size !== open.size || fstatSync(fd).size !== open.size)
      throw new Error("評価ファイルのサイズが変更されました。");
    return new TextDecoder("utf-8", { fatal: true }).decode(
      bytes.subarray(0, size),
    );
  } finally {
    closeSync(fd);
  }
};
export type DiskEntry = FolderEntry & { raw: string };
export const readEvaluationFolder = (directory: string) => {
  evaluationDirectory(directory);
  const files = new Map<string, DiskEntry>();
  let bytes = 0;
  for (const kind of Object.keys(folderSchemas)) {
    const dir = child(directory, kind);
    if (!dir) continue;
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      if (stat(path)?.isSymbolicLink())
        throw new Error("評価フォルダのシンボリックリンクは使用できません。");
      if (!name.endsWith(".json")) continue;
      const relative = `${kind}/${name}`;
      const raw = read(path);
      if (raw === undefined) throw new Error("評価ファイルが変更されました。");
      bytes += Buffer.byteLength(raw);
      if (files.size >= 1200 || bytes > MAX_EVALUATION_BUNDLE_BYTES)
        throw new Error(
          "評価フォルダのファイル数・サイズの上限を超えています。",
        );
      files.set(relative, { ...folderEntry(relative, raw), raw });
    }
  }
  validateFolderEntries(files);
  return files;
};
export const diskFingerprint = (files: ReadonlyMap<string, DiskEntry>) =>
  folderHash(
    JSON.stringify(
      [...files]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([path, { rawHash }]) => [path, rawHash]),
    ),
  );

/** Write only changed files. Stage every new body before modifying targets; roll back on ordinary filesystem errors. */
export const writeEvaluationFolder = (
  directory: string,
  before: ReadonlyMap<string, DiskEntry>,
  after: ReadonlyMap<string, FolderEntry>,
  commit: () => void,
) => {
  validateFolderEntries(after);
  if (
    diskFingerprint(readEvaluationFolder(directory)) !== diskFingerprint(before)
  )
    throw new Error("評価フォルダが変更されました。読み込み直してください。");
  const paths = [...new Set([...before.keys(), ...after.keys()])].sort();
  const staged: {
    relative: string;
    target: string;
    temp?: string;
    backup?: string;
    old?: DiskEntry;
    next?: FolderEntry;
    applied: boolean;
  }[] = [];
  let failed = false;
  try {
    for (const relative of paths) {
      const old = before.get(relative),
        next = after.get(relative);
      if (old?.hash === next?.hash) continue;
      const { kind, key } = folderPathParts(relative);
      const dir = child(directory, kind, true);
      if (!dir) throw new Error("評価フォルダを作成できません。");
      const target = join(dir, `${key}.json`);
      const entry: (typeof staged)[number] = {
        relative,
        target,
        ...(old ? { old } : {}),
        ...(next ? { next } : {}),
        applied: false,
      };
      staged.push(entry);
      if (old) {
        entry.backup = join(dir, `.monet-${crypto.randomUUID()}.tmp`);
        writeFileSync(entry.backup, old.raw, { flag: "wx", mode: 0o600 });
      }
      if (next) {
        entry.temp = join(dir, `.monet-${crypto.randomUUID()}.tmp`);
        writeFileSync(entry.temp, next.text, { flag: "wx", mode: 0o600 });
      }
    }
    for (const entry of staged) {
      child(directory, folderPathParts(entry.relative).kind);
      const current = read(entry.target);
      if (
        (current === undefined ? undefined : folderHash(current)) !==
        entry.old?.rawHash
      )
        throw new Error("評価フォルダが変更されました。");
      if (entry.temp) {
        if (entry.old) renameSync(entry.temp, entry.target);
        else linkSync(entry.temp, entry.target);
      } else unlinkSync(entry.target);
      entry.applied = true;
    }
    commit();
  } catch (cause) {
    failed = true;
    for (const entry of staged.slice().reverse()) {
      if (!entry.applied) continue;
      // Do not destroy a subsequent independent edit during rollback.
      try {
        child(directory, folderPathParts(entry.relative).kind);
        const current = read(entry.target);
        if (
          (current === undefined ? undefined : folderHash(current)) !==
          (entry.next ? folderHash(entry.next.text) : undefined)
        )
          continue;
        if (entry.backup) {
          renameSync(entry.backup, entry.target);
          delete entry.backup;
        } else unlinkSync(entry.target);
        entry.applied = false;
      } catch {
        /* A further OS error must not overwrite other files. */
      }
    }
    if (staged.some((entry) => entry.applied))
      throw new Error(
        "外部変更またはOSエラーにより一部を復元できませんでした。評価フォルダ内の .monet-*.tmp を確認してください。",
        { cause },
      );
    throw cause;
  } finally {
    for (const entry of staged)
      for (const path of [entry.temp, entry.backup]) {
        if (!path || (failed && entry.applied && path === entry.backup))
          continue;
        try {
          child(directory, folderPathParts(entry.relative).kind);
          unlinkSync(path);
        } catch {
          /* already moved or unavailable */
        }
      }
  }
};
