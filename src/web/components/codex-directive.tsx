import {
  FilePlus2,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  Inbox,
  type LucideIcon,
  MessageSquareCode,
  MessageSquarePlus,
  Monitor,
  Shapes,
  Upload,
} from "lucide-react";
import type { ReactNode } from "react";
import {
  type CodexDirective,
  codexDirectiveLabel,
} from "../../chat/codex-directives.ts";

const ICONS: Record<CodexDirective["name"], [LucideIcon, string]> = {
  // 中断・失敗でも届くので、成功を示すアイコン・名前にしない（結果はタイトルで分かる）
  "browser-complete": [Monitor, "ブラウザ操作"],
  "inbox-item": [Inbox, "オートメーションの結果"],
  "code-comment": [MessageSquareCode, "コードへのコメント"],
  "git-stage": [FilePlus2, "Git"],
  "git-commit": [GitCommitHorizontal, "Git"],
  "git-create-branch": [GitBranch, "Git"],
  "git-push": [Upload, "Git"],
  "git-create-pr": [GitPullRequest, "Git"],
  "created-thread": [MessageSquarePlus, "スレッド"],
  "artifact-template": [Shapes, "テンプレート"],
  "codex-inline-vis": [Shapes, "図"],
};

const lineRange = (start?: number, end?: number): string =>
  start === undefined
    ? ""
    : end === undefined || end === start
      ? `:${start}`
      : `:${start}-${end}`;

/** 見出しのほかに残す情報（1 要素が 1 行）。 */
const detailsOf = (
  directive: CodexDirective,
  renderLink: (href: string) => ReactNode,
): ReactNode[] => {
  switch (directive.name) {
    case "browser-complete":
      return [];
    case "inbox-item":
      return [directive.attributes.summary];
    case "code-comment": {
      const { body, file, start, end, priority, confidence } =
        directive.attributes;
      return [
        body,
        <code key="file">{`${file}${lineRange(start, end)}`}</code>,
        [
          priority === undefined ? [] : [`優先度 P${priority}`],
          confidence === undefined ? [] : [`確度 ${confidence}`],
        ]
          .flat()
          .join("・"),
      ];
    }
    case "git-stage":
    case "git-commit":
    case "git-create-branch":
    case "git-push":
    case "git-create-pr": {
      const { cwd, branch, url } = directive.attributes;
      return [
        branch === undefined ? undefined : <code key="branch">{branch}</code>,
        url === undefined ? undefined : renderLink(url),
        <code key="cwd">{cwd}</code>,
      ];
    }
    case "created-thread": {
      const { threadId, clientThreadId, kind } = directive.attributes;
      return [<code key="id">{threadId ?? clientThreadId}</code>, kind];
    }
    case "artifact-template": {
      const { artifact_kind, skill_name, skill_directory, archive_link } =
        directive.attributes;
      return [
        `${artifact_kind}・${skill_name}`,
        <code key="directory">{skill_directory}</code>,
        archive_link,
      ];
    }
    case "codex-inline-vis": {
      const { file, threadId } = directive.attributes;
      return [
        <code key="file">{file}</code>,
        threadId === undefined ? undefined : (
          <code key="thread">{threadId}</code>
        ),
      ];
    }
  }
};

/**
 * Codex の制御用記法の表示。内容を見せるだけで、記法が表す操作（ステージ・スレッドの作成など）は行わない。
 * 狭い幅でも内容を省略せず、折り返して見せる。
 */
export const CodexDirectiveItem = ({
  directive,
  renderLink,
}: {
  directive: CodexDirective;
  renderLink: (href: string) => ReactNode;
}) => {
  const [Icon, iconLabel] = ICONS[directive.name];
  const details = detailsOf(directive, renderLink).filter(
    (detail) => detail !== undefined && detail !== "",
  );
  return (
    <div
      data-codex-directive={directive.name}
      className="flex min-w-0 items-start gap-1.5 text-muted-foreground text-xs"
    >
      <Icon
        className="mt-px size-3.5 shrink-0"
        role="img"
        aria-label={iconLabel}
      />
      <div className="wrap-anywhere min-w-0">
        <p
          className={
            details.length > 0 ? "font-medium text-foreground" : undefined
          }
        >
          {codexDirectiveLabel(directive)}
        </p>
        {details.map((detail, i) => (
          // 並びは記法の属性だけで決まり、入れ替わらない
          // biome-ignore lint/suspicious/noArrayIndexKey: 固定の並び
          <p key={i} className="whitespace-pre-wrap">
            {detail}
          </p>
        ))}
      </div>
    </div>
  );
};
