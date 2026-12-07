import type {
  RateLimitSnapshot,
  RateLimitWindow,
} from "../../chat/rate-limit.ts";
import type { AgentId } from "../../db/schema.ts";

const WINDOW_LABELS: Record<string, string> = {
  five_hour: "5 時間",
  seven_day: "7 日間",
  seven_day_opus: "7 日間（Opus）",
  seven_day_sonnet: "7 日間（Sonnet）",
  seven_day_overage_included: "7 日間",
  overage: "追加利用",
  primary: "主要",
  secondary: "補助",
};

const AGENT_SERVICE_NAMES: Record<AgentId, string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  copilot: "GitHub Copilot",
};

/** 利用枠の詳細に表示するサービス名（#549）。 */
export const agentServiceName = (agent: AgentId): string =>
  AGENT_SERVICE_NAMES[agent];

/** 枠の時間幅（分）から日本語の表記を作る（#549）。 */
export const formatWindowDuration = (minutes: number): string => {
  if (minutes % (24 * 60) === 0) return `${minutes / (24 * 60)} 日間`;
  if (minutes % 60 === 0) return `${minutes / 60} 時間`;
  return `${minutes} 分`;
};

export const windowLabel = (
  type: string,
  windowDurationMins?: number | null,
): string => {
  if (
    windowDurationMins !== undefined &&
    windowDurationMins !== null &&
    windowDurationMins > 0
  ) {
    return formatWindowDuration(windowDurationMins);
  }
  const minsMatch = /^mins_(\d+)$/.exec(type);
  if (minsMatch !== null) {
    return formatWindowDuration(Number(minsMatch[1]));
  }
  return WINDOW_LABELS[type] ?? type;
};

/** この割合以上なら注意を促す。 */
const WARNING_UTILIZATION = 0.8;

const pad = (n: number) => String(n).padStart(2, "0");

/** リセット時刻。24 時間以内なら時刻だけ、それより先なら日付も付ける。 */
export const formatResetTime = (at: number, now: number): string => {
  const date = new Date(at);
  const time = `${date.getHours()}:${pad(date.getMinutes())}`;
  return at - now < 24 * 60 * 60 * 1000
    ? time
    : `${date.getMonth() + 1}/${date.getDate()} ${time}`;
};

const percent = (utilization: number) => `${Math.round(utilization * 100)}%`;

export type RateLimitView = {
  label: string;
  /** 狭い画面で出す短い表記（利用率など）。 */
  short: string;
  tone: "normal" | "warning" | "danger";
  /** ツールチップに出す行。 */
  details: string[];
};

const isCurrent = (window: RateLimitWindow, now: number) =>
  window.resetsAt === null || window.resetsAt > now;

/**
 * 最後に観測した利用枠を、ヘッダーに出す文言にする（#116）。
 * いちばん使っている枠を出す。リセット時刻を過ぎた枠の利用率は古いので「リセット済み」とする。
 */
export const describeRateLimit = (
  snapshot: RateLimitSnapshot,
  now: number,
): RateLimitView => {
  const details = snapshot.windows.map((window) => {
    const name = `${windowLabel(window.type, window.windowDurationMins)}枠`;
    if (!isCurrent(window, now)) return `${name}: リセット済み`;
    const used =
      window.utilization === null ? "利用率不明" : percent(window.utilization);
    const reset =
      window.resetsAt === null
        ? ""
        : `（${formatResetTime(window.resetsAt, now)} にリセット）`;
    return `${name}: ${used}${reset}`;
  });
  const observed = new Date(snapshot.observedAt);
  details.push(
    `最終確認 ${formatResetTime(snapshot.observedAt, snapshot.observedAt)}${
      now - snapshot.observedAt >= 24 * 60 * 60 * 1000
        ? `（${observed.getMonth() + 1}/${observed.getDate()}）`
        : ""
    }。回答のたびに更新します。`,
  );

  const rejected =
    snapshot.status === "rejected" &&
    (snapshot.resetsAt === null || snapshot.resetsAt > now);
  if (rejected) {
    return {
      label:
        snapshot.resetsAt === null
          ? "利用上限に達しました"
          : `利用上限（${formatResetTime(snapshot.resetsAt, now)} にリセット）`,
      short: "上限",
      tone: "danger",
      details,
    };
  }
  const current = snapshot.windows.filter(
    (w) => isCurrent(w, now) && w.utilization !== null,
  );
  const top = current.reduce<RateLimitWindow | undefined>(
    (best, w) =>
      best === undefined || (w.utilization ?? 0) > (best.utilization ?? 0)
        ? w
        : best,
    undefined,
  );
  if (top === undefined || top.utilization === null) {
    return {
      label: snapshot.windows.length > 0 ? "利用枠 リセット済み" : "利用枠",
      short: "",
      tone: "normal",
      details,
    };
  }
  const warning =
    top.utilization >= WARNING_UTILIZATION ||
    current.some(
      (w) => w.status === "allowed_warning" || w.status === "rejected",
    );
  return {
    short: percent(top.utilization),
    label: `${windowLabel(top.type, top.windowDurationMins)}枠 ${percent(top.utilization)}${
      top.resetsAt === null
        ? ""
        : `・${formatResetTime(top.resetsAt, now)} にリセット`
    }`,
    tone: warning ? "warning" : "normal",
    details,
  };
};

