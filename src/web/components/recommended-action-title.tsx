import type { RecommendedAction } from "../../db/schema.ts";
import { Tooltip } from "./ui/tooltip.tsx";

/** 実行する前に、AI が作った理由と送信される依頼を確認する。 */
export const RecommendedActionTitle = ({
  action,
}: {
  action: RecommendedAction;
}) =>
  action.reason === undefined ? (
    <span className="min-w-0 flex-1 text-sm" title={action.prompt}>
      {action.title}
    </span>
  ) : (
    <Tooltip
      triggerClassName="min-w-0 flex-1 rounded-sm text-left text-sm hover:underline focus-visible:outline-2 focus-visible:outline-ring"
      triggerContent={action.title}
    >
      <span className="block font-medium">推奨理由</span>
      <span className="block break-words">{action.reason}</span>
      <span className="mt-2 block font-medium">
        {action.moveToTaskId === undefined && action.openInDesktop !== true
          ? "送信する依頼"
          : "実行する操作"}
      </span>
      <span className="block max-h-32 overflow-y-auto whitespace-pre-wrap break-words">
        {action.prompt}
      </span>
    </Tooltip>
  );
