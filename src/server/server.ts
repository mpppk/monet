import type { Database } from "bun:sqlite";
import { RPCHandler } from "@orpc/server/fetch";
import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import { chromeLinkUrl } from "../chrome-link.ts";
import { isMonetExtension } from "../chrome-related.ts";
import type { Router, RouterContext } from "../router.ts";
import {
  accessErrorResponse,
  buildSessionCookie,
  checkApiRequest,
  checkHost,
  checkLocalRequest,
  checkToken,
  hasValidSessionCookie,
  isCookieAuthenticated,
} from "./access-control.ts";
import { AUTH_MODE_PATH, type AuthMode } from "./auth-mode.ts";
import { createMobileAccess } from "./mobile-access.ts";
import { pwaRoutes } from "./pwa-assets.ts";
import { SLACK_ICON_PATH, type SlackIconCache } from "./service-icons.ts";

export class PortInUseError extends ErrorFactory({
  name: "PortInUseError",
  message: (fields) =>
    `Port ${fields.port} is already in use. Set MONET_PORT to another port.`,
  fields: ErrorFactory.fields<{ port: number }>(),
}) {}

export class ServerStartError extends ErrorFactory({
  name: "ServerStartError",
  message: "Failed to start the server",
}) {}

export type StartServerOptions = {
  sqlite?: Database;
  port: number;
  /** API に要求するアクセストークン。null ならトークンを要求しない（MONET_NO_AUTH=1、デバッグ用）。 */
  token: string | null;
  router: Router;
  context: RouterContext;
  /** SPA（src/web/index.html）。省略時は仮の HTML（テスト用）。 */
  index?: Bun.HTMLBundle;
  /** 開発時は HMR を有効にする。 */
  development?: boolean;
  /** 本文リンクの Slack のアイコン（#297）。省略時は返さない（画面はラベルだけにする）。 */
  slackIcon?: Pick<SlackIconCache, "response">;
  /** LAN 接続の受け口（テストで差し替える）。 */
  createMobile?: typeof createMobileAccess;
};

export type RunningServer = {
  port: number;
  /** ブラウザで開く URL。トークンを要求するときは fragment にトークンを付ける。 */
  url: string;
  stop: () => Promise<void>;
};

const placeholderIndex = () =>
  new Response(
    "<!doctype html><meta charset=utf-8><title>monet</title><p>monet の Web UI は準備中です。</p>",
    { headers: { "content-type": "text/html; charset=utf-8" } },
  );

