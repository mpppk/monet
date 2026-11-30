import { describe, expect, test } from "bun:test";
import { noteTaskFor } from "../../src/web/lib/note-target.ts";

const task = (
  id: string,
  wikiId: string | null,
  options: { archived?: boolean; created?: number; progress?: number } = {},
) => ({
  id,
  wikiId,
  archivedAt: options.archived === true ? new Date(1) : null,
  createdAt: new Date(options.created ?? 0),
  progressUpdatedAt:
    options.progress === undefined ? null : new Date(options.progress),
});

describe("noteTaskFor（#365）", () => {
  const tasks = [
    task("old", "w1", { created: 10 }),
    task("recent", "w1", { created: 20, progress: 300 }),
    task("archived", "w1", { archived: true, created: 500 }),
    task("other", "w2", { created: 1000 }),
  ];

  test("いま開いているタスクがその Wiki を参照していれば、それを選ぶ", () => {
    expect(noteTaskFor("w1", tasks, "old")?.id).toBe("old");
    expect(noteTaskFor("w1", tasks, "archived")?.id).toBe("archived");
  });

  test("無ければ、最近更新したアーカイブしていないタスクを選ぶ（ほかの Wiki のタスクは選ばない）", () => {
    expect(noteTaskFor("w1", tasks, "other")?.id).toBe("recent");
    expect(noteTaskFor("w1", tasks, null)?.id).toBe("recent");
  });

  test("アーカイブしていないタスクが無ければ、アーカイブ済みのタスクを選ぶ", () => {
    expect(
      noteTaskFor(
        "w1",
        [
          task("a1", "w1", { archived: true, created: 1 }),
          task("a2", "w1", { archived: true, created: 2 }),
        ],
        undefined,
      )?.id,
    ).toBe("a2");
  });

  test("参照しているタスクが無ければ undefined", () => {
    expect(noteTaskFor("w3", tasks, "old")).toBeUndefined();
  });
});
