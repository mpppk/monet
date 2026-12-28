import { Circle, History } from "lucide-react";
import { type ReactNode, useContext, useId, useState } from "react";
import type { ChatUIMessage } from "../../chat/chat-service.ts";
import type { TaskChange, TaskUpdateField } from "../../task/changes.ts";
import {
  type ExternalChange,
  externalChangeContext,
  externalChangesOfPart,
} from "../lib/external-changes.ts";
import { ChromeFocusContext, TaskLinksContext } from "../lib/task-links.ts";
import { formatDateTime, TASK_STATUS_LABELS } from "../lib/task-status.ts";
import { cn } from "../lib/utils.ts";
import { GitHubStatusIcon } from "./github-status-icon.tsx";
import { isHttpUrl } from "./task-links.tsx";
import { Button } from "./ui/button.tsx";

const TASK_ACTIONS = {
  create: "を作成",
  update: "を更新",
  delete: "を削除",
  archive: "をアーカイブ",
  restore: "をアーカイブから復元",
} as const;

const LINK_STYLE = "font-medium text-foreground underline underline-offset-2";

const taskUpdateText = (
  update: TaskUpdateField,
  taskName: ReactNode,
  isCurrentTask: boolean,
) => {
  const subject = isCurrentTask ? "このタスク" : <>タスク「{taskName}」</>;
  switch (update.field) {
    case "name":
      return (
        <>
          {isCurrentTask ? "このタスク" : "タスク"}の名前を「{update.before}
          」から「{taskName}」に変更
        </>
      );
    case "description":
      return <>{subject}の説明を更新</>;
    case "progressNote":
      return <>{subject}の進捗メモを更新</>;
    case "dueDate":
      return (
        <>
          {subject}の完了期限を
          {update.after === null ? "削除" : `「${update.after}」に変更`}
        </>
      );
    case "environment":
      return <>{subject}の環境を変更</>;
    case "tags":
      return <>{subject}のタグを更新</>;
    case "snooze":
      return update.until === null ? (
        <>{subject}のスヌーズを解除</>
      ) : (
        <>
          {subject}を {formatDateTime(update.until)} までスヌーズ
          {update.target !== null &&
            `（終了後の状態は「${TASK_STATUS_LABELS[update.target]}」）`}
        </>
      );
  }
};

const ChangeText = ({
  change,
  currentTaskId,
}: {
  change: TaskChange;
  currentTaskId?: string | null | undefined;
}) => {
  const taskLinks = useContext(TaskLinksContext);
  const { task } = change;
  const isCurrentTask = currentTaskId != null && task.id === currentTaskId;
  const taskName =
    !isCurrentTask &&
    taskLinks?.known.has(task.id) === true &&
    !(change.kind === "task" && change.action === "delete") ? (
      <a
        className={LINK_STYLE}
        href={taskLinks.href(task.id)}
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
            return;
          event.preventDefault();
          taskLinks.onOpen(task.id);
        }}
      >
        {task.name}
      </a>
    ) : (
      task.name
    );
  if (
    change.kind === "task" &&
    change.action === "update" &&
    change.fields?.length
  ) {
    return change.fields.map((field) => (
      <div key={field.field}>
        {taskUpdateText(field, taskName, isCurrentTask)}
      </div>
    ));
  }
  let detail: ReactNode;
  switch (change.kind) {
    case "task":
      detail = TASK_ACTIONS[change.action];
      break;
    case "status":
      detail = (
        <>
          の状態を「{TASK_STATUS_LABELS[change.before]}」から「
          {TASK_STATUS_LABELS[change.after]}」に変更
        </>
      );
      break;
    case "link": {
      const { link } = change;
      const label = link.label ?? link.url;
      const linkName =
        change.action !== "remove" && isHttpUrl(link.url) ? (
          <a
            className={LINK_STYLE}
            href={link.url}
            target="_blank"
            rel="noreferrer"
          >
            <GitHubStatusIcon url={link.url} variant="inline" />
            {label}
          </a>
        ) : (
          label
        );
      detail =
        change.action === "remove" ? (
          <>から関連リンク「{linkName}」を削除</>
        ) : (
          <>
            の関連リンク「{linkName}」を
            {change.action === "add" ? "追加" : "更新"}
          </>
        );
      break;
    }
    case "checklist":
      detail = (
        <>
          のチェック項目「{change.name}」を
          {change.action === "add"
            ? "追加"
            : change.action === "remove"
              ? "削除"
              : "更新"}
        </>
      );
      break;
  }
  return (
    <>
      {isCurrentTask ? "このタスク" : <>タスク「{taskName}」</>}
      {detail}
    </>
  );
};

