import { expect, test } from "bun:test";
import { waitForMcpConnections } from "../../src/provider/mcp-env.ts";

test("MCP サーバの接続を待つよう MCP_CONNECTION_NONBLOCKING=0 を足し、ほかの環境変数は残す（#414）", () => {
  const env = { PATH: "/bin", HOME: "/home/a" };
  expect(waitForMcpConnections(env)).toEqual({
    PATH: "/bin",
    HOME: "/home/a",
    MCP_CONNECTION_NONBLOCKING: "0",
  });
  // 元の値は変えない
  expect(env).toEqual({ PATH: "/bin", HOME: "/home/a" });
});

test("Claude Code から引き継いだ MCP_CONNECTION_NONBLOCKING=true も上書きする", () => {
  expect(waitForMcpConnections({ MCP_CONNECTION_NONBLOCKING: "true" })).toEqual(
    { MCP_CONNECTION_NONBLOCKING: "0" },
  );
});
