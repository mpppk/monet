import { describe, expect, test } from "bun:test";
import type { DynamicToolUIPart } from "ai";
import { renderToString } from "react-dom/server";
import { TASK_TOOL_NAMES } from "../../src/task/tool-names.ts";
import { ApprovalCard } from "../../src/web/components/approval-card.tsx";
import { ToolCard } from "../../src/web/components/tool-card.tsx";
import {
  collectEditedRelationGraphLinks,
  extractRelationGraphLink,
  outputToText,
  simpleDiff,
  summarizeToolInput,
  toolLabel,
  truncate,
} from "../../src/web/lib/tool-display.ts";
import { WIKI_TOOL_NAMES } from "../../src/wiki/tool-names.ts";

describe("summarizeToolInput", () => {
  test.each([
    ["Bash", { command: "ls -la", description: "List" }, "ls -la"],
    ["Read", { file_path: "/a/b.ts" }, "/a/b.ts"],
    ["Edit", { file_path: "/a/b.ts", old_string: "x" }, "/a/b.ts"],
    ["Grep", { pattern: "TODO" }, "TODO"],
    ["WebFetch", { url: "https://example.com" }, "https://example.com"],
    ["WebSearch", { query: "bun" }, "bun"],
    ["Unknown", { description: "何か" }, "何か"],
    ["Bash", null, ""],
  ] as const)("%s", (toolName, input, expected) => {
    expect(summarizeToolInput(toolName, input)).toBe(expected);
  });
});

describe("simpleDiff", () => {
  test("共通の前後は context、間を removed / added にする", () => {
    expect(simpleDiff("a\nb\nc", "a\nB\nB2\nc")).toEqual([
      { kind: "context", text: "a" },
      { kind: "removed", text: "b" },
      { kind: "added", text: "B" },
      { kind: "added", text: "B2" },
      { kind: "context", text: "c" },
    ]);
  });

  test("同じなら context だけ", () => {
    expect(simpleDiff("a", "a")).toEqual([{ kind: "context", text: "a" }]);
  });
});

describe("truncate / outputToText", () => {
  test("長い出力は省略する", () => {
    expect(truncate("abcdef", 3)).toEqual({ text: "abc", truncated: true });
    expect(truncate("ab", 3)).toEqual({ text: "ab", truncated: false });
  });
  test("文字列以外は JSON にする", () => {
    expect(outputToText("x")).toBe("x");
    expect(outputToText({ a: 1 })).toBe('{\n  "a": 1\n}');
  });
});

