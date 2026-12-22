import { appendFile } from "node:fs/promises";

type Attempt = {
  status: string;
  duration: number;
};

type ReportTest = {
  status: string;
  results: Attempt[];
};

type ReportSuite = {
  title: string;
  file?: string;
  line?: number;
  suites?: ReportSuite[];
  specs?: { title: string; file: string; line: number; tests: ReportTest[] }[];
};

type Report = {
  suites: ReportSuite[];
  stats: { duration: number };
};

export const summarizeTimings = (report: Report) => {
  const cases: {
    location: string;
    title: string;
    durationMs: number;
    attempts: number;
    status: string;
  }[] = [];

  const visit = (suite: ReportSuite, parents: string[]) => {
    const path = [...parents, suite.title].filter(Boolean);
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests) {
        cases.push({
          location: `${spec.file}:${spec.line}`,
          title: [...path, spec.title].join(" › "),
          durationMs: test.results.reduce(
            (sum, result) => sum + result.duration,
            0,
          ),
          attempts: test.results.length,
          status: test.status,
        });
      }
    }
    for (const child of suite.suites ?? []) visit(child, path);
  };
  for (const suite of report.suites) visit(suite, []);

  return {
    durationMs: report.stats.duration,
    tests: cases.length,
    totalTestMs: cases.reduce((sum, item) => sum + item.durationMs, 0),
    cases: cases.sort((a, b) => b.durationMs - a.durationMs),
  };
};

if (import.meta.main) {
  const [input, output] = Bun.argv.slice(2);
  if (!input || !output)
    throw new Error(
      "Usage: bun scripts/e2e-timings.ts <report.json> <timing.json>",
    );
  const report = (await Bun.file(input).json()) as Report;
  const timings = summarizeTimings(report);
  // Playwrightの生のレポートにはエラーログ・標準出力・添付などが含まれる。
  // 公開リポジトリのartifactには計測に必要な項目だけを残す。
  await Bun.write(output, JSON.stringify(timings, null, 2));
  const summary = [
    `### E2E timings: ${timings.tests} tests, ${(timings.durationMs / 1000).toFixed(1)} s elapsed`,
    "",
    "| 秒 | 試行 | 結果 | テスト |",
    "| ---: | ---: | --- | --- |",
    ...timings.cases.slice(0, 20).map((test) => {
      const label = `${test.location} ${test.title}`
        .replaceAll("|", "\\|")
        .replaceAll("\n", " ");
      return `| ${(test.durationMs / 1000).toFixed(2)} | ${test.attempts} | ${test.status} | ${label} |`;
    }),
    "",
  ].join("\n");
  if (process.env.GITHUB_STEP_SUMMARY)
    await appendFile(process.env.GITHUB_STEP_SUMMARY, summary);
  else console.log(summary);
}
