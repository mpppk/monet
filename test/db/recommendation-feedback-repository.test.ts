import { describe, expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { createChatRepository } from "../../src/db/chat-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import { createRecommendationFeedbackRepository } from "../../src/db/recommendation-feedback-repository.ts";
import { createRecommendationHistoryRepository } from "../../src/db/recommendation-history-repository.ts";
import { createTaskRepository } from "../../src/db/task-repository.ts";
import { createRecommendationRepository } from "../../src/task/recommendations.ts";

const unwrap = <T>(result: Result.Result<T, unknown>): T => {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
};

describe("createRecommendationFeedbackRepository（#611・#612）", () => {
  const setup = () => {
    const opened = openDatabase(":memory:");
    if (Result.isFailure(opened)) throw opened.error;
    const { db } = opened.value;
    const tasks = createTaskRepository(db);
    const chats = createChatRepository(db);
    const recommendations = createRecommendationRepository(db);
    const history = createRecommendationHistoryRepository(db);
    const feedback = createRecommendationFeedbackRepository(db);
    const task = unwrap(
      tasks.createTask({ name: "認証不具合の調査", directories: ["/w"] }),
    );
    const chat = unwrap(
      chats.createChat({
        cwd: "/w",
        taskId: task.id,
        title: "原因調査スレッド",
      }),
    );
    return { tasks, chats, recommendations, history, feedback, task, chat };
  };

  test("提案履歴にひも付けて保存し、再生成後も元の提案・モデル・プロンプト版と並べて参照できる", () => {
    const { recommendations, feedback, task } = setup();
    const actionV1 = {
      id: "action-v1",
      title: "ログイン処理を修正する",
      prompt: "login.ts を修正して 500 を直してください",
      reason: "500 エラーが起きているため",
    };
    unwrap(
      recommendations.save(task.id, [actionV1], "basis-1", {
        record: true,
        model: "claude-haiku-4-5-20251001",
        promptVersion: "pv-task-001",
      }),
    );

    const saved = unwrap(
      feedback.submit({
        kind: "task",
        taskId: task.id,
        action: actionV1,
        comment:
          "修正を始める前に、まず原因を切り分ける調査を提案してほしかった",
        createdAt: new Date("2026-12-08T10:00:00Z"),
      }),
    );
    expect(saved).toMatchObject({
      kind: "task",
      actionId: "action-v1",
      taskId: task.id,
      taskName: "認証不具合の調査",
      chatId: null,
      chatTitle: null,
      actionTitle: "ログイン処理を修正する",
      actionPrompt: "login.ts を修正して 500 を直してください",
      actionReason: "500 エラーが起きているため",
      comment: "修正を始める前に、まず原因を切り分ける調査を提案してほしかった",
      model: "claude-haiku-4-5-20251001",
      promptVersion: "pv-task-001",
    });
    expect(saved.historyId).not.toBeNull();
    expect(saved.generatedAt).toBeInstanceOf(Date);

    // 候補を再生成して task_recommendations が上書きされても、元の提案内容と履歴メタデータが残る
    unwrap(
      recommendations.save(
        task.id,
        [
          {
            id: "action-v2",
            title: "原因を切り分ける",
            prompt: "再現ログを確認してください",
          },
        ],
        "basis-2",
        {
          record: true,
          model: "claude-sonnet-4-6",
          promptVersion: "pv-task-002",
        },
      ),
    );

    const listed = unwrap(feedback.list({ taskId: task.id }));
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      id: saved.id,
      actionTitle: "ログイン処理を修正する",
      actionPrompt: "login.ts を修正して 500 を直してください",
      model: "claude-haiku-4-5-20251001",
      promptVersion: "pv-task-001",
    });
  });

  test("スレッドの候補と、履歴が無い既存候補の両方を保存・絞り込みできる", () => {
    const { history, feedback, task, chat } = setup();
    const chatAction = {
      id: "chat-action-1",
      title: "テストを追加する",
      prompt: "ユニットテストを追加してください",
    };
    unwrap(
      history.append({
        kind: "chat",
        taskId: task.id,
        chatId: chat.id,
        basis: "chat-basis-1",
        actions: [chatAction],
        model: "claude-haiku-4-5-20251001",
        promptVersion: "pv-chat-001",
        generatedAt: new Date("2026-12-08T10:05:00Z"),
      }),
    );

    const chatEntry = unwrap(
      feedback.submit({
        kind: "chat",
        chatId: chat.id,
        action: chatAction,
        comment: "先に影響範囲の洗い出しを提案してほしかった",
        createdAt: new Date("2026-12-08T10:10:00Z"),
      }),
    );
    expect(chatEntry).toMatchObject({
      kind: "chat",
      taskId: task.id,
      taskName: "認証不具合の調査",
      chatId: chat.id,
      chatTitle: "原因調査スレッド",
      model: "claude-haiku-4-5-20251001",
      promptVersion: "pv-chat-001",
    });

    // 履歴が無い既存候補でも送信時の提案内容を保存できる（モデル・プロンプト版は null = 未記録）
    const legacyEntry = unwrap(
      feedback.submit({
        kind: "task",
        taskId: task.id,
        action: {
          id: "legacy-action-without-history",
          title: "古い候補のタイトル",
          prompt: "古い候補の依頼本文",
        },
        comment: "粒度を小さく分けてほしかった",
        createdAt: new Date("2026-12-08T10:20:00Z"),
      }),
    );
    expect(legacyEntry).toMatchObject({
      historyId: null,
      actionTitle: "古い候補のタイトル",
      actionPrompt: "古い候補の依頼本文",
      actionReason: null,
      model: null,
      promptVersion: null,
    });

    // 新しい順で返り、種別・スレッドで絞り込める
    const all = unwrap(feedback.list());
    expect(all.map((item) => item.id)).toEqual([legacyEntry.id, chatEntry.id]);
    expect(unwrap(feedback.list({ kind: "chat" })).map((i) => i.id)).toEqual([
      chatEntry.id,
    ]);
    expect(unwrap(feedback.list({ chatId: chat.id })).map((i) => i.id)).toEqual(
      [chatEntry.id],
    );
  });

  test("空白だけのフィードバックは拒否する", () => {
    const { feedback, task } = setup();
    const res = feedback.submit({
      kind: "task",
      taskId: task.id,
      action: { id: "a1", title: "案", prompt: "本文" },
      comment: "   \n  ",
    });
    expect(Result.isFailure(res)).toBe(true);
    if (Result.isFailure(res)) {
      expect(res.error.name).toBe("EmptyFeedbackCommentError");
    }
  });
});
