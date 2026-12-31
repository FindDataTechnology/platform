// ── Facet 基础层观测面（facet-infra-observability）────────────────────────────
//
// 七个平台基础层：知库（knowledge）、永忆（memory）、RBAC、MCP、Skills、Packs、词元（ciyuan）。
// 一个原则：**同一份快照，两个读者**。人在这里看到的状态、计数、Agent 生效面与
// 缺口，和 Agent 读 `/api/infra/overview`（JSON / Markdown）得到的是同一个对象，
// 不维护两套口径，也不拿猜测补不可观测项。
//
// 每层输出同构的五段：
//   · summary        —— 可数事实（值不可得写 null，页面显示 —，不编 0）
//   · agent          —— Agent 实际看到/可调用的面（声明层与运行层分开写）
//   · human.links    —— 人类管理入口（已有管理面深链，不在这里重复造管理 UI）
//   · sources / gaps —— 数据来源与读不到的诚实说明（未配置 ≠ 空 ≠ 不可达）
//   · details        —— 该层明细（供页面与 JSON 消费；不塞进 Markdown 全文）
//
// 数据源分工：
//   · RBAC     —— 本进程 rbacStore（同 /api/rbac/* 真相源）
//   · MCP      —— 本进程 mcp catalog 取数函数（同 /api/mcp-catalog* 真相源）
//   · Skills   —— 本进程 skills catalog + 已安装 pack manifest（+ 平台 extensions 读面）
//   · Packs    —— 本进程 installed_packs（同 /api/mypacks 真相源）
//   · 知库     —— 平台/知库 HTTP 面 `/api/knowledge/*`（FACET_KNOWLEDGE_URL 可覆盖）
//   · 永忆     —— 平台 HTTP 面 `/api/memory/*`（FACET_MEMORY_URL 可覆盖）
//
// 代理读面只读：写操作（新建页面/审核/发布、晋升、策略增删）继续由各层原有管理面
// 承接；基础层页不新增第二套写入口。

import { mintChatGatewayToken } from "./chat-gateway-proxy.js";
import * as db from "../db.js";
import { visibleTo } from "./mcp-catalog.js";
import { mcpToolsForPrincipal, projectViews } from "../lib/rbac-projection.js";
import { BUILTIN_DASHBOARDS } from "./dashboard-catalog.js";
import { buildCapabilityRegistry, normalizeInstalledPacks } from "./capability-registry.js";
import { buildCloudRemoteProvider, cloudProviderConfig, probeCloudHealth } from "./cloud-provider.js";
import { buildCiyuanDoctorMarkdown, buildCiyuanLayer, inspectLocalRecipe } from "./ciyuan-observability.js";

export { normalizeInstalledPacks };

export const INFRA_LAYER_IDS = ["knowledge", "memory", "rbac", "mcp", "skills", "packs", "ciyuan"];

// Pack 看板跑在 `sandbox allow-scripts`（opaque origin）里，读取同机只读快照需要
// 类似 /api/steward-duty/overview 的无凭据 CORS 许可；认证仍由 resolveUser 把守，
// 不携带/不信任跨源凭据。
const CIYUAN_SUMMARY_CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, accept",
  "Access-Control-Allow-Credentials": "false",
};

const KNOWLEDGE_TOOLS = [
  {
    name: "search_knowledge",
    description: "按自由文本检索知识概念（与人类工作台共用同一检索核心与索引）",
    server: "fd-knowledge",
  },
  { name: "read_page", description: "按概念 id 读取一页知识正文", server: "fd-knowledge" },
  { name: "search_feed", description: "按 feed 切片检索知识概念（切片范围强制生效）", server: "fd-knowledge" },
  { name: "read_feed_page", description: "按 feed 切片读取一页知识正文（切片范围强制生效）", server: "fd-knowledge" },
];

const DEFAULT_PLATFORM_WORKSPACE = "https://platform.finddatatech.cloud";

const trimBase = (value) => String(value || "").trim().replace(/\/+$/, "");

function errorText(err) {
  return String(err?.message ?? err ?? "unknown error").slice(0, 240);
}

async function requestJson(url, { headers = {}, timeoutMs = 2800 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers, signal: controller.signal });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    return { ok: res.ok, status: res.status, data, text: text.slice(0, 300) };
  } catch (err) {
    return { ok: false, status: 0, data: null, error: errorText(err) };
  } finally {
    clearTimeout(timer);
  }
}

function upstreamAuthHeaders({ user, tokenSecret }) {
  const headers = { accept: "application/json" };
  const token = mintChatGatewayToken(user, tokenSecret);
  if (token) headers.authorization = `Bearer ${token}`;
  return headers;
}

function num(value, fallback = null) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function tally(values) {
  const out = {};
  for (const v of values) {
    const key = v === null || v === undefined || v === "" ? "unknown" : String(v);
    out[key] = (out[key] || 0) + 1;
  }
  return out;
}

// ── Installed packs 归一化（见 capability-registry.js，infra 六层与能力注册表共用）──

function flattenBindings(packs, serverMatch) {
  const out = [];
  for (const p of packs) {
    for (const b of p.mcpBindings) {
      if (serverMatch && !serverMatch(b.server)) continue;
      out.push({ packId: p.packId, packName: p.name, server: b.server, allowTools: b.allowTools });
    }
  }
  return out;
}

// ── 知库 ────────────────────────────────────────────────────────────────────

export function normalizeKnowledgePages(rawPages) {
  return (Array.isArray(rawPages) ? rawPages : [])
    .map((p) => {
      const fm = p?.frontmatter && typeof p.frontmatter === "object" ? p.frontmatter : {};
      return {
        id: String(p?.id ?? p?.path ?? "").trim(),
        title: String(p?.title ?? fm.title ?? p?.id ?? ""),
        type: String(p?.type ?? fm.type ?? ""),
        status: String(p?.status ?? fm.status ?? ""),
        trust: p?.trust ?? null,
        description: String(p?.description ?? fm.description ?? ""),
        updatedAt: p?.updatedAt ?? p?.generatedAt ?? fm?.generated?.at ?? null,
        stale: p?.stale === true || fm?.stale === true,
      };
    })
    .filter((p) => p.id);
}

function knowledgeSourceErrorState(res) {
  if (res.status === 0) return "unavailable";
  if (res.status === 404) return "unconfigured";
  return "unavailable";
}

