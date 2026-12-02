import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";

/** URL から取得したページ内容（#405 プレビュー・#402 タスク下書きで共用）。 */
export type LinkContent = {
  url: string;
  title: string | null;
  body: string;
  /** 本文や HTML から抽出した関連 URL 候補。 */
  extractedUrls: string[];
};

export class LinkContentFetchError extends ErrorFactory({
  name: "LinkContentFetchError",
  message: (fields) => `リンク先の内容を取得できませんでした: ${fields.reason}`,
  fields: ErrorFactory.fields<{ reason: string }>(),
}) {}

const MAX_RESPONSE_BYTES = 512 * 1024;
const MAX_BODY_CHARS = 8_000;
const MAX_EXTRACTED_URLS = 20;
const DEFAULT_TIMEOUT_MS = 10_000;

const HTML_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** 基本的な HTML 文字参照をデコードする。 */
export const decodeHtmlEntities = (value: string): string =>
  value.replace(
    /&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g,
    (match, entity: string) => {
      if (entity.startsWith("#x") || entity.startsWith("#X")) {
        const code = Number.parseInt(entity.slice(2), 16);
        return Number.isFinite(code) ? String.fromCodePoint(code) : match;
      }
      if (entity.startsWith("#")) {
        const code = Number.parseInt(entity.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : match;
      }
      return HTML_ENTITIES[entity.toLowerCase()] ?? match;
    },
  );

const collapseWhitespace = (value: string): string =>
  value
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

const truncateChars = (value: string, max: number): string => {
  const chars = [...value];
  return chars.length <= max ? value : `${chars.slice(0, max).join("")}…`;
};

const extractMetaContent = (html: string, key: string): string | null => {
  const pattern = new RegExp(
    `<meta\\b[^>]*?(?:property|name)=["']${key}["'][^>]*?content=["']([^"']+)["'][^>]*?>|<meta\\b[^>]*?content=["']([^"']+)["'][^>]*?(?:property|name)=["']${key}["'][^>]*?>`,
    "i",
  );
  const match = pattern.exec(html);
  const raw = match?.[1] ?? match?.[2];
  if (raw === undefined) return null;
  const decoded = collapseWhitespace(decodeHtmlEntities(raw));
  return decoded === "" ? null : decoded;
};

/** HTML からタイトル・本文・関連 URL を取り出す。 */
export const parseHtmlContent = (
  html: string,
  baseUrl: string,
): { title: string | null; body: string; extractedUrls: string[] } => {
  const ogTitle = extractMetaContent(html, "og:title");
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const tagTitle =
    titleMatch?.[1] === undefined
      ? null
      : collapseWhitespace(decodeHtmlEntities(titleMatch[1]));
  const title =
    ogTitle ?? (tagTitle !== null && tagTitle !== "" ? tagTitle : null);

  const metaDescription =
    extractMetaContent(html, "og:description") ??
    extractMetaContent(html, "description");

  // 本文領域から関連 URL を拾う（同じ URL や非 http(s) は除く）
  const urls = new Set<string>();
  const hrefPattern = /\bhref=["']([^"'#][^"']*)["']/gi;
  let hrefMatch = hrefPattern.exec(html);
  while (hrefMatch !== null && urls.size < MAX_EXTRACTED_URLS) {
    const raw = hrefMatch[1]?.trim();
    if (raw !== undefined && raw !== "") {
      try {
        const resolved = new URL(decodeHtmlEntities(raw), baseUrl);
        if (
          (resolved.protocol === "http:" || resolved.protocol === "https:") &&
          resolved.href !== baseUrl &&
          !/\.(?:css|js|png|jpe?g|gif|svg|ico|woff2?|ttf|map)(?:\?|$)/i.test(
            resolved.pathname,
          )
        ) {
          urls.add(resolved.href);
        }
      } catch {
        // 不正な相対リンクは無視
      }
    }
    hrefMatch = hrefPattern.exec(html);
  }

  // script / style / svg / noscript を落としてテキスト化する
  const mainMatch =
    /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(html) ??
    /<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(html) ??
    /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(html);
  const source = mainMatch?.[1] ?? html;
  const cleaned = source
    .replace(
      /<(script|style|noscript|svg|template|iframe)\b[^>]*>[\s\S]*?<\/\1>/gi,
      " ",
    )
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(
      /<\/?(?:p|div|li|br|h[1-6]|tr|section|article|blockquote)\b[^>]*>/gi,
      "\n",
    )
    .replace(/<[^>]+>/g, " ");
  let text = collapseWhitespace(decodeHtmlEntities(cleaned));
  if (text.length < 40 && metaDescription !== null) {
    text = text === "" ? metaDescription : `${metaDescription}\n\n${text}`;
  }

  return {
    title,
    body: truncateChars(text, MAX_BODY_CHARS),
    extractedUrls: [...urls],
  };
};

/** テキスト本文に含まれる http(s) URL を抽出する。 */
export const extractHttpUrlsFromText = (
  text: string,
  excludeUrl?: string,
): string[] => {
  const found = new Set<string>();
  const matches = text.match(/https?:\/\/[^\s<>"')\]`]+/g) ?? [];
  for (const raw of matches) {
    const trimmed = raw.replace(/[.,;:!?。、]+$/, "");
    if (!URL.canParse(trimmed) || trimmed === excludeUrl) continue;
    found.add(trimmed);
    if (found.size >= MAX_EXTRACTED_URLS) break;
  }
  return [...found];
};

const AUTH_REQUIRED_HOST_PATTERNS = [
  /(?:^|\.)slack\.com$/i,
  /(?:^|\.)scrapbox\.io$/i,
  /(?:^|\.)cosen\.se$/i,
  /(?:^|\.)notion\.so$/i,
  /^docs\.google\.com$/i,
  /^drive\.google\.com$/i,
  /^mail\.google\.com$/i,
  /^app\.asana\.com$/i,
];

/** 認証が必要なサービス（Slack・Cosense 等）の URL かどうか。 */
export const isLikelyAuthenticatedUrl = (url: string): boolean => {
  try {
    const { hostname } = new URL(url);
    return AUTH_REQUIRED_HOST_PATTERNS.some((pattern) =>
      pattern.test(hostname),
    );
  } catch {
    return false;
  }
};

/** 認証が必要なリンクを既存接続（Claude Code の MCP コネクタ等）で読み取る関数。 */
export type AuthenticatedLinkReader = (
  url: string,
) => Promise<Result.Result<LinkContent, LinkContentFetchError>>;

/** 読み取り専用で安全に使えるコネクタツールか判定する（書き込み・ローカル実行ツールは拒否）。 */
const MUTATING_TOOL_PATTERN =
  /(?:^|_)(?:post|send|create|update|edit|delete|remove|write|put|patch|archive|unarchive|set|add|reply|react|invite|kick|close|merge|approve|reject|submit|publish|upload|move|copy|rename)(?:_|$)/i;

export const isReadOnlyConnectorTool = (toolName: string): boolean => {
  if (!toolName.startsWith("mcp__")) return false;
  // monet 自身の内部ツール（wiki / task）はリンク取得には使わない
  if (
    toolName.startsWith("mcp__wiki__") ||
    toolName.startsWith("mcp__task__")
  ) {
    return false;
  }
  const suffix = toolName.slice("mcp__".length);
  return !MUTATING_TOOL_PATTERN.test(suffix);
};

const readBodyWithLimit = async (
  response: Response,
  limitBytes: number,
): Promise<string> => {
  const reader = response.body?.getReader();
  if (reader === undefined) {
    const text = await response.text();
    return text.slice(0, limitBytes);
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < limitBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      const room = limitBytes - total;
      chunks.push(value.byteLength <= room ? value : value.subarray(0, room));
      total += Math.min(value.byteLength, room);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(merged);
};

export type LinkContentFetcher = (
  url: string,
) => Promise<Result.Result<LinkContent, LinkContentFetchError>>;

/**
 * URL からタイトルと本文を取得する（#405 プレビュー・#402 タスク下書きで共用）。
 * - 公開 Web ページは直接 HTTP 取得して HTML / テキストから抽出する
 * - Slack や Cosense など認証が必要なリンクや公開取得に失敗したリンクは、
 *   既存接続（readAuthenticated）があればそちらで読み取る
 */
export const createLinkContentFetcher = (deps?: {
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  readAuthenticated?: AuthenticatedLinkReader | undefined;
  timeoutMs?: number;
}): LinkContentFetcher => {
  const fetchFn = deps?.fetch ?? ((url, init) => fetch(url, init));
  const timeoutMs = deps?.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const fetchPublic = async (
    url: string,
  ): Promise<Result.Result<LinkContent, LinkContentFetchError>> => {
    try {
      const response = await fetchFn(url, {
        redirect: "follow",
        headers: {
          Accept:
            "text/html,application/xhtml+xml,text/markdown,text/plain;q=0.9,*/*;q=0.1",
          "User-Agent": "monet-link-preview/1.0",
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        return Result.fail(
          new LinkContentFetchError({ reason: `HTTP ${response.status}` }),
        );
      }
      const contentType = (
        response.headers.get("content-type") ?? ""
      ).toLowerCase();
      if (
        contentType !== "" &&
        !contentType.includes("text/") &&
        !contentType.includes("application/xhtml") &&
        !contentType.includes("application/json") &&
        !contentType.includes("application/xml")
      ) {
        return Result.fail(
          new LinkContentFetchError({
            reason: `サポート外のコンテンツ形式: ${contentType}`,
          }),
        );
      }
      const raw = await readBodyWithLimit(response, MAX_RESPONSE_BYTES);
      const finalUrl = response.url || url;
      if (
        contentType.includes("html") ||
        /^\s*<!doctype\s+html|^\s*<html\b/i.test(raw)
      ) {
        const parsed = parseHtmlContent(raw, finalUrl);
        if (parsed.body === "" && parsed.title === null) {
          return Result.fail(
            new LinkContentFetchError({ reason: "本文が空でした" }),
          );
        }
        return Result.succeed({
          url,
          title: parsed.title,
          body: parsed.body,
          extractedUrls: parsed.extractedUrls,
        });
      }
      const trimmed = truncateChars(collapseWhitespace(raw), MAX_BODY_CHARS);
      if (trimmed === "") {
        return Result.fail(
          new LinkContentFetchError({ reason: "本文が空でした" }),
        );
      }
      const heading = /^#\s+(.+)$/m.exec(trimmed)?.[1]?.trim() ?? null;
      return Result.succeed({
        url,
        title: heading,
        body: trimmed,
        extractedUrls: extractHttpUrlsFromText(trimmed, url),
      });
    } catch (cause) {
      return Result.fail(
        new LinkContentFetchError({
          reason: cause instanceof Error ? cause.message : String(cause),
          cause,
        }),
      );
    }
  };

  return async (url) => {
    const trimmed = url.trim();
    if (!URL.canParse(trimmed)) {
      return Result.fail(
        new LinkContentFetchError({ reason: "URL の形式が正しくありません" }),
      );
    }
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return Result.fail(
        new LinkContentFetchError({
          reason: "http / https 以外の URL には対応していません",
        }),
      );
    }

    // Slack や Cosense など認証が必要なサービスは既存接続を優先する
    if (isLikelyAuthenticatedUrl(trimmed) && deps?.readAuthenticated) {
      const authed = await deps.readAuthenticated(trimmed);
      if (Result.isSuccess(authed)) return authed;
    }

    const publicResult = await fetchPublic(trimmed);
    if (Result.isSuccess(publicResult)) return publicResult;

    // 公開取得に失敗した場合も、既存接続があれば読み取りを試す（社内ページ・プライベート Cosense 等）
    if (!isLikelyAuthenticatedUrl(trimmed) && deps?.readAuthenticated) {
      const fallback = await deps.readAuthenticated(trimmed);
      if (Result.isSuccess(fallback)) return fallback;
    }

    return publicResult;
  };
};
