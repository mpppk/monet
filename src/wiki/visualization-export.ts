import type { Visualization } from "../chat/visualization.ts";

type ExportedVisualization = {
  id: string;
  revision: number;
  schemaVersion: number;
  data: Visualization;
};
export type VisualizationExport = {
  schemaVersion: number;
  markdown: string;
  visualizations: ExportedVisualization[];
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
  if (files.length > 65535) throw new Error("書き出す図が多すぎます。");
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  const central: Uint8Array<ArrayBuffer>[] = [];
  const encode = new TextEncoder();
  let offset = 0;
  const crc32 = (bytes: Uint8Array) => {
    let crc = -1;
    for (const value of bytes) {
      crc ^= value;
      for (let bit = 0; bit < 8; bit++)
        crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    return (crc ^ -1) >>> 0;
  };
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
  if (offset + centralSize + 22 > 0xffffffff)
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
