/** GitHub の PR / Issue を指す参照（URL から抽出）。 */
export type GitHubItemRef = {
  owner: string;
  repo: string;
  number: number;
  /** URL のパスが `/pull/` か `/issues/` か（実体とは異なることがある）。 */
  kind: "pull" | "issue";
};

/** GitHub の PR / Issue の状態。 */
export type GitHubItemStatus =
  | { kind: "pull"; state: "open" | "draft" | "merged" | "closed" }
  | { kind: "issue"; state: "open" | "closed" | "not_planned" };

const GITHUB_SEGMENT_PATTERN = /^[A-Za-z0-9._-]+$/;
const POSITIVE_INT_PATTERN = /^[1-9]\d*$/;
const PULL_SUBPATHS = new Set([
  "files",
  "commits",
  "checks",
  "changes",
  "conflicts",
]);

const isValidSegment = (value: string | undefined): value is string =>
  value !== undefined &&
  value !== "." &&
  value !== ".." &&
  GITHUB_SEGMENT_PATTERN.test(value);

/**
 * URL が GitHub の PR または Issue を指していれば、リポジトリと番号を取り出す。
 * `/pull/<n>`（`/files`・`/commits`・`/checks` 等のサブパスやハッシュを含む）と `/issues/<n>` に対応する。
 */
export const parseGitHubItemUrl = (
  href: string | undefined,
): GitHubItemRef | undefined => {
  if (href === undefined) return undefined;
  let url: URL;
  try {
    url = new URL(href.trim());
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  if (host !== "github.com") return undefined;

  const segments = url.pathname.split("/").filter((part) => part !== "");
  if (segments.length < 4) return undefined;

  const [owner, repo, type, rawNumber, subpath] = segments;
  if (!isValidSegment(owner) || !isValidSegment(repo)) return undefined;
  if (type !== "pull" && type !== "issues") return undefined;
  if (rawNumber === undefined || !POSITIVE_INT_PATTERN.test(rawNumber)) {
    return undefined;
  }
  const number = Number(rawNumber);
  if (!Number.isSafeInteger(number)) return undefined;

  if (type === "issues") {
    if (segments.length !== 4) return undefined;
    return { owner, repo, number, kind: "issue" };
  }

  if (
    segments.length > 4 &&
    (subpath === undefined || !PULL_SUBPATHS.has(subpath))
  ) {
    return undefined;
  }
  return { owner, repo, number, kind: "pull" };
};

/**
 * PR / Issue を一意に識別するキャッシュ用キー（小文字に正規化）。
 * GitHub では同一リポジトリ内で Issue と PR の番号空間が共通のため、kind は含めない。
 */
export const gitHubItemKey = (
  ref: Pick<GitHubItemRef, "owner" | "repo" | "number">,
): string =>
  `${ref.owner.toLowerCase()}/${ref.repo.toLowerCase()}#${ref.number}`;
