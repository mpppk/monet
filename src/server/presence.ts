/**
 * monet の画面（PWA のウィンドウ・ブラウザのタブ）がアクティブかどうか（#350）。
 *
 * 各タブは、フォーカスがあるか（表示していて、ほかのアプリやタブに切り替えていないか）を
 * 変わるたびと定期的に知らせる。どれか 1 つでもアクティブなら、通知を省く。
 * 知らせが途絶えたタブ（閉じた・スリープしたなど）は、ttl を過ぎたらアクティブでないとみなす。
 *
 * 承認待ちのブラウザ通知（#39）は、承認待ちになった時点でアクティブかどうかを決めておき、
 * そのあとで最初に問い合わせたタブにだけ「出す」と返す。アクティブなときに省いた通知は、
 * あとからフォーカスを外しても出さない。タブがいくつ開いていても重複しない。
 */

/** 知らせが途絶えてから、アクティブでないとみなすまでの時間。タブは ttl の 1/3 ごとに知らせる。 */
export const PRESENCE_TTL_MS = 45_000;

export const createPresence = (
  options: { ttlMs?: number; now?: () => number } = {},
) => {
  const ttlMs = options.ttlMs ?? PRESENCE_TTL_MS;
  const now = options.now ?? Date.now;
  const clients = new Map<string, { active: boolean; at: number }>();
  /** 承認待ちの会話ごとの、通知するかの判断と、どこかのタブに渡したか。 */
  const approvals = new Map<string, { notify: boolean; delivered: boolean }>();

  const anyActive = (): boolean => {
    const limit = now() - ttlMs;
    for (const [id, client] of clients) {
      if (client.at < limit) {
        clients.delete(id);
        continue;
      }
      if (client.active) return true;
    }
    return false;
  };

  return {
    /** タブの状態を受け取る。次に知らせるまでの間隔（ミリ秒）を返す。 */
    report: (clientId: string, active: boolean): number => {
      clients.set(clientId, { active, at: now() });
      return Math.max(1000, Math.floor(ttlMs / 3));
    },
    /** どれかのタブ・ウィンドウがアクティブか。 */
    anyActive,
    /** 会話の承認待ちの数が変わったとき。0 から増えたら、その時点で通知するかを決める。 */
    onApprovalCount: (chatId: string, count: number) => {
      if (count === 0) {
        approvals.delete(chatId);
        return;
      }
      if (!approvals.has(chatId)) {
        approvals.set(chatId, { notify: !anyActive(), delivered: false });
      }
    },
    /** 承認待ちの通知を出してよいか。会話の承認待ちごとに、最初に聞いたタブにだけ true を返す。 */
    claimApprovalNotice: (chatId: string): boolean => {
      const approval = approvals.get(chatId);
      if (approval === undefined || approval.delivered) return false;
      approval.delivered = true;
      return approval.notify;
    },
  };
};

export type Presence = ReturnType<typeof createPresence>;
