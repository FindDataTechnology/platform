import test from "node:test";
import assert from "node:assert/strict";
import {
  buildInfraMarkdown,
  buildInfraOverview,
  buildMcpLayer,
  buildPacksLayer,
  buildRbacLayer,
  buildSkillsLayer,
  normalizeInstalledPacks,
} from "./infra-routes.js";

const viewer = { email: "owner@local", groups: [] };

const packsRaw = [
  {
    packId: "steward",
    name: "主理人团队",
    version: 1,
    manifest: {
      name: "主理人团队",
      description: "值守",
      mcpServers: [
        { registryName: "fd-memory", allowTools: ["memory_query", "memory_read_page"] },
        { registryName: "fd-knowledge", allowTools: ["search_knowledge"] },
      ],
      skills: [{ name: "steward-duty", description: "值守 runbook" }],
      agents: [{ name: "steward" }],
      dashboards: [{ name: "值班板" }],
    },
  },
];

test("normalizeInstalledPacks preserves bindings, skills and counts", () => {
  const packs = normalizeInstalledPacks(packsRaw);
  assert.equal(packs.length, 1);
  assert.equal(packs[0].packId, "steward");
  assert.equal(packs[0].counts.mcpServers, 2);
  assert.equal(packs[0].counts.skills, 1);
  assert.equal(packs[0].counts.agents, 1);
  assert.equal(packs[0].counts.dashboards, 1);
  assert.deepEqual(packs[0].mcpBindings[0], {
    server: "fd-memory",
    allowTools: ["memory_query", "memory_read_page"],
  });
});

test("buildMcpLayer hides restricted servers and reports pack bindings + source gaps", () => {
  const entries = [
    {
      name: "fd-memory",
      description: "memory mcp",
      groups: [],
      toolList: [{ name: "memory_query" }, { name: "memory_write_page" }],
    },
    { name: "secret", description: "hidden", groups: ["admins"], toolList: [] },
  ];
  const layer = buildMcpLayer({
    viewer,
    entries,
    packs: normalizeInstalledPacks(packsRaw),
    report: {
      sources: {
        installed: { id: "installed", state: "present", count: 2 },
        registry: { id: "registry", state: "skipped", count: 0, reason: "REGISTRY_URL not configured" },
      },
      plugin: { id: "mcp-local", state: "active", surface: "mcp-local-catalog" },
    },
  });
  assert.equal(layer.status, "ok");
  assert.equal(layer.details.servers.length, 1);
  assert.equal(layer.details.servers[0].name, "fd-memory");
  assert.equal(layer.details.servers[0].toolCount, 2);
  assert.deepEqual(
    layer.details.bindings.map((b) => [b.server, b.allowTools]),
    [
      ["fd-memory", ["memory_query", "memory_read_page"]],
      ["fd-knowledge", ["search_knowledge"]],
    ],
  );
  assert.ok(layer.gaps.some((g) => g.code === "mcp_source_registry_skipped"));
  assert.ok(layer.summary.some((s) => s.key === "allowTools" && s.value === 3));
});

test("buildMcpLayer accepts the flat mcp-local report shape used by index.js", () => {
  const layer = buildMcpLayer({
    viewer,
    entries: [
      {
        name: "ciyuan-admin",
        description: "FACET 词元只读管理桥接",
        groups: [],
      },
    ],
    packs: normalizeInstalledPacks([
      {
        packId: "ciyuan",
        name: "万星词元",
        manifest: {
          mcpServers: [
            { registryName: "ciyuan-admin", allowTools: ["ciyuan_get_dashboard", "ciyuan_list_groups"] },
          ],
        },
      },
    ]),
    report: {
      plugin: { id: "mcp-local", state: "active", surface: "mcp-local-catalog", reason: null },
      installed: { id: "installed", state: "present", count: 1, packs: ["万星词元"] },
      snapshot: { id: "snapshot", state: "present", count: 37, asOf: "2026-12-16T19:09:20.901Z" },
      gateway: { id: "gateway", state: "unavailable", count: 0, reason: "gateway /api/servers is empty" },
      shadowed: [],
    },
  });

  assert.deepEqual(
    layer.sources.map((s) => [s.id, s.state]),
    [
      ["installed", "present"],
      ["snapshot", "present"],
      ["gateway", "unavailable"],
      ["plugin", "active"],
    ],
  );
  assert.ok(layer.gaps.some((g) => g.code === "mcp_source_gateway_unavailable" && /gateway \/api\/servers is empty/.test(g.message)));
  assert.equal(layer.details.servers[0].name, "ciyuan-admin");
  assert.equal(layer.details.servers[0].boundPacks[0].packId, "ciyuan");
  assert.equal(layer.status, "degraded");
  assert.equal(layer.summary.find((s) => s.key === "bindings")?.value, 1);
});

test("buildSkillsLayer merges catalog, pack and platform skills with provenance", () => {
  const layer = buildSkillsLayer({
    viewer,
    entries: [{ name: "catalog-skill", description: "from registry", groups: [] }],
    packs: normalizeInstalledPacks(packsRaw),
    platformSkills: [{ name: "ext-skill", description: "from platform", source: "file", enabled: true }],
    platformState: "ok",
    platformDetail: "2 条（启用 1）",
  });
  assert.equal(layer.status, "ok");
  assert.deepEqual(
    layer.details.merged.map((s) => [s.name, s.sources]),
    [
      ["catalog-skill", ["catalog"]],
      ["ext-skill", ["platform"]],
      ["steward-duty", ["pack"]],
    ],
  );
  assert.equal(layer.details.installed[0].packName, "主理人团队");
});

