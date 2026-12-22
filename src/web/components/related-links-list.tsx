import { ExternalLink, Pin } from "lucide-react";
import type { ReactNode } from "react";
import type { TaskLinkDto } from "../../router.ts";
import { createRelatedLinkMatcher } from "../../task/related-link-patterns.ts";
import { useGitHubItemStatus } from "../lib/github-status.ts";
import type { ApiClient } from "../lib/orpc.ts";
import {
  type FocusOpenTab,
  useOpenChromeTabs,
} from "../lib/use-open-chrome-tabs.ts";
import { GitHubStatusGlyph } from "./github-status-icon.tsx";

export const RelatedLinkIcon = ({
  link,
  className,
}: {
  link: TaskLinkDto;
  className: string;
}) => {
  const githubStatus = useGitHubItemStatus(link.url);
  if (link.pinOrder !== null) {
    if (githubStatus === undefined) {
      return <Pin aria-hidden className={className} />;
    }
    return (
      <span className="inline-flex shrink-0 items-center gap-1">
        <Pin aria-hidden className={className} />
        <GitHubStatusGlyph
          status={githubStatus}
          variant="list"
          className={className}
        />
      </span>
    );
  }
  if (githubStatus !== undefined) {
    return (
      <GitHubStatusGlyph
        status={githubStatus}
        variant="list"
        className={className}
      />
    );
  }
  return <ExternalLink aria-hidden className={className} />;
};

export const INITIAL_RELATED_LINKS_LIMIT = 5;

export const partitionRelatedLinks = (
  links: readonly TaskLinkDto[],
  patterns: readonly string[],
  limit = INITIAL_RELATED_LINKS_LIMIT,
): { visible: TaskLinkDto[]; folded: TaskLinkDto[] } => {
  const isFolded = createRelatedLinkMatcher(patterns);
  const pinned: TaskLinkDto[] = [];
  const normal: TaskLinkDto[] = [];
  const patternFolded: TaskLinkDto[] = [];
  for (const link of links) {
    if (link.pinOrder !== null) pinned.push(link);
    else (isFolded(link.url) ? patternFolded : normal).push(link);
  }
  pinned.sort((a, b) => (b.pinOrder ?? 0) - (a.pinOrder ?? 0));
  const ordered = [...pinned, ...normal];
  return {
    visible: ordered.slice(0, limit),
    folded: [...ordered.slice(limit), ...patternFolded],
  };
};

export const RelatedLinksList = ({
  links,
  patterns,
  renderLink,
  api,
}: {
  links: readonly TaskLinkDto[];
  patterns: readonly string[];
  api?: ApiClient;
  renderLink: (link: TaskLinkDto, focus: FocusOpenTab | undefined) => ReactNode;
}) => {
  const focusFor = useOpenChromeTabs(api, links);
  const render = (link: TaskLinkDto) => renderLink(link, focusFor(link.url));
  const { visible, folded } = partitionRelatedLinks(links, patterns);

  return (
    <ul aria-label="関連リンク" className="flex flex-col gap-1">
      {visible.map(render)}
      {folded.length > 0 && (
        <li>
          <details>
            <summary className="w-fit cursor-pointer rounded-sm px-2 py-1 text-muted-foreground text-sm hover:bg-accent">
              他{folded.length}件
            </summary>
            <ul className="mt-1 flex flex-col gap-1">{folded.map(render)}</ul>
          </details>
        </li>
      )}
    </ul>
  );
};