async function buildKnowledgeLayer({
  viewer,
  packs,
  knowledgeBase,
  tokenSecret,
  workspaceUrl,
  workbenchUrl = "",
}) {
  const bindings = flattenBindings(packs, (s) => /^(fd-knowledge|knowledge)$/i.test(s));
  const baseAgent = {
    headline:
      "Agent 通过 fd-knowledge 只读 MCP 检索与读取知识；检索核心、索引与 ACL 与人类工作台同一份。",
    tools: KNOWLEDGE_TOOLS.map((t) => ({ ...t })),
    scopes: [
      { label: "调用者", value: viewer?.email ?? "—" },
      { label: "共享页范围", value: `groups: ${(viewer?.groups?.length ? viewer.groups.join(", ") : "无（仅公开 + 本人）")}` },
      { label: "写入面", value: "MCP 只读；新建/审核/发布只在 REST 工作台" },
    ],
    rows: bindings,
    notes: [
      "人类检索框（下方）调用 GET /api/infra/knowledge/search → /api/knowledge/search，与 MCP search_knowledge 共用 searchConcepts 核心。",
      "默认检索不返回 stale 页面；includeStale=true 才会带 stale 标记返回。",
      "索引未就绪时搜索报 knowledge_index_not_ready，不会用空命中冒充无结果。",
    ],
  };

  const links = [
    { label: "打开知库工作台", href: trimBase(workbenchUrl) || `${workspaceUrl}/knowledge`, kind: "external" },
    { label: "MCP 定义", href: "#/catalog?species=mcp", kind: "internal" },
  ];

  if (!knowledgeBase) {
    return {
      id: "knowledge",
      order: 0,
      name: "知库",
      englishName: "Knowledge",
      role: "事实与文档知识面：Agent 通过只读 MCP 检索、读取概念页；人在这里核对索引健康、页面状态与同一检索面的命中。",
      status: "unconfigured",
      summary: [
        { key: "pages", label: "页面", value: null, hint: "未连接知库 HTTP 面" },
        { key: "stale", label: "过期待审", value: null },
        { key: "index", label: "索引", value: "未观测" },
      ],
      agent: baseAgent,
      human: {
        links,
        notes: ["本部署未配置知库地址（FACET_KNOWLEDGE_URL / PLATFORM_INTERNAL_URL），页面不展示伪造的页面数或检索结果。"],
      },
      sources: [
        {
          id: "knowledge_http",
          label: "知库 HTTP 面 /api/knowledge/*",
          state: "unconfigured",
          detail: "未配置目标地址",
        },
      ],
      gaps: [
        {
          code: "knowledge_api_not_configured",
          message: "未配置知库 HTTP 面地址；无法核对索引健康、页面与检索结果。",
        },
      ],
      details: { pages: [], metrics: null, health: null, stale: [], searchable: false },
    };
  }

  const auth = upstreamAuthHeaders({ user: viewer, tokenSecret });
  const [healthRes, pagesRes, metricsRes, staleRes] = await Promise.all([
    requestJson(`${knowledgeBase}/api/knowledge/health`, { headers: auth }),
    requestJson(`${knowledgeBase}/api/knowledge/pages`, { headers: auth }),
    requestJson(`${knowledgeBase}/api/knowledge/metrics`, { headers: auth }),
    requestJson(`${knowledgeBase}/api/knowledge/stale?limit=50`, { headers: auth }),
  ]);

  const healthOk = healthRes.ok && healthRes.data && !healthRes.data.error;
  const pagesOk = pagesRes.ok && Array.isArray(pagesRes.data?.pages);
  const metricsOk = metricsRes.ok && metricsRes.data && !metricsRes.data.error;
  const staleOk = staleRes.ok && Array.isArray(staleRes.data?.stale);
  const pages = pagesOk ? normalizeKnowledgePages(pagesRes.data.pages) : [];
  const stale = staleOk ? normalizeKnowledgePages(staleRes.data.stale) : [];
  const metrics = metricsOk ? metricsRes.data : null;
  const health = healthOk ? healthRes.data : null;
  const fatal = !healthOk && !pagesOk;
  const partial = fatal || !healthOk || !pagesOk || !metricsOk || !staleOk;

  const pageTotal = num(metrics?.pages?.total) ?? (pagesOk ? pages.length : null);
  const sharedPages = num(metrics?.pages?.shared);
  const staleCount = staleOk ? stale.length : num(health?.stale);
  const indexRaw =
    health?.indexReady ?? health?.index?.ready ?? health?.indexStatus?.ready ?? health?.ready ?? null;
  const indexLabel = indexRaw === true ? "就绪" : indexRaw === false ? "未就绪" : "未观测";
  const errorCode = healthRes.data?.error || pagesRes.data?.error || healthRes.error || "";
  const failureStatus = fatal ? knowledgeSourceErrorState(healthRes.ok ? pagesRes : healthRes) : null;

  const summary = [
    {
      key: "pages",
      label: "页面",
      value: pageTotal,
      hint: sharedPages !== null ? `其中共享 ${sharedPages}` : null,
    },
    {
      key: "review",
      label: "已审核 / 未审核",
      value: metricsOk ? `${num(metrics?.review?.reviewed, 0)} / ${num(metrics?.review?.unreviewed, 0)}` : "—",
    },
    { key: "stale", label: "过期待审", value: staleCount },
    { key: "index", label: "索引", value: indexLabel },
  ];

  const sources = [
    {
      id: "knowledge_http",
      label: "知库 HTTP 面 /api/knowledge/*",
      state: fatal ? failureStatus : partial ? "degraded" : "ok",
      detail: fatal
        ? `health HTTP ${healthRes.status}${errorCode ? ` · ${errorCode}` : ""}`
        : `health=${healthOk ? "ok" : `HTTP ${healthRes.status}`} · pages=${pagesOk ? pages.length : `HTTP ${pagesRes.status}`} · metrics=${metricsOk ? "ok" : `HTTP ${metricsRes.status}`}`,
    },
  ];
  const gaps = [];
  if (!healthOk) gaps.push({ code: "knowledge_health_unavailable", message: `知库健康面读不到（HTTP ${healthRes.status}${healthRes.error ? ` · ${healthRes.error}` : ""}）。` });
  if (!pagesOk) gaps.push({ code: "knowledge_pages_unavailable", message: `知库页面列表读不到（HTTP ${pagesRes.status}）。` });
  if (!metricsOk) gaps.push({ code: "knowledge_metrics_unavailable", message: `知库运营指标读不到（HTTP ${metricsRes.status}）。` });
  if (!staleOk) gaps.push({ code: "knowledge_stale_unavailable", message: `知库过期待审列表读不到（HTTP ${staleRes.status}）。` });
  if (healthOk && indexRaw === false) gaps.push({ code: "knowledge_index_not_ready", message: "知库索引未就绪：Agent 搜索会返回 knowledge_index_not_ready，而不是空命中。" });

  const agent = {
    ...baseAgent,
    notes: [
      ...baseAgent.notes,
      ...(bindings.length
        ? [`已安装 pack 中对知库 MCP 的声明：${bindings.map((b) => `${b.packName}（${b.allowTools.length ? b.allowTools.join(", ") : "未限制工具"}）`).join("；")}`]
        : ["已安装 pack 未声明 fd-knowledge MCP 绑定；Agent 是否能用知库取决于其运行域是否挂载该服务。"]),
    ],
  };

  return {
    id: "knowledge",
    order: 0,
    name: "知库",
    englishName: "Knowledge",
    role: "事实与文档知识面：Agent 通过只读 MCP 检索、读取概念页；人在这里核对索引健康、页面状态与同一检索面的命中。",
    status: fatal ? failureStatus : partial ? "degraded" : "ok",
    summary,
    agent,
    human: {
      links,
      notes: ["本页只读观测；新建、审核、发布与导入仍在平台知库工作台完成。"],
    },
    sources,
    gaps,
    details: {
      pages,
      metrics,
      health: health
        ? {
            ok: health.ok ?? null,
            indexReady: indexRaw,
            errors: Array.isArray(health.errors) ? health.errors.length : num(health.errors),
            warnings: Array.isArray(health.warnings) ? health.warnings.length : num(health.warnings),
            checkedAt: health.checkedAt ?? null,
          }
        : null,
      stale,
      searchable: !fatal,
      error: fatal ? errorCode || `HTTP ${healthRes.status}` : null,
    },
  };
}

// ── 永忆 ────────────────────────────────────────────────────────────────────

export function normalizeMemoryEntries(raw) {
  const items = Array.isArray(raw) ? raw : Array.isArray(raw?.items) ? raw.items : [];
  return items
    .map((e) => ({
      path: String(e?.path ?? e?.id ?? "").trim(),
      title: String(e?.title ?? e?.path ?? ""),
      project: e?.project ?? null,
      layer: e?.layer ?? null,
      tier: e?.tier ?? null,
      type: e?.type ?? null,
      tags: Array.isArray(e?.tags) ? e.tags : [],
      ts: e?.ts ?? e?.updatedAt ?? null,
    }))
    .filter((e) => e.path || e.title);
}

export function normalizeMemoryPromotions(raw) {
  const items = Array.isArray(raw) ? raw : Array.isArray(raw?.proposals) ? raw.proposals : [];
  return items
    .map((p) => ({
      path: String(p?.path ?? "").trim(),
      title: String(p?.title ?? p?.path ?? ""),
      project: p?.project ?? null,
      currentTier: p?.current_tier ?? p?.currentTier ?? null,
      proposedTier: p?.proposed_tier ?? p?.proposedTier ?? null,
      reason: String(p?.reason ?? ""),
      proposedBy: p?.proposed_by ?? p?.proposedBy ?? null,
      proposedAt: p?.proposed_at ?? p?.proposedAt ?? null,
    }))
    .filter((p) => p.path);
}

async function buildMemoryLayer({
  viewer,
  packs,
  memoryBase,
  tokenSecret,
  workspaceUrl,
  workbenchUrl = "",
}) {
  const bindings = flattenBindings(packs, (s) => /^(fd-memory|memory|yongyi)$/i.test(s));
  const toolMap = new Map();
  for (const b of bindings) {
    for (const t of b.allowTools) {
      if (!toolMap.has(t)) toolMap.set(t, { name: t, server: b.server, packs: [] });
      toolMap.get(t).packs.push(b.packName);
    }
  }
  const tools = [...toolMap.values()].map((t) => ({
    name: t.name,
    description: `由 ${t.packs.join("、")} 声明的永忆允许工具（${t.server}）`,
    server: t.server,
  }));
  const baseAgent = {
    headline:
      "Agent 通过 fd-memory MCP 访问记忆条目；工具允许集来自已安装 pack 声明，与平台 /api/memory/entries 读面同源。",
    tools,
    scopes: [
      { label: "调用者", value: viewer?.email ?? "—" },
      { label: "记忆根", value: "owner / pack 根由运行域令牌决定（本页为 owner 读面）" },
      { label: "写入面", value: "条目写入由 Agent 工具或平台晋升手势完成" },
    ],
    rows: bindings,
    notes: [
      ...(bindings.length
        ? []
        : ["已安装 pack 未声明 fd-memory MCP 绑定；Agent 的工具面为空或由其他运行域注入。"]),
      "平台每个回合收尾的 turn_outcome L0 observation 由平台侧上报，不在本页 owner 条目读面里单独展开。",
    ],
  };
  const links = [
    { label: "打开永忆工作台", href: trimBase(workbenchUrl) || `${workspaceUrl}/memory`, kind: "external" },
    { label: "MCP 定义", href: "#/catalog?species=mcp", kind: "internal" },
  ];

  if (!memoryBase) {
    return {
      id: "memory",
      order: 1,
      name: "永忆",
      englishName: "Memory",
      role: "长期记忆面：Agent 召回/写入条目、人确认晋升；这里核对条目、待晋升队列与 Agent 允许工具。",
      status: "unconfigured",
      summary: [
        { key: "entries", label: "条目", value: null, hint: "未连接永忆 HTTP 面" },
        { key: "promotions", label: "待晋升", value: null },
        { key: "layers", label: "L0 / L1 / L2", value: "—" },
      ],
      agent: baseAgent,
      human: {
        links,
        notes: ["本部署未配置永忆地址（FACET_MEMORY_URL / PLATFORM_INTERNAL_URL），不展示伪造的记忆条目。"],
      },
      sources: [{ id: "memory_http", label: "永忆 HTTP 面 /api/memory/*", state: "unconfigured", detail: "未配置目标地址" }],
      gaps: [
        {
          code: "memory_api_not_configured",
          message: "未配置永忆 HTTP 面地址；无法核对 owner 条目、晋升队列与记忆服务健康。",
        },
      ],
      details: { entries: [], promotions: [], searchable: false },
    };
  }

  const auth = upstreamAuthHeaders({ user: viewer, tokenSecret });
  const [entriesRes, promotionsRes] = await Promise.all([
    requestJson(`${memoryBase}/api/memory/entries?limit=100`, { headers: auth }),
    requestJson(`${memoryBase}/api/memory/promotions`, { headers: auth }),
  ]);
  const upstreamCode = entriesRes.data?.code ?? entriesRes.data?.error ?? null;
  const entriesOk = entriesRes.ok && !entriesRes.data?.error;
  const unconfigured = entriesRes.status === 503 && upstreamCode === "memory_not_configured";
  const promotionOk = promotionsRes.ok && !promotionsRes.data?.error;
  const entries = entriesOk ? normalizeMemoryEntries(entriesRes.data) : [];
  const promotions = promotionOk ? normalizeMemoryPromotions(promotionsRes.data) : [];
  const layers = tally(entries.map((e) => e.layer));
  const status = unconfigured ? "unconfigured" : entriesOk ? (promotionOk ? "ok" : "degraded") : "unavailable";

  const sources = [
    {
      id: "memory_http",
      label: "永忆 HTTP 面 /api/memory/entries",
      state: entriesOk ? "ok" : unconfigured ? "unconfigured" : "unavailable",
      detail: entriesOk
        ? `返回 ${entries.length} 条（limit=100）`
        : `HTTP ${entriesRes.status}${upstreamCode ? ` · ${upstreamCode}` : ""}${entriesRes.error ? ` · ${entriesRes.error}` : ""}`,
    },
    ...(entriesOk
      ? [
          {
            id: "memory_promotions",
            label: "晋升队列 /api/memory/promotions",
            state: promotionOk ? "ok" : "degraded",
            detail: promotionOk ? `${promotions.length} 条待确认` : `HTTP ${promotionsRes.status}`,
          },
        ]
      : []),
  ];
  const gaps = [];
  if (!entriesOk) {
    gaps.push({
      code: unconfigured ? "memory_service_not_configured" : "memory_read_unavailable",
      message: unconfigured
        ? "平台侧未配置记忆服务（memory_not_configured）；永忆条目读不到。"
        : `永忆条目读面不可用（HTTP ${entriesRes.status}${upstreamCode ? ` · ${upstreamCode}` : ""}${entriesRes.error ? ` · ${entriesRes.error}` : ""}）。`,
    });
  } else if (!promotionOk) {
    gaps.push({
      code: "memory_promotions_unavailable",
      message: `永忆晋升队列不可用（HTTP ${promotionsRes.status}）；条目读面正常。`,
    });
  }

  return {
    id: "memory",
    order: 1,
    name: "永忆",
    englishName: "Memory",
    role: "长期记忆面：Agent 召回/写入条目、人确认晋升；这里核对条目、待晋升队列与 Agent 允许工具。",
    status,
    summary: [
      { key: "entries", label: "条目", value: entriesOk ? entries.length : null, hint: entriesOk ? "owner 读面（最多 100 条）" : "读不到" },
      { key: "promotions", label: "待晋升", value: promotionOk ? promotions.length : null },
      {
        key: "layers",
        label: "L0 / L1 / L2",
        value: entriesOk ? `${layers.L0 ?? 0} / ${layers.L1 ?? 0} / ${layers.L2 ?? 0}` : "—",
      },
    ],
    agent: baseAgent,
    human: {
      links,
      notes: ["本页只读观测；晋升接受/忽略、写入与团队共享授权仍在平台永忆工作台完成。"],
    },
    sources,
    gaps,
    details: { entries, promotions, searchable: entriesOk },
  };
}

