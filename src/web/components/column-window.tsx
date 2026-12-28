import { ArrowDownLeft, ExternalLink } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { Button } from "./ui/button.tsx";

const ColumnDocumentContext = createContext<Document | undefined>(undefined);
export const useColumnDocument = () => useContext(ColumnDocumentContext);

const ScopeContext = createContext<{
  scope: string;
  active: boolean;
  activate?: (() => void) | undefined;
}>({ scope: "", active: true });
export const useColumnWindowScope = () => useContext(ScopeContext);

type Detached = { focus: () => void };
let windows = new Map<string, ReadonlyMap<string, Detached>>();
const subscribers = new Set<() => void>();
const subscribe = (callback: () => void) => {
  subscribers.add(callback);
  return () => {
    subscribers.delete(callback);
  };
};
const snapshot = () => windows;
const register = (scope: string, key: string, value?: Detached) => {
  const entries = new Map(windows.get(scope));
  if (value === undefined) entries.delete(key);
  else entries.set(key, value);
  windows = new Map(windows);
  if (entries.size === 0) windows.delete(scope);
  else windows.set(scope, entries);
  for (const fn of subscribers) fn();
};
export const useDetachedColumns = () => {
  const { scope } = useColumnWindowScope();
  return useSyncExternalStore(subscribe, snapshot, snapshot).get(scope);
};

/** ポップアウトしたノートから質問する場合、移動先のウィンドウを前面に出す。 */
export const useRevealNoteQuestion = () => {
  const detached = useDetachedColumns();
  const { activate } = useColumnWindowScope();
  return (from: string, target: string) => {
    if (!detached?.has(from)) return;
    const popup = detached.get(target);
    if (popup !== undefined) {
      popup.focus();
      return;
    }
    // 別画面へ移動した後も、保持していた元の画面を表示する。
    activate?.();
    // ユーザーのクリック中に呼ぶ。入力欄の focus() だけでは別窓を前面に出せない。
    window.focus();
  };
};

type View = {
  identity: string;
  activate?: (() => void) | undefined;
  family: string;
  node: ReactNode;
  loading?: boolean;
};
type Entry = View & { scope: string; pinned: boolean };

/** Keep only ordinary active views and views that have actually been opened in a separate window. */
export function RetainedColumnView({ view }: { view?: View | undefined }) {
  const detached = useSyncExternalStore(subscribe, snapshot, snapshot);
  const id = useState(() => crypto.randomUUID())[0];
  const committed = useRef<{ active?: string; entries: Entry[] }>({
    entries: [],
  });
  const old = committed.current;
  const current = old.entries.find((entry) => entry.scope === old.active);
  const match =
    view === undefined
      ? undefined
      : (old.entries.find((entry) => entry.identity === view.identity) ??
        (current?.family === view.family && !detached.has(current.scope)
          ? current
          : undefined));
  const active =
    view === undefined
      ? undefined
      : {
          ...view,
          node:
            view.loading && match !== undefined && detached.has(match.scope)
              ? match.node
              : view.node,
          scope: match?.scope ?? `${id}:${view.identity}`,
          pinned: match !== undefined && detached.has(match.scope),
        };
  const entries = old.entries
    .map((entry) =>
      entry.scope === active?.scope
        ? active
        : {
            ...entry,
            pinned: entry.pinned || detached.has(entry.scope),
          },
    )
    .filter((entry) => entry.scope === active?.scope || entry.pinned);
  if (
    active !== undefined &&
    !entries.some((entry) => entry.scope === active.scope)
  )
    entries.push(active);
  useLayoutEffect(() => {
    committed.current = {
      entries,
      ...(active === undefined ? {} : { active: active.scope }),
    };
  });
  return entries.map((entry) => (
    <ScopeContext.Provider
      key={entry.scope}
      value={{
        scope: entry.scope,
        active: entry.scope === active?.scope,
        activate: entry.activate,
      }}
    >
      <div className={entry.scope === active?.scope ? "contents" : "hidden"}>
        {entry.node}
      </div>
    </ScopeContext.Provider>
  ));
}

