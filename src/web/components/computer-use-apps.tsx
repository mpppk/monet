import { MonitorCheck } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { ComputerUseApp } from "../../chat/elicitation.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { useColumnDocument } from "./column-window.tsx";
import { Button } from "./ui/button.tsx";
import { HelpTooltip } from "./ui/help-tooltip.tsx";

const APPS_CHANGED = "monet:computer-use-apps-changed";

/** 「この会話では許可」を押したことを、同じ会話の一覧に知らせる。 */
export const notifyComputerUseAppsChanged = (chatId: string) =>
  window.dispatchEvent(new CustomEvent(APPS_CHANGED, { detail: chatId }));

/**
 * 入力欄の下に出す、この会話で許可している Computer Use のアプリ。押すと一覧を開き、個別に取り消せる。
 * 許可が無ければ何も出さない。
 */
export const ComputerUseApps = ({
  api,
  chatId,
  activity,
}: {
  api: ApiClient;
  chatId: string;
  /** 変わったら読み直す（ほかのタブで許可・取り消ししたとき）。 */
  activity: string;
}) => {
  const [apps, setApps] = useState<ComputerUseApp[]>([]);
  const [open, setOpen] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [error, setError] = useState<string>();
  const popupDocument = useColumnDocument();
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  // 後から始めた読み取り・取り消しの結果だけを使う
  const latest = useRef(0);

  const load = useCallback(async () => {
    const request = ++latest.current;
    try {
      const next = await api.approvals.computerUseApps({ id: chatId });
      if (request === latest.current) setApps(next);
    } catch {
      // 一時的な通信エラーは、次の読み取りで回復する
    }
  }, [api, chatId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: activity が変わったら読み直す
  useEffect(() => void load(), [load, activity]);

  useEffect(() => {
    const onChanged = (event: Event) => {
      if ((event as CustomEvent<string>).detail === chatId) void load();
    };
    // ほかのタブで許可・取り消ししたあとに戻ってきたとき
    const onFocus = () => void load();
    window.addEventListener(APPS_CHANGED, onChanged);
    // 別ウィンドウの会話では、その window がフォーカスを受け取る
    const view = popupDocument?.defaultView ?? window;
    view.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener(APPS_CHANGED, onChanged);
      view.removeEventListener("focus", onFocus);
    };
  }, [chatId, load, popupDocument]);

  useEffect(() => {
    if (!open) return;
    setError(undefined);
    void load();
    panelRef.current?.focus();
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const doc = popupDocument ?? document;
    doc.addEventListener("pointerdown", onPointerDown);
    return () => doc.removeEventListener("pointerdown", onPointerDown);
  }, [open, load, popupDocument]);

  const revoke = async (appId: string) => {
    setRevoking(true);
    setError(undefined);
    try {
      const next = await api.approvals.revokeComputerUseApp({
        id: chatId,
        appId,
      });
      // 取り消しの前に始めた読み取りの結果で、一覧を戻さない
      latest.current++;
      setApps(next);
      if (next.length === 0) setOpen(false);
      else panelRef.current?.focus();
    } catch {
      setError("許可を取り消せませんでした。もう一度お試しください。");
    } finally {
      setRevoking(false);
    }
  };

  if (apps.length === 0) return null;
  return (
    <div ref={rootRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        className="flex items-center gap-1 rounded-sm text-muted-foreground text-xs outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={`許可中のアプリ: ${apps.length} 個（一覧を開く）`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen((prev) => !prev)}
      >
        <MonitorCheck className="size-3.5 shrink-0" aria-hidden />
        許可中のアプリ {apps.length}
      </button>
      {open && (
        <div
          ref={panelRef}
          id={panelId}
          role="dialog"
          aria-label="この会話で許可中のアプリ"
          tabIndex={-1}
          className="absolute right-0 bottom-full z-40 mb-2 flex max-h-[min(24rem,calc(100dvh-12rem))] w-80 max-w-[calc(100vw-2rem)] flex-col gap-2 overflow-y-auto rounded-md border bg-background p-3 text-sm shadow-md outline-none"
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
            buttonRef.current?.focus();
          }}
        >
          <div className="flex items-center gap-1.5">
            <p className="font-medium">この会話で許可中のアプリ</p>
            <HelpTooltip label="許可中のアプリ">
              Computer Use
              がこの会話でアクセスするとき、確認を省くアプリです。取り消すと、次のアクセスからもう一度確認します。monet
              を終了したときも取り消されます。
            </HelpTooltip>
          </div>
          <ul className="flex flex-col gap-2">
            {apps.map((app) => (
              <li key={app.id} className="flex items-center gap-2">
                <div className="min-w-0 flex-1">
                  <p className="break-words">{app.name}</p>
                  <p className="break-all font-mono text-muted-foreground text-xs">
                    {app.id}
                  </p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={revoking}
                  aria-label={`${app.name}（${app.id}）の許可を取り消す`}
                  onClick={() => void revoke(app.id)}
                >
                  取り消す
                </Button>
              </li>
            ))}
          </ul>
          {error !== undefined && (
            <p role="alert" className="text-destructive text-xs">
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  );
};
