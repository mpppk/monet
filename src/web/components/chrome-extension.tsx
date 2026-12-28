import { ORPCError } from "@orpc/client";
import { X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { ChromeExtensionStatus } from "../../chrome-extension.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { extensionLaunchUrl } from "../lib/token.ts";
import { Button } from "./ui/button.tsx";
import { HelpTooltip } from "./ui/help-tooltip.tsx";

const EXTENSIONS_PAGE = "chrome://extensions/";

const messageOf = (error: unknown, fallback: string) =>
  error instanceof ORPCError && error.code === "BAD_REQUEST"
    ? error.message
    : fallback;

const stateLabel = (status: ChromeExtensionStatus) => {
  switch (status.state) {
    case "unsupported":
      return "この起動方法では導入できません";
    case "missing":
      return "未導入";
    case "installed":
      return `導入済み（v${status.version}）`;
    case "outdated":
      return `更新あり（v${status.version} → v${status.bundled}）`;
    case "unmanaged":
      return "同じ場所に、monet が管理していないフォルダがあります";
  }
};

/** 差し替えたあとに Chrome で行うこと。設定と起動後の知らせで同じ文面を使う。 */
const RELOAD_GUIDE =
  "Chrome で monet のパネルを開き「更新を適用」を押すか、chrome://extensions/ で monet を再読み込みするまで、古い版が動きます。再読み込みすると接続が解除されるので、もう一度接続してください。";

/** 設定の「一般」の「Chrome 拡張」。LAN 接続では表示しない（呼び出し元で判定する）。 */
export const ChromeExtensionSettings = ({
  api,
  open,
}: {
  api: ApiClient;
  open: boolean;
}) => {
  const [status, setStatus] = useState<ChromeExtensionStatus>();
  const [busy, setBusy] = useState(false);
  const [updated, setUpdated] = useState(false);
  const [guide, setGuide] = useState(false);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();
  /** 接続用の URL。トークンを含むので、画面にもエラーにも出さない。null はこの画面では作れないとき。 */
  const [launchUrl, setLaunchUrl] = useState<string | null>();
  const helpId = useId();

  useEffect(() => {
    if (!open) return;
    let active = true;
    setError(undefined);
    setDone(undefined);
    setUpdated(false);
    setGuide(false);
    setLaunchUrl(undefined);
    api.chrome.extension.status().then(
      (loaded) => {
        if (active) setStatus(loaded);
      },
      () => {
        if (active) setError("Chrome 拡張の状態を確認できませんでした。");
      },
    );
    extensionLaunchUrl(window.location.origin, window.sessionStorage).then(
      (url) => {
        if (active) setLaunchUrl(url ?? null);
      },
      () => {
        if (active) setLaunchUrl(null);
      },
    );
    return () => {
      active = false;
    };
  }, [api, open]);

  const run = async (action: () => Promise<void>, fallback: string) => {
    setError(undefined);
    setDone(undefined);
    setBusy(true);
    try {
      await action();
    } catch (failure) {
      setError(messageOf(failure, fallback));
    } finally {
      setBusy(false);
    }
  };
  const install = () =>
    run(async () => {
      const updating = status?.state === "outdated";
      setStatus(await api.chrome.extension.install());
      if (updating) setUpdated(true);
      else setGuide(true);
    }, "Chrome 拡張を展開できませんでした。");
  const copy = async (text: string, label: string) => {
    setError(undefined);
    setDone(undefined);
    try {
      await navigator.clipboard.writeText(text);
      setDone(`${label}をコピーしました。`);
    } catch {
      setError(`${label}をコピーできませんでした。`);
    }
  };

  const managed = status?.state === "installed" || status?.state === "outdated";
  const reveal = status?.canOpen && (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={busy}
      onClick={() =>
        void run(
          () => api.chrome.extension.reveal(),
          "Finder でフォルダを表示できませんでした。",
        )
      }
    >
      Finder で表示
    </Button>
  );
  return (
    <section aria-label="Chrome 拡張" className="grid gap-2 text-sm">
      <div className="flex items-center gap-1.5">
        <h3 className="font-medium">Chrome 拡張</h3>
        <HelpTooltip label="Chrome 拡張" descriptionId={helpId}>
          閲覧中のページを Chrome のサイドパネルから monet
          に引用・質問できます。導入したあとは、monet
          を更新して起動するたびに拡張も同じ場所で更新します。Chrome
          に読み込んだかどうかや、Chrome
          で動いている版は、ここでは分かりません。
        </HelpTooltip>
      </div>
      <p>{status === undefined ? "確認中…" : stateLabel(status)}</p>
      {status?.state === "unsupported" && (
        <p className="text-muted-foreground text-xs">
          開発版などには拡張を同梱していません。安定版の monet で導入できます。
        </p>
      )}
      {status?.state === "unmanaged" && (
        <div className="grid justify-items-start gap-2">
          <p className="text-xs">
            上書きしないよう、導入を止めています。中身を確認し、別の場所へ移してから設定を開き直してください。
          </p>
          <p className="break-all font-mono text-xs">{status.dir}</p>
          {reveal}
        </div>
      )}
      {(status?.state === "missing" || status?.state === "outdated") && (
        <Button
          type="button"
          size="sm"
          className="justify-self-start"
          disabled={busy}
          onClick={() => void install()}
        >
          {status.state === "missing" ? "導入" : "更新"}
        </Button>
      )}
      {managed && (updated || status.updatedTo !== null) && (
        <p role="status" className="rounded-md border px-3 py-2 text-xs">
          v{status.version} に更新しました。{RELOAD_GUIDE}
        </p>
      )}
      {managed && (
        <details
          open={guide}
          onToggle={(event) => setGuide(event.currentTarget.open)}
        >
          <summary className="cursor-pointer">Chrome に読み込む手順</summary>
          <ol className="mt-2 grid list-decimal gap-3 pl-5">
            <li>
              <p>Chrome で {EXTENSIONS_PAGE} を開きます。</p>
              <div className="mt-1 flex flex-wrap gap-1.5">
                {status.canOpen && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() =>
                      void run(
                        () => api.chrome.extension.openPage(),
                        "Chrome を開けませんでした。アドレスをコピーして Chrome で開いてください。",
                      )
                    }
                  >
                    Chrome で開く
                  </Button>
                )}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void copy(EXTENSIONS_PAGE, "アドレス")}
                >
                  アドレスをコピー
                </Button>
              </div>
            </li>
            <li>右上の「デベロッパー モード」をオンにします。</li>
            <li>
              <p>
                「パッケージ化されていない拡張機能を読み込む」で次のフォルダを選びます。
                {status.canOpen &&
                  "選択画面で ⌘⇧G を押すと、コピーしたパスを貼り付けられます。"}
              </p>
              <p className="my-1 break-all font-mono text-xs">{status.dir}</p>
              <div className="flex flex-wrap gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void copy(status.dir, "フォルダのパス")}
                >
                  パスをコピー
                </Button>
                {reveal}
              </div>
            </li>
            <li>
              拡張アイコンから monet のパネルを開き、下の「接続用の URL
              をコピー」で取得した URL を貼り付けて接続します。
            </li>
          </ol>
        </details>
      )}
      <div className="grid justify-items-start gap-1.5">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!launchUrl}
          onClick={() => launchUrl && void copy(launchUrl, "接続用の URL ")}
        >
          接続用の URL をコピー
        </Button>
        {launchUrl === null ? (
          <p className="text-xs">
            この画面では接続用の URL を取得できません。monet
            を起動したときに開いた画面で操作してください。
          </p>
        ) : (
          <p className="text-xs">
            この URL を知っている人は、この Mac や PC の monet
            を操作できます。他人に共有しないでください。monet
            を起動するたびに変わります。
          </p>
        )}
      </div>
      {done !== undefined && (
        <p role="status" className="text-xs">
          {done}
        </p>
      )}
      {error !== undefined && (
        <p role="alert" className="break-all text-destructive text-xs">
          {error}
        </p>
      )}
    </section>
  );
};