// ── RBAC ────────────────────────────────────────────────────────────────────

export async function buildRbacLayer({ rbacStore, acpAgentId = "acp-chat", defaultEffect: forcedDefaultEffect = null } = {}) {
  const links = [
    { label: "打开权限与决策", href: "#/rbac", kind: "internal" },
    { label: "MCP 工具面", href: "#/catalog?species=mcp", kind: "internal" },
  ];
  if (!rbacStore) {
    return {
      id: "rbac",
      order: 2,
      name: "RBAC",
      englishName: "Agent RBAC",
      role: "Agent 权限裁决面：默认档、策略、双视图投影与裁决记录；人和 Agent 看同一份策略的两个投影。",
      status: "unavailable",
      summary: [
        { key: "policies", label: "生效策略", value: null },
        { key: "agents", label: "Agent 主体", value: null },
        { key: "default", label: "Agent 默认档", value: "—" },
      ],
      agent: {
        headline: "策略尚未读取：无法确认任何 Agent 的生效权限。",
        tools: [],
        scopes: [],
        rows: [],
        notes: ["rbacStore 未注入（仅测试或异常启动会出现）。"],
      },
      human: { links, notes: [] },
      sources: [{ id: "rbac_store", label: "rbac_policies / rbac_decisions", state: "unavailable", detail: "rbacStore 未注入" }],
      gaps: [{ code: "rbac_store_missing", message: "RBAC 存储未注入，策略与裁决不可读。" }],
      details: { settings: null, policies: [], agents: [], decisions: [] },
    };
  }

  let policies = [];
  let settings = {};
  let decisions = [];
  let defaultEffect = forcedDefaultEffect;
  const errors = [];
  try {
    const [p, s, d] = await Promise.all([
      rbacStore.livePolicies(),
      typeof rbacStore.getSettings === "function" ? rbacStore.getSettings() : Promise.resolve({}),
      typeof rbacStore.listDecisions === "function" ? rbacStore.listDecisions({ limit: 20 }) : Promise.resolve([]),
    ]);
    policies = Array.isArray(p) ? p : [];
    settings = s && typeof s === "object" ? s : {};
    decisions = Array.isArray(d) ? d : [];
  } catch (err) {
    errors.push(errorText(err));
  }
  if (!defaultEffect) {
    const fromSettings = settings?.default_effect?.value?.effect ?? settings?.default_effect?.value;
    defaultEffect =
      fromSettings === "allow" || fromSettings === "deny"
        ? fromSettings
        : typeof rbacStore.getDefaultEffect === "function"
          ? await rbacStore.getDefaultEffect().catch(() => "deny")
          : "deny";
  }
  const ok = errors.length === 0;

  const agentIds = [];
  for (const p of policies) {
    if (p?.principal?.kind === "agent" && p.principal.id) agentIds.push(String(p.principal.id));
  }
  if (acpAgentId) agentIds.push(String(acpAgentId));
  const uniqueAgentIds = [...new Set(agentIds)].sort();

  const agents = uniqueAgentIds.map((id) => {
    const principal = { kind: "agent", id };
    let projected = { resources: [] };
    let tools = [];
    try {
      projected = projectViews({ principal, policies, defaultEffect }).agent ?? { resources: [] };
      tools = mcpToolsForPrincipal({ principal, policies, serverName: "facet", defaultEffect }) ?? [];
    } catch {
      projected = { resources: [] };
      tools = [];
    }
    const directPolicies = policies
      .filter((p) => p?.principal?.kind === "agent" && p.principal.id === id)
      .map((p) => ({
        id: p.id,
        resource: p.resource,
        actions: Array.isArray(p.actions) ? p.actions : [],
        effect: p.effect,
        mode: p.mode ?? "enforce",
        note: p.note ?? null,
      }));
    return {
      id,
      policyCount: directPolicies.length,
      directPolicies,
      allowedResources: (projected.resources ?? []).map((r) => ({
        resource: r.resource,
        title: r.title,
        kind: r.kind,
        actions: (r.actions ?? []).map((a) => a.action),
        toolName: r.toolName ?? null,
      })),
      allowedActionCount: (projected.resources ?? []).reduce((n, r) => n + (r.actions?.length ?? 0), 0),
      tools: tools.map((t) => ({
        name: t.name,
        description: t.description,
        server: t["x-mcp-server"] ?? "facet",
        resource: t["x-rbac-resource"] ?? null,
        action: t["x-rbac-action"] ?? null,
      })),
    };
  });

  const normalizedPolicies = policies.map((p) => ({
    id: p.id,
    principal: p.principal ?? null,
    resource: p.resource,
    actions: Array.isArray(p.actions) ? p.actions : [],
    effect: p.effect,
    mode: p.mode ?? "enforce",
    note: p.note ?? null,
    createdBy: p.createdBy ?? p.created_by ?? null,
    createdAt: p.createdAt ?? p.created_at ?? null,
  }));
  const allowedDecisions = decisions.filter((d) => d.decision === true).length;
  const enforcedDecisions = decisions.filter((d) => d.enforced === true).length;
  const acpAgent = agents.find((a) => a.id === acpAgentId) ?? null;
  const settingsSummary = {
    defaultEffect,
    effectiveFor: { agent: defaultEffect, service: defaultEffect, user: "allow" },
    policiesDefaultMode: "enforce",
  };

  const tools = [];
  for (const a of agents) {
    for (const t of a.tools) tools.push({ ...t, principal: a.id });
  }

  return {
    id: "rbac",
    order: 2,
    name: "RBAC",
    englishName: "Agent RBAC",
    role: "Agent 权限裁决面：默认档、策略、双视图投影与裁决记录；人和 Agent 看同一份策略的两个投影。",
    status: ok ? "ok" : "unavailable",
    summary: [
      {
        key: "policies",
        label: "生效策略",
        value: ok ? normalizedPolicies.length : null,
        hint: ok ? `shadow ${normalizedPolicies.filter((p) => p.mode === "shadow").length} 条` : null,
      },
      { key: "agents", label: "Agent 主体", value: ok ? agents.length : null },
      { key: "default", label: "Agent 默认档", value: ok ? defaultEffect : "—" },
      {
        key: "decisions",
        label: "近期裁决（近 20）",
        value: ok ? `${decisions.length} 条` : null,
        hint: ok ? `放行 ${allowedDecisions} · 拦截 ${enforcedDecisions}` : null,
      },
    ],
    agent: {
      headline:
        "同一份策略经 projectViews / mcpToolsForPrincipal 投影为 Agent 能力面：未授权资源不出现在 Agent 视图；运行时写闸与工具调用共用同一个 evaluate。",
      tools,
      scopes: [
        { label: "Agent 默认档", value: `${defaultEffect}（未命中策略时生效）` },
        { label: "策略默认模式", value: "enforce（撤销即时生效，不缓存策略）" },
        { label: "人类默认档", value: "allow（显式 deny 策略仍可拦）" },
      ],
      rows: agents,
      notes: [
        `当前 ACP Agent 主体：${acpAgentId}；显式策略 ${acpAgent?.policyCount ?? 0} 条，目录投影允许动作 ${acpAgent?.allowedActionCount ?? 0} 个。`,
        "显式 fs / API 等不在资源目录里的策略单独列在 directPolicies；目录投影只覆盖 RESOURCE_CATALOG。",
        "pack allowTools 是声明面，RBAC 是放行面；两层都通过，Agent 才真正能调用。",
      ],
    },
    human: {
      links,
      notes: ["策略创建/撤销、默认档切换与动作预演仍在权限与决策页完成；本页只读观测。"],
    },
    sources: [
      {
        id: "rbac_store",
        label: "rbac_policies / rbac_decisions",
        state: ok ? "ok" : "unavailable",
        detail: ok ? `活策略 ${normalizedPolicies.length} 条 · 近期裁决 ${decisions.length} 条` : errors.join("；"),
      },
    ],
    gaps: ok ? [] : [{ code: "rbac_read_failed", message: `RBAC 读面失败：${errors.join("；")}` }],
    details: {
      settings: settingsSummary,
      policies: normalizedPolicies,
      agents,
      decisions: decisions.map((d) => ({
        at: d.at ?? null,
        principalKind: d.principalKind ?? null,
        principalId: d.principalId ?? null,
        action: d.action ?? null,
        resource: d.resource ?? null,
        verdict: d.verdict ?? null,
        decision: d.decision === true,
        enforced: d.enforced === true,
        policyId: d.policyId ?? null,
        mode: d.mode ?? null,
        reason: d.reason ?? null,
        channel: d.channel ?? null,
      })),
    },
  };
}

