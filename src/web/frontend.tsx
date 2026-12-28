/**
 * Web UI のエントリポイント（index.html から読み込む）。
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { AUTH_MODE_PATH } from "../server/auth-mode.ts";
import { App } from "./app.tsx";
import { desktop, messageLink } from "./lib/desktop.ts";
import { createApiClient } from "./lib/orpc.ts";
import {
  type Access,
  launchTokenFromHash,
  resolveAccess,
  takeToken,
} from "./lib/token.ts";

const token = takeToken(window.location, window.sessionStorage, (url) =>
  window.history.replaceState(null, "", url),
);

// 開いている PWA に Chrome がフラグメントだけを渡した場合も、新しいトークンで起動し直す。
const reloadWithLaunchToken = () => {
  if (launchTokenFromHash(window.location.hash) !== undefined) {
    window.location.reload();
  }
};
window.addEventListener("hashchange", reloadWithLaunchToken);
import.meta.hot.dispose?.(() =>
  window.removeEventListener("hashchange", reloadWithLaunchToken),
);

const root = document.getElementById("root");
if (root === null) {
  throw new Error("#root が見つかりません");
}

const render = (access: Access) =>
  access.kind === "missing" ? (
    <div className="flex h-full items-center justify-center p-8 text-center">
      <p>
        {location.protocol === "https:"
          ? "接続が解除されました。PC のモバイルアクセス設定から新しい QR コードを読み取ってください。"
          : "アクセス用のトークンがありません。ターミナルに表示された URL から開いてください。"}
      </p>
    </div>
  ) : (
    <StrictMode>
      <App
        api={createApiClient(
          access.kind === "token" ? access.token : undefined,
        )}
      />
    </StrictMode>
  );

const access = await resolveAccess(token, async () => {
  const response = await fetch(AUTH_MODE_PATH);
  return response.ok ? response.json() : undefined;
});

// Bun の HMR で root を作り直さないようにする
// biome-ignore lint/suspicious/noAssignInExpressions: Bun HMR pattern
(import.meta.hot.data.root ??= createRoot(root)).render(render(access));

import { initPanel, notifyPanel } from "./lib/chrome-panel.ts";

if (window.parent !== window && access.kind === "token") {
  const stop = initPanel();
  import.meta.hot.dispose?.(stop);
  void createApiClient(access.token)
    .environments.list()
    .then(
      () => notifyPanel({ type: "monet:ready", protocol: 1, ok: true }),
      () => notifyPanel({ type: "monet:ready", ok: false }),
    );
}

if (desktop) {
  const showLinkMenu = (event: MouseEvent) => {
    if (event.defaultPrevented || !(event.target instanceof Element)) return;
    const link = event.target.closest<HTMLAnchorElement>(
      "[data-message-id] a[href]",
    );
    if (!link) return;
    const url = messageLink(link.href, location.origin);
    if (!url) return;
    event.preventDefault();
    desktop?.postMessage({ kind: "linkMenu", url });
  };
  document.addEventListener("contextmenu", showLinkMenu);
  import.meta.hot.dispose?.(() =>
    document.removeEventListener("contextmenu", showLinkMenu),
  );
}
