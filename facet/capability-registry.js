// ── Facet capability registry（facet-infra-observability 能力注册表）──────────
//
// 一条装配链，多种投影：
//   Provider（平台层 / 宿主 / pack / remote）
//     → Capability（dashboard / toolkit / skill / MCP / agent role / remote view）
//       → Binding（pack、toolkit、RBAC、memory policy）
//         → Consumer（Agent 主体 / 人类）
//
// remote provider（如 remote:facet-cloud）是本地壳声明的只读外部供给方：
// 页面入口不再硬编码在壳层，而是作为 views 能力由 provider 声明、由壳层投影。
//
// 这里是唯一的聚合真相源：
//   · `/api/infra/overview`（JSON / Markdown）输出同一份 capabilities；
//   · `/api/dashboards` 与 `/api/toolkits` 只是这份注册表的目录投影；
//   · 页面按 provider / pack / agent 三种视角读取同一个对象，不在前端二次汇总。
//
// 不编造不可观测项：toolkit 未声明 allowTools 时写 null（全量工具面），
// 而不是 0 或「没有工具」；对不存在的角色绑定只如实标记缺口。

import { effectiveMcpTools } from "../lib/pack-manifest.js";
import { specFields } from "../lib/dashboard-spec.js";
import { platformBoardSpec } from "../lib/platform-board-spec.js";
import { normalizeDashboardDeclarations } from "../lib/pack-dashboard-spec.js";
import { normalizeToolkits } from "../lib/pack-toolkit-spec.js";

export const CAPABILITY_PROVIDER_KINDS = Object.freeze(["layer", "host", "pack", "remote"]);

const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const arr = (v) => (Array.isArray(v) ? v : []);
const str = (v) => (typeof v === "string" ? v.trim() : "");
const uniq = (list) => [...new Set(list.filter(Boolean))];

function cleanTools(list) {
  if (!Array.isArray(list)) return null;
  return uniq(list.map((t) => String(t ?? "").trim()).filter(Boolean));
}

function packServerSpecs(manifest) {
  return arr(manifest?.mcpServers)
    .map((s) => {
      if (typeof s === "string") return { server: s.trim(), allowTools: null };
      if (!isObj(s)) return null;
      const server = str(s.registryName ?? s.name);
      if (!server) return null;
      return { server, allowTools: cleanTools(s.allowTools) };
    })
    .filter(Boolean);
}

// ── Installed packs 归一化（infra 六层 + 能力注册表共用）─────────────────────