// ── MCP ─────────────────────────────────────────────────────────────────────

function mcpSourceRows(report) {
  const rows = [];
  // 生产路径的 mcpCatalogSource.report() 是扁平形状
  // { installed, snapshot, gateway|registry, shadowed, plugin }；单测与
  // buildInfraOverview 的注入面曾用 { sources: {...}, plugin }。两种都读，
  // 否则生产环境的「来源与缺口」只剩 plugin 一行，其他源静默丢失。
  const flat = report && typeof report === "object" ? report : {};
  const sources =
    flat.sources && typeof flat.sources === "object" && !Array.isArray(flat.sources) ? flat.sources : flat;
  const plugin = flat.plugin ?? flat.sources?.plugin;
  for (const [id, s] of Object.entries(sources || {})) {
    if (id === "plugin" || id === "shadowed" || !s || typeof s !== "object") continue;
    const state = s.state ?? "unknown";
    const extras = [];
    if (typeof s.count === "number") extras.push(`${s.count} 条`);
    if (Array.isArray(s.packs) && s.packs.length) extras.push(`packs: ${s.packs.join("、")}`);
    if (s.asOf) extras.push(`asOf ${s.asOf}`);
    if (s.reason) extras.push(s.reason);
    rows.push({
      id,
      label: `目录源 ${id}`,
      state,
      detail: extras.join(" · ") || null,
    });
  }
  if (plugin && typeof plugin === "object") {
    rows.push({
      id: "plugin",
      label: `本地目录插件 ${plugin.surface ?? "mcp-local-catalog"}`,
      state: plugin.state ?? "unknown",
      detail: [plugin.pluginId ?? null, plugin.reason ?? null].filter(Boolean).join(" · ") || null,
    });
  }
  return rows;
}

export function buildMcpLayer({ viewer, entries = [], packs = [], report = null } = {}) {
  const list = Array.isArray(entries) ? entries : [];
  const visible = list.filter((e) => visibleTo(e, viewer));
  const bindings = flattenBindings(packs);
  const bindByServer = new Map();
  for (const b of bindings) {
    if (!bindByServer.has(b.server)) bindByServer.set(b.server, []);
    bindByServer.get(b.server).push(b);
  }
  const rows = visible.map((e) => {
    const toolDetails = Array.isArray(e.toolList)
      ? e.toolList
      : Array.isArray(e.toolDetails)
        ? e.toolDetails
        : [];
    const tools = toolDetails
      .map((t) => (typeof t === "string" ? t : t?.name))
      .filter((t) => typeof t === "string" && t)
      .slice(0, 60);
    // numTools=0 from the catalog usually means "no tool snapshot carried", not
    // "a server with zero tools". Treat 0 as unobserved so the UI/Agent never
    // reads a fabricated 0; a real non-empty snapshot still reports its count.
    const numTools = num(e.numTools);
    const toolCount = tools.length || (numTools !== null && numTools > 0 ? numTools : null);
    const bound = bindByServer.get(e.name) ?? [];
    return {
      name: e.name,
      displayName: e.displayName || e.name,
      description: String(e.description ?? ""),
      endpoint: e.configTemplate?.url ?? "",
      requiredGroups: Array.isArray(e.groups) ? e.groups : [],
      toolCount,
      tools,
      boundPacks: bound,
      credentialRef: typeof e.credentialRef === "string" ? e.credentialRef : null,
      origin: bound.length ? "installed" : "catalog",
    };
  });

  const sourceRows = mcpSourceRows(report);
  const gaps = [];
  const failedSource = sourceRows.some((s) => ["failed", "unavailable"].includes(s.state));
  const pluginRow = sourceRows.find((s) => s.id === "plugin");
  for (const s of sourceRows) {
    if (s.id === "plugin") {
      if (s.state !== "active") gaps.push({ code: "mcp_local_plugin_inactive", message: `本地目录插件未激活（${s.state}）：${s.detail ?? "未装 mcp-local"}` });
    } else if (s.state !== "present" && s.state !== "ok") {
      gaps.push({
        code: `mcp_source_${s.id}_${s.state}`,
        message: `目录源 ${s.id} 状态受约束：${s.state}${s.detail ? `（${s.detail}）` : ""}`,
      });
    }
  }
  if (list.length === 0) {
    gaps.push({
      code: "mcp_catalog_empty",
      message:
        pluginRow && pluginRow.state !== "active"
          ? "没有已安装 pack 声明 MCP，且本地目录插件未激活/远程注册处未配置：目录面诚实为空。"
          : "当前没有可见的 MCP 服务；请在「素材目录 → MCP」核对来源状态。",
    });
  }
  if (rows.length === 0 && list.length > 0) {
    gaps.push({ code: "mcp_catalog_hidden", message: `目录共 ${list.length} 条，但当前身份（${viewer?.email ?? "anonymous"}）没有可见条目（受 requiredGroups 限制）。` });
  }

  const knownTools = rows.reduce((n, r) => n + (typeof r.toolCount === "number" ? r.toolCount : 0), 0);
  const declaredToolCounts = rows.filter((r) => typeof r.toolCount === "number").length;
  const boundServers = new Set(bindings.map((b) => b.server));
  const status =
    list.length > 0 || rows.length > 0
      ? failedSource
        ? "degraded"
        : "ok"
      : pluginRow && pluginRow.state !== "active"
        ? "unconfigured"
        : failedSource
          ? "unavailable"
          : "unconfigured";

  const toolRows = [];
  for (const b of bindings) {
    for (const t of b.allowTools) {
      toolRows.push({ name: t, server: b.server, packName: b.packName, packId: b.packId });
    }
  }

  return {
    id: "mcp",
    order: 3,
    name: "MCP",
    englishName: "MCP Servers",
    role: "MCP 服务面：Agent 可调用的工具来源；这里看可见服务、工具面、pack 允许集与来源是否齐全。",
    status,
    summary: [
      { key: "servers", label: "当前可见服务", value: rows.length, hint: list.length !== rows.length ? `目录共 ${list.length} 条` : null },
      {
        key: "tools",
        label: "工具面（已声明）",
        value: declaredToolCounts > 0 ? knownTools : null,
        hint: declaredToolCounts > 0 ? `${declaredToolCounts}/${rows.length} 个服务带工具数` : "未携带工具快照",
      },
      { key: "bindings", label: "被 pack 绑定的服务", value: boundServers.size },
      { key: "allowTools", label: "pack 声明允许工具", value: toolRows.length },
    ],
    agent: {
      headline:
        "Agent 可调用的 MCP = 运行域挂载的 pack 绑定服务（allowTools 声明）+ 目录可见服务；最终放行还受 RBAC 工具策略约束。",
      tools: toolRows.map((r) => ({
        name: r.name,
        server: r.server,
        description: `由 ${r.packName} 声明（pack：${r.packId}）`,
      })),
      scopes: [
        { label: "调用者可见性", value: `${viewer?.email ?? "anonymous"} · groups: ${viewer?.groups?.length ? viewer.groups.join(", ") : "无"}` },
        { label: "pack 绑定服务", value: boundServers.size ? [...boundServers].join("、") : "无" },
      ],
      rows: bindings,
      notes: [
        "MCP 目录只做只读聚合；工具面来自服务声明的 toolList/toolDetails（缺失时如实写未携带，不编 0）。",
        "allowTools 未列出的绑定表示该 pack 未限制工具清单，不代表运行时一定放行；放行以 RBAC 与运行域策略为准。",
      ],
    },
    human: {
      links: [
        { label: "打开素材目录 · MCP", href: "#/catalog?species=mcp", kind: "internal" },
        ...(rows.some((r) => /^fd-knowledge$/i.test(r.name)) ? [{ label: "知库服务条目", href: "#/infra?layer=knowledge", kind: "internal" }] : []),
      ],
      notes: ["安装/上架/凭据配置仍在目录与市场面完成；基础层页只读观测。"],
    },
    sources: sourceRows,
    gaps,
    details: { servers: rows, visibleCount: rows.length, totalCount: list.length, bindings, report },
  };
}

// ── Skills ──────────────────────────────────────────────────────────────────

export function normalizeSkillCatalogEntry(e) {
  return {
    name: String(e?.name ?? "").trim(),
    displayName: String(e?.displayName ?? e?.name ?? ""),
    description: String(e?.description ?? ""),
    version: e?.version ?? null,
    author: e?.author ?? null,
    repositoryUrl: e?.repositoryUrl ?? null,
    tags: Array.isArray(e?.tags) ? e.tags : [],
    requiredGroups: Array.isArray(e?.groups) ? e.groups : [],
    toolCount: num(e?.numTools) ?? (Array.isArray(e?.toolList) ? e.toolList.length : null),
  };
}

