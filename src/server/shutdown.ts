const INTERRUPT_WARNING =
  "実行中のセッションがあります。終了するにはもう一度 Ctrl+C を押してください。";

/** 背景ジョブでは端末を読み取らない。端末を持たないプロセスの tpgid は負になる。 */
const isForeground = (): boolean => {
  if (process.platform === "win32") return true;
  try {
    const result = Bun.spawnSync(
      ["ps", "-o", "pgid=", "-o", "tpgid=", "-p", String(process.pid)],
      { stderr: "ignore" },
    );
    const [group, foreground] = result.stdout.toString().trim().split(/\s+/);
    return (
      result.success &&
      group !== undefined &&
      group === foreground &&
      Number(group) > 0
    );
  } catch {
    return false;
  }
};

type ShutdownOptions = {
  hasActiveSessions: () => boolean;
  shutdown: () => Promise<void>;
  terminal?: NodeJS.Process["stdin"];
  warn?: (message: string) => void;
};

type ShutdownTarget = {
  on: (signal: "SIGINT" | "SIGTERM", handler: () => void) => void;
  once: (event: "exit", handler: () => void) => void;
  exit: (code: number) => void;
};

/** 端末の Ctrl+C と、プロセスに直接送られたシグナルの終了処理を共通にする。 */
export const installShutdownHandlers = (
  {
    hasActiveSessions,
    shutdown,
    terminal,
    warn = console.error,
  }: ShutdownOptions,
  target: ShutdownTarget = process,
) => {
  let warned = false;
  let closing = false;
  let restoreTerminal = () => {};
  const exit = (code: number) => {
    restoreTerminal();
    target.exit(code);
  };
  const close = (code: number) => {
    if (closing) return exit(code);
    closing = true;
    const timeout = setTimeout(() => exit(code), 6000);
    void Promise.resolve()
      .then(shutdown)
      .catch(() => {})
      .finally(() => {
        clearTimeout(timeout);
        exit(code);
      });
  };
  const interrupt = () => {
    if (!warned && !closing && hasActiveSessions()) {
      warned = true;
      warn(INTERRUPT_WARNING);
      return;
    }
    close(130);
  };
  target.on("SIGINT", interrupt);
  target.on("SIGTERM", () => close(143));

  // 端末が SIGINT をプロセスグループ全体へ送ると、最初の Ctrl+C でも AI の子プロセスが止まる。
  // フォアグラウンドでは Ctrl+C を入力として受け取り、monet で扱う。
  if (terminal?.isTTY && isForeground()) {
    const wasRaw = terminal.isRaw;
    try {
      terminal.setRawMode(true);
    } catch {
      return;
    }
    const onData = (bytes: Buffer) => {
      for (const byte of bytes) {
        if (byte === 3) interrupt();
      }
    };
    terminal.on("data", onData);
    restoreTerminal = () => {
      terminal.off("data", onData);
      restoreTerminal = () => {};
      try {
        terminal.setRawMode(wasRaw);
      } catch {
        // 端末が既に閉じられていても終了する。
      }
    };
    target.once("exit", () => restoreTerminal());
  }
};
