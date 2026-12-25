import { useEffect, useState } from "react";
import type { ApiClient } from "../lib/orpc.ts";
import { useColumnDocument } from "./column-window.tsx";

type Info = Awaited<ReturnType<ApiClient["cos"]["worktree"]>>;
export function CosWorktree({
  api,
  chatId,
  busy,
}: {
  api: ApiClient;
  chatId: string;
  busy: boolean;
}) {
  const [info, setInfo] = useState<Info>();
  const view = useColumnDocument()?.defaultView ?? window;
  // biome-ignore lint/correctness/useExhaustiveDependencies: 回答終了時に未統合の成果を確認する
  useEffect(() => {
    let request = 0;
    const refresh = async () => {
      const id = ++request;
      const current = await api.cos.worktree({ id: chatId }).catch(() => null);
      if (id === request) setInfo(current);
    };
    void refresh();
    view.addEventListener("focus", refresh);
    return () => {
      request++;
      view.removeEventListener("focus", refresh);
    };
  }, [api, chatId, busy, view]);
  if (info === undefined) return null;
  if (!info) return <span role="alert">作業場所を確認できません。</span>;
  const { workspace, status } = info;
  return (
    <details
      className="min-w-0 w-full text-xs break-all"
      aria-label="担当の作業場所"
    >
      <summary className="cursor-pointer">
        Git worktree · {workspace.branch}
      </summary>
      <p>{workspace.path}</p>
      <p>
        基点　{workspace.ref.replace("refs/heads/", "")}（
        {workspace.commit.slice(0, 10)}）
      </p>
      {status ? (
        <p>
          未コミット変更{status.changed ? "あり" : "なし"} · 未追跡ファイル
          {status.untracked ? "あり" : "なし"} · 未統合コミット{" "}
          {status.unmerged}件
        </p>
      ) : (
        <p role="alert">変更を確認できません。作業場所は保持しています。</p>
      )}
    </details>
  );
}
