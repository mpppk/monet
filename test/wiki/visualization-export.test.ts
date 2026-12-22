import { expect, test } from "bun:test";
import { visualizationExportZip } from "../../src/wiki/visualization-export.ts";

test("書き出したZIPにMarkdownと図のJSONが独立して含まれる", () => {
  const id = crypto.randomUUID();
  const markdown = `図 ![売上](monet:visualization/${id}?revision=2)`;
  const zip = visualizationExportZip({
    schemaVersion: 1,
    markdown,
    visualizations: [
      {
        id,
        revision: 2,
        schemaVersion: 1,
        data: {
          kind: "line",
          title: "売上",
          categories: ["A"],
          series: [{ name: "A", values: [8] }],
        },
      },
    ],
  });
  const view = new DataView(zip.buffer);
  const files = new Map<string, string>();
  let offset = 0;
  const decoder = new TextDecoder();
  while (view.getUint32(offset, true) === 0x04034b50) {
    const size = view.getUint32(offset + 18, true),
      nameSize = view.getUint16(offset + 26, true);
    const start = offset + 30 + nameSize;
    files.set(
      decoder.decode(zip.slice(offset + 30, start)),
      decoder.decode(zip.slice(start, start + size)),
    );
    offset = start + size;
  }
  expect(view.getUint32(offset, true)).toBe(0x02014b50);
  expect(files.get("note.md")).toBe(markdown);
  expect(
    JSON.parse(files.get("manifest.json") ?? "").visualizations[0].path,
  ).toBe(`visualizations/${id}-2.json`);
  expect(
    JSON.parse(files.get(`visualizations/${id}-2.json`) ?? "").data.series[0]
      .values,
  ).toEqual([8]);
});
