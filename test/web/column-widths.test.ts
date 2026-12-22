import { describe, expect, test } from "bun:test";
import {
  columnResizeRange,
  fitColumnWidths,
  resizeAdjacentColumns,
} from "../../src/web/lib/column-widths.ts";

describe("3 カラム以上の幅（#1022）", () => {
  test("表示領域を等分する", () => {
    expect(fitColumnWidths(1200, 3)).toEqual([400, 400, 400]);
    expect(fitColumnWidths(1440, 4)).toEqual([360, 360, 360, 360]);
    expect(fitColumnWidths(1202.6, 3)).toEqual([400, 401, 401]);
  });

  test("最小幅を守り、全カラムが収まるなら残りを分ける", () => {
    expect(fitColumnWidths(1040, 3)).toEqual([360, 340, 340]);
    expect(fitColumnWidths(1320, 4)).toEqual([360, 320, 320, 320]);
    expect(fitColumnWidths(800, 3)).toEqual([360, 320, 320]);
    expect(fitColumnWidths(0, 4)).toEqual([360, 320, 320, 320]);
  });

  test("ドラッグした境界の左右だけを調整し、合計幅を保つ", () => {
    const initial = fitColumnWidths(1200, 3);
    expect(columnResizeRange(initial, 1)).toEqual({ min: 320, max: 440 });
    expect(resizeAdjacentColumns(initial, 1, 10000)).toEqual([360, 440, 400]);
    expect(resizeAdjacentColumns(initial, 2, 460)).toEqual([400, 340, 460]);
    expect(resizeAdjacentColumns(initial, 2, 100)).toEqual([400, 480, 320]);
  });

  test("領域のリサイズに追従し、ドラッグで決めた余裕の配分を維持する", () => {
    const adjusted = resizeAdjacentColumns([400, 400, 400], 2, 450);
    expect(fitColumnWidths(1400, 3, adjusted)).toEqual([440, 380, 580]);
    expect(fitColumnWidths(1100, 3, adjusted)).toEqual([380, 335, 385]);
    expect(fitColumnWidths(800, 3, adjusted)).toEqual([360, 320, 320]);
    // 表示するカラム数が変わったときは等分に戻る
    expect(fitColumnWidths(1440, 4, adjusted)).toEqual([360, 360, 360, 360]);
  });
});
