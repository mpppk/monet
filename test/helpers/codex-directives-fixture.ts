import type { AppServerProcess } from "../../src/provider/codex/app-server.ts";

export const CODEX_DIRECTIVES_FIXTURE_MODEL = "codex-directives-fixture";

export const CODEX_DIRECTIVES_COMMENTARY =
  '::browser-complete{title="Checked monet queue access"}';
export const CODEX_DIRECTIVES_ANSWER = [
  "**確認しました。** [資料](https://example.com/doc) を見てください。",
  '::inbox-item{title="会議準備を記録" summary="午後の相談と面接を確認"}',
  "記法の例は次のとおりです。",
  '```text\n::browser-complete{title="コードの例"}\n```',
  '> ::browser-complete{title="引用の例"}',
  '::unknown-directive{title="未知の例"}',
  '$$\nx = 1\n::browser-complete{title="z"}\n$$',
].join("\n\n");

/** 制御用記法を含む回答を、記法の途中で一度止めながら少しずつ返す Codex App Server。 */
export const spawnCodexDirectivesFixture = (): AppServerProcess => {
  const { readable, writable } = new TransformStream<Uint8Array>();
  const writer = writable.getWriter();
  const exited = Promise.withResolvers<{ code: number; stderr: string }>();
  const send = (message: unknown) =>
    writer
      .write(new TextEncoder().encode(`${JSON.stringify(message)}\n`))
      .catch(() => {});
  const answer = async (threadId: string, turn: { id: string }) => {
    for (const [phase, text, pauseAt] of [
      ["commentary", CODEX_DIRECTIVES_COMMENTARY, 30],
      ["final_answer", CODEX_DIRECTIVES_ANSWER, 0],
    ] as const) {
      const id = crypto.randomUUID();
      for (let i = 0; i < text.length; i += 10) {
        await send({
          method: "item/agentMessage/delta",
          params: { threadId, itemId: id, delta: text.slice(i, i + 10) },
        });
        await Bun.sleep(i + 10 === pauseAt ? 1_500 : 10);
      }
      await send({
        method: "item/completed",
        params: { threadId, item: { type: "agentMessage", id, text, phase } },
      });
      await Bun.sleep(phase === "commentary" ? 1_000 : 0);
    }
    await send({ method: "turn/completed", params: { threadId, turn } });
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
        params?: { threadId?: string };
      };
      if (id === undefined) return;
      switch (method) {
        case "initialize":
          void send({ id, result: { userAgent: "monet/0.177.4" } });
          break;
        case "thread/start":
        case "thread/fork":
          void send({ id, result: { thread: { id: crypto.randomUUID() } } });
          break;
        case "thread/resume":
          void send({ id, result: { thread: { id: params?.threadId } } });
          break;
        case "turn/start": {
          const turn = { id: crypto.randomUUID(), status: "completed" };
          void send({ id, result: { turn } });
          void answer(params?.threadId ?? "", turn);
          break;
        }
        default:
          void send({
            id,
            error: { code: -32601, message: `unexpected method: ${method}` },
          });
      }
    },
  };
};
