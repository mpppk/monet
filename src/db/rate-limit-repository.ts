import { Result } from "@praha/byethrow";
import { eq } from "drizzle-orm";
import type { RateLimitSnapshot } from "../chat/rate-limit.ts";
import { DatabaseError } from "./chat-repository.ts";
import type { Db } from "./index.ts";
import { type AgentId, appState } from "./schema.ts";

const KEY = "rate_limit";

const keyFor = (agent: AgentId): string =>
  agent === "claude-code" ? KEY : `${KEY}:${agent}`;

/** 最後に観測した利用枠（#116、#549）。エージェントごとに保存する。 */
export const createRateLimitRepository = (db: Db) => ({
  save: (
    snapshot: RateLimitSnapshot,
    agent: AgentId = "claude-code",
  ): Result.Result<void, DatabaseError> =>
    Result.try({
      try: () => {
        const key = keyFor(agent);
        const updatedAt = new Date(snapshot.observedAt);
        db.insert(appState)
          .values({ key, value: snapshot, updatedAt })
          .onConflictDoUpdate({
            target: appState.key,
            set: { value: snapshot, updatedAt },
          })
          .run();
      },
      catch: (cause) => new DatabaseError({ cause }),
    }),

  latest: (
    agent: AgentId = "claude-code",
  ): Result.Result<RateLimitSnapshot | null, DatabaseError> =>
    Result.try({
      try: () =>
        (db
          .select()
          .from(appState)
          .where(eq(appState.key, keyFor(agent)))
          .get()?.value as RateLimitSnapshot | undefined) ?? null,
      catch: (cause) => new DatabaseError({ cause }),
    }),
});

export type RateLimitRepository = ReturnType<typeof createRateLimitRepository>;
