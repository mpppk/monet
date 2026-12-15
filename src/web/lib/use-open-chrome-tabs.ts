import {
  type MouseEvent,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import type { ApiClient } from "./orpc.ts";
import { ChromeFocusContext } from "./task-links.ts";

export type FocusOpenTab = (
  event: MouseEvent<HTMLAnchorElement>,
) => Promise<void>;

export const useOpenChromeTabs = (
  api: ApiClient | undefined,
  links: readonly { id: string; url: string }[],
) => {
  const enabled =
    useContext(ChromeFocusContext) !== undefined &&
    typeof location !== "undefined" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
  const [state, setState] = useState<{
    links: typeof links;
    urls: Set<string>;
  }>();
  const refresh = useRef<(() => Promise<void>) | undefined>(undefined);
  useEffect(() => {
    if (!enabled || !api || !links.length) return;
    const urls = links.map((link) => link.url);
    let generation = 0;
    const update = async () => {
      const current = ++generation;
      const matches = await api.chrome.matchOpenTabs({ urls }).catch(() => []);
      if (current === generation) setState({ links, urls: new Set(matches) });
    };
    const visible = () => {
      if (!document.hidden) void update();
    };
    refresh.current = update;
    void update();
    window.addEventListener("focus", update);
    document.addEventListener("visibilitychange", visible);
    return () => {
      refresh.current = undefined;
      generation++;
      window.removeEventListener("focus", update);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [api, links, enabled]);
  const focus: FocusOpenTab = async (event) => {
    if (
      !api ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    const url = event.currentTarget.href;
    event.preventDefault();
    // クリック中に仮タブを確保し、Chrome の操作が失敗してもポップアップ制限でリンクを失わないようにする。
    const tab = window.open("about:blank", "_blank");
    if (tab) tab.opener = null;
    const focused = await api.chrome.focusUrl({ url }).catch(() => false);
    if (focused) {
      tab?.close();
      return;
    }
    if (tab && !tab.closed) tab.location.replace(url);
    else window.open(url, "_blank", "noopener,noreferrer");
    void refresh.current?.();
  };
  return (url: string) =>
    enabled && state?.links === links && state.urls.has(url)
      ? focus
      : undefined;
};
