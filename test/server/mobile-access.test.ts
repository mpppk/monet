import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runMigrations } from "../../src/db/migrate.ts";
import {
  createMobileAccess,
  onNetwork,
} from "../../src/server/mobile-access.ts";
import { createDevices } from "../../src/server/mobile-devices.ts";
import index from "../../src/web/index.html";

const setup = () => {
  const db = new Database(":memory:");
  runMigrations(db);
  let time = 1000;
  const clock = () => time;
  const devices = createDevices(db, clock);
  const pair = () => {
    const ticket = devices.issue();
    const secret = devices.request(ticket, "スマホ");
    const pending = devices.pending();
    if (!pending || !secret) throw Error("missing request");
    expect(devices.request(ticket, "再利用")).toBeNull();
    expect(devices.redeem(secret)).toBe("waiting");
    devices.decide(pending.id, true);
    const token = devices.redeem(secret);
    if (!token || token === "waiting") throw Error("missing device");
    expect(devices.redeem(secret)).toBeNull();
    expect(devices.request(ticket, "再利用")).toBeNull();
    return { token, id: pending.id };
  };
  return {
    db,
    devices,
    pair,
    clock,
    advance: (ms: number) => {
      time += ms;
    },
  };
};

test("同じサブネットの IPv4 だけを許可する", () => {
  const network = {
    name: "en0",
    address: "192.168.1.10",
    netmask: "255.255.255.128",
    mac: "test",
  };
  expect(onNetwork("192.168.1.12", network)).toBe(true);
  expect(onNetwork("192.168.1.200", network)).toBe(false);
  expect(onNetwork("::1", network)).toBe(false);
});
test("ペアリングの拒否・期限切れ・別の要求からの承認を拒む", () => {
  const { devices, advance } = setup();
  const ticket = devices.issue();
  const secret = devices.request(ticket, "スマホ");
  const pending = devices.pending();
  if (!pending || !secret) throw Error("missing");
  devices.decide("other", true);
  expect(devices.redeem(secret)).toBe("waiting");
  devices.decide(pending.id, false);
  expect(devices.redeem(secret)).toBeNull();
  expect(devices.request(ticket, "再要求")).toBeNull();
  const next = devices.issue();
  advance(120000);
  expect(devices.request(next, "期限切れ")).toBeNull();
  expect(devices.list()).toHaveLength(0);
});
test("端末の認証情報はハッシュで保持し、再起動後も最終利用から30日間だけ有効", () => {
  const { db, pair, advance, clock } = setup();
  const { token, id } = pair();
  expect(
    JSON.stringify(db.query("select * from mobile_devices").all()),
  ).not.toContain(token);
  const restarted = createDevices(db, clock);
  advance(29 * 86400000);
  expect(restarted.authenticate(token)).toBe(id);
  advance(30 * 86400000);
  expect(restarted.authenticate(token)).toBeNull();
  expect(restarted.list()).toHaveLength(0);
});
test("個別解除・停止・全解除で該当する接続を切る", () => {
  const { devices, pair } = setup();
  const a = pair(),
    b = pair();
  const x = new AbortController(),
    y = new AbortController();
  devices.watch(a.id, x);
  devices.watch(b.id, y);
  devices.revoke(a.id);
  expect(x.signal.aborted).toBe(true);
  expect(y.signal.aborted).toBe(false);
  expect(devices.authenticate(a.token)).toBeNull();
  devices.stop();
  expect(y.signal.aborted).toBe(true);
  expect(devices.authenticate(b.token)).toBe(b.id);
  devices.revoke(null);
  expect(devices.authenticate(b.token)).toBeNull();
});

test.skipIf(!Bun.which("openssl"))(
  "HTTPS で承認した端末だけを通し、登録解除でストリームも閉じる",
  async () => {
    const { db } = setup();
    const dir = mkdtempSync(join(tmpdir(), "monet-tls-"));
    const key = join(dir, "key.pem"),
      cert = join(dir, "cert.pem");
    const address = "127.0.0.1";
    let cancelled = false;
    const mobile = createMobileAccess(
      db,
      index,
      async () =>
        new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(new Uint8Array([42]));
            },
            cancel() {
              cancelled = true;
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        ),
      () => [{ name: "lo", mac: "test", address, netmask: "255.0.0.0" }],
      { MONET_LAN_CERT: cert, MONET_LAN_KEY: key },
    );
    try {
      expect(mobile.manage({ action: "start", address }).origin).toBeNull();
      const result = Bun.spawnSync([
        "openssl",
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "1",
        "-keyout",
        key,
        "-out",
        cert,
        "-subj",
        "/CN=127.0.0.1",
        "-addext",
        "subjectAltName=IP:127.0.0.1",
      ]);
      expect(result.exitCode).toBe(0);
      const { origin } = mobile.manage({ action: "start", address });
      if (!origin) throw Error("HTTPS");
      const post = (
        path: string,
        body: unknown,
        cookie = "",
        source = origin,
      ) =>
        fetch(origin + path, {
          method: "POST",
          headers: {
            origin: source,
            cookie,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
          tls: { rejectUnauthorized: false },
        });
      expect((await post("/orpc/test", {})).status).toBe(401);
      const qr = mobile.manage({ action: "issue" }).qr;
      if (!qr) throw Error("QR");
      const ticket = new URL(qr).hash.slice(1);
      const secret = await (
        await post("/pair/start", { ticket, name: "スマホ" })
      ).text();
      expect((await post("/pair/finish", { secret })).status).toBe(202);
      const pending = mobile.manage({ action: "status" }).pending;
      if (!pending) throw Error("pending");
      mobile.manage({ action: "decide", approve: true, id: pending.id });
      const response = await post("/pair/finish", { secret });
      expect(response.status).toBe(204);
      const cookie = response.headers.get("set-cookie")?.split(";")[0];
      expect(cookie).toBeTruthy();
      expect(
        (await post("/orpc/test", {}, cookie, "https://example.com")).status,
      ).toBe(403);
      const stream = await post("/orpc/test", {}, cookie);
      expect(stream.status).toBe(200);
      const reader = stream.body?.getReader();
      expect((await reader?.read())?.value?.[0]).toBe(42);
      mobile.manage({ action: "revoke", id: pending.id });
      expect((await reader?.read())?.done).toBe(true);
      expect(cancelled).toBe(true);
      expect((await post("/orpc/test", {}, cookie)).status).toBe(401);
    } finally {
      mobile.stop();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
