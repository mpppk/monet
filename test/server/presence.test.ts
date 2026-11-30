import { describe, expect, test } from "bun:test";
import { createPresence } from "../../src/server/presence.ts";

describe("monet の画面がアクティブか（#350）", () => {
  test("どれか 1 つのタブがアクティブならアクティブ。知らせが途絶えたタブは数えない", () => {
    let now = 0;
    const presence = createPresence({ ttlMs: 1000, now: () => now });
    expect(presence.anyActive()).toBe(false);
    presence.report("a", false);
    presence.report("b", true);
    expect(presence.anyActive()).toBe(true);
    presence.report("b", false);
    expect(presence.anyActive()).toBe(false);
    presence.report("a", true);
    // 閉じた・スリープしたなどで知らせが途絶えたら、アクティブでないとみなす
    now = 1500;
    expect(presence.anyActive()).toBe(false);
    presence.report("a", true);
    expect(presence.anyActive()).toBe(true);
  });

  test("承認待ちの通知は、承認待ちになった時点で決め、最初に聞いたタブにだけ出させる", () => {
    const presence = createPresence();
    // 非アクティブなときに承認待ちになった → 1 つのタブだけが出す
    presence.report("a", false);
    presence.onApprovalCount("c1", 1);
    expect(presence.claimApprovalNotice("c1")).toBe(true);
    expect(presence.claimApprovalNotice("c1")).toBe(false);
    // 承認待ちの数が増えても、同じ承認待ちの間は出さない
    presence.onApprovalCount("c1", 2);
    expect(presence.claimApprovalNotice("c1")).toBe(false);

    // アクティブなときに承認待ちになった → 出さない。あとでフォーカスを外しても出さない
    presence.report("a", true);
    presence.onApprovalCount("c2", 1);
    presence.report("a", false);
    expect(presence.claimApprovalNotice("c2")).toBe(false);

    // 承認待ちが終わってまた承認待ちになったら、そのときの状態で決め直す
    presence.onApprovalCount("c2", 0);
    presence.onApprovalCount("c2", 1);
    expect(presence.claimApprovalNotice("c2")).toBe(true);
    // 承認待ちでない会話は出さない
    expect(presence.claimApprovalNotice("unknown")).toBe(false);
  });
});
