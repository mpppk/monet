import { describe, expect, test } from "bun:test";
import {
  describeSteps,
  finalAnswerStart,
  groupSteps,
} from "../../src/web/lib/steps.ts";

type Part = { type: string; name?: string };

const isStep = (part: Part) =>
  part.type === "reasoning" || part.type === "tool";
const isSkipped = (part: Part) => part.type === "step-start";

describe("groupSteps", () => {
  test("続けて行った思考・ツールの実行を 1 つのまとまりにする", () => {
    const parts: Part[] = [
      { type: "reasoning" },
      { type: "step-start" },
      { type: "tool", name: "Bash" },
      { type: "tool", name: "Skill" },
      { type: "text" },
      { type: "tool", name: "Bash" },
      { type: "text" },
    ];
    const segments = groupSteps(parts, isStep, isSkipped);
    expect(segments.map((s) => s.kind)).toEqual([
      "steps",
      "single",
      "single",
      "single",
    ]);
    const [first] = segments;
    // step-start は飛ばし、区切りにもしない。元の位置（index）を保つ
    expect(
      first?.kind === "steps" ? first.items.map((i) => i.index) : [],
    ).toEqual([0, 2, 3]);
  });

  test("1 つだけの手順はまとめない", () => {
    expect(
      groupSteps([{ type: "text" }, { type: "tool" }], isStep, isSkipped).map(
        (s) => s.kind,
      ),
    ).toEqual(["single", "single"]);
  });
});

test("describeSteps は種類ごとの数を、最初に出てきた順に並べる", () => {
  expect(describeSteps(["思考", "Bash", "思考", "Skill", "Bash"])).toBe(
    "思考 2・Bash 2・Skill 1",
  );
});

describe("最終回答の位置（#300）", () => {
  const text = (value: string, phase?: string) => ({
    type: "text",
    text: value,
    ...(phase === undefined ? {} : { providerMetadata: { codex: { phase } } }),
  });
  const tool = { type: "dynamic-tool", state: "output-available" };
  const step = { type: "step-start" };

  test("最後のツールの実行のあとに続く本文のブロックを、すべて最終回答とする", () => {
    const parts = [
      step,
      text("資料を確認します"),
      tool,
      text("もう少し見ます"),
      tool,
      step,
      text("結論 1"),
      text("結論 2"),
    ];
    expect(finalAnswerStart(parts, true)).toBe(6);
  });

  test("生成中・中断・エラー（completed でない）は畳まない", () => {
    expect(finalAnswerStart([text("確認"), tool, text("結論")], false)).toBe(
      undefined,
    );
  });

  test("ツールの実行が無い・ツールのあとに本文が無いときは畳まない", () => {
    expect(finalAnswerStart([text("a"), text("b")], true)).toBe(undefined);
    expect(finalAnswerStart([text("確認します"), tool], true)).toBe(undefined);
    expect(finalAnswerStart([text("確認します"), tool, text("  ")], true)).toBe(
      undefined,
    );
  });

  test("プロバイダーが途中のコメントと最終回答を分けていれば、それに従う", () => {
    expect(
      finalAnswerStart(
        [
          text("確認します", "commentary"),
          tool,
          text("途中の結果", "commentary"),
          text("結論", "final_answer"),
          text("補足", "final_answer"),
        ],
        true,
      ),
    ).toBe(3);
    // ツールが無くても、途中のコメントがあれば畳む
    expect(
      finalAnswerStart(
        [text("考えます", "commentary"), text("結論", "final_answer")],
        true,
      ),
    ).toBe(1);
    // 最終回答が無い・最終回答の前に何も無いときは畳まない
    expect(
      finalAnswerStart([text("確認します", "commentary"), tool], true),
    ).toBe(undefined);
    expect(finalAnswerStart([text("結論", "final_answer")], true)).toBe(
      undefined,
    );
  });
});
