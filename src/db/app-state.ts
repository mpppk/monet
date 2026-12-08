import { eq } from "drizzle-orm";
import type { Db } from "./index.ts";
import { appState } from "./schema.ts";

export const DEFAULT_AUTO_COMPACTION_KEY = "default_auto_compaction";

export const readAppState = (db: Pick<Db, "select">, key: string): unknown =>
  db
    .select({ value: appState.value })
    .from(appState)
    .where(eq(appState.key, key))
    .get()?.value;
