/**
 * 本文リンクに付けるサービスのアイコンのうち、リポジトリに同梱しないもの（#297）。
 *
 * Slack のマークは、Slack のブランド利用規約によりリポジトリに同梱できないので、Slack が配信している
 * 公式のマーク（文字の付かないカラーのマーク）を実行時に読み込む。外部への通信を減らすため、強くキャッシュする。
 *
 * - サーバが一度だけ取得し、データのディレクトリ（DB の隣）に保存する。以後はファイルから返し、取り直さない
 * - ブラウザには同じオリジンの URL で返し、1 年間変わらないものとしてキャッシュさせる（immutable）
 * - 取得に失敗したら、しばらく取り直さずに失敗を返す（画面はアイコンを出さず、ラベルだけにする）
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";

export { SLACK_ICON_PATH } from "../web/lib/link-service.ts";

/** Slack が配信している公式のマーク（文字の付かないカラーのマーク。400×400 の PNG）。 */
export const SLACK_MARK_URL =
  "https://a.slack-edge.com/80588/marketing/img/icons/icon_slack_hash_colored.png";

/** 保存するファイルの名前。マークの URL を変えたら名前も変え、古いものを使わないようにする。 */
const SLACK_CACHE_FILE = "slack-mark-80588-hash-colored.png";

/** 取り込む画像の大きさの上限（想定は十数 KB）。 */
const MAX_BYTES = 512 * 1024;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export class ServiceIconFetchError extends ErrorFactory({
  name: "ServiceIconFetchError",
  message: (fields) =>
    `サービスのアイコンを取得できませんでした: ${fields.reason}`,
  fields: ErrorFactory.fields<{ reason: string }>(),
}) {}

const isPng = (bytes: Uint8Array<ArrayBuffer>) =>
  bytes.length > PNG_SIGNATURE.length &&
  PNG_SIGNATURE.every((byte, i) => bytes[i] === byte);

/** 1 年間（ブラウザのキャッシュ）。URL はマークを変えない限り変わらない。 */
const IMMUTABLE = "public, max-age=31536000, immutable";

/**
 * Slack のマークを、ディスクとメモリにキャッシュして返す。
 * cacheDir が無ければ（テストなど）メモリにだけ持つ。
 */
export const createSlackIconCache = (deps: {
  cacheDir: string | undefined;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  /** 失敗したあと、取り直さずに失敗を返す時間。 */
  retryAfterMs?: number;
  /** 取得の待ち時間の上限。 */
  timeoutMs?: number;
  now?: () => number;
}) => {
  const fetchFn = deps.fetch ?? ((url, init) => fetch(url, init));
  const retryAfterMs = deps.retryAfterMs ?? 10 * 60_000;
  const timeoutMs = deps.timeoutMs ?? 5_000;
  const now = deps.now ?? (() => Date.now());
  const file =
    deps.cacheDir === undefined
      ? undefined
      : path.join(deps.cacheDir, SLACK_CACHE_FILE);

  let cached: Uint8Array<ArrayBuffer> | undefined;
  let failedAt: number | undefined;
  /** 同時に来た要求で、取得を 1 回にまとめる。 */
  let loading:
    | Promise<Result.Result<Uint8Array<ArrayBuffer>, ServiceIconFetchError>>
    | undefined;

  const readCache = async (): Promise<Uint8Array<ArrayBuffer> | undefined> => {
    if (file === undefined) return undefined;
    try {
      const bytes = new Uint8Array(await readFile(file));
      return isPng(bytes) ? bytes : undefined;
    } catch {
      return undefined;
    }
  };

  const writeCache = async (bytes: Uint8Array<ArrayBuffer>) => {
    if (file === undefined || deps.cacheDir === undefined) return;
    try {
      await mkdir(deps.cacheDir, { recursive: true });
      // 書きかけのファイルを読まないよう、別名で書いてから置き換える
      const temporary = `${file}.${process.pid}.tmp`;
      await writeFile(temporary, bytes);
      await rename(temporary, file);
    } catch (error) {
      // 保存できなくても、メモリのキャッシュで返す
      console.warn("Slack のアイコンを保存できませんでした:", error);
    }
  };

  const download = async (): Promise<
    Result.Result<Uint8Array<ArrayBuffer>, ServiceIconFetchError>
  > => {
    try {
      const response = await fetchFn(SLACK_MARK_URL, {
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        return Result.fail(
          new ServiceIconFetchError({ reason: `HTTP ${response.status}` }),
        );
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length > MAX_BYTES || !isPng(bytes)) {
        return Result.fail(
          new ServiceIconFetchError({ reason: "PNG の画像ではありません" }),
        );
      }
      return Result.succeed(bytes);
    } catch (cause) {
      return Result.fail(
        new ServiceIconFetchError({
          reason: cause instanceof Error ? cause.message : String(cause),
          cause,
        }),
      );
    }
  };

  const load = async (): Promise<
    Result.Result<Uint8Array<ArrayBuffer>, ServiceIconFetchError>
  > => {
    if (cached !== undefined) return Result.succeed(cached);
    const fromDisk = await readCache();
    if (fromDisk !== undefined) {
      cached = fromDisk;
      return Result.succeed(fromDisk);
    }
    if (failedAt !== undefined && now() - failedAt < retryAfterMs) {
      return Result.fail(
        new ServiceIconFetchError({ reason: "少し前に取得に失敗しました" }),
      );
    }
    const downloaded = await download();
    if (Result.isFailure(downloaded)) {
      failedAt = now();
      return downloaded;
    }
    failedAt = undefined;
    cached = downloaded.value;
    await writeCache(downloaded.value);
    return downloaded;
  };

  /** マークの PNG。キャッシュが無ければ取得する。 */
  const get = (): Promise<
    Result.Result<Uint8Array<ArrayBuffer>, ServiceIconFetchError>
  > => {
    if (cached !== undefined) return Promise.resolve(Result.succeed(cached));
    loading ??= load().finally(() => {
      loading = undefined;
    });
    return loading;
  };

  return {
    get,
    /** HTTP の応答にする（サーバとの境界）。失敗はキャッシュさせない。 */
    response: async (): Promise<Response> => {
      const icon = await get();
      return Result.isSuccess(icon)
        ? new Response(icon.value, {
            headers: {
              "content-type": "image/png",
              "cache-control": IMMUTABLE,
            },
          })
        : new Response(icon.error.message, {
            status: 503,
            headers: { "cache-control": "no-store" },
          });
    },
  };
};

export type SlackIconCache = ReturnType<typeof createSlackIconCache>;
