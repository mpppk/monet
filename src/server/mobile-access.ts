import type { Database } from "bun:sqlite";
import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { isIPv4 } from "node:net";
import { networkInterfaces } from "node:os";
import * as z from "zod";
import { AUTH_MODE_PATH } from "./auth-mode.ts";
import { createDevices } from "./mobile-devices.ts";
import page from "./mobile-pair.txt" with { type: "text" };

type Network = { name: string; address: string; netmask: string; mac: string };
const networks = (): Network[] => {
  try {
    return Object.entries(networkInterfaces()).flatMap(([name, items]) =>
      (items ?? [])
        .filter(
          (i) =>
            !i.internal &&
            i.family === "IPv4" &&
            /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(i.address),
        )
        .map(({ address, netmask, mac }) => ({ name, address, netmask, mac })),
    );
  } catch {
    return [];
  }
};
const bits = (address: string) =>
  address.split(".").reduce((n, part) => (n << 8) | Number(part), 0);
export const onNetwork = (ip: string, network: Network) =>
  isIPv4(ip) &&
  isIPv4(network.netmask) &&
  bits(network.netmask) !== 0 &&
  ((bits(ip) ^ bits(network.address)) & bits(network.netmask)) === 0;
const withCookie = (source: Headers, token: string) => {
  const headers = new Headers(source);
  headers.set("Set-Cookie", deviceCookie(token));
  headers.set("Cache-Control", "no-store");
  return headers;
};
const forbidden = () => new Response(null, { status: 403 });
const noCache = { "Cache-Control": "no-store" };
const cookie = "__Host-monet-device";
const deviceCookie = (token: string) =>
  `${cookie}=${token}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=2592000`;
export const mobileCommand = z.discriminatedUnion("action", [
  z.object({ action: z.literal("status") }),
  z.object({ action: z.literal("start"), address: z.string() }),
  z.object({ action: z.literal("stop") }),
  z.object({ action: z.literal("issue") }),
  z.object({
    action: z.literal("decide"),
    id: z.string(),
    approve: z.boolean(),
  }),
  z.object({ action: z.literal("revoke"), id: z.string().nullable() }),
]);
export type MobileCommand = z.infer<typeof mobileCommand>;
export type MobileAccess = ReturnType<typeof createMobileAccess>;

