import type { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { generateToken } from "./access-control.ts";

const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const lifetime = 30 * 86400000;
export type Device = { id: string; name: string; lastSeen: number };
type Pairing = {
  expires: number;
  ticket: string;
  request?: { id: string; secret: string; name: string; approved: boolean };
};

export const createDevices = (db: Database, now = Date.now) => {
  let pair: Pairing | undefined;
  const current = () => {
    if (pair && pair.expires <= now()) pair = undefined;
    return pair;
  };
  const clients = new Map<string, Set<AbortController>>();
  const disconnect = (id: string) => {
    for (const controller of clients.get(id) ?? []) controller.abort();
    clients.delete(id);
  };
  const expire = () => {
    const rows = db
      .query<{ id: string }, [number]>(
        "DELETE FROM mobile_devices WHERE last_seen<=? RETURNING id",
      )
      .all(now() - lifetime);
    for (const row of rows) disconnect(row.id);
  };
  return {
    issue() {
      pair = { ticket: generateToken(), expires: now() + 120000 };
      return pair.ticket;
    },
    request(ticket: string, name: string) {
      const active = current();
      if (!active || active.request || active.ticket !== ticket || !name.trim())
        return null;
      const secret = generateToken();
      active.request = {
        id: crypto.randomUUID(),
        secret,
        name: name.trim().slice(0, 60),
        approved: false,
      };
      return secret;
    },
    pending() {
      const request = current()?.request;
      return request && !request.approved
        ? { name: request.name, id: request.id }
        : null;
    },
    decide(id: string, approve: boolean) {
      const request = current()?.request;
      if (!request || request.id !== id || request.approved) return;
      if (approve) request.approved = true;
      else pair = undefined;
    },
    redeem(secret: string) {
      const request = current()?.request;
      if (!request || request.secret !== secret) return null;
      if (!request.approved) return "waiting";
      pair = undefined;
      const token = generateToken();
      db.query(
        "INSERT INTO mobile_devices (id,name,token_hash,last_seen) VALUES (?,?,?,?)",
      ).run(request.id, request.name, hash(token), now());
      return token;
    },
    authenticate(token: string) {
      if (!token) return null;
      const time = now();
      return (
        db
          .query<{ id: string }, [number, string, number]>(
            "UPDATE mobile_devices SET last_seen=? WHERE token_hash=? AND last_seen>? RETURNING id",
          )
          .get(time, hash(token), time - lifetime)?.id ?? null
      );
    },
    list() {
      expire();
      return db
        .query<Device, []>(
          "SELECT id,name,last_seen AS lastSeen FROM mobile_devices ORDER BY last_seen DESC",
        )
        .all();
    },
    revoke(id: string | null) {
      if (id === null) pair = undefined;
      const deleted = db
        .query<{ id: string }, [string | null, string | null]>(
          "DELETE FROM mobile_devices WHERE ? IS NULL OR id=? RETURNING id",
        )
        .all(id, id);
      for (const row of deleted) disconnect(row.id);
    },
    watch(id: string, controller: AbortController) {
      const set = clients.get(id) ?? new Set<AbortController>();
      set.add(controller);
      clients.set(id, set);
      return () => {
        set.delete(controller);
        if (!set.size && clients.get(id) === set) clients.delete(id);
      };
    },
    expire,
    stop() {
      pair = undefined;
      for (const id of clients.keys()) disconnect(id);
    },
  };
};
