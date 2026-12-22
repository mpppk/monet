import { Gauge } from "lucide-react";
import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { RateLimitSnapshot } from "../../chat/rate-limit.ts";
import type { AgentId } from "../../db/schema.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { agentServiceName, describeAgentRateLimit } from "../lib/rate-limit.ts";
import { cn } from "../lib/utils.ts";
import { useColumnDocument } from "./column-window.tsx";

/** 取り直す間隔。利用枠は回答のたびにサーバへ届く。 */
const POLL_MS = 15_000;

type LimitValue = { snapshot: RateLimitSnapshot | null; now: number };

const createLimitStore = (api: ApiClient, agent: AgentId) => {
  let value: LimitValue | undefined;
  let polling: ReturnType<typeof setInterval> | undefined;
  let again: ReturnType<typeof setTimeout> | undefined;
  let inFlight = false;
  let generation = 0;
  const listeners = new Set<() => void>();

  const refresh = () => {
    if (inFlight || listeners.size === 0) return;
    inFlight = true;
    const requestGeneration = generation;
    const finish = (snapshot: RateLimitSnapshot | null) => {
      if (requestGeneration !== generation) return;
      inFlight = false;
      value = { snapshot, now: Date.now() };
      for (const listener of listeners) listener();
    };
    api.limits.get({ agent }).then(finish, () => finish(null));
  };
  return {
    snapshot: () => value,
    subscribe: (callback: () => void) => {
      listeners.add(callback);
      if (listeners.size === 1) {
        refresh();
        polling = setInterval(refresh, POLL_MS);
      }
      return () => {
        listeners.delete(callback);
        if (listeners.size !== 0) return;
        clearInterval(polling);
        clearTimeout(again);
        generation++;
        inFlight = false;
        value = undefined;
      };
    },
    // 回答の直後はサーバへの保存が少し遅れることがある。
    refreshAfterActivity: () => {
      refresh();
      clearTimeout(again);
      again = setTimeout(refresh, 1500);
    },
  };
};

const stores = new WeakMap<
  ApiClient,
  Map<AgentId, ReturnType<typeof createLimitStore>>
>();
const storeFor = (api: ApiClient, agent: AgentId) => {
  let byAgent = stores.get(api);
  if (!byAgent) {
    byAgent = new Map();
    stores.set(api, byAgent);
  }
  let store = byAgent.get(agent);
  if (!store) {
    store = createLimitStore(api, agent);
    byAgent.set(agent, store);
  }
  return store;
};

/**
 * サブスクリプションの利用枠とリセット時刻（#116、#549）。チャットの入力欄の下に出し、
 * 選択中のエージェントの利用枠（利用率とリセット時刻）を 1 行で出す（#278）。
 * 押すとサービス名と各枠を含む詳細を開く。取得できない・取得待ちの間は何も出さない。
 */
export const RateLimitBadge = ({
  api,
  agent = "claude-code",
  activity,
}: {
  api: ApiClient;
  /** 選択中のエージェント（#549）。切り替えたら即座に前のエージェントの値を隠す。 */
  agent?: AgentId;
  /** 会話が更新されたら変わる値。変わったら取り直す（回答のあとすぐ反映する）。 */
  activity: string;
}) => {
  const store = storeFor(api, agent);
  const loaded = useSyncExternalStore(
    store.subscribe,
    store.snapshot,
    store.snapshot,
  );
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const detailsId = useId();
  const popupDocument = useColumnDocument();
  // biome-ignore lint/correctness/useExhaustiveDependencies: activity が変わったら取り直す
  useEffect(() => {
    setOpen(false);
    store.refreshAfterActivity();
  }, [store, activity]);

  // 開いているときは、外側を押すか Escape で閉じる
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    const owner = popupDocument ?? document;
    owner.addEventListener("pointerdown", onPointerDown);
    owner.addEventListener("keydown", onKeyDown);
    return () => {
      owner.removeEventListener("pointerdown", onPointerDown);
      owner.removeEventListener("keydown", onKeyDown);
    };
  }, [open, popupDocument]);

  if (loaded === undefined || loaded.snapshot === null) {
    return null;
  }
  const view = describeAgentRateLimit(loaded.snapshot, loaded.now, agent);
  const serviceName = agentServiceName(agent);
  return (
    <span ref={root} className="relative flex min-w-0">
      <button
        type="button"
        className={cn(
          "flex min-w-0 items-center gap-1 rounded px-1.5 py-0.5 text-xs hover:bg-accent",
          view.tone === "normal" && "text-muted-foreground",
          view.tone === "warning" &&
            "bg-amber-500/15 text-amber-700 dark:text-amber-400",
          view.tone === "danger" && "bg-destructive/15 text-destructive",
        )}
        title={view.details.join("\n")}
        aria-label={`利用枠: ${view.label}`}
        aria-expanded={open}
        aria-controls={open ? detailsId : undefined}
        data-testid="rate-limit"
        data-rate-limit-agent={agent}
        onClick={() => setOpen(!open)}
      >
        <Gauge className="size-3.5 shrink-0" aria-hidden />
        <span className="whitespace-nowrap tabular-nums">{view.short}</span>
      </button>
      {open && (
        <span
          id={detailsId}
          role="dialog"
          aria-label="利用枠の詳細"
          className="absolute right-0 bottom-full z-30 mb-1 flex w-72 flex-col gap-1 rounded-md border bg-background p-3 text-left text-xs shadow-lg"
        >
          <span className="font-medium text-sm">
            利用枠の詳細（{serviceName}）
          </span>
          {view.details.map((line) => (
            <span key={line} className="text-muted-foreground">
              {line}
            </span>
          ))}
        </span>
      )}
    </span>
  );
};
