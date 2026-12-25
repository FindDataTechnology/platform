import { lt } from "../local-i18n";

// 基础层观测面客户端（facet-infra-observability）。
// 唯一数据源：GET /api/infra/overview（JSON）与 /api/infra/overview.md（同一快照的
// Agent 可读文本）。页面与 Agent 引用同一对象，不在前端二次汇总或编造计数。

export type InfraStatus = "ok" | "degraded" | "unconfigured" | "unavailable";

export interface InfraSummaryRow {
  key: string;
  label: string;
  value: string | number | null;
  hint?: string | null;
}

export interface InfraTool {
  name: string;
  description?: string;
  server?: string;
  principal?: string;
}

export interface InfraAgentView {
  headline: string;
  tools: InfraTool[];
  scopes: { label: string; value: string }[];
  rows: Record<string, unknown>[];
  notes: string[];
}

export interface InfraLink {
  label: string;
  href: string;
  kind: "internal" | "external" | "api" | string;
}

export interface InfraSource {
  id: string;
  label: string;
  state: string;
  detail?: string | null;
}

export interface InfraGap {
  code: string;
  message: string;
}

export interface InfraLayer {
  id: "knowledge" | "memory" | "rbac" | "mcp" | "skills" | "packs" | string;
  order: number;
  name: string;
  englishName: string;
  role: string;
  status: InfraStatus;
  summary: InfraSummaryRow[];
  agent: InfraAgentView;
  human: { links: InfraLink[]; notes: string[] };
  sources: InfraSource[];
  gaps: InfraGap[];
  details: Record<string, unknown>;
}

export interface InfraCapabilityCounts {
  views?: number;
  dashboards?: number;
  toolkits?: number;
  agents?: number;
  skills?: number;
  mcpBindings?: number;
}

export interface InfraCapabilityProvider {
  id: string;
  kind: "layer" | "host" | "pack" | "remote" | string;
  layerId?: string;
  packId?: string;
  name: string;
  englishName?: string;
  version?: string | number | null;
  description?: string;
  counts: InfraCapabilityCounts;
  memoryPolicy?: Record<string, unknown> | null;
  /** remote provider: 云端端点 / 连接状态 / 只读标记 / 最近探测信息 */
  endpoint?: string;
  status?: "connected" | "configured" | "unreachable" | "disabled" | string;
  readOnly?: boolean;
  checkedAt?: string | null;
  latencyMs?: number | null;
  error?: string | null;
}

/** 云端 provider 声明的只读视图（与壳层云端入口同一份注册表投影）。 */
export interface InfraCapabilityView {
  key: string;
  id: string;
  view: string;
  title: string;
  description?: string;
  href: string;
  openMode?: string;
  readOnly: boolean;
  source: string;
  owner: string;
  providerId: string;
  providerKind: string;
  providerName: string;
  providerStatus?: string;
}

export interface InfraCapabilityDashboard {
  key: string;
  id: string;
  dashboardId?: string | null;
  legacy?: boolean;
  title: string;
  description?: string;
  href: string;
  kind?: string;
  openMode?: "new-tab" | "same-tab" | string;
  height?: number | null;
  source: "builtin" | "layer" | "pack" | string;
  owner: string;
  providerId: string;
  providerKind: string;
  providerName: string;
  packId?: string | null;
  packName?: string | null;
  version?: string | number | null;
}

export interface InfraToolkitServer {
  registryName: string;
  allowTools: string[] | null;
}

export interface InfraToolkitAgentUse {
  key: string;
  agentId: string;
  name: string;
}

export interface InfraCapabilityToolkit {
  key: string;
  id: string;
  toolkitId: string;
  title: string;
  description?: string;
  packId?: string | null;
  packName?: string | null;
  version?: string | number | null;
  source: "layer" | "pack" | string;
  owner: string;
  providerId: string;
  providerKind: string;
  providerName: string;
  mcpServers: InfraToolkitServer[];
  usedByAgents: InfraToolkitAgentUse[];
}

export interface InfraEffectiveServer {
  server: string;
  allowTools: string[] | null;
  fullSurface: boolean;
}

export interface InfraCapabilityAgentToolkitRef {
  key: string;
  toolkitId: string;
  title: string;
  owner: string;
}

export interface InfraCapabilityAgentDashboardRef {
  key: string;
  title: string;
  href: string;
  owner: string;
}

export interface InfraAgentRbacProjection {
  bound: boolean;
  policyCount: number;
  allowedActionCount: number;
  tools: unknown[];
  directPolicies: unknown[];
}

export interface InfraCapabilityAgent {
  key: string;
  id: string;
  agentId: string;
  kind: "role_template" | "runtime" | string;
  owner: string;
  providerId: string;
  providerKind: string;
  providerName: string;
  packId?: string | null;
  packName?: string | null;
  version?: string | number | null;
  name: string;
  description?: string;
  persona?: string;
  toolkits: InfraCapabilityAgentToolkitRef[];
  effectiveServers: InfraEffectiveServer[];
  declaredToolCount: number;
  fullSurfaceServers: string[];
  skills: string[];
  memoryPolicy: Record<string, unknown> | null;
  memoryGuidance: string | null;
  dashboards: InfraCapabilityAgentDashboardRef[];
  serving: Record<string, unknown> | null;
  rbacPrincipal: string;
  rbac: InfraAgentRbacProjection;
  allowedResources?: { resource?: string; actions?: string[] }[];
  notes: string[];
}

export interface InfraCapabilities {
  dashboards: InfraCapabilityDashboard[];
  toolkits: InfraCapabilityToolkit[];
  agents: InfraCapabilityAgent[];
  /** 可选以兼容旧快照；新快照包含 remote provider 声明的只读视图 */
  views?: InfraCapabilityView[];
}

