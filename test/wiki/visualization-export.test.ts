import { expect, test } from "bun:test";
import {
  parseVisualizationExportZip,
  visualizationBundleSchema,
  visualizationExportZip,
} from "../../src/wiki/visualization-export.ts";
import { remapVisualizationReferences } from "../../src/wiki/visualization-references.ts";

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

test("書き出しZIPを厳格に読み込める。圧縮・traversal・CRC改変・不明版・余剰データは拒否する", () => {
  const id = crypto.randomUUID();
  const bundle = {
    schemaVersion: 1 as const,
    markdown: `![売上](monet:visualization/${id}?revision=5)`,
    visualizations: [
      {
        id,
        revision: 5,
        schemaVersion: 1 as const,
        data: {
          kind: "bar" as const,
          title: "売上",
          categories: ["A"],
          series: [{ name: "A", values: [3] }],
        },
      },
    ],
  };
  const zip = visualizationExportZip(bundle);
  expect(parseVisualizationExportZip(zip)).toEqual(bundle);
  expect(() =>
    parseVisualizationExportZip(
      visualizationExportZip({
        ...bundle,
        visualizations: [...bundle.visualizations, ...bundle.visualizations],
      }),
    ),
  ).toThrow();
  const compressed = zip.slice();
  new DataView(compressed.buffer).setUint16(8, 8, true);
  expect(() => parseVisualizationExportZip(compressed)).toThrow();
  const bomb = zip.slice();
  new DataView(bomb.buffer).setUint32(18, 0xffffffff, true);
  expect(() => parseVisualizationExportZip(bomb)).toThrow();
  const traversal = zip.slice();
  traversal.set(new TextEncoder().encode("../x.md"), 30);
  expect(() => parseVisualizationExportZip(traversal)).toThrow();
  const tamper = zip.slice();
  tamper[37] = 0;
  expect(() => parseVisualizationExportZip(tamper)).toThrow();
  const extra = new Uint8Array(zip.length + 1);
  extra.set(zip);
  expect(() => parseVisualizationExportZip(extra)).toThrow();
  expect(
    visualizationBundleSchema.safeParse({
      ...bundle,
      markdown: `![欠落](monet:visualization/${id}?revision=6)`,
    }).success,
  ).toBe(false);
  expect(
    visualizationBundleSchema.safeParse({
      ...bundle,
      markdown: `![未固定](monet:visualization/${id})`,
    }).success,
  ).toBe(false);
  expect(
    visualizationBundleSchema.safeParse({
      ...bundle,
      markdown: bundle.markdown + "\\n![不明](monet:visualization/invalid)",
    }).success,
  ).toBe(false);
  expect(
    visualizationBundleSchema.safeParse({
      ...bundle,
      visualizations: [...bundle.visualizations, ...bundle.visualizations],
    }).success,
  ).toBe(false);
  expect(
    visualizationBundleSchema.safeParse({ ...bundle, schemaVersion: 99 })
      .success,
  ).toBe(false);
});

test("復元時のID差し替えはラベルやタイトルにあるURLの文字列ではなく宛先だけを更新する", () => {
  const old = crypto.randomUUID(),
    next = crypto.randomUUID();
  const src = `monet:visualization/${old}?revision=1`;
  const markdown = `![${src}](${src} "${src}")`;
  const replaced = remapVisualizationReferences(
    markdown,
    new Map([[old, next]]),
  );
  expect(replaced).toBe(
    `![${src}](monet:visualization/${next}?revision=1 "${src}")`,
  );
});
