import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { runMigrations } from "../../src/db/migrate.ts";
import { onNetwork } from "../../src/server/mobile-access.ts";
import { createDevices } from "../../src/server/mobile-devices.ts";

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
