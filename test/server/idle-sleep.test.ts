import { expect, test } from "bun:test";
import { createIdleSleepGuard } from "../../src/server/idle-sleep.ts";

const setup = (platform: NodeJS.Platform = "darwin") => {
  const log: string[] = [];
  const guard = createIdleSleepGuard({
    platform,
    start: () => {
      log.push("start");
      const { promise, resolve } = Promise.withResolvers<number>();
      return {
        exited: promise,
        kill: () => {
          log.push("stop");
          resolve(0);
        },
      };
    },
    warn: () => log.push("warn"),
  });
  return { guard, log };
};
test("既定はオフ。生成中にオンにし、最後の会話が終わったら解除する", async () => {
  const { guard, log } = setup();
  guard.setCount(1);
  expect(log).toEqual([]);
  guard.setEnabled(true);
  guard.setCount(2);
  guard.setCount(1);
  expect(log).toEqual(["start"]);
  guard.setCount(0);
  guard.setCount(1);
  guard.setEnabled(false);
  guard.setEnabled(true);
  guard.shutdown();
  guard.setCount(1);
  await Promise.resolve();
  expect(log).toEqual(["start", "stop", "start", "stop", "start", "stop"]);
});
test("macOS 以外ではオンでも何もしない", () => {
  const { guard, log } = setup("linux");
  guard.setEnabled(true);
  guard.setCount(1);
  guard.shutdown();
  expect(log).toEqual([]);
});
test("起動できないときは警告だけを出し、次の回答で再試行する", () => {
  const warnings: string[] = [];
  const guard = createIdleSleepGuard({
    platform: "darwin",
    start: () => {
      throw new Error("ENOENT");
    },
    warn: (m) => warnings.push(m),
  });
  guard.setEnabled(true);
  guard.setCount(1);
  guard.setCount(0);
  guard.setCount(1);
  expect(warnings).toHaveLength(2);
});
