/** Claude Code の作業手順ツール（#635）。Monet のタスクとは別に、回答内の進捗を表示する。 */
export const CLAUDE_WORK_PLAN_TOOLS: ReadonlySet<string> = new Set([
  "TaskCreate",
  "TaskUpdate",
  "TaskList",
  "TaskGet",
  "TodoWrite",
]);

export type WorkPlanStatus = "pending" | "in_progress" | "completed";

export type WorkPlanItem = {
  id: string;
  subject: string;
  activeForm?: string | undefined;
  status: WorkPlanStatus;
};

type ToolPart = {
  type: string;
  toolName?: string;
  state?: string;
  input?: unknown;
  output?: unknown;
};

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;

const string = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

const statusOf = (value: unknown): WorkPlanStatus | undefined =>
  value === "pending" || value === "in_progress" || value === "completed"
    ? value
    : undefined;

const itemOf = (value: unknown): WorkPlanItem | undefined => {
  const item = record(value);
  const id = string(item?.id);
  const subject = string(item?.subject);
  const status = statusOf(item?.status);
  return id && subject && status
    ? { id, subject, status, activeForm: string(item?.activeForm) }
    : undefined;
};

/** 保存とストリーミングで同じツールパーツから、回答の最後の作業手順を組み立てる。 */
export const claudeWorkPlanOf = (
  parts: readonly ToolPart[],
): WorkPlanItem[] => {
  const items = new Map<string, WorkPlanItem>();
  for (const part of parts) {
    if (
      part.type !== "dynamic-tool" ||
      part.state !== "output-available" ||
      part.toolName === undefined ||
      !CLAUDE_WORK_PLAN_TOOLS.has(part.toolName)
    ) {
      continue;
    }
    const input = record(part.input);
    const output = record(part.output);
    switch (part.toolName) {
      case "TaskCreate": {
        const task = record(output?.task);
        const legacy = /^Task #([^ ]+) created successfully: ([^\n]+)/.exec(
          string(part.output) ?? "",
        );
        const id = string(task?.id) ?? legacy?.[1];
        const subject = string(task?.subject) ?? string(input?.subject);
        if (id && subject) {
          items.set(id, {
            id,
            subject,
            activeForm: string(input?.activeForm ?? input?.active_form),
            status: "pending",
          });
        }
        break;
      }
      case "TaskUpdate": {
        const legacy = /^Updated task #([^ ]+)/.exec(string(part.output) ?? "");
        const id = string(output?.taskId) ?? legacy?.[1];
        const current = id === undefined ? undefined : items.get(id);
        if (
          current === undefined ||
          (output?.success !== true && legacy === null)
        ) {
          break;
        }
        const status = record(output?.statusChange)?.to ?? input?.status;
        if (status === "deleted") {
          items.delete(current.id);
          break;
        }
        items.set(current.id, {
          ...current,
          subject: string(input?.subject) ?? current.subject,
          activeForm:
            string(input?.activeForm ?? input?.active_form) ??
            current.activeForm,
          status: statusOf(status) ?? current.status,
        });
        break;
      }
      case "TaskList": {
        if (!Array.isArray(output?.tasks)) break;
        const listed = output.tasks
          .map(itemOf)
          .filter((item) => item !== undefined)
          .map((item) => ({
            ...item,
            activeForm: item.activeForm ?? items.get(item.id)?.activeForm,
          }));
        items.clear();
        for (const item of listed) items.set(item.id, item);
        break;
      }
      case "TaskGet": {
        const item = itemOf(output?.task);
        if (item !== undefined) {
          items.set(item.id, {
            ...item,
            activeForm: item.activeForm ?? items.get(item.id)?.activeForm,
          });
        }
        break;
      }
      case "TodoWrite": {
        const todos = output?.newTodos ?? input?.todos;
        if (!Array.isArray(todos)) break;
        items.clear();
        for (const [index, value] of todos.entries()) {
          const todo = record(value);
          const subject = string(todo?.content);
          const status = statusOf(todo?.status);
          if (!subject || !status) continue;
          const id = String(index);
          items.set(id, {
            id,
            subject,
            activeForm: string(todo?.activeForm ?? todo?.active_form),
            status,
          });
        }
        break;
      }
    }
  }
  return [...items.values()];
};
