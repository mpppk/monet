import manifest from "../web/manifest.webmanifest" with { type: "file" };
import appleTouchIcon from "../web/pwa/apple-touch-icon.png" with {
  type: "file",
};
import favicon32 from "../web/pwa/favicon-32.png" with { type: "file" };
import icon192 from "../web/pwa/icon-192.png" with { type: "file" };
import icon512 from "../web/pwa/icon-512.png" with { type: "file" };

/** コンパイル済みバイナリにもアイコンを埋め込む。 */
export const pwaRoutes = {
  "/manifest.webmanifest": () =>
    new Response(Bun.file(manifest, { type: "application/manifest+json" })),
  "/pwa/favicon-32.png": () =>
    new Response(Bun.file(favicon32, { type: "image/png" })),
  "/pwa/apple-touch-icon.png": () =>
    new Response(Bun.file(appleTouchIcon, { type: "image/png" })),
  "/pwa/icon-192.png": () =>
    new Response(Bun.file(icon192, { type: "image/png" })),
  "/pwa/icon-512.png": () =>
    new Response(Bun.file(icon512, { type: "image/png" })),
};
