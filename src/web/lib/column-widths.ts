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