test("buildRbacLayer projects allowed catalog actions and keeps direct non-catalog policies", async () => {
  const policies = [
    {
      id: "allow-mypacks",
      principal: { kind: "agent", id: "acp-chat" },
      resource: "api:/api/mypacks",
      actions: ["read"],
      effect: "allow",
      mode: "enforce",
    },
    {
      id: "allow-fs",
      principal: { kind: "agent", id: "acp-chat" },
      resource: "fs:/Users/me/project/*", // absolute-ok: test fixture literal, never resolved
      actions: ["read", "update"],
      effect: "allow",
      mode: "enforce",
    },
  ];
  const store = {
    livePolicies: async () => policies,
    getSettings: async () => ({ default_effect: { value: { effect: "deny" }, updatedAt: "2026-12-25T00:00:00Z" } }),
    listDecisions: async () => [
      { at: "2026-12-25T00:00:00Z", principalKind: "agent", principalId: "acp-chat", action: "read", resource: "api:/api/mypacks", verdict: "allow", decision: true, enforced: false },
    ],
  };
  const layer = await buildRbacLayer({ viewer, rbacStore: store, acpAgentId: "acp-chat" });
  assert.equal(layer.status, "ok");
  assert.equal(layer.details.settings.defaultEffect, "deny");
  const agent = layer.details.agents.find((a) => a.id === "acp-chat");
  assert.ok(agent);
  assert.equal(agent.policyCount, 2);
  assert.ok(agent.directPolicies.some((p) => p.resource === "fs:/Users/me/project/*")); // absolute-ok: test fixture literal, never resolved
  assert.ok(agent.allowedResources.some((r) => r.resource === "api:/api/mypacks" && r.actions.includes("read")));
  assert.match(layer.agent.notes.join("\n"), /directPolicies/);
});

test("buildPacksLayer distinguishes store_not_ready from empty installs", () => {
  const notReady = buildPacksLayer({ packs: [], store: { ready: false, reason: "store_not_ready" } });
  assert.equal(notReady.status, "unavailable");
  assert.ok(notReady.gaps.some((g) => g.code === "installed_packs_store_unavailable"));
  const empty = buildPacksLayer({ packs: [], store: { ready: true } });
  assert.equal(empty.status, "unconfigured");
  assert.ok(empty.gaps.some((g) => g.code === "no_installed_packs"));
});

test("buildInfraOverview aggregates seven layers and Markdown exports the same snapshot", async () => {
  const overview = await buildInfraOverview({
    viewer,
    rbacStore: {
      livePolicies: async () => [
        { id: "p1", principal: { kind: "agent", id: "acp-chat" }, resource: "api:/api/mypacks", actions: ["read"], effect: "allow", mode: "enforce" },
      ],
      getSettings: async () => ({}),
      listDecisions: async () => [],
    },
    mcpEntriesFn: () => [
      { name: "fd-memory", description: "memory", groups: [], toolList: [{ name: "memory_query" }] },
    ],
    skillsEntriesFn: () => [],
    mcpSourcesFn: () => ({
      sources: { installed: { state: "present", count: 1 } },
      plugin: { state: "active", surface: "mcp-local-catalog" },
    }),
    installedPacksFn: () => ({ packs: packsRaw, store: { ready: true } }),
    knowledgeBase: "",
    memoryBase: "",
    platformBase: "",
    tokenSecret: "",
    env: {
      FACET_MEMORY_WORKBENCH_URL: "http://127.0.0.1:49375/portal",
      FACET_KNOWLEDGE_WORKBENCH_URL: "http://127.0.0.1:49370/knowledge",
    },
    acpAgentId: "acp-chat",
    now: () => new Date("2026-12-25T08:00:00.000Z"),
  });

  assert.equal(overview.ok, true);
  assert.equal(overview.layers.length, 7);
  assert.deepEqual(overview.layers.map((l) => l.id), ["knowledge", "memory", "rbac", "mcp", "skills", "packs", "ciyuan"]);
  assert.equal(overview.layers.find((l) => l.id === "knowledge").status, "unconfigured");
  assert.equal(overview.layers.find((l) => l.id === "memory").status, "unconfigured");
  assert.equal(
    overview.layers.find((l) => l.id === "memory").human.links.find((l) => l.label === "打开永忆工作台").href,
    "http://127.0.0.1:49375/portal"
  );
  assert.equal(
    overview.layers.find((l) => l.id === "knowledge").human.links.find((l) => l.label === "打开知库工作台").href,
    "http://127.0.0.1:49370/knowledge"
  );
  assert.equal(overview.layers.find((l) => l.id === "rbac").status, "ok");
  assert.equal(overview.layers.find((l) => l.id === "mcp").status, "ok");
  assert.equal(overview.layers.find((l) => l.id === "packs").status, "ok");
  assert.equal(overview.layers.find((l) => l.id === "ciyuan").status, "unconfigured");
  assert.equal(overview.summary.unconfigured, 3);
  assert.equal(overview.summary.agent.mcpServers, 1);
  assert.equal(overview.summary.agent.skills, 1);
  assert.equal(overview.summary.agent.packs, 1);
  assert.equal(overview.summary.agent.memoryEntries, null);
  assert.equal(overview.links.json, "/api/infra/overview");

  const md = buildInfraMarkdown(overview);
  assert.match(md, /^# Facet Infrastructure Snapshot/);
  assert.match(md, /## 知库 \(Knowledge\) — unconfigured/);
  assert.match(md, /## Packs \(Agent Packs\) — ok/);
  assert.match(md, /## 词元 \(Ciyuan\) — unconfigured/);
  assert.match(md, /Agent-visible summary/);
  assert.match(md, /Binding 主理人团队 → fd-memory: allowTools \[memory_query, memory_read_page\]/);
  assert.match(md, /2026-12-25T08:00:00.000Z/);
});