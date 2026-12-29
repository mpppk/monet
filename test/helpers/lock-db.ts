/** 別のプロセスとして DB の書き込みロックを取り、指定した時間だけ持つ。使い方: bun lock-db.ts <path> <ms> */
import { Database } from "bun:sqlite";

const [, , path = "", ms = "0"] = process.argv;
const db = new Database(path);
db.exec("PRAGMA busy_timeout = 5000;");
db.exec("BEGIN IMMEDIATE");
console.log("locked");
await Bun.sleep(Number(ms));
db.exec("ROLLBACK");
db.close();
