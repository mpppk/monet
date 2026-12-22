import { MIN_SIDE_PANEL_WIDTH } from "./side-panel-width.ts";
import { MIN_MAIN_WIDTH } from "./sidebar-width.ts";

/** メインを含めた各カラムの最小幅。 */
export const minColumnWidth = (index: number) =>
  index === 0 ? MIN_MAIN_WIDTH : MIN_SIDE_PANEL_WIDTH;

/** 3 カラム以上の幅。均等に収められない場合はメインの最小幅を優先。
 * 最小幅の合計が領域を超えるときだけ横にあふれる。
 * ドラッグ済みの場合は、最小幅を除いた余裕の配分を維持してリサイズする。
 */
export const fitColumnWidths = (
  areaWidth: number,
  count: number,
  previous?: readonly number[],
): number[] => {
  const minimums = Array.from({ length: count }, (_, i) => minColumnWidth(i));
  const minimumTotal = minimums.reduce((sum, width) => sum + width, 0);
  const total = Math.max(minimumTotal, Math.floor(areaWidth));
  if (count < 1 || total === minimumTotal) return minimums;

  const weights =
    previous?.length === count
      ? previous.map((width, i) => Math.max(0, width - minColumnWidth(i)))
      : [];
  const weightTotal = weights.reduce((sum, weight) => sum + weight, 0);
  if (weightTotal > 0) {
    const extra = total - minimumTotal;
    // 累積の割合で整数化し、丸めの誤差で合計幅を超えないようにする。
    let used = 0;
    let cumulative = 0;
    return weights.map((weight, i) => {
      cumulative += weight;
      const next = Math.round((extra * cumulative) / weightTotal);
      const width = minColumnWidth(i) + next - used;
      used = next;
      return width;
    });
  }

  const main = Math.max(MIN_MAIN_WIDTH, Math.floor(total / count));
  const remaining = total - main;
  const rest = count - 1;
  return minimums.map((_, i) =>
    i === 0
      ? main
      : Math.floor((remaining * i) / rest) -
        Math.floor((remaining * (i - 1)) / rest),
  );
};

/** 境界の右側のカラムを操作できる幅。左右のカラムの合計は変えない。 */
export const columnResizeRange = (
  widths: readonly number[],
  right: number,
) => ({
  min: minColumnWidth(right),
  max:
    (widths[right - 1] ?? 0) + (widths[right] ?? 0) - minColumnWidth(right - 1),
});

export const resizeAdjacentColumns = (
  widths: readonly number[],
  right: number,
  width: number,
): number[] => {
  const current = widths[right];
  const left = widths[right - 1];
  if (current === undefined || left === undefined) return [...widths];
  const { min, max } = columnResizeRange(widths, right);
  const next = Math.round(Math.max(min, Math.min(max, width)));
  const result = [...widths];
  result[right] = next;
  result[right - 1] = left + current - next;
  return result;
};

/** 一括調整では、2 カラム時の個別調整と同じ上限を使う。 */
export const commonColumnWidthRange = (areaWidth: number, current = 0) => ({
  min: MIN_SIDE_PANEL_WIDTH,
  // 画面を狭めても、現在の指定幅は失わず再調整できるようにする。
  max: Math.max(
    MIN_SIDE_PANEL_WIDTH,
    Math.floor(areaWidth - MIN_MAIN_WIDTH),
    Math.round(current),
  ),
});

export const clampCommonColumnWidth = (
  areaWidth: number,
  width: number,
  current = 0,
) => {
  const { min, max } = commonColumnWidthRange(areaWidth, current);
  return Number.isFinite(width)
    ? Math.round(Math.min(max, Math.max(min, width)))
    : min;
};

/** 指定幅を各カラムの最小幅まで広げる。合計幅を領域に収める必要はない。 */
export const commonColumnWidths = (
  areaWidth: number,
  count: number,
  width: number,
  current = 0,
): number[] => {
  const common = clampCommonColumnWidth(areaWidth, width, current);
  return Array.from({ length: count }, (_, i) =>
    Math.max(minColumnWidth(i), common),
  );
};

/** 個別幅が異なるときは平均値を初期表示する。実際の幅は操作開始まで変えない。 */
export const initialCommonColumnWidth = (
  areaWidth: number,
  widths: readonly number[],
): number =>
  clampCommonColumnWidth(
    areaWidth,
    widths.reduce((sum, width) => sum + width, 0) / widths.length,
    Math.max(0, ...widths),
  );

type WidthAdjustmentTarget = () => void;
const widthAdjustmentTargets = new Map<HTMLElement, WidthAdjustmentTarget>();
const isVisible = (element: HTMLElement) =>
  element.isConnected &&
  element.getClientRects().length > 0 &&
  !element.closest("[inert]");

/** 表示中のカラムスタックだけをコマンドパレットの対象にする。 */
export const registerColumnWidthAdjustment = (
  element: HTMLElement,
  open: WidthAdjustmentTarget,
) => {
  widthAdjustmentTargets.set(element, open);
  return () => {
    widthAdjustmentTargets.delete(element);
  };
};

export const currentColumnWidthAdjustment = ():
  | WidthAdjustmentTarget
  | undefined => {
  const element = [...widthAdjustmentTargets.keys()].find(isVisible);
  return element === undefined
    ? undefined
    : () => {
        if (isVisible(element)) widthAdjustmentTargets.get(element)?.();
      };
};
