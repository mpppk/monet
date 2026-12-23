import { z } from "zod";
import { readStoredZip, writeStoredZip } from "../archive/stored-zip.ts";
import { visualizationSchema } from "../chat/visualization.ts";
import { scanVisualizationImages } from "./visualization-references.ts";

export const MAX_VISUALIZATION_BUNDLE_BYTES = 8 * 1024 * 1024;
export const MAX_VISUALIZATION_BUNDLE_ITEMS = 200;
const resourceIdSchema = z
  .uuid()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u);
const revisionSchema = z.number().int().positive().max(9_999_999_998);
const rowSchema = z.strictObject({
  id: resourceIdSchema,
  revision: revisionSchema,
  schemaVersion: z.literal(1),
  data: visualizationSchema,
});
export const visualizationBundleSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    markdown: z.string().max(100_000),
    visualizations: z.array(rowSchema).max(MAX_VISUALIZATION_BUNDLE_ITEMS),
  })
  .superRefine((bundle, ctx) => {
    const { images, malformed } = scanVisualizationImages(bundle.markdown);
    const keys = new Set(
      bundle.visualizations.map((row) => `${row.id}:${row.revision}`),
    );
    const referenced = new Set(
      images.map((row) => `${row.id}:${row.revision}`),
    );
    if (
      malformed ||
      keys.size !== bundle.visualizations.length ||
      referenced.size !== keys.size ||
      [...referenced].some((key) => !keys.has(key))
    ) {
      ctx.addIssue({
        code: "custom",
        message: "固定版の参照と図ファイルが一対一に対応していません。",
      });
    }
    if (
      new TextEncoder().encode(JSON.stringify(bundle)).length >
      MAX_VISUALIZATION_BUNDLE_BYTES
    ) {
      ctx.addIssue({
        code: "custom",
        message: "図の書き出しのサイズ上限を超えています。",
      });
    }
  });
export type VisualizationExport = z.infer<typeof visualizationBundleSchema>;
/** ZIP (store) のみ。サイズが小さいノートと図のJSONを依存ライブラリなしで一つにまとめる。 */
export const visualizationExportZip = (
  bundle: VisualizationExport,
): Uint8Array<ArrayBuffer> => {
  const files = [
    { name: "note.md", body: bundle.markdown },
    {
      name: "manifest.json",
      body: JSON.stringify(
        {
          schemaVersion: bundle.schemaVersion,
          visualizations: bundle.visualizations.map(
            ({ id, revision, schemaVersion }) => ({
              id,
              revision,
              schemaVersion,
              path: `visualizations/${id}-${revision}.json`,
            }),
          ),
        },
        null,
        2,
      ),
    },
    ...bundle.visualizations.map((row) => ({
      name: `visualizations/${row.id}-${row.revision}.json`,
      body: JSON.stringify(row, null, 2),
    })),
  ];
  return writeStoredZip(files, visualizationZipLimits);
};

const manifestSchema = z.strictObject({
  schemaVersion: z.literal(1),
  visualizations: z
    .array(
      z.strictObject({
        id: resourceIdSchema,
        revision: revisionSchema,
        schemaVersion: z.literal(1),
        path: z.string().max(100),
      }),
    )
    .max(MAX_VISUALIZATION_BUNDLE_ITEMS),
});
const safeArchiveName =
  /^(?:note\.md|manifest\.json|visualizations\/[0-9a-f-]{36}-[1-9]\d{0,9}\.json)$/u;
const visualizationZipLimits = {
  maxBytes: MAX_VISUALIZATION_BUNDLE_BYTES,
  maxEntries: MAX_VISUALIZATION_BUNDLE_ITEMS + 2,
  validName: (name: string) => safeArchiveName.test(name),
};
const badArchive = () =>
  new Error(
    "Monetの書き出しZIPを読み込めません（形式・サイズ・参照を確認してください）。",
  );

/** 既存のMonet ZIP (store) に限定。圧縮・暗号・ZIP64・追加フィールド・余剰データは受け付けず、一切ファイル展開しない。 */
export const parseVisualizationExportZip = (
  bytes: Uint8Array,
): VisualizationExport => {
  try {
    const files = readStoredZip(bytes, visualizationZipLimits);
    const manifest = manifestSchema.parse(
      JSON.parse(files.get("manifest.json") ?? ""),
    );
    const markdown = files.get("note.md");
    if (
      markdown === undefined ||
      files.size !== manifest.visualizations.length + 2
    )
      throw badArchive();
    const used = new Set<string>();
    const rows = manifest.visualizations.map((item) => {
      if (
        item.path !== `visualizations/${item.id}-${item.revision}.json` ||
        used.has(item.path)
      )
        throw badArchive();
      used.add(item.path);
      const row = rowSchema.parse(JSON.parse(files.get(item.path) ?? ""));
      if (
        row.id !== item.id ||
        row.revision !== item.revision ||
        row.schemaVersion !== item.schemaVersion
      )
        throw badArchive();
      return row;
    });
    return visualizationBundleSchema.parse({
      schemaVersion: 1,
      markdown,
      visualizations: rows,
    });
  } catch {
    throw badArchive();
  }
};
