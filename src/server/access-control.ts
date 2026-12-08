import { timingSafeEqual } from "node:crypto";
import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";

/** 起動ごとに発行するアクセストークン（256bit、base64url）。 */
export const generateToken = (): string =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");

export class ForbiddenHostError extends ErrorFactory({
  name: "ForbiddenHostError",
  message: (fields) => `Forbidden host: ${fields.host}`,
  fields: ErrorFactory.fields<{ host: string }>(),
}) {}

export class ForbiddenOriginError extends ErrorFactory({
  name: "ForbiddenOriginError",
  message: (fields) => `Forbidden origin: ${fields.origin}`,
  fields: ErrorFactory.fields<{ origin: string }>(),
}) {}

export class InvalidTokenError extends ErrorFactory({
  name: "InvalidTokenError",
  message: "Missing or invalid access token",
}) {}

export type AccessError =
  | ForbiddenHostError
  | ForbiddenOriginError
  | InvalidTokenError;

const allowedHosts = (port: number) =>
  new Set([`127.0.0.1:${port}`, `localhost:${port}`]);

/** DNS rebinding 対策: Host ヘッダが自分自身を指しているか。 */
export const checkHost = (
  request: Request,
  port: number,
): Result.Result<void, ForbiddenHostError> => {
  const host = request.headers.get("host") ?? "";
  return allowedHosts(port).has(host)
    ? Result.succeed()
    : Result.fail(new ForbiddenHostError({ host }));
};

/** CSRF 対策: Origin ヘッダがあれば、自分自身のオリジンか。無ければ（ブラウザ以外）通す。 */
export const checkOrigin = (
  request: Request,
  port: number,
): Result.Result<void, ForbiddenOriginError> => {
  const origin = request.headers.get("origin");
  if (origin === null) {
    return Result.succeed();
  }
  const allowed = [...allowedHosts(port)].map((host) => `http://${host}`);
  return allowed.includes(origin)
    ? Result.succeed()
    : Result.fail(new ForbiddenOriginError({ origin }));
};

const safeEqual = (a: string, b: string): boolean => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};

/** 同じブラウザ内の別タブ（Chrome の戻るタブなど。#565）でも認証を引き継ぐ HttpOnly Cookie。 */
export const SESSION_COOKIE_NAME = "monet_session";

/** 起動時トークンを HttpOnly・SameSite=Strict のセッション Cookie にする。 */
export const buildSessionCookie = (token: string): string =>
  `${SESSION_COOKIE_NAME}=${token}; HttpOnly; SameSite=Strict; Path=/`;

const readCookie = (request: Request, name: string): string | undefined => {
  const raw = request.headers.get("cookie");
  if (raw === null) return undefined;
  for (const part of raw.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) {
      return part.slice(eq + 1).trim();
    }
  }
  return undefined;
};

/** 同じオリジンのブラウザからの fetch である証拠があるか（Cookie 認証で CSRF・非ブラウザ流用を防ぐ）。 */
export const isSameOriginBrowserRequest = (
  request: Request,
  port: number,
): boolean => {
  const secFetchSite = request.headers.get("sec-fetch-site");
  if (secFetchSite !== null && secFetchSite !== "same-origin") {
    return false;
  }
  const origin = request.headers.get("origin");
  if (origin !== null) {
    const allowed = [...allowedHosts(port)].map((host) => `http://${host}`);
    return allowed.includes(origin);
  }
  return secFetchSite === "same-origin";
};

/** Cookie に有効な起動時トークンが入っているか。 */
export const hasValidSessionCookie = (
  request: Request,
  token: string,
): boolean => {
  const cookie = readCookie(request, SESSION_COOKIE_NAME);
  return cookie !== undefined && safeEqual(cookie, token);
};

/** 同じオリジンのブラウザリクエストが、有効なセッション Cookie で認証済みか。 */
export const isCookieAuthenticated = (
  request: Request,
  options: { port: number; token: string | null },
): boolean =>
  options.token !== null &&
  isSameOriginBrowserRequest(request, options.port) &&
  hasValidSessionCookie(request, options.token);

/** `Authorization: Bearer <token>` を検証する。 */
export const checkToken = (
  request: Request,
  token: string,
): Result.Result<void, InvalidTokenError> => {
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer (.+)$/.exec(header);
  return match?.[1] !== undefined && safeEqual(match[1], token)
    ? Result.succeed()
    : Result.fail(new InvalidTokenError());
};

/** トークン以外の検証（Host / Origin）。API 以外のエンドポイントにも使う。 */
export const checkLocalRequest = (
  request: Request,
  port: number,
): Result.Result<void, ForbiddenHostError | ForbiddenOriginError> =>
  Result.pipe(
    checkHost(request, port),
    Result.andThen(() => checkOrigin(request, port)),
  );

/**
 * API リクエストに必要な検証をまとめて行う。
 * `token` が null（MONET_NO_AUTH=1 のデバッグモード）のときはトークンを検証しないが、Host / Origin は検証する。
 * `Authorization: Bearer` に加え、同じオリジンのブラウザからの有効な HttpOnly セッション Cookie も認める（#565）。
 */
export const checkApiRequest = (
  request: Request,
  options: { port: number; token: string | null },
): Result.Result<void, AccessError> =>
  Result.pipe(
    checkLocalRequest(request, options.port),
    Result.andThen(() => {
      if (options.token === null) return Result.succeed();
      const bearer = checkToken(request, options.token);
      if (Result.isSuccess(bearer)) return bearer;
      return isCookieAuthenticated(request, options)
        ? Result.succeed()
        : bearer;
    }),
  );

/** 検証エラーを HTTP レスポンスにする。詳細はクライアントに返さない。 */
export const accessErrorResponse = (error: AccessError): Response =>
  error.name === "InvalidTokenError"
    ? new Response("Unauthorized", { status: 401 })
    : new Response("Forbidden", { status: 403 });
