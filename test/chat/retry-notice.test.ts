import { expect, test } from "bun:test";
import { retryNotice } from "../../src/chat/retry-notice.ts";

test("再試行のうち通知された値だけを使う（#888）", () => {
  const base = { type: "system", subtype: "api_retry" };
  expect(
    retryNotice({ ...base, error: "Reconnecting 1/5: server_overloaded" }),
  ).toEqual({
    attempt: 1,
    maximum: 5,
    message: "server_overloaded",
  });
  expect(
    retryNotice(
      {
        ...base,
        error: "overloaded",
        error_status: 503,
        attempt: 2,
        max_retries: 4,
        retry_delay_ms: 3000,
      },
      1000,
    ),
  ).toEqual({
    attempt: 2,
    maximum: 4,
    message: "HTTP 503 overloaded",
    retryAt: 4000,
  });
  expect(retryNotice({ ...base, error: "混雑中" })).toEqual({
    message: "混雑中",
  });
  expect(
    retryNotice({
      ...base,
      error: "Reconnecting... 1/4",
      details: "503 overloaded, url: http://localhost/test",
    }),
  ).toEqual({ attempt: 1, maximum: 4, message: "503 overloaded" });
  expect(retryNotice({ type: "system", subtype: "init" })).toBeUndefined();
});
