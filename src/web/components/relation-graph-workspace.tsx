import { type ReactNode, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { pushHistory } from "../lib/navigation-history.ts";

const pending = new Map<HTMLElement, () => boolean>();
/** Called by app navigation before replacing the source note. */
export const RELATION_GRAPH_TOGGLE_SIDEBAR =
  "monet:relation-graph-toggle-sidebar";

export const allowRelationGraphNavigation = () =>
  [...pending].every(
    ([workspace, canLeave]) =>
      workspace.ownerDocument !== document || canLeave(),
  );

export function RelationGraphWorkspace({
  anchor,
  canLeave,
  dirty,
  children,
}: {
  anchor: HTMLElement;
  canLeave: () => boolean;
  dirty: boolean;
  children: ReactNode;
}) {
  const doc = anchor.ownerDocument;
  const container = doc.querySelector("main[data-claude-state]") ?? doc.body;
  const root = useRef<HTMLElement>(null);
  const lastLocation = useRef({
    url: doc.location.href,
    state: doc.defaultView?.history.state,
  });
  lastLocation.current = {
    url: doc.location.href,
    state: doc.defaultView?.history.state,
  };
  const latest = useRef(canLeave);
  latest.current = canLeave;
  useLayoutEffect(() => {
    const workspace = root.current;
    if (!workspace) return;
    const prior = new Map<HTMLElement, boolean>();
    // Original note/editor is retained rather than unmounted. While the workspace is
    // active, its hidden sibling fields must not receive keyboard input.
    const hide = () => {
      for (const child of Array.from(container.children)) {
        if (
          child === workspace ||
          child.tagName === "SCRIPT" ||
          child.tagName === "STYLE"
        )
          continue;
        const element = child as HTMLElement;
        if (!prior.has(element)) prior.set(element, element.inert);
        element.inert = true;
      }
    };
    hide();
    pending.set(workspace, () => latest.current());
    const onUnload = (event: BeforeUnloadEvent) => {
      // Browser's native leave confirmation; the draft is kept if the user stays.
      if (workspace.dataset.dirty === "true") {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    const onPopState = (event: PopStateEvent) => {
      if (latest.current()) return;
      event.stopImmediatePropagation();
      const { state, url } = lastLocation.current;
      if (doc.defaultView === window) pushHistory(url, state);
      else doc.defaultView?.history.pushState(state, "", url);
    };
    doc.defaultView?.addEventListener("popstate", onPopState, true);
    doc.defaultView?.addEventListener("beforeunload", onUnload);
    workspace.focus();
    return () => {
      for (const [element, inert] of prior)
        if (element.isConnected) element.inert = inert;
      pending.delete(workspace);
      doc.defaultView?.removeEventListener("beforeunload", onUnload);
      doc.defaultView?.removeEventListener("popstate", onPopState, true);
    };
  }, [container, doc]);
  return createPortal(
    <section
      ref={root}
      aria-label="ノートの関係図"
      tabIndex={-1}
      className="absolute inset-0 z-40 flex min-h-0 min-w-0 flex-col overflow-hidden bg-background text-foreground outline-none"
      data-relation-graph-workspace=""
      data-dirty={dirty ? "true" : undefined}
    >
      {children}
    </section>,
    container,
  );
}
