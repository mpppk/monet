import { expect, test } from "bun:test";
import { isEvaluationTool } from "../../src/chat/evaluation-replay.ts";

test("試行への追加質問に許可するツールは評価用の3つだけ", () => {
  for (const name of ["read_file", "recorded_result", "list_directory"])
    expect(isEvaluationTool(`mcp__evaluation__${name}`)).toBe(true);
  for (const name of [
    "Bash",
    "WebFetch",
    "Write",
    "mcp__evaluation__write_file",
    "mcp__other__read_file",
  ])
    expect(isEvaluationTool(name)).toBe(false);
});
