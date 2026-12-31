/** promptfoo の設定。`bun run eval:cos`（scripts/eval-cos.ts）から使う。 */
import path from "node:path";
import { COS_CASES } from "./cases.ts";

const here = (file: string) => `file://${path.join(import.meta.dirname, file)}`;
/** scripts/eval-cos.ts が決めた、比べる対象の一覧。 */
const targets = JSON.parse(process.env.MONET_EVAL_TARGETS ?? "[]") as {
  label: string;
}[];

export default {
  description: "CoS の委任判断",
  sharing: false,
  prompts: ["{{request}}"],
  providers: targets.map((target) => ({
    id: here("provider.ts"),
    label: target.label,
    config: target,
  })),
  tests: COS_CASES.map((testCase) => ({
    description: `[${testCase.kind}] ${testCase.id}: ${testCase.name}`,
    vars: { request: testCase.request, case: testCase },
    metadata: { id: testCase.id, kind: testCase.kind },
    assert: [{ type: "javascript", value: here("grade.ts") }],
  })),
};