const COSENSE_ACTIONS = {
  create: "を作成",
  update: "を更新",
  edit: "を編集",
  delete: "を削除",
} as const;

const ExternalLink = ({
  url,
  children,
}: {
  url: string | undefined;
  children: ReactNode;
}) =>
  url !== undefined && isHttpUrl(url) ? (
    <a className={LINK_STYLE} href={url} target="_blank" rel="noreferrer">
      {children}
    </a>
  ) : (
    children
  );

const missingTab = "タブはもう閉じられています。";
const failedTab =
  "Chrome を操作できませんでした。オートメーションの許可を確認してください。";

const ChromeChange = ({
  change,
}: {
  change: Extract<ExternalChange, { kind: "chrome" }>;
}) => {
  const chrome = useContext(ChromeFocusContext);
  const key = `monet:chrome-reopened:${change.tabId}:${change.url}`;
  const [error, setError] = useState("");
  return (
    <>
      Chrome で「
      <a
        className={LINK_STYLE}
        data-native-open=""
        href={change.url}
        title={change.fullTitle}
        target="_blank"
        rel="noreferrer"
        onClick={async (event) => {
          if (
            !chrome ||
            event.button !== 0 ||
            event.metaKey ||
            event.ctrlKey ||
            event.shiftKey ||
            event.altKey
          )
            return;
          event.preventDefault();
          setError("");
          const saved = Number(localStorage.getItem(key));
          const tabId =
            Number.isSafeInteger(saved) && saved > 0 ? saved : change.tabId;
          const status = await chrome.focusTab({ tabId }).catch(() => "failed");
          if (status === "missing") {
            if (localStorage.getItem(key) === String(tabId))
              localStorage.removeItem(key);
            setError(missingTab);
          } else if (status !== "focused") setError(failedTab);
        }}
      >
        {change.title}
      </a>
      」を開く
      {error && (
        <span className="block" role="status">
          {error}
          <a
            className={LINK_STYLE}
            data-native-open=""
            href={change.url}
            target="_blank"
            rel="noreferrer"
            onClick={async (event) => {
              if (
                event.button !== 0 ||
                event.metaKey ||
                event.ctrlKey ||
                event.shiftKey ||
                event.altKey
              )
                return;
              if (!chrome || error !== missingTab) {
                setError("");
                return;
              }
              event.preventDefault();
              const id = await chrome
                .openTab({ url: change.url })
                .catch(() => null);
              if (id === null) setError(failedTab);
              else {
                localStorage.setItem(key, String(id));
                setError("");
              }
            }}
          >
            新しいタブで開く
          </a>
        </span>
      )}
    </>
  );
};

const ExternalChangeText = ({ change }: { change: ExternalChange }) => {
  if (change.kind === "chrome")
    return <ChromeChange change={change} key={change.url} />;
  if (change.kind === "cosense") {
    const where =
      change.project === undefined ? "Cosense" : `Cosense（${change.project}）`;
    return (
      <>
        {where}のページ「
        <ExternalLink url={change.url}>{change.title}</ExternalLink>」
        {COSENSE_ACTIONS[change.action]}
        {change.previousTitle !== undefined &&
          `（タイトルを「${change.previousTitle}」から変更）`}
      </>
    );
  }
  const channel =
    change.channel === null
      ? "DM"
      : change.channel === undefined
        ? undefined
        : `#${change.channel}`;
  // 「Slack の #dev-team に」のように、英数字で終わるときは「に」の前を空ける
  const where = `Slack${channel === undefined ? "" : ` の ${channel}`}${
    change.threadReply ? " のスレッド" : ""
  }`.replace(/[\x21-\x7e]$/, "$& ");
  return change.action === "draft" ? (
    <>
      {where}に<ExternalLink url={change.url}>下書き</ExternalLink>を作成
    </>
  ) : (
    <>
      {where}に<ExternalLink url={change.url}>メッセージ</ExternalLink>を送信
    </>
  );
};

