import { expect, test } from "bun:test";
import { slackAppLink } from "../../src/web/lib/slack-link.ts";

test("Slack のチャンネルと返信の時刻を精度を落とさず渡す", () => {
  expect(slackAppLink(new URL("https://app.slack.com/client/T123/D123"))).toBe(
    "slack://channel?team=T123&id=D123",
  );
  expect(
    slackAppLink(
      new URL(
        "https://team.slack.com/archives/G123/p1700000000000010?thread_ts=1699999999.000001&cid=G123",
      ),
    ),
  ).toBe(
    "slack://channel?id=G123&message=1700000000.000010&thread_ts=1699999999.000001",
  );
});

test("Slack 以外と変換できないリンクは Web に残す", () => {
  for (const href of [
    "https://fake-slack.com/archives/C123",
    "https://team.slack.com.example.org/archives/C123",
    "http://team.slack.com/archives/C123",
    "https://team.slack.com/files/F123",
    "https://team.slack.com/archives/C123/p123",
    "https://team.slack.com/archives/C123?thread_ts=invalid",
    "https://app.slack.com/client/T123/C123/thread/C123-123",
  ])
    expect(slackAppLink(new URL(href))).toBeUndefined();
});