const preservePosition = (host: HTMLElement, move: () => void) => {
  const scroll = [host, ...host.querySelectorAll<HTMLElement>("*")]
    .filter((el) => el.scrollTop !== 0 || el.scrollLeft !== 0)
    .map((el) => ({ el, top: el.scrollTop, left: el.scrollLeft }));
  const active = host.ownerDocument.activeElement as HTMLElement | null;
  const focus =
    active !== null &&
    typeof active.focus === "function" &&
    host.contains(active)
      ? active
      : undefined;
  move();
  const restore = () => {
    for (const { el, top, left } of scroll) {
      el.scrollTop = top;
      el.scrollLeft = left;
    }
    focus?.focus({ preventScroll: true });
  };
  restore();
  /** 移した時点ではスクロールできず、先頭に戻ったままの要素だけを戻す（#1259）。 */
  const restoreLost = () => {
    for (const { el, top, left } of scroll) {
      if (el.scrollTop === 0) el.scrollTop = top;
      if (el.scrollLeft === 0) el.scrollLeft = left;
    }
  };
  return { restore, restoreLost };
};

/** 隠れている要素が見えたら、描画の前に 1 回だけ呼ぶ。 */
const onceShown = (el: HTMLElement, callback: () => void) => {
  const observer = new ResizeObserver(() => {
    if (el.clientHeight === 0) return;
    observer.disconnect();
    callback();
  });
  observer.observe(el);
  return () => observer.disconnect();
};

function prepareDocument(popup: Window, title: string) {
  const doc = popup.document;
  doc.title = title;
  doc.documentElement.lang = document.documentElement.lang;
  const base = doc.createElement("base");
  base.href = document.baseURI;
  doc.head.append(base);
  for (const link of document.querySelectorAll(
    'link[rel="stylesheet"], style',
  )) {
    doc.head.append(doc.importNode(link, true));
  }
  const syncTheme = () => {
    doc.documentElement.className = document.documentElement.className;
    doc.body.className = `${document.body.className} bg-background text-foreground`;
  };
  syncTheme();
  doc.body.style.cssText =
    "display:flex;min-width:0;height:100dvh;margin:0;overflow:hidden";
  const observer = new MutationObserver(syncTheme);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class"],
  });
  observer.observe(document.body, {
    attributes: true,
    attributeFilter: ["class"],
  });
  return () => observer.disconnect();
}

type ChatPopoutTarget = {
  id: string;
  label: string;
  title: string;
  open: () => void;
};
const chatPopouts = new Map<HTMLElement, ChatPopoutTarget>();
const isVisible = (pane: HTMLElement) =>
  pane.isConnected &&
  pane.getClientRects().length > 0 &&
  !pane.closest("[inert]");

// Capture visible targets before focus moves to the command palette.
export const currentChatPopouts = (): ChatPopoutTarget[] =>
  [...chatPopouts].flatMap(([pane, target]) =>
    isVisible(pane)
      ? [
          {
            ...target,
            open: () => {
              if (isVisible(pane)) chatPopouts.get(pane)?.open();
            },
          },
        ]
      : [],
  );

const CancelRestoreContext = createContext<() => void>(() => {});
/** 特定の発言へ移るとき、切り離し・戻す操作で控えた位置の復元を取り消す（#1259）。 */
export const useCancelPositionRestore = () => useContext(CancelRestoreContext);

const ColumnOpenContext = createContext<(() => void) | undefined>(undefined);

export function NotePopoutButton() {
  const open = useContext(ColumnOpenContext);
  if (open === undefined) return null;
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="size-7"
      aria-label="別ウィンドウで開く"
      title="別ウィンドウで開く"
      onClick={open}
    >
      <ExternalLink aria-hidden />
    </Button>
  );
}

const iconClass =
  "inline-flex size-7 items-center justify-center rounded hover:bg-accent focus-visible:ring-2";