/** 127.0.0.1 にのみ bind してサーバを起動する（開発計画 §2.6）。 */
export const startServer = (
  options: StartServerOptions,
): Result.Result<RunningServer, PortInUseError | ServerStartError> => {
  const handler = new RPCHandler(options.router);
  const rpc = async (request: Request, context: RouterContext) => {
    const result = await handler.handle(request, { prefix: "/orpc", context });
    return result.matched
      ? result.response
      : new Response("Not found", { status: 404 });
  };
  const mobile =
    options.sqlite && options.index
      ? (options.createMobile ?? createMobileAccess)(
          options.sqlite,
          options.index,
          (req) => rpc(req, options.context),
        )
      : undefined;
  const localContext = { ...options.context, mobile, localChrome: true };
  let actualPort = options.port;

  return Result.pipe(
    Result.try({
      try: () =>
        Bun.serve({
          hostname: "127.0.0.1",
          port: options.port,
          // SSE / イベントストリームを切らない
          idleTimeout: 0,
          // development: false を明示すると、Bun は使用中のポートでもエラーにせず別のポートで起動してしまう。
          // 有効にするときだけ渡す。
          ...(options.development === true
            ? { development: { hmr: true } }
            : {}),
          routes: {
            ...pwaRoutes,
            "/chrome/related": async (request) => {
              // 拡張専用の読み取り。通常の RPC の Origin 検証と Cookie の扱いは変更しない。
              if (
                request.method !== "POST" ||
                !isMonetExtension(request.headers.get("origin")) ||
                !options.token ||
                Result.isFailure(checkHost(request, actualPort)) ||
                Result.isFailure(checkToken(request, options.token))
              )
                return new Response(null, { status: 403 });
              const input = await request.text();
              const url = input.length <= 8192 ? chromeLinkUrl(input) : null;
              if (!url) return new Response(null, { status: 400 });
              const hits = localContext.search.related(url);
              if (Result.isFailure(hits))
                return new Response(null, { status: 500 });
              return Response.json(hits.value, {
                headers: { "cache-control": "no-store" },
              });
            },
            "/orpc/*": async (request) => {
              const access = checkApiRequest(request, {
                port: actualPort,
                token: options.token,
              });
              if (Result.isFailure(access)) {
                return accessErrorResponse(access.error);
              }
              const response = await rpc(request, localContext);
              // Bearer 認証で通った初回レスポンスで HttpOnly セッション Cookie を配り、
              // 同じブラウザの別タブ（Chrome の戻るタブなど。#565）でもトークン文字列を出さずに開けるようにする
              if (
                options.token !== null &&
                Result.isSuccess(checkToken(request, options.token)) &&
                !hasValidSessionCookie(request, options.token)
              ) {
                const headers = new Headers(response.headers);
                headers.append("set-cookie", buildSessionCookie(options.token));
                return new Response(response.body, {
                  status: response.status,
                  statusText: response.statusText,
                  headers,
                });
              }
              return response;
            },
            // 本文リンクの Slack のアイコン（#297）。<img> で読むのでトークンは付かない。
            // 中身は公開されているマークなので、ホストだけ確かめる
            [SLACK_ICON_PATH]: (request) => {
              const access = checkLocalRequest(request, actualPort);
              if (Result.isFailure(access)) {
                return accessErrorResponse(access.error);
              }
              return (
                options.slackIcon?.response() ??
                new Response("Not found", {
                  status: 404,
                  headers: { "cache-control": "no-store" },
                })
              );
            },
            [AUTH_MODE_PATH]: (request) => {
              const access = checkLocalRequest(request, actualPort);
              if (Result.isFailure(access)) {
                return accessErrorResponse(access.error);
              }
              const cookieAuthenticated = isCookieAuthenticated(request, {
                port: actualPort,
                token: options.token,
              });
              return Response.json(
                {
                  tokenRequired: options.token !== null,
                  ...(cookieAuthenticated ? { cookieAuthenticated: true } : {}),
                } satisfies AuthMode,
                { headers: { "cache-control": "no-store" } },
              );
            },
            "/*": options.index ?? placeholderIndex,
          },
        }),
      catch: (error) =>
        error instanceof Error &&
        (error as { code?: string }).code === "EADDRINUSE"
          ? new PortInUseError({ port: options.port, cause: error })
          : new ServerStartError({ cause: error }),
    }),
    Result.andThen((server) => {
      // 念のため、指定したポートで起動できたかを確かめる
      if (options.port !== 0 && server.port !== options.port) {
        server.stop(true);
        return Result.fail(new PortInUseError({ port: options.port }));
      }
      return Result.succeed(server);
    }),
    Result.map((server) => {
      actualPort = server.port ?? options.port;
      return {
        port: actualPort,
        url:
          options.token === null
            ? `http://127.0.0.1:${actualPort}/`
            : `http://127.0.0.1:${actualPort}/#token=${options.token}`,
        stop: () => {
          mobile?.stop();
          return server.stop(true);
        },
      };
    }),
  );
};

/** OS の既定ブラウザで URL を開く。失敗しても起動は続ける。 */
export const openBrowser = (url: string): void => {
  const command =
    process.platform === "darwin"
      ? ["open", url]
      : process.platform === "win32"
        ? ["cmd", "/c", "start", "", url]
        : ["xdg-open", url];
  try {
    Bun.spawn(command, { stdout: "ignore", stderr: "ignore" });
  } catch {
    // ブラウザを開けない環境では URL の表示だけにする
  }
};