describe("ToolCard", () => {
  const base = {
    type: "dynamic-tool",
    toolName: "Bash",
    toolCallId: "t1",
    input: { command: "touch a.txt" },
  } as const;

  test("完了したツールは入力と出力を表示する", () => {
    const html = renderToString(
      <ToolCard
        part={
          {
            ...base,
            state: "output-available",
            output: "done",
          } as DynamicToolUIPart
        }
      />,
    );
    expect(html).toContain("touch a.txt");
    expect(html).toContain("done");
    expect(html).toContain('aria-label="完了"');
  });

  test("拒否されたツールは拒否として表示する", () => {
    const html = renderToString(
      <ToolCard
        part={
          {
            ...base,
            state: "output-error",
            errorText: "ユーザーが拒否しました。",
          } as DynamicToolUIPart
        }
      />,
    );
    expect(html).toContain('aria-label="拒否"');
  });

  test("Edit は差分で表示する", () => {
    const html = renderToString(
      <ToolCard
        part={
          {
            type: "dynamic-tool",
            toolName: "Edit",
            toolCallId: "t2",
            state: "input-available",
            input: {
              file_path: "/a.ts",
              old_string: "const a = 1;",
              new_string: "const a = 2;",
            },
          } as DynamicToolUIPart
        }
      />,
    );
    expect(html).toContain("- <!-- -->const a = 1;");
    expect(html).toContain("+ <!-- -->const a = 2;");
    expect(html).toContain('aria-label="実行中"');
  });

  test("スヌーズのツールの見出しに、終了日時と終了後の状態を出す（#458）", () => {
    const until = new Date(2026, 11, 11, 12, 0);
    const now = new Date();
    const day = `12/11（金）12:00`;
    const label =
      until.getFullYear() === now.getFullYear() ? day : `2026/${day}`;
    expect(
      summarizeToolInput(TASK_TOOL_NAMES.snoozeTask, {
        until: until.toISOString(),
        resume_status: "needs_review",
      }),
    ).toBe(`${label} までスヌーズ（終了後: 要確認）`);
    expect(
      summarizeToolInput(TASK_TOOL_NAMES.snoozeTask, {
        until: until.toISOString(),
      }),
    ).toBe(`${label} までスヌーズ（終了後: スヌーズ前の状態）`);
    expect(
      summarizeToolInput(TASK_TOOL_NAMES.snoozeTask, { cancel: true }),
    ).toBe("スヌーズを解除");
    expect(summarizeToolInput(TASK_TOOL_NAMES.snoozeTask, { until: "x" })).toBe(
      "スヌーズ",
    );
  });

  test("タスクのアーカイブ・削除ツールの説明と削除承認の表示（#415）", () => {
    expect(
      summarizeToolInput(TASK_TOOL_NAMES.archiveTask, { archived: true }),
    ).toBe("アーカイブ");
    expect(
      summarizeToolInput(TASK_TOOL_NAMES.archiveTask, { archived: false }),
    ).toBe("アーカイブから復元");
    expect(summarizeToolInput(TASK_TOOL_NAMES.deleteTask, {})).toContain(
      "削除",
    );

    const html = renderToString(
      <ApprovalCard
        approval={{
          approvalId: "req-1",
          toolName: TASK_TOOL_NAMES.deleteTask,
          toolUseId: "toolu_1",
          displayName: undefined,
          description: undefined,
          input: {},
          status: "pending",
        }}
        onRespond={async () => {}}
      />,
    );
    expect(html).toContain("タスク: 削除");
    expect(html).toContain("この操作は取り消せません");
    expect(html).toContain("削除を許可");
  });

  test("図ツールのラベルと結果リンクを表示し、不正な URL は無視する", () => {
    expect(toolLabel(WIKI_TOOL_NAMES.createVisualization)).toBe(
      "Wiki: 図を新規保存",
    );
    expect(toolLabel(WIKI_TOOL_NAMES.updateVisualization)).toBe(
      "Wiki: 図を更新",
    );
    expect(toolLabel(WIKI_TOOL_NAMES.deleteVisualization)).toBe(
      "Wiki: 図を削除",
    );
    expect(
      summarizeToolInput(WIKI_TOOL_NAMES.createVisualization, {
        noteId: "note-1",
        data: { kind: "relation", title: "オンボーディング方針" },
      }),
    ).toBe("オンボーディング方針");

    const url = "/t/task-1/wiki/note-1?graph=graph-1";
    const output = JSON.stringify({
      id: "graph-1",
      title: "オンボーディング方針",
      url,
    });
    expect(
      extractRelationGraphLink(WIKI_TOOL_NAMES.createVisualization, output),
    ).toEqual({ url, title: "オンボーディング方針" });
    expect(
      extractRelationGraphLink(
        WIKI_TOOL_NAMES.createVisualization,
        JSON.stringify({ url: "https://example.com/?graph=1" }),
      ),
    ).toBeUndefined();

    const html = renderToString(
      <ToolCard
        part={
          {
            type: "dynamic-tool",
            toolName: WIKI_TOOL_NAMES.createVisualization,
            toolCallId: "t-graph",
            state: "output-available",
            input: {
              noteId: "note-1",
              data: { kind: "relation", title: "オンボーディング方針" },
            },
            output,
          } as DynamicToolUIPart
        }
      />,
    );
    expect(html).toContain("Wiki: 図を新規保存");
    expect(html).toContain(`href="${url}"`);
    expect(html).toContain("関係図「オンボーディング方針」を開く");

    expect(
      collectEditedRelationGraphLinks([
        {
          type: "dynamic-tool",
          toolName: WIKI_TOOL_NAMES.readVisualization,
          state: "output-available",
          output,
        },
        {
          type: "dynamic-tool",
          toolName: WIKI_TOOL_NAMES.createVisualization,
          state: "output-available",
          output,
        },
        {
          type: "dynamic-tool",
          toolName: WIKI_TOOL_NAMES.updateVisualization,
          state: "output-available",
          output: JSON.stringify({
            id: "graph-1",
            title: "更新後の図",
            url,
          }),
        },
      ]),
    ).toEqual([{ url, title: "更新後の図" }]);
  });
});
