import test from "node:test";
import assert from "node:assert/strict";
import {
  buildCapabilityRegistry,
  dashboardCatalogFromRegistry,
  normalizeInstalledPacks,
  platformProviderDeclarations,
  toolkitCatalogFromRegistry,
} from "./capability-registry.js";
import { packDashboardEntries } from "./dashboard-catalog.js";
import { packToolkitEntries } from "./toolkit-catalog.js";
import { buildCloudRemoteProvider, cloudProviderConfig } from "./cloud-provider.js";

const PACKS_RAW = [
  {
    packId: "team",
    name: "主理人团队",
    version: 2,
    manifest: {
      description: "值守团队",
      mcpServers: [
        { registryName: "fd-memory", allowTools: ["memory_query", "memory_write_page"] },
        { registryName: "library" },
        { registryName: "unused", allowTools: ["u1"] },
      ],
      memory: {
        store: { home: "member" },
        read: { scope: "own+shared" },
        write: { authority: "private" },
        process: { distill: "on" },
      },
      skills: [{ name: "steward-duty", description: "值守 runbook" }],
      dashboards: [{ id: "ops", title: "值班板", description: "值守看板", height: 480 }],
      toolkits: [
        {
          id: "mem",
          title: "记忆工具包",
          description: "只读召回 + 资料库",
          mcpServers: [{ registryName: "fd-memory", allowTools: ["memory_query"] }, "library"],
        },
      ],
      agents: [
        {
          id: "steward",
          name: "主理人",
          description: "值守与协调",
          persona: "你是主理人。",
          resources: { toolkits: ["mem"] },
          memory: { guidance: "记：波次结论" },
        },
      ],
    },
  },
];

test("normalizeInstalledPacks preserves toolkits, rich agent profiles and dashboard declarations", () => {
  const packs = normalizeInstalledPacks(PACKS_RAW);
  assert.equal(packs.length, 1);
  const p = packs[0];
  assert.equal(p.counts.agents, 1);
  assert.equal(p.counts.dashboards, 1);
  assert.equal(p.toolkits.length, 1);
  assert.deepEqual(p.toolkits[0].mcpServers, [
    { registryName: "fd-memory", allowTools: ["memory_query"] },
    { registryName: "library", allowTools: null },
  ]);
  assert.equal(p.agentProfiles.length, 1);
  assert.deepEqual(p.agentProfiles[0].toolkits, ["mem"]);
  assert.equal(p.agentProfiles[0].memoryGuidance, "记：波次结论");
  assert.deepEqual(p.dashboardEntries, [
    {
      id: "ops",
      legacy: false,
      title: "值班板",
      description: "主理人团队 · v2",
      href: "/api/pack-dashboard/team/ops/",
      kind: "pack",
      openMode: "new-tab",
      height: 480,
    },
  ]);
});

test("registry exposes providers and capabilities under owner=layer:*|pack:*|host:*", () => {
  const packs = normalizeInstalledPacks(PACKS_RAW);
  const registry = buildCapabilityRegistry({
    packs,
    builtins: [{ id: "observability", title: "观测", href: "/observability.html" }],
    workspaceUrl: "https://platform.example",
  });

  const providerIds = registry.providers.map((p) => p.id);
  assert.ok(providerIds.includes("layer:knowledge"));
  assert.ok(providerIds.includes("layer:memory"));
  assert.ok(providerIds.includes("layer:rbac"));
  assert.ok(providerIds.includes("layer:mcp"));
  assert.ok(providerIds.includes("layer:skills"));
  assert.ok(providerIds.includes("layer:packs"));
  assert.ok(providerIds.includes("layer:ciyuan"));
  assert.ok(providerIds.includes("host:facet"));
  assert.ok(providerIds.includes("pack:team"));

  const dashboards = registry.capabilities.dashboards;
  assert.ok(dashboards.some((d) => d.source === "builtin" && d.owner === "host:facet" && d.key === "builtin:observability"));
  assert.ok(
    dashboards.some(
      (d) =>
        d.source === "layer" &&
        d.owner === "layer:memory" &&
        d.key === "layer:memory:memory-workbench" &&
        d.href === "https://platform.example/memory",
    ),
  );
  assert.ok(
    dashboards.some(
      (d) => d.source === "pack" && d.owner === "pack:team" && d.key === "pack:team:ops" && d.title === "值班板",
    ),
  );

  const toolkits = registry.capabilities.toolkits;
  assert.ok(toolkits.some((t) => t.source === "layer" && t.owner === "layer:memory" && t.key === "layer:memory:memory-recall"));
  const packToolkit = toolkits.find((t) => t.key === "pack:team:mem");
  assert.ok(packToolkit);
  assert.equal(packToolkit.owner, "pack:team");
  assert.equal(packToolkit.source, "pack");
  assert.deepEqual(packToolkit.usedByAgents, [{ key: "pack:team:agent:steward", agentId: "steward", name: "主理人" }]);
  assert.deepEqual(packToolkit.mcpServers, [
    { registryName: "fd-memory", allowTools: ["memory_query"] },
    { registryName: "library", allowTools: null },
  ]);

  assert.deepEqual(registry.summary, {
    providers: 9,
    dashboards: 9,
    toolkits: 4,
    agents: 1,
    views: 0,
    remoteProviders: 0,
    remoteViews: 0,
    layerDashboards: 7,
    packDashboards: 1,
    builtinDashboards: 1,
    layerToolkits: 3,
    packToolkits: 1,
    roleTemplates: 1,
    runtimeAgents: 0,
  });
});

