import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { installShutdownHandlers } from "../../src/server/shutdown.ts";

const setup = (
  active: boolean,
  shutdown: () => Promise<void> = async () => {},
) => {
  const signal = new EventEmitter();
  const warnings: string[] = [];
  const { promise: exited, resolve } = Promise.withResolvers<number>();
  installShutdownHandlers(
    {
      hasActiveSessions: () => active,
      shutdown,
      warn: (message) => warnings.push(message),
    },
    Object.assign(signal, { exit: resolve }),
  );
  return { signal, warnings, exited };
};

test("実行中の Ctrl+C は最初の一回で終了せず、二回目で停止する", async () => {
  let stopped = false;
  const { signal, warnings, exited } = setup(true, async () => {
    stopped = true;
  });
  signal.emit("SIGINT");
  expect(warnings).toEqual([
    "実行中のセッションがあります。終了するにはもう一度 Ctrl+C を押してください。",
  ]);
  expect(stopped).toBe(false);
  signal.emit("SIGINT");
  expect(await exited).toBe(130);
  expect(stopped).toBe(true);
});

test("実行中のセッションがなければ一回の Ctrl+C で終了する", async () => {
  const { signal, warnings, exited } = setup(false, async () => {
    throw new Error("cleanup failed");
  });
  signal.emit("SIGINT");
  expect(await exited).toBe(130);
  expect(warnings).toHaveLength(0);
});

test("SIGTERM はセッションの有無にかかわらず終了する", async () => {
  const { signal, warnings, exited } = setup(true);
  signal.emit("SIGTERM");
  expect(await exited).toBe(143);
  expect(warnings).toHaveLength(0);
});