export const createMobileAccess = (
  db: Database,
  index: Bun.HTMLBundle,
  rpc: (req: Request) => Promise<Response>,
  interfaces = networks,
  env: Record<string, string | undefined> = process.env,
) => {
  const devices = createDevices(db);
  let active: { origin: string; stop: () => void } | undefined;
  let error = "";
  const stop = () => {
    const previous = active;
    active = undefined;
    devices.stop();
    previous?.stop();
  };
  const start = (address: string) => {
    if (active) return;
    error = "";
    const network = interfaces().find((n) => n.address === address);
    if (!network) {
      error = "利用できる LAN アドレスがありません。";
      return;
    }
    const {
      MONET_LAN_CERT: certPath,
      MONET_LAN_KEY: keyPath,
      MONET_LAN_HOST: host = address,
    } = env;
    if (!certPath || !keyPath) {
      error =
        "MONET_LAN_CERT と MONET_LAN_KEY に証明書と秘密鍵のパスを指定してください。";
      return;
    }
    if (!/^[a-z0-9.-]+$/i.test(host) || !URL.canParse(`https://${host}`)) {
      error = "接続先のホスト名を確認してください。";
      return;
    }
    const origin = new URL(`https://${host}:45443`).origin;
    const current = () =>
      interfaces().some(
        (i) =>
          i.address === address &&
          i.name === network.name &&
          i.netmask === network.netmask &&
          i.mac === network.mac,
      );
    try {
      const cert = readFileSync(certPath),
        key = readFileSync(keyPath);
      const x509 = new X509Certificate(cert);
      if (
        !(isIPv4(host) ? x509.checkIP(host) : x509.checkHost(host)) ||
        Date.now() < Date.parse(x509.validFrom) ||
        Date.now() >= Date.parse(x509.validTo)
      ) {
        error = "証明書のホスト名または有効期限を確認してください。";
        return;
      }
      const allowed = (req: Request, ip: string | undefined) => {
        const source = req.headers.get("origin");
        return (
          !!ip &&
          onNetwork(ip, network) &&
          current() &&
          req.headers.get("host") === new URL(origin).host &&
          (source === null || source === origin)
        );
      };
      const server = Bun.serve({
        hostname: address,
        port: 45443,
        tls: { cert, key },
        development: false,
        idleTimeout: 0,
        routes: {
          "/pair": (req, s) =>
            allowed(req, s.requestIP(req)?.address)
              ? new Response(page, {
                  headers: {
                    ...noCache,
                    "Content-Type": "text/html;charset=utf-8",
                    "Referrer-Policy": "no-referrer",
                    "Content-Security-Policy":
                      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
                  },
                })
              : forbidden(),
          "/pair/:step": async (req, s) => {
            if (
              !allowed(req, s.requestIP(req)?.address) ||
              req.method !== "POST" ||
              req.headers.get("origin") !== origin ||
              Number(req.headers.get("content-length") ?? Infinity) > 4096
            )
              return forbidden();
            const body = await req.json().catch(() => null);
            if (!active || active.origin !== origin) return forbidden();
            if (req.params.step === "start" && typeof body?.name === "string") {
              const secret = devices.request(body.ticket, body.name);
              return secret
                ? new Response(secret, { headers: noCache })
                : forbidden();
            }
            if (req.params.step !== "finish") return forbidden();
            const token = devices.redeem(body?.secret);
            if (!token) return forbidden();
            if (token === "waiting")
              return new Response(null, { status: 202, headers: noCache });
            return new Response(null, {
              status: 204,
              headers: {
                ...noCache,
                "Set-Cookie": deviceCookie(token),
              },
            });
          },
          [AUTH_MODE_PATH]: (req, s) =>
            allowed(req, s.requestIP(req)?.address)
              ? Response.json(
                  {
                    tokenRequired: true,
                    cookieAuthenticated: !!devices.authenticate(readToken(req)),
                  },
                  { headers: noCache },
                )
              : forbidden(),
          "/orpc/*": async (req, s) => {
            if (
              !allowed(req, s.requestIP(req)?.address) ||
              req.headers.get("origin") !== origin ||
              req.method !== "POST"
            )
              return forbidden();
            const token = readToken(req);
            const id = devices.authenticate(token);
            if (!id) return new Response(null, { status: 401 });
            const controller = new AbortController();
            const release = devices.watch(id, controller);
            try {
              const signal = AbortSignal.any([controller.signal, req.signal]);
              const response = await rpc(new Request(req, { signal }));
              if (signal.aborted) {
                release();
                await response.body?.cancel();
                return forbidden();
              }
              if (!response.body) {
                release();
                return response;
              }
              const reader = response.body.getReader();
              const cancel = () => {
                void reader.cancel().catch(() => {});
                release();
              };
              signal.addEventListener("abort", cancel, { once: true });
              const body = new ReadableStream({
                async pull(out) {
                  try {
                    const chunk = await reader.read();
                    if (chunk.done) {
                      release();
                      out.close();
                    } else out.enqueue(chunk.value);
                  } catch (e) {
                    release();
                    out.error(e);
                  }
                },
                cancel,
              });
              return new Response(body, {
                headers: withCookie(response.headers, token),
                status: response.status,
              });
            } catch {
              release();
              return new Response(null, { status: 500 });
            }
          },
          "/*": index,
        },
      });
      if (server.port !== 45443) {
        void server.stop(true);
        error = "ポート 45443 を使用できません。";
        return;
      }
      const timer = setInterval(() => {
        if (!current() || Date.now() >= Date.parse(x509.validTo)) {
          stop();
          error = "ネットワーク変更または証明書の期限切れにより停止しました。";
          return;
        }
        devices.expire();
      }, 3000);
      active = {
        origin,
        stop: () => {
          clearInterval(timer);
          void server.stop(true);
        },
      };
    } catch {
      error =
        "HTTPS を開始できません。証明書と秘密鍵、アドレス、ポート 45443 を確認してください。";
    }
  };
  const readToken = (req: Request) => {
    const token = req.headers
      .get("cookie")
      ?.split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith(`${cookie}=`))
      ?.slice(cookie.length + 1);
    return token ?? "";
  };
  return {
    stop,
    manage(input: MobileCommand) {
      let qr: string | null = null;
      switch (input.action) {
        case "start":
          start(input.address);
          break;
        case "stop":
          stop();
          error = "";
          break;
        case "issue":
          if (active) qr = `${active.origin}/pair#${devices.issue()}`;
          break;
        case "decide":
          devices.decide(input.id, input.approve);
          break;
        case "revoke":
          devices.revoke(input.id);
          break;
      }
      return {
        addresses: interfaces().map((n) => n.address),
        origin: active?.origin ?? null,
        qr,
        pending: devices.pending(),
        devices: devices.list(),
        error,
      };
    },
  };
};
