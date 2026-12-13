import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChatUIMessage } from "../../src/chat/chat-service.ts";
import type { TaskChange } from "../../src/task/changes.ts";
import { AnswerTaskChanges } from "../../src/web/components/answer-task-changes.tsx";
import { TaskLinksContext } from "../../src/web/lib/task-links.ts";
import { formatDateTime } from "../../src/web/lib/task-status.ts";

const TASK_A = { id: "task-a", name: "長いタイトルのタスクA" };
const TASK_B = { id: "task-b", name: "別のタスクB" };

const taskLinks = {
  known: new Set([TASK_A.id, TASK_B.id]),
  href: (taskId: string) => `/t/${taskId}`,
  onOpen: () => {},
};

const messageWith = (...changes: TaskChange[]): ChatUIMessage => ({
  id: "msg-1",
  role: "assistant",
  parts: changes.map((data, index) => ({
    type: "data-task-change" as const,
    id: `chg-${index}`,
    data,
  })),
});

const renderChanges = (
  changes: TaskChange[],
  currentTaskId: string | null | undefined,
) =>
  renderToStaticMarkup(
    <TaskLinksContext.Provider value={taskLinks}>
      <AnswerTaskChanges
        message={messageWith(...changes)}
        currentTaskId={currentTaskId}
      />
    </TaskLinksContext.Provider>,
  );

