/**
 * CoS の委任判断を promptfoo で測る。使い方は docs/testing.md を参照。
 *
 *   bun run eval:cos --model sonnet,opus --repeat 3
 *   bun run eval:cos --root before=../monet --root after=. --repeat 3
 */
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";

const PROMPTFOO = "promptfoo@0.128.0";
const REPO = path.resolve(import.meta.dir, "..");
const CONFIG = path.join(REPO, "test/evals/cos/promptfooconfig.ts");
const HOME = path.join(REPO, ".promptfoo");

const { values } = parseArgs({
  options: {
    model: { type: "string", default: "sonnet" },
    root: { type: "string", multiple: true, default: ["current=."] },
    start: { type: "string", default: "confirm" },
    repeat: { type: "string", default: "1" },
    jobs: { type: "string", default: "4" },
    filter: { type: "string" },
  },
});

const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};
const starts =
  values.start === "both" ? ["confirm", "requested"] : [values.start];
if (starts.some((start) => start !== "confirm" && start !== "requested"))
  fail("--start は confirm・requested・both のどれかを指定してください。");
const roots = values.root.map((value) => {
  const [label = "", dir] = value.split(/=(.*)/s);
  if (!label || !dir)
    return fail(`--root は 名前=パス で指定してください: ${value}`);
  return { label, root: path.resolve(dir) };
});
for (const { root } of roots)
  if (!(await Bun.file(path.join(root, "src/chat/cos.ts")).exists()))
    fail(`monet の作業ツリーではありません: ${root}`);
const targets = values.model.split(",").flatMap((model) =>
  starts.flatMap((start) =>
    roots.map(({ label, root }) => ({
      label: [label, model, ...(values.start === "both" ? [start] : [])].join(
        " ",
      ),
      model,
      root,
      start,
    })),
  ),
);

const results = path.join(HOME, "results");
await mkdir(results, { recursive: true });
const output = path.join(
  results,
  // 同時に起動しても重ならないように、プロセスの番号も付ける
  `${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}.json`,
);
const PROXY_KEYS = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"];
const block = process.env.MONET_EVAL_BLOCK_PROXY ?? "http://127.0.0.1:9";
const child = Bun.spawn(
  [
    process.execPath,
    "x",
    PROMPTFOO,
    "eval",
    ...["--config", CONFIG],
    ...["--output", output],
    ...["--repeat", values.repeat],
    ...["--max-concurrency", values.jobs],
    ...(values.filter ? ["--filter-pattern", values.filter] : []),
    ...["--no-cache", "--no-share", "--no-write", "--no-table"],
  ],
  {
    stdio: ["ignore", "inherit", "inherit"],
    env: {
      ...process.env,
      MONET_EVAL_TARGETS: JSON.stringify(targets),
      MONET_EVAL_BUN: process.execPath,
      PROMPTFOO_CONFIG_DIR: HOME,
      PROMPTFOO_DISABLE_TELEMETRY: "1",
      PROMPTFOO_DISABLE_UPDATE: "1",
      PROMPTFOO_DISABLE_SHARING: "1",
      PROMPTFOO_DISABLE_REMOTE_GENERATION: "1",
      // テレメトリを切っても「切った」という記録は送られるので、promptfoo 自体の通信は届かない先に向ける。
      // モデルを呼ぶ子プロセスには、元の設定を渡し直す（provider.ts）
      MONET_EVAL_PROXY_ENV: JSON.stringify(
        Object.fromEntries(
          PROXY_KEYS.flatMap((key) =>
            process.env[key] === undefined ? [] : [[key, process.env[key]]],
          ),
        ),
      ),
      HTTP_PROXY: block,
      HTTPS_PROXY: block,
      ALL_PROXY: block,
      NO_PROXY: "",
    },
  },
);
const exitCode = await child.exited;

type Row = {
  success: boolean;
  error?: string | null;
  provider: { label?: string };
  testCase: { description?: string };
  response?: { error?: string; metadata?: { promptHash?: string } };
  gradingResult?: { reason?: string } | null;
};
if (!(await Bun.file(output).exists())) fail("結果を書き出せませんでした。");
const rows: Row[] = (await Bun.file(output).json()).results.results;
const labels = targets.map(({ label }) => label);
const of = (label: string, description?: string) =>
  rows.filter(
    (row) =>
      row.provider.label === label &&
      (description === undefined || row.testCase.description === description),
  );
// 実行できなかった回は、判断の誤りと分けて数える
const failedToRun = (row: Row) => !!row.response?.error;
const rate = (list: Row[]) => {
  const errors = list.filter(failedToRun).length;
  return `${list.filter((row) => row.success).length}/${list.length - errors}${errors ? ` (実行失敗 ${errors})` : ""}`;
};
if (
  rows.length === 0 ||
  rows.some((row) => !labels.includes(row.provider.label ?? ""))
)
  fail(`結果を集計できませんでした: ${output}`);
const cases = [...new Set(rows.map((row) => row.testCase.description))];
console.log("\n合格した回数 / 採点した回数");
for (const label of labels) {
  const hashes = new Set(
    of(label).flatMap((row) => row.response?.metadata?.promptHash ?? []),
  );
  console.log(
    `\n${label}（指示文 ${[...hashes].join("・") || "不明"}）: ${rate(of(label))}`,
  );
  for (const description of cases) {
    const list = of(label, description);
    console.log(`  ${rate(list)}  ${description}`);
    for (const reason of new Set(
      list
        .filter((row) => !row.success)
        .map(
          (row) =>
            row.response?.error ?? row.gradingResult?.reason ?? row.error,
        ),
    ))
      console.log(`      ${String(reason).split("\n").join("\n      ")}`);
  }
}
console.log(`\n詳細: ${path.relative(process.cwd(), output)}`);
process.exit(exitCode);
