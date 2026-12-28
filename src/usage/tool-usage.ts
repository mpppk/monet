export type ToolUsageRecord = {
  chatId: string;
  origin: "task" | "routine" | "unassigned";
  tool: string | null;
  output: string | null;
};

type Counts = { calls: number; loads: number; chats: Set<string> };

/** 呼び出しのない回答も分母に含める。ToolSearch で候補に出ただけのツールを使用扱いにしない。 */
export function summarizeToolUsage(records: Iterable<ToolUsageRecord>) {
  const groups = new Map<
    ToolUsageRecord["origin"],
    { chats: Set<string>; tools: Map<string, Counts>; unknown: number }
  >();
  for (const { chatId, origin, tool, output } of records) {
    let group = groups.get(origin);
    if (!group) {
      group = { chats: new Set(), tools: new Map(), unknown: 0 };
      groups.set(origin, group);
    }
    group.chats.add(chatId);
    if (!tool) continue;
    const countsFor = (name: string) => {
      const existing = group.tools.get(name);
      if (existing) return existing;
      const counts = { calls: 0, loads: 0, chats: new Set<string>() };
      group.tools.set(name, counts);
      return counts;
    };
    const counts = countsFor(tool);
    counts.calls++;
    counts.chats.add(chatId);
    if (tool !== "ToolSearch" || !output) continue;
    const loaded = new Set<string>();
    for (const line of output.split("\n")) {
      const match = /^\[tool_reference(?:: ([\w.-]+))?\]$/.exec(line);
      if (match?.[1]) loaded.add(match[1]);
      else if (match) group.unknown++;
    }
    for (const name of loaded) countsFor(name).loads++;
  }
  return [...groups].map(([origin, group]) => ({
    origin,
    total: group.chats.size,
    unknown: group.unknown,
    tools: [...group.tools]
      .map(([name, counts]) => ({
        name,
        calls: counts.calls,
        loads: counts.loads,
        used: counts.chats.size,
      }))
      .sort(
        (a, b) =>
          b.used - a.used || b.calls - a.calls || a.name.localeCompare(b.name),
      ),
  }));
}