export function buildSkillsLayer({ viewer, entries = [], packs = [], platformSkills = null, platformState = null, platformDetail = null } = {}) {
  const list = Array.isArray(entries) ? entries : [];
  const visible = list.filter((e) => visibleTo(e, viewer));
  const catalog = visible.map(normalizeSkillCatalogEntry).filter((s) => s.name);
  const installed = [];
  for (const p of packs) {
    for (const s of p.skills) installed.push({ ...s, packId: p.packId, packName: p.name });
  }
  const platform = Array.isArray(platformSkills)
    ? platformSkills
        .map((s) => ({
          name: String(s?.name ?? "").trim(),
          description: String(s?.description ?? ""),
          source: s?.source ?? null,
          origin: s?.origin ?? null,
          enabled: s?.enabled !== false,
          locked: s?.locked === true,
        }))
        .filter((s) => s.name)
    : [];

  const merged = new Map();
  const upsert = (name, patch) => {
    const cur = merged.get(name) ?? {
      name,
      description: "",
      sources: [],
      packNames: [],
      version: null,
      tags: [],
      enabled: null,
      locked: null,
      author: null,
      repositoryUrl: null,
    };
    if (patch.description && !cur.description) cur.description = patch.description;
    if (patch.version && !cur.version) cur.version = patch.version;
    if (patch.tags?.length) cur.tags = [...new Set([...cur.tags, ...patch.tags])];
    if (patch.author && !cur.author) cur.author = patch.author;
    if (patch.repositoryUrl && !cur.repositoryUrl) cur.repositoryUrl = patch.repositoryUrl;
    if (patch.enabled !== undefined && patch.enabled !== null) cur.enabled = patch.enabled;
    if (patch.locked !== undefined && patch.locked !== null) cur.locked = patch.locked;
    for (const s of patch.sources ?? []) if (!cur.sources.includes(s)) cur.sources.push(s);
    for (const p of patch.packNames ?? []) if (!cur.packNames.includes(p)) cur.packNames.push(p);
    merged.set(name, cur);
  };
  for (const s of catalog)
    upsert(s.name, {
      description: s.description,
      version: s.version,
      tags: s.tags,
      author: s.author,
      repositoryUrl: s.repositoryUrl,
      sources: ["catalog"],
    });
  for (const s of installed)
    upsert(s.name, {
      description: s.description,
      sources: ["pack"],
      packNames: [s.packName],
    });
  for (const s of platform)
    upsert(s.name, {
      description: s.description,
      sources: ["platform"],
      enabled: s.enabled,
      locked: s.locked,
    });
  const mergedRows = [...merged.values()].sort((a, b) => a.name.localeCompare(b.name));

  const sources = [
    {
      id: "skills_catalog",
      label: "技能目录 /api/skills-catalog",
      state: list.length ? "ok" : "empty",
      detail: list.length ? `目录 ${list.length} 条，当前可见 ${catalog.length} 条` : "目录为空（见 MCP 来源报告：注册处可能未配置）",
    },
    {
      id: "pack_skills",
      label: "已安装 pack 声明的 skills",
      state: installed.length ? "ok" : "empty",
      detail: installed.length ? `${installed.length} 条，跨 ${new Set(installed.map((s) => s.packId)).size} 个 pack` : "已安装 pack 未声明 skills",
    },
    {
      id: "platform_extensions",
      label: "平台扩展技能面 /api/extensions/skills",
      state: platformState ?? "unconfigured",
      detail: platformDetail ?? (platform.length ? `${platform.length} 条（启用 ${platform.filter((s) => s.enabled).length}）` : null),
    },
  ];
  const gaps = [];
  if (!list.length) gaps.push({ code: "skills_catalog_empty", message: "技能目录为空：注册处未配置或没有可见技能；见 MCP 来源报告。" });
  if (!installed.length) gaps.push({ code: "no_pack_skills", message: "已安装 pack 没有声明 skills；Agent 侧未见 pack 注入技能。" });
  if (platformState && platformState !== "ok") {
    gaps.push({
      code: "platform_skills_unavailable",
      message: `平台扩展技能管理面不可用（${platformState}${platformDetail ? ` · ${platformDetail}` : ""}）。`,
    });
  }

  const status = mergedRows.length > 0 ? (platformState === "unavailable" ? "degraded" : "ok") : list.length || platform.length ? "degraded" : "unconfigured";

  return {
    id: "skills",
    order: 4,
    name: "Skills",
    englishName: "Skills",
    role: "技能面：平台目录、已安装 pack 声明的 skills 与平台扩展技能管理面；人在这里确认哪些技能对 Agent 可见。",
    status,
    summary: [
      { key: "effective", label: "有效技能", value: mergedRows.length, hint: "目录 ∪ pack ∪ 平台扩展" },
      { key: "catalog", label: "目录", value: catalog.length },
      { key: "pack", label: "pack 声明", value: installed.length },
      { key: "platform", label: "平台扩展", value: platformState === "ok" ? platform.length : null },
    ],
    agent: {
      headline:
        "Agent 可见的 skills = 已安装 pack 声明 + 平台扩展技能（若启用）+ 当前 harness 工作目录直接加载的 skills；本页不观测最后一项。",
      tools: [],
      scopes: [
        { label: "调用者可见目录", value: `目录 ${visible.length}/${list.length} 条` },
        { label: "pack 注入技能", value: installed.length ? installed.map((s) => `${s.name}（${s.packName}）`).join("、") : "无" },
        { label: "平台扩展技能", value: platformState === "ok" ? `${platform.length} 条，启用 ${platform.filter((s) => s.enabled).length}` : "未观测" },
      ],
      rows: installed,
      notes: [
        "单个会话工作目录里由 harness 直接加载的 skills 不在本页口径内；以对应会话的 Context 检查器/运行目录为准。",
        "目录可见性按当前身份 groups 过滤，与 /api/skills-catalog 同一规则。",
      ],
    },
    human: {
      links: [
        { label: "打开素材目录 · 技能", href: "#/catalog?species=skill", kind: "internal" },
        { label: "我的功能集", href: "#/packs?view=mine", kind: "internal" },
      ],
      notes: ["技能安装/启停/上传仍由平台扩展管理面或 pack 安装承接；本页只读观测。"],
    },
    sources,
    gaps,
    details: { catalog, installed, platform, merged: mergedRows },
  };
}

// ── Packs ───────────────────────────────────────────────────────────────────

export function buildPacksLayer({ packs = [], store = null } = {}) {
  const rows = packs;
  const totals = rows.reduce(
    (acc, p) => ({
      agents: acc.agents + p.counts.agents,
      skills: acc.skills + p.counts.skills,
      mcpBindings: acc.mcpBindings + p.counts.mcpServers,
      dashboards: acc.dashboards + p.counts.dashboards,
    }),
    { agents: 0, skills: 0, mcpBindings: 0, dashboards: 0 },
  );
  const storeReady = store?.ready !== false;
  const status = !storeReady ? "unavailable" : rows.length > 0 ? "ok" : "unconfigured";
  const gaps = [];
  if (!storeReady) gaps.push({ code: "installed_packs_store_unavailable", message: `installed_packs 存储未就绪（${store?.reason ?? "store_not_ready"}）。` });
  else if (rows.length === 0) gaps.push({ code: "no_installed_packs", message: "本部署尚未安装任何 pack；到智能体市场或「我的功能集」安装后再看。" });

  return {
    id: "packs",
    order: 5,
    name: "Packs",
    englishName: "Agent Packs",
    role: "能力打包面：一个 pack 把角色、skills、MCP 允许集与看板绑在一起；这里核对已安装内容与 Agent 将获得的声明。",
    status,
    summary: [
      { key: "packs", label: "已安装 packs", value: storeReady ? rows.length : null },
      { key: "agents", label: "角色声明", value: storeReady ? totals.agents : null },
      { key: "skills", label: "技能声明", value: storeReady ? totals.skills : null },
      { key: "mcp", label: "MCP 绑定", value: storeReady ? totals.mcpBindings : null },
    ],
    agent: {
      headline:
        "已安装 pack 随运行域注入 Agent：其中声明的角色、skills 与 MCP allowTools 构成 Agent 的能力来源；未安装不出现。",
      tools: [],
      scopes: [
        { label: "已安装 pack", value: rows.length ? rows.map((p) => p.name).join("、") : "无" },
        { label: "MCP 绑定", value: totals.mcpBindings ? `${totals.mcpBindings} 条` : "无" },
        { label: "技能声明", value: totals.skills ? `${totals.skills} 条` : "无" },
      ],
      rows: rows.map((p) => ({
        packId: p.packId,
        name: p.name,
        version: p.version,
        mcpBindings: p.mcpBindings,
        skills: p.skills,
        agents: p.agents,
        dashboards: p.dashboards,
      })),
      notes: [
        "本页读 installed_packs 事实（与 /api/mypacks 同源）；运行中会话是否已把新装 pack 重新加载，不在本页证明。",
      ],
    },
    human: {
      links: [
        { label: "我的功能集（已安装）", href: "#/packs?view=mine", kind: "internal" },
        { label: "智能体市场", href: "#/packs", kind: "internal" },
      ],
      notes: ["安装/卸载/配置仍在我的功能集与市场面完成；本页只读观测。"],
    },
    sources: [
      {
        id: "installed_packs",
        label: "installed_packs",
        state: storeReady ? "ok" : "unavailable",
        detail: storeReady ? `${rows.length} 个已安装 pack` : store?.reason ?? "store_not_ready",
      },
    ],
    gaps,
    details: { packs: rows, store: store ?? null },
  };
}

// ── 聚合与 Markdown ─────────────────────────────────────────────────────────

function platformTokenHeaders({ viewer, tokenSecret }) {
  return upstreamAuthHeaders({ user: viewer, tokenSecret });
}

