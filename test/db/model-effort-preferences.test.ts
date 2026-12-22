import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Result } from "@praha/byethrow";
import { openDatabase } from "../../src/db/index.ts";
import { createPreferencesRepository } from "../../src/db/preferences-repository.ts";

test("モデル別 effort は SQLite を閉じて再起動しても保持される", () => {
  const dir = mkdtempSync(join(tmpdir(), "monet-effort-prefs-"));
  const path = join(dir, "monet.sqlite");
  try {
    const first = Result.unwrap(openDatabase(path));
    const userChoice = {
      agent: "codex" as const,
      model: "gpt-test",
      effort: "high" as const,
    };
    const defaultChoice = {
      agent: "claude-code" as const,
      model: "opus",
      effort: null,
    };
    try {
      const prefs = createPreferencesRepository(first.db);
      Result.unwrap(prefs.saveModelEffort(userChoice));
      Result.unwrap(prefs.saveModelEffort(defaultChoice));
    } finally {
      first.sqlite.close();
    }
    const second = Result.unwrap(openDatabase(path));
    try {
      expect(
        Result.unwrap(createPreferencesRepository(second.db).modelEfforts()),
      ).toEqual([userChoice, defaultChoice]);
    } finally {
      second.sqlite.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
