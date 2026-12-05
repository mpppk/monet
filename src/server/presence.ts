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
 *
 * 回答完了の通知（#495）は、ブラウザの通知を出せるタブがあれば、そのタブに出させる（クリックでスレッドを
 * 開ける）。タブが決められた時間のうちに受け取らなければ、サーバの通知（osascript）に任せる。
 */

/** 知らせが途絶えてから、アクティブでないとみなすまでの時間。タブは ttl の 1/3 ごとに知らせる。 */
export const PRESENCE_TTL_MS = 45_000;

/** 回答完了の通知を、タブが受け取るのを待つ時間。過ぎたらサーバの通知に任せる（#495）。 */
export const ANSWER_NOTICE_CLAIM_MS = 6_000;

/** タブに出させる回答完了の通知（#495）。 */
export type AnswerNotice = {
  chatId: string;
  title: string;
  body: string;
};

export const createPresence = (
  options: { ttlMs?: number; claimMs?: number; now?: () => number } = {},
) => {
  const ttlMs = options.ttlMs ?? PRESENCE_TTL_MS;
  const claimMs = options.claimMs ?? ANSWER_NOTICE_CLAIM_MS;
  const now = options.now ?? Date.now;
  const clients = new Map<
    string,
    { active: boolean; canNotify: boolean; at: number }
  >();
  /** タブが受け取るのを待っている回答完了の通知。受け取ったら true、時間切れなら false で終える。 */
  const answerNotices: {
    notice: AnswerNotice;
    settle: (claimed: boolean) => void;
  }[] = [];
  /** 承認待ちの会話ごとの、通知するかの判断と、どこかのタブに渡したか。 */
  const approvals = new Map<string, { notify: boolean; delivered: boolean }>();

  /** 知らせが途絶えていないタブ。途絶えたタブは忘れる。 */
  const liveClients = () => {
    const limit = now() - ttlMs;
    for (const [id, client] of clients) {
      if (client.at < limit) clients.delete(id);
    }
    return [...clients.values()];
  };

  const anyActive = (): boolean =>
    liveClients().some((client) => client.active);

  return {
    /** タブの状態を受け取る。次に知らせるまでの間隔（ミリ秒）を返す。 */
    report: (
      clientId: string,
      active: boolean,
      /** ブラウザの通知を出せるか（許可されているか）。 */
      canNotify = false,
    ): number => {
      clients.set(clientId, { active, canNotify, at: now() });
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
    /**
     * 回答完了の通知をタブに出させる（#495）。ブラウザの通知を出せるタブが無ければ、すぐに false を返す。
     * あれば、タブが受け取ったら true、claimMs のうちに受け取らなければ false で終える
     * （false ならサーバの通知に任せる）。どちらの場合も、1 つの通知を出すのは 1 か所だけ。
     */
    offerAnswerNotice: (notice: AnswerNotice): Promise<boolean> => {
      if (!liveClients().some((client) => client.canNotify)) {
        return Promise.resolve(false);
      }
      return new Promise((resolve) => {
        const entry = {
          notice,
          settle: (claimed: boolean) => {
            clearTimeout(timer);
            const index = answerNotices.indexOf(entry);
            if (index === -1) return;
            answerNotices.splice(index, 1);
            resolve(claimed);
          },
        };
        const timer = setTimeout(() => entry.settle(false), claimMs);
        answerNotices.push(entry);
      });
    },
    /** 待っている回答完了の通知を受け取る。最初に聞いたタブにだけ渡す（#495）。 */
    claimAnswerNotices: (): AnswerNotice[] => {
      const claimed = [...answerNotices];
      for (const entry of claimed) entry.settle(true);
      return claimed.map((entry) => entry.notice);
    },
  };
};

export type Presence = ReturnType<typeof createPresence>;
