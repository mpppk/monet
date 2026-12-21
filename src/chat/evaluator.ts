import type { EvaluationJudge } from "../db/schema.ts";
import {
  checkRequiredTools,
  type EvaluationCall,
  parseEvaluationScore,
} from "./evaluation-replay.ts";
import type { Evaluator, EvaluatorGrade } from "./evaluator-config.ts";

export async function gradeEvaluator(
  evaluator: Evaluator,
  input: {
    question: string;
    criteria: string;
    answer: string;
    tools: EvaluationCall[];
  },
  settings: EvaluationJudge,
  judge: (prompt: string, settings: EvaluationJudge) => Promise<string>,
  rescored = false,
): Promise<EvaluatorGrade> {
  const { rule } = evaluator.config;
  const result = { evaluator, at: Date.now(), rescored };
  switch (rule.kind) {
    case "judge": {
      const score = parseEvaluationScore(
        await judge(
          JSON.stringify({ ...input, expected: rule.instruction }),
          settings,
        ),
      );
      return {
        ...result,
        ...score,
        judge: { agent: settings.judgeAgent, model: settings.judgeModel },
      };
    }
    case "contains": {
      const passed = input.answer.includes(rule.text);
      return {
        ...result,
        passed,
        reason: passed
          ? "指定の文字列が含まれています。"
          : "指定の文字列がありません。",
      };
    }
    case "json": {
      let obj: unknown;
      try {
        obj = JSON.parse(input.answer);
      } catch {
        return {
          ...result,
          passed: false,
          reason: "JSON として読み取れません。",
        };
      }
      if (!obj || typeof obj !== "object" || Array.isArray(obj))
        return {
          ...result,
          passed: false,
          reason: "JSON オブジェクトが必要です。",
        };
      const missing = rule.keys.filter((k) => !Object.hasOwn(obj, k));
      return {
        ...result,
        passed: !missing.length,
        reason: missing.length
          ? `不足しているキー　${missing.join("、")}`
          : "必要なキーが揃っています。",
      };
    }
    case "tools": {
      const checks = checkRequiredTools(rule.requirements, input.tools);
      return {
        ...result,
        passed: checks.every((c) => c.passed),
        reason: checks.map((c) => `${c.name}　${c.reason}`).join("\n"),
      };
    }
  }
}
