import { describe, expect, test } from "bun:test";
import {
  type AutosaveState,
  createAutosaver,
} from "../../src/web/lib/autosave.ts";

type Fields = { note: string; goal: string };

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 保存を記録し、resolve を外から呼べる保存先。 */
const setup = (options: { fail?: () => boolean; manual?: boolean } = {}) => {
  const calls: { changes: Partial<Fields>; extra: unknown }[] = [];
  const states: AutosaveState[] = [];
  let server: Fields = { note: "", goal: "" };
  const pending: (() => void)[] = [];
  const saver = createAutosaver<Fields, { status: string }>({
    initial: { ...server },
    delay: 20,
    normalize: (key, value) => (key === "goal" ? value.trim() : value),
    save: async (changes, extra) => {
      calls.push({ changes, extra });
      if (options.manual) {
        await new Promise<void>((resolve) => pending.push(resolve));
      }
      if (options.fail?.()) throw new Error("failed");
      server = {
        ...server,
        ...changes,
        ...(changes.goal === undefined ? {} : { goal: changes.goal.trim() }),
      };
      return server;
    },
    onState: (state) => states.push(state),
  });
  return {
    saver,
    calls,
    states,
    server: () => server,
    resolveNext: () => pending.shift()?.(),
  };
};

describe("入力の自動保存（#301）", () => {
  test("入力が止まってから、変えた項目だけを最新の値で保存する", async () => {
    const { saver, calls, states, server } = setup();
    saver.set("note", "a");
    saver.set("note", "ab");
    await wait(5);
    saver.set("note", "abc");
    expect(calls).toHaveLength(0);
    expect(states.at(-1)).toBe("pending");
    await wait(40);
    expect(calls).toEqual([{ changes: { note: "abc" }, extra: undefined }]);
    expect(server().note).toBe("abc");
    expect(states.at(-1)).toBe("saved");
    expect(saver.hasChanges()).toBe(false);
  });

  test("空欄にしたのも変更として保存する", async () => {
    const { saver, calls } = setup();
    saver.set("note", "x");
    await saver.flush();
    saver.set("note", "");
    await saver.flush();
    expect(calls.map((call) => call.changes)).toEqual([
      { note: "x" },
      { note: "" },
    ]);
  });

  test("前後の空白だけの違いは変更とみなさない", async () => {
    const { saver, calls } = setup();
    saver.set("goal", "テストが通る");
    await saver.flush();
    saver.set("goal", "テストが通る  ");
    expect(saver.hasChanges()).toBe(false);
    await saver.flush();
    expect(calls).toHaveLength(1);
  });

  test("flush ですぐ保存し、extra（状態）は変更が無くても保存する", async () => {
    const { saver, calls } = setup();
    expect(await saver.flush({ status: "done" })).toBe(true);
    saver.set("goal", "ゴール");
    expect(await saver.flush({ status: "in_progress" })).toBe(true);
    expect(calls).toEqual([
      { changes: {}, extra: { status: "done" } },
      { changes: { goal: "ゴール" }, extra: { status: "in_progress" } },
    ]);
    // 予約していた保存は flush で済んでいる
    await wait(40);
    expect(calls).toHaveLength(2);
  });

  test("保存中に入力が続いたら、終わったあとに最新の入力を保存する", async () => {
    const { saver, calls, resolveNext, server } = setup({ manual: true });
    saver.set("note", "1");
    const first = saver.flush();
    await wait(1);
    saver.set("note", "12");
    saver.set("goal", "g");
    // 2 つ目の flush は 1 つ目の保存が終わってから始まる
    const second = saver.flush({ status: "done" });
    await wait(1);
    expect(calls).toHaveLength(1);
    resolveNext();
    expect(await first).toBe(true);
    await wait(1);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual({
      changes: { note: "12", goal: "g" },
      extra: { status: "done" },
    });
    resolveNext();
    expect(await second).toBe(true);
    expect(server()).toEqual({ note: "12", goal: "g" });
  });

  test("失敗したら入力を残し、再試行（flush）で保存する", async () => {
    let failing = true;
    const { saver, states, server } = setup({ fail: () => failing });
    saver.set("note", "残す");
    expect(await saver.flush()).toBe(false);
    expect(states.at(-1)).toBe("error");
    expect(saver.hasChanges()).toBe(true);
    failing = false;
    expect(await saver.flush()).toBe(true);
    expect(states.at(-1)).toBe("saved");
    expect(server().note).toBe("残す");
  });

  test("外から変わった値は、編集していない項目にだけ合わせる", async () => {
    const { saver } = setup();
    saver.set("note", "編集中");
    const adopted = saver.sync({ note: "外の値", goal: "外のゴール" });
    expect(adopted).toEqual(["goal"]);
    // 編集中の項目は入力を優先して保存する
    expect(saver.hasChanges()).toBe(true);
  });
});
