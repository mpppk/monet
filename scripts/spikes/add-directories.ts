#!/usr/bin/env bun
/**
 * Spike #513: 承認で「このフォルダへのアクセスを許可」したときの挙動を確かめる。
 * 実機の claude を使う（サブスクの利用枠を少し消費する）。
 *
 *   bun scripts/spikes/add-directories.ts
 *
 * - 会話のディレクトリの外のファイルを Read するとき、canUseTool の suggestions に何が入るか
 * - 許可の返り値の updatedPermissions で、suggestions をそのまま返す・ファイルの親ディレクトリを
 *   addDirectories（destination: session）で返すと、同じディレクトリの別のファイルを読むときに
 *   canUseTool が呼ばれないか
 *
 * 結果（2026-12）: suggestions は addDirectories ではなく addRules
 * （Read(//<親ディレクトリ>/**)）。親ディレクトリを addDirectories（session）で返すと、
 * 2 つ目のファイルでは canUseTool が呼ばれない。docs/spikes/add-directories.md を参照。
 */
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  type CanUseTool,
  type PermissionUpdate,
  query,
  type SDKMessage,
} from "@anthropic-ai/claude-agent-sdk";

const main = async () => {
  const claudePath = Bun.which("claude");
  if (claudePath === null) throw new Error("claude が見つかりません");
  const root = await mkdtemp(path.join(tmpdir(), "monet-add-dir-"));
  const cwd = path.join(root, "work");
  const outside = path.join(root, "outside");
  await mkdir(cwd, { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(path.join(outside, "a.txt"), "あお\n");
  await writeFile(path.join(outside, "b.txt"), "みどり\n");

  const run = async (
    label: string,
    grant: "once" | "suggestions" | "directory",
  ) => {
    const calls: unknown[] = [];
    const canUseTool: CanUseTool = async (toolName, input, context) => {
      calls.push({
        toolName,
        input,
        blockedPath: context.blockedPath,
        decisionReason: context.decisionReason,
        description: context.description,
        suggestions: context.suggestions,
      });
      const target =
        typeof input.file_path === "string" ? input.file_path : undefined;
      const updatedPermissions: PermissionUpdate[] =
        grant === "suggestions"
          ? (context.suggestions ?? [])
          : grant === "directory" && target !== undefined
            ? [
                {
                  type: "addDirectories",
                  directories: [path.dirname(target)],
                  destination: "session",
                },
              ]
            : [];
      return updatedPermissions.length === 0
        ? { behavior: "allow", updatedInput: input }
        : { behavior: "allow", updatedInput: input, updatedPermissions };
    };
    let text = "";
    for await (const m of query({
      prompt: `Read ツールで ${path.join(outside, "a.txt")} を読み、次に ${path.join(outside, "b.txt")} を読んで、2 つの中身を続けて答えて。ほかのツールは使わないで。`,
      options: {
        cwd,
        model: "haiku",
        pathToClaudeCodeExecutable: claudePath,
        settingSources: [],
        tools: ["Read"],
        maxTurns: 6,
        canUseTool,
      },
    }) as AsyncIterable<SDKMessage>) {
      if (m.type === "result")
        text = m.subtype === "success" ? m.result : m.subtype;
    }
    console.log(`\n## ${label}`);
    console.log(JSON.stringify(calls, null, 2));
    console.log("回答:", text);
  };

  await run("通常の許可（その 1 回だけ）", "once");
  await run("suggestions をそのまま返す", "suggestions");
  await run("親ディレクトリを addDirectories（session）で返す", "directory");
};

await main();
