export const evaluationPath = (
  environmentId: string | null,
  setId = "",
  results = false,
) =>
  `/evaluations/${environmentId ?? "-"}/${setId || "all"}${results ? "/results" : ""}`;

export function evaluationRoute(path: string) {
  const match = /^\/evaluations\/([\w-]+)\/([\w-]+)(\/results)?$/.exec(path);
  if (!match?.[1] || !match[2]) return undefined;
  return {
    environmentId: match[1] === "-" ? null : match[1],
    setId: match[2] === "all" ? "" : match[2],
    results: Boolean(match[3]),
  };
}