export interface InfraOverview {
  ok: true;
  schemaVersion: number;
  generatedAt: string;
  viewer: { email: string | null; groups: string[] } | null;
  links: { json: string; markdown: string };
  summary: {
    total: number;
    ok: number;
    degraded: number;
    unconfigured: number;
    unavailable: number;
    capabilities?: {
      providers: number;
      dashboards: number;
      toolkits: number;
      agents: number;
      views?: number;
      remoteProviders?: number;
      remoteViews?: number;
      layerDashboards: number;
      packDashboards: number;
      builtinDashboards: number;
      layerToolkits: number;
      packToolkits: number;
      roleTemplates: number;
      runtimeAgents: number;
    };
    agent: {
      mcpServers: number;
      mcpBoundServers: number;
      mcpAllowTools: number;
      rbacAgents: number;
      skills: number;
      packs: number;
      knowledgePages: number | null;
      memoryEntries: number | null;
    };
  };
  capabilities: InfraCapabilities;
  capabilityProviders: InfraCapabilityProvider[];
  layers: InfraLayer[];
}

export interface KnowledgeSearchHit {
  id?: string;
  conceptId?: string;
  title?: string;
  name?: string;
  type?: string;
  status?: string;
  trust?: string;
  stale?: boolean;
  snippet?: string;
  description?: string;
  score?: number;
  [key: string]: unknown;
}

export interface KnowledgeSearchResponse {
  query?: string;
  hits?: KnowledgeSearchHit[];
  error?: string;
  code?: string;
}

async function readError(res: Response): Promise<string> {
  try {
    const doc = (await res.json()) as { error?: string; code?: string };
    return doc?.error || doc?.code || `HTTP ${res.status}`;
  } catch {
    return `HTTP ${res.status}`;
  }
}

function localizeInfraTree<T>(value: T): T {
  if (typeof value === "string") return lt(value) as unknown as T;
  if (Array.isArray(value)) return value.map((item) => localizeInfraTree(item)) as unknown as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) out[key] = localizeInfraTree(item);
    return out as T;
  }
  return value;
}

export async function fetchInfraOverview(opts: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {}): Promise<InfraOverview> {
  const f = opts.fetchImpl ?? fetch;
  const res = await f("/api/infra/overview", { credentials: "same-origin", cache: "no-store", signal: opts.signal });
  if (!res.ok) throw new Error(await readError(res));
  const doc = (await res.json()) as InfraOverview;
  if (!doc || doc.ok !== true || !Array.isArray(doc.layers)) throw new Error(lt("基础设施快照格式异常"));
  return localizeInfraTree(doc);
}

export async function fetchInfraMarkdown(opts: { fetchImpl?: typeof fetch } = {}): Promise<string> {
  const f = opts.fetchImpl ?? fetch;
  const res = await f("/api/infra/overview.md", { credentials: "same-origin", cache: "no-store" });
  if (!res.ok) throw new Error(await readError(res));
  return res.text();
}

export async function searchKnowledge(
  query: string,
  opts: { includeStale?: boolean; limit?: number; fetchImpl?: typeof fetch; signal?: AbortSignal } = {},
): Promise<KnowledgeSearchResponse> {
  const f = opts.fetchImpl ?? fetch;
  const params = new URLSearchParams({ q: query });
  if (opts.includeStale) params.set("includeStale", "true");
  if (opts.limit) params.set("limit", String(opts.limit));
  const res = await f(`/api/infra/knowledge/search?${params.toString()}`, {
    credentials: "same-origin",
    cache: "no-store",
    signal: opts.signal,
  });
  if (!res.ok) {
    let doc: KnowledgeSearchResponse | null = null;
    try {
      doc = (await res.json()) as KnowledgeSearchResponse;
    } catch {
      doc = null;
    }
    throw Object.assign(new Error(doc?.error || doc?.code || `HTTP ${res.status}`), { code: doc?.code });
  }
  return (await res.json()) as KnowledgeSearchResponse;
}

export async function fetchKnowledgePage(id: string, opts: { fetchImpl?: typeof fetch } = {}): Promise<Record<string, unknown>> {
  const f = opts.fetchImpl ?? fetch;
  const params = new URLSearchParams({ id });
  const res = await f(`/api/infra/knowledge/page?${params.toString()}`, {
    credentials: "same-origin",
    cache: "no-store",
  });
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as Record<string, unknown>;
}

/** 状态 → 展示文案与色彩（单页与 LayerRail 共用一套映射）。 */
export function infraStatusLabel(status: string): string {
  switch (status) {
    case "ok":
      return lt("可用");
    case "degraded":
      return lt("部分可用");
    case "unconfigured":
      return lt("未配置");
    case "unavailable":
      return lt("读不到");
    default:
      return status || lt("未知");
  }
}

export function infraStatusTone(status: string): string {
  switch (status) {
    case "ok":
      return "border-emerald-200 bg-emerald-50 text-emerald-700";
    case "degraded":
      return "border-amber-200 bg-amber-50 text-amber-700";
    case "unconfigured":
      return "border-slate-200 bg-slate-50 text-slate-600";
    case "unavailable":
      return "border-red-200 bg-red-50 text-red-700";
    default:
      return "border-border bg-muted text-muted-foreground";
  }
}

export function infraStatusDot(status: string): string {
  switch (status) {
    case "ok":
      return "bg-emerald-500";
    case "degraded":
      return "bg-amber-500";
    case "unconfigured":
      return "bg-slate-400";
    case "unavailable":
      return "bg-red-500";
    default:
      return "bg-muted-foreground";
  }
}