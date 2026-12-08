import { expect, test } from "bun:test";
import { claudeWorkPlanOf } from "../../src/chat/claude-work-plan.ts";

const tool = (toolName: string, input: unknown, output: unknown) => ({
  type: "dynamic-tool",
  state: "output-available",
  toolName,
  input,
  output,
});

test("TaskCreate の応答 ID で手順を更新し、失敗した更新は反映しない", () => {
  const create = tool(
    "TaskCreate",
    { subject: "資料を確認", activeForm: "資料を確認中" },
    { task: { id: "12", subject: "資料を確認" } },
  );
  const second = tool(
    "TaskCreate",
    { subject: "補足を書く" },
    "Task #13 created successfully: 補足を書く",
  );
  const update = tool(
    "TaskUpdate",
    { task_id: "12", subject: "仕様を読む", active_form: "仕様を確認中" },
    { success: true, taskId: "12", statusChange: { to: "in_progress" } },
  );
  const failure = tool(
    "TaskUpdate",
    { taskId: "12", status: "deleted" },
    { success: false, taskId: "12" },
  );
  expect(claudeWorkPlanOf([create, second, update, failure])).toEqual([
    {
      id: "12",
      subject: "仕様を読む",
      status: "in_progress",
      activeForm: "仕様を確認中",
    },
    {
      id: "13",
      subject: "補足を書く",
      status: "pending",
      activeForm: undefined,
    },
  ]);
  expect(
    claudeWorkPlanOf([
      create,
      second,
      update,
      tool(
        "TaskUpdate",
        { taskId: "13", status: "deleted" },
        { success: true, taskId: "13" },
      ),
      tool(
        "TaskUpdate",
        { taskId: "12", status: "completed" },
        { success: true, taskId: "12" },
      ),
    ]),
  ).toMatchObject([{ id: "12", subject: "仕様を読む", status: "completed" }]);
});

test("TodoWrite は新しい一覧で置き換え、空の一覧で消える", () => {
  const first = tool(
    "TodoWrite",
    {
      todos: [
        { content: "調査", status: "in_progress", activeForm: "調査中" },
        { content: "報告", status: "pending" },
      ],
    },
    "Todos have been modified successfully.",
  );
  const second = tool(
    "TodoWrite",
    {},
    { newTodos: [{ content: "調査", status: "completed" }] },
  );
  const clear = tool(
    "TodoWrite",
    { todos: [] },
    "Todos have been modified successfully.",
  );
  expect(claudeWorkPlanOf([first])).toHaveLength(2);
  expect(claudeWorkPlanOf([first, second])).toMatchObject([
    { subject: "調査", status: "completed" },
  ]);
  expect(claudeWorkPlanOf([first, second, clear])).toEqual([]);
});

test("TaskList で以前に作成された手順を読み込み、その後の状態を反映する", () => {
  const list = tool(
    "TaskList",
    {},
    { tasks: [{ id: "1", subject: "調査", status: "pending" }] },
  );
  const update = tool(
    "TaskUpdate",
    { taskId: "1", status: "in_progress" },
    { success: true, taskId: "1" },
  );
  expect(claudeWorkPlanOf([list, update])).toMatchObject([
    { subject: "調査", status: "in_progress" },
  ]);
});