/** The portal host is permanent; move the DOM node, not the React tree. */
export function ColumnWindow({
  columnKey,
  title,
  children,
  keepPlaceholder = false,
  chatLabel,
}: {
  columnKey: string;
  title: string;
  children: ReactNode;
  keepPlaceholder?: boolean;
  chatLabel?: string | undefined;
}) {
  const { scope } = useColumnWindowScope();
  const home = useRef<HTMLDivElement>(null);
  const host = useState(() => {
    const el = document.createElement("div");
    el.className = "flex min-h-0 min-w-0 flex-1 flex-col";
    return el;
  })[0];
  const current = useRef<
    | { popup: Window; finish: (close: boolean, render: boolean) => void }
    | undefined
  >(undefined);
  const [popped, setPopped] = useState(false);
  const restoreAfterLayout = useRef<(() => void) | undefined>(undefined);
  const cancelRestoreShown = useRef<(() => void) | undefined>(undefined);
  const cancelRestore = useCallback(() => cancelRestoreShown.current?.(), []);
  const [error, setError] = useState(false);
  useLayoutEffect(() => {
    home.current?.append(host);
  }, [host]);
  useLayoutEffect(() => {
    restoreAfterLayout.current?.();
    restoreAfterLayout.current = undefined;
  });
  useEffect(() => {
    const closePopup = () => current.current?.finish(true, false);
    window.addEventListener("pagehide", closePopup);
    return () => {
      window.removeEventListener("pagehide", closePopup);
      closePopup();
      cancelRestoreShown.current?.();
    };
  }, []);
  const open = () => {
    if (current.current !== undefined && !current.current.popup.closed) {
      current.current.popup.focus();
      return;
    }
    let popup: Window | null = null;
    try {
      popup = window.open("", "_blank", "popup,width=880,height=760");
      if (popup === null || popup.closed) {
        setError(true);
        return;
      }
      const target = popup;
      const disconnect = prepareDocument(target, title);
      const restore = () => finish(false, true);
      const timer = window.setInterval(() => {
        if (target.closed) restore();
      }, 350);
      const finish = (close: boolean, render: boolean) => {
        if (current.current?.popup !== target) return;
        current.current = undefined;
        window.clearInterval(timer);
        disconnect();
        target.removeEventListener("pagehide", restore);
        const position = preservePosition(host, () =>
          home.current?.append(host),
        );
        restoreAfterLayout.current = position.restore;
        cancelRestoreShown.current?.();
        // 別の画面を開いていて隠れているなら、この会話へ戻ったときに位置を戻す
        if (home.current !== null)
          cancelRestoreShown.current = onceShown(
            home.current,
            position.restoreLost,
          );
        register(scope, columnKey);
        if (render) setPopped(false);
        if (close && !target.closed) target.close();
      };
      current.current = { popup: target, finish };
      target.addEventListener("pagehide", restore);
      cancelRestoreShown.current?.();
      const position = preservePosition(host, () =>
        target.document.body.append(host),
      );
      restoreAfterLayout.current = position.restore;
      // CSS を読み込むまではスクロール領域にならないので、読み込んだら位置を戻す
      const loading = new AbortController();
      cancelRestoreShown.current = () => loading.abort();
      for (const link of target.document.querySelectorAll(
        'link[rel="stylesheet"]',
      ))
        link.addEventListener("load", position.restoreLost, {
          once: true,
          signal: loading.signal,
        });
      register(scope, columnKey, { focus: () => target.focus() });
      setError(false);
      setPopped(true);
    } catch {
      current.current?.finish(true, true);
      popup?.close();
      setError(true);
    }
  };

  useLayoutEffect(() => {
    const pane = home.current;
    if (pane === null || chatLabel === undefined) return;
    chatPopouts.set(pane, {
      id: `${scope}:${columnKey}`,
      label: chatLabel,
      title,
      open,
    });
    return () => {
      chatPopouts.delete(pane);
    };
  });

  return (
    <>
      <div
        ref={home}
        className={
          popped && !keepPlaceholder
            ? "hidden"
            : "flex min-h-0 min-w-0 flex-1 flex-col"
        }
      >
        {popped && keepPlaceholder && (
          <div className="m-auto flex flex-col items-center gap-3 p-4 text-sm text-muted-foreground">
            <p>別ウィンドウで表示中</p>
            <button
              type="button"
              className="rounded border px-3 py-1"
              onClick={open}
            >
              別ウィンドウに移動
            </button>
            <button
              type="button"
              className="rounded border px-3 py-1"
              onClick={() => current.current?.finish(true, true)}
            >
              元のウィンドウに戻す
            </button>
          </div>
        )}
      </div>
      {createPortal(
        <>
          {(error || popped) && (
            <div className="flex shrink-0 items-center justify-end gap-2 border-b px-2">
              {error && (
                <p role="alert" className="mr-auto text-xs text-destructive">
                  別ウィンドウを開けませんでした。ブラウザのポップアップ設定を確認してください。
                </p>
              )}
              {popped && (
                <button
                  type="button"
                  className={iconClass}
                  aria-label="元のウィンドウに戻す"
                  title="元のウィンドウに戻す"
                  onClick={() => current.current?.finish(true, true)}
                >
                  <ArrowDownLeft aria-hidden className="size-4" />
                </button>
              )}
            </div>
          )}
          <ColumnDocumentContext.Provider
            value={popped ? host.ownerDocument : undefined}
          >
            <ColumnOpenContext.Provider value={popped ? undefined : open}>
              <CancelRestoreContext.Provider value={cancelRestore}>
                {children}
              </CancelRestoreContext.Provider>
            </ColumnOpenContext.Provider>
          </ColumnDocumentContext.Provider>
        </>,
        host,
      )}
    </>
  );
}