/** 時刻（端末のタイムゾーン、24 時間表記の HH:mm）。 */
export const formatClock = (at: number): string => {
  const date = new Date(at);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

/** 取れていない値の表示。 */
const MISSING = "—";

/**
 * メインの入力欄の下に出す利用枠（#278）。5 時間枠の利用率と次のリセット時刻を「57% 17:00」の形で出す。
 * 取れていない値（リセット時刻を過ぎて古くなった値を含む）は「—」にする。
 * 上限に達していれば赤、どれかの枠が上限に近ければ黄色にする（詳細は押して開く）。
 */
export const describeFiveHourRateLimit = (
  snapshot: RateLimitSnapshot,
  now: number,
): RateLimitView => {
  const overall = describeRateLimit(snapshot, now);
  const window = snapshot.windows.find((w) => w.type === "five_hour");
  const current = window !== undefined && isCurrent(window, now);
  const used =
    current && window.utilization !== null
      ? percent(window.utilization)
      : MISSING;
  const reset =
    current && window.resetsAt !== null
      ? formatClock(window.resetsAt)
      : MISSING;
  const warning = snapshot.windows.some(
    (w) =>
      isCurrent(w, now) &&
      ((w.utilization ?? 0) >= WARNING_UTILIZATION ||
        w.status === "allowed_warning" ||
        w.status === "rejected"),
  );
  return {
    short: `${used} ${reset}`,
    label: `5 時間枠 ${used === MISSING ? "利用率不明" : used}・${
      reset === MISSING ? "リセット時刻不明" : `${reset} にリセット`
    }`,
    tone: overall.tone === "danger" ? "danger" : warning ? "warning" : "normal",
    details: overall.details,
  };
};

/**
 * 選択中のエージェントに合わせた利用枠の表示を作る（#549）。
 * - Claude Code: 従来どおり 5 時間枠を表示する。
 * - Codex: App Server が返した最初の枠（primary）を、その時間幅に従って表示する。
 * 詳細の先頭にサービス名を含め、どのサービスの利用枠か分かるようにする。
 */
export const describeAgentRateLimit = (
  snapshot: RateLimitSnapshot,
  now: number,
  agent: AgentId,
): RateLimitView => {
  const service = agentServiceName(agent);
  if (agent === "claude-code") {
    const view = describeFiveHourRateLimit(snapshot, now);
    return {
      ...view,
      details: [`サービス: ${service}`, ...view.details],
    };
  }
  const overall = describeRateLimit(snapshot, now);
  const primary = snapshot.windows[0];
  const primaryName =
    primary === undefined
      ? "利用枠"
      : `${windowLabel(primary.type, primary.windowDurationMins)}枠`;
  const current = primary !== undefined && isCurrent(primary, now);
  const used =
    current && primary.utilization !== null
      ? percent(primary.utilization)
      : MISSING;
  const reset =
    current && primary.resetsAt !== null
      ? primary.resetsAt - now < 24 * 60 * 60 * 1000
        ? formatClock(primary.resetsAt)
        : formatResetTime(primary.resetsAt, now)
      : MISSING;
  const warning = snapshot.windows.some(
    (w) =>
      isCurrent(w, now) &&
      ((w.utilization ?? 0) >= WARNING_UTILIZATION ||
        w.status === "allowed_warning" ||
        w.status === "rejected"),
  );
  return {
    short: `${used} ${reset}`,
    label: `${service} ${primaryName} ${used === MISSING ? "利用率不明" : used}・${
      reset === MISSING ? "リセット時刻不明" : `${reset} にリセット`
    }`,
    tone: overall.tone === "danger" ? "danger" : warning ? "warning" : "normal",
    details: [`サービス: ${service}`, ...overall.details],
  };
};
