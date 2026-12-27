// chrome/manifest.json の公開鍵から決まる固定 ID。通常の Web ページからは受け取らない。
const extension = "chrome-extension://hgkapcnibfkhbagjhfdlepoogpgkngdj";
export function notifyPanel(data: unknown) {
  if (window.parent !== window) window.parent.postMessage(data, extension);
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
      event.origin === extension &&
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
