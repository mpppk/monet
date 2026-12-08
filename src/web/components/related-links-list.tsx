import { ExternalLink, Pin } from "lucide-react";
import type { ReactNode } from "react";
import type { TaskLinkDto } from "../../router.ts";
import { createRelatedLinkMatcher } from "../../task/related-link-patterns.ts";

export const RelatedLinkIcon = ({
  link,
  className,
}: {
  link: TaskLinkDto;
  className: string;
}) =>
  link.pinOrder === null ? (
    <ExternalLink aria-hidden className={className} />
  ) : (
    <Pin aria-hidden className={className} />
  );

export const RelatedLinksList = ({
  links,
  patterns,
  renderLink,
}: {
  links: readonly TaskLinkDto[];
  patterns: readonly string[];
  renderLink: (link: TaskLinkDto) => ReactNode;
}) => {
  const isFolded = createRelatedLinkMatcher(patterns);
  const pinned: TaskLinkDto[] = [];
  const visible: TaskLinkDto[] = [];
  const folded: TaskLinkDto[] = [];
  for (const link of links) {
    if (link.pinOrder !== null) pinned.push(link);
    else (isFolded(link.url) ? folded : visible).push(link);
  }
  pinned.sort((a, b) => (b.pinOrder ?? 0) - (a.pinOrder ?? 0));

  return (
    <ul aria-label="関連リンク" className="flex flex-col gap-1">
      {pinned.map(renderLink)}
      {visible.map(renderLink)}
      {folded.length > 0 && (
        <li>
          <details>
            <summary className="w-fit cursor-pointer rounded-sm px-2 py-1 text-muted-foreground text-sm hover:bg-accent">
              他{folded.length}件
            </summary>
            <ul className="mt-1 flex flex-col gap-1">
              {folded.map(renderLink)}
            </ul>
          </details>
        </li>
      )}
    </ul>
  );
};
