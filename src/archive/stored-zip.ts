export type StoredZipLimits = {
  maxBytes: number;
  maxEntries: number;
  validName: (name: string) => boolean;
};
const badArchive = () => new Error("ZIPの形式・サイズを確認してください。");
const crc32 = (bytes: Uint8Array) => {
  let crc = -1;
  for (const value of bytes) {
    crc ^= value;
    for (let bit = 0; bit < 8; bit++)
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ -1) >>> 0;
};

/** 保守的な store ZIP。外部ファイルの展開や圧縮は行わない。 */
export const writeStoredZip = (
  files: readonly { name: string; body: string }[],
  limits: StoredZipLimits,
): Uint8Array<ArrayBuffer> => {
  if (
    !files.length ||
    files.length > limits.maxEntries ||
    new Set(files.map(({ name }) => name)).size !== files.length ||
    files.some(({ name }) => !limits.validName(name) || name.length > 100)
  )
    throw badArchive();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  const central: Uint8Array<ArrayBuffer>[] = [];
  const encode = new TextEncoder();
  let offset = 0;
  let estimatedCentral = 0;

  for (const file of files) {
    const name = encode.encode(file.name);
    const body = encode.encode(file.body);
    estimatedCentral += 46 + name.length;
    if (
      offset + 30 + name.length + body.length + estimatedCentral + 22 >
      limits.maxBytes
    )
      throw badArchive();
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
  if (offset + centralSize + 22 > limits.maxBytes) throw badArchive();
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
/** ローカルヘッダ・中央ディレクトリ・CRC を照合し、ファイルをメモリ内で解決する。 */
export const readStoredZip = (
  bytes: Uint8Array,
  limits: StoredZipLimits,
): Map<string, string> => {
  try {
    if (bytes.byteLength < 22 || bytes.byteLength > limits.maxBytes)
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
      count < 1 ||
      count > limits.maxEntries ||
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
      if (!limits.validName(name) || files.has(name)) throw badArchive();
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
    return new Map([...files].map(([name, file]) => [name, file.body]));
  } catch {
    throw badArchive();
  }
};
