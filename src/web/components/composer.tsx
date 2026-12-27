import { Result } from "@praha/byethrow";
import {
  ArrowUp,
  ChevronDown,
  ChevronUp,
  GitBranch,
  ImagePlus,
  ListPlus,
  Maximize2,
  Minimize2,
  Square,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import {
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { AgentSlashCommand } from "../../agents/commands.ts";
import {
  IMAGE_MEDIA_TYPES,
  MAX_IMAGES_PER_MESSAGE,
} from "../../chat/attachments.ts";
import { GEMINI_HOME } from "../../chat/gemini-question.ts";
import {
  type QuoteQuestionPair,
  quoteBatchReady,
} from "../../chat/quote-batch.ts";
import { panelSource } from "../lib/chrome-panel.ts";
import {
  clearDraft,
  draftTextNeedsWarning,
  loadDraft,
  saveDraft,
} from "../lib/composer-drafts.ts";
import {
  changeDraftImageLoading,
  clearDraftImages,
  emptyDraftImages,
  readDraftImages,
  subscribeDraftImages,
  updateDraftImages,
} from "../lib/draft-images.ts";
import { type ImageAttachment, toImageAttachment } from "../lib/image.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { hasShortcutModifier, MODIFIER_LABEL } from "../lib/shortcut.ts";
import {
  applySlashCommand,
  extractSlashQuery,
  filterSlashCommands,
} from "../lib/slash-commands.ts";
import { cn } from "../lib/utils.ts";
import { type GeminiContext, GeminiDialog } from "./gemini-dialog.tsx";
import { ImagePreview } from "./message-images.tsx";
import { Button } from "./ui/button.tsx";
import { DropdownMenu } from "./ui/dropdown-menu.tsx";

const EMPTY_SLASH_COMMANDS: readonly AgentSlashCommand[] = [];

const hasFiles = (event: DragEvent) =>
  event.dataTransfer.types.includes("Files");

/** 現在地（HEAD）を維持したまま、そこから分岐した新しい会話に送る操作（#225）。 */
export type BranchSend = {
  /** 送れないときの理由。あれば送らずに理由を出す。 */
  blocker?: string | undefined;
  onSubmit: (
    text: string,
    images: ImageAttachment[],
  ) => undefined | Promise<boolean>;
};

/** 「現在地を維持して送信」のショートカットの表示。 */
export const BRANCH_SEND_SHORTCUT = `${MODIFIER_LABEL}Enter`;

export type ComposerHandle = {
  appendDraft: (text: string) => void;
};

/**
 * 発話の入力欄。テキストと画像（貼り付け・選択・ドロップ）を送る。
 * 生成中は、送る代わりに予約できる（#102）。branchSend があれば、⌘Enter（Ctrl+Enter）と
 * 送信ボタン横のメニューから、現在地を維持して分岐に送れる（#225）。
 */
export const Composer = ({
  ref,
  busy,
  sendWhileBusy = false,
  pending = false,
  sendBlocked = false,
  messageLabel = "メッセージ",
  geminiContext,
  geminiApi,
  onGemini,
  gemini = false,
  queueing = false,
  toolbar,
  onSubmit,
  onQueue,
  onSendNow,
  onStop,
  branchSend,
  onCollapse,
  hidden = false,
  onDraftChange,
  onDiscardDraft,
  hasDraftReference = false,
  draftKey,
  slashCommands = EMPTY_SLASH_COMMANDS,
  slashCommandsLoading = false,
  slashMenuPlacement = "above",
  localCommand,
  quoteBatch,
}: {
  ref?: Ref<ComposerHandle>;
  busy: boolean;
  /**
   * 生成中でも、予約せずにそのまま送れるか（生成中に選んだ回答から分岐して、
   * サイドチャットで生成するとき。#423）。停止のボタンも残す。
   */
  sendWhileBusy?: boolean;
  pending?: boolean;
  /** 送信の前提を読み込み中も入力は続けられる。 */
  sendBlocked?: boolean;
  messageLabel?: string;
  /** 入力欄の本文をコピーして、ブラウザで Gemini を開く（#677）。 */
  geminiApi?: ApiClient;
  onGemini?: (input: {
    question: string;
    content: string;
    key: string | null;
  }) => Promise<void>;
  geminiContext?: GeminiContext | undefined;
  gemini?: boolean;
  /** 送る代わりに予約するか（生成中・送信待ちの予約があるとき）。 */
  queueing?: boolean;
  /** 入力欄の下の行（添付ボタンの右）に出すもの。モデル・effort の選択など。 */
  toolbar?: ReactNode;
  onSubmit: (
    text: string,
    images: ImageAttachment[],
  ) => undefined | Promise<boolean>;
  onQueue?: (
    text: string,
    images: ImageAttachment[],
  ) => undefined | Promise<boolean>;
  /**
   * 予約にせず、すぐに送る（#444）。予約になるとき（生成中など）だけ、送信のメニューに出す。
   * 生成中なら今の回答を止めて送る。
   */
  onSendNow?:
    | ((
        text: string,
        images: ImageAttachment[],
      ) => undefined | Promise<boolean>)
    | undefined;
  onStop?: () => void;
  branchSend?: BranchSend | undefined;
  /** 入力欄を閉じる（#272）。あれば「入力欄を閉じる」を出す。 */
  onCollapse?: (() => void) | undefined;
  /** 閉じている間は隠す（下書き・添付は残す。#272）。 */
  hidden?: boolean;
  /** 書きかけの内容（文字か添付）があるかが変わったとき（#371。閉じる前の確認に使う）。 */
  onDraftChange?: ((hasDraft: boolean) => void) | undefined;
  onDiscardDraft?: (() => void) | undefined;
  hasDraftReference?: boolean;
  /**
   * 下書き（本文とカーソルの位置）をブラウザに保存するキー（#490）。あれば、表示したときに保存した
   * 下書きを出し、送信したら消す。会話なら chatDraftKey など。
   */
  draftKey?: string | undefined;
  /** サイドチャットの引用＋質問の一括入力（#1066）。通常本文の下書きとは独立。 */
  quoteBatch?:
    | {
        pairs: readonly QuoteQuestionPair[];
        focusedId?: string | undefined;
        error?: string | undefined;
        onEdit: (id: string, question: string) => void;
        onRemove: (id: string) => void;
        onClear: () => void;
      }
    | undefined;
  /** 先頭 `/` で補完するスラッシュコマンド候補（#404）。 */
  slashCommands?: readonly AgentSlashCommand[] | undefined;
  slashCommandsLoading?: boolean | undefined;
  /** スラッシュコマンド候補ポップアップを開く向き。 */
  slashMenuPlacement?: "above" | "below" | undefined;
  /** 入力欄で設定を変えるコマンド。会話には送らず、結果を入力欄で伝える。 */
  localCommand?:
    | (AgentSlashCommand & {
        run: (argument: string) => Promise<string>;
      })
    | undefined;
}) => {
  const [restored] = useState(() =>
    draftKey === undefined ? undefined : loadDraft(draftKey),
  );
  const [input, setInput] = useState(restored?.text ?? "");
  const [cursor, setCursor] = useState(restored?.cursor ?? 0);
  const [pairCursor, setPairCursor] = useState(0);
  const singlePair =
    quoteBatch?.pairs.length === 1 ? quoteBatch.pairs[0] : undefined;
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [slashActiveIndex, setSlashActiveIndex] = useState(0);
  const transientKey = useId();
  const imageKey = draftKey ?? `transient:${transientKey}`;
  const imageScope = useRef(imageKey);
  imageScope.current = imageKey;
  const { images, loading, persisted } = useSyncExternalStore(
    (notify) => subscribeDraftImages(imageKey, notify),
    () => readDraftImages(imageKey),
    emptyDraftImages,
  );
  const setImages = (edit: (current: ImageAttachment[]) => ImageAttachment[]) =>
    updateDraftImages(imageKey, edit);
  const [textWarning, setTextWarning] = useState(
    draftKey !== undefined && draftTextNeedsWarning(draftKey),
  );
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const sendingRef = useRef(false);
  const [attachError, setAttachError] = useState<string>();
  const [dragging, setDragging] = useState(false);
  /** 長文を書くために入力欄を広げているか（#518）。送ったら戻す。 */
  const [expanded, setExpanded] = useState(false);
  /** 現在地を維持して送れなかった理由（ショートカットを押したとき）。 */
  const [branchNotice, setBranchNotice] = useState<string>();
  const [commandNotice, setCommandNotice] = useState<{
    message: string;
    error: boolean;
  }>();
  const [runningCommand, setRunningCommand] = useState(false);
  const commandInFlight = useRef(false);
  const [openingGemini, setOpeningGemini] = useState(false);
  const openingGeminiRef = useRef(false);
  const [geminiNotice, setGeminiNotice] = useState<{
    message: string;
    error: boolean;
  }>();
  const fileInput = useRef<HTMLInputElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const slashOptionRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const hintId = useId();
  const slashListboxId = useId();
  const pairInputs = useRef(new Map<string, HTMLTextAreaElement>());
  const focusedPair = quoteBatch?.focusedId;
  const slashSelection = useRef<
    | {
        pairId?: string | undefined;
        value: string;
        cursor: number;
      }
    | undefined
  >(undefined);
  useLayoutEffect(() => {
    const next = slashSelection.current;
    if (next === undefined) return;
    slashSelection.current = undefined;
    const el =
      next.pairId === undefined
        ? textarea.current
        : pairInputs.current.get(next.pairId);
    // 更新の描画が終わった時点で同期してカーソルを移す。次の文字入力を遅いフレームで上書きしない。
    if (el == null || el.value !== next.value) return;
    el.focus();
    el.setSelectionRange(next.cursor, next.cursor);
  });
  useLayoutEffect(() => {
    if (!hidden && focusedPair !== undefined)
      pairInputs.current.get(focusedPair)?.focus();
  }, [focusedPair, hidden]);
  const hasDraft =
    input.trim() !== "" ||
    images.length > 0 ||
    loading > 0 ||
    quoteBatch !== undefined ||
    hasDraftReference;

  const source = useSyncExternalStore(
    panelSource.subscribe,
    panelSource.read,
    panelSource.read,
  );
  const appendDraft = useCallback(
    (text: string) => {
      const next = input === "" ? text : input + "\n\n" + text;
      setInput(next);
      setCursor(next.length);
      setSlashDismissed(true);
      requestAnimationFrame(() =>
        textarea.current?.setSelectionRange(next.length, next.length),
      );
    },
    [input],
  );
  useImperativeHandle(ref, () => ({ appendDraft }), [appendDraft]);
  useEffect(() => {
    onDraftChange?.(hasDraft);
  }, [hasDraft, onDraftChange]);

  // 保存した下書きのカーソルの位置に戻す（フォーカスはしない）
  useEffect(() => {
    if (restored === undefined) return;
    textarea.current?.setSelectionRange(restored.cursor, restored.cursor);
  }, [restored]);

  /** いまの input・cursor を保存しているキー。キーが変わったら、その回は保存せずに読み直す。 */
  const savedKey = useRef(draftKey);
  useEffect(() => {
    if (savedKey.current !== draftKey) {
      savedKey.current = draftKey;
      const next = draftKey === undefined ? undefined : loadDraft(draftKey);
      setInput(next?.text ?? "");
      setCursor(next?.cursor ?? 0);
      setTextWarning(draftKey !== undefined && draftTextNeedsWarning(draftKey));
      setConfirmDiscard(false);
      return;
    }
    if (draftKey !== undefined) {
      saveDraft(draftKey, { text: input, cursor });
      setTextWarning(draftTextNeedsWarning(draftKey));
    }
  }, [draftKey, input, cursor]);

  const slashQuery =
    gemini ||
    (quoteBatch !== undefined && singlePair === undefined) ||
    slashDismissed
      ? null
      : extractSlashQuery(
          singlePair?.question ?? input,
          singlePair === undefined ? cursor : pairCursor,
        );
  const commands =
    localCommand === undefined || quoteBatch !== undefined
      ? slashCommands
      : [
          ...slashCommands.filter(
            (command) => command.name !== localCommand.name,
          ),
          localCommand,
        ];
  const slashLoading = slashQuery !== null && slashCommandsLoading;
  const slashCandidates =
    slashQuery === null || slashLoading
      ? EMPTY_SLASH_COMMANDS
      : filterSlashCommands(commands, slashQuery.query);
  const slashOpen =
    slashQuery !== null && (slashLoading || slashCandidates.length > 0);
  const safeActiveIndex =
    slashCandidates.length === 0
      ? 0
      : Math.min(slashActiveIndex, slashCandidates.length - 1);

  const slashQueryText = slashQuery?.query;
  const localCommandName = localCommand?.name;
  useEffect(() => {
    if (
      slashQueryText === undefined &&
      slashCommands.length === 0 &&
      localCommandName === undefined
    )
      return;
    setSlashActiveIndex(0);
  }, [slashQueryText, slashCommands, localCommandName]);

  useEffect(() => {
    if (!slashOpen) return;
    slashOptionRefs.current[safeActiveIndex]?.scrollIntoView({
      block: "nearest",
    });
  }, [slashOpen, safeActiveIndex]);

  const selectSlashCommand = (command: AgentSlashCommand) => {
    if (slashQuery === null) return;
    const next = applySlashCommand(
      singlePair?.question ?? input,
      slashQuery.replaceEnd,
      command,
    );
    slashSelection.current = {
      pairId: singlePair?.id,
      value: next.value,
      cursor: next.cursor,
    };
    if (singlePair !== undefined) {
      quoteBatch?.onEdit(singlePair.id, next.value);
      setPairCursor(next.cursor);
    } else {
      setInput(next.value);
      setCursor(next.cursor);
    }
    setSlashDismissed(false);
    setSlashActiveIndex(0);
    setBranchNotice(undefined);
  };

  const addFiles = async (files: File[]) => {
    if (
      files.length === 0 ||
      pending ||
      sendingRef.current ||
      runningCommand ||
      openingGemini
    )
      return;
    setAttachError(undefined);
    const current = readDraftImages(imageKey);
    const room =
      MAX_IMAGES_PER_MESSAGE - current.images.length - current.loading;
    if (files.length > room) {
      setAttachError(
        `画像は 1 つの発話に ${MAX_IMAGES_PER_MESSAGE} 枚まで添付できます。`,
      );
    }
    const accepted = files.slice(0, Math.max(0, room));
    // 読み込み中にカラムを閉じたり質問先を変えても、元の下書きへ保存する。
    changeDraftImageLoading(imageKey, accepted.length);
    for (const file of accepted) {
      try {
        const result = await toImageAttachment(file);
        if (Result.isSuccess(result))
          updateDraftImages(imageKey, (current) => [...current, result.value]);
        else if (imageScope.current === imageKey)
          setAttachError(result.error.message);
      } finally {
        changeDraftImageLoading(imageKey, -1);
      }
    }
  };

  const commandToken = input.trim().split(/\s/, 1)[0] ?? "";
  const command =
    !gemini &&
    quoteBatch === undefined &&
    commandToken === `/${localCommand?.name}`
      ? localCommand
      : undefined;
  const queue =
    command === undefined &&
    queueing &&
    onQueue !== undefined &&
    !sendWhileBusy;
  /** 生成中の予約は独立ボタンを出さず、送信メニューに統合する（#854）。 */
  const queueInMenu = queue && busy;
  const showSendMenu =
    !gemini &&
    command === undefined &&
    (queueInMenu ||
      branchSend !== undefined ||
      (queue && onSendNow !== undefined));
  const hasContent =
    !pending &&
    !sendBlocked &&
    !submitting &&
    !runningCommand &&
    loading === 0 &&
    (quoteBatch === undefined
      ? input.trim() !== "" || images.length > 0
      : quoteBatchReady(quoteBatch.pairs));
  const canSend = gemini
    ? !busy &&
      !pending &&
      !sendBlocked &&
      !openingGemini &&
      images.length === 0 &&
      loading === 0 &&
      input.trim() !== ""
    : hasContent && (command !== undefined || !busy || queue || sendWhileBusy);

  const clear = () => {
    // 送ったあとすぐに画面を移ると state の変更が保存に届かないので、ここで消す
    if (quoteBatch === undefined) {
      if (draftKey !== undefined) clearDraft(draftKey);
    }
    clearDraftImages(imageKey);
    // 非同期送信中に表示している質問先が変わっても、送った先だけを消す。
    if (imageScope.current !== imageKey) return;
    if (quoteBatch === undefined) {
      setInput("");
      setCursor(0);
    }
    setSlashDismissed(false);
    setSlashActiveIndex(0);
    setAttachError(undefined);
    setBranchNotice(undefined);
    setExpanded(false);
  };

  const discard = () => {
    if (pending || submitting || loading > 0) return;
    if (draftKey !== undefined) clearDraft(draftKey);
    clearDraftImages(imageKey);
    quoteBatch?.onClear();
    onDiscardDraft?.();
    setInput("");
    setCursor(0);
    setConfirmDiscard(false);
    setTextWarning(false);
    clear();
  };

  const sendAndClear = async (action: () => undefined | Promise<boolean>) => {
    if (sendingRef.current) return;
    sendingRef.current = true;
    setSubmitting(true);
    try {
      const sent = action();
      if (sent !== undefined && !(await sent)) return;
      clear();
    } catch (error) {
      setCommandNotice({
        message:
          error instanceof Error
            ? error.message
            : "送信できませんでした。下書きは残っています。",
        error: true,
      });
    } finally {
      sendingRef.current = false;
      setSubmitting(false);
    }
  };

  const [preview, setPreview] = useState(false);
  const openGemini = async (content: string) => {
    setPreview(false);
    if (openingGeminiRef.current) return;
    openingGeminiRef.current = true;
    setOpeningGemini(true);
    setGeminiNotice(undefined);
    let tab: Window | null = null;
    let copied = false;
    let opened = false;
    try {
      // コピーと新しいタブの確保は両方ともクリック・キー入力の処理中に始める。
      const copy = navigator.clipboard.writeText(content).then(
        () => true,
        () => false,
      );
      tab = window.open("about:blank", "_blank");
      if (tab !== null) tab.opener = null;
      copied = await copy;
      if (!copied || !onGemini || !geminiApi) throw new Error();
      const local = ["localhost", "127.0.0.1", "[::1]"].includes(
        location.hostname,
      );
      const key =
        local && navigator.platform.startsWith("Mac")
          ? await geminiApi.chat.openGeminiTab().catch(() => null)
          : null;
      if (key) tab?.close();
      else {
        if (!tab || tab.closed) throw new Error();
        tab.location.replace(GEMINI_HOME);
      }
      opened = true;
      await onGemini({ question: input, content, key });
      if (draftKey !== undefined) clearDraft(draftKey);
      setInput("");
      setCursor(0);
      setExpanded(false);
      setGeminiNotice({
        message:
          "質問をコピーしました。Gemini の入力欄に貼り付けて送信してください。",
        error: false,
      });
    } catch {
      if (!opened) tab?.close();
      setGeminiNotice({
        message: opened
          ? "Gemini を開きましたが、質問を保存できませんでした。"
          : copied
            ? "質問はコピーしました。ブラウザで新しいタブを開けるようにして、もう一度お試しください。"
            : "質問をコピーできませんでした。ブラウザのクリップボードの許可を確認して、もう一度お試しください。",
        error: true,
      });
    } finally {
      setOpeningGemini(false);
      openingGeminiRef.current = false;
    }
  };
  const submit = async () => {
    if (!canSend || commandInFlight.current) return;
    if (gemini) {
      if (geminiContext?.history) setPreview(true);
      else await openGemini(input);
      return;
    }
    if (command !== undefined) {
      if (images.length > 0) {
        setCommandNotice({
          message: "コマンドを実行するには画像の添付を外してください。",
          error: true,
        });
        return;
      }
      commandInFlight.current = true;
      setRunningCommand(true);
      setCommandNotice(undefined);
      try {
        const message = await command.run(
          input.trim().slice(commandToken.length).trim(),
        );
        clear();
        setCommandNotice({ message, error: false });
      } catch (error) {
        setCommandNotice({
          message:
            error instanceof Error
              ? error.message
              : "コマンドを実行できませんでした。",
          error: true,
        });
      } finally {
        commandInFlight.current = false;
        setRunningCommand(false);
      }
      return;
    }
    setCommandNotice(undefined);
    await sendAndClear(() =>
      queue && onQueue !== undefined
        ? onQueue(input.trim(), images)
        : onSubmit(input.trim(), images),
    );
  };

  /** 予約にせず、すぐに送る（#444）。 */
  const submitNow = async () => {
    if (!queue || onSendNow === undefined || !hasContent) return;
    await sendAndClear(() => onSendNow(input.trim(), images));
  };

  /** 現在地を維持して、分岐に送る。送れなければ、通常の送信や予約にはせずに理由を出す。 */
  const submitToBranch = async () => {
    if (command !== undefined) return submit();
    if (branchSend === undefined) return;
    if (branchSend.blocker !== undefined) {
      setBranchNotice(branchSend.blocker);
      return;
    }
    if (!hasContent) {
      setBranchNotice("送るメッセージを入力してください。");
      return;
    }
    await sendAndClear(() => branchSend.onSubmit(input.trim(), images));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // IME 変換中は補完の確定も送信もしない（#404）
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (slashOpen) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setSlashDismissed(true);
        return;
      }
      // 取得中の / 入力を Enter で誤送信せず、候補が届くまで入力を保持する。
      // Esc やコマンドの後の空白で通常入力に戻れる。
      if (slashLoading) {
        if (
          event.key === "ArrowDown" ||
          event.key === "ArrowUp" ||
          event.key === "Tab" ||
          (event.key === "Enter" &&
            !event.shiftKey &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.altKey)
        ) {
          event.preventDefault();
          return;
        }
      }
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setSlashActiveIndex((i) => (i + 1) % slashCandidates.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setSlashActiveIndex(
          (i) => (i - 1 + slashCandidates.length) % slashCandidates.length,
        );
        return;
      }
      if (
        event.key === "Tab" ||
        (event.key === "Enter" &&
          !event.shiftKey &&
          !event.metaKey &&
          !event.ctrlKey &&
          !event.altKey)
      ) {
        const selected = slashCandidates[safeActiveIndex];
        if (selected !== undefined) {
          event.preventDefault();
          selectSlashCommand(selected);
          return;
        }
      }
    }
    if (event.key !== "Enter") return;
    // ⌘ / Ctrl を押した Enter は、通常の送信・予約にしない（誤送信を防ぐ）
    if (event.metaKey || event.ctrlKey) {
      event.preventDefault();
      if (!gemini && branchSend !== undefined && hasShortcutModifier(event)) {
        void submitToBranch();
      }
      return;
    }
    if (!event.shiftKey) {
      event.preventDefault();
      void submit();
    }
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = [...event.clipboardData.files];
    if (files.length === 0) return;
    // 画像だけのクリップボード（スクリーンショットなど）では、ファイル名などの文字を貼らない
    if (event.clipboardData.getData("text/plain") === "") {
      event.preventDefault();
    }
    void addFiles(files);
  };

  const onDrop = (event: DragEvent) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    setDragging(false);
    void addFiles([...event.dataTransfer.files]);
  };

  return (
    <section
      aria-label="入力欄"
      hidden={hidden}
      className={cn(
        "relative mx-auto flex max-w-3xl flex-col gap-2 rounded-2xl border bg-background p-2 shadow-sm transition-colors focus-within:border-ring/60",
        dragging && "outline-2 outline-ring outline-dashed outline-offset-4",
      )}
      onDragOver={(event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
    >
      {preview && gemini && geminiContext && (
        <GeminiDialog
          key={geminiContext.history}
          context={geminiContext}
          question={input}
          onClose={() => setPreview(false)}
          onCopy={openGemini}
        />
      )}
      {slashOpen && (
        <div
          id={slashListboxId}
          role="listbox"
          aria-label="スラッシュコマンドの候補"
          aria-busy={slashLoading}
          className={cn(
            "absolute right-0 left-0 z-30 max-h-60 overflow-y-auto rounded-xl border bg-popover p-1 text-popover-foreground shadow-md",
            slashMenuPlacement === "below"
              ? "top-full mt-1.5"
              : "bottom-full mb-1.5",
          )}
        >
          {slashLoading && (
            <p className="px-2.5 py-1.5 text-muted-foreground text-sm">
              コマンド候補を読み込み中…
            </p>
          )}
          {slashCandidates.map((command, index) => {
            const active = index === safeActiveIndex;
            return (
              <button
                key={command.name}
                ref={(el) => {
                  slashOptionRefs.current[index] = el;
                }}
                id={`${slashListboxId}-${index}`}
                type="button"
                role="option"
                aria-selected={active}
                className={cn(
                  "flex w-full items-baseline gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors",
                  active
                    ? "bg-accent text-accent-foreground"
                    : "hover:bg-accent/60",
                )}
                onMouseDown={(event) => {
                  // クリックしても textarea のフォーカスを外さずに補完する
                  event.preventDefault();
                }}
                onMouseEnter={() => setSlashActiveIndex(index)}
                onClick={() => selectSlashCommand(command)}
              >
                <span className="shrink-0 font-medium font-mono">
                  /{command.name}
                </span>
                {command.argumentHint !== undefined &&
                  command.argumentHint !== "" && (
                    <span className="shrink-0 font-mono text-muted-foreground text-xs">
                      {command.argumentHint}
                    </span>
                  )}
                {command.description !== "" && (
                  <span className="min-w-0 flex-1 truncate text-muted-foreground text-xs">
                    {command.description}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
      {(images.length > 0 || loading > 0) && (
        <ul
          aria-label="添付する画像"
          className="flex flex-wrap gap-2 px-1 pt-1"
        >
          {images.map((image) => (
            <li key={image.id} className="relative">
              <ImagePreview
                image={image}
                thumbnailClassName="size-16 object-cover"
              />
              <button
                type="button"
                aria-label={`画像を削除（${image.filename}）`}
                disabled={pending || submitting || openingGemini}
                className="absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full bg-foreground text-background shadow"
                onClick={() =>
                  setImages((current) =>
                    current.filter((i) => i.id !== image.id),
                  )
                }
              >
                <X className="size-3" />
              </button>
            </li>
          ))}
          {loading > 0 && (
            <li className="flex size-16 items-center justify-center rounded-md border text-muted-foreground text-xs">
              読み込み中
            </li>
          )}
        </ul>
      )}
      {gemini && images.length > 0 && (
        <p role="status" className="px-1 text-xs text-muted-foreground">
          Gemini では添付画像を送れません。画像を削除するか、別の AI
          を選んでください。
        </p>
      )}
      {(!persisted || textWarning) && (
        <p role="status" className="px-1 text-xs text-muted-foreground">
          保存領域の制限により、この下書きはメモリに保持しています。画面を移っても残りますが、再読み込みやブラウザ終了で失われます。
        </p>
      )}
      {confirmDiscard && (
        <div
          role="alertdialog"
          aria-label="書きかけの質問を破棄しますか"
          className="flex flex-wrap items-center justify-end gap-2 text-sm"
        >
          <span>この下書きと添付・引用を破棄しますか？</span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setConfirmDiscard(false)}
          >
            書き続ける
          </Button>
          <Button variant="destructive" size="sm" onClick={discard}>
            破棄する
          </Button>
        </div>
      )}
      {attachError !== undefined && (
        <p className="px-1 text-destructive text-sm" role="alert">
          {attachError}
        </p>
      )}
      {branchNotice !== undefined && (
        <p className="px-1 text-muted-foreground text-sm" role="status">
          現在地を維持して送信できません: {branchNotice}
        </p>
      )}
      {/* キー操作の説明。プレースホルダーは狭い画面でも 1 行に収まるよう短くし、説明はここに置く（#260） */}
      <span id={hintId} className="sr-only">
        {queue
          ? "Enter で予約、Shift+Enter で改行。今の回答が終わったあとに順に送ります。"
          : "Enter で送信、Shift+Enter で改行。"}
        {branchSend === undefined
          ? ""
          : `${BRANCH_SEND_SHORTCUT} で現在地を維持して送信。`}
        画像は貼り付け・ドロップ・添付ボタンで追加できます。
      </span>
      {quoteBatch !== undefined ? (
        <fieldset
          className="flex min-h-0 flex-col gap-1.5"
          aria-label="引用と質問"
        >
          <div className="flex items-center justify-between px-1 text-xs text-muted-foreground">
            <span>引用と質問 {quoteBatch.pairs.length} 件</span>
            {quoteBatch.pairs.length > 1 && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 text-xs"
                disabled={pending || submitting}
                onClick={quoteBatch.onClear}
              >
                すべて外す
              </Button>
            )}
          </div>
          <ol className="max-h-[35dvh] space-y-2 overflow-y-auto pr-1">
            {quoteBatch.pairs.map((pair, index) => (
              <li
                key={pair.id}
                className="rounded-md border bg-muted/30 px-2 py-1.5"
              >
                <div className="flex min-w-0 items-start gap-1">
                  {quoteBatch.pairs.length === 1 ? (
                    <blockquote className="min-w-0 flex-1 max-h-40 overflow-auto whitespace-pre-wrap break-words border-l-2 pl-2 text-xs">
                      {pair.quote.text}
                    </blockquote>
                  ) : (
                    <details className="min-w-0 flex-1">
                      <summary
                        className="cursor-pointer truncate text-xs text-muted-foreground"
                        title={pair.quote.text}
                      >
                        {index + 1}. {pair.quote.text.replace(/\s+/g, " ")}
                      </summary>
                      <blockquote className="max-h-40 overflow-auto whitespace-pre-wrap break-words border-l-2 pl-2 text-xs">
                        {pair.quote.text}
                      </blockquote>
                    </details>
                  )}
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="size-6 shrink-0"
                    disabled={pending || submitting}
                    aria-label={
                      quoteBatch.pairs.length === 1
                        ? "引用を外す"
                        : `引用 ${index + 1} を外す`
                    }
                    onClick={() => quoteBatch.onRemove(pair.id)}
                  >
                    <X aria-hidden className="size-3.5" />
                  </Button>
                </div>
                <textarea
                  data-quote-question-id={pair.id}
                  ref={(el) => {
                    if (el === null) pairInputs.current.delete(pair.id);
                    else pairInputs.current.set(pair.id, el);
                  }}
                  aria-label={
                    quoteBatch.pairs.length === 1
                      ? messageLabel
                      : `質問 ${index + 1}`
                  }
                  aria-describedby={hintId}
                  aria-autocomplete={
                    singlePair !== undefined &&
                    (slashCommandsLoading || commands.length > 0)
                      ? "list"
                      : undefined
                  }
                  aria-busy={singlePair !== undefined && slashCommandsLoading}
                  aria-controls={
                    singlePair !== undefined && slashOpen
                      ? slashListboxId
                      : undefined
                  }
                  aria-activedescendant={
                    singlePair !== undefined &&
                    slashOpen &&
                    slashCandidates.length > 0
                      ? `${slashListboxId}-${safeActiveIndex}`
                      : undefined
                  }
                  placeholder={
                    singlePair !== undefined
                      ? queue
                        ? "メッセージを予約"
                        : "メッセージを入力"
                      : `質問 ${index + 1} を入力`
                  }
                  rows={1}
                  className="min-h-9 w-full field-sizing-content max-h-32 resize-none rounded-md bg-transparent px-1.5 py-1 outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  value={pair.question}
                  readOnly={pending || submitting}
                  onChange={(event) => {
                    quoteBatch.onEdit(pair.id, event.target.value);
                    setPairCursor(
                      event.target.selectionStart ?? event.target.value.length,
                    );
                    setSlashDismissed(false);
                    setBranchNotice(undefined);
                    setCommandNotice(undefined);
                  }}
                  onSelect={(event) =>
                    setPairCursor(
                      event.currentTarget.selectionStart ??
                        pair.question.length,
                    )
                  }
                  onClick={(event) =>
                    setPairCursor(
                      event.currentTarget.selectionStart ??
                        pair.question.length,
                    )
                  }
                  onKeyUp={(event) =>
                    setPairCursor(
                      event.currentTarget.selectionStart ??
                        pair.question.length,
                    )
                  }
                  onKeyDown={onKeyDown}
                  onPaste={onPaste}
                />
              </li>
            ))}
          </ol>
          {!quoteBatchReady(quoteBatch.pairs) && (
            <p role="status" className="px-1 text-xs text-muted-foreground">
              すべての引用に質問を入力してから送信してください。
            </p>
          )}
          {quoteBatch.error !== undefined && (
            <p role="alert" className="px-1 text-xs text-destructive">
              {quoteBatch.error}
            </p>
          )}
        </fieldset>
      ) : (
        <>
          {source && (
            <div className="flex items-center gap-2 px-2 text-xs">
              <span className="truncate">{source.split("\n")[0]}</span>
              <button
                type="button"
                className="shrink-0 text-primary"
                disabled={
                  pending || submitting || runningCommand || openingGemini
                }
                onClick={() => {
                  appendDraft(source + "\n\n");
                  panelSource.clear();
                  textarea.current?.focus();
                }}
              >
                引用を追加
              </button>
              <button
                type="button"
                className="shrink-0"
                onClick={panelSource.clear}
              >
                破棄
              </button>
            </div>
          )}
          <textarea
            ref={textarea}
            className={cn(
              "min-h-10 w-full resize-none bg-transparent px-2 py-1.5 outline-none",
              // ふだんは書いた分だけ広がり、画面の 4 割で止める。広げたときは画面の 6 割に固定する（#518）
              expanded
                ? "h-[60dvh] max-h-none"
                : "field-sizing-content max-h-[40dvh]",
            )}
            placeholder={queue ? "メッセージを予約" : "メッセージを入力"}
            aria-label={messageLabel}
            aria-describedby={hintId}
            aria-autocomplete={
              !gemini && (slashCommandsLoading || commands.length > 0)
                ? "list"
                : undefined
            }
            aria-busy={!gemini && slashCommandsLoading}
            aria-controls={slashOpen ? slashListboxId : undefined}
            aria-activedescendant={
              slashOpen && slashCandidates.length > 0
                ? `${slashListboxId}-${safeActiveIndex}`
                : undefined
            }
            rows={1}
            value={input}
            // 送信処理中の古い入力欄に追記して消えることを防ぐ。
            readOnly={pending || submitting || runningCommand || openingGemini}
            onChange={(event) => {
              setInput(event.target.value);
              setCursor(
                event.target.selectionStart ?? event.target.value.length,
              );
              setSlashDismissed(false);
              setBranchNotice(undefined);
              setCommandNotice(undefined);
              setGeminiNotice(undefined);
            }}
            onSelect={(event) => {
              setCursor(event.currentTarget.selectionStart ?? input.length);
            }}
            onClick={(event) => {
              setCursor(event.currentTarget.selectionStart ?? input.length);
            }}
            onKeyUp={(event) => {
              setCursor(event.currentTarget.selectionStart ?? input.length);
            }}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
          />
        </>
      )}
      {commandNotice !== undefined && (
        <p
          role={commandNotice.error ? "alert" : "status"}
          className={cn(
            "break-all px-2 text-xs",
            commandNotice.error ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {commandNotice.message}
        </p>
      )}
      {gemini && geminiNotice !== undefined && (
        <p
          role={geminiNotice.error ? "alert" : "status"}
          className={cn(
            "px-2 text-xs",
            geminiNotice.error ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {geminiNotice.message}
        </p>
      )}
      <div data-composer-toolbar className="flex flex-wrap items-center gap-1">
        <div className="flex min-w-0 flex-1 basis-56 items-start gap-1">
          <input
            ref={fileInput}
            type="file"
            accept={IMAGE_MEDIA_TYPES.join(",")}
            multiple
            hidden
            data-testid="image-input"
            onChange={(event) => {
              void addFiles([...(event.target.files ?? [])]);
              event.target.value = "";
            }}
          />
          <Button
            variant="ghost"
            size="icon"
            className="size-8 text-muted-foreground"
            aria-label="画像を添付"
            title="画像を添付（貼り付け・ドロップもできます）"
            disabled={
              gemini ||
              pending ||
              submitting ||
              (busy && !queue && !sendWhileBusy)
            }
            onClick={() => fileInput.current?.click()}
          >
            <ImagePlus />
          </Button>
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
            {toolbar}
          </div>
        </div>
        {/* 幅の狭いカラムでは、送信操作を独立した行に折り返す（#1022）。 */}
        <div className="ml-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-1">
          {quoteBatch === undefined && (
            <Button
              variant="ghost"
              size="icon"
              className="size-8 text-muted-foreground"
              aria-label={expanded ? "入力欄を戻す" : "入力欄を広げる"}
              aria-pressed={expanded}
              title={
                expanded
                  ? "入力欄を元の大きさに戻す"
                  : "長文を書くために入力欄を広げる（送ると元に戻ります）"
              }
              onClick={() => {
                setExpanded((prev) => !prev);
                textarea.current?.focus();
              }}
            >
              {expanded ? <Minimize2 /> : <Maximize2 />}
            </Button>
          )}
          {hasDraft && !confirmDiscard && (
            <Button
              variant="ghost"
              size="icon"
              className="size-8 text-muted-foreground"
              aria-label="下書きを破棄"
              title="この下書きを破棄する"
              disabled={pending || submitting || loading > 0}
              onClick={() => setConfirmDiscard(true)}
            >
              <Trash2 />
            </Button>
          )}
          {onCollapse !== undefined && (
            <Button
              variant="ghost"
              size="icon"
              className="size-8 text-muted-foreground"
              aria-label="入力欄を閉じる"
              title="入力欄を閉じる（下書きは残ります）"
              onClick={onCollapse}
            >
              <ChevronDown />
            </Button>
          )}
          {queue && !busy && (
            <Button
              size="icon"
              variant="default"
              className="size-8 rounded-full"
              aria-label="送信を予約"
              title="送信を予約（Enter。Shift+Enter で改行）。今の回答が終わったあとに順に送ります"
              onClick={submit}
              disabled={!canSend}
            >
              <ListPlus />
            </Button>
          )}
          {busy && (
            <Button
              size="icon"
              variant={sendWhileBusy ? "outline" : "default"}
              className="size-8 rounded-full"
              aria-label="停止"
              onClick={onStop}
            >
              <Square className="fill-current" />
            </Button>
          )}
          {gemini ? (
            <Button
              size="sm"
              className="shrink-0 rounded-full"
              onClick={submit}
              disabled={!canSend}
            >
              Gemini で開く
            </Button>
          ) : (busy && !sendWhileBusy && command === undefined) ||
            queue ? null : (
            <Button
              size="icon"
              className="size-8 rounded-full"
              aria-label={command === undefined ? "送信" : "コマンドを実行"}
              title={
                command === undefined
                  ? "送信（Enter。Shift+Enter で改行）"
                  : "コマンドを実行"
              }
              onClick={submit}
              disabled={!canSend}
            >
              <ArrowUp />
            </Button>
          )}
          {showSendMenu && (
            <DropdownMenu
              label="送信のメニュー"
              icon={<ChevronUp />}
              triggerClassName="size-8 text-muted-foreground"
              placement="above"
              items={[
                ...(queueInMenu
                  ? [
                      {
                        label: "送信を予約",
                        badge: "既定",
                        emphasis: true,
                        icon: <ListPlus />,
                        shortcut: "Enter",
                        disabled: !canSend,
                        title: canSend
                          ? "既定の操作（Enter。Shift+Enter で改行）。今の回答が終わったあとに順に送ります"
                          : "送るメッセージを入力してください",
                        onSelect: () => {
                          void submit();
                          textarea.current?.focus();
                        },
                      },
                    ]
                  : []),
                ...(queue && onSendNow !== undefined
                  ? [
                      {
                        label: busy
                          ? "今の回答を止めてすぐに送る"
                          : "予約より先にすぐに送る",
                        icon: <Zap />,
                        disabled: !hasContent,
                        title: hasContent
                          ? busy
                            ? "今の回答を止めて、このメッセージを先に送ります。ほかの予約は、その回答のあとに順に送ります"
                            : "予約より先に、このメッセージをすぐに送ります"
                          : "送るメッセージを入力してください",
                        onSelect: () => {
                          submitNow();
                          textarea.current?.focus();
                        },
                      },
                    ]
                  : []),
                ...(branchSend === undefined
                  ? []
                  : [
                      {
                        label: "現在地を維持して送信",
                        icon: <GitBranch />,
                        shortcut: BRANCH_SEND_SHORTCUT,
                        disabled:
                          branchSend.blocker !== undefined || !hasContent,
                        title:
                          branchSend.blocker ??
                          (hasContent
                            ? "今の現在地から分岐した新しい会話に送り、回答をサイドチャットに出します。メインの会話と現在地はそのまま"
                            : "送るメッセージを入力してください"),
                        onSelect: () => {
                          void submitToBranch();
                          textarea.current?.focus();
                        },
                      },
                    ]),
              ]}
            />
          )}
        </div>
      </div>
    </section>
  );
};
