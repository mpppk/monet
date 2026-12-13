import { useContext, useEffect, useState } from "react";
import type { ClaudeStatus } from "../../claude/status.ts";
import {
  AUTO_MODELS,
  type RecommendationModel,
} from "../../task/recommendation-model.ts";
import { AgentsContext } from "../lib/agents.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { AgentPicker, modelsOfAgent } from "./agent-picker.tsx";
import { HelpTooltip } from "./ui/help-tooltip.tsx";

export const RecommendationModelSettings = ({
  api,
  claude,
}: {
  api: ApiClient;
  claude: ClaudeStatus | undefined;
}) => {
  const agents = useContext(AgentsContext);
  const [saved, setSaved] = useState<RecommendationModel>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    let active = true;
    api.preferences
      .recommendationModel()
      .then((value) => {
        if (active) setSaved(value);
      })
      .catch(() => {
        if (active) setError("モデル設定を読み込めませんでした。");
      });
    return () => {
      active = false;
    };
  }, [api]);
  const save = async (value: RecommendationModel) => {
    setSaving(true);
    setError(undefined);
    try {
      await api.preferences.setRecommendationModel(value);
      setSaved(value);
      window.dispatchEvent(new Event("monet-recommendation-model"));
    } catch {
      setError("モデル設定を保存できませんでした。");
    } finally {
      setSaving(false);
    }
  };
  const options = [
    ...AUTO_MODELS,
    ...(saved
      ? modelsOfAgent(
          agents,
          saved.agent,
          claude?.state === "ready" ? claude.models : [],
        )
      : []),
  ];
  return (
    <section aria-label="推奨アクションの生成" className="grid gap-2 text-sm">
      <h3 className="flex items-center gap-1 font-medium">
        推奨アクションの生成に使う AI とモデル
        <HelpTooltip label="推奨アクションの生成">
          タスクとスレッドで次の提案から使います。Auto の Light・Mid・High
          は、Claude Code と GitHub Copilot では Haiku・Sonnet・Opus、Codex では
          Luna・Terra・Sol の各最新版を選びます。アクション実行時の AI
          は変わりません。
        </HelpTooltip>
      </h3>
      {saved && (
        <div className="flex flex-wrap items-center gap-2 [&_label_select]:max-w-60">
          <AgentPicker
            agents={agents}
            agent={saved.agent}
            disabled={saving}
            onChange={(agent) => void save({ agent, model: "auto-light" })}
          />
          <select
            aria-label="推奨アクションの生成モデル"
            className="h-8 min-w-0 rounded-md border bg-background px-2"
            value={saved.model}
            disabled={saving}
            onChange={(e) => void save({ ...saved, model: e.target.value })}
          >
            {!options.some((o) => o.value === saved.model) && (
              <option value={saved.model}>{saved.model}（利用不可）</option>
            )}
            {options.map((m) => (
              <option key={m.value} value={m.value}>
                {m.displayName}
              </option>
            ))}
          </select>
        </div>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </section>
  );
};
