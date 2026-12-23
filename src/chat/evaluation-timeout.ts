import { ErrorFactory } from "@praha/error-factory";
import type { EvaluationGeneration } from "./evaluation-replay.ts";

// 通常の回答でも90秒程度かかる評価では、ツール実行や一時的な遅延を許容する。
export const EVALUATION_RESPONSE_TIMEOUT_MS = 300_000;

export class EvaluationTimeoutError extends ErrorFactory({
  name: "EvaluationTimeoutError",
  message: ({ timeoutMs }) =>
    `時間内に回答が終わりませんでした（上限 ${timeoutMs / 1000} 秒）。`,
  fields: ErrorFactory.fields<{
    timeoutMs: number;
    generation?: EvaluationGeneration;
  }>(),
}) {}

/**
 * 評価に限り、Provider が中断を正常終了として返しても時間切れにする。
 * SDK の中断が終わるまで待つことで、その時点の本文・ツール・使用量を保存できる。
 */
export async function withEvaluationTimeout<T extends EvaluationGeneration>(
  generate: (signal: AbortSignal) => Promise<T>,
  timeoutMs = EVALUATION_RESPONSE_TIMEOUT_MS,
): Promise<T> {
  const signal = AbortSignal.timeout(timeoutMs);
  let output: T;
  try {
    output = await generate(signal);
  } catch (cause) {
    if (signal.aborted) throw new EvaluationTimeoutError({ timeoutMs, cause });
    throw cause;
  }
  if (signal.aborted)
    throw new EvaluationTimeoutError({ timeoutMs, generation: output });
  return output;
}
