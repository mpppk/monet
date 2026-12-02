/**
 * 回答のパーツのうち、思考・ツールの実行が続くところを 1 つの「手順」のまとまりにする。
 * 本文や承認のカードなど、それ以外のパーツはそのまま 1 つずつ並べる。
 */
export type PartSegment<P> =
  | { kind: "single"; part: P; index: number }
  | { kind: "steps"; items: { part: P; index: number }[] };

export const groupSteps = <P>(
  parts: readonly P[],
  /** 手順（思考・ツールの実行）か。 */
  isStep: (part: P) => boolean,
  /** 表示しないパーツ（区切りにもしない）か。 */
  isSkipped: (part: P) => boolean,
): PartSegment<P>[] => {
  const segments: PartSegment<P>[] = [];
  let run: { part: P; index: number }[] = [];
  const flush = () => {
    const [only] = run;
    if (run.length === 1 && only !== undefined) {
      segments.push({ kind: "single", ...only });
    } else if (run.length > 1) {
      segments.push({ kind: "steps", items: run });
    }
    run = [];
  };
  parts.forEach((part, index) => {
    if (isSkipped(part)) return;
    if (isStep(part)) {
      run.push({ part, index });
      return;
    }
    flush();
    segments.push({ kind: "single", part, index });
  });
  flush();
  return segments;
};

/** 手順の内訳（「思考 2・Bash 3」のように、最初に出てきた順）。 */
export const describeSteps = (names: readonly string[]): string => {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts].map(([name, count]) => `${name} ${count}`).join("・");
};

/** 最終回答の判定に使うパーツの形（UIMessage のパーツ）。 */
type AnswerPart = {
  type: string;
  text?: string;
  state?: string;
  providerMetadata?: unknown;
  data?: unknown;
};

/** 本文のパーツが、プロバイダーの区別で途中のコメントか最終回答か（Codex の phase。#300）。 */
export const phaseOfPart = (
  part: AnswerPart,
): "commentary" | "final_answer" | undefined => {
  if (part.type !== "text") return undefined;
  const codex = (part.providerMetadata as { codex?: { phase?: unknown } })
    ?.codex;
  return codex?.phase === "commentary" || codex?.phase === "final_answer"
    ? codex.phase
    : undefined;
};

const isBody = (part: AnswerPart) =>
  part.type === "text" && (part.text ?? "").trim() !== "";
const isTool = (part: AnswerPart) =>
  part.type === "dynamic-tool" || part.type.startsWith("tool-");
const isSubagent = (part: AnswerPart) => part.type === "data-subagent";
/** 作業の経過として畳む中身（本文・ツール・サブエージェント・思考・承認の結果）か。 */
const isWork = (part: AnswerPart) =>
  isBody(part) ||
  isTool(part) ||
  isSubagent(part) ||
  (part.type === "reasoning" && (part.text ?? "").trim() !== "") ||
  part.type === "data-approval";

/**
 * 回答のうち最終回答が始まるパーツの位置（#300）。その前（途中のコメントとツールの実行）を
 * 「作業の経過」として畳む。畳まないなら undefined。
 *
 * - 正常に終わった回答だけが対象（生成中・中断・エラーは undefined。そこまでの出力をそのまま出す）
 * - プロバイダーが本文に途中のコメントか最終回答かを付けていれば（Codex の phase）、それに従う
 * - そうでなければ、最後のツール・サブエージェントの実行のあとに続く本文のブロックをすべて最終回答とする。
 *   ツール・サブエージェントの実行が無い・そのあとに本文が無いときは畳まない
 *   （1 つの本文のブロックに途中のコメントと結論が混ざっていても、ブロックは分けない）
 */
export const finalAnswerStart = (
  parts: readonly AnswerPart[],
  completed: boolean,
): number | undefined => {
  if (!completed) return undefined;
  const hasWorkBefore = (index: number) =>
    parts.slice(0, index).some((part) => isWork(part));
  if (parts.some((part) => phaseOfPart(part) !== undefined)) {
    const start = parts.findIndex(
      (part) => isBody(part) && phaseOfPart(part) === "final_answer",
    );
    return start >= 0 && hasWorkBefore(start) ? start : undefined;
  }
  const lastTool = parts.findLastIndex(
    (part) => isTool(part) || isSubagent(part),
  );
  if (lastTool < 0) return undefined;
  const start = parts.findIndex((part, i) => i > lastTool && isBody(part));
  return start >= 0 ? start : undefined;
};
