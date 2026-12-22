import { expect, test } from "bun:test";
import { sideRecommendationRunOf } from "../../src/chat/side-recommendation-run.ts";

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