describe("AnswerTaskChanges (#792)", () => {
  test("スレッドが属するタスクへの変更は「このタスク」と表示し、リンクにしない", () => {
    const snoozeUntil = "2099-01-02T09:30:00+09:00";
    const formattedUntil = formatDateTime(snoozeUntil);

    const statusHtml = renderChanges(
      [
        {
          kind: "status",
          task: TASK_A,
          before: "in_progress",
          after: "done",
        },
      ],
      TASK_A.id,
    );
    expect(statusHtml).toContain(
      "このタスクの状態を「進行中」から「完了」に変更",
    );
    expect(statusHtml).not.toContain(TASK_A.name);
    expect(statusHtml).not.toContain(`href="/t/${TASK_A.id}"`);

    const fieldsHtml = renderChanges(
      [
        {
          kind: "task",
          action: "update",
          task: { id: TASK_A.id, name: "新しい名前" },
          fields: [
            { field: "name", before: "古い名前" },
            { field: "description" },
            { field: "progressNote" },
            { field: "dueDate", after: "2099-01-02" },
            { field: "dueDate", after: null },
            { field: "environment" },
            { field: "tags" },
            { field: "snooze", until: snoozeUntil, target: "needs_review" },
            { field: "snooze", until: null, target: null },
          ],
        },
      ],
      TASK_A.id,
    );
    expect(fieldsHtml).toContain(
      "このタスクの名前を「古い名前」から「新しい名前」に変更",
    );
    expect(fieldsHtml).toContain("このタスクの説明を更新");
    expect(fieldsHtml).toContain("このタスクの進捗メモを更新");
    expect(fieldsHtml).toContain("このタスクの完了期限を「2099-01-02」に変更");
    expect(fieldsHtml).toContain("このタスクの完了期限を削除");
    expect(fieldsHtml).toContain("このタスクの環境を変更");
    expect(fieldsHtml).toContain("このタスクのタグを更新");
    expect(fieldsHtml).toContain(
      `このタスクを ${formattedUntil} までスヌーズ（終了後の状態は「要確認」）`,
    );
    expect(fieldsHtml).toContain("このタスクのスヌーズを解除");
    expect(fieldsHtml).not.toContain(`href="/t/${TASK_A.id}"`);

    const linkHtml = renderChanges(
      [
        {
          kind: "link",
          action: "add",
          task: TASK_A,
          link: { url: "https://example.com/spec", label: "仕様書" },
        },
        {
          kind: "link",
          action: "update",
          task: TASK_A,
          link: { url: "https://example.com/spec", label: "最新仕様書" },
        },
        {
          kind: "link",
          action: "remove",
          task: TASK_A,
          link: { url: "https://example.com/spec", label: "最新仕様書" },
        },
      ],
      TASK_A.id,
    );
    expect(linkHtml).toContain("このタスクの関連リンク「");
    expect(linkHtml).toContain(">仕様書</a>」を追加");
    expect(linkHtml).toContain(">最新仕様書</a>」を更新");
    expect(linkHtml).toContain("このタスクから関連リンク「最新仕様書」を削除");

    const checklistHtml = renderChanges(
      [
        { kind: "checklist", action: "add", task: TASK_A, name: "確認する" },
        { kind: "checklist", action: "update", task: TASK_A, name: "確認する" },
      ],
      TASK_A.id,
    );
    expect(checklistHtml).toContain(
      "このタスクのチェック項目「確認する」を追加",
    );
    expect(checklistHtml).toContain(
      "このタスクのチェック項目「確認する」を更新",
    );

    const actionsHtml = renderChanges(
      [
        { kind: "task", action: "create", task: TASK_A },
        { kind: "task", action: "update", task: TASK_A },
        { kind: "task", action: "delete", task: TASK_A },
      ],
      TASK_A.id,
    );
    expect(actionsHtml).toContain("このタスクを作成");
    expect(actionsHtml).toContain("このタスクを更新");
    expect(actionsHtml).toContain("このタスクを削除");

    const archiveHtml = renderChanges(
      [
        { kind: "task", action: "archive", task: TASK_A },
        { kind: "task", action: "restore", task: TASK_A },
      ],
      TASK_A.id,
    );
    expect(archiveHtml).toContain("このタスクをアーカイブ");
    expect(archiveHtml).toContain("このタスクをアーカイブから復元");
  });

  test("別のタスクへの変更や未所属スレッドではタスクのタイトルとリンクを表示する", () => {
    const otherTaskHtml = renderChanges(
      [
        {
          kind: "status",
          task: TASK_B,
          before: "not_started",
          after: "in_progress",
        },
        {
          kind: "task",
          action: "update",
          task: { id: TASK_B.id, name: "新しい別タスク" },
          fields: [{ field: "name", before: TASK_B.name }],
        },
      ],
      TASK_A.id,
    );
    expect(otherTaskHtml).toContain(`href="/t/${TASK_B.id}"`);
    expect(otherTaskHtml).toContain(
      `>${TASK_B.name}</a>」の状態を「未着手」から「進行中」に変更`,
    );
    expect(otherTaskHtml).toContain(`タスクの名前を「${TASK_B.name}」から「<a`);
    expect(otherTaskHtml).not.toContain("このタスク");

    const unassignedHtml = renderChanges(
      [
        {
          kind: "status",
          task: TASK_A,
          before: "in_progress",
          after: "done",
        },
      ],
      null,
    );
    expect(unassignedHtml).toContain(`href="/t/${TASK_A.id}"`);
    expect(unassignedHtml).toContain(
      `>${TASK_A.name}</a>」の状態を「進行中」から「完了」に変更`,
    );
    expect(unassignedHtml).not.toContain("このタスク");
  });

  test("before を渡すとアクション行と同じ flex-wrap 行に「N件の変更」ボタンを並べ、一覧はその下に出す（#785）", () => {
    const html = renderToStaticMarkup(
      <TaskLinksContext.Provider value={taskLinks}>
        <AnswerTaskChanges
          message={messageWith({
            kind: "status",
            task: TASK_A,
            before: "not_started",
            after: "in_progress",
          })}
          currentTaskId={TASK_A.id}
          before={<button type="button">回答をコピー</button>}
        />
      </TaskLinksContext.Provider>,
    );
    expect(html).toContain("flex-wrap");
    const copyIndex = html.indexOf("回答をコピー");
    const toggleIndex = html.indexOf("1件の変更");
    const listIndex = html.indexOf('aria-label="回答での変更"');
    expect(copyIndex).toBeGreaterThan(-1);
    expect(toggleIndex).toBeGreaterThan(copyIndex);
    expect(listIndex).toBeGreaterThan(toggleIndex);
    // コピーボタンと「1件の変更」ボタンの間に閉じ </div> が挟まらない（同じ行コンテナ内）
    expect(html.slice(copyIndex, toggleIndex)).not.toContain("</div>");

    // 変更が 0 件でも before はそのまま描画し、変更ボタンと一覧は出さない
    const noChangeHtml = renderToStaticMarkup(
      <AnswerTaskChanges
        message={{ id: "msg-0", role: "assistant", parts: [] }}
        before={<button type="button">回答をコピー</button>}
      />,
    );
    expect(noChangeHtml).toContain("回答をコピー");
    expect(noChangeHtml).not.toContain("件の変更");
    expect(noChangeHtml).not.toContain('aria-label="回答での変更"');
  });

  test("Chrome のタブの行は「Chrome で「〈タイトル〉」を開く」になり、短縮時だけ title 属性を付ける（#783）", () => {
    const longTitle =
      "No.39637：12月利用分_カード利用報告_14,200円 | バクラク申請・経費精算";
    const chromeMessage: ChatUIMessage = {
      id: "msg-chrome",
      role: "assistant",
      parts: [
        {
          type: "dynamic-tool",
          toolName: "mcp__claude-in-chrome__navigate",
          toolCallId: "c1",
          state: "output-available",
          input: { tabId: 1, url: "https://app.example.com/requests/39637" },
          output: "OK",
        },
        {
          type: "dynamic-tool",
          toolName: "mcp__claude-in-chrome__get_page_text",
          toolCallId: "c2",
          state: "output-available",
          input: { tabId: 1 },
          output: `Title: ${longTitle}\nURL: https://app.example.com/requests/39637\n\n本文`,
        },
        {
          type: "dynamic-tool",
          toolName: "mcp__claude-in-chrome__navigate",
          toolCallId: "c3",
          state: "output-available",
          input: {
            tabId: 2,
            url: "https://p.secure.freee.co.jp/approval_requests#/approvals",
          },
          output: "OK",
        },
      ],
    };
    const html = renderToStaticMarkup(
      <AnswerTaskChanges message={chromeMessage} />,
    );
    expect(html).toContain("Chrome で「");
    expect(html).not.toContain("Chrome のタブで「");
    expect(html).toContain(`title="${longTitle}"`);
    expect(html).toContain(">No.39637：12月利用分_カード利用報告_14,200円</a>");
    expect(html).toContain(">p.secure.freee.co.jp/approval_requests</a>");
  });
});
