#!/usr/bin/env bun
/** 実際のClaude CLIは起動しない。argv境界と受付JSONだけを確認する実行ファイル。 */
const args = Bun.argv.slice(2);
if (
  args.length !== 7 ||
  args[0] !== "-p" ||
  args[1] !== "--cloud" ||
  args[3] !== "--output-format" ||
  args[4] !== "json" ||
  args[5] !== "--"
)
  process.exit(12);
const id = args[2] ?? "";
const question = args[6] ?? "";
if (question === "fixture failure") process.exit(7);
if (question === "fixture timeout") await Bun.sleep(30_000);
if (question === "fixture oversized") console.log("X".repeat(70_000));
else if (question === "fixture malformed") console.log("not JSON");
else if (question === "fixture mismatched")
  console.log(
    JSON.stringify({
      ok: true,
      session_id: "cse_other",
      url: "https://claude.ai/code/session_other",
    }),
  );
else {
  const canonical = id.startsWith("cse_")
    ? id.replace(/^cse_/, "session_")
    : id;
  console.log(
    JSON.stringify({
      ok: true,
      session_id: id,
      url: `https://claude.ai/code/${canonical}`,
    }),
  );
}