export async function buildInfraOverview(deps = {}) {
  const {
    viewer = null,
    rbacStore = null,
    mcpEntriesFn = () => [],
    skillsEntriesFn = () => [],
    mcpSourcesFn = () => null,
    installedPacksFn = null,
    knowledgeBase = "",
    memoryBase = "",
    ciyuanBase = "",
    ciyuanSnapshotFn = null,
    localRecipeFn = null,
    platformBase = "",
    tokenSecret = "",
    acpAgentId = "acp-chat",
    platformWorkspace = DEFAULT_PLATFORM_WORKSPACE,
    env = process.env,
    cloudProbeFn = null,
    dbImpl = db,
    now = () => new Date(),
  } = deps;

  let rawPacks = [];
  let storeMeta = null;
  let packsError = null;
  try {
    if (typeof installedPacksFn === "function") {
      const out = await installedPacksFn();
      rawPacks = Array.isArray(out) ? out : out?.packs ?? [];
      storeMeta = out?.store ?? null;
    } else if (typeof dbImpl.isDbReady === "function" && !dbImpl.isDbReady()) {
      storeMeta = { ready: false, reason: "store_not_ready" };
    } else {
      rawPacks = dbImpl.listInstalledPacks?.() ?? [];
      storeMeta = { ready: true };
    }
  } catch (err) {
    packsError = errorText(err);
    storeMeta = { ready: false, reason: "installed_packs_unreadable" };
  }
  const packs = normalizeInstalledPacks(rawPacks);

  let mcpEntries = [];
  let skillsEntries = [];
  let mcpReport = null;
  const readErrors = {};
  try {
    mcpEntries = (await Promise.resolve(mcpEntriesFn())) ?? [];
  } catch (err) {
    readErrors.mcp = errorText(err);
  }
  try {
    skillsEntries = (await Promise.resolve(skillsEntriesFn())) ?? [];
  } catch (err) {
    readErrors.skills = errorText(err);
  }
  try {
    mcpReport = (await Promise.resolve(mcpSourcesFn())) ?? null;
  } catch {
    mcpReport = null;
  }

  const kBase = trimBase(knowledgeBase || env.FACET_KNOWLEDGE_URL || platformBase || env.PLATFORM_INTERNAL_URL);
  const mBase = trimBase(memoryBase || env.FACET_MEMORY_URL || platformBase || env.PLATFORM_INTERNAL_URL);
  const cBase = trimBase(ciyuanBase || env.FACET_CIYUAN_URL);
  const pBase = trimBase(platformBase || env.PLATFORM_INTERNAL_URL);
  const workspace = trimBase(platformWorkspace || env.FACET_PLATFORM_WORKSPACE || DEFAULT_PLATFORM_WORKSPACE);
  const knowledgeWorkbenchUrl = trimBase(env.FACET_KNOWLEDGE_WORKBENCH_URL);
  const memoryWorkbenchUrl = trimBase(env.FACET_MEMORY_WORKBENCH_URL);
  const ciyuanWorkbenchUrl = trimBase(env.FACET_CIYUAN_WORKBENCH_URL);

  // 平台扩展技能面：只有拿到 token 才尝试（避免把 401 当成「技能为空」）。
  let platformSkills = null;
  let platformState = "unconfigured";
  let platformDetail = null;
  if (!pBase) {
    platformDetail = "PLATFORM_INTERNAL_URL 未配置";
  } else if (!tokenSecret) {
    platformDetail = "MP_TOKEN_SECRET 未配置，无法代理平台技能管理面";
  } else {
    const res = await requestJson(`${pBase}/api/extensions/skills`, {
      headers: platformTokenHeaders({ viewer, tokenSecret }),
    });
    if (res.ok && Array.isArray(res.data?.skills)) {
      platformSkills = res.data.skills;
      platformState = "ok";
      platformDetail = `${platformSkills.length} 条（启用 ${platformSkills.filter((s) => s?.enabled !== false).length}）`;
    } else {
      platformState = res.status === 0 ? "unavailable" : res.status === 404 ? "unconfigured" : "unavailable";
      platformDetail = `HTTP ${res.status}${res.data?.error ? ` · ${res.data.error}` : ""}${res.error ? ` · ${res.error}` : ""}`;
    }
  }

  const [knowledge, memory, rbac, ciyuan] = await Promise.all([
    buildKnowledgeLayer({
      viewer,
      packs,
      knowledgeBase: kBase,
      tokenSecret,
      workspaceUrl: workspace,
      workbenchUrl: knowledgeWorkbenchUrl,
    }).catch((err) => ({
      id: "knowledge",
      order: 0,
      name: "知库",
      englishName: "Knowledge",
      role: "事实与文档知识面。",
      status: "unavailable",
      summary: [],
      agent: { headline: "知库观测构建失败", tools: [], scopes: [], rows: [], notes: [] },
      human: { links: [], notes: [] },
      sources: [{ id: "knowledge_http", label: "知库 HTTP 面", state: "unavailable", detail: errorText(err) }],
      gaps: [{ code: "knowledge_build_failed", message: errorText(err) }],
      details: { pages: [], metrics: null, health: null, stale: [], searchable: false },
    })),
    buildMemoryLayer({
      viewer,
      packs,
      memoryBase: mBase,
      tokenSecret,
      workspaceUrl: workspace,
      workbenchUrl: memoryWorkbenchUrl,
    }).catch((err) => ({
      id: "memory",
      order: 1,
      name: "永忆",
      englishName: "Memory",
      role: "长期记忆面。",
      status: "unavailable",
      summary: [],
      agent: { headline: "永忆观测构建失败", tools: [], scopes: [], rows: [], notes: [] },
      human: { links: [], notes: [] },
      sources: [{ id: "memory_http", label: "永忆 HTTP 面", state: "unavailable", detail: errorText(err) }],
      gaps: [{ code: "memory_build_failed", message: errorText(err) }],
      details: { entries: [], promotions: [], searchable: false },
    })),
    buildRbacLayer({ viewer, rbacStore, acpAgentId }),
    buildCiyuanLayer({
      viewer,
      packs,
      baseUrl: cBase,
      workbenchUrl: ciyuanWorkbenchUrl,
      workspaceUrl: workspace,
      snapshotFn: ciyuanSnapshotFn,
      localRecipeFn,
      env,
      now,
    }).catch((err) => ({
      id: "ciyuan",
      order: 6,
      name: "词元",
      englishName: "Ciyuan",
      role: "万星生态的 AI 能力网关（模型、搜索、语音）。",
      status: "unavailable",
      summary: [],
      agent: { headline: "词元观测构建失败", tools: [], scopes: [], rows: [], notes: [] },
      human: { links: [], notes: [] },
      sources: [{ id: "ciyuan_health", label: "词元 HTTP 面", state: "unavailable", detail: errorText(err) }],
      gaps: [{ code: "ciyuan_build_failed", message: errorText(err) }],
      details: { baseUrl: cBase || null, workbenchUrl: ciyuanWorkbenchUrl || null, endpoints: null, health: null, stats: null, ops: null, groups: [], accounts: { items: [], total: 0 }, mcpBinding: null, mcpChannels: null, localRecipe: null, doctor: null, checkedAt: null, readonly: true },
    })),
  ]);

  const mcp = buildMcpLayer({ viewer, entries: mcpEntries, packs, report: mcpReport });
  if (readErrors.mcp) mcp.gaps.push({ code: "mcp_entries_read_failed", message: `MCP 目录取数失败：${readErrors.mcp}` });
  const skills = buildSkillsLayer({
    viewer,
    entries: skillsEntries,
    packs,
    platformSkills,
    platformState,
    platformDetail,
  });
  if (readErrors.skills) skills.gaps.push({ code: "skills_entries_read_failed", message: `技能目录取数失败：${readErrors.skills}` });
  const packsLayer = buildPacksLayer({ packs, store: storeMeta });
  if (packsError) packsLayer.gaps.push({ code: "installed_packs_read_failed", message: `读取已安装 pack 失败：${packsError}` });

  const layers = [knowledge, memory, rbac, mcp, skills, packsLayer, ciyuan].sort((a, b) => a.order - b.order);
  const countStatus = (s) => layers.filter((l) => l.status === s).length;
  const generatedAt = now().toISOString();
  const visibleServers = mcp.details?.servers ?? [];
  const uniqueAgentRows = rbac.details?.agents ?? [];

  // 云端作为 remote provider 参与同一条能力装配链：默认只声明 configured，
  // 只有调用方显式提供 cloudProbeFn（HTTP 路由层传 probeCloudHealth）才探测连通性。
  // 这样单元测试不会隐式访问外网，本地页面也能如实区分已连通 / 不可达。
  const cloudCfg = cloudProviderConfig(env);
  let cloudProbeResult = null;
  if (cloudCfg.enabled && typeof cloudProbeFn === "function") {
    try {
      cloudProbeResult = await cloudProbeFn(cloudCfg.endpoint);
    } catch (err) {
      cloudProbeResult = { ok: false, error: errorText(err), checkedAt: null, latencyMs: null };
    }
  }
  const cloudProvider = buildCloudRemoteProvider({ env, probeResult: cloudProbeResult });

  const workbenchUrls = {};
  if (knowledgeWorkbenchUrl) workbenchUrls.knowledge = knowledgeWorkbenchUrl;
  if (memoryWorkbenchUrl) workbenchUrls.memory = memoryWorkbenchUrl;
  if (ciyuanWorkbenchUrl) workbenchUrls.ciyuan = ciyuanWorkbenchUrl;
  const capabilities = buildCapabilityRegistry({
    packs,
    builtins: BUILTIN_DASHBOARDS,
    workspaceUrl: workspace,
    workbenchUrls,
    rbacLayer: rbac,
    remoteProviders: [cloudProvider],
  });

  return {
    ok: true,
    schemaVersion: 2,
    generatedAt,
    viewer: viewer ? { email: viewer.email ?? null, groups: Array.isArray(viewer.groups) ? viewer.groups : [] } : null,
    links: { json: "/api/infra/overview", markdown: "/api/infra/overview.md" },
    summary: {
      total: layers.length,
      ok: countStatus("ok"),
      degraded: countStatus("degraded"),
      unconfigured: countStatus("unconfigured"),
      unavailable: countStatus("unavailable"),
      capabilities: capabilities.summary,
      agent: {
        mcpServers: visibleServers.length,
        mcpBoundServers: mcp.details?.bindings?.length ? new Set(mcp.details.bindings.map((b) => b.server)).size : 0,
        mcpAllowTools: mcp.details?.bindings?.reduce((n, b) => n + b.allowTools.length, 0) ?? 0,
        rbacAgents: uniqueAgentRows.length,
        skills: skills.details?.merged?.length ?? 0,
        packs: packsLayer.details?.packs?.length ?? 0,
        knowledgePages: knowledge.status === "unavailable" || knowledge.status === "unconfigured" ? null : (knowledge.details?.pages?.length ?? null),
        memoryEntries:
          memory.status === "unavailable" || memory.status === "unconfigured" ? null : (memory.details?.entries?.length ?? null),
      },
    },
    capabilities: capabilities.capabilities,
    capabilityProviders: capabilities.providers,
    layers,
  };
}