test("pack role templates expand toolkits into effective servers and keep unobserved surface honest", () => {
  const registry = buildCapabilityRegistry({
    packs: normalizeInstalledPacks(PACKS_RAW),
    builtins: [],
    platformDeclarations: [],
  });
  const agent = registry.capabilities.agents.find((a) => a.key === "pack:team:agent:steward");
  assert.ok(agent);
  assert.equal(agent.kind, "role_template");
  assert.equal(agent.owner, "pack:team");
  assert.equal(agent.name, "主理人");
  assert.deepEqual(agent.toolkits, [
    { key: "pack:team:mem", toolkitId: "mem", title: "记忆工具包", owner: "pack:team" },
  ]);
  // fd-memory is narrowed by toolkit ∩ pack (memory_query); library has no
  // allowTools anywhere → full surface (null), never invented as zero tools;
  // `unused` is not selected by the role's toolkit so it is absent.
  assert.deepEqual(agent.effectiveServers, [
    { server: "fd-memory", allowTools: ["memory_query"], fullSurface: false },
    { server: "library", allowTools: null, fullSurface: true },
  ]);
  assert.equal(agent.declaredToolCount, 1);
  assert.deepEqual(agent.fullSurfaceServers, ["library"]);
  assert.deepEqual(agent.skills, ["steward-duty"]);
  assert.equal(agent.memoryPolicy.store.home, "member");
  assert.equal(agent.memoryGuidance, "记：波次结论");
  assert.equal(agent.rbacPrincipal, "agent:steward");
  assert.equal(agent.rbac.bound, false);
  assert.ok(agent.notes.some((n) => n.includes("RBAC 中未找到主体")));
});

test("runtime principals from RBAC layer are distinguished from pack role templates", () => {
  const rbacLayer = {
    id: "rbac",
    details: {
      agents: [
        {
          id: "acp-chat",
          policyCount: 2,
          allowedActionCount: 1,
          tools: [{ tool: "fs_read" }],
          directPolicies: [{ resource: "fs:/tmp/*", actions: ["read"], effect: "allow" }],
          allowedResources: [{ resource: "fs:/tmp/*", actions: ["read"] }],
        },
      ],
    },
  };
  const registry = buildCapabilityRegistry({
    packs: normalizeInstalledPacks(PACKS_RAW),
    builtins: [],
    platformDeclarations: platformProviderDeclarations(),
    rbacLayer,
  });
  const runtime = registry.capabilities.agents.find((a) => a.key === "layer:rbac:agent:acp-chat");
  assert.ok(runtime);
  assert.equal(runtime.kind, "runtime");
  assert.equal(runtime.owner, "layer:rbac");
  assert.equal(runtime.name, "agent:acp-chat");
  assert.equal(runtime.rbac.bound, true);
  assert.equal(runtime.rbac.policyCount, 2);
  assert.equal(runtime.rbac.tools.length, 1);
  assert.equal(registry.capabilities.agents.filter((a) => a.kind === "role_template").length, 1);
  assert.equal(registry.summary.runtimeAgents, 1);
  const rbacProvider = registry.providers.find((p) => p.id === "layer:rbac");
  assert.equal(rbacProvider.counts.agents, 1);
});

