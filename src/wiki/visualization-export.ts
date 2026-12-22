import { z } from "zod";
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
const crc32 = (bytes: Uint8Array) => {
  let crc = -1;
  for (const value of bytes) {
    crc ^= value;
    for (let bit = 0; bit < 8; bit++)
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ -1) >>> 0;
};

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
  if (files.length > MAX_VISUALIZATION_BUNDLE_ITEMS + 2)
    throw new Error("書き出す図が多すぎます。");
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  const central: Uint8Array<ArrayBuffer>[] = [];
  const encode = new TextEncoder();
  let offset = 0;

  for (const file of files) {
    const name = encode.encode(file.name);
    const body = encode.encode(file.body);
    const crc = crc32(body);
    const local = new Uint8Array(30 + name.length);
    const l = new DataView(local.buffer);
    l.setUint32(0, 0x04034b50, true);
    l.setUint16(4, 20, true);
    l.setUint16(6, 0x800, true);
    l.setUint32(14, crc, true);
    l.setUint32(18, body.length, true);
    l.setUint32(22, body.length, true);
    l.setUint16(26, name.length, true);
    local.set(name, 30);
    const entry = new Uint8Array(46 + name.length);
    const c = new DataView(entry.buffer);
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, 20, true);
    c.setUint16(6, 20, true);
    c.setUint16(8, 0x800, true);
    c.setUint32(16, crc, true);
    c.setUint32(20, body.length, true);
    c.setUint32(24, body.length, true);
    c.setUint16(28, name.length, true);
    c.setUint32(42, offset, true);
    entry.set(name, 46);
    chunks.push(local, body);
    central.push(entry);
    offset += local.length + body.length;
  }
  const centralSize = central.reduce((total, item) => total + item.length, 0);
  if (offset + centralSize + 22 > MAX_VISUALIZATION_BUNDLE_BYTES)
    throw new Error("書き出しサイズの上限を超えています。");
  const end = new Uint8Array(22);
  const e = new DataView(end.buffer);
  e.setUint32(0, 0x06054b50, true);
  e.setUint16(8, files.length, true);
  e.setUint16(10, files.length, true);
  e.setUint32(12, centralSize, true);
  e.setUint32(16, offset, true);
  const zip = new Uint8Array(offset + centralSize + end.length);
  let written = 0;
  for (const bytes of [...chunks, ...central, end]) {
    zip.set(bytes, written);
    written += bytes.length;
  }
  return zip;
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
const badArchive = () =>
  new Error(
    "Monetの書き出しZIPを読み込めません（形式・サイズ・参照を確認してください）。",
  );

/** 既存のMonet ZIP (store) に限定。圧縮・暗号・ZIP64・追加フィールド・余剰データは受け付けず、一切ファイル展開しない。 */
export const parseVisualizationExportZip = (
  bytes: Uint8Array,
): VisualizationExport => {
  try {
    if (
      bytes.byteLength < 22 ||
      bytes.byteLength > MAX_VISUALIZATION_BUNDLE_BYTES
    )
      throw badArchive();
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const u16 = (pos: number) => view.getUint16(pos, true);
    const u32 = (pos: number) => view.getUint32(pos, true);
    const end = bytes.byteLength - 22;
    if (
      u32(end) !== 0x06054b50 ||
      u16(end + 4) !== 0 ||
      u16(end + 6) !== 0 ||
      u16(end + 20) !== 0 ||
      u16(end + 8) !== u16(end + 10)
    )
      throw badArchive();
    const count = u16(end + 10);
    const centralSize = u32(end + 12);
    const centralStart = u32(end + 16);
    if (
      count < 2 ||
      count > MAX_VISUALIZATION_BUNDLE_ITEMS + 2 ||
      centralStart + centralSize !== end
    )
      throw badArchive();
    const files = new Map<
      string,
      { body: string; offset: number; size: number; crc: number }
    >();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let local = 0;
    while (local < centralStart) {
      if (
        files.size >= count ||
        local + 30 > centralStart ||
        u32(local) !== 0x04034b50 ||
        u16(local + 4) !== 20 ||
        u16(local + 6) !== 0x800 ||
        u16(local + 8) !== 0 ||
        u16(local + 28) !== 0
      )
        throw badArchive();
      const size = u32(local + 18);
      const nameLength = u16(local + 26);
      const crc = u32(local + 14);
      const start = local + 30 + nameLength;
      const finish = start + size;
      if (
        u32(local + 22) !== size ||
        !nameLength ||
        nameLength > 100 ||
        finish > centralStart
      )
        throw badArchive();
      const name = decoder.decode(bytes.subarray(local + 30, start));
      if (!safeArchiveName.test(name) || files.has(name)) throw badArchive();
      const raw = bytes.subarray(start, finish);
      if (crc32(raw) !== crc) throw badArchive();
      files.set(name, { body: decoder.decode(raw), offset: local, size, crc });
      local = finish;
    }
    if (files.size !== count || local !== centralStart) throw badArchive();
    const seen = new Set<string>();
    let central = centralStart;
    while (central < end) {
      if (
        central + 46 > end ||
        u32(central) !== 0x02014b50 ||
        u16(central + 4) !== 20 ||
        u16(central + 6) !== 20 ||
        u16(central + 8) !== 0x800 ||
        u16(central + 10) !== 0 ||
        u16(central + 30) !== 0 ||
        u16(central + 32) !== 0 ||
        u16(central + 34) !== 0 ||
        u16(central + 36) !== 0 ||
        u32(central + 38) !== 0
      )
        throw badArchive();
      const nameLength = u16(central + 28);
      const finish = central + 46 + nameLength;
      if (!nameLength || nameLength > 100 || finish > end) throw badArchive();
      const name = decoder.decode(bytes.subarray(central + 46, finish));
      const file = files.get(name);
      if (
        !file ||
        seen.has(name) ||
        u32(central + 42) !== file.offset ||
        u32(central + 16) !== file.crc ||
        u32(central + 20) !== file.size ||
        u32(central + 24) !== file.size
      )
        throw badArchive();
      seen.add(name);
      central = finish;
    }
    if (central !== end || seen.size !== count) throw badArchive();
    const manifest = manifestSchema.parse(
      JSON.parse(files.get("manifest.json")?.body ?? ""),
    );
    const markdown = files.get("note.md")?.body;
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
      const row = rowSchema.parse(JSON.parse(files.get(item.path)?.body ?? ""));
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