export function buildInfraMarkdown(overview) {
  const lines = [];
  const s = overview?.summary ?? {};
  lines.push("# Facet Infrastructure Snapshot");
  lines.push("");
  lines.push(`- Generated: ${overview?.generatedAt ?? "—"}`);
  lines.push(`- Viewer: ${overview?.viewer?.email ?? "anonymous"}${overview?.viewer?.groups?.length ? ` (groups: ${overview.viewer.groups.join(", ")})` : ""}`);
  lines.push(`- Layers: ${s.ok ?? 0} ok · ${s.degraded ?? 0} degraded · ${s.unconfigured ?? 0} unconfigured · ${s.unavailable ?? 0} unavailable (total ${s.total ?? 0})`);
  lines.push("- Read the same snapshot: `/api/infra/overview` (JSON) · `/api/infra/overview.md` (this document)");
  lines.push("");
  const a = s.agent ?? {};
  const fmt = (v) => (v === null || v === undefined ? "unobserved" : String(v));
  lines.push("## Agent-visible summary");
  lines.push("");
  lines.push(`- MCP servers visible: ${fmt(a.mcpServers)} (pack-bound servers: ${fmt(a.mcpBoundServers)}, pack-allowed tools: ${fmt(a.mcpAllowTools)})`);
  lines.push(`- RBAC agent principals: ${fmt(a.rbacAgents)}`);
  lines.push(`- Skills effective: ${fmt(a.skills)}`);
  lines.push(`- Packs installed: ${fmt(a.packs)}`);
  lines.push(`- Knowledge pages observed: ${fmt(a.knowledgePages)}`);
  lines.push(`- Memory entries observed: ${fmt(a.memoryEntries)}`);
  lines.push("");
  const caps = overview?.capabilities ?? {};
  const capSummary = s.capabilities ?? {};
  const dashboards = caps.dashboards ?? [];
  const toolkits = caps.toolkits ?? [];
  const agents = caps.agents ?? [];
  const views = caps.views ?? [];
  if (dashboards.length || toolkits.length || agents.length || views.length) {
    lines.push("## Capability registry (shared by UI and agents)");
    lines.push("");
    lines.push(`- Providers: ${fmt(capSummary.providers)} (remote ${fmt(capSummary.remoteProviders ?? 0)})`);
    lines.push(`- Dashboards: ${dashboards.length} (builtin ${fmt(capSummary.builtinDashboards)} · layer ${fmt(capSummary.layerDashboards)} · pack ${fmt(capSummary.packDashboards)})`);
    lines.push(`- Toolkits: ${toolkits.length} (layer ${fmt(capSummary.layerToolkits)} · pack ${fmt(capSummary.packToolkits)})`);
    lines.push(`- Agents: ${agents.length} (role templates ${fmt(capSummary.roleTemplates)} · runtime principals ${fmt(capSummary.runtimeAgents)})`);
    lines.push(`- Remote views (read-only): ${views.length}`);
    lines.push("");
    if (views.length) {
      lines.push("### Remote provider views (read-only)");
      for (const v of views) {
        lines.push(`- [${v.source}${v.providerStatus ? `/${v.providerStatus}` : ""}] ${v.title} — ${v.owner}${v.href ? ` → ${v.href}` : ""}${v.readOnly ? " — read-only" : ""}`);
      }
      lines.push("");
    }
    if (dashboards.length) {
      lines.push("### Dashboards");
      for (const d of dashboards) {
        lines.push(`- [${d.source}] ${d.title} — ${d.owner}${d.href ? ` → ${d.href}` : ""}`);
      }
      lines.push("");
    }
    if (toolkits.length) {
      lines.push("### Toolkits");
      for (const t of toolkits) {
        const servers = (t.mcpServers ?? [])
          .map((srv) => `${srv.registryName}${Array.isArray(srv.allowTools) ? ` [${srv.allowTools.join(", ")}]` : " [full surface]"}`)
          .join("; ");
        const used = (t.usedByAgents ?? []).map((u) => u.agentId).join(", ");
        lines.push(`- [${t.source}] ${t.title} — ${t.owner}${servers ? ` — servers: ${servers}` : ""}${used ? ` — usedByAgents: ${used}` : ""}`);
      }
      lines.push("");
    }
    if (agents.length) {
      lines.push("### Agents");
      for (const ag of agents) {
        if (ag.kind === "runtime") {
          lines.push(`- [runtime] ${ag.name} — policies: ${ag.rbac?.policyCount ?? 0}, allowed actions: ${ag.rbac?.allowedActionCount ?? 0}, tools: ${(ag.rbac?.tools ?? []).length}`);
          continue;
        }
        const face = (ag.effectiveServers ?? [])
          .map((srv) => `${srv.server}${srv.fullSurface ? " [full surface]" : ` [${(srv.allowTools ?? []).join(", ")}]`}`)
          .join("; ");
        lines.push(
          `- [role] ${ag.packId}/${ag.agentId} (${ag.packName}) — toolkits: ${(ag.toolkits ?? []).map((t) => t.toolkitId).join(", ") || "—"} — servers: ${face || "—"} — skills: ${(ag.skills ?? []).join(", ") || "—"} — rbac: ${ag.rbacPrincipal}${ag.rbac?.bound ? "" : " (not bound)"}`,
        );
      }
      lines.push("");
    }
  }
  for (const layer of overview?.layers ?? []) {
    lines.push(`## ${layer.name} (${layer.englishName}) — ${layer.status}`);
    lines.push("");
    if (layer.role) lines.push(layer.role);
    lines.push("");
    if (layer.summary?.length) {
      lines.push("### Summary");
      for (const row of layer.summary) {
        lines.push(`- ${row.label}: ${row.value === null || row.value === undefined ? "—" : row.value}${row.hint ? ` (${row.hint})` : ""}`);
      }
      lines.push("");
    }
    if (layer.agent) {
      lines.push("### Agent sees");
      if (layer.agent.headline) lines.push(layer.agent.headline);
      for (const scope of layer.agent.scopes ?? []) lines.push(`- ${scope.label}: ${scope.value}`);
      if (layer.agent.tools?.length) {
        lines.push(`- Tools (${layer.agent.tools.length}): ${layer.agent.tools.map((t) => t.name).slice(0, 40).join(", ")}${layer.agent.tools.length > 40 ? ", …" : ""}`);
      }
      for (const row of layer.agent.rows ?? []) {
        if (layer.id === "rbac") {
          lines.push(`- Agent ${row.id}: direct policies ${row.policyCount}, catalog actions ${row.allowedActionCount}, tools ${row.tools?.length ?? 0}`);
        } else if (row.server) {
          lines.push(`- Binding ${row.packName} → ${row.server}: allowTools [${(row.allowTools ?? []).join(", ")}]`);
        } else if (row.name) {
          lines.push(`- ${row.name}${row.packId ? ` (pack ${row.packId})` : ""}`);
        }
      }
      for (const note of layer.agent.notes ?? []) lines.push(`- Note: ${note}`);
      lines.push("");
    }
    if (layer.sources?.length) {
      lines.push("### Sources");
      for (const src of layer.sources) lines.push(`- ${src.label}: ${src.state}${src.detail ? ` — ${src.detail}` : ""}`);
      lines.push("");
    }
    if (layer.gaps?.length) {
      lines.push("### Gaps");
      for (const gap of layer.gaps) lines.push(`- [${gap.code}] ${gap.message}`);
      lines.push("");
    }
    const d = layer.details ?? {};
    if (layer.id === "knowledge" && d.pages?.length) {
      lines.push("### Pages (up to 30)");
      for (const p of d.pages.slice(0, 30)) lines.push(`- ${p.id} · ${p.title} · type=${p.type || "—"} status=${p.status || "—"} trust=${p.trust || "—"}${p.stale ? " stale" : ""}`);
      lines.push("");
    }
    if (layer.id === "memory" && d.entries?.length) {
      lines.push("### Memory entries (up to 30)");
      for (const e of d.entries.slice(0, 30)) lines.push(`- ${e.path} · ${e.title} · layer=${e.layer || "—"} tier=${e.tier || "—"}${e.tags?.length ? ` tags=[${e.tags.join(", ")}]` : ""}`);
      lines.push("");
    }
    if (layer.id === "rbac" && d.policies?.length) {
      lines.push("### Policies");
      for (const p of d.policies) lines.push(`- ${p.id} · ${p.principal?.kind}:${p.principal?.id} · ${p.effect} ${p.mode} · ${p.resource} [${(p.actions ?? []).join(", ")}]`);
      lines.push("");
    }
    if (layer.id === "ciyuan" && d.accounts?.items?.length) {
      lines.push("### Ciyuan accounts (up to 20)");
      for (const a of d.accounts.items.slice(0, 20)) lines.push(`- ${a.id ?? "—"} · ${a.name ?? "—"} · platform=${a.platform ?? "—"} · status=${a.status ?? "—"} · schedulable=${a.schedulable ?? "—"}`);
      lines.push("");
    }
    if (layer.id === "mcp" && d.servers?.length) {
      lines.push("### Servers (up to 60)");
      for (const srv of d.servers.slice(0, 60)) {
        const bound = srv.boundPacks?.length ? ` bound=[${srv.boundPacks.map((b) => b.packName).join(", ")}]` : "";
        lines.push(`- ${srv.name} · tools=${srv.toolCount ?? "unobserved"}${bound}${srv.description ? ` · ${srv.description.slice(0, 120)}` : ""}`);
      }
      lines.push("");
    }
    if (layer.id === "skills" && d.merged?.length) {
      lines.push("### Skills");
      for (const sk of d.merged.slice(0, 60)) lines.push(`- ${sk.name} · sources=[${sk.sources.join(", ")}]${sk.packNames?.length ? ` packs=[${sk.packNames.join(", ")}]` : ""}`);
      lines.push("");
    }
    if (layer.id === "packs" && d.packs?.length) {
      lines.push("### Installed packs");
      for (const p of d.packs) {
        lines.push(`- ${p.packId} (${p.name}) · agents=${p.counts.agents} skills=${p.counts.skills} mcp=${p.counts.mcpServers} dashboards=${p.counts.dashboards}`);
        for (const b of p.mcpBindings) lines.push(`  - MCP ${b.server}: allowTools [${b.allowTools.join(", ")}]`);
      }
      lines.push("");
    }
  }
  return `${lines.join("\n").trim()}\n`;
}