export function normalizeInstalledPacks(rawPacks) {
  const list = Array.isArray(rawPacks) ? rawPacks : [];
  return list.map((row) => {
    const m = row?.manifest && typeof row.manifest === "object" ? row.manifest : {};
    const packId = String(row?.packId ?? row?.id ?? m.name ?? "").trim();
    const packName = String(row?.name ?? m.name ?? packId);

    const serverSpecs = packServerSpecs(m);
    const mcpBindings = serverSpecs.map((s) => ({
      server: s.server,
      allowTools: s.allowTools ?? [],
    }));

    const skills = arr(m.skills)
      .map((s) => ({
        name: str(s?.name),
        description: String(s?.description ?? ""),
      }))
      .filter((s) => s.name);

    const rawAgents = arr(m.agents)
      .map((a) => {
        if (typeof a === "string") return { id: str(a), name: str(a) };
        if (!isObj(a)) return null;
        const id = str(a.id ?? a.name);
        if (!id) return null;
        return { ...a, id, name: str(a.name ?? a.id) };
      })
      .filter(Boolean);

    const toolkits = normalizeToolkits(m);
    const toolkitById = new Map(toolkits.map((t) => [t.id, t]));

    const agentProfiles = rawAgents.map((a) => {
      const resources = isObj(a.resources) ? a.resources : {};
      const toolkitIds = Array.isArray(resources.toolkits)
        ? resources.toolkits.map((id) => String(id)).filter(Boolean)
        : null;
      const mcpServers = Array.isArray(resources.mcpServers)
        ? resources.mcpServers.map((s) => String(s)).filter(Boolean)
        : null;
      const mcpTools = isObj(resources.mcpTools) ? resources.mcpTools : null;

      // Effective per-server allowlists: reuse lib/pack-manifest.js so the
      // displayed face matches what the runner actually applies.
      let effectiveMap = {};
      try {
        effectiveMap = effectiveMcpTools(m, a) ?? {};
      } catch {
        effectiveMap = {};
      }

      const keepServers = mcpServers ? new Set(mcpServers) : null;
      let allowedByToolkits = null;
      if (toolkitIds) {
        allowedByToolkits = new Set();
        for (const id of toolkitIds) {
          const tk = toolkitById.get(id);
          if (!tk) continue;
          for (const ref of tk.mcpServers) allowedByToolkits.add(ref.registryName);
        }
      }

      const effectiveServers = [];
      for (const spec of serverSpecs) {
        if (keepServers && !keepServers.has(spec.server)) continue;
        if (allowedByToolkits && !allowedByToolkits.has(spec.server)) continue;
        const hasEntry = Object.hasOwn(effectiveMap, spec.server);
        const allowTools = hasEntry ? (Array.isArray(effectiveMap[spec.server]) ? effectiveMap[spec.server] : null) : null;
        effectiveServers.push({
          server: spec.server,
          allowTools,
          fullSurface: allowTools === null,
        });
      }

      const declaredToolCount = effectiveServers.reduce(
        (n, s) => n + (Array.isArray(s.allowTools) ? s.allowTools.length : 0),
        0,
      );
      const fullSurfaceServers = effectiveServers.filter((s) => s.fullSurface).map((s) => s.server);

      return {
        id: a.id,
        name: a.name || a.id,
        description: String(a.description ?? ""),
        persona: typeof a.persona === "string" ? a.persona : "",
        resources: {
          toolkits: toolkitIds ?? [],
          mcpServers,
          mcpTools,
        },
        toolkits: toolkitIds ?? [],
        effectiveServers,
        declaredToolCount,
        fullSurfaceServers,
        memoryGuidance: typeof a?.memory?.guidance === "string" ? a.memory.guidance : null,
        serving: isObj(a.serving) ? a.serving : null,
      };
    });

    const agents = rawAgents.map((a) => a.id);
    const dashboards = arr(m.dashboards)
      .map((d) => String(d?.name ?? d?.id ?? d?.title ?? "").trim())
      .filter(Boolean);
    const dashboardEntries = normalizeDashboardDeclarations(m).map((decl) => {
      const section = decl.section;
      const id = decl.legacy ? "default" : decl.id;
      const title =
        typeof section?.title === "string" && section.title.trim() ? section.title.trim() : packName;
      const href = decl.legacy
        ? `/api/pack-dashboard/${encodeURIComponent(packId)}/`
        : `/api/pack-dashboard/${encodeURIComponent(packId)}/${encodeURIComponent(decl.id)}/`;
      const spec = workbenchSpecFromSection(section);
      return {
        id,
        legacy: decl.legacy === true,
        // 只在真的带 spec 时才写这个键：旧声明不该多出一个 `spec: undefined`。
        ...(spec ? { spec } : {}),
        title,
        description: `${packName} · v${row?.version ?? m.version ?? "—"}`,
        href,
        kind: "pack",
        openMode: "new-tab",
        height: Number.isInteger(section?.height) ? section.height : null,
        ...(Array.isArray(section?.requiredGroups) && section.requiredGroups.length > 0
          ? { requiredGroups: [...new Set(section.requiredGroups.map((g) => String(g).trim()).filter(Boolean))] }
          : {}),
      };
    });

    return {
      packId,
      name: packName,
      version: row?.version ?? m.version ?? null,
      description: String(m.description ?? row?.description ?? ""),
      visibility: row?.visibility ?? m.visibility ?? null,
      category: row?.category ?? m.category ?? null,
      counts: {
        agents: agents.length,
        skills: skills.length,
        mcpServers: mcpBindings.length,
        dashboards: dashboards.length,
        commands: Array.isArray(m.commands) ? m.commands.length : 0,
        tools: Array.isArray(m.tools) ? m.tools.length : 0,
      },
      mcpBindings,
      mcpServerSpecs: serverSpecs,
      skills,
      agents,
      agentProfiles,
      dashboards,
      dashboardEntries,
      toolkits,
      memoryPolicy: isObj(m.memory) ? m.memory : null,
    };
  });
}

// ── 平台层供给声明（任何 provider 都可声明 dashboard / toolkit）──────────────

