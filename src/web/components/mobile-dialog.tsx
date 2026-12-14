import { QRCodeSVG } from "qrcode.react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { MobileCommand } from "../../server/mobile-access.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { Button } from "./ui/button.tsx";
import { Dialog } from "./ui/dialog.tsx";

export const MobileDialog = ({
  api,
  close,
}: {
  api: ApiClient;
  close: () => void;
}) => {
  const [data, setData] = useState<Awaited<ReturnType<typeof api.mobile>>>();
  const [address, setAddress] = useState("");
  const [qr, setQr] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const sequence = useRef(0);
  const call = useCallback(
    async (input: MobileCommand) => {
      const id = ++sequence.current;
      try {
        const next = await api.mobile(input);
        if (id !== sequence.current) return;
        setFailed(false);
        setData(next);
        if (
          next.qr ||
          !next.origin ||
          next.pending ||
          input.action === "revoke"
        )
          setQr(next.qr);
      } catch {
        if (id === sequence.current) setFailed(true);
      }
    },
    [api],
  );
  useEffect(() => {
    void call({ action: "status" });
    const timer = setInterval(() => void call({ action: "status" }), 2000);
    return () => clearInterval(timer);
  }, [call]);
  useEffect(() => {
    if (!qr) return;
    const timer = setTimeout(() => setQr(null), 120000);
    return () => clearTimeout(timer);
  }, [qr]);
  const selected = address || data?.addresses[0] || "";
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title="モバイルアクセス"
      help="同じ LAN 上の端末で monet を操作します。スマホが信頼する証明書と秘密鍵のパスを MONET_LAN_CERT と MONET_LAN_KEY に指定し、ホスト名を使う場合は MONET_LAN_HOST も設定して起動してください。"
    >
      <div className="grid gap-4 text-sm">
        {failed && <p role="alert">設定を取得できませんでした。</p>}
        {data && (
          <>
            {data.origin ? (
              <div className="flex items-center justify-between gap-2">
                <span className="break-all">{data.origin}</span>
                <Button
                  variant="outline"
                  onClick={() => call({ action: "stop" })}
                >
                  LAN アクセスを停止
                </Button>
              </div>
            ) : (
              <>
                <label className="grid gap-2">
                  LAN アドレス
                  <select
                    className="rounded border p-2"
                    value={selected}
                    onChange={(e) => setAddress(e.target.value)}
                  >
                    {data.addresses.map((ip) => (
                      <option key={ip}>{ip}</option>
                    ))}
                  </select>
                </label>
                {!data.addresses.length && (
                  <p>利用できる LAN アドレスがありません。</p>
                )}
                <Button
                  disabled={!data.addresses.includes(selected)}
                  onClick={() => call({ action: "start", address: selected })}
                >
                  LAN アクセスをオンにする
                </Button>
              </>
            )}
            {data.error && (
              <p role="alert" className="text-destructive">
                {data.error}
              </p>
            )}
            {data.origin &&
              (data.pending ? (
                <section className="grid gap-2 rounded border p-3">
                  <p>
                    「{data.pending.name}」からの接続を許可すると、この PC の
                    monet
                    を操作できます。自分が接続を依頼した端末だけを承認してください。
                  </p>
                  <div className="flex gap-2">
                    {[true, false].map((approve) => (
                      <Button
                        key={String(approve)}
                        variant={approve ? "default" : "outline"}
                        onClick={() =>
                          data.pending &&
                          call({
                            action: "decide",
                            id: data.pending.id,
                            approve,
                          })
                        }
                      >
                        {approve ? "承認" : "拒否"}
                      </Button>
                    ))}
                  </div>
                </section>
              ) : (
                <Button onClick={() => call({ action: "issue" })}>
                  {qr ? "QR コードを再発行" : "デバイスを追加"}
                </Button>
              ))}
            {qr && (
              <div className="grid justify-items-center gap-2">
                <QRCodeSVG
                  value={qr}
                  size={216}
                  marginSize={4}
                  title="ペアリング用 QR コード"
                />
                <p>2 分以内にスマホで読み取ってください。</p>
              </div>
            )}
            <h3 className="font-medium">登録済みの端末</h3>
            {!data.devices.length && (
              <p className="text-muted-foreground">
                登録済みの端末はありません。
              </p>
            )}
            {data.devices.map((device) => (
              <div
                className="flex items-center justify-between gap-2"
                key={device.id}
              >
                <span className="break-all">
                  {device.name}
                  <br />
                  最終アクセス{" "}
                  {new Date(device.lastSeen).toLocaleString("ja-JP")}
                </span>
                <Button
                  variant="outline"
                  onClick={() => call({ action: "revoke", id: device.id })}
                >
                  解除
                </Button>
              </div>
            ))}
            {data.devices.length > 0 && (
              <Button
                variant="outline"
                onClick={() => {
                  if (
                    window.confirm(
                      "すべての端末を解除しますか？ 再接続には承認が必要です。",
                    )
                  )
                    void call({ action: "revoke", id: null });
                }}
              >
                すべて解除
              </Button>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
};
