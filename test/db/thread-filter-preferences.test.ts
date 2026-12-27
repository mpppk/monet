import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Result } from "@praha/byethrow";
import { openDatabase } from "../../src/db/index.ts";
import { createPreferencesRepository } from "../../src/db/preferences-repository.ts";
import { parseFilterState } from "../../src/web/lib/thread-filter.ts";

test("フィルタは最初の移行を優先し、編集後の設定を SQLite の再起動後も復元する（#1166）", () => {
  const dir = mkdtempSync(join(tmpdir(), "monet-filter-"));
  const path = join(dir, "monet.sqlite");
  const legacy = parseFilterState(null, '["on_hold"]', "tag");
  const updated = {
    ...legacy,
    appliedId: "a",
    saved: [
      {
        id: "a",
        name: "保留",
        filter: legacy.current,
        sort: legacy.sort,
        grouping: legacy.grouping,
      },
    ],
  };
  try {
    const first = Result.unwrap(openDatabase(path));
    try {
      const prefs = createPreferencesRepository(first.db);
      expect(Result.unwrap(prefs.threadFilter())).toBeNull();
      expect(Result.unwrap(prefs.threadFilter(legacy))).toEqual(legacy);
      Result.unwrap(prefs.saveThreadFilter(updated));
    } finally {
      first.sqlite.close();
    }
    const second = Result.unwrap(openDatabase(path));
    try {
      const prefs = createPreferencesRepository(second.db);
      expect(Result.unwrap(prefs.threadFilter(legacy))).toEqual(updated);
      expect(Result.unwrap(prefs.threadFilter())).toEqual(updated);
    } finally {
      second.sqlite.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
