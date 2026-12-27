import { Result } from "@praha/byethrow";
import { useEffect, useRef, useState } from "react";
import type { ChatUIMessage } from "../../chat/chat-service.ts";
import type { ChatDto, EnvironmentDto, TaskDto } from "../../router.ts";
import { canBranchFrom } from "../lib/branch-points.ts";
import { type Citation, citationText, desktop } from "../lib/desktop.ts";
import {
  type ImageAttachment,
  imageFileParts,
  toImageAttachment,
} from "../lib/image.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { Button } from "./ui/button.tsx";
import { Dialog, DialogFooter } from "./ui/dialog.tsx";

const modes = {
  new: "新規スレッド",
  existing: "既存の会話",
  side: "サイドチャット",
  task: "タスクを作成",
  wiki: "Wiki に保存",
  link: "関連リンクに登録",
};
type Mode = keyof typeof modes;
export function QuickInput({
  api,
  chats,
  tasks,
  environments,
  current,
  owner,
  refresh,
  defaults,
}: {
  api: ApiClient;
  chats: ChatDto[];
  tasks: TaskDto[];
  environments: EnvironmentDto[];
  current?: string;
  owner?: string | null;
  refresh: () => void;
  defaults: Parameters<ApiClient["chats"]["create"]>[0];
}) {
  const [source, setSource] = useState<Citation>();
  const [image, setImage] = useState<ImageAttachment>();
  const [capturing, setCapturing] = useState(false);
  useEffect(() => {
    const receive = async (event: Event) => {
      const data = (event as CustomEvent).detail;
      if (data?.kind !== "capture") return;
      try {
        if (!data.png) {
          setError(data.error);
          return;
        }
        const bytes = Uint8Array.from(atob(data.png), (c) => c.charCodeAt(0));
        const result = await toImageAttachment(
          new File([bytes], "selection.png", { type: "image/png" }),
        );
        if (Result.isFailure(result)) {
          setError(result.error.message);
          return;
        }
        setImage(result.value);
        setError("");
      } catch {
        setError("画像を読み込めませんでした。");
      } finally {
        setCapturing(false);
      }
    };
    window.addEventListener("monet-desktop", receive);
    return () => window.removeEventListener("monet-desktop", receive);
  }, []);
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<Mode>("new");
  const [text, setText] = useState("");
  const [env, setEnv] = useState("");
  const [taskId, setTask] = useState("");
  const [chatId, setChat] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const sending = useRef(false);
  const task = tasks.find((t) => t.id === taskId);
  const choices = chats.filter(
    (c) =>
      (c.taskId ?? "") === taskId &&
      (taskId || !env || c.environmentId === env),
  );
  const target = choices.find((c) => c.id === chatId);
  const needsChat = mode === "existing" || mode === "side";
  useEffect(() => {
    const receive = (event: Event) => {
      const data = (event as CustomEvent).detail;
      if (data?.kind !== "quick" || sending.current) return;
      if (!open && !text && !image) {
        const recent = chats.find((c) => c.id === current);
        const chosen = tasks.find((t) => t.id === (owner ?? recent?.taskId));
        setEnv(chosen?.environmentId ?? recent?.environmentId ?? "");
        setTask(chosen?.id ?? "");
        setChat(recent?.id ?? "");
        setMode(recent ? "existing" : "new");
      }
      if (data.source) {
        if (source)
          setError("添付中の出典を外してから、もう一度取り込んでください。");
        else {
          setError("");
          setSource(data.source);
        }
      }
      if (typeof data.selection === "string" && data.selection.trim()) {
        const selection = data.selection;
        setText((previous) =>
          previous ? [previous, selection].join("\n\n") : selection,
        );
      }
      setOpen(true);
      input.current?.focus();
    };
    window.addEventListener("monet-desktop", receive);
    return () => window.removeEventListener("monet-desktop", receive);
  }, [open, text, image, source, current, owner, chats, tasks]);
  const close = () => {
    if (sending.current || capturing) return;
    setOpen(false);
    desktop?.postMessage({ kind: "quickClosed" });
  };
  const reason =
    mode === "link" && (!task || !source)
      ? "ページとタスクを選んでください。"
      : image && (mode === "task" || mode === "wiki" || mode === "link")
        ? "画像を送るには会話を選択してください。"
        : needsChat && !target
          ? "送り先の会話を選んでください。"
          : mode === "wiki" && !task?.wikiId
            ? "Wiki を使えるタスクを選んでください。"
            : mode !== "task" && taskId && !task
              ? "タスクを選び直してください。"
              : "";
  const submit = async () => {
    const body = [text.trim(), source ? citationText(source) : ""]
      .filter(Boolean)
      .join("\n\n");
    if (capturing || (!body && !image) || reason || sending.current) return;
    sending.current = true;
    setBusy(true);
    setError("");
    const title =
      (text.trim() || source?.title || body).split("\n")[0]?.slice(0, 80) ?? "";
    try {
      if (mode === "link" && source) {
        await api.links.create({
          taskId,
          url: source.url,
          label: source.title.slice(0, 200),
          description: [text.trim(), source.quote].filter(Boolean).join("\n\n"),
        });
      } else if (mode === "task") {
        await api.tasks.create({
          name: title,
          description: body,
          environmentId: env || undefined,
        });
      } else if (mode === "wiki") {
        await api.wiki.create({ taskId, title, aliases: [], body });
      } else {
        const message = {
          id: crypto.randomUUID(),
          role: "user" as const,
          parts: [
            ...(body ? [{ type: "text", text: body }] : []),
            ...imageFileParts(image ? [image] : []),
          ],
        };
        if (mode === "side") {
          const history = await api.chats.get({ id: chatId });
          const base = (history.messages as ChatUIMessage[]).findLast(
            (m) => m.role === "assistant" && canBranchFrom(m),
          );
          if (!base) {
            setError("分岐できる回答がまだありません。");
            return;
          }
          await api.chat.branch({
            parentId: chatId,
            messageId: base.id,
            branchId: crypto.randomUUID(),
            message,
            selectBranch: false,
            sideDelivery: true,
          });
        } else {
          let id = chatId;
          if (mode === "new") {
            const created = await api.chats.create({
              ...defaults,
              taskId: taskId || null,
              environmentId: taskId ? undefined : env || undefined,
            });
            id = created.id;
            setMode("existing");
            setChat(id);
            refresh();
          }
          await api.queue.add({ chatId: id, message });
        }
      }
      setSource(undefined);
      setImage(undefined);
      setText("");
      refresh();
      setOpen(false);
      desktop?.postMessage({ kind: "quickClosed" });
    } catch (e) {
      setError(e instanceof Error ? e.message : "処理できませんでした。");
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  const field = "w-full rounded-md border bg-background px-3 py-2 text-sm";
  return (
    <Dialog
      open={open}
      title="クイック入力"
      help="⌘Enter で確定します。サイドチャットは分岐できる最後の回答から始まります。タスクとノートは最初の行がタイトルになります。"
      onOpenChange={(next) => {
        if (!next) close();
      }}
      onOpenAutoFocus={(e) => {
        e.preventDefault();
        input.current?.focus();
      }}
    >
      <fieldset disabled={busy || capturing} className="grid min-w-0 gap-3">
        <select
          className={field}
          aria-label="操作"
          value={mode}
          onChange={(e) => setMode(e.target.value as Mode)}
        >
          {Object.entries(modes)
            .filter(([key]) => key !== "link" || source)
            .map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
        </select>
        <div className="flex gap-2">
          <select
            className={field}
            aria-label="環境"
            value={env}
            onChange={(e) => {
              setEnv(e.target.value);
              setTask("");
              setChat("");
            }}
          >
            <option value="">環境を指定しない</option>
            {environments.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name}
              </option>
            ))}
          </select>
          {mode !== "task" && (
            <select
              className={field}
              aria-label="タスク"
              value={taskId}
              onChange={(e) => {
                setTask(e.target.value);
                setChat("");
              }}
            >
              <option value="">未所属</option>
              {tasks
                .filter((t) => !env || t.environmentId === env)
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
            </select>
          )}
        </div>
        {needsChat && (
          <select
            className={field}
            value={chatId}
            aria-label="会話"
            onChange={(e) => setChat(e.target.value)}
          >
            <option value="">会話を選択</option>
            {choices.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title || "新しいスレッド"} {c.branchTitle}
              </option>
            ))}
          </select>
        )}
        {source && (
          <div className="grid gap-2 rounded-md border p-3 text-sm">
            <strong className="break-all">{source.title}</strong>
            <p className="max-h-24 overflow-auto break-all">{source.url}</p>
            {source.quote && (
              <blockquote className="max-h-36 overflow-auto whitespace-pre-wrap break-words border-l-2 pl-3">
                {source.quote}
              </blockquote>
            )}
            <Button
              variant="outline"
              onClick={() => {
                setSource(undefined);
                setError("");
                if (mode === "link") setMode("new");
              }}
            >
              出典を外す
            </Button>
          </div>
        )}
        {image ? (
          <div className="flex items-center justify-between">
            <img
              className="max-h-36 max-w-64 rounded border object-contain"
              src={image.url}
              alt="選択した範囲"
            />
            <Button variant="outline" onClick={() => setImage(undefined)}>
              画像を削除
            </Button>
          </div>
        ) : (
          mode !== "task" &&
          mode !== "wiki" &&
          mode !== "link" && (
            <Button
              variant="outline"
              onClick={() => {
                setCapturing(true);
                desktop?.postMessage({ kind: "capture" });
              }}
            >
              画面の範囲を選択
            </Button>
          )
        )}
        <textarea
          ref={input}
          rows={6}
          className={field}
          aria-label="内容"
          value={text}
          placeholder="質問やメモを入力"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (
              e.key === "Enter" &&
              e.metaKey &&
              !e.nativeEvent.isComposing &&
              e.nativeEvent.keyCode !== 229 &&
              !e.repeat
            ) {
              e.preventDefault();
              void submit();
            }
          }}
        />
        {reason && <p>{reason}</p>}
        {error && <p role="alert">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            閉じる
          </Button>
          <Button
            disabled={(!text.trim() && !image && !source) || !!reason || busy}
            onClick={() => void submit()}
          >
            {busy
              ? "処理中…"
              : mode === "task" || mode === "wiki" || mode === "link"
                ? modes[mode]
                : mode === "existing" &&
                    (target?.status === "running" ||
                      target?.status === "awaiting_approval")
                  ? "予約する"
                  : "送信する"}
          </Button>
        </DialogFooter>
      </fieldset>
    </Dialog>
  );
}