// ── 路由 ────────────────────────────────────────────────────────────────────

export function registerInfraRoutes(app, deps = {}) {
  const {
    resolveUser,
    rbacStore = null,
    mcpEntriesFn = () => [],
    skillsEntriesFn = () => [],
    mcpSourcesFn = () => null,
    installedPacksFn = null,
    acpAgentId = process.env.FACET_ACP_AGENT_ID || "acp-chat",
    platformTokenSecret = process.env.MP_TOKEN_SECRET || "",
    knowledgeBase = "",
    memoryBase = "",
    ciyuanBase = "",
    ciyuanSnapshotFn = null,
    platformBase = process.env.PLATFORM_INTERNAL_URL || "",
    platformWorkspace = process.env.FACET_PLATFORM_WORKSPACE || DEFAULT_PLATFORM_WORKSPACE,
    env = process.env,
    cloudProbeFn = probeCloudHealth,
    dbImpl = db,
    now = () => new Date(),
  } = deps;

  const requireUser = (req, res) => {
    const user = typeof resolveUser === "function" ? resolveUser(req) : null;
    if (!user) {
      res.status(401).json({ ok: false, error: "Authentication required", loginUrl: "/auth/login" });
      return null;
    }
    return user;
  };

  app.get("/api/infra/overview", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const overview = await buildInfraOverview({
        viewer: user,
        rbacStore,
        mcpEntriesFn,
        skillsEntriesFn,
        mcpSourcesFn,
        installedPacksFn,
        acpAgentId,
        tokenSecret: platformTokenSecret,
        knowledgeBase,
        memoryBase,
        ciyuanBase,
        ciyuanSnapshotFn,
        localRecipeFn: inspectLocalRecipe,
        platformBase,
        platformWorkspace,
        env,
        cloudProbeFn,
        dbImpl,
        now,
      });
      res.setHeader("Cache-Control", "no-store");
      if (String(req.query?.format ?? "").toLowerCase() === "markdown") {
        res.type("text/markdown; charset=utf-8").send(buildInfraMarkdown(overview));
        return;
      }
      res.json(overview);
    } catch (err) {
      res.status(500).json({ ok: false, error: errorText(err), code: "infra_overview_failed" });
    }
  });

  app.get("/api/infra/overview.md", async (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const overview = await buildInfraOverview({
        viewer: user,
        rbacStore,
        mcpEntriesFn,
        skillsEntriesFn,
        mcpSourcesFn,
        installedPacksFn,
        acpAgentId,
        tokenSecret: platformTokenSecret,
        knowledgeBase,
        memoryBase,
        ciyuanBase,
        ciyuanSnapshotFn,
        localRecipeFn: inspectLocalRecipe,
        platformBase,
        platformWorkspace,
        env,
        cloudProbeFn,
        dbImpl,
        now,
      });
      res.setHeader("Cache-Control", "no-store");
      res.type("text/markdown; charset=utf-8").send(buildInfraMarkdown(overview));
    } catch (err) {
      res.status(500).json({ ok: false, error: errorText(err), code: "infra_overview_failed" });
    }
  });

  // 词元只读快照：与 #/infra 第七层共用同一个 buildCiyuanLayer，不另造口径。
  const buildCiyuanLayerForRoute = async (user) => {
    let packs = [];
    try {
      const raw = typeof installedPacksFn === "function"
        ? await installedPacksFn()
        : (typeof dbImpl.listInstalledPacks === "function" ? dbImpl.listInstalledPacks() : []);
      packs = normalizeInstalledPacks(Array.isArray(raw) ? raw : raw?.packs ?? []);
    } catch { /* 绑定读不到不阻断只读快照 */ }
    const workspace = trimBase(platformWorkspace || env.FACET_PLATFORM_WORKSPACE || DEFAULT_PLATFORM_WORKSPACE);
    return buildCiyuanLayer({
      viewer: user,
      packs,
      baseUrl: trimBase(ciyuanBase || env.FACET_CIYUAN_URL),
      workbenchUrl: trimBase(env.FACET_CIYUAN_WORKBENCH_URL),
      workspaceUrl: workspace,
      snapshotFn: ciyuanSnapshotFn,
      localRecipeFn: inspectLocalRecipe,
      env,
      now,
    });
  };

  app.options("/api/infra/ciyuan/summary", (_req, res) => {
    for (const [k, v] of Object.entries(CIYUAN_SUMMARY_CORS)) res.setHeader(k, v);
    res.sendStatus(204);
  });

  app.get("/api/infra/ciyuan/summary", async (req, res) => {
    for (const [k, v] of Object.entries(CIYUAN_SUMMARY_CORS)) res.setHeader(k, v);
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const layer = await buildCiyuanLayerForRoute(user);
      res.setHeader("Cache-Control", "no-store");
      res.json({ ok: true, generatedAt: now().toISOString(), layer });
    } catch (err) {
      res.status(500).json({ ok: false, error: errorText(err), code: "ciyuan_summary_failed" });
    }
  });

  // 词元统一自检专用读面（v0.8）：与 summary.details.doctor 同源；支持 JSON / Markdown。
  const sendCiyuanDoctor = async (req, res, { forceMarkdown = false } = {}) => {
    for (const [k, v] of Object.entries(CIYUAN_SUMMARY_CORS)) res.setHeader(k, v);
    const user = requireUser(req, res);
    if (!user) return;
    try {
      const layer = await buildCiyuanLayerForRoute(user);
      res.setHeader("Cache-Control", "no-store");
      if (forceMarkdown || String(req.query?.format ?? "").toLowerCase() === "markdown") {
        res.type("text/markdown; charset=utf-8").send(buildCiyuanDoctorMarkdown(layer));
        return;
      }
      res.json({
        ok: true,
        generatedAt: now().toISOString(),
        layerStatus: layer.status,
        doctor: layer.details?.doctor ?? null,
        endpoints: layer.details?.endpoints ?? null,
        gaps: Array.isArray(layer.gaps) ? layer.gaps : [],
        readonly: true,
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: errorText(err), code: "ciyuan_doctor_failed" });
    }
  };

  app.options("/api/infra/ciyuan/doctor", (_req, res) => {
    for (const [k, v] of Object.entries(CIYUAN_SUMMARY_CORS)) res.setHeader(k, v);
    res.sendStatus(204);
  });
  app.get("/api/infra/ciyuan/doctor", (req, res) => sendCiyuanDoctor(req, res));
  app.get("/api/infra/ciyuan/doctor.md", (req, res) => sendCiyuanDoctor(req, res, { forceMarkdown: true }));

  // 知库只读代理：与 Agent MCP 共用同一检索核心的 REST 面，只放行读动作。
  const knowledgeUpstream = () => trimBase(knowledgeBase || process.env.FACET_KNOWLEDGE_URL || platformBase || process.env.PLATFORM_INTERNAL_URL);
  const proxyKnowledge = async (req, res, upstreamPath) => {
    const user = requireUser(req, res);
    if (!user) return;
    const base = knowledgeUpstream();
    if (!base) {
      res.status(503).json({ ok: false, code: "knowledge_not_configured", error: "knowledge HTTP face not configured" });
      return;
    }
    const headers = upstreamAuthHeaders({ user, tokenSecret: platformTokenSecret });
    const out = await requestJson(`${base}${upstreamPath}`, { headers, timeoutMs: 4000 });
    res.setHeader("Cache-Control", "no-store");
    if (!out.ok) {
      res.status(out.status === 404 ? 404 : 503).json({
        ok: false,
        code: "knowledge_unavailable",
        status: out.status,
        error: out.data?.error ?? out.error ?? `knowledge HTTP ${out.status}`,
      });
      return;
    }
    res.status(200).json(out.data ?? { ok: true });
  };

  app.get("/api/infra/knowledge/health", (req, res) => proxyKnowledge(req, res, "/api/knowledge/health"));
  app.get("/api/infra/knowledge/pages", (req, res) => proxyKnowledge(req, res, "/api/knowledge/pages"));
  app.get("/api/infra/knowledge/search", (req, res) => {
    const q = String(req.query?.q ?? "").trim();
    const limit = Math.max(1, Math.min(20, Number(req.query?.limit) || 10));
    if (!q) {
      res.json({ query: "", hits: [] });
      return;
    }
    const includeStale = String(req.query?.includeStale ?? "") === "true";
    const search = new URLSearchParams({ q, limit: String(limit) });
    if (includeStale) search.set("includeStale", "true");
    return proxyKnowledge(req, res, `/api/knowledge/search?${search.toString()}`);
  });
  app.get("/api/infra/knowledge/page", (req, res) => {
    const id = String(req.query?.id ?? "").trim();
    if (!id) {
      res.status(400).json({ ok: false, code: "id_required", error: "id query required" });
      return;
    }
    const encoded = id
      .split("/")
      .map((seg) => encodeURIComponent(seg))
      .join("/");
    return proxyKnowledge(req, res, `/api/knowledge/pages/${encoded}`);
  });
}
