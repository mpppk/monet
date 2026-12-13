import { describe, expect, test } from "bun:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { Result } from "@praha/byethrow";
import { createEnvironmentRepository } from "../../src/db/environment-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import { createTagRepository } from "../../src/db/tag-repository.ts";
import { createTaskRepository } from "../../src/db/task-repository.ts";
import { createWikiRepository } from "../../src/db/wiki-repository.ts";
import {
  createDesktopMcpServer,
  DESKTOP_TOOL_INSTRUCTIONS,
  runDesktopMcpServer,
} from "../../src/mcp/desktop-server.ts";
import { MAX_BATCH_TASKS } from "../../src/mcp/desktop-tools.ts";
import {
  loadMonetSkills,
  MONET_SKILL_FILES,
  MonetSkillsLoadError,
} from "../../src/mcp/skills.ts";

const unwrap = <T>(result: Result.Result<T, unknown>): T => {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
};

const connect = async (withSkills: boolean) => {
  const { db } = unwrap(openDatabase(":memory:"));
  const skills = withSkills ? unwrap(await loadMonetSkills()) : undefined;
  const server = createDesktopMcpServer({
    tasks: createTaskRepository(db),
    environments: createEnvironmentRepository(db),
    wiki: createWikiRepository(db),
    tags: createTagRepository(db),
    skills,
  });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(clientTransport);
  return { client, skills: new SkillsClient(client) };
};

describe("Skills over MCP で monet のスキルを配る", () => {
  test("同梱のスキルを skill://monet/<名前>/SKILL.md で一覧できる", async () => {
    const { skills } = await connect(true);
    expect(skills.supported).toBe(true);
    const listing = await skills.list();
    expect(listing.invalid).toEqual([]);
    expect(
      listing.skills.map((s) => [s.uri, s.frontmatter.name]).sort(),
    ).toEqual([
      ["skill://monet/db/SKILL.md", "db"],
      ["skill://monet/tasks/SKILL.md", "tasks"],
      ["skill://monet/wiki/SKILL.md", "wiki"],
    ]);
    for (const skill of listing.skills) {
      expect(skill.frontmatter.description.length).toBeGreaterThan(0);
    }
  });

  test("SKILL.md を読むと、公開した digest と一致する本文が返る", async () => {
    const { skills } = await connect(true);
    const { skill } = await skills.get("skill://monet/tasks/SKILL.md");
    const file = await skills.read(skill);
    expect(file.verified).toBe(true);
    expect(file.body).toContain("list_tasks");
    expect(file.text).toBe(MONET_SKILL_FILES["tasks/SKILL.md"]);
  });

  test("スキルの一括の件数は、ツールの上限と同じ", () => {
    expect(MONET_SKILL_FILES["tasks/SKILL.md"]).toContain(
      `${MAX_BATCH_TASKS} 件ずつまとめる`,
    );
  });

  test("サーバの説明から、スキルの URI を辿れる", () => {
    expect(DESKTOP_TOOL_INSTRUCTIONS).toContain("skill://monet/tasks/SKILL.md");
    expect(DESKTOP_TOOL_INSTRUCTIONS).toContain("skill://monet/wiki/SKILL.md");
    expect(DESKTOP_TOOL_INSTRUCTIONS).toContain("skill://monet/db/SKILL.md");
  });

  test("スキルを渡さなければ、拡張は宣言せずツールだけを公開する", async () => {
    const { client, skills } = await connect(false);
    expect(skills.supported).toBe(false);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toContain("list_tasks");
  });

  test("`monet mcp` の入口は、2026-07-28（server/discover）でスキルを配る", async () => {
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    const running = runDesktopMcpServer({
      dbPath: ":memory:",
      transport: serverTransport,
    });
    const client = new Client(
      { name: "test", version: "1.0.0" },
      { versionNegotiation: { mode: { pin: "2026-07-28" } } },
    );
    await client.connect(clientTransport);
    try {
      expect(client.getNegotiatedProtocolVersion()).toBe("2026-07-28");
      const skills = new SkillsClient(client);
      expect(skills.supported).toBe(true);
      const listing = await skills.list();
      expect(listing.skills.map((s) => s.frontmatter.name).sort()).toEqual([
        "db",
        "tasks",
        "wiki",
      ]);
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toContain("list_tasks");
    } finally {
      await client.close();
    }
    expect(Result.isSuccess(await running)).toBe(true);
  });

  test("`monet mcp` の入口は、2025 年の版（initialize）のクライアントにも答える", async () => {
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    const running = runDesktopMcpServer({
      dbPath: ":memory:",
      transport: serverTransport,
    });
    const client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(clientTransport);
    try {
      expect(client.getProtocolEra()).toBe("legacy");
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toContain("list_tasks");
      expect(new SkillsClient(client).supported).toBe(true);
    } finally {
      await client.close();
    }
    expect(Result.isSuccess(await running)).toBe(true);
  });

  test("SKILL.md の書式が誤っていたら、カタログを作らずにエラーを返す", async () => {
    const result = await loadMonetSkills({
      "broken/SKILL.md": "frontmatter のない本文",
    });
    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) {
      expect(result.error).toBeInstanceOf(MonetSkillsLoadError);
    }
  });
});