export const PLATFORM_LAYER_PROVIDERS = Object.freeze([
  Object.freeze({ layerId: "knowledge", name: "知库", englishName: "Knowledge" }),
  Object.freeze({ layerId: "memory", name: "永忆", englishName: "Memory" }),
  Object.freeze({ layerId: "rbac", name: "RBAC", englishName: "Agent RBAC" }),
  Object.freeze({ layerId: "mcp", name: "MCP", englishName: "MCP Servers" }),
  Object.freeze({ layerId: "skills", name: "Skills", englishName: "Skills" }),
  Object.freeze({ layerId: "packs", name: "Packs", englishName: "Agent Packs" }),
  Object.freeze({ layerId: "ciyuan", name: "词元", englishName: "Ciyuan" }),
]);

const DEFAULT_WORKSPACE = "https://platform.finddatatech.cloud";

/**
 * 平台层自己的 capability 声明：provider = `layer:<id>`。
 * 这些是平台层真实存在的供给面（工作台/管理页）与命名工具包；声明只描述
 * 「提供什么」，可达性仍由各层 status / gaps 与页面上的外部链接印证。
 */
export function platformProviderDeclarations({
  workspaceUrl = DEFAULT_WORKSPACE,
  workbenchUrls = {},
} = {}) {
  const ws = String(workspaceUrl || DEFAULT_WORKSPACE).trim().replace(/\/+$/, "");
  const overrides = workbenchUrls && typeof workbenchUrls === "object" ? workbenchUrls : {};
  const workbenchHref = (layerId, fallback) => {
    const override = overrides[layerId];
    return typeof override === "string" && override.trim() ? override.trim() : fallback;
  };
  return [
    {
      id: "layer:knowledge",
      kind: "layer",
      layerId: "knowledge",
      name: "知库",
      englishName: "Knowledge",
      dashboards: [
        {
          id: "knowledge-workbench",
          title: "知库工作台",
          description: "平台知库页面：检索、页面清单、索引健康与审核",
          href: workbenchHref("knowledge", `${ws}/knowledge`),
          kind: "external",
          openMode: "new-tab",
        },
      ],
      toolkits: [
        {
          id: "knowledge-read",
          title: "知库只读检索",
          description: "与人类工作台同一检索核心：检索概念并读取页面正文",
          mcpServers: [
            {
              registryName: "fd-knowledge",
              allowTools: ["search_knowledge", "read_page", "search_feed", "read_feed_page"],
            },
          ],
        },
      ],
    },
    {
      id: "layer:memory",
      kind: "layer",
      layerId: "memory",
      name: "永忆",
      englishName: "Memory",
      dashboards: [
        {
          id: "memory-workbench",
          title: "永忆工作台",
          description: "平台永忆页面：记忆条目、分层与晋升确认",
          href: workbenchHref("memory", `${ws}/memory`),
          kind: "external",
          openMode: "new-tab",
        },
      ],
      toolkits: [
        {
          id: "memory-recall",
          title: "永忆召回",
          description: "只读召回：查询、读页、概览、最近条目与交接清单",
          mcpServers: [
            {
              registryName: "fd-memory",
              allowTools: [
                "memory_query",
                "memory_read_page",
                "memory_overview",
                "memory_recent",
                "memory_by_domain",
                "memory_handoff_list",
              ],
            },
          ],
        },
        {
          id: "memory-curator",
          title: "永忆写入与交接",
          description: "写页与岗位间交接：写入、接手、移交与取消",
          mcpServers: [
            {
              registryName: "fd-memory",
              allowTools: [
                "memory_write_page",
                "memory_handoff_begin",
                "memory_handoff_accept",
                "memory_handoff_cancel",
              ],
            },
          ],
        },
      ],
    },
    {
      id: "layer:rbac",
      kind: "layer",
      layerId: "rbac",
      name: "RBAC",
      englishName: "Agent RBAC",
      dashboards: [
        {
          id: "rbac-console",
          title: "权限与决策",
          description: "策略、默认档、双视图投影与裁决记录",
          href: "#/rbac",
          kind: "native",
          openMode: "same-tab",
        },
      ],
      toolkits: [],
    },
    {
      id: "layer:mcp",
      kind: "layer",
      layerId: "mcp",
      name: "MCP",
      englishName: "MCP Servers",
      dashboards: [
        {
          id: "mcp-catalog",
          title: "MCP 目录",
          description: "可见 MCP 服务、来源、要求组与工具面",
          href: "#/catalog?species=mcp",
          kind: "native",
          openMode: "same-tab",
        },
      ],
      toolkits: [],
    },
    {
      id: "layer:skills",
      kind: "layer",
      layerId: "skills",
      name: "Skills",
      englishName: "Skills",
      dashboards: [
        {
          id: "skills-catalog",
          title: "技能目录",
          description: "技能目录、已装 pack 声明与平台扩展技能",
          href: "#/catalog?species=skill",
          kind: "native",
          openMode: "same-tab",
        },
      ],
      toolkits: [],
    },
    {
      id: "layer:packs",
      kind: "layer",
      layerId: "packs",
      name: "Packs",
      englishName: "Agent Packs",
      dashboards: [
        {
          id: "my-packs",
          title: "我的功能集",
          description: "已安装 pack 与工具包、看板声明",
          href: "#/packs?view=mine",
          kind: "native",
          openMode: "same-tab",
        },
      ],
      toolkits: [],
    },
    {
      id: "layer:ciyuan",
      kind: "layer",
      layerId: "ciyuan",
      name: "词元",
      englishName: "Ciyuan",
      dashboards: [
        {
          id: "ciyuan-workbench",
          title: "词元工作台",
          description: "万星词元控制台：账号池、API Key、用量与语音凭证",
          href: workbenchHref("ciyuan", `${ws}/ciyuan`),
          kind: "external",
          openMode: "new-tab",
        },
      ],
      // v0.1 只读观测面：词元 MCP 工具尚未注册为 FACET 供给，绝不虚报工具面。
      toolkits: [],
    },
  ];
}