/**
 * 起動時に拡張を差し替えたことの知らせ。入力欄の操作を覆わないよう、画面の上に出す。
 * 閉じるまで表示し、閉じたらその起動では出さない。
 */
export const ChromeExtensionNotice = ({
  api,
  onOpenSettings,
}: {
  api: ApiClient;
  onOpenSettings: () => void;
}) => {
  const [version, setVersion] = useState<string | null>(null);
  /** 閉じる前に始めた読み直しが後から届いても、もう一度出さない。 */
  const dismissed = useRef(false);
  useEffect(() => {
    let active = true;
    const load = () =>
      api.chrome.extension.status().then(
        (status) => {
          if (active && !dismissed.current) setVersion(status.updatedTo);
        },
        // 設定の「Chrome 拡張」でも確認できるので、知らせだけを省く
        () => {},
      );
    void load();
    // 別の画面で閉じた知らせは、この画面に戻ったときに消す
    window.addEventListener("focus", load);
    return () => {
      active = false;
      window.removeEventListener("focus", load);
    };
  }, [api]);
  if (version === null) return null;
  return (
    <div
      role="status"
      aria-label="Chrome 拡張の更新"
      className="fixed top-14 left-1/2 z-50 grid w-[min(36rem,calc(100vw-2rem))] -translate-x-1/2 gap-2 rounded-lg border bg-background p-3 text-sm shadow-lg"
    >
      <div className="flex items-start gap-2">
        <p className="flex-1 font-medium">
          Chrome 拡張を v{version} に更新しました
        </p>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-6"
          aria-label="Chrome 拡張の更新の知らせを閉じる"
          onClick={() => {
            dismissed.current = true;
            setVersion(null);
            void api.chrome.extension.dismissUpdate().catch(() => {});
          }}
        >
          <X aria-hidden />
        </Button>
      </div>
      <p className="text-xs">{RELOAD_GUIDE}</p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="justify-self-start"
        onClick={onOpenSettings}
      >
        設定を開く
      </Button>
    </div>
  );
};
