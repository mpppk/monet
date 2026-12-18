import type { EvaluationCandidate, UsageAmount } from "../../db/schema.ts";
export const candidateLabel = (c: EvaluationCandidate) =>
  `${c.agent} / ${c.model}${c.effort === "default" ? "" : " ・ " + c.effort}`;
type Run = {
  caseId: string;
  trials: {
    attempt: {
      position: number;
      durationMs: number | null;
      usage: UsageAmount | null;
    };
    score: { passed: boolean | null } | null;
  }[];
};

export function candidateResults(
  runs: Run[],
  candidates: EvaluationCandidate[],
  repeat: number,
  minRate: number | null,
) {
  const expected = runs.length * repeat;
  const rows = candidates.map((candidate, index) => {
    const cells = runs.map((run) => {
      const trials = run.trials.filter(
        (t) => Math.floor(t.attempt.position / repeat) === index,
      );
      return {
        id: run.caseId,
        trials,
        passed: trials.filter((t) => t.score?.passed).length,
      };
    });
    const trials = cells.flatMap((c) => c.trials);
    const complete = expected > 0 && trials.length === expected;
    const passed = cells.reduce((sum, c) => sum + c.passed, 0);
    const rate = expected ? passed / expected : 0;
    const passK = runs.length
      ? cells.filter((c) => c.passed === repeat).length / runs.length
      : 0;
    const cost =
      complete && trials.every((t) => t.attempt.usage?.costUsd != null)
        ? trials.reduce((sum, t) => sum + (t.attempt.usage?.costUsd ?? 0), 0)
        : null;
    const tokens =
      trials.every((t) => t.attempt.usage != null) && trials.length
        ? trials.reduce(
            (sum, { attempt: { usage: u } }) =>
              sum +
              (u
                ? u.inputTokens +
                  u.outputTokens +
                  u.cacheCreationTokens +
                  u.cacheReadTokens
                : 0),
            0,
          )
        : null;
    const times = trials.flatMap((t) =>
      t.attempt.durationMs == null ? [] : [t.attempt.durationMs],
    );
    const average = times.length
      ? Math.round(times.reduce((s, t) => s + t, 0) / times.length)
      : null;
    const eligible =
      complete &&
      (minRate === null ? passK === 1 : passed * 100 >= expected * minRate);
    return { candidate, rate, passK, cost, tokens, average, eligible, cells };
  });
  const finished = runs.every(
    (run) => run.trials.length === repeat * candidates.length,
  );
  const best = Math.min(
    ...rows.flatMap((r) => (r.eligible && r.cost != null ? [r.cost] : [])),
  );
  return rows.map((row) => ({
    ...row,
    best: finished && row.eligible && row.cost === best,
  }));
}
