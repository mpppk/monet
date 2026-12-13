/** -w で親が強制終了した場合も解除する。画面の消灯は妨げない。 */
const startCaffeinate = () =>
  Bun.spawn(["/usr/bin/caffeinate", "-i", "-w", String(process.pid)], {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  });

export const createIdleSleepGuard = ({
  platform = process.platform,
  start = startCaffeinate,
  warn = console.warn,
}: {
  platform?: NodeJS.Platform;
  start?: () => { kill: () => void; exited: Promise<number> };
  warn?: (message: string) => void;
} = {}) => {
  let enabled = false;
  let active = false;
  let child: ReturnType<typeof start> | undefined;
  const release = () => {
    const current = child;
    child = undefined;
    try {
      current?.kill();
    } catch {
      warn("スリープ防止を解除できませんでした。");
    }
  };
  const failed = () =>
    warn(
      "caffeinate を起動できないか、途中で終了しました。スリープ防止なしで回答を続けます。",
    );
  const update = () => {
    if (!enabled || !active || platform !== "darwin") {
      release();
      return;
    }
    if (child) return;
    try {
      const running = start();
      child = running;
      const onExit = () => {
        if (child === running) {
          child = undefined;
          failed();
        }
      };
      void running.exited.then(onExit, onExit);
    } catch {
      failed();
    }
  };
  return {
    setEnabled(value: boolean) {
      enabled = value;
      update();
    },
    setCount(count: number) {
      active = count > 0;
      update();
    },
    shutdown() {
      enabled = false;
      release();
    },
  };
};