type AnswerChange =
  | { id: string; kind: "task"; data: TaskChange }
  | { id: string; kind: "external"; data: ExternalChange };

/** 回答で確定した変更（monet のタスクと、外部のサービス）を、起きた順に並べる。 */
const answerChangesOf = (message: ChatUIMessage): AnswerChange[] => {
  const context = externalChangeContext(message.parts);
  return message.parts.flatMap((part, index): AnswerChange[] => {
    if (part.type === "data-task-change") {
      return [
        { id: `${message.id}-${part.id}`, kind: "task", data: part.data },
      ];
    }
    return externalChangesOfPart(part, context).map((data, n) => ({
      id: `${message.id}-${index}-${n}`,
      kind: "external",
      data,
    }));
  });
};

const ChangeList = ({
  changes,
  currentTaskId,
}: {
  changes: readonly AnswerChange[];
  currentTaskId?: string | null | undefined;
}) => {
  if (changes.length === 0) return null;
  return (
    <ul
      aria-label="回答での変更"
      className="ml-1.5 flex flex-col gap-1.5 border-l py-1 text-muted-foreground text-sm"
    >
      {changes.map((change) => (
        <li className="relative pl-4 [overflow-wrap:anywhere]" key={change.id}>
          <Circle
            aria-hidden
            className="absolute top-1 -left-1.5 size-3 rounded-full bg-background p-0.5"
          />
          {change.kind === "task" ? (
            <ChangeText change={change.data} currentTaskId={currentTaskId} />
          ) : (
            <ExternalChangeText change={change.data} />
          )}
        </li>
      ))}
    </ul>
  );
};

const ChangeDisclosure = ({
  changes,
  currentTaskId,
  defaultOpen = false,
  before,
  rowClassName,
}: {
  changes: readonly AnswerChange[];
  currentTaskId?: string | null | undefined;
  defaultOpen?: boolean;
  before?: ReactNode;
  rowClassName?: string | undefined;
}) => {
  const [open, setOpen] = useState<boolean | undefined>(() =>
    changes.length > 0 ? defaultOpen : undefined,
  );
  // 生成中に変更が 0 件から初めて増えたときの初期開閉状態を確定する（#694）
  if (open === undefined && changes.length > 0) {
    setOpen(defaultOpen);
  }
  const isOpen = open ?? (changes.length > 0 ? defaultOpen : false);
  const listId = useId();
  return (
    <>
      <div
        className={cn(
          "flex flex-wrap items-center gap-1 empty:hidden",
          rowClassName,
        )}
      >
        {before}
        {changes.length > 0 && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 text-muted-foreground"
            aria-expanded={isOpen}
            aria-controls={listId}
            onClick={() => setOpen(!isOpen)}
          >
            <History aria-hidden className="size-3.5" />
            {changes.length}件の変更
          </Button>
        )}
      </div>
      {changes.length > 0 && (
        <div id={listId} hidden={!isOpen}>
          {isOpen && (
            <ChangeList changes={changes} currentTaskId={currentTaskId} />
          )}
        </div>
      )}
    </>
  );
};

export const AnswerTaskChanges = ({
  message,
  currentTaskId,
  before,
}: {
  message: ChatUIMessage;
  currentTaskId?: string | null | undefined;
  before?: ReactNode;
}) => {
  const changes = answerChangesOf(message);
  if (changes.length === 0 && before === undefined) return null;
  return (
    <ChangeDisclosure
      changes={changes}
      currentTaskId={currentTaskId}
      defaultOpen={changes.length <= 3}
      before={before}
      rowClassName={before === undefined ? undefined : "gap-2"}
    />
  );
};

export const CollapsedAnswerActions = ({
  answers,
  branchControl,
  currentTaskId,
}: {
  answers: readonly ChatUIMessage[];
  branchControl: ReactNode;
  currentTaskId?: string | null | undefined;
}) => (
  <ChangeDisclosure
    changes={answers.flatMap(answerChangesOf)}
    currentTaskId={currentTaskId}
    before={branchControl}
  />
);
