import { CopilotClient, RuntimeConnection } from "@microsoft/copilot-sdk";
import { ErrorFactory } from "@praha/error-factory";

export class CopilotError extends ErrorFactory({
  name: "CopilotError",
  message: ({ detail }) => detail,
  fields: ErrorFactory.fields<{ detail: string }>(),
}) {}

export type CopilotConnection = Pick<
  CopilotClient,
  | "start"
  | "stop"
  | "forceStop"
  | "getAuthStatus"
  | "listModels"
  | "createSession"
  | "resumeSession"
> &
  Partial<Pick<CopilotClient, "rpc" | "deleteSession">>;

export type CreateCopilotClient = () => CopilotConnection;

/** 利用者のローカル CLI に標準入出力で接続し、CLI のログインを使う。 */
export const createCopilotClient = (path: string): CopilotClient =>
  new CopilotClient({
    mode: "coding-agent",
    runtime: RuntimeConnection.forSpawnedStdio({ path }),
  });
