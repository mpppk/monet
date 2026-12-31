import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { $ } from "bun";
import manifest from "../chrome/manifest.json";
import pkg from "../package.json";

// Chrome はプレリリースの接尾辞を受け付けない。安定版だけを配布する。
export function chromeVersion(version: string) {
  return (
    /^(0|[1-9]\d{0,4})(\.(0|[1-9]\d{0,4})){2}$/.test(version) &&
    version !== "0.0.0" &&
    version.split(".").every((x) => Number(x) <= 65535)
  );
}
export const files = [
  "panel.html",
  "panel.css",
  "panel.js",
  "home.js",
  "body.js",
  "defuddle.full.js",
  "defuddle.LICENSE.txt",
  "worker.js",
  "group-plan.js",
  "groups.js",
  "source.js",
  "related.js",
  "update.js",
  ...Object.values(manifest.icons),
];
export function buildManifest(version: string, store: boolean) {
  const { key, ...rest } = manifest;
  return { ...rest, version, ...(store ? {} : { key }) };
}
if (import.meta.main) {
  const version =
    pkg.version.includes("-") && !Bun.argv[2] ? manifest.version : pkg.version;
  if (
    !chromeVersion(version) ||
    (Bun.argv[2] && Bun.argv[2] !== `v${version}`)
  ) {
    console.error(
      "安定版のタグと package.json のバージョンを確認してください。",
    );
    process.exit(1);
  }
  mkdirSync("dist", { recursive: true });
  const staging = mkdtempSync(resolve(tmpdir(), "monet-"));
  try {
    for (const name of files)
      copyFileSync(resolve("chrome", name), resolve(staging, name));
    for (const store of [false, true]) {
      const zip = resolve(
        "dist",
        store ? "monet-chrome-store.zip" : "monet-chrome.zip",
      );
      // 古い ZIP の不要ファイルを引き継がない
      rmSync(zip, { force: true });
      writeFileSync(
        resolve(staging, "manifest.json"),
        JSON.stringify(buildManifest(version, store), null, 2),
      );
      await $`zip -q -X ${zip} manifest.json ${files}`.cwd(staging);
      console.log(`${zip} v${version}`);
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}
