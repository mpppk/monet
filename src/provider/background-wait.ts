import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";

/**
 * 途中経過がまったく届かないまま、バックグラウンドの作業を待つ上限の既定値。
 * Claude Code は、バックグラウンドの Bash を既定では 30 分で止めて回答を続ける。それを先に働かせ、
 * 長い CI の待機も打ち切らないように、余裕を持たせる。
 * CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS が指定されていればそれに合わせる（0 は無制限）。
 */
const DEFAULT_CEILING_MS = 60 * 60_000;
/** 作業が終わってから、その通知を受けた回答が始まるまで待つ時間。 */
const FOLLOW_UP_GRACE_MS = 5_000;
/** setTimeout に渡せる最大値（超えるとすぐに発火する）。 */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

export const backgroundWaitCeilingMs = (
  env: Record<string, string | undefined>,
): number => {
  const raw = env.CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS?.trim();
  return raw !== undefined && /^\d+$/.test(raw)
    ? Number(raw)
    : DEFAULT_CEILING_MS;
};

const isMainThread = (message: SDKMessage): boolean =>
  !("parent_tool_use_id" in message) ||
  message.parent_tool_use_id === null ||
  message.parent_tool_use_id === undefined;

/** 回答（メインの流れ）が動いていることを示すメッセージか。 */
export const isTurnActivity = (message: SDKMessage): boolean =>
  (message.type === "system" && message.subtype === "init") ||
  ((message.type === "stream_event" || message.type === "assistant") &&
    isMainThread(message));

/** このあとのモデルの呼び出しに、終わった作業の通知が入りうるか（新しい回答か、ツールの結果のあと）。 */
const precedesRequest = (message: SDKMessage): boolean =>
  (message.type === "system" && message.subtype === "init") ||
  (message.type === "user" &&
    isMainThread(message) &&
    Array.isArray(message.message.content) &&
    message.message.content.some((block) => block.type === "tool_result"));

/**
 * 結果（result）のあとも、バックグラウンドの作業の完了を受けて回答が続くかを見張る（#1272）。
 *
 * in-process の MCP サーバと承認の応答は Claude Code への入力で返すので、回答が続く間は入力を閉じられない。
 * 一方で、開発サーバのように終わらない作業もあるので、待つ時間には上限を置く。
 */
export const createBackgroundWait = (params: {
  ceilingMs: number;
  graceMs?: number;
  /** 作業がすべて終わり、続きの回答も始まらなかった。 */
  onSettled: () => void;
  /** 作業が終わらないまま上限に達した。 */
  onExpired: () => void;
}) => {
  const graceMs = params.graceMs ?? FOLLOW_UP_GRACE_MS;
  /** 動いている作業（task_id → 種類）。 */
  let live = new Map<string, string>();
  /** 終わったことを、まだモデルに伝えていないかもしれない作業がある。 */
  let unreported = false;
  /** その作業が終わったあとに、次のモデルの呼び出しへ進んだ。 */
  let requestFollows = false;
  let waiting = false;
  let approvals = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const arm = () => {
    clearTimeout(timer);
    timer = undefined;
    if (!waiting || approvals > 0) return;
    if (live.size === 0) {
      timer = setTimeout(params.onSettled, graceMs);
    } else if (params.ceilingMs > 0) {
      timer = setTimeout(
        params.onExpired,
        Math.min(params.ceilingMs, MAX_TIMEOUT_MS),
      );
    }
  };
  const stop = () => {
    waiting = false;
    arm();
  };
  /** サブエージェントなどが進んでいるか。Bash は動いているだけでは進んだとみなさない。 */
  const isProgress = (message: SDKMessage): boolean =>
    message.type === "system" && message.subtype === "task_progress"
      ? live.has(message.task_id) && live.get(message.task_id) !== "local_bash"
      : !isMainThread(message);

  return {
    observe: (message: SDKMessage) => {
      if (
        message.type === "system" &&
        message.subtype === "background_tasks_changed"
      ) {
        const next = new Map(
          message.tasks
            .filter((task) => task.ambient !== true)
            .map((task) => [task.task_id, task.task_type]),
        );
        if ([...live.keys()].some((id) => !next.has(id))) {
          unreported = true;
          requestFollows = false;
        }
        live = next;
        arm();
        return;
      }
      if (precedesRequest(message)) requestFollows = true;
      if (isTurnActivity(message)) {
        // 作業が終わる前に送った呼び出しの応答なら、モデルはまだ終わったことを知らない
        if (
          requestFollows &&
          message.type === "stream_event" &&
          message.event.type === "message_start"
        ) {
          unreported = false;
        }
        stop();
        return;
      }
      if (waiting && isProgress(message)) arm();
    },
    /** 結果を受け取った時点で、このあとに回答が続く可能性があるか。 */
    expectsFollowUp: () => live.size > 0 || unreported,
    /** 続きの回答を待ち始める。 */
    start: () => {
      waiting = true;
      arm();
    },
    /** 利用者の承認を待っている間は、待つ時間に数えない。 */
    duringApproval: async <T>(run: () => Promise<T>): Promise<T> => {
      approvals += 1;
      arm();
      try {
        return await run();
      } finally {
        approvals -= 1;
        arm();
      }
    },
    stop,
  };
};
