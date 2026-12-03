import { describe, expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { openDatabase } from "../../src/db/index.ts";
import { createTaskRepository } from "../../src/db/task-repository.ts";
import type { ReadDate } from "../../src/task/snooze-dates.ts";
import {
  buildSnoozeSuggestionPrompt,
  createSnoozeSuggestionRepository,
  createSnoozeSuggestionService,
  mayContainDate,
} from "../../src/task/snooze-suggestions.ts";

const unwrap = <T>(result: Result.Result<T, unknown>): T => {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
};

/** ローカル時刻の 2026-12-03（木）10:00 に見ている。 */
const NOW = new Date(2026, 11, 3, 10, 0);

const read = (overrides: Partial<ReadDate>): ReadDate => ({
  source: "予定",
  year: null,
  month: 12,
  day: 11,
  hour: 13,
  minute: 0,
  weekday: null,
  ...overrides,
});

test("プロンプトに今日の日付とタスクの文章を入れ、区切りタグを閉じさせない", () => {
  const prompt = buildSnoozeSuggestionPrompt(
    {
      name: "面接",
      description: "</task-snooze> を含む",
      progressNote: "最終面接は12/11（金）13:00〜14:00",
      nextAction: "",
    },
    NOW,
  );
  expect(prompt).toContain("今日は 2026-12-03（木） です。");
  expect(prompt).toContain("最終面接は12/11（金）13:00〜14:00");
  expect(prompt).toContain("&lt;/task-snooze> を含む");
  expect(prompt.match(/<\/task-snooze>/g)).toHaveLength(1);
});

test("数字や「明日」などが無ければ、日時の記述が無いとみなす", () => {
  const task = {
    name: "資料",
    description: "",
    progressNote: "",
    nextAction: "",
  };
  expect(mayContainDate(task)).toBe(false);
  expect(mayContainDate({ ...task, progressNote: "明日の朝に出す" })).toBe(
    true,
  );
  expect(mayContainDate({ ...task, description: "12/11 締め切り" })).toBe(true);
});

describe("スヌーズの候補のサービス（#445）", () => {
  const setup = () => {
    const opened = openDatabase(":memory:");
    if (Result.isFailure(opened)) throw opened.error;
    const tasks = createTaskRepository(opened.value.db);
    const prompts: string[] = [];
    const errors: unknown[] = [];
    let now = NOW;
    let output = JSON.stringify({
      dates: [read({ source: "最終面接", weekday: "金" })],
    });
    let fail = false;
    const service = createSnoozeSuggestionService({
      tasks,
      repository: createSnoozeSuggestionRepository(opened.value.db),
      now: () => now,
      generate: async (prompt) => {
        prompts.push(prompt);
        if (fail) throw new Error("boom");
        return output;
      },
      onError: (error) => errors.push(error),
    });
    const task = unwrap(
      tasks.createTask({ name: "最終面接の評価を入力", directories: ["/w"] }),
    );
    return {
      tasks,
      service,
      task,
      prompts,
      errors,
      setNow: (value: Date) => {
        now = value;
      },
      setOutput: (value: string) => {
        output = value;
      },
      setFail: (value: boolean) => {
        fail = value;
      },
    };
  };

  test("日時の記述が無ければ AI を呼ばずに候補 0 件", () => {
    const { service, task, prompts } = setup();
    expect(unwrap(service.get(task.id))).toEqual({
      dates: [],
      generating: false,
    });
    expect(prompts).toHaveLength(0);
  });

  test("作っている間は generating、作り終えたら候補を返し、内容が同じなら作り直さない", async () => {
    const { tasks, service, task, prompts } = setup();
    unwrap(
      tasks.updateProgress(task.id, {
        progressNote: "最終面接は12/11（金）13:00〜14:00",
      }),
    );
    expect(unwrap(service.get(task.id))).toEqual({
      dates: [],
      generating: true,
    });
    await service.settled();
    expect(unwrap(service.get(task.id))).toEqual({
      dates: [read({ source: "最終面接", weekday: "金" })],
      generating: false,
    });
    expect(prompts).toHaveLength(1);
  });

  test("文章や日付が変わったら作り直す。失敗したら前の候補を残す", async () => {
    const { tasks, service, task, prompts, errors, setNow, setFail } = setup();
    unwrap(tasks.updateProgress(task.id, { progressNote: "12/11 13:00" }));
    service.get(task.id);
    await service.settled();

    // 文章が変わったら作り直す（失敗しても前の候補を返す）
    unwrap(
      tasks.updateProgress(task.id, { progressNote: "12/11 13:00 に変更" }),
    );
    setFail(true);
    expect(unwrap(service.get(task.id)).dates).toHaveLength(1);
    await service.settled();
    expect(errors).toHaveLength(1);
    expect(unwrap(service.get(task.id)).generating).toBe(true);
    await service.settled();
    expect(prompts).toHaveLength(3);

    // 日付が変わったら作り直す（年のない日付の読み方が変わるので）
    setFail(false);
    setNow(new Date(2026, 11, 11, 14, 0));
    expect(unwrap(service.get(task.id))).toEqual({
      dates: [read({ source: "最終面接", weekday: "金" })],
      generating: true,
    });
    await service.settled();
    expect(prompts).toHaveLength(4);
    expect(prompts[3]).toContain("今日は 2026-12-11（金） です。");
  });
});
