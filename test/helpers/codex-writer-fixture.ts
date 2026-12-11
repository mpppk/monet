import type { AppServerProcess } from "../../src/provider/codex/app-server.ts";

export const CODEX_WRITER_FIXTURE_MODEL = "codex-writer-fixture";

export const createCodexWriterFixture = () => {
  const threadId = crypto.randomUUID();
  const accepted: string[] = [];
  let blocked = true;
  const spawn = (): AppServerProcess => {
    const { readable, writable } = new TransformStream<Uint8Array>();
    const writer = writable.getWriter();
    const exited = Promise.withResolvers<{ code: number; stderr: string }>();
    const send = (message: unknown) => {
      void writer
        .write(new TextEncoder().encode(`${JSON.stringify(message)}\n`))
        .catch(() => {});
    };
    return {
      stdout: readable,
      exited: exited.promise,
      kill: () => {
        void writer.close().catch(() => {});
        exited.resolve({ code: 0, stderr: "" });
      },
      write: (line) => {
        const { id, method, params } = JSON.parse(line) as {
          id?: number;
          method?: string;
          params?: { input?: { text: string }[]; threadId?: string };
        };
        if (id === undefined) return;
        switch (method) {
          case "initialize":
            send({ id, result: { userAgent: "monet/0.174.0" } });
            break;
          case "thread/start":
            send({ id, result: { thread: { id: threadId } } });
            break;
          case "thread/resume":
            if (blocked) {
              blocked = false;
              send({
                id,
                error: {
                  code: -32600,
                  message: `thread ${threadId} already has an active writer`,
                },
              });
            } else if (params?.threadId === threadId) {
              send({ id, result: { thread: { id: threadId } } });
            } else {
              send({
                id,
                error: { code: -32600, message: "unexpected thread" },
              });
            }
            break;
          case "turn/start": {
            const input = params?.input?.[0]?.text ?? "";
            accepted.push(input);
            const turn = { id: crypto.randomUUID(), status: "completed" };
            send({ id, result: { turn } });
            send({
              method: "item/completed",
              params: {
                threadId,
                item: {
                  type: "agentMessage",
                  id: turn.id,
                  text: `Codex の回答: ${input}`,
                },
              },
            });
            send({
              method: "thread/tokenUsage/updated",
              params: {
                threadId,
                turnId: turn.id,
                tokenUsage: {
                  last: {
                    inputTokens: 2_048,
                    cachedInputTokens: 0,
                    cacheWriteInputTokens: 1_536,
                    outputTokens: 16,
                    reasoningOutputTokens: 0,
                  },
                },
              },
            });
            send({ method: "turn/completed", params: { threadId, turn } });
            break;
          }
          default:
            send({
              id,
              error: { code: -32601, message: `unexpected method: ${method}` },
            });
        }
      },
    };
  };
  return { spawn, threadId, accepted };
};
