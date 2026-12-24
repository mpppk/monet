import {
  type MouseEvent,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { focusExternalLink } from "./external-link.ts";
import type { ApiClient } from "./orpc.ts";
import { ChromeFocusContext } from "./task-links.ts";

export type FocusOpenTab = (
  event: MouseEvent<HTMLAnchorElement>,
) => Promise<void>;

export const useOpenChromeTabs = (
  api: ApiClient | undefined,
  links: readonly { id: string; url: string }[],
) => {
  const chrome = useContext(ChromeFocusContext);
  const enabled = chrome !== undefined;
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
  const focus: FocusOpenTab = (event) =>
    focusExternalLink(event, chrome, refresh.current);
  return (url: string) =>
    enabled && state?.links === links && state.urls.has(url)
      ? focus
      : undefined;
};
