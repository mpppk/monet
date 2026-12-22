import { z } from "zod";

/** URL / ID は既存セッションの二種類に限定する。URLのクエリやフラグメントも受け入れない。 */
const idPattern = /^(?:cse_|session_)[A-Za-z0-9_-]{1,200}$/;
export const parseCloudThreadId = (value: string): string | undefined => {
  const id = value.trim();
  if (idPattern.test(id)) return id;
  const match =
    /^https:\/\/claude\.ai\/code\/((?:cse_|session_)[A-Za-z0-9_-]{1,200})\/?$/.exec(
      id,
    );
  return match?.[1];
};

export const cloudThreadLinks = (id: string) =>
  idPattern.test(id)
    ? {
        browser: `https://claude.ai/code/${id}`,
        desktop: `claude://claude.ai/code/${id}`,
      }
    : undefined;

/** タスク削除で同じ表示名の複数の登録が未所属に戻っても、記録を混同しない。 */
export const cloudThreadDisplayName = (
  row: { id: string; title: string },
  rows: readonly { id: string; title: string }[],
) =>
  rows.some((other) => other.id !== row.id && other.title === row.title)
    ? `${row.title}（登録ID: ${row.id.slice(0, 8)}）`
    : row.title;

export type CloudSendResult =
  | { status: "submitted"; canonicalId: string }
  | { status: "failed" | "unknown"; reason: string };
export type CloudSender = (
  id: string,
  question: string,
) => Promise<CloudSendResult>;

const acknowledgement = z.object({
  ok: z.literal(true),
  session_id: z.string(),
  url: z.string(),
});

export const parseCloudAcknowledgement = (
  id: string,
  output: string,
): CloudSendResult => {
  try {
    const parsed = acknowledgement.parse(JSON.parse(output));
    const canonical = parseCloudThreadId(parsed.url);
    if (
      !canonical?.startsWith("session_") ||
      !idPattern.test(parsed.session_id) ||
      parsed.url !== cloudThreadLinks(canonical)?.browser ||
      (id !== parsed.session_id && id !== canonical)
    )
      throw new Error("Session mismatch");
    return { status: "submitted", canonicalId: canonical };
  } catch {
    return {
      status: "unknown",
      reason:
        "CLIの送信確認を検証できませんでした。クラウド側を確認してください。",
    };
  }
};

export const cloudSendArguments = (id: string, question: string) => [
  "-p",
  "--cloud",
  id,
  "--output-format",
  "json",
  "--",
  question,
];

const MAX_OUTPUT_BYTES = 64 * 1024;
/** CLIの出力そのものは保存・表示しない。認証情報やローカルのパスが含まれうる。 */
export const createCloudSender =
  (executable: string | undefined, timeoutMs = 60_000): CloudSender =>
  async (id, question) => {
    if (!executable)
      return {
        status: "failed",
        reason:
          "Claude Code CLIが見つかりません。インストールしてmonetを起動し直してください。",
      };
    if (!idPattern.test(id) || question.includes("\0"))
      return { status: "failed", reason: "無効なセッションIDまたは質問です。" };
    let child: ReturnType<typeof Bun.spawn<"ignore", "pipe", "ignore">>;
    try {
      child = Bun.spawn([executable, ...cloudSendArguments(id, question)], {
        stdin: "ignore",
        stdout: "pipe",
        stderr: "ignore",
      });
    } catch {
      return {
        status: "failed",
        reason: "Claude Code CLIを起動できませんでした。",
      };
    }
    const reader = child.stdout.getReader();
    let timedOut = false;
    let oversized = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
      void reader.cancel().catch(() => {});
    }, timeoutMs);
    try {
      const decoder = new TextDecoder();
      let output = "";
      let size = 0;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_OUTPUT_BYTES) {
          oversized = true;
          child.kill("SIGKILL");
          await reader.cancel();
          break;
        }
        output += decoder.decode(value, { stream: true });
      }
      const code = await child.exited;
      if (timedOut || oversized)
        return {
          status: "unknown",
          reason:
            "CLIの送信確認を取得できませんでした。重複を避けるため自動再送しません。クラウド側を確認してください。",
        };
      if (code !== 0)
        return {
          status: "failed",
          reason: `Claude Code CLIが終了コード${code}を返しました。ログイン状態・セッションへのアクセス権・CLIのバージョンを確認し、再送前にクラウド側を確認してください。`,
        };
      return parseCloudAcknowledgement(id, output + decoder.decode());
    } catch {
      child.kill("SIGKILL");
      return {
        status: "unknown",
        reason:
          "CLIの送信確認を取得できませんでした。クラウド側を確認してください。",
      };
    } finally {
      clearTimeout(timer);
      reader.releaseLock();
    }
  };
