import { expect, test } from "bun:test";
import { buildManifest, chromeVersion } from "../scripts/chrome-package.ts";
import { plan, sameManifest, targetAllowed } from "../scripts/chrome-store.ts";
import { developmentOrigin, isMonetExtension } from "../src/chrome-related.ts";
import store from "../src/chrome-store.json";

const item = "a".repeat(32);
const published = {
  itemId: item,
  publishedItemRevisionStatus: {
    state: "PUBLISHED",
    distributionChannels: [{ crxVersion: "0.69.0" }],
  },
};
test("開発版のみ固定鍵を保持し、ストアには数値の安定版を渡す", () => {
  for (const value of [
    "0.0.0",
    "1.0.0-beta",
    "1.01.0",
    "1.65536.0",
    "1.2",
    "-1.0.0",
  ])
    expect(chromeVersion(value)).toBe(false);
  expect(chromeVersion("0.69.0")).toBe(true);
  const dev = buildManifest("0.70.0", false),
    zip = buildManifest("0.71.0", true);
  expect(dev.key).toBeTruthy();
  expect(zip).not.toHaveProperty("key");
  expect(zip.version).toBe("0.71.0");
  expect(sameManifest(dev, zip)).toBe(true);
  expect(sameManifest(dev, { ...zip, permissions: [] })).toBe(false);
});
test("限定公開を確認した ID と登録 ID の一致が必須", () => {
  expect(targetAllowed(item, item, "123")).toBe(true);
  expect(targetAllowed("", undefined, "123")).toBe(false);
  expect(targetAllowed(item, "b".repeat(32), "123")).toBe(false);
  expect(targetAllowed(item, item, "../other")).toBe(false);
  expect(isMonetExtension(developmentOrigin)).toBe(true);
  expect(isMonetExtension(developmentOrigin + ".example.org")).toBe(false);
  expect(isMonetExtension("chrome-extension://" + store.itemId)).toBe(
    !!store.itemId,
  );
});
test("初回や警告・審査中は上書きせず、既に公開または申請済みの版は再送しない", () => {
  const next = "0.70.0";
  expect(plan(published, item, next)).toBe("compare");
  expect(plan(published, item, "0.69.0")).toBe("skip");
  expect(plan({ itemId: item }, item, next)).toBe("blocked");
  expect(plan({ ...published, warned: true }, item, next)).toBe("blocked");
  const pending = {
    ...published,
    submittedItemRevisionStatus: {
      state: "PENDING_REVIEW",
      distributionChannels: [{ crxVersion: next }],
    },
  };
  expect(plan(pending, item, next)).toBe("skip");
  expect(plan(pending, item, "0.71.0")).toBe("blocked");
});
