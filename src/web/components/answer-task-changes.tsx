import { Circle, History } from "lucide-react";
import { type ReactNode, useContext, useId, useState } from "react";
import type { ChatUIMessage } from "../../chat/chat-service.ts";
import type { TaskChange, TaskUpdateField } from "../../task/changes.ts";
import { TaskLinksContext } from "../lib/task-links.ts";
import { formatDateTime, TASK_STATUS_LABELS } from "../lib/task-status.ts";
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

const taskUpdateText = (update: TaskUpdateField, taskName: ReactNode) => {
  switch (update.field) {
    case "name":
      return (
        <>
          タスクの名前を「{update.before}」から「{taskName}」に変更
        </>
      );
    case "description":
      return <>タスク「{taskName}」の説明を更新</>;
    case "progressNote":
      return <>タスク「{taskName}」の進捗メモを更新</>;
    case "dueDate":
      return (
        <>
          タスク「{taskName}」の完了期限を
          {update.after === null ? "削除" : `「${update.after}」に変更`}
        </>
      );
    case "environment":
      return <>タスク「{taskName}」の環境を変更</>;
    case "tags":
      return <>タスク「{taskName}」のタグを更新</>;
    case "snooze":
      return update.until === null ? (
        <>タスク「{taskName}」のスヌーズを解除</>
      ) : (
        <>
          タスク「{taskName}」を {formatDateTime(update.until)} までスヌーズ
          {update.target !== null &&
            `（終了後の状態は「${TASK_STATUS_LABELS[update.target]}」）`}
        </>
      );
  }
};

const ChangeText = ({ change }: { change: TaskChange }) => {
  const taskLinks = useContext(TaskLinksContext);
  const { task } = change;
  const taskName =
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
      <div key={field.field}>{taskUpdateText(field, taskName)}</div>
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
          {change.action === "add" ? "追加" : "更新"}
        </>
      );
      break;
  }
  return (
    <>
      タスク「{taskName}」{detail}
    </>
  );
};

const taskChangesOf = (message: ChatUIMessage) =>
  message.parts
    .filter((part) => part.type === "data-task-change")
    .map((part) => ({ id: `${message.id}-${part.id}`, data: part.data }));

const TaskChangeList = ({
  changes,
}: {
  changes: ReturnType<typeof taskChangesOf>;
}) => {
  if (changes.length === 0) return null;
  return (
    <ul
      aria-label="タスクの変更"
      className="ml-1.5 flex flex-col gap-1.5 border-l py-1 text-muted-foreground text-sm"
    >
      {changes.map((part) => (
        <li className="relative pl-4 [overflow-wrap:anywhere]" key={part.id}>
          <Circle
            aria-hidden
            className="absolute top-1 -left-1.5 size-3 rounded-full bg-background p-0.5"
          />
          <ChangeText change={part.data} />
        </li>
      ))}
    </ul>
  );
};

export const AnswerTaskChanges = ({ message }: { message: ChatUIMessage }) => (
  <TaskChangeList changes={taskChangesOf(message)} />
);

export const CollapsedAnswerActions = ({
  answers,
  branchControl,
}: {
  answers: readonly ChatUIMessage[];
  branchControl: ReactNode;
}) => {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const changes = answers.flatMap(taskChangesOf);
  return (
    <>
      <div className="flex items-center gap-1 empty:hidden">
        {branchControl}
        {changes.length > 0 && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 text-muted-foreground"
            aria-expanded={open}
            aria-controls={listId}
            onClick={() => setOpen(!open)}
          >
            <History aria-hidden className="size-3.5" />
            {changes.length}件の変更
          </Button>
        )}
      </div>
      {changes.length > 0 && (
        <div id={listId} hidden={!open}>
          {open && <TaskChangeList changes={changes} />}
        </div>
      )}
    </>
  );
};
