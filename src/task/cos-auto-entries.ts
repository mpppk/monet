import { eq } from "drizzle-orm";
import * as z from "zod";
import type { Db } from "../db/index.ts";
import { appState } from "../db/schema.ts";
import { MAX_COS_LIMIT } from "./cos-limit.ts";
import { MAX_PREREQUISITES, toIds } from "./prerequisite-ids.ts";

export const AUTO_KEY_PREFIX = "cos-auto:";
const keyOf = (env: string) => AUTO_KEY_PREFIX + env;
/** 環境の設定で変える、CoS の設定。 */
export const cosSettingsSchema = z.object({
  /** 自動委任の同時実行数。手動の開始には効かない。 */
  limit: z.number().int().min(1).max(MAX_COS_LIMIT),
  /** 新しい担当に委任するとき、Git worktree を既定で使う。 */
  worktree: z.boolean(),
  /** confirm: 毎回確認する。requested: はっきり依頼した作業は、CoS が確認なしで開始する（#1254）。 */
  start: z.enum(["confirm", "requested"]),
  /** 担当の状況が変わったときに、CoS が自動で報告する（#1244）。 */
  events: z.boolean(),
  /** 1 日 1 回の報告（#1261）を、この環境でも行う。全体のオン・オフと時刻は「一般」の設定。 */
  daily: z.boolean(),
});
/** 画面から保存する値。start・daily を送らない古い画面では、今の設定を変えない。 */
export const cosSettingsInput = cosSettingsSchema.partial({
  start: true,
  daily: true,
});
export type CosSettings = z.infer<typeof cosSettingsSchema>;
export const DEFAULT_COS_SETTINGS: CosSettings = {
  limit: 1,
  worktree: false,
  start: "confirm",
  events: true,
  daily: true,
};
/** 前提タスクの一覧。1 件だけだった頃の値（文字列か null）も受け取る。 */
export const prerequisiteIds = z
  .union([
    z.string().min(1),
    z.null(),
    z.array(z.string().min(1)).max(MAX_PREREQUISITES),
  ])
  .transform(toIds);
// 項目が無い保存済みの値は、既定（worktree はオフ、毎回確認、報告はどちらもオン）として引き継ぐ。
export const autoConfig = z.object({
  limit: cosSettingsSchema.shape.limit,
  worktree: z.boolean().default(DEFAULT_COS_SETTINGS.worktree),
  start: cosSettingsSchema.shape.start.default(DEFAULT_COS_SETTINGS.start),
  events: z.boolean().default(DEFAULT_COS_SETTINGS.events),
  daily: z.boolean().default(DEFAULT_COS_SETTINGS.daily),
  entries: z.array(
    z.object({
      id: z.string(),
      after: prerequisiteIds,
      // 利用者が確認した提案の版。版を持たない以前の登録は、書き換え前の内容とみなす（#1230）
      revision: z.number().int().nonnegative().default(0),
      worktree: z.boolean().default(false),
    }),
  ),
});
export type AutoConfig = z.infer<typeof autoConfig>;

export const readAuto = (db: Db, env: string): AutoConfig => {
  const saved = autoConfig.safeParse(
    db
      .select()
      .from(appState)
      .where(eq(appState.key, keyOf(env)))
      .get()?.value,
  );
  return saved.success ? saved.data : { ...DEFAULT_COS_SETTINGS, entries: [] };
};

export const saveAuto = (db: Db, env: string, value: AutoConfig) => {
  const record = { key: keyOf(env), value, updatedAt: new Date() };
  db.insert(appState)
    .values(record)
    .onConflictDoUpdate({ target: appState.key, set: record })
    .run();
};

/** 提案の自動委任を解除し、登録されていた内容を返す。 */
export const releaseAuto = (db: Db, env: string, id: string) => {
  const value = readAuto(db, env);
  const released = value.entries.find((entry) => entry.id === id);
  if (released)
    saveAuto(db, env, {
      ...value,
      entries: value.entries.filter((entry) => entry.id !== id),
    });
  return released;
};

/** はっきり依頼した作業を、CoS が確認なしで開始する環境か（#1254）。 */
export const startsRequested = (db: Db, env: string) =>
  readAuto(db, env).start === "requested";
