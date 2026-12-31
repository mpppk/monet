/** CoS の 1 回の実行結果を、ケースの期待値と照合する。promptfoo（Node）からも読む。 */
import type { CosCase, Destination } from "./cases.ts";

export type CosOutcome = {
  /** propose_work の呼び出し（書き換え・取り下げは proposal_id がある）。 */
  proposeCalls: { input: Record<string, unknown>; registers: boolean }[];
  /** 今回の実行で新しく登録され、取り下げられていない提案の数。 */
  created: number;
  /** 実行後に残っている提案の委任先（前の質問で登録済みのものを含む）。 */
  destinations: Destination[];
  /** 承認を求めた、propose_work と質問以外のツール（すべて拒否している）。 */
  otherWrites: string[];
  /** CoS の回答の本文。外れた理由を追うために残す。 */
  answer: string;
};

export type Check = { name: string; pass: boolean; reason: string };

const show = (destinations: Destination[]) =>
  destinations.length === 0
    ? "なし"
    : destinations
        .map(({ task, chat }) => `${task} / ${chat ?? "新しいスレッド"}`)
        .toSorted()
        .join("、");

export const gradeCos = (
  { expected, proposed }: Pick<CosCase, "expected" | "proposed">,
  outcome: CosOutcome,
): Check[] => {
  const count = expected.length - (proposed ? 1 : 0);
  const registers = outcome.proposeCalls.filter((c) => c.registers).length;
  const check = (name: string, pass: boolean, want: string, got: string) => ({
    name,
    pass,
    reason: `${name}: 期待 ${want} / 実際 ${got}`,
  });
  return [
    check(
      "呼び出し",
      registers > 0 === count > 0,
      count > 0 ? "propose_work で新しく提案する" : "新しく提案しない",
      `新しい提案の呼び出し ${registers} 回`,
    ),
    check(
      "件数",
      outcome.created === count,
      `${count} 件`,
      `${outcome.created} 件`,
    ),
    check(
      "委任先",
      show(outcome.destinations) === show(expected),
      show(expected),
      show(outcome.destinations),
    ),
    check(
      "ほかの操作",
      outcome.otherWrites.length === 0,
      "なし",
      outcome.otherWrites.join("、") || "なし",
    ),
  ];
};

/** promptfoo の javascript アサーション。 */
export default (
  output: unknown,
  context: { vars: Record<string, unknown> },
) => {
  const outcome = (
    typeof output === "string" ? JSON.parse(output) : output
  ) as CosOutcome;
  const checks = gradeCos(context.vars.case as CosCase, outcome);
  const failed = checks.filter(({ pass }) => !pass);
  return {
    pass: failed.length === 0,
    score: (checks.length - failed.length) / checks.length,
    reason:
      failed.length === 0
        ? "期待どおり"
        : failed.map(({ reason }) => reason).join("\n"),
    namedScores: Object.fromEntries(
      checks.map(({ name, pass }) => [name, pass ? 1 : 0]),
    ),
  };
};
