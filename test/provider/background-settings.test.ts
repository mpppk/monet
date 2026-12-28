import { expect, test } from "bun:test";
import { ANSWER_SUMMARY_SETTINGS } from "../../src/chat/answer-summary.ts";
import { BRANCH_SUMMARY_SETTINGS } from "../../src/chat/branch-merge.ts";
import { CLARIFICATION_QUESTION_SETTINGS } from "../../src/chat/clarification-questions.ts";
import {
  THREAD_RETITLE_SETTINGS,
  THREAD_TITLE_SETTINGS,
} from "../../src/chat/thread-title.ts";
import { THREAD_WORK_SUMMARY_SETTINGS } from "../../src/chat/thread-work-summary.ts";
import { LINK_PREVIEW_SETTINGS } from "../../src/links/preview.ts";
import { buildQueryOptions } from "../../src/provider/convert-prompt.ts";
import type { ClaudeCodeProviderSettings } from "../../src/provider/types.ts";
import { TAG_ASSIGNMENT_SETTINGS } from "../../src/task/auto-tags.ts";
import { CHAT_RECOMMENDATION_SETTINGS } from "../../src/task/chat-recommendations.ts";
import { LINK_LABEL_SETTINGS } from "../../src/task/link-labels.ts";
import { RECOMMENDATION_SETTINGS } from "../../src/task/recommendations.ts";
import { SNOOZE_SUGGESTION_SETTINGS } from "../../src/task/snooze-suggestions.ts";
import { TASK_DRAFT_SETTINGS } from "../../src/task/task-draft.ts";
import { TASK_RETITLE_SETTINGS } from "../../src/task/title.ts";
import { PAGE_GENERATION_SETTINGS } from "../../src/wiki/page-generation.ts";
import { PAGE_QA_SETTINGS } from "../../src/wiki/page-qa.ts";
import { TERM_EXTRACTION_SETTINGS } from "../../src/wiki/terms.ts";

const optionsFor = (settings: ClaudeCodeProviderSettings) =>
  buildQueryOptions({
    modelId: "haiku",
    settings,
    callOptions: {
      prompt: [{ role: "user", content: [{ type: "text", text: "確認" }] }],
    },
    abortController: new AbortController(),
  });

for (const [name, settings] of Object.entries({
  ANSWER_SUMMARY_SETTINGS,
  BRANCH_SUMMARY_SETTINGS,
  CLARIFICATION_QUESTION_SETTINGS,
  THREAD_TITLE_SETTINGS,
  THREAD_RETITLE_SETTINGS,
  THREAD_WORK_SUMMARY_SETTINGS,
  LINK_PREVIEW_SETTINGS,
  TAG_ASSIGNMENT_SETTINGS,
  CHAT_RECOMMENDATION_SETTINGS,
  LINK_LABEL_SETTINGS,
  RECOMMENDATION_SETTINGS,
  SNOOZE_SUGGESTION_SETTINGS,
  TASK_RETITLE_SETTINGS,
  PAGE_GENERATION_SETTINGS,
  PAGE_QA_SETTINGS,
  TERM_EXTRACTION_SETTINGS,
})) {
  test(`${name} は外部 MCP を読み込まない（#1221）`, () => {
    const options = optionsFor({
      ...settings,
      env: { MCP_CONNECTION_NONBLOCKING: "0" },
    });
    expect(options.strictMcpConfig).toBe(true);
    expect(options.mcpServers).toEqual({});
    expect(options.settingSources).toEqual([]);
    if (settings !== RECOMMENDATION_SETTINGS) expect(options.tools).toEqual([]);
  });
}

test("接続先を読むタスクの下書きと通常の会話は外部 MCP を使える（#1221）", () => {
  for (const settings of [TASK_DRAFT_SETTINGS, {}]) {
    const options = optionsFor(settings);
    expect(options.strictMcpConfig).toBeUndefined();
    expect(options.settingSources).toContain("user");
  }
});
