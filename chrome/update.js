// monet の管理先から読み込んだ拡張だけが持つファイル。ストア版や手で展開した拡張には無い。
const marker = "monet-managed-version";

export function newer(next, current) {
  if (![next, current].every((value) => /^\d+\.\d+\.\d+$/.test(value)))
    return false;
  const a = next.split(".").map(Number),
    b = current.split(".").map(Number);
  const index = a.findIndex((value, i) => value !== b[i]);
  return index >= 0 && a[index] > b[index];
}

/**
 * 読み込み元のフォルダに、動いている版より新しい版が展開されていれば、その版。
 * 自分のフォルダを見るので、再読み込みしても版が変わらない拡張では案内しない。
 */
export async function pendingVersion(
  read = async (name) => {
    const response = await fetch(chrome.runtime.getURL(name), {
      cache: "no-store",
    });
    return response.text();
  },
  current = chrome.runtime.getManifest().version,
) {
  try {
    const managed = await read(marker);
    const { version } = JSON.parse(await read("manifest.json"));
    return managed === version && newer(version, current) ? version : undefined;
  } catch {
    return undefined;
  }
}
