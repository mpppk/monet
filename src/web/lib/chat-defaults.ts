import type { ModelInfo } from "@anthropic-ai/claude-agent-sdk";
import { createContext, useCallback, useEffect, useRef, useState } from "react";
import {
  type AgentDefaults,
  type ChatDefaults,
  type ModelEffort,
  rememberModelEffort,
  withRememberedEffort,
} from "../../chat/chat-defaults.ts";
import { isFastModeAgent } from "../../chat/fast-mode.ts";
import type { AgentId } from "../../db/schema.ts";
import type { AgentRunSettings } from "../components/agent-picker.tsx";
import type { ModelSelection } from "../components/model-picker.tsx";
import type { ApiClient } from "./orpc.ts";

export type ChatDefaultsState = {
  /** 最後に選んだモデルと effort（Claude Code）。undefined は読み込み中、null は未設定。 */
  defaults: ChatDefaults | null | undefined;
  /** 利用者がモデルか effort を選び直したときに呼ぶ。自動で選ばれた値では呼ばない。 */
  choose: (next: ChatDefaults) => void;
  /**
   * コマンドパレットで選んだ既定の AI とモデル（#554）。undefined は読み込み中、null は未設定
   * （未設定なら Claude Code と、最後に選んだモデルと effort を使う）。
   */
  agentDefaults: AgentDefaults | null | undefined;
  modelEfforts: readonly ModelEffort[];
  chooseEffort: (next: ModelEffort) => void;
  /** 既定の AI とモデルを変える（null で未設定に戻す）。保存できなければ例外にする（画面に理由を出す）。 */
  setAgentDefaults: (next: AgentDefaults | null) => Promise<void>;
};

/** メイン・初回タスク/ノート/分岐の入力欄で同じ選択の記憶を適用する。#1103 */
export const selectRunSettings = ({
  agent,
  current,
  next,
  changed,
  models,
  defaults,
}: {
  agent: AgentId;
  current: AgentRunSettings;
  next: ModelSelection;
  changed: "model" | "effort" | "fastMode";
  models: readonly ModelInfo[];
  defaults: Pick<ChatDefaultsState, "choose" | "chooseEffort" | "modelEfforts">;
}): AgentRunSettings => {
  const updated: AgentRunSettings = {
    model: next.model,
    effort: next.effort,
    fastMode: isFastModeAgent(agent)
      ? (next.fastMode ?? current.fastMode)
      : false,
  };
  const resolved =
    changed === "model"
      ? withRememberedEffort(updated, agent, models, defaults.modelEfforts)
      : updated;
  if (changed === "effort")
    defaults.chooseEffort({
      agent,
      model: resolved.model,
      effort: resolved.effort,
    });
  // Claudeの最後の明示選択を記憶する。Fastは会話ごとの設定のみ。
  if (agent === "claude-code" && changed !== "fastMode")
    defaults.choose({ model: resolved.model, effort: resolved.effort });
  return resolved;
};

/** 新規スレッドの初期値（#164・#554）。 */
export const ChatDefaultsContext = createContext<ChatDefaultsState>({
  defaults: null,
  choose: () => {},
  agentDefaults: null,
  modelEfforts: [],
  chooseEffort: () => {},
  setAgentDefaults: async () => {},
});

/** 新規スレッドの初期値を読み込み、選び直したら保存する。 */
export const useChatDefaultsState = (api: ApiClient): ChatDefaultsState => {
  const [defaults, setDefaults] = useState<ChatDefaults | null>();
  const [agentDefaults, setAgentDefaultsState] =
    useState<AgentDefaults | null>();
  const [modelEfforts, setModelEfforts] = useState<ModelEffort[]>([]);
  const effortWrites = useRef(Promise.resolve());
  const defaultWrites = useRef(Promise.resolve());
  const chooseEffort = useCallback(
    (next: ModelEffort) => {
      setModelEfforts((current) => rememberModelEffort(current, next));
      // 同一タブで素早く選び直したとき、最後の選択が最後に保存される。
      effortWrites.current = effortWrites.current
        .then(() => api.preferences.setModelEffort(next))
        .catch(() => {});
    },
    [api],
  );
  useEffect(() => {
    let active = true;
    api.preferences.chatDefaults().then(
      (loaded) => {
        // 読み込む前に選んでいたら、そちらを優先する
        if (active) setDefaults((current) => current ?? loaded);
      },
      () => {
        if (active) setDefaults((current) => current ?? null);
      },
    );
    api.preferences.agentDefaults().then(
      (loaded) => {
        if (active) setAgentDefaultsState((current) => current ?? loaded);
      },
      () => {
        if (active) setAgentDefaultsState((current) => current ?? null);
      },
    );
    api.preferences.modelEfforts().then(
      (loaded) => {
        if (active)
          setModelEfforts((current) =>
            current.reduce(rememberModelEffort, loaded),
          );
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, [api]);
  const choose = useCallback(
    (next: ChatDefaults) => {
      setDefaults(next);
      // 保存できなくても、この画面の中では選んだ値を使う
      defaultWrites.current = defaultWrites.current
        .then(() => api.preferences.setChatDefaults(next))
        .catch(() => {});
    },
    [api],
  );
  const setAgentDefaults = useCallback(
    async (next: AgentDefaults | null) => {
      if (next === null) await api.preferences.clearAgentDefaults();
      else await api.preferences.setAgentDefaults(next);
      setAgentDefaultsState(next);
    },
    [api],
  );
  return {
    defaults,
    choose,
    agentDefaults,
    setAgentDefaults,
    modelEfforts,
    chooseEffort,
  };
};
