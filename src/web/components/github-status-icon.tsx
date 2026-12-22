import {
  CircleCheck,
  CircleDot,
  CircleSlash,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
} from "lucide-react";
import type { ComponentType } from "react";
import type { GitHubItemStatus } from "../../links/github.ts";
import { useGitHubItemStatus } from "../lib/github-status.ts";
import { cn } from "../lib/utils.ts";

type StatusMeta = {
  icon: ComponentType<{
    className?: string;
    role?: string;
    "aria-label"?: string;
  }>;
  label: string;
  colorClass: string;
};

const statusMetaOf = (status: GitHubItemStatus): StatusMeta => {
  if (status.kind === "pull") {
    switch (status.state) {
      case "open":
        return {
          icon: GitPullRequest,
          label: "PR（Open）",
          colorClass: "text-emerald-600 dark:text-emerald-500",
        };
      case "draft":
        return {
          icon: GitPullRequestDraft,
          label: "PR（Draft）",
          colorClass: "text-muted-foreground",
        };
      case "merged":
        return {
          icon: GitMerge,
          label: "PR（Merged）",
          colorClass: "text-purple-600 dark:text-purple-400",
        };
      case "closed":
        return {
          icon: GitPullRequestClosed,
          label: "PR（Closed）",
          colorClass: "text-red-600 dark:text-red-500",
        };
    }
  }
  switch (status.state) {
    case "open":
      return {
        icon: CircleDot,
        label: "Issue（Open）",
        colorClass: "text-emerald-600 dark:text-emerald-500",
      };
    case "not_planned":
      return {
        icon: CircleSlash,
        label: "Issue（Not planned）",
        colorClass: "text-muted-foreground",
      };
    case "closed":
      return {
        icon: CircleCheck,
        label: "Issue（Closed）",
        colorClass: "text-purple-600 dark:text-purple-400",
      };
  }
};

/**
 * GitHub の PR / Issue の状態（Open / Draft / Merged / Closed）を表すアイコン。
 * - `variant="inline"`: メッセージ本文などのリンク先頭にインライン表示する
 * - `variant="list"`: 関連リンク一覧のアイコン枠に表示する
 */
export const GitHubStatusGlyph = ({
  status,
  variant = "inline",
  className,
}: {
  status: GitHubItemStatus;
  variant?: "inline" | "list";
  className?: string;
}) => {
  const { icon: Icon, label, colorClass } = statusMetaOf(status);
  return (
    <span
      data-github-kind={status.kind}
      data-github-status={status.state}
      title={label}
      className={
        variant === "inline"
          ? cn(
              "mr-0.5 inline-block size-[1em] translate-y-[0.125em] align-baseline",
              className,
              colorClass,
            )
          : cn("inline-flex shrink-0 items-center", className, colorClass)
      }
    >
      <Icon role="img" aria-label={label} className="size-full" />
    </span>
  );
};

/**
 * GitHub の PR / Issue URL の状態を取得し、取得できたときだけ状態アイコンを表示する。
 * GitHub の PR / Issue 以外の URL や取得不可のときは何も描画しない。
 */
export const GitHubStatusIcon = ({
  url,
  variant = "inline",
  className,
  enabled = true,
}: {
  url: string | undefined;
  variant?: "inline" | "list";
  className?: string;
  enabled?: boolean;
}) => {
  const status = useGitHubItemStatus(url, { enabled });
  if (status === undefined) return null;
  return (
    <GitHubStatusGlyph
      status={status}
      variant={variant}
      {...(className === undefined ? {} : { className })}
    />
  );
};