// ── 注册表构建 ──────────────────────────────────────────────────────────────

function normalizeLayerDecl(decl, index) {
  const layerId = String(decl.layerId ?? String(decl.id ?? "").replace(/^layer:/, "")).trim();
  return {
    id: `layer:${layerId}`,
    kind: "layer",
    layerId,
    name: String(decl.name ?? layerId),
    englishName: String(decl.englishName ?? ""),
    dashboards: arr(decl.dashboards).map((d) => ({ ...d })),
    toolkits: arr(decl.toolkits).map((t) => ({ ...t })),
    order: index,
  };
}

function toolkitServerSummary(servers) {
  return arr(servers).map((s) => {
    const registryName = typeof s === "string" ? s : str(s?.registryName);
    const allowTools = typeof s === "string" ? null : cleanTools(s?.allowTools);
    return { registryName, allowTools };
  });
}

/**
 * A pack dashboard declaration carries its workbench-spec/1 inside `files`
 * (`web/spec.json`, or `spec.json`), the same bytes the generator writes to
 * disk — the manifest is the only install channel (`pack-dashboard-spec.js`).
 * Returns the parsed spec only when it is a plain object with a schema; an
 * unparsable or missing file is `undefined` (entry stays legacy, never invents
 * a spec).
 */
function workbenchSpecFromSection(section) {
  if (!isObj(section)) return undefined;
  if (isObj(section.spec)) return section.spec;
  const files = isObj(section.files) ? section.files : null;
  if (!files) return undefined;
  const raw = files["web/spec.json"] ?? files["spec.json"];
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  try {
    const parsed = JSON.parse(raw);
    return isObj(parsed) && typeof parsed.schema === "string" ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export function buildCapabilityRegistry({
  packs = [],
  builtins = [],
  workspaceUrl = DEFAULT_WORKSPACE,
  workbenchUrls = {},
  rbacLayer = null,
  platformDeclarations = undefined,
  remoteProviders = [],
} = {}) {
  const normalizedPacks = packs.every((p) => Array.isArray(p?.agentProfiles)) ? packs : normalizeInstalledPacks(packs);
  const layerDecls = (
    platformDeclarations ?? platformProviderDeclarations({ workspaceUrl, workbenchUrls })
  ).map(normalizeLayerDecl);
  const remoteDecls = arr(remoteProviders)
    .filter((r) => isObj(r) && str(r.id))
    .map((r) => ({
      ...r,
      id: str(r.id),
      name: str(r.name) || str(r.id),
      englishName: str(r.englishName) || str(r.name) || str(r.id),
      description: str(r.description),
      endpoint: str(r.endpoint),
      status: str(r.status) || "configured",
      readOnly: r.readOnly !== false,
      checkedAt: r.checkedAt ?? null,
      latencyMs: Number.isFinite(r.latencyMs) ? r.latencyMs : null,
      error: r.error ?? null,
      views: arr(r.views)
        .map((v) => ({ ...v, id: str(v.id) || str(v.view), view: str(v.view) || str(v.id) }))
        .filter((v) => v.id && v.view),
    }));

  const providers = [];
  const dashboards = [];
  const toolkits = [];
  const agents = [];
  const views = [];

  // Host / built-in boards（保持既有 key/source 口径，DashboardHub 等旧消费面不破）
  const hostProvider = {
    id: "host:facet",
    kind: "host",
    name: "Facet 宿主",
    englishName: "Facet Host",
    counts: { dashboards: arr(builtins).length, toolkits: 0, agents: 0 },
  };
  providers.push(hostProvider);
  for (const board of arr(builtins)) {
    const id = String(board?.id ?? "");
    if (!id) continue;
    dashboards.push({
      // Declared boards (builtin / layer) take their spec from code, always. A spec
      // materialised into the DB in an earlier release used to win here, which froze
      // old shapes in place — the iframe group and its "embedded below" blurb kept
      // showing up long after the generator stopped producing them. These boards are
      // declarations, so the generator is the only source of truth for them.
      ...specFields({ ...board, spec: platformBoardSpec({ ...board, id, key: `builtin:${id}` }) }),
      key: `builtin:${id}`,
      id,
      dashboardId: id,
      title: String(board.title ?? id),
      description: String(board.description ?? ""),
      href: String(board.href ?? ""),
      kind: board.kind ?? "static",
      openMode: board.openMode ?? "new-tab",
      height: Number.isInteger(board.height) ? board.height : null,
      source: "builtin",
      owner: "host:facet",
      providerId: "host:facet",
      providerKind: "host",
      providerName: "Facet 宿主",
      packId: null,
      packName: null,
      version: null,
    });
  }

  // Platform layer providers + their declared capabilities
  for (const decl of layerDecls) {
    const providerId = decl.id;
    const layerDashboards = decl.dashboards
      .map((d) => ({ ...d, id: str(d.id) }))
      .filter((d) => d.id);
    const layerToolkits = decl.toolkits
      .map((t) => ({ ...t, id: str(t.id) }))
      .filter((t) => t.id);

    providers.push({
      id: providerId,
      kind: "layer",
      layerId: decl.layerId,
      name: decl.name,
      englishName: decl.englishName,
      counts: {
        dashboards: layerDashboards.length,
        toolkits: layerToolkits.length,
        agents: 0,
      },
    });

    for (const d of layerDashboards) {
      dashboards.push({
        ...specFields({
          ...d,
          // Same rule as builtin boards above: declared layer boards are generated,
          // never read back from a previously materialised spec.
          spec: platformBoardSpec({ ...d, id: `layer-${decl.layerId}-${d.id}`, key: `layer:${decl.layerId}:${d.id}` }),
        }),
        key: `layer:${decl.layerId}:${d.id}`,
        id: `layer:${decl.layerId}:${d.id}`,
        dashboardId: d.id,
        title: String(d.title ?? d.id),
        description: String(d.description ?? ""),
        href: String(d.href ?? ""),
        kind: d.kind ?? "native",
        openMode: d.openMode ?? "new-tab",
        height: Number.isInteger(d.height) ? d.height : null,
        source: "layer",
        owner: providerId,
        providerId,
        providerKind: "layer",
        providerName: decl.name,
        packId: null,
        packName: null,
        version: null,
      });
    }

    for (const t of layerToolkits) {
      toolkits.push({
        key: `layer:${decl.layerId}:${t.id}`,
        id: `layer:${decl.layerId}:${t.id}`,
        toolkitId: t.id,
        title: String(t.title ?? t.id),
        description: String(t.description ?? ""),
        packId: null,
        packName: null,
        version: null,
        source: "layer",
        owner: providerId,
        providerId,
        providerKind: "layer",
        providerName: decl.name,
        mcpServers: toolkitServerSummary(t.mcpServers),
        usedByAgents: [],
      });
    }
  }

  // Remote providers（云端只读供给方）：声明视图能力，壳层/能力目录只做投影
  for (const decl of remoteDecls) {
    const providerId = decl.id;
    providers.push({
      id: providerId,
      kind: "remote",
      name: decl.name,
      englishName: decl.englishName,
      description: decl.description,
      endpoint: decl.endpoint,
      status: decl.status,
      readOnly: decl.readOnly,
      checkedAt: decl.checkedAt,
      latencyMs: decl.latencyMs,
      error: decl.error,
      counts: {
        views: decl.views.length,
        dashboards: 0,
        toolkits: 0,
        agents: 0,
      },
    });
    for (const view of decl.views) {
      views.push({
        key: `${providerId}:view:${view.id}`,
        id: `${providerId}:${view.id}`,
        view: view.view,
        title: str(view.title) || view.view,
        description: str(view.description),
        href: str(view.href),
        openMode: str(view.openMode) || "same-tab",
        readOnly: decl.readOnly || view.readOnly !== false,
        source: "remote",
        owner: providerId,
        providerId,
        providerKind: "remote",
        providerName: decl.name,
        providerStatus: decl.status,
      });
    }
  }

  // Installed packs（装配面）：pack 及其 roles/toolkits/dashboards 都进入同一注册表
  for (const pack of normalizedPacks) {
    const packId = pack.packId;
    if (!packId) continue;
    const providerId = `pack:${packId}`;
    const packName = pack.name ?? packId;
    const version = pack.version ?? null;

    const packDashboards = arr(pack.dashboardEntries).map((d) => ({
      ...specFields(d),
      key: d.legacy ? `pack:${packId}` : `pack:${packId}:${d.id}`,
      id: d.legacy ? packId : `${packId}:${d.id}`,
      dashboardId: d.id,
      legacy: d.legacy === true,
      title: d.title ?? packName,
      description: d.description ?? `${packName} · v${version ?? "—"}`,
      packId,
      packName,
      version,
      source: "pack",
      owner: providerId,
      providerId,
      providerKind: "pack",
      providerName: packName,
      href: d.href,
      kind: "pack",
      openMode: d.openMode ?? "new-tab",
      height: Number.isInteger(d.height) ? d.height : null,
      ...(Array.isArray(d.requiredGroups) && d.requiredGroups.length > 0 ? { requiredGroups: d.requiredGroups } : {}),
    }));

    const packAgents = arr(pack.agentProfiles);

    const packToolkits = arr(pack.toolkits).map((tk) => {
      const usedBy = packAgents
        .filter((a) => Array.isArray(a.toolkits) && a.toolkits.includes(tk.id))
        .map((a) => ({
          key: `pack:${packId}:agent:${a.id}`,
          agentId: a.id,
          name: a.name ?? a.id,
        }));
      return {
        key: `pack:${packId}:${tk.id}`,
        id: `${packId}:${tk.id}`,
        toolkitId: tk.id,
        title: tk.title ?? tk.id,
        description: tk.description ?? "",
        packId,
        packName,
        version,
        source: "pack",
        owner: providerId,
        providerId,
        providerKind: "pack",
        providerName: packName,
        mcpServers: arr(tk.mcpServers).map((s) => ({
          registryName: s.registryName,
          allowTools: s.allowTools ?? null,
        })),
        usedByAgents: usedBy,
      };
    });

    for (const profile of packAgents) {
      const boundToolkits = (profile.toolkits ?? [])
        .map((id) => packToolkits.find((t) => t.toolkitId === id) ?? null)
        .filter(Boolean);
      const rbacPrincipal = `agent:${profile.id}`;
      const rbacMatch = arr(rbacLayer?.details?.agents).find((a) => a.id === profile.id) ?? null;
      agents.push({
        key: `pack:${packId}:agent:${profile.id}`,
        id: `${packId}:${profile.id}`,
        agentId: profile.id,
        kind: "role_template",
        owner: providerId,
        providerId,
        providerKind: "pack",
        providerName: packName,
        packId,
        packName,
        version,
        name: profile.name ?? profile.id,
        description: profile.description ?? "",
        persona: profile.persona ?? "",
        toolkits: boundToolkits.map((t) => ({
          key: t.key,
          toolkitId: t.toolkitId,
          title: t.title,
          owner: t.owner,
        })),
        effectiveServers: arr(profile.effectiveServers).map((s) => ({
          server: s.server,
          allowTools: s.allowTools,
          fullSurface: s.fullSurface === true,
        })),
        declaredToolCount: profile.declaredToolCount ?? 0,
        fullSurfaceServers: arr(profile.fullSurfaceServers),
        skills: arr(pack.skills).map((s) => s.name),
        memoryPolicy: pack.memoryPolicy ?? null,
        memoryGuidance: profile.memoryGuidance ?? null,
        dashboards: packDashboards.map((d) => ({
          key: d.key,
          title: d.title,
          href: d.href,
          owner: d.owner,
        })),
        serving: profile.serving ?? null,
        rbacPrincipal,
        rbac: rbacMatch
          ? {
              bound: true,
              policyCount: rbacMatch.policyCount ?? 0,
              allowedActionCount: rbacMatch.allowedActionCount ?? 0,
              tools: rbacMatch.tools ?? [],
              directPolicies: rbacMatch.directPolicies ?? [],
            }
          : { bound: false, policyCount: 0, allowedActionCount: 0, tools: [], directPolicies: [] },
        notes: [
          ...(Array.isArray(profile.resources?.toolkits) ? [] : ["该角色未声明 resources.toolkits：沿用 pack 级工具面。"]),
          ...(rbacMatch ? [] : [`RBAC 中未找到主体 ${rbacPrincipal} 的投影：角色模板与运行时主体尚未绑定。`]),
        ],
      });
    }

    providers.push({
      id: providerId,
      kind: "pack",
      packId,
      name: packName,
      version,
      description: pack.description ?? "",
      counts: {
        dashboards: packDashboards.length,
        toolkits: packToolkits.length,
        agents: packAgents.length,
        skills: arr(pack.skills).length,
        mcpBindings: arr(pack.mcpBindings).length,
      },
      memoryPolicy: pack.memoryPolicy ?? null,
    });

    dashboards.push(...packDashboards);
    toolkits.push(...packToolkits);
  }

  // Runtime principals from RBAC layer（与 pack 角色模板区分开）
  const rbacProvider = providers.find((p) => p.id === "layer:rbac");
  const runtimeAgents = arr(rbacLayer?.details?.agents).map((a) => {
    const key = `layer:rbac:agent:${a.id}`;
    const entry = {
      key,
      id: `runtime:${a.id}`,
      agentId: a.id,
      kind: "runtime",
      owner: "layer:rbac",
      providerId: "layer:rbac",
      providerKind: "layer",
      providerName: "RBAC",
      packId: null,
      packName: null,
      version: null,
      name: `agent:${a.id}`,
      description: "RBAC 投影中的运行时 Agent 主体（不是 pack 角色模板）",
      persona: "",
      toolkits: [],
      effectiveServers: [],
      declaredToolCount: 0,
      fullSurfaceServers: [],
      skills: [],
      memoryPolicy: null,
      memoryGuidance: null,
      dashboards: [],
      serving: null,
      rbacPrincipal: `agent:${a.id}`,
      rbac: {
        bound: true,
        policyCount: a.policyCount ?? 0,
        allowedActionCount: a.allowedActionCount ?? 0,
        tools: a.tools ?? [],
        directPolicies: a.directPolicies ?? [],
      },
      allowedResources: a.allowedResources ?? [],
      notes: [
        "运行时主体的放行面以 RBAC 投影为准；其工具来源需结合运行域挂载的 pack 声明核对。",
      ],
    };
    return entry;
  });
  agents.push(...runtimeAgents);
  if (rbacProvider) rbacProvider.counts.agents = runtimeAgents.length;

  // Fill dashboard counts for host/layers after all pushes (providers order stays stable)
  return {
    ok: true,
    providers,
    capabilities: {
      dashboards,
      toolkits,
      agents,
      views,
    },
    summary: {
      providers: providers.length,
      dashboards: dashboards.length,
      toolkits: toolkits.length,
      agents: agents.length,
      views: views.length,
      remoteProviders: providers.filter((p) => p.kind === "remote").length,
      remoteViews: views.filter((v) => v.source === "remote").length,
      layerDashboards: dashboards.filter((d) => d.source === "layer").length,
      packDashboards: dashboards.filter((d) => d.source === "pack").length,
      builtinDashboards: dashboards.filter((d) => d.source === "builtin").length,
      layerToolkits: toolkits.filter((t) => t.source === "layer").length,
      packToolkits: toolkits.filter((t) => t.source === "pack").length,
      roleTemplates: agents.filter((a) => a.kind === "role_template").length,
      runtimeAgents: agents.filter((a) => a.kind === "runtime").length,
    },
  };
}

/** Dashboard catalog 投影：与能力注册表同一份对象，不另算。 */
export function dashboardCatalogFromRegistry(registry) {
  return arr(registry?.capabilities?.dashboards);
}

/** Toolkit catalog 投影：与能力注册表同一份对象，不另算。 */
export function toolkitCatalogFromRegistry(registry) {
  return arr(registry?.capabilities?.toolkits);
}