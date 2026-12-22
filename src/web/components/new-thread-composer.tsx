import type { ModelInfo } from "@anthropic-ai/claude-agent-sdk";
import {
  type KeyboardEvent,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { withRememberedEffort } from "../../chat/chat-defaults.ts";
import { isFastModeAgent } from "../../chat/fast-mode.ts";
import type { AgentId } from "../../db/schema.ts";
import { AgentsContext } from "../lib/agents.ts";
import { ChatDefaultsContext } from "../lib/chat-defaults.ts";
import { clearDraft, taskDraftKey } from "../lib/composer-drafts.ts";
import { markComposing } from "../lib/composer-open.ts";
import { type ImageAttachment, imageFileParts } from "../lib/image.ts";
import { requestNotificationPermission } from "../lib/notify.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { useSlashCommands } from "../lib/slash-commands.ts";
import {
  AgentPicker,
  type AgentRunSettings,
  AgentUnavailableNotice,
  agentStatusOf,
  defaultAgentOf,
  firstSettingsOfAgent,
  hasAgentNotice,
  modelsOfAgent,
} from "./agent-picker.tsx";
import { Composer } from "./composer.tsx";
import { ModelPicker } from "./model-picker.tsx";
import { Button } from "./ui/button.tsx";

/**
 * タスクの概要ページで、新しいスレッドの最初の質問を書く入力欄（#371）。
 * 送るまで会話は作らない。送ると会話を作って生成を始め、onStarted に会話の id を渡す。
 * AI・モデル・effort の選び方は、スレッド画面の最初の送信と同じ。
 */
export const NewThreadComposer = ({
  api,
  taskId,
  models,
  onStarted,
  onClose,
}: {
  api: ApiClient;
  taskId: string;
  /** Claude Code のモデル一覧。 */
  models: ModelInfo[];
  /** 送信して生成を始めたとき。 */
  onStarted: (chatId: string) => void;
  /** 送らずに閉じる。 */
  onClose: () => void;
}) => {
  const agents = useContext(AgentsContext);
  const chatDefaults = useContext(ChatDefaultsContext);
  /** 利用者が選んだ AI。選ぶまでは既定の AI（#554。使えなければ Claude Code）を使う。 */
  const [pickedAgent, setAgent] = useState<AgentId>();
  const [gemini, setGemini] = useState(false);
  const agent =
    pickedAgent ?? defaultAgentOf(agents, chatDefaults.agentDefaults);
  const slashCommands = useSlashCommands(api, { agent, taskId });
  /**
   * 利用者が選んだモデルと effort・Fast モード。選ぶまでは既定の AI とモデル（#554）、
   * なければ最後に選んだもの（#164）を使う。
   */
  const [picked, setPicked] = useState<AgentRunSettings>();
  const settings =
    picked ??
    firstSettingsOfAgent(
      agents,
      agent,
      chatDefaults.defaults,
      models,
      chatDefaults.agentDefaults,
      chatDefaults.modelEfforts,
    );
  const [unavailableAgent, setUnavailableAgent] = useState<AgentId>();
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const [error, setError] = useState<string>();
  const [hasDraft, setHasDraft] = useState(false);
  /** 書きかけのまま閉じようとしたときの確認。 */
  const [confirmingClose, setConfirmingClose] = useState(false);
  const root = useRef<HTMLElement>(null);

  useEffect(() => {
    root.current?.querySelector<HTMLTextAreaElement>("textarea")?.focus();
  }, []);

  const chooseAgent = (next: AgentId) => {
    if (next === agent) return;
    const status = agentStatusOf(agents, next);
    if (status.state !== "ready") {
      setUnavailableAgent(next);
      return;
    }
    // 使えても、知らせておきたいこと（古い Codex CLI など。#533）があれば出す
    setUnavailableAgent(hasAgentNotice(status) ? next : undefined);
    setAgent(next);
    setPicked(undefined);
  };

  const requestClose = () => {
    if (sendingRef.current) return;
    if (hasDraft) {
      setConfirmingClose(true);
      return;
    }
    onClose();
  };

  const submit = async (text: string, images: ImageAttachment[]) => {
    if (sendingRef.current) return false;
    sendingRef.current = true;
    requestNotificationPermission();
    setSending(true);
    setError(undefined);
    setConfirmingClose(false);
    const chatId = crypto.randomUUID();
    try {
      await api.chats.start({
        taskId,
        chatId,
        agent,
        message: {
          id: crypto.randomUUID(),
          role: "user",
          parts: [
            ...imageFileParts(images),
            ...(text === "" ? [] : [{ type: "text" as const, text }]),
          ],
        },
        model: settings.model,
        effort: settings.effort,
        ...(isFastModeAgent(agent) ? { fastMode: settings.fastMode } : {}),
      });
    } catch (failure) {
      setError(
        `送信できませんでした: ${
          failure instanceof Error ? failure.message : String(failure)
        }`,
      );
      return false;
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
    // 移った先のスレッドでも、続けて書けるよう入力欄を開いておく（#272）
    markComposing(chatId);
    onStarted(chatId);
    return true;
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    if (confirmingClose) {
      setConfirmingClose(false);
      return;
    }
    requestClose();
  };

  return (
    // Esc で閉じる（中の入力欄・ボタンからのキー入力を受ける）
    <section
      ref={root}
      aria-label="新しいスレッドの最初の質問"
      // flex にすると入力欄（mx-auto）が中身の幅に縮むので、ブロックで並べる
      className="space-y-2"
      onKeyDown={onKeyDown}
    >
      {unavailableAgent !== undefined && (
        <AgentUnavailableNotice
          agent={unavailableAgent}
          status={agentStatusOf(agents, unavailableAgent)}
          onDismiss={() => setUnavailableAgent(undefined)}
        />
      )}
      <Composer
        busy={false}
        pending={sending}
        messageLabel="最初の質問"
        onDraftChange={setHasDraft}
        // 画面を移っても、タスクごとに書きかけを残す（#490）
        draftKey={taskDraftKey(taskId)}
        slashCommands={slashCommands.items}
        slashCommandsLoading={slashCommands.loading}
        geminiApi={api}
        onGemini={async (input) => {
          const chat = await api.chats.create({ taskId });
          await api.chat.recordGemini({ ...input, chatId: chat.id });
          markComposing(chat.id);
          onStarted(chat.id);
        }}
        gemini={gemini}
        slashMenuPlacement="below"
        toolbar={
          <>
            <AgentPicker
              agent={agent}
              agents={agents}
              disabled={sending}
              gemini={gemini}
              onGeminiChange={setGemini}
              onChange={chooseAgent}
            />
            {!gemini && (
              <ModelPicker
                models={modelsOfAgent(agents, agent, models)}
                model={settings.model}
                effort={settings.effort}
                showFastMode={agent === "codex"}
                claudeFastMode={agent === "claude-code"}
                fastMode={settings.fastMode}
                disabled={sending}
                onChange={(next, changed) => {
                  const updated: AgentRunSettings = {
                    model: next.model,
                    effort: next.effort,
                    fastMode: isFastModeAgent(agent)
                      ? (next.fastMode ?? settings.fastMode)
                      : false,
                  };
                  const resolved =
                    changed === "model"
                      ? withRememberedEffort(
                          updated,
                          agent,
                          modelsOfAgent(agents, agent, models),
                          chatDefaults.modelEfforts,
                        )
                      : updated;
                  setPicked(resolved);
                  if (changed === "effort")
                    chatDefaults.chooseEffort({
                      agent,
                      model: resolved.model,
                      effort: resolved.effort,
                    });
                  // #164 の Claude Code モデル選択を維持する。
                  if (agent === "claude-code" && changed !== "fastMode") {
                    chatDefaults.choose({
                      model: resolved.model,
                      effort: resolved.effort,
                    });
                  }
                }}
              />
            )}
          </>
        }
        onSubmit={submit}
      />
      {error !== undefined && (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}
      {confirmingClose ? (
        <div
          role="alertdialog"
          aria-label="書きかけの質問を破棄しますか"
          className="flex flex-wrap items-center justify-end gap-2 text-sm"
        >
          <span className="text-muted-foreground">
            書きかけの質問を破棄して閉じますか？
          </span>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setConfirmingClose(false);
              root.current
                ?.querySelector<HTMLTextAreaElement>("textarea")
                ?.focus();
            }}
          >
            書き続ける
          </Button>
          <Button
            size="sm"
            variant="destructive"
            onClick={() => {
              clearDraft(taskDraftKey(taskId));
              onClose();
            }}
          >
            破棄して閉じる
          </Button>
        </div>
      ) : (
        <div className="flex items-center justify-end gap-2">
          {sending && (
            <span role="status" className="text-muted-foreground text-sm">
              送信中…
            </span>
          )}
          <Button
            size="sm"
            variant="ghost"
            disabled={sending}
            onClick={requestClose}
          >
            キャンセル
          </Button>
        </div>
      )}
    </section>
  );
};
