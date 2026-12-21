export const evaluationPath = (
  environmentId: string | null,
  setId = "",
  results = false,
  review = false,
  initialBatch = "",
) =>
  `/evaluations/${environmentId ?? "-"}/${setId || "all"}${review ? "/review" : results ? "/results" : ""}${initialBatch ? "/" + initialBatch : ""}`;

export function evaluationRoute(path: string) {
  const match =
    /^\/evaluations\/([\w-]+)\/([\w-]+)(?:\/(results|review|evaluators)(?:\/([\w-]+))?)?$/.exec(
      path,
    );
  if (!match?.[1] || !match[2]) return undefined;
  return {
    environmentId: match[1] === "-" ? null : match[1],
    setId: match[2] === "all" ? "" : match[2],
    results: match[3] === "results",
    review: match[3] === "review",
    showProposals: match[3] === "review" && match[4] === "proposals",
    initialBatch: match[3] === "results" ? (match[4] ?? "") : "",
    evaluatorId: match[3] === "evaluators" ? (match[4] ?? "") : undefined,
  };
}
