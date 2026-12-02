import { describe, expect, test } from "bun:test";
import {
  type SubagentSdkEvent,
  SubagentTracker,
} from "../../src/chat/subagent.ts";
import { finalAnswerStart } from "../../src/web/lib/steps.ts";

const base = {
  type: "system" as const,
  uuid: "00000000-0000-0000-0000-000000000001" as `${string}-${string}-${string}-${string}-${string}`,
  session_id: "sess-1",
};

const started = (
  fields: Partial<Extract<SubagentSdkEvent, { subtype: "task_started" }>> & {
    task_id: string;
    description: string;
  },
): SubagentSdkEvent => ({
  ...base,
  subtype: "task_started",
  ...fields,
});

const progress = (
  fields: Partial<Extract<SubagentSdkEvent, { subtype: "task_progress" }>> & {
    task_id: string;
    description: string;
  },
): SubagentSdkEvent => ({
  ...base,
  subtype: "task_progress",
  usage: { total_tokens: 100, tool_uses: 1, duration_ms: 500 },
  ...fields,
});

const notified = (
  fields: Partial<
    Extract<SubagentSdkEvent, { subtype: "task_notification" }>
  > & {
    task_id: string;
    status: "completed" | "failed" | "stopped";
    summary: string;
  },
): SubagentSdkEvent => ({
  ...base,
  subtype: "task_notification",
  output_file: "/tmp/out.txt",
  ...fields,
});

describe("SubagentTracker（#416）", () => {
  test("並行実行する 2 つのサブエージェントを個別に追跡し、片方が完了・失敗・停止しても他方に影響しない", () => {
    const tracker = new SubagentTracker();

    const a1 = tracker.apply(
      started({
        task_id: "task-a",
        run_id: "run-001",
        description: "認証まわりのコードを調査",
        subagent_type: "Explore",
      }),
    );
    const b1 = tracker.apply(
      started({
        task_id: "task-b",
        run_id: "run-002",
        description: "テスト失敗の原因を確認",
      }),
    );

    expect(a1).toMatchObject({
      id: "task-a:run:run-001",
      description: "認証まわりのコードを調査",
      agentName: "Explore",
      status: "running",
    });
    expect(b1).toMatchObject({
      id: "task-b:run:run-002",
      description: "テスト失敗の原因を確認",
      status: "running",
    });
    expect(b1?.agentName).toBeUndefined();
    expect(b1?.summary).toBeUndefined();

    const a2 = tracker.apply(
      progress({
        task_id: "task-a",
        run_id: "run-001",
        description: "認証まわりのコードを調査",
        summary: "middleware.ts の検証ロジックを確認中",
        last_tool_name: "Read",
      }),
    );
    expect(a2).toMatchObject({
      id: "task-a:run:run-001",
      status: "running",
      summary: "middleware.ts の検証ロジックを確認中",
      lastToolName: "Read",
    });

    const aDone = tracker.apply(
      notified({
        task_id: "task-a",
        run_id: "run-001",
        status: "completed",
        summary: "トークン検証の分岐を整理しました",
      }),
    );
    expect(aDone).toMatchObject({
      id: "task-a:run:run-001",
      status: "completed",
      summary: "トークン検証の分岐を整理しました",
    });

    const bFailed = tracker.apply(
      notified({
        task_id: "task-b",
        run_id: "run-002",
        status: "failed",
        summary: "対象ファイルが見つかりませんでした",
      }),
    );
    expect(bFailed).toMatchObject({
      id: "task-b:run:run-002",
      status: "failed",
      summary: "対象ファイルが見つかりませんでした",
    });
  });

  test("同じサブエージェントを再開したとき、前回の完了イベントと今回の実行状態が混ざらない", () => {
    const tracker = new SubagentTracker();

    const first = tracker.apply(
      started({
        task_id: "task-x",
        run_id: "run-001",
        description: "初回調査",
        subagent_type: "Explore",
      }),
    );
    const firstDone = tracker.apply(
      notified({
        task_id: "task-x",
        run_id: "run-001",
        status: "completed",
        summary: "初回の調査が完了",
      }),
    );
    const resumed = tracker.apply(
      started({
        task_id: "task-x",
        run_id: "run-002",
        description: "追加調査",
        subagent_type: "Explore",
      }),
    );
    expect(first?.id).toBe("task-x:run:run-001");
    expect(firstDone?.status).toBe("completed");
    expect(resumed?.id).toBe("task-x:run:run-002");
    expect(resumed?.status).toBe("running");

    // 前回の run_id の遅れた完了・進捗イベントは無視される
    expect(
      tracker.apply(
        notified({
          task_id: "task-x",
          run_id: "run-001",
          status: "stopped",
          summary: "遅延通知",
        }),
      ),
    ).toBeUndefined();

    // 今回の run_id の終了は正しく反映される
    const resumedDone = tracker.apply(
      notified({
        task_id: "task-x",
        run_id: "run-002",
        status: "stopped",
        summary: "利用者により停止",
      }),
    );
    expect(resumedDone).toMatchObject({
      id: "task-x:run:run-002",
      status: "stopped",
      summary: "利用者により停止",
    });
  });

  test("run_id が無い場合も再起動を別実行として区別し、local_bash は除外する", () => {
    const tracker = new SubagentTracker();

    expect(
      tracker.apply(
        started({
          task_id: "bash-1",
          task_type: "local_bash",
          description: "bun test",
        }),
      ),
    ).toBeUndefined();
    expect(
      tracker.apply(
        notified({
          task_id: "bash-1",
          status: "completed",
          summary: "ok",
        }),
      ),
    ).toBeUndefined();

    const r1 = tracker.apply(
      started({ task_id: "agent-1", description: "1回目" }),
    );
    const r1End = tracker.apply(
      notified({ task_id: "agent-1", status: "completed", summary: "完了1" }),
    );
    const r2 = tracker.apply(
      started({ task_id: "agent-1", description: "2回目" }),
    );
    expect(r1?.id).not.toBe(r2?.id);
    expect(r1End?.id).toBe(r1?.id);
    expect(r2?.status).toBe("running");
  });

  test("data-subagent の後ろに最終回答があれば作業の経過に畳める", () => {
    const parts = [
      { type: "data-subagent", data: { id: "a" } },
      { type: "text", text: "最終回答です。" },
    ];
    expect(finalAnswerStart(parts, true)).toBe(1);
    expect(finalAnswerStart(parts, false)).toBeUndefined();
  });
});
