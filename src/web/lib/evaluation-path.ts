export const evaluationPath = (environmentId: string | null, setId = "") =>
  `/evaluations/${environmentId ?? "-"}/${setId || "all"}`;

export function evaluationRoute(path: string) {
  const match = /^\/evaluations\/([\w-]+)\/([\w-]+)$/.exec(path);
  if (!match?.[1] || !match[2]) return undefined;
  return {
    environmentId: match[1] === "-" ? null : match[1],
    setId: match[2] === "all" ? "" : match[2],
  };
}
