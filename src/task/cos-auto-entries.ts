import { eq } from "drizzle-orm";
import * as z from "zod";
import type { Db } from "../db/index.ts";
import { appState } from "../db/schema.ts";

export const AUTO_KEY_PREFIX = "cos-auto:";
const keyOf = (env: string) => AUTO_KEY_PREFIX + env;
export const autoConfig = z.object({
  limit: z.number().int().min(1).max(4),
  entries: z.array(
    z.object({
      id: z.string(),
      after: z.string().nullable(),
      // 利用者が確認した提案の版。版を持たない以前の登録は、書き換え前の内容とみなす（#1230）
      revision: z.number().int().nonnegative().default(0),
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
  return saved.success ? saved.data : { limit: 1, entries: [] };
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