test("dashboard and toolkit catalogs are projections of the same registry objects", () => {
  const packs = normalizeInstalledPacks(PACKS_RAW);
  const registry = buildCapabilityRegistry({ packs, builtins: [], platformDeclarations: [] });
  assert.deepEqual(dashboardCatalogFromRegistry(registry), registry.capabilities.dashboards);
  assert.deepEqual(toolkitCatalogFromRegistry(registry), registry.capabilities.toolkits);

  const packBoards = packDashboardEntries(PACKS_RAW);
  assert.deepEqual(packBoards.map((d) => d.key), ["pack:team:ops"]);
  const packToolkits = packToolkitEntries(PACKS_RAW);
  assert.deepEqual(packToolkits.map((t) => t.key), ["pack:team:mem"]);
});

test("remote provider declares read-only views through the same registry (no hand-maintained shell list)", () => {
  const cloud = buildCloudRemoteProvider({
    env: { FACET_CLOUD_URL: "https://cloud.example/" },
    probeResult: { ok: true, statusCode: 200, checkedAt: "2026-12-25T08:00:00.000Z", latencyMs: 31 },
  });
  const registry = buildCapabilityRegistry({
    packs: normalizeInstalledPacks(PACKS_RAW),
    builtins: [],
    platformDeclarations: [],
    remoteProviders: [cloud],
  });
  const provider = registry.providers.find((p) => p.id === "remote:facet-cloud");
  assert.ok(provider);
  assert.equal(provider.kind, "remote");
  assert.equal(provider.status, "connected");
  assert.equal(provider.readOnly, true);
  assert.equal(provider.endpoint, "https://cloud.example");
  assert.equal(provider.counts.views, 6);
  assert.equal(provider.counts.dashboards, 0);

  const views = registry.capabilities.views;
  assert.deepEqual(views.map((v) => v.view), ["intro", "packs", "catalog", "domains", "objects", "docs"]);
  assert.ok(views.every((v) => v.source === "remote" && v.owner === "remote:facet-cloud" && v.readOnly === true));
  assert.equal(views.find((v) => v.view === "packs").href, "#/packs");
  assert.equal(views.find((v) => v.view === "packs").providerStatus, "connected");
  assert.equal(registry.summary.remoteProviders, 1);
  assert.equal(registry.summary.remoteViews, 6);
  assert.equal(registry.summary.views, 6);
});

test("disabled cloud provider declares zero views and is not presented as connected", () => {
  const cloud = buildCloudRemoteProvider({ env: { FACET_CLOUD_PROVIDER: "off" }, probeResult: { ok: true } });
  assert.equal(cloud.status, "disabled");
  assert.equal(cloud.views.length, 0);
  const registry = buildCapabilityRegistry({ packs: [], builtins: [], platformDeclarations: [], remoteProviders: [cloud] });
  assert.equal(registry.capabilities.views.length, 0);
  assert.equal(registry.summary.remoteProviders, 1);
  assert.equal(registry.summary.remoteViews, 0);
  assert.deepEqual(cloudProviderConfig({ FACET_CLOUD_URL: "https://x.example/" }), {
    enabled: true,
    disabled: false,
    endpoint: "https://x.example",
  });
});

test("platform provider declarations are pluggable per provider", () => {
  const decls = platformProviderDeclarations({ workspaceUrl: "https://ws.example/" });
  const memory = decls.find((d) => d.id === "layer:memory");
  assert.equal(memory.dashboards[0].href, "https://ws.example/memory");
  assert.deepEqual(
    memory.toolkits.map((t) => t.id),
    ["memory-recall", "memory-curator"],
  );
  const registry = buildCapabilityRegistry({ packs: [], builtins: [], platformDeclarations: decls });
  assert.equal(registry.capabilities.toolkits.filter((t) => t.owner === "layer:memory").length, 2);
  assert.equal(registry.capabilities.agents.length, 0);
});

test("platform provider workbench URLs can be overridden per layer without changing the workspace fallback", () => {
  const decls = platformProviderDeclarations({
    workspaceUrl: "https://ws.example/",
    workbenchUrls: {
      memory: "http://127.0.0.1:49375/portal",
      knowledge: "  ",
    },
  });
  const memory = decls.find((d) => d.id === "layer:memory");
  const knowledge = decls.find((d) => d.id === "layer:knowledge");
  assert.equal(memory.dashboards[0].href, "http://127.0.0.1:49375/portal");
  assert.equal(knowledge.dashboards[0].href, "https://ws.example/knowledge");
});