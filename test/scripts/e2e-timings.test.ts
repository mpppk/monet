import { expect, test } from "bun:test";
import { summarizeTimings } from "../../scripts/e2e-timings.ts";

test("collects test, elapsed and attempt durations without copying report logs", () => {
  const report = {
    stats: { duration: 5200 },
    suites: [
      {
        title: "file",
        suites: [
          {
            title: "group",
            specs: [
              {
                title: "fast",
                file: "sample.e2e.ts",
                line: 2,
                tests: [
                  {
                    status: "expected",
                    results: [
                      {
                        status: "passed",
                        duration: 400,
                        stdout: ["private output"],
                      },
                    ],
                  },
                ],
              },
              {
                title: "retry",
                file: "sample.e2e.ts",
                line: 4,
                tests: [
                  {
                    status: "flaky",
                    results: [
                      {
                        status: "failed",
                        duration: 1200,
                        stderr: ["private error"],
                      },
                      { status: "passed", duration: 800 },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  };
  const result = summarizeTimings(report);
  expect(result.tests).toBe(2);
  expect(result.durationMs).toBe(5200);
  expect(result.totalTestMs).toBe(2400);
  expect(result.cases[0]).toMatchObject({
    title: "file › group › retry",
    durationMs: 2000,
    attempts: 2,
    status: "flaky",
  });
  expect(JSON.stringify(result)).not.toContain("private");
});
