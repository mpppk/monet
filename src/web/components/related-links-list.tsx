import type { ReactNode } from "react";
import type { TaskLinkDto } from "../../router.ts";
import { createRelatedLinkMatcher } from "../../task/related-link-patterns.ts";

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
  const visible: TaskLinkDto[] = [];
  const folded: TaskLinkDto[] = [];
  for (const link of links) {
    (isFolded(link.url) ? folded : visible).push(link);
  }

  return (
    <ul aria-label="関連リンク" className="flex flex-col gap-1">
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
