import { $ } from "bun";
import pkg from "../package.json";
import store from "../src/chrome-store.json";
import { chromeVersion } from "./chrome-package.ts";

type Revision = {
  state: string;
  distributionChannels?: { crxVersion?: string }[];
};
type Status = {
  itemId: string;
  warned?: boolean;
  takenDown?: boolean;
  publishedItemRevisionStatus?: Revision;
  submittedItemRevisionStatus?: Revision;
  lastAsyncUploadState?: string;
};

export function targetAllowed(
  item: string,
  confirmed: string | undefined,
  publisher: string | undefined,
) {
  return (
    /^[a-p]{32}$/.test(item) &&
    confirmed === item &&
    !!publisher &&
    /^[a-zA-Z0-9_-]+$/.test(publisher)
  );
}
export function plan(status: Status, id: string, version: string) {
  const current = status.publishedItemRevisionStatus;
  const pending = status.submittedItemRevisionStatus;
  const previous = current?.distributionChannels?.[0]?.crxVersion;
  if (
    status.itemId !== id ||
    status.warned ||
    status.takenDown ||
    current?.state !== "PUBLISHED" ||
    current.distributionChannels?.length !== 1 ||
    !previous ||
    !chromeVersion(previous) ||
    !chromeVersion(version)
  )
    return "blocked";
  if (Bun.semver.order(version, previous) <= 0) return "skip";
  if (status.lastAsyncUploadState === "IN_PROGRESS") return "blocked";
  if (pending && pending.state !== "CANCELLED") {
    if (
      ["PENDING_REVIEW", "STAGED"].includes(pending.state) &&
      pending.distributionChannels?.some((c) => c.crxVersion === version)
    )
      return "skip";
    return "blocked";
  }
  return "compare";
}
function stop(reason: string): never {
  console.error(reason);
  process.exit(1);
}

async function submit() {
  const env = Bun.env;
  const item = store.itemId;
  if (!targetAllowed(item, env.CWS_UNLISTED_ITEM_ID, env.CWS_PUBLISHER_ID))
    stop("限定公開を確認したストア ID と発行者 ID を設定してください。");
  if (
    env.GITHUB_REF !== `refs/tags/v${pkg.version}` ||
    !chromeVersion(pkg.version)
  )
    stop("安定版タグで実行してください。");
  const secret = (key: string) => env[key] || stop(`${key} が未設定です。`);
  const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "refresh_token",
      client_id: secret("CWS_CLIENT_ID"),
      client_secret: secret("CWS_CLIENT_SECRET"),
      refresh_token: secret("CWS_REFRESH_TOKEN"),
    }),
  });
  if (!tokenResponse.ok)
    stop(`Google 認証に失敗しました（HTTP ${tokenResponse.status}）。`);
  const { access_token: token } = (await tokenResponse.json()) as {
    access_token?: string;
  };
  if (!token) stop("トークンがありません。");
  const name = `publishers/${env.CWS_PUBLISHER_ID}/items/${item}`;
  const api = async <T>(action: string, body?: Blob | string): Promise<T> => {
    const upload = action === "upload";
    const response = await fetch(
      `https://chromewebstore.googleapis.com/${upload ? "upload/" : ""}v2/${name}:${action}`,
      {
        method: body ? "POST" : "GET",
        redirect: "error",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": upload ? "application/zip" : "application/json",
        },
        body,
        signal: AbortSignal.timeout(90000),
      },
    );
    if (!response.ok)
      stop(
        `Chrome Web Store ${action} が失敗しました（HTTP ${response.status}）。ダッシュボードを確認してください。`,
      );
    return (await response.json()) as T;
  };
  const status = await api<Status>("fetchStatus");
  const decision = plan(status, item, pkg.version);
  if (decision === "blocked")
    stop(
      "ストアの初回登録、審査状態、警告と公開版のバージョンを確認してください。",
    );
  if (decision === "skip")
    return console.log("公開済みまたは申請済みのため終了します。");
  const previous =
    status.publishedItemRevisionStatus?.distributionChannels?.[0]?.crxVersion;
  // 前回の本体リリースではなく、ストア上の公開版からの累積差分を見る。
  const ref = `refs/tags/v${previous}`;
  const diff =
    await $`git diff --quiet ${ref} HEAD -- chrome/ ':(exclude)chrome/manifest.json' scripts/chrome-package.ts`
      .quiet()
      .nothrow();
  if (diff.exitCode > 1)
    stop(
      "公開版のタグが取得できません。初回は対応する安定版のタグを作成してください。",
    );
  const old = JSON.parse(
    await $`git show ${ref + ":chrome/manifest.json"}`.text(),
  );
  const current = await Bun.file("chrome/manifest.json").json();
  if (!diff.exitCode && sameManifest(old, current))
    return console.log("拡張に変更はありません。");
  const zip = Bun.file("dist/monet-chrome-store.zip");
  if (!(await zip.exists())) stop("ストア用 ZIP がありません。");
  const manifest = JSON.parse(
    await $`unzip -p dist/monet-chrome-store.zip manifest.json`.text(),
  );
  if (
    manifest.version !== pkg.version ||
    manifest.key ||
    !sameManifest(current, manifest)
  )
    stop("ZIP のマニフェストが一致しません。");
  const result = await api<{
    itemId: string;
    uploadState: string;
    crxVersion?: string;
  }>("upload", zip);
  if (result.itemId !== item) stop("アップロード先 ID が異なります。");
  if (result.uploadState === "IN_PROGRESS") {
    let state: string | undefined = "IN_PROGRESS";
    for (let i = 0; i < 24 && state === "IN_PROGRESS"; i++) {
      await Bun.sleep(5000);
      state = (await api<Status>("fetchStatus")).lastAsyncUploadState;
    }
    if (state !== "SUCCEEDED") stop("アップロードの完了を確認できません。");
  } else if (
    result.uploadState !== "SUCCEEDED" ||
    result.crxVersion !== pkg.version
  )
    stop("アップロードしたバージョンを確認できません。");
  const response = await api<{ state: string; itemId: string }>(
    "publish",
    JSON.stringify({ publishType: "DEFAULT_PUBLISH", blockOnWarnings: true }),
  );
  if (
    response.itemId !== item ||
    !["PENDING_REVIEW", "PUBLISHED", "STAGED"].includes(response.state)
  )
    stop("申請結果をダッシュボードで確認してください。");
  console.log(`Chrome Web Store v${pkg.version} の申請結果: ${response.state}`);
}

export function sameManifest(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
) {
  const normalize = ({
    version: _v,
    key: _k,
    ...rest
  }: Record<string, unknown>) => JSON.stringify(rest);
  return normalize(a) === normalize(b);
}

if (import.meta.main)
  await submit().catch(() =>
    stop(
      "ストアとの通信または公開版の照合に失敗しました。再実行前に申請状況を確認してください。",
    ),
  );
