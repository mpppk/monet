// 改名前（#188）のキーのまま使い、ブラウザに保存した値を引き継ぐ
const STORAGE_KEY = "cc-manabu:token";

export const launchTokenFromHash = (hash: string): string | undefined =>
  new URLSearchParams(hash.replace(/^#/, "")).get("token") || undefined;

/**
 * 起動時トークンを取り出す。
 * URL の fragment（#token=...）にあれば sessionStorage に移し、アドレスバーから消す（開発計画 §2.6）。
 */
export const takeToken = (
  location: Pick<Location, "hash" | "pathname" | "search">,
  storage: Pick<Storage, "getItem" | "setItem">,
  replaceUrl: (url: string) => void,
): string | undefined => {
  const fromHash = launchTokenFromHash(location.hash);
  if (fromHash !== undefined) {
    storage.setItem(STORAGE_KEY, fromHash);
    replaceUrl(`${location.pathname}${location.search}`);
    return fromHash;
  }
  return storage.getItem(STORAGE_KEY) ?? undefined;
};

/** Web UI が API を呼ぶときの認証のしかた。 */
export type Access =
  /** 起動時トークンを付けて呼ぶ（通常）。 */
  | { kind: "token"; token: string }
  /** トークンなしで呼ぶ（サーバが MONET_NO_AUTH=1 で起動しているとき）。 */
  | { kind: "open" }
  /** トークンが無く、サーバも要求している。 */
  | { kind: "missing" };

/**
 * 認証のしかたを決める。トークンがあればそれを使い、無いときだけサーバに要否を問い合わせる。
 * 問い合わせに失敗したり応答が不正なら、トークンが要るものとして扱う。
 */
export const resolveAccess = async (
  token: string | undefined,
  fetchAuthMode: () => Promise<unknown>,
): Promise<Access> => {
  if (token !== undefined) {
    return { kind: "token", token };
  }
  const mode = await fetchAuthMode().catch(() => undefined);
  const open =
    typeof mode === "object" &&
    mode !== null &&
    (("tokenRequired" in mode && mode.tokenRequired === false) ||
      ("cookieAuthenticated" in mode && mode.cookieAuthenticated === true));
  return open ? { kind: "open" } : { kind: "missing" };
};

/**
 * Chrome 拡張に貼る接続用の URL（起動 URL と同じ形）。この画面が受け取った起動時トークンから作り、
 * サーバからは取り寄せない。Cookie だけで開いた画面ではトークンを持たないので作れない。
 * 前回の起動のトークンが残っていることがあるので、Cookie を送らずに今も有効かを確かめる。
 */
export const extensionLaunchUrl = async (
  origin: string,
  storage: Pick<Storage, "getItem">,
  request: (url: string, init: RequestInit) => Promise<Response> = fetch,
): Promise<string | undefined> => {
  const token = storage.getItem(STORAGE_KEY);
  if (!token) return undefined;
  const response = await request(`${origin}/orpc/system/ping`, {
    method: "POST",
    credentials: "omit",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: "{}",
  });
  return response.ok ? `${origin}/#token=${token}` : undefined;
};
