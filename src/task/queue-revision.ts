import { createHash } from "node:crypto";
import type { QueuedMessageRow } from "../db/schema.ts";

/** 予約の並び・内容・状態の版。確かめたあとで予約が変わっていれば、別の値になる。 */
export const queueRevision = (
  items: readonly Pick<QueuedMessageRow, "id" | "updatedAt" | "status">[],
): string =>
  createHash("sha256")
    .update(
      items
        .map((item) => `${item.id}:${item.updatedAt.getTime()}:${item.status}`)
        .join("\n"),
    )
    .digest("hex")
    .slice(0, 12);
