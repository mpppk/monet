/** promptfoo の provider から起動され、1 ケースの結果を標準出力の最後の行に JSON で書く。 */
import type { CosCase } from "./cases.ts";
import { type CosRun, runCosCase } from "./harness.ts";

const { testCase, run } = JSON.parse(process.argv[2] ?? "") as {
  testCase: CosCase;
  run: CosRun;
};
try {
  const outcome = await runCosCase(testCase, run);
  await Bun.write(Bun.stdout, `\n${JSON.stringify(outcome)}\n`);
  process.exit(0);
} catch (error) {
  console.error(error);
  process.exit(1);
}
