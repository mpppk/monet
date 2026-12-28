import { isMonetExtension } from "../../chrome-related.ts";
export function notifyPanel(data: unknown) {
  const parentOrigin = window.location.ancestorOrigins?.[0];
  if (
    window.parent !== window &&
    parentOrigin &&
    isMonetExtension(parentOrigin)
  )
    window.parent.postMessage(data, parentOrigin);
}
let source = "";
const listeners = new Set<() => void>();
function setSource(text: string) {
  source = text;
  for (const listener of listeners) listener();
}
export const panelSource = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  read: () => source,
  clear() {
    setSource("");
    notifyPanel({ type: "monet:notice", message: "" });
  },
};
export function listenPanel(handler: (data: Record<string, unknown>) => void) {
  const receive = (event: MessageEvent) => {
    if (
      event.source === window.parent &&
      isMonetExtension(event.origin) &&
      event.data
    )
      handler(event.data);
  };
  window.addEventListener("message", receive);
  return () => window.removeEventListener("message", receive);
}
export function initPanel() {
  return listenPanel((data) => {
    if (data.type === "monet:source" && typeof data.text === "string")
      setSource(data.text);
    if (data.type === "monet:task") {
      const text = window.getSelection()?.toString().trim();
      if (text)
        window.dispatchEvent(
          new CustomEvent("monet:new-task", { detail: text }),
        );
      notifyPanel({
        type: "monet:notice",
        message: text ? "" : "monet の回答で文章を選択してください。",
      });
    }
  });
}
