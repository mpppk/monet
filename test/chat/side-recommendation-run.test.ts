import { expect, test } from "bun:test";
import {
  canRetrySideRecommendation,
  sideRecommendationRunOf,
} from "../../src/chat/side-recommendation-run.ts";

const request = {
  role: "user",
  parts: [{ type: "text", text: "side request" }],
  metadata: { sideRecommendationActionId: "action" },
};
const answer = {
  role: "assistant",
  parts: [{ type: "text", text: "side answer" }],
};
const later = { role: "user", parts: [{ type: "text", text: "followup" }] };

test("実行した候補の質問と、その回答だけで状態を判定する", () => {
  expect(
    sideRecommendationRunOf("another action", "running", [request]),
  ).toBeUndefined();
  expect(sideRecommendationRunOf("action", "running", [answer, request])).toBe(
    "running",
  );
  expect(
    sideRecommendationRunOf("action", "awaiting_approval", [request]),
  ).toBe("awaiting_approval");
  expect(sideRecommendationRunOf("action", "idle", [request, answer])).toBe(
    "succeeded",
  );
  expect(
    sideRecommendationRunOf("action", "awaiting_approval", [
      request,
      answer,
      later,
    ]),
  ).toBe("succeeded");
  expect(
    sideRecommendationRunOf("action", "idle", [request, later, answer]),
  ).toBe("interrupted");
});

test("失敗、取り消し、回答を残せなかった実行を区別する", () => {
  expect(sideRecommendationRunOf("action", "error", [request])).toBe("failed");
  expect(
    sideRecommendationRunOf("action", "idle", [
      request,
      { ...answer, metadata: { failed: true } },
    ]),
  ).toBe("failed");
  expect(
    sideRecommendationRunOf("action", "idle", [
      request,
      { ...answer, metadata: { aborted: true } },
    ]),
  ).toBe("interrupted");
  expect(sideRecommendationRunOf("action", "idle", [request])).toBe(
    "interrupted",
  );
});

test("最新の失敗・中断した実行だけを再実行できる", () => {
  expect(canRetrySideRecommendation(undefined, undefined)).toBe(true);
  expect(canRetrySideRecommendation(undefined, "old")).toBe(false);
  for (const status of ["failed", "interrupted"] as const) {
    const latest = { chatId: "old", status };
    expect(canRetrySideRecommendation(latest, "old")).toBe(true);
    expect(canRetrySideRecommendation(latest, "other")).toBe(false);
    expect(canRetrySideRecommendation(latest, undefined)).toBe(false);
  }
  for (const status of ["running", "awaiting_approval", "succeeded"] as const) {
    expect(canRetrySideRecommendation({ chatId: "old", status }, "old")).toBe(
      false,
    );
  }
});
