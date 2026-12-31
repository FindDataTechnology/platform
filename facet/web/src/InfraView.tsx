// ── 平台基础层观测台（facet-infra-observability）──────────────────────────────
//
// 七层：知库 / 永忆 / RBAC / MCP / Skills / Packs / 词元。核心不是再堆七个管理后台，
// 而是让人类一次看清三件事：
//   1. 每层现在是什么状态（可数事实 + 来源 + 缺口，未配置/空/读不到分开说）；
//   2. Agent 实际看到/可调用什么（声明面、投影面、允许集）；
//   3. 这些结论人类与 Agent 读的是同一份快照（/api/infra/overview 与 .md）。
//
// 管理动作不在这里重复造：每层顶部给出既有管理面深链（权限与决策、素材目录、
// 我的功能集、平台知库/永忆工作台）。知库额外保留一个同源检索框与页面阅读器，
// 用于当场核对「Agent 检索到的就是这些」。

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  AlertTriangle,
  Bot,
  BookOpen,
  Boxes,
  Brain,
  Check,
  ChevronRight,
  Clock,
  Coins,
  Copy,
  ExternalLink,
  FileJson,
  FileText,
  Info,
  Layers,
  Loader2,
  Package,
  Plug,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  X,
  type LucideIcon,
} from "lucide-react";
import { Container } from "./Container";
import { cn } from "@platform/core/shared/lib/utils";
import { lt, ltFmt } from "./local-i18n";
import {
  fetchInfraMarkdown,
  fetchInfraOverview,
  fetchKnowledgePage,
  infraStatusDot,
  infraStatusLabel,
  infraStatusTone,
  searchKnowledge,
  type InfraCapabilities,
  type InfraCapabilityAgent,
  type InfraCapabilityDashboard,
  type InfraCapabilityProvider,
  type InfraCapabilityToolkit,
  type InfraCapabilityView,
  type InfraEffectiveServer,
  type InfraLayer,
  type InfraOverview,
  type InfraSource,
  type KnowledgeSearchHit,
} from "./lib/infra-client";

// ── 类型（details 由后端同构 JSON 给出；这里只声明展示需要的字段）────────────

interface KnowledgePageRow {
  id: string;
  title: string;
  type: string;
  status: string;
  trust: string | null;
  description: string;
  updatedAt: string | null;
  stale: boolean;
}
interface KnowledgeDetails {
  pages: KnowledgePageRow[];
  stale: KnowledgePageRow[];
  searchable: boolean;
  error?: string | null;
  health?: { ok?: boolean | null; indexReady?: boolean | null; errors?: number | null; warnings?: number | null } | null;
  metrics?: unknown;
}

interface MemoryEntryRow {
  path: string;
  title: string;
  project: string | null;
  layer: string | null;
  tier: string | null;
  type: string | null;
  tags: string[];
  ts: string | null;
}
interface MemoryPromotionRow {
  path: string;
  title: string;
  project: string | null;
  currentTier: string | null;
  proposedTier: string | null;
  reason: string;
  proposedBy: string | null;
  proposedAt: string | null;
}
interface MemoryDetails {
  entries: MemoryEntryRow[];
  promotions: MemoryPromotionRow[];
  searchable: boolean;
}

interface RbacPolicyRow {
  id: string;
  principal: { kind?: string; id?: string } | null;
  resource: string;
  actions: string[];
  effect: string;
  mode: string;
  note?: string | null;
}
interface RbacDirectPolicy {
  id: string;
  resource: string;
  actions: string[];
  effect: string;
  mode: string;
  note?: string | null;
}
interface RbacAgentRow {
  id: string;
  policyCount: number;
  directPolicies: RbacDirectPolicy[];
  allowedResources: { resource: string; title: string; kind: string; actions: string[]; toolName: string | null }[];
  allowedActionCount: number;
  tools: { name: string; description: string; server: string; resource?: string | null; action?: string | null }[];
}
interface RbacDecisionRow {
  at: string | null;
  principalKind: string | null;
  principalId: string | null;
  action: string | null;
  resource: string | null;
  verdict: string | null;
  decision: boolean;
  enforced: boolean;
  policyId: string | null;
  mode: string | null;
  reason: string | null;
  channel: string | null;
}
interface RbacDetails {
  settings: { defaultEffect: string; effectiveFor: { agent: string; service: string; user: string }; policiesDefaultMode: string } | null;
  policies: RbacPolicyRow[];
  agents: RbacAgentRow[];
  decisions: RbacDecisionRow[];
}

interface McpBindingRow {
  packId: string;
  packName: string;
  server: string;
  allowTools: string[];
}
interface McpServerRow {
  name: string;
  displayName: string;
  description: string;
  endpoint: string;
  requiredGroups: string[];
  toolCount: number | null;
  tools: string[];
  boundPacks: McpBindingRow[];
  origin: string;
}
interface McpDetails {
  servers: McpServerRow[];
  bindings: McpBindingRow[];
  visibleCount: number;
  totalCount: number;
}

interface SkillMergedRow {
  name: string;
  description: string;
  sources: string[];
  packNames: string[];
  version: string | number | null;
  tags: string[];
  enabled: boolean | null;
  locked: boolean | null;
  author: string | null;
  repositoryUrl: string | null;
}
interface SkillsDetails {
  merged: SkillMergedRow[];
  catalog: { name: string }[];
  installed: { name: string; packName: string }[];
  platform: { name: string; enabled: boolean }[];
}

interface PackToolkitServerRef {
  registryName: string;
  allowTools: string[] | null;
}

interface PackToolkitRow {
  id: string;
  title: string;
  description: string;
  mcpServers: PackToolkitServerRef[];
}

interface PackAgentProfileRow {
  id: string;
  name: string;
  description: string;
  persona: string;
  toolkits: string[];
  effectiveServers: InfraEffectiveServer[];
  declaredToolCount: number;
  fullSurfaceServers: string[];
  memoryGuidance: string | null;
  serving: Record<string, unknown> | null;
}

interface PackDashboardDeclRow {
  id: string;
  legacy: boolean;
  title: string;
  description: string;
  href: string;
  height: number | null;
}

interface PackRow {
  packId: string;
  name: string;
  version: string | number | null;
  description: string;
  visibility: string | null;
  category: string | null;
  counts: { agents: number; skills: number; mcpServers: number; dashboards: number; commands: number; tools: number };
  mcpBindings: { server: string; allowTools: string[] }[];
  mcpServerSpecs?: PackToolkitServerRef[];
  skills: { name: string; description: string }[];
  agents: string[];
  agentProfiles?: PackAgentProfileRow[];
  dashboards: string[];
  dashboardEntries?: PackDashboardDeclRow[];
  toolkits?: PackToolkitRow[];
  memoryPolicy?: Record<string, unknown> | null;
}
interface PacksDetails {
  packs: PackRow[];
  store: { ready?: boolean; reason?: string } | null;
}

// ── 基础组件 ────────────────────────────────────────────────────────────────

const LAYER_ICONS: Record<string, LucideIcon> = {
  knowledge: BookOpen,
  memory: Brain,
  rbac: ShieldCheck,
  mcp: Plug,
  skills: Sparkles,
  packs: Package,
  ciyuan: Coins,
};

function layerIcon(id: string): LucideIcon {
  return LAYER_ICONS[id] ?? Layers;
}

function formatWhen(value: string | null | undefined): string {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
}

function shortText(value: string, max = 160): string {
  if (value.length <= max) return value;
  return `${value.slice(0, max - 1)}…`;
}

function SnippetText({ text }: { text: string }) {
  const out: ReactNode[] = [];
  const re = /<mark>([\s\S]*?)<\/mark>/g;
  let last = 0;
  let m: RegExpExecArray | null = re.exec(text);
  while (m) {
    if (m.index > last) out.push(<span key={`t-${last}`}>{text.slice(last, m.index)}</span>);
    out.push(
      <mark key={`m-${m.index}`} className="rounded-sm bg-amber-100 px-0.5 text-foreground">
        {m[1]}
      </mark>,
    );
    last = m.index + m[0].length;
    m = re.exec(text);
  }
  if (last < text.length) out.push(<span key={`t-${last}`}>{text.slice(last)}</span>);
  return <>{out}</>;
}

function sourceTone(state: string): string {
  if (["ok", "present", "active"].includes(state)) return "border-emerald-200 bg-emerald-50 text-emerald-700";
  if (["degraded"].includes(state)) return "border-amber-200 bg-amber-50 text-amber-700";
  if (["unavailable", "failed", "error"].includes(state)) return "border-red-200 bg-red-50 text-red-700";
  return "border-slate-200 bg-slate-50 text-slate-600";
}

async function copyToClipboard(text: string): Promise<void> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const el = document.createElement("textarea");
  el.value = text;
  el.setAttribute("readonly", "");
  el.style.position = "fixed";
  el.style.opacity = "0";
  document.body.appendChild(el);
  el.select();
  const ok = document.execCommand("copy");
  document.body.removeChild(el);
  if (!ok) throw new Error(lt("复制失败：剪贴板不可用"));
}

type InfraMode = "layers" | "capabilities" | "agents";

interface InfraHashState {
  mode: InfraMode;
  layer: string | null;
  pack: string | null;
  agent: string | null;
}

function readInfraHash(): InfraHashState {
  try {
    const hash = window.location.hash || "";
    const [path, query] = hash.split("?");
    if (path !== "#/infra") return { mode: "layers", layer: null, pack: null, agent: null };
    const params = new URLSearchParams(query ?? "");
    const view = params.get("view");
    const mode: InfraMode = view === "capabilities" || view === "agents" ? view : "layers";
    return {
      mode,
      layer: params.get("layer"),
      pack: params.get("pack"),
      agent: params.get("agent"),
    };
  } catch {
    return { mode: "layers", layer: null, pack: null, agent: null };
  }
}

function readLayerFromHash(): string | null {
  return readInfraHash().layer;
}

function writeInfraHash(params: Record<string, string | null | undefined>): void {
  try {
    const sp = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value) sp.set(key, value);
    }
    const query = sp.toString();
    window.history.replaceState(null, "", `#/infra${query ? `?${query}` : ""}`);
  } catch {
    /* history API unavailable → selection still works in memory */
  }
}

function StatusPill({ status, testId }: { status: string; testId?: string }) {
  return (
    <span
      data-testid={testId}
      className={cn("inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium", infraStatusTone(status))}
    >
      <span className={cn("h-1.5 w-1.5 rounded-full", infraStatusDot(status))} />
      {infraStatusLabel(status)}
    </span>
  );
}

function Card({
  title,
  subtitle,
  right,
  children,
  className,
  testId,
}: {
  title?: string;
  subtitle?: string;
  right?: ReactNode;
  children: ReactNode;
  className?: string;
  testId?: string;
}) {
  return (
    <section data-testid={testId} className={cn("min-w-0 rounded-xl border border-border bg-card", className)}>
      {(title || right) && (
        <div className="flex flex-wrap items-start justify-between gap-2 border-b border-border/70 px-4 py-3">
          <div className="min-w-0">
            {title && <h3 className="text-sm font-semibold tracking-tight">{title}</h3>}
            {subtitle && <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{subtitle}</p>}
          </div>
          {right && <div className="shrink-0">{right}</div>}
        </div>
      )}
      <div className="p-4">{children}</div>
    </section>
  );
}

function Chip({ tone = "neutral", children }: { tone?: "neutral" | "primary" | "green" | "amber" | "red"; children: ReactNode }) {
  const cls =
    tone === "primary"
      ? "border-primary/30 bg-primary/5 text-primary"
      : tone === "green"
        ? "border-emerald-200 bg-emerald-50 text-emerald-700"
        : tone === "amber"
          ? "border-amber-200 bg-amber-50 text-amber-700"
          : tone === "red"
            ? "border-red-200 bg-red-50 text-red-700"
            : "border-border bg-muted/50 text-muted-foreground";
  return <span className={cn("inline-flex max-w-full items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium", cls)}>{children}</span>;
}

function EmptyHint({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-lg border border-dashed border-border bg-muted/20 px-4 py-6 text-center text-sm leading-relaxed text-muted-foreground">
      {children}
    </div>
  );
}

function MetricTiles({ layer }: { layer: InfraLayer }) {
  const rows = layer.summary ?? [];
  if (!rows.length) return null;
  return (
    <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
      {rows.map((row) => (
        <div key={row.key} className="rounded-lg border border-border/80 bg-background/60 px-3 py-2.5">
          <div className="text-[11px] text-muted-foreground">{row.label}</div>
          <div className="mt-1 truncate text-lg font-semibold tabular-nums" title={row.value === null || row.value === undefined ? "—" : String(row.value)}>
            {row.value === null || row.value === undefined || row.value === "" ? "—" : row.value}
          </div>
          {row.hint && <div className="mt-0.5 truncate text-[11px] text-muted-foreground">{row.hint}</div>}
        </div>
      ))}
    </div>
  );
}

function HumanLinks({ layer }: { layer: InfraLayer }) {
  const links = layer.human?.links ?? [];
  if (!links.length) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {links.map((link) =>
        link.kind === "external" ? (
          <a
            key={link.href + link.label}
            href={link.href}
            target="_blank"
            rel="noreferrer"
            data-testid={`infra-link-${layer.id}-${link.href.split("/").pop() || "external"}`}
            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:border-primary/50 hover:text-primary"
          >
            {link.label}
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        ) : (
          <a
            key={link.href + link.label}
            href={link.href}
            onClick={(e) => {
              if (link.href.startsWith("#/")) {
                e.preventDefault();
                window.location.hash = link.href;
              }
            }}
            data-testid={`infra-link-${layer.id}-${link.href.replace(/[^a-z0-9]+/gi, "-")}`}
            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:border-primary/50 hover:text-primary"
          >
            {link.label}
            <ChevronRight className="h-3.5 w-3.5" />
          </a>
        ),
      )}
    </div>
  );
}

// ── 知库 ────────────────────────────────────────────────────────────────────

function KnowledgeSection({ layer }: { layer: InfraLayer }) {
  const details = (layer.details ?? {}) as unknown as KnowledgeDetails;
  const [query, setQuery] = useState("");
  const [includeStale, setIncludeStale] = useState(false);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [hits, setHits] = useState<KnowledgeSearchHit[] | null>(null);
  const [searchedQuery, setSearchedQuery] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [pageDoc, setPageDoc] = useState<Record<string, unknown> | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);
  const [pageLoading, setPageLoading] = useState(false);
  const [allPages, setAllPages] = useState(false);

  const pages = details.pages ?? [];
  const searchable = details.searchable !== false && layer.status !== "unconfigured" && layer.status !== "unavailable";

  const openPage = useCallback(async (id: string) => {
    setOpenId(id);
    setPageDoc(null);
    setPageError(null);
    setPageLoading(true);
    try {
      setPageDoc(await fetchKnowledgePage(id));
    } catch (err) {
      setPageError(String((err as { message?: string })?.message ?? err));
    } finally {
      setPageLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!openId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setOpenId(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openId]);

  const runSearch = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      const q = query.trim();
      if (!q || !searchable) return;
      setSearching(true);
      setSearchError(null);
      try {
        const out = await searchKnowledge(q, { includeStale, limit: 10 });
        setHits(Array.isArray(out.hits) ? out.hits : []);
        setSearchedQuery(q);
      } catch (err) {
        setSearchError(String((err as { message?: string }).message ?? err));
        setHits(null);
      } finally {
        setSearching(false);
      }
    },
    [includeStale, query, searchable],
  );

  const hitId = (hit: KnowledgeSearchHit) => String(hit.id ?? hit.conceptId ?? hit.path ?? "");
  const hitTitle = (hit: KnowledgeSearchHit) => String(hit.title ?? hit.name ?? hitId(hit) ?? lt("（无标题）"));
  const shownPages = allPages ? pages : pages.slice(0, 12);
  const pageBody = pageDoc
    ? String((pageDoc.body as string | undefined) ?? pageDoc.content ?? "")
    : "";
  const pageFrontmatter = pageDoc?.frontmatter && typeof pageDoc.frontmatter === "object" ? (pageDoc.frontmatter as Record<string, unknown>) : null;

  return (
    <div className="space-y-4" data-testid="infra-knowledge-body">
      <Card
        title={lt("同源检索（人类与 Agent 共用同一检索核心）")}
        subtitle={lt("调用 GET /api/infra/knowledge/search → 平台 /api/knowledge/search；与 MCP search_knowledge 走同一个 searchConcepts 核心与索引。")}
      >
        {searchable ? (
          <>
            <form onSubmit={runSearch} className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-[220px] flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <input
                  data-testid="infra-knowledge-search-input"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={lt("输入与 Agent 相同的检索词，例如：权限 规则 发布")}
                  className="h-9 w-full rounded-md border border-border bg-background pl-9 pr-3 text-sm outline-none focus:border-primary"
                />
              </div>
              <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                <input type="checkbox" checked={includeStale} onChange={(e) => setIncludeStale(e.target.checked)} />
                {lt("含 stale 页面")}
              </label>
              <button
                type="submit"
                data-testid="infra-knowledge-search-submit"
                disabled={searching || !query.trim()}
                className="inline-flex h-9 items-center gap-1.5 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground disabled:opacity-50"
              >
                {searching ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
                {lt("检索")}
              </button>
            </form>
            {searchError && (
              <div className="mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700" data-testid="infra-knowledge-search-error">
                {lt("检索失败：")}{searchError}
              </div>
            )}
            {hits !== null && (
              <div className="mt-3 space-y-1.5" data-testid="infra-knowledge-search-results">
                <div className="text-xs text-muted-foreground">
                  {lt("「")}{searchedQuery}{lt("」命中")} {hits.length} {lt("条")}{includeStale ? lt("（含 stale）") : lt("（默认不含 stale）")}{lt("；Agent 检索看到的同一批概念受相同 ACL 约束。")}
                </div>
                {hits.length === 0 ? (
                  <EmptyHint>{lt("没有命中。试换关键词；若索引未就绪，上面会提示 knowledge_index_not_ready。")}</EmptyHint>
                ) : (
                  hits.map((hit) => (
                    <button
                      key={[hitId(hit), hitTitle(hit), hit.type ?? "", hit.path ?? "", hit.snippet ?? ""].join("|")}
                      type="button"
                      data-testid="infra-knowledge-hit"
                      onClick={() => hitId(hit) && openPage(hitId(hit))}
                      className="flex w-full items-start gap-2 rounded-lg border border-border/80 bg-background px-3 py-2 text-left transition-colors hover:border-primary/40"
                    >
                      <BookOpen className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-1.5">
                          <span className="text-sm font-medium">{hitTitle(hit)}</span>
                          {hit.type && <Chip>{String(hit.type)}</Chip>}
                          {hit.trust && <Chip>{String(hit.trust)}</Chip>}
                          {hit.status && <Chip>{String(hit.status)}</Chip>}
                          {hit.stale === true && <Chip tone="amber">stale</Chip>}
                        </span>
                        <span className="mt-0.5 block truncate font-mono text-[11px] text-muted-foreground">{hitId(hit)}</span>
                        {typeof hit.snippet === "string" && hit.snippet && (
                          <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">
                            <SnippetText text={hit.snippet} />
                          </span>
                        )}
                      </span>
                    </button>
                  ))
                )}
              </div>
            )}
          </>
        ) : (
          <EmptyHint>
            {details.error
              ? ltFmt("知库读面不可用（{{0}}）：不展示检索框，避免给出「能搜但搜不到」的假象。", [details.error])
              : lt("本部署未连接知库 HTTP 面：不展示伪造的检索结果与页面数。")}
          </EmptyHint>
        )}
      </Card>

      <Card
        title={ltFmt("页面清单{{0}}", [pages.length ? ltFmt("（{{0}}）", [pages.length]) : ""])}
        subtitle={lt("listAllConcepts 读面：类型、生命周期、信任分层与过期状态；点一行查看正文。")}
        right={
          pages.length > 12 ? (
            <button
              type="button"
              data-testid="infra-knowledge-show-all"
              onClick={() => setAllPages((v) => !v)}
              className="text-xs font-medium text-primary hover:underline"
            >
              {allPages ? lt("收起") : ltFmt("显示全部 {{0}}", [pages.length])}
            </button>
          ) : null
        }
      >
        {pages.length === 0 ? (
          <EmptyHint>
            {layer.status === "ok"
              ? lt("知库服务可达，但当前读面没有页面（不是「读不到」）。")
              : lt("当前读不到知库页面；右侧「来源与缺口」列出了具体原因。")}
          </EmptyHint>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-left text-sm" data-testid="infra-knowledge-pages">
              <thead className="text-[11px] uppercase tracking-wide text-muted-foreground">
                <tr className="border-b border-border">
                  <th className="py-2 pr-3 font-medium">{lt("页面")}</th>
                  <th className="py-2 pr-3 font-medium">{lt("类型")}</th>
                  <th className="py-2 pr-3 font-medium">{lt("状态")}</th>
                  <th className="py-2 pr-3 font-medium">{lt("信任")}</th>
                  <th className="py-2 font-medium">{lt("标记")}</th>
                </tr>
              </thead>
              <tbody>
                {shownPages.map((p) => (
                  <tr
                    key={p.id}
                    onClick={() => openPage(p.id)}
                    data-testid="infra-knowledge-page-row"
                    className="cursor-pointer border-b border-border/50 transition-colors last:border-0 hover:bg-muted/40"
                  >
                    <td className="max-w-[320px] py-2 pr-3">
                      <div className="truncate font-medium">{p.title || p.id}</div>
                      <div className="truncate font-mono text-[11px] text-muted-foreground">{p.id}</div>
                    </td>
                    <td className="py-2 pr-3">{p.type || "—"}</td>
                    <td className="py-2 pr-3">{p.status || "—"}</td>
                    <td className="py-2 pr-3">{p.trust || "—"}</td>
                    <td className="py-2">
                      {p.stale ? <Chip tone="amber">stale</Chip> : <Chip>—</Chip>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {openId && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="infra-knowledge-page-title"
          onClick={() => setOpenId(null)}
        >
          <div
            className="flex max-h-[85vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-border bg-background shadow-xl"
            data-testid="infra-knowledge-page-modal"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
              <div className="min-w-0">
                <div className="text-xs text-muted-foreground">{lt("知库页面")}</div>
                <h3 id="infra-knowledge-page-title" className="truncate text-lg font-semibold">{String(pageDoc?.title ?? openId)}</h3>
                <div className="truncate font-mono text-[11px] text-muted-foreground">{String(pageDoc?.id ?? openId)}</div>
              </div>
              <button
                type="button"
                data-testid="infra-knowledge-page-close"
                onClick={() => setOpenId(null)}
                className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                aria-label={lt("关闭")}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-auto px-5 py-4">
              {pageLoading ? (
                <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" /> {lt("读取正文…")}
                </div>
              ) : pageError ? (
                <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{pageError}</div>
              ) : (
                <>
                  {pageFrontmatter && (
                    <div className="mb-3 space-y-1.5">
                      <div className="flex flex-wrap gap-1.5">
                        {typeof pageDoc?.type === "string" && pageDoc.type && <Chip tone="primary">{pageDoc.type}</Chip>}
                        {typeof pageDoc?.status === "string" && pageDoc.status && <Chip>{pageDoc.status}</Chip>}
                        {typeof pageDoc?.trust === "string" && pageDoc.trust && <Chip>{pageDoc.trust}</Chip>}
                        {typeof pageDoc?.verifiedAt === "string" && pageDoc.verifiedAt && <Chip>verified {formatWhen(pageDoc.verifiedAt)}</Chip>}
                      </div>
                      {typeof pageFrontmatter.description === "string" && pageFrontmatter.description && (
                        <p className="text-sm text-muted-foreground">{pageFrontmatter.description}</p>
                      )}
                    </div>
                  )}
                  <pre className="whitespace-pre-wrap break-words font-mono text-[12.5px] leading-relaxed text-foreground">
                    {pageBody || JSON.stringify(pageDoc, null, 2)}
                  </pre>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── 永忆 ────────────────────────────────────────────────────────────────────

function MemorySection({ layer }: { layer: InfraLayer }) {
  const details = (layer.details ?? {}) as unknown as MemoryDetails;
  const [filter, setFilter] = useState("");
  const entries = details.entries ?? [];
  const promotions = details.promotions ?? [];
  const needle = filter.trim().toLowerCase();
  const shown = useMemo(
    () =>
      entries.filter((e) =>
        !needle
          ? true
          : [e.title, e.path, e.project ?? "", e.layer ?? "", e.tier ?? "", e.tags.join(" ")].join(" ").toLowerCase().includes(needle),
      ),
    [entries, needle],
  );

  if (!details.searchable && entries.length === 0) {
    return (
      <Card title={lt("记忆条目")} subtitle={lt("owner 读面 /api/memory/entries（与平台永忆面板同一代理）")}>
        <EmptyHint>
          {layer.status === "unconfigured"
            ? lt("永忆服务未配置或未连接：这里不展示伪造条目。右侧「Agent 看到的是什么」仍列出已安装 pack 对 fd-memory 工具的声明。")
            : lt("永忆读面不可用；右侧「来源与缺口」列出真实原因。")}
        </EmptyHint>
      </Card>
    );
  }

  return (
    <div className="space-y-4" data-testid="infra-memory-body">
      <Card
        title={ltFmt("记忆条目（{{0}}）", [entries.length])}
        subtitle={lt("owner 范围读面（最多 100 条）；层级/标签/时间与 Agent 访问的条目同源。")}
        right={
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              data-testid="infra-memory-filter"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={lt("过滤条目…")}
              className="h-8 w-44 rounded-md border border-border bg-background pl-8 pr-2 text-xs outline-none focus:border-primary"
            />
          </div>
        }
      >
        {shown.length === 0 ? (
          <EmptyHint>{entries.length === 0 ? lt("当前没有 owner 可见的记忆条目（服务可达但为空）。") : lt("没有匹配过滤条件的条目。")}</EmptyHint>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[620px] text-left text-sm" data-testid="infra-memory-entries">
              <thead className="text-[11px] uppercase tracking-wide text-muted-foreground">
                <tr className="border-b border-border">
                  <th className="py-2 pr-3 font-medium">{lt("条目")}</th>
                  <th className="py-2 pr-3 font-medium">{lt("层级")}</th>
                  <th className="py-2 pr-3 font-medium">tier</th>
                  <th className="py-2 pr-3 font-medium">{lt("标签")}</th>
                  <th className="py-2 font-medium">{lt("时间")}</th>
                </tr>
              </thead>
              <tbody>
                {shown.slice(0, 60).map((e) => (
                  <tr key={e.path || e.title} className="border-b border-border/50 last:border-0">
                    <td className="max-w-[300px] py-2 pr-3">
                      <div className="truncate font-medium">{e.title || e.path}</div>
                      <div className="truncate font-mono text-[11px] text-muted-foreground">{e.path}</div>
                    </td>
                    <td className="py-2 pr-3">{e.layer ? <Chip tone="primary">{e.layer}</Chip> : "—"}</td>
                    <td className="py-2 pr-3">{e.tier || "—"}</td>
                    <td className="max-w-[200px] py-2 pr-3">
                      <div className="flex flex-wrap gap-1">{(e.tags ?? []).slice(0, 4).map((t) => <Chip key={t}>{t}</Chip>)}</div>
                    </td>
                    <td className="whitespace-nowrap py-2 text-xs text-muted-foreground">{formatWhen(e.ts)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {shown.length > 60 && <div className="mt-2 text-xs text-muted-foreground">{lt("仅显示前 60 条；用过滤框收窄。")}</div>}
          </div>
        )}
      </Card>

      <Card title={ltFmt("待确认晋升（{{0}}）", [promotions.length])} subtitle={lt("AI 只提议、人确认；晋升手势仍在平台永忆工作台执行。")}>
        {promotions.length === 0 ? (
          <EmptyHint>{lt("当前没有待确认的晋升提议。")}</EmptyHint>
        ) : (
          <div className="space-y-2" data-testid="infra-memory-promotions">
            {promotions.map((p) => (
              <div key={p.path} className="rounded-lg border border-border/80 bg-background px-3 py-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium">{p.title || p.path}</span>
                  <Chip>{p.currentTier || "—"} → {p.proposedTier || "—"}</Chip>
                  {p.project && <Chip>project: {p.project}</Chip>}
                </div>
                <div className="mt-1 truncate font-mono text-[11px] text-muted-foreground">{p.path}</div>
                {p.reason && <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{shortText(p.reason, 220)}</p>}
                <div className="mt-1 text-[11px] text-muted-foreground">
                  {lt("提议者")} {p.proposedBy || "—"} · {formatWhen(p.proposedAt)}
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}

// ── 词元（Ciyuan）────────────────────────────────────────────────────────────

interface CiyuanDetails {
  baseUrl?: string | null;
  workbenchUrl?: string | null;
  health?: { ok: boolean; status: number; error?: string | null } | null;
  stats?: Record<string, number | null> | null;
  ops?: { healthScore?: number | null; sla?: number | null; errorRate?: number | null; requestCountTotal?: number | null } | null;
  groups?: Array<{ id?: number | null; name?: string | null; platform?: string | null; status?: string | null; rateMultiplier?: number | null }>;
  accounts?: {
    total?: number;
    items?: Array<{
      id?: number | null;
      name?: string | null;
      platform?: string | null;
      type?: string | null;
      status?: string | null;
      schedulable?: boolean | null;
      priority?: number | null;
    }>;
  };
  mcpBinding?: { bound?: boolean; servers?: string[]; tools?: Array<{ name: string; server: string }> } | null;
  checkedAt?: string | null;
  readonly?: boolean;
}

function CiyuanSection({ layer, onRefresh }: { layer: InfraLayer; onRefresh?: () => void }) {
  const details = (layer.details ?? {}) as CiyuanDetails;
  const baseUrl = details.baseUrl ?? "";
  const groups = details.groups ?? [];
  const accounts = details.accounts?.items ?? [];
  const stats = details.stats ?? null;
  const mcpBinding = details.mcpBinding ?? null;

  if (!baseUrl) {
    return (
      <Card title={lt("词元只读观测")} subtitle={lt("FACET 第七层：只读纳管，写操作回词元工作台")}>
        <EmptyHint>
          {layer.status === "unconfigured"
            ? lt("未配置词元地址：设置 FACET_CIYUAN_URL（本地可运行 sub2api/deploy/facet-local.sh up）后重新连接；这里不展示伪造的词元数据。")
            : lt("词元读面未配置；右侧「来源与缺口」列出真实原因。")}
        </EmptyHint>
      </Card>
    );
  }

  return (
    <div className="space-y-4" data-testid="infra-ciyuan-body">
      <Card
        title={lt("词元只读观测")}
        subtitle={
          details.readonly
            ? ltFmt("只读纳管 · {{0}} · {{1}}", [baseUrl, formatWhen(details.checkedAt)])
            : ltFmt("词元服务 · {{0}} · {{1}}", [baseUrl, formatWhen(details.checkedAt)])
        }
        right={
          onRefresh ? (
            <button
              type="button"
              data-testid="infra-ciyuan-refresh"
              onClick={onRefresh}
              className="inline-flex items-center gap-1 rounded-md border border-border px-2.5 py-1.5 text-xs font-medium hover:border-primary/50 hover:text-primary"
            >
              <RefreshCw className="h-3.5 w-3.5" /> {lt("刷新")}
            </button>
          ) : undefined
        }
      >
        {!stats ? (
          <EmptyHint>
            {details.health?.ok
              ? lt("词元健康可达，但管理只读面不可用（未配置读取凭据或管理读面报错）；本页不编造账号、用量或余额。")
              : lt("词元当前不可达；右侧「来源与缺口」列出真实原因。")}
          </EmptyHint>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <Chip tone="green">{lt("只读")}</Chip>
              <span>{lt("词元独立进程；FACET 不复制计费/用量真源，不在此修改账号或 Key。")}</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[560px] text-left text-sm" data-testid="infra-ciyuan-accounts">
                <thead className="text-[11px] uppercase tracking-wide text-muted-foreground">
                  <tr className="border-b border-border">
                    <th className="py-2 pr-3 font-medium">{lt("账号")}</th>
                    <th className="py-2 pr-3 font-medium">{lt("平台")}</th>
                    <th className="py-2 pr-3 font-medium">{lt("状态")}</th>
                    <th className="py-2 pr-3 font-medium">{lt("可调度")}</th>
                    <th className="py-2 font-medium">{lt("优先级")}</th>
                  </tr>
                </thead>
                <tbody>
                  {accounts.slice(0, 20).map((a) => (
                    <tr key={`${a.id ?? a.name}`} className="border-b border-border/50 last:border-0">
                      <td className="max-w-[260px] py-2 pr-3">
                        <div className="truncate font-medium">{a.name || `#${a.id ?? "—"}`}</div>
                        <div className="truncate font-mono text-[11px] text-muted-foreground">{a.type || "—"}</div>
                      </td>
                      <td className="py-2 pr-3">{a.platform || "—"}</td>
                      <td className="py-2 pr-3">
                        <Chip tone={a.status === "active" ? "green" : a.status === "error" ? "red" : "neutral"}>{a.status || "—"}</Chip>
                      </td>
                      <td className="py-2 pr-3">{a.schedulable === true ? lt("是") : a.schedulable === false ? lt("否") : "—"}</td>
                      <td className="py-2 pr-3 tabular-nums">{a.priority ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {accounts.length === 0 && <EmptyHint>{lt("词元在线，但当前没有可读的账号池记录。")}</EmptyHint>}
            {Number(details.accounts?.total ?? 0) > accounts.length && (
              <div className="text-xs text-muted-foreground">{ltFmt("共 {{0}} 个账号，仅显示前 {{1}} 个；完整列表请前往词元工作台。", [details.accounts?.total ?? 0, accounts.length])}</div>
            )}
          </div>
        )}
      </Card>

      <div className="grid gap-4 md:grid-cols-2">
        <Card title={ltFmt("分组（{{0}}）", [groups.length])} subtitle={lt("仅展示名称、平台、状态与倍率；不在此修改配置。")}>
          {groups.length === 0 ? (
            <EmptyHint>{lt("当前没有可读的分组（或管理读面不可用）。")}</EmptyHint>
          ) : (
            <div className="space-y-2" data-testid="infra-ciyuan-groups">
              {groups.slice(0, 12).map((g) => (
                <div key={`${g.id ?? g.name}`} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/80 bg-background px-3 py-2">
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium">{g.name || `#${g.id ?? "—"}`}</div>
                    <div className="text-[11px] text-muted-foreground">{g.platform || "—"} · ×{g.rateMultiplier ?? "—"}</div>
                  </div>
                  <Chip tone={g.status === "active" ? "green" : "neutral"}>{g.status || "—"}</Chip>
                </div>
              ))}
              {groups.length > 12 && <div className="text-xs text-muted-foreground">{ltFmt("仅显示前 12 个，共 {{0}} 个。", [groups.length])}</div>}
            </div>
          )}
        </Card>

        <Card title={lt("治理边界")} subtitle={lt("与架构口径对齐：词元保持独立服务")}>
          <ul className="space-y-2 text-sm leading-relaxed text-muted-foreground">
            <li>{lt("• 词元是独立服务，FACET 只按契约只读纳管，不把进程与数据并入 FACET。")}</li>
            <li>{lt("• 账号、余额、Key、语音凭证等写动作仍在词元工作台完成。")}</li>
            <li>{lt("• 词元计量与账单真源仍在词元内部；本层不维护第二套计费数据。")}</li>
            <li>
              {mcpBinding?.bound
                ? ltFmt("• 只读 MCP 桥接已声明：{{0}}（{{1}} 个只读工具；仅当会话工具面实际出现才可调用，写操作仍回词元工作台）。", [
                    (mcpBinding.servers ?? []).join(", "),
                    (mcpBinding.tools ?? []).length,
                  ])
                : lt("• 只读 MCP 桥接尚未声明绑定；写操作仍回词元工作台。")}
            </li>
          </ul>
        </Card>
      </div>
    </div>
  );
}

// ── RBAC ────────────────────────────────────────────────────────────────────

function RbacSection({ layer }: { layer: InfraLayer }) {
  const details = (layer.details ?? {}) as unknown as RbacDetails;
  const settings = details.settings;
  const policies = details.policies ?? [];
  const agents = details.agents ?? [];
  const decisions = details.decisions ?? [];

  return (
    <div className="space-y-4" data-testid="infra-rbac-body">
      {settings && (
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
          {[
            [lt("Agent 默认档"), settings.effectiveFor?.agent ?? settings.defaultEffect, lt("未命中策略时的兜底裁决")],
            [lt("服务默认档"), settings.effectiveFor?.service ?? settings.defaultEffect, lt("服务主体未命中策略时")],
            [lt("人类默认档"), settings.effectiveFor?.user ?? "allow", lt("登录/管理员仍走既有鉴权")],
            [lt("策略默认模式"), settings.policiesDefaultMode ?? "enforce", lt("撤销即时生效，不缓存策略")],
          ].map(([label, value, hint]) => (
            <div key={label} className="rounded-lg border border-border/80 bg-background/60 px-3 py-2.5">
              <div className="text-[11px] text-muted-foreground">{label}</div>
              <div className="mt-0.5 text-sm font-semibold">{value}</div>
              <div className="mt-0.5 text-[11px] text-muted-foreground">{hint}</div>
            </div>
          ))}
        </div>
      )}

      <Card title={ltFmt("Agent 投影（{{0}}）", [agents.length])} subtitle={lt("同一策略经 projectViews / mcpToolsForPrincipal 投影：未授权资源不会出现在 Agent 视图；显式非目录策略单列。")}>
        {agents.length === 0 ? (
          <EmptyHint>{lt("没有可投影的 Agent 主体。")}</EmptyHint>
        ) : (
          <div className="space-y-3" data-testid="infra-rbac-agents">
            {agents.map((a) => (
              <div key={a.id} className="rounded-lg border border-border/80 bg-background p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-semibold">
                    <Chip tone="primary">agent:{a.id}</Chip>
                    <span className="text-xs font-normal text-muted-foreground">
                      {lt("显式策略")} {a.policyCount} {lt("条 · 目录允许动作")} {a.allowedActionCount} {lt("个 · MCP 工具")} {a.tools.length} {lt("个")}
                    </span>
                  </div>
                </div>
                {a.directPolicies.length > 0 && (
                  <div className="mt-2 space-y-1">
                    {a.directPolicies.map((p) => (
                      <div key={p.id} className="flex flex-wrap items-center gap-1.5 text-xs">
                        <Chip tone={p.effect === "allow" ? "green" : "red"}>{p.effect}</Chip>
                        <Chip>{p.mode}</Chip>
                        <span className="font-mono text-foreground">{p.resource}</span>
                        <span className="text-muted-foreground">[{(p.actions ?? []).join(", ")}]</span>
                        {p.note && <span className="text-muted-foreground">· {p.note}</span>}
                      </div>
                    ))}
                  </div>
                )}
                {a.allowedResources.length > 0 && (
                  <div className="mt-2 space-y-1">
                    {a.allowedResources.map((r) => (
                      <div key={r.resource} className="flex flex-wrap items-center gap-1.5 text-xs">
                        <Chip tone="green">{lt("允许")}</Chip>
                        <span className="font-mono">{r.resource}</span>
                        <span className="text-muted-foreground">[{(r.actions ?? []).join(", ")}]</span>
                        {r.title && <span className="text-muted-foreground">· {r.title}</span>}
                      </div>
                    ))}
                  </div>
                )}
                {a.directPolicies.length === 0 && a.allowedResources.length === 0 && (
                  <div className="mt-2 text-xs text-muted-foreground">{lt("没有任何允许项：默认档与未命中策略决定了该 Agent 当前被拒。")}</div>
                )}
                {a.tools.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {a.tools.map((t) => (
                      <Chip key={`${t.server}:${t.name}`} tone="primary">{t.name}</Chip>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card title={ltFmt("生效策略（{{0}}）", [policies.length])} subtitle={lt("livePolicies 读面：撤销后下一请求即生效（软删不在列表里）。")}>
        {policies.length === 0 ? (
          <EmptyHint>{lt("暂无生效策略；所有主体按默认档裁决（Agent 默认")} {settings?.defaultEffect ?? "deny"}{lt("）。")}</EmptyHint>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-sm" data-testid="infra-rbac-policies">
              <thead className="text-[11px] uppercase tracking-wide text-muted-foreground">
                <tr className="border-b border-border">
                  <th className="py-2 pr-3 font-medium">{lt("策略")}</th>
                  <th className="py-2 pr-3 font-medium">{lt("主体")}</th>
                  <th className="py-2 pr-3 font-medium">{lt("资源")}</th>
                  <th className="py-2 pr-3 font-medium">{lt("动作")}</th>
                  <th className="py-2 font-medium">{lt("裁决")}</th>
                </tr>
              </thead>
              <tbody>
                {policies.slice(0, 40).map((p) => (
                  <tr key={p.id} className="border-b border-border/50 last:border-0">
                    <td className="py-2 pr-3">
                      <div className="font-medium">{p.id}</div>
                      {p.note && <div className="text-[11px] text-muted-foreground">{p.note}</div>}
                    </td>
                    <td className="whitespace-nowrap py-2 pr-3 text-xs">{p.principal?.kind ?? "?"}:{p.principal?.id ?? "?"}</td>
                    <td className="max-w-[240px] py-2 pr-3 font-mono text-xs">{p.resource}</td>
                    <td className="py-2 pr-3 text-xs">{(p.actions ?? []).join(", ")}</td>
                    <td className="py-2">
                      <span className="inline-flex flex-wrap items-center gap-1">
                        <Chip tone={p.effect === "allow" ? "green" : "red"}>{p.effect}</Chip>
                        <Chip>{p.mode}</Chip>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {policies.length > 40 && (
          <div className="mt-2 text-xs text-muted-foreground">
            {lt("仅显示前 40 条，共")} {policies.length} {lt("条；完整策略列表见「Agent Markdown」或 JSON 快照。")}
          </div>
        )}
      </Card>

      <Card title={ltFmt("最近裁决（{{0}}）", [decisions.length])} subtitle={lt("rbac_decisions 最近 20 条；每条都写明主体、动作、判定、是否真正拦截与原因。")}>
        {decisions.length === 0 ? (
          <EmptyHint>{lt("还没有裁决记录；有 API 写请求或工具调用经过裁决点后会出现。")}</EmptyHint>
        ) : (
          <div className="max-h-80 overflow-auto" data-testid="infra-rbac-decisions">
            <table className="w-full min-w-[680px] text-left text-xs">
              <thead className="sticky top-0 bg-card text-[11px] uppercase tracking-wide text-muted-foreground">
                <tr className="border-b border-border">
                  <th className="py-2 pr-3 font-medium">{lt("时间")}</th>
                  <th className="py-2 pr-3 font-medium">{lt("主体")}</th>
                  <th className="py-2 pr-3 font-medium">{lt("动作 / 资源")}</th>
                  <th className="py-2 pr-3 font-medium">{lt("判定")}</th>
                  <th className="py-2 font-medium">{lt("原因")}</th>
                </tr>
              </thead>
              <tbody>
                {decisions.map((d) => (
                  <tr key={[d.at, d.principalId, d.action, d.resource, d.policyId ?? "", d.reason ?? ""].join("|")} className="border-b border-border/50 last:border-0">
                    <td className="whitespace-nowrap py-2 pr-3 text-muted-foreground">{formatWhen(d.at)}</td>
                    <td className="whitespace-nowrap py-2 pr-3">{d.principalKind}:{d.principalId}</td>
                    <td className="max-w-[240px] py-2 pr-3">
                      <span className="font-mono">{d.action} {d.resource}</span>
                    </td>
                    <td className="whitespace-nowrap py-2 pr-3">
                      <Chip tone={d.decision ? "green" : "red"}>{d.verdict}</Chip>
                      {d.enforced && <span className="ml-1 text-[10px] text-muted-foreground">{lt("拦截")}</span>}
                    </td>
                    <td className="max-w-[220px] py-2 text-muted-foreground">{d.reason || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

// ── MCP ─────────────────────────────────────────────────────────────────────

function McpSection({ layer }: { layer: InfraLayer }) {
  const details = (layer.details ?? {}) as unknown as McpDetails;
  const servers = details.servers ?? [];
  const [filter, setFilter] = useState("");
  const [showAll, setShowAll] = useState(false);
  const needle = filter.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      servers.filter((s) =>
        !needle
          ? true
          : [s.name, s.displayName, s.description, s.endpoint, ...s.boundPacks.map((b) => b.packName), ...s.tools].join(" ").toLowerCase().includes(needle),
      ),
    [needle, servers],
  );
  const shown = showAll ? filtered : filtered.slice(0, 12);

  return (
    <Card
      title={ltFmt("可见 MCP 服务（{{0}}）", [servers.length])}
      subtitle={lt("与 /api/mcp-catalog 同一取数：按当前身份 groups 过滤；工具数来自服务声明的快照，缺失显示「未声明」。")}
      testId="infra-mcp-body"
      right={
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            data-testid="infra-mcp-filter"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder={lt("过滤服务 / 工具 / pack…")}
            className="h-8 w-52 rounded-md border border-border bg-background pl-8 pr-2 text-xs outline-none focus:border-primary"
          />
        </div>
      }
    >
      {servers.length === 0 ? (
        <EmptyHint>{lt("当前身份没有可见的 MCP 服务。右侧「来源与缺口」说明是未安装 pack、插件未激活，还是目录为空。")}</EmptyHint>
      ) : filtered.length === 0 ? (
        <EmptyHint>{lt("没有匹配「")}{filter}{lt("」的服务。")}</EmptyHint>
      ) : (
        <div className="space-y-2">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px] text-left text-sm">
              <thead className="text-[11px] uppercase tracking-wide text-muted-foreground">
                <tr className="border-b border-border">
                  <th className="py-2 pr-3 font-medium">{lt("服务")}</th>
                  <th className="py-2 pr-3 font-medium">{lt("工具面")}</th>
                  <th className="py-2 pr-3 font-medium">{lt("绑定 pack / allowTools")}</th>
                  <th className="py-2 font-medium">{lt("可见范围")}</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((s) => (
                  <tr key={s.name} data-testid="infra-mcp-row" className="border-b border-border/50 last:border-0 align-top">
                    <td className="max-w-[280px] py-2.5 pr-3">
                      <div className="font-medium">{s.displayName || s.name}</div>
                      <div className="font-mono text-[11px] text-muted-foreground">{s.name}</div>
                      {s.description && <div className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{shortText(s.description, 120)}</div>}
                    </td>
                    <td className="whitespace-nowrap py-2.5 pr-3">
                      {s.toolCount === null ? <span className="text-xs text-muted-foreground">{lt("未携带")}</span> : <span className="tabular-nums">{s.toolCount}</span>}
                      {s.tools.length > 0 && (
                        <div className="mt-1 flex max-w-[200px] flex-wrap gap-1">
                          {s.tools.slice(0, 4).map((t) => (
                            <Chip key={t}>{t}</Chip>
                          ))}
                          {s.tools.length > 4 && <Chip>+{s.tools.length - 4}</Chip>}
                        </div>
                      )}
                    </td>
                    <td className="max-w-[260px] py-2.5 pr-3">
                      {s.boundPacks.length === 0 ? (
                        <span className="text-xs text-muted-foreground">—</span>
                      ) : (
                        <div className="space-y-1">
                          {s.boundPacks.map((b) => (
                            <div key={b.packId} className="text-xs">
                              <Chip tone="primary">{b.packName}</Chip>
                              <span className="ml-1 text-muted-foreground">{b.allowTools.length ? b.allowTools.join(", ") : lt("未限制工具清单")}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 text-xs text-muted-foreground">
                      {s.requiredGroups.length ? `groups: ${s.requiredGroups.join(", ")}` : lt("公开（无组门）")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {filtered.length > 12 && (
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>{lt("显示")} {shown.length} / {filtered.length}{filter ? lt(" 条匹配") : lt(" 条")}</span>
              <button type="button" data-testid="infra-mcp-show-all" onClick={() => setShowAll((v) => !v)} className="font-medium text-primary hover:underline">
                {showAll ? lt("收起") : ltFmt("显示全部 {{0}}", [filtered.length])}
              </button>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

// ── Skills ──────────────────────────────────────────────────────────────────

function SkillsSection({ layer }: { layer: InfraLayer }) {
  const details = (layer.details ?? {}) as unknown as SkillsDetails;
  const merged = details.merged ?? [];
  return (
    <Card title={ltFmt("有效技能（{{0}}）", [merged.length])} subtitle={lt("目录 ∪ 已安装 pack 声明 ∪ 平台扩展技能；每条都标出来源，不合并成无法追溯的总数。")} testId="infra-skills-body">
      {merged.length === 0 ? (
        <EmptyHint>{lt("没有观测到任何有效技能：技能目录为空、没有 pack 声明 skills，平台扩展技能也未连通。")}</EmptyHint>
      ) : (
        <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
          {merged.map((s) => (
            <div key={s.name} data-testid="infra-skill-card" className="rounded-lg border border-border/80 bg-background p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold">{s.name}</div>
                  {s.author && <div className="text-[11px] text-muted-foreground">by {s.author}</div>}
                </div>
                <div className="flex shrink-0 flex-wrap justify-end gap-1">
                  {s.sources.includes("catalog") && <Chip>{lt("目录")}</Chip>}
                  {s.sources.includes("pack") && <Chip tone="primary">pack</Chip>}
                  {s.sources.includes("platform") && <Chip tone="green">{lt("平台")}</Chip>}
                  {s.enabled === false && <Chip tone="amber">{lt("停用")}</Chip>}
                </div>
              </div>
              {s.description && <p className="mt-1.5 line-clamp-3 text-xs leading-relaxed text-muted-foreground">{s.description}</p>}
              {s.packNames.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1">
                  {s.packNames.map((p) => <Chip key={p}>{p}</Chip>)}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

// ── Packs ───────────────────────────────────────────────────────────────────

function flattenPolicy(value: unknown, prefix = "", out: string[] = [], depth = 0): string[] {
  if (depth > 4 || value === null || value === undefined) return out;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    if (prefix) out.push(`${prefix}=${String(value)}`);
    return out;
  }
  if (Array.isArray(value)) {
    if (prefix) out.push(`${prefix}=${value.map((v) => String(v)).join(", ")}`);
    return out;
  }
  if (typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      flattenPolicy(v, prefix ? `${prefix}.${k}` : k, out, depth + 1);
    }
  }
  return out;
}

function AllowToolsFace({ allowTools, render = "chips" }: { allowTools: string[] | null; render?: "chips" | "inline" }) {
  if (allowTools === null) {
    return (
      <span className="inline-flex items-center rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-700">
        {lt("全量工具面 · 未声明 allowTools")}
      </span>
    );
  }
  if (allowTools.length === 0) {
    return (
      <span className="inline-flex items-center rounded border border-red-200 bg-red-50 px-1.5 py-0.5 text-[11px] font-medium text-red-700">
        {lt("允许集为空（0 个工具）")}
      </span>
    );
  }
  if (render === "inline") {
    return <span className="break-words font-mono text-[11px] text-muted-foreground">{allowTools.join(", ")}</span>;
  }
  return (
    <div className="flex flex-wrap gap-1">
      {allowTools.map((t) => (
        <span key={t} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground">
          {t}
        </span>
      ))}
    </div>
  );
}

function capabilitySourceLabel(item: { source: string; providerName?: string }): string {
  if (item.source === "layer") return ltFmt("基础层 · {{0}}", [item.providerName ?? lt("未命名")]);
  if (item.source === "pack") return ltFmt("功能集 · {{0}}", [item.providerName ?? lt("未命名")]);
  if (item.source === "builtin") return lt("宿主内置");
  if (item.source === "remote") return ltFmt("云端 · {{0}}", [item.providerName ?? lt("未命名")]);
  return item.source;
}

function remoteProviderStatusLabel(status?: string): string {
  if (status === "connected") return lt("已连接");
  if (status === "configured") return lt("已配置（未探测）");
  if (status === "unreachable") return lt("不可达");
  if (status === "disabled") return lt("已禁用");
  return status || lt("未知");
}

function CapabilityAnchor({
  href,
  testId,
  children,
}: {
  href: string;
  testId?: string;
  children: ReactNode;
}) {
  const internal = href.startsWith("#/");
  return (
    <a
      href={href}
      data-testid={testId}
      target={internal ? undefined : "_blank"}
      rel={internal ? undefined : "noreferrer"}
      className="inline-flex h-7 items-center justify-center gap-1 rounded-md border border-input bg-background px-2 text-xs font-medium hover:border-primary/50 hover:text-primary"
    >
      {children}
      {internal ? null : <ExternalLink className="h-3 w-3" />}
    </a>
  );
}

function AssemblyNode({ label, value, tone = "neutral" }: { label: string; value: string; tone?: "neutral" | "primary" }) {
  return (
    <div
      className={cn(
        "min-w-[88px] rounded-lg border px-2.5 py-1.5",
        tone === "primary" ? "border-primary/30 bg-primary/5" : "border-border/80 bg-background/70",
      )}
    >
      <div className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="mt-0.5 truncate text-xs font-semibold text-foreground" title={value}>
        {value}
      </div>
    </div>
  );
}

function PackAssemblyCard({ pack, onOpenAgent }: { pack: PackRow; onOpenAgent: (key: string) => void }) {
  const roles = pack.agentProfiles ?? [];
  const toolkits = pack.toolkits ?? [];
  const dashboards = pack.dashboardEntries ?? [];
  const serverSpecs =
    pack.mcpServerSpecs ??
    pack.mcpBindings.map((b) => ({ registryName: b.server, allowTools: b.allowTools.length ? b.allowTools : null }));
  const memoryAxes = flattenPolicy(pack.memoryPolicy);

  return (
    <div
      data-testid="infra-pack-assembly"
      data-pack-id={pack.packId}
      className="rounded-xl border border-primary/25 bg-primary/[0.025] p-3.5"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold">{pack.name} {lt("· Pack 基础层")}</span>
            <Chip tone="primary">{lt("装配图")}</Chip>
            <span className="font-mono text-[11px] text-muted-foreground">{pack.packId}</span>
            <span className="text-[11px] text-muted-foreground">v{String(pack.version ?? "—")}</span>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            Provider <span className="font-mono">pack:{pack.packId}</span> {lt("把角色、工具包、MCP 允许集、技能、看板与记忆策略装配成一个可安装单元。")}
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Chip>{roles.length} {lt("角色")}</Chip>
          <Chip>{toolkits.length} {lt("工具包")}</Chip>
          <Chip>{serverSpecs.length} MCP</Chip>
          <Chip>{dashboards.length} {lt("看板")}</Chip>
          <Chip>{pack.skills.length} {lt("技能")}</Chip>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-1.5 rounded-lg border border-border/70 bg-background/60 p-2.5">
        <AssemblyNode label="Pack" value={pack.name} tone="primary" />
        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <AssemblyNode label={lt("角色模板")} value={ltFmt("{{0}} 个", [roles.length])} />
        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <AssemblyNode label={lt("工具包")} value={ltFmt("{{0}} 个", [toolkits.length])} />
        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <AssemblyNode label={lt("MCP 服务")} value={ltFmt("{{0}} 个", [serverSpecs.length])} />
        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <AssemblyNode label={lt("交付面")} value={ltFmt("{{0}} 看板 · {{1}} 技能", [dashboards.length, pack.skills.length])} />
      </div>

      <div className="mt-4 space-y-4">
        <div>
          <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{lt("角色模板（")}{roles.length}{lt("）")}</div>
          {roles.length === 0 ? (
            <EmptyHint>{lt("该 pack 未声明 agents 角色。")}</EmptyHint>
          ) : (
            <div className="grid gap-2.5 lg:grid-cols-2">
              {roles.map((role) => {
                const key = `pack:${pack.packId}:agent:${role.id}`;
                return (
                  <div
                    key={role.id}
                    data-testid={`infra-pack-role-${role.id}`}
                    className="rounded-lg border border-border/80 bg-background p-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-sm font-semibold">{role.name}</span>
                          <span className="font-mono text-[11px] text-muted-foreground">{role.id}</span>
                        </div>
                        {role.description && <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{role.description}</p>}
                      </div>
                      <button
                        type="button"
                        onClick={() => onOpenAgent(key)}
                        data-testid={`infra-pack-role-open-${role.id}`}
                        className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-border bg-background px-2 text-[11px] font-medium hover:border-primary/50 hover:text-primary"
                      >
                        {lt("在 Agent 视角打开")} <ChevronRight className="h-3 w-3" />
                      </button>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                      <span>{lt("工具包")}</span>
                      {role.toolkits.length ? (
                        role.toolkits.map((id) => <Chip key={id} tone="primary">{id}</Chip>)
                      ) : (
                        <Chip>{lt("未声明 resources.toolkits")}</Chip>
                      )}
                    </div>
                    <div className="mt-2 space-y-1 border-t border-border/60 pt-2">
                      {role.effectiveServers.length === 0 ? (
                        <div className="text-[11px] text-muted-foreground">{lt("未解析出有效 MCP 服务。")}</div>
                      ) : (
                        role.effectiveServers.map((srv) => (
                          <div key={srv.server} className="flex flex-wrap items-center gap-1.5 text-xs">
                            <span className="font-mono text-foreground">{srv.server}</span>
                            <span className="text-muted-foreground">→</span>
                            <AllowToolsFace allowTools={srv.allowTools} />
                          </div>
                        ))
                      )}
                    </div>
                    {role.memoryGuidance && (
                      <div className="mt-2 rounded-md border border-border/60 bg-muted/20 px-2 py-1.5 text-[11px] leading-relaxed text-muted-foreground">
                        {lt("记忆指导：")}{shortText(role.memoryGuidance, 140)}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="grid gap-3 xl:grid-cols-2">
          <div className="rounded-lg border border-border/80 bg-background p-3">
            <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{lt("工具包（")}{toolkits.length}{lt("）")}</div>
            {toolkits.length === 0 ? (
              <div className="text-xs text-muted-foreground">{lt("未声明 manifest.toolkits（角色沿用整个 pack 的 MCP 工具面）。")}</div>
            ) : (
              <div className="space-y-2">
                {toolkits.map((tk) => (
                  <div key={tk.id} className="rounded-md border border-border/70 bg-muted/10 p-2.5" data-testid={`infra-pack-toolkit-${tk.id}`}>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs font-semibold">{tk.title}</span>
                      <span className="font-mono text-[11px] text-muted-foreground">{tk.id}</span>
                    </div>
                    {tk.description && <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">{tk.description}</p>}
                    <div className="mt-1.5 space-y-1">
                      {tk.mcpServers.map((srv) => (
                        <div key={srv.registryName} className="flex flex-wrap items-center gap-1.5 text-[11px]">
                          <span className="font-mono text-foreground">{srv.registryName}</span>
                          <span className="text-muted-foreground">→</span>
                          <AllowToolsFace allowTools={srv.allowTools} />
                        </div>
                      ))}
                    </div>
                    <div className="mt-1.5 text-[11px] text-muted-foreground">
                      {lt("绑定角色：")}
                      {roles.filter((r) => r.toolkits.includes(tk.id)).map((r) => r.name).join(lt("、")) || lt("暂无")}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-3">
            <div className="rounded-lg border border-border/80 bg-background p-3">
              <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{lt("MCP 绑定（")}{serverSpecs.length}{lt("）")}</div>
              {serverSpecs.length === 0 ? (
                <div className="text-xs text-muted-foreground">{lt("未声明 mcpServers。")}</div>
              ) : (
                <div className="space-y-1.5">
                  {serverSpecs.map((srv) => (
                    <div key={srv.registryName} className="flex flex-wrap items-start gap-1.5 text-xs">
                      <span className="w-36 shrink-0 break-all font-mono font-medium text-foreground">{srv.registryName}</span>
                      <div className="min-w-0 flex-1">
                        <AllowToolsFace allowTools={srv.allowTools} />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-lg border border-border/80 bg-background p-3">
              <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{lt("看板（")}{dashboards.length}{lt("）")}</div>
              {dashboards.length === 0 ? (
                <div className="text-xs text-muted-foreground">{lt("未声明看板。")}</div>
              ) : (
                <div className="space-y-1.5">
                  {dashboards.map((d) => (
                    <div key={d.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/70 bg-muted/10 px-2.5 py-2">
                      <div className="min-w-0">
                        <div className="text-xs font-medium">{d.title}</div>
                        <div className="font-mono text-[10px] text-muted-foreground">{d.href}</div>
                      </div>
                      <CapabilityAnchor href={d.href} testId={`infra-pack-dashboard-open-${d.id}`}>
                        {lt("打开看板")}
                      </CapabilityAnchor>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-lg border border-border/80 bg-background p-3">
              <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{lt("技能（")}{pack.skills.length}{lt("）与记忆策略")}</div>
              {pack.skills.length === 0 ? (
                <div className="text-xs text-muted-foreground">{lt("未声明 skills。")}</div>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {pack.skills.map((s) => (
                    <span key={s.name} title={s.description || undefined}>
                      <Chip tone="primary">{s.name}</Chip>
                    </span>
                  ))}
                </div>
              )}
              <div className="mt-2 flex flex-wrap gap-1.5 border-t border-border/60 pt-2">
                {memoryAxes.length === 0 ? (
                  <span className="text-xs text-muted-foreground">{lt("未声明 memory 策略。")}</span>
                ) : (
                  memoryAxes.map((axis) => (
                    <span key={axis} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                      {axis}
                    </span>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function PacksSection({
  layer,
  selectedPackId,
  onSelectPack,
  onOpenAgent,
}: {
  layer: InfraLayer;
  selectedPackId: string | null;
  onSelectPack: (packId: string) => void;
  onOpenAgent: (agentKey: string) => void;
}) {
  const details = (layer.details ?? {}) as unknown as PacksDetails;
  const packs = details.packs ?? [];
  const selected = packs.find((p) => p.packId === selectedPackId) ?? packs[0] ?? null;
  return (
    <div className="space-y-4">
      <Card title={ltFmt("已安装 packs（{{0}}）", [packs.length])} subtitle={lt("installed_packs 事实（与 /api/mypacks 同源）；选中某个 pack 查看它的完整装配图。")} testId="infra-packs-body">
        {packs.length === 0 ? (
          <EmptyHint>{details.store?.ready === false ? ltFmt("installed_packs 存储未就绪（{{0}}）。", [details.store?.reason ?? "store_not_ready"]) : lt("本部署尚未安装任何 pack。")}</EmptyHint>
        ) : (
          <div className="grid gap-3 lg:grid-cols-2">
            {packs.map((p) => {
              const active = selected?.packId === p.packId;
              return (
                <button
                  key={p.packId}
                  type="button"
                  data-testid="infra-pack-card"
                  data-pack-id={p.packId}
                  aria-pressed={active}
                  onClick={() => onSelectPack(p.packId)}
                  className={cn(
                    "rounded-lg border p-3.5 text-left transition-colors",
                    active
                      ? "border-primary bg-primary/[0.04] shadow-sm ring-1 ring-primary/20"
                      : "border-border/80 bg-background hover:border-primary/40 hover:bg-muted/20",
                  )}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-sm font-semibold">{p.name}</div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                        <span className="font-mono">{p.packId}</span>
                        <span>· v{String(p.version ?? "—")}</span>
                        {p.visibility && <Chip>{p.visibility}</Chip>}
                        {p.category && <Chip>{p.category}</Chip>}
                      </div>
                    </div>
                    <span className="inline-flex shrink-0 items-center gap-0.5 text-[11px] font-medium text-primary">
                      {active ? lt("已选装配") : lt("查看装配")} <ChevronRight className="h-3.5 w-3.5" />
                    </span>
                  </div>
                  {p.description && <p className="mt-2 line-clamp-3 text-xs leading-relaxed text-muted-foreground">{p.description}</p>}
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    <Chip>{p.counts.agents} {lt("角色")}</Chip>
                    <Chip>{p.counts.skills} {lt("技能")}</Chip>
                    <Chip>{p.counts.mcpServers} MCP</Chip>
                    <Chip>{p.counts.dashboards} {lt("看板")}</Chip>
                  </div>
                  {p.mcpBindings.length > 0 && (
                    <div className="mt-2.5 space-y-1 border-t border-border/60 pt-2">
                      {p.mcpBindings.slice(0, 4).map((b) => (
                        <div key={b.server} className="flex flex-wrap items-center gap-1.5 text-xs">
                          <span className="font-mono text-foreground">{b.server}</span>
                          <span className="text-muted-foreground">→</span>
                          <span className="text-muted-foreground">{b.allowTools.length ? b.allowTools.join(", ") : lt("未限制工具清单")}</span>
                        </div>
                      ))}
                      {p.mcpBindings.length > 4 && (
                        <div className="text-[11px] text-muted-foreground">{lt("另有")} {p.mcpBindings.length - 4} {lt("条 MCP 绑定，见下方装配图。")}</div>
                      )}
                    </div>
                  )}
                  {p.skills.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1">
                      {p.skills.map((s) => (
                        <Chip key={s.name} tone="primary">{s.name}</Chip>
                      ))}
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </Card>
      {selected && <PackAssemblyCard pack={selected} onOpenAgent={onOpenAgent} />}
    </div>
  );
}

function LayerCapabilitiesCard({
  layer,
  capabilities,
  onOpenAgent,
}: {
  layer: InfraLayer;
  capabilities: InfraCapabilities;
  onOpenAgent: (agentKey: string) => void;
}) {
  const owner = `layer:${layer.id}`;
  const dashboards = capabilities.dashboards.filter((d) => d.owner === owner);
  const toolkits = capabilities.toolkits.filter((t) => t.owner === owner);
  if (dashboards.length === 0 && toolkits.length === 0) return null;
  return (
    <Card
      title={lt("该层提供的能力")}
      subtitle={ltFmt("owner={{0}} · 与能力目录、/api/dashboards、/api/toolkits 读同一份注册表", [owner])}
      testId="infra-layer-capabilities"
    >
      <div className="space-y-3">
        {dashboards.length > 0 && (
          <div>
            <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{lt("看板（")}{dashboards.length}{lt("）")}</div>
            <div className="grid gap-2 md:grid-cols-2">
              {dashboards.map((d) => (
                <div key={d.key} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/80 bg-background px-3 py-2">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold">{d.title}</div>
                    {d.description && <div className="mt-0.5 text-[11px] text-muted-foreground">{d.description}</div>}
                  </div>
                  <CapabilityAnchor href={d.href} testId={`infra-layer-capability-dashboard-${d.dashboardId ?? d.id}`}>
                    {lt("打开")}
                  </CapabilityAnchor>
                </div>
              ))}
            </div>
          </div>
        )}
        {toolkits.length > 0 && (
          <div>
            <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{lt("工具包（")}{toolkits.length}{lt("）")}</div>
            <div className="grid gap-2 md:grid-cols-2">
              {toolkits.map((t) => (
                <div key={t.key} className="rounded-lg border border-border/80 bg-background px-3 py-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-semibold">{t.title}</div>
                    <span className="font-mono text-[10px] text-muted-foreground">{t.toolkitId}</span>
                  </div>
                  {t.description && <div className="mt-0.5 text-[11px] text-muted-foreground">{t.description}</div>}
                  <div className="mt-1.5 space-y-1">
                    {t.mcpServers.map((srv) => (
                      <div key={srv.registryName} className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        <span className="font-mono">{srv.registryName}</span>
                        <span className="text-muted-foreground">→</span>
                        <AllowToolsFace allowTools={srv.allowTools} />
                      </div>
                    ))}
                  </div>
                  {t.usedByAgents.length > 0 && (
                    <div className="mt-1.5 flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
                      <span>{lt("使用角色：")}</span>
                      {t.usedByAgents.map((u) => (
                        <button
                          key={u.key}
                          type="button"
                          onClick={() => onOpenAgent(u.key)}
                          className="rounded border border-border bg-muted/40 px-1.5 py-0.5 text-[11px] font-medium text-foreground hover:border-primary/50 hover:text-primary"
                        >
                          {u.name}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}

// ── 跨层能力目录（dashboards / toolkits，统一注册表投影）────────────────────

function ProviderStrip({
  providers,
  onOpenLayer,
  onOpenPack,
}: {
  providers: InfraCapabilityProvider[];
  onOpenLayer: (layerId: string) => void;
  onOpenPack: (packId: string) => void;
}) {
  return (
    <Card
      title={lt("Provider 供给方")}
      subtitle={lt("owner 命名空间：layer:*（平台层）/ host:*（宿主）/ pack:*（已装功能集）/ remote:*（云端只读供给方，可禁用）；provider 自己声明能力，目录只做投影。")}
      testId="infra-provider-strip"
    >
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {providers.map((p) => {
          const clickable = p.kind === "layer" || p.kind === "pack";
          const onClick = () => {
            if (p.kind === "layer" && p.layerId) onOpenLayer(p.layerId);
            else if (p.kind === "pack" && p.packId) onOpenPack(p.packId);
          };
          return (
            <button
              key={p.id}
              type="button"
              disabled={!clickable}
              onClick={onClick}
              data-testid={`infra-provider-${p.id}`}
              className={cn(
                "rounded-lg border border-border/80 bg-background px-3 py-2 text-left",
                clickable ? "hover:border-primary/40 hover:bg-muted/20" : "cursor-default opacity-90",
                p.kind === "remote" && "border-sky-500/30 bg-sky-500/[0.03]",
              )}
            >
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="text-xs font-semibold">{p.name}</span>
                <Chip tone={p.kind === "pack" ? "primary" : p.kind === "remote" ? "amber" : "neutral"}>
                  {p.kind === "pack" ? `pack:${p.packId}` : p.id}
                </Chip>
              </div>
              <div className="mt-1.5 flex flex-wrap gap-1.5 text-[11px] text-muted-foreground">
                {p.kind === "remote" && <span>{p.counts.views ?? 0} {lt("只读视图")}</span>}
                {p.kind !== "remote" && <span>{p.counts.dashboards ?? 0} {lt("看板")}</span>}
                {p.kind !== "remote" && <span>· {p.counts.toolkits ?? 0} {lt("工具包")}</span>}
                {p.kind !== "remote" && <span>· {p.counts.agents ?? 0} Agent</span>}
                {p.kind === "pack" && <span>· {p.counts.skills ?? 0} {lt("技能 ·")} {p.counts.mcpBindings ?? 0} MCP</span>}
                {p.kind === "remote" && <span>· {remoteProviderStatusLabel(p.status)}</span>}
                {p.kind === "remote" && p.endpoint && (
                  <span className="w-full truncate font-mono text-[10px]" title={p.endpoint}>{p.endpoint}</span>
                )}
              </div>
            </button>
          );
        })}
      </div>
    </Card>
  );
}

function CapabilitiesView({
  overview,
  onOpenAgent,
  onOpenLayer,
  onOpenPack,
}: {
  overview: InfraOverview;
  onOpenAgent: (agentKey: string) => void;
  onOpenLayer: (layerId: string) => void;
  onOpenPack: (packId: string) => void;
}) {
  const caps = overview.capabilities;
  const boards = caps.dashboards;
  const toolkits = caps.toolkits;
  const views = caps.views ?? [];
  const remoteProviders = (overview.capabilityProviders ?? []).filter((p) => p.kind === "remote");
  const boardGroups: { id: string; title: string; hint: string; items: InfraCapabilityDashboard[] }[] = [
    { id: "layer", title: lt("平台基础层看板"), hint: lt("由 layer:* provider 声明"), items: boards.filter((d) => d.source === "layer") },
    { id: "builtin", title: lt("宿主提供看板"), hint: lt("Facet 宿主内置"), items: boards.filter((d) => d.source === "builtin") },
    { id: "pack", title: lt("功能集看板"), hint: lt("由已装 pack 声明"), items: boards.filter((d) => d.source === "pack") },
  ];
  const toolkitGroups: { id: string; title: string; hint: string; items: InfraCapabilityToolkit[] }[] = [
    { id: "layer", title: lt("平台层工具包"), hint: lt("平台层提供的命名工具集（如永忆召回/写入、知库只读）"), items: toolkits.filter((t) => t.source === "layer") },
    { id: "pack", title: lt("功能集工具包"), hint: lt("pack manifest 声明的 roles 可引用工具集"), items: toolkits.filter((t) => t.source === "pack") },
  ];

  return (
    <div className="space-y-4" data-testid="infra-capabilities-view">
      <ProviderStrip providers={overview.capabilityProviders ?? []} onOpenLayer={onOpenLayer} onOpenPack={onOpenPack} />

      {(views.length > 0 || remoteProviders.length > 0) && (
        <Card
          title={ltFmt("云端只读视图（{{0}}）", [views.length])}
          subtitle={lt("由 remote provider 声明：本地壳层的云端入口、全局帮助与「我的功能集」云端来源都投影这一份注册表；禁用 provider 后此处与壳层入口同时消失。")}
          testId="infra-capability-views"
        >
          {views.length === 0 ? (
            <p className="text-xs text-muted-foreground" data-testid="infra-capability-views-disabled">
              {lt("云端 provider 当前为「")}{remoteProviderStatusLabel(remoteProviders[0]?.status)}{lt("」，未声明任何视图；本地核心功能不依赖它。")}
            </p>
          ) : (
            <div className="grid gap-2.5 md:grid-cols-2 xl:grid-cols-3">
              {views.map((v: InfraCapabilityView) => (
                <div
                  key={v.key}
                  data-testid={`infra-capability-view-${v.id}`}
                  className="flex flex-col gap-2 rounded-lg border border-sky-500/25 bg-sky-500/[0.02] p-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold">{v.title}</div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                        <Chip tone="amber">{capabilitySourceLabel(v)}</Chip>
                        <span className="font-mono">{v.owner}</span>
                        <span>· {remoteProviderStatusLabel(v.providerStatus)}</span>
                      </div>
                    </div>
                    <CapabilityAnchor href={v.href} testId={`infra-capability-view-open-${v.id}`}>
                      {lt("打开视图")}
                    </CapabilityAnchor>
                  </div>
                  {v.description && <p className="text-xs leading-relaxed text-muted-foreground">{v.description}</p>}
                  <div className="mt-auto flex items-center justify-between gap-2 font-mono text-[10px] text-muted-foreground" title={v.href}>
                    <span className="truncate">{v.href}</span>
                    {v.readOnly && <span className="shrink-0">read-only</span>}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      <Card
        title={ltFmt("看板目录（{{0}}）", [boards.length])}
        subtitle={lt("与 GET /api/dashboards 及 #/dashboards 同一份注册表投影；任何 provider 都能声明自己的看板。")}
        testId="infra-capability-dashboards"
      >
        <div className="space-y-4">
          {boardGroups.map((group) =>
            group.items.length === 0 ? null : (
              <div key={group.id}>
                <div className="mb-1.5 flex flex-wrap items-baseline gap-2">
                  <span className="text-xs font-semibold">{group.title}</span>
                  <span className="text-[11px] text-muted-foreground">
                    {group.items.length} {lt("个 ·")} {group.hint}
                  </span>
                </div>
                <div className="grid gap-2.5 md:grid-cols-2">
                  {group.items.map((d) => (
                    <div
                      key={d.key}
                      data-testid={`infra-capability-dashboard-${d.key}`}
                      className="flex flex-col gap-2 rounded-lg border border-border/80 bg-background p-3"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-sm font-semibold">{d.title}</div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                            <Chip tone={d.source === "pack" ? "primary" : "neutral"}>{capabilitySourceLabel(d)}</Chip>
                            <span className="font-mono">{d.owner}</span>
                            {d.kind && <span>· {d.kind}</span>}
                          </div>
                        </div>
                        <CapabilityAnchor href={d.href} testId={`infra-capability-dashboard-open-${d.key}`}>
                          {lt("打开看板")}
                        </CapabilityAnchor>
                      </div>
                      {d.description && <p className="text-xs leading-relaxed text-muted-foreground">{d.description}</p>}
                      <div className="mt-auto truncate font-mono text-[10px] text-muted-foreground" title={d.href}>
                        {d.href}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ),
          )}
        </div>
      </Card>

      <Card
        title={ltFmt("工具包目录（{{0}}）", [toolkits.length])}
        subtitle={lt("与 GET /api/toolkits 同一份注册表投影；allowTools=null 表示全量工具面（未声明限制），不是 0 个工具。")}
        testId="infra-capability-toolkits"
      >
        <div className="space-y-4">
          {toolkitGroups.map((group) =>
            group.items.length === 0 ? null : (
              <div key={group.id}>
                <div className="mb-1.5 flex flex-wrap items-baseline gap-2">
                  <span className="text-xs font-semibold">{group.title}</span>
                  <span className="text-[11px] text-muted-foreground">
                    {group.items.length} {lt("个 ·")} {group.hint}
                  </span>
                </div>
                <div className="grid gap-2.5 md:grid-cols-2">
                  {group.items.map((t) => (
                    <div
                      key={t.key}
                      data-testid={`infra-capability-toolkit-${t.key}`}
                      className="flex flex-col gap-2 rounded-lg border border-border/80 bg-background p-3"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-sm font-semibold">{t.title}</div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                            <Chip tone={t.source === "pack" ? "primary" : "neutral"}>{capabilitySourceLabel(t)}</Chip>
                            <span className="font-mono">{t.owner}</span>
                            <span className="font-mono">· {t.toolkitId}</span>
                          </div>
                        </div>
                      </div>
                      {t.description && <p className="text-xs leading-relaxed text-muted-foreground">{t.description}</p>}
                      <div className="space-y-1.5 border-t border-border/60 pt-2">
                        {t.mcpServers.map((srv) => (
                          <div key={srv.registryName} className="flex flex-wrap items-start gap-1.5 text-[11px]">
                            <span className="w-32 shrink-0 break-all font-mono font-medium text-foreground">{srv.registryName}</span>
                            <div className="min-w-0 flex-1">
                              <AllowToolsFace allowTools={srv.allowTools} />
                            </div>
                          </div>
                        ))}
                      </div>
                      <div className="mt-auto flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
                        <span>{lt("使用角色：")}</span>
                        {t.usedByAgents.length === 0 ? (
                          <span>{lt("暂无绑定")}</span>
                        ) : (
                          t.usedByAgents.map((u) => (
                            <button
                              key={u.key}
                              type="button"
                              onClick={() => onOpenAgent(u.key)}
                              data-testid={`infra-capability-toolkit-agent-${u.key}`}
                              className="rounded border border-border bg-muted/40 px-1.5 py-0.5 text-[11px] font-medium text-foreground hover:border-primary/50 hover:text-primary"
                            >
                              {u.name}
                            </button>
                          ))
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ),
          )}
        </div>
      </Card>
    </div>
  );
}

// ── Agent 视角（主体面：pack 角色模板 vs 运行时主体）──────────────────────────

function toolLabel(t: unknown): string {
  if (typeof t === "string") return t;
  if (t && typeof t === "object") {
    const row = t as Record<string, unknown>;
    const name = typeof row.name === "string" ? row.name : typeof row.tool === "string" ? row.tool : "";
    const server = typeof row.server === "string" ? row.server : "";
    if (name && server) return `${server}:${name}`;
    if (name) return name;
    if (typeof row.resource === "string") return row.resource;
    return JSON.stringify(row);
  }
  return String(t);
}

function AgentDetailCard({ agent }: { agent: InfraCapabilityAgent }) {
  const hasFullSurface = agent.fullSurfaceServers.length > 0;
  const rbac = agent.rbac;
  const runtime = agent.kind === "runtime";
  return (
    <div className="space-y-4" data-testid="infra-agent-detail" data-agent-key={agent.key}>
      <div className="rounded-xl border border-border bg-card p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Chip tone={runtime ? "amber" : "primary"}>{runtime ? lt("运行时主体") : lt("Pack 角色模板")}</Chip>
              <h2 className="text-lg font-semibold tracking-tight">{agent.name}</h2>
              <span className="font-mono text-xs text-muted-foreground">{agent.agentId}</span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
              <span>owner</span>
              <span className="font-mono">{agent.owner}</span>
              {agent.packName && <span>· {agent.packName}</span>}
              {agent.version != null && <span>· v{String(agent.version)}</span>}
            </div>
            {agent.description && <p className="mt-1.5 max-w-3xl text-sm leading-relaxed text-muted-foreground">{agent.description}</p>}
          </div>
        </div>
        <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-lg border border-border/80 bg-background/60 px-3 py-2">
            <div className="text-[10px] uppercase tracking-wide text-muted-foreground">{lt("工具包")}</div>
            <div className="mt-0.5 text-lg font-semibold tabular-nums">{agent.toolkits.length}</div>
          </div>
          <div className="rounded-lg border border-border/80 bg-background/60 px-3 py-2">
            <div className="text-[10px] uppercase tracking-wide text-muted-foreground">{lt("有效 MCP 服务")}</div>
            <div className="mt-0.5 text-lg font-semibold tabular-nums">{agent.effectiveServers.length}</div>
          </div>
          <div className="rounded-lg border border-border/80 bg-background/60 px-3 py-2">
            <div className="text-[10px] uppercase tracking-wide text-muted-foreground">{lt("已列工具")}</div>
            <div className="mt-0.5 text-lg font-semibold tabular-nums">{agent.declaredToolCount}</div>
            {hasFullSurface && <div className="text-[10px] text-amber-700">{lt("另有")} {agent.fullSurfaceServers.length} {lt("个全量工具面（工具数未知）")}</div>}
          </div>
          <div className="rounded-lg border border-border/80 bg-background/60 px-3 py-2">
            <div className="text-[10px] uppercase tracking-wide text-muted-foreground">{lt("RBAC 投影")}</div>
            <div className={cn("mt-0.5 text-sm font-semibold", rbac.bound ? "text-emerald-700" : "text-amber-700")}>
              {rbac.bound ? ltFmt("{{0}} 条策略 · 放行动作 {{1}}", [rbac.policyCount, rbac.allowedActionCount]) : lt("未绑定")}
            </div>
            <div className="font-mono text-[10px] text-muted-foreground">{agent.rbacPrincipal}</div>
          </div>
        </div>
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] xl:items-start">
        <Card title={lt("有效工具面（toolkit → MCP → tools）")} subtitle={lt("展示面复用 runner 的 effectiveMcpTools 口径；未声明 allowTools 的服务保持「全量工具面」。")} testId="infra-agent-effective-servers">
          {runtime ? (
            <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-800">
              {lt("运行时主体不携带 pack 工具包声明；此处展示的是 RBAC 放行投影，实际挂载的 MCP 工具由运行域加载的 pack 决定。")}
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-muted-foreground">{lt("工具包")}</span>
                {agent.toolkits.length === 0 ? (
                  <Chip>{lt("未声明 resources.toolkits")}</Chip>
                ) : (
                  agent.toolkits.map((t) => (
                    <Chip key={t.key} tone="primary">
                      {t.title} <span className="font-mono opacity-70">({t.toolkitId})</span>
                    </Chip>
                  ))
                )}
              </div>
              {agent.effectiveServers.length === 0 ? (
                <EmptyHint>{lt("该角色没有解析出有效 MCP 服务：镜像/资源绑定为空，或 pack 未声明 mcpServers。")}</EmptyHint>
              ) : (
                <div className="space-y-2">
                  {agent.effectiveServers.map((srv) => (
                    <div key={srv.server} className="rounded-lg border border-border/80 bg-background p-2.5" data-testid={`infra-agent-server-${srv.server}`}>
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <span className="font-mono text-xs font-semibold text-foreground">{srv.server}</span>
                        {srv.fullSurface && <Chip tone="amber">{lt("全量工具面")}</Chip>}
                      </div>
                      <div className="mt-1.5">
                        <AllowToolsFace allowTools={srv.allowTools} />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </Card>

        <div className="space-y-4">
          <Card title={lt("技能 / 看板 / 记忆")} testId="infra-agent-resources">
            <div className="space-y-3">
              <div>
                <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{lt("技能")}</div>
                {agent.skills.length === 0 ? (
                  <div className="text-xs text-muted-foreground">{lt("未关联技能（pack 级 skills 未按角色区分）。")}</div>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {agent.skills.map((s) => (
                      <Chip key={s} tone="primary">{s}</Chip>
                    ))}
                  </div>
                )}
              </div>
              <div>
                <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{lt("看板")}</div>
                {agent.dashboards.length === 0 ? (
                  <div className="text-xs text-muted-foreground">{lt("该主体没有可见的 pack 看板声明。")}</div>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {agent.dashboards.map((d) => (
                      <CapabilityAnchor key={d.key} href={d.href}>
                        {d.title}
                      </CapabilityAnchor>
                    ))}
                  </div>
                )}
              </div>
              <div>
                <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{lt("记忆策略")}</div>
                {(() => {
                  const axes = flattenPolicy(agent.memoryPolicy);
                  if (axes.length === 0 && !agent.memoryGuidance) {
                    return <div className="text-xs text-muted-foreground">{lt("未声明 memory 策略。")}</div>;
                  }
                  return (
                    <div className="space-y-2">
                      {axes.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {axes.map((axis) => (
                            <span key={axis} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                              {axis}
                            </span>
                          ))}
                        </div>
                      )}
                      {agent.memoryGuidance && (
                        <div className="rounded-md border border-border/70 bg-muted/20 px-2.5 py-2 text-[11px] leading-relaxed text-muted-foreground">
                          {lt("角色记忆指导：")}{agent.memoryGuidance}
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>
            </div>
          </Card>

          <Card title={lt("RBAC 放行面")} subtitle={ltFmt("主体 {{0}}", [agent.rbacPrincipal])} testId="infra-agent-rbac">
            {!rbac.bound ? (
              <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-800">
                {lt("RBAC 中没有找到")} <span className="font-mono">{agent.rbacPrincipal}</span> {lt("的投影：这是 pack 声明的角色模板，尚未与运行时主体绑定。模板声明的工具面不等于运行时已放行。")}
              </div>
            ) : (
              <div className="space-y-2.5">
                <div className="flex flex-wrap gap-1.5">
                  <Chip>{lt("策略")} {rbac.policyCount}</Chip>
                  <Chip>{lt("放行动作")} {rbac.allowedActionCount}</Chip>
                  <Chip>{rbac.tools.length} {lt("个工具")}</Chip>
                  <Chip>{rbac.directPolicies.length} {lt("条直接策略")}</Chip>
                </div>
                {rbac.tools.length > 0 && (
                  <div>
                    <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{lt("可调用工具")}</div>
                    <div className="flex flex-wrap gap-1.5">
                      {rbac.tools.slice(0, 16).map((t) => (
                        <span key={toolLabel(t)} className="rounded border border-border/70 bg-background px-1.5 py-0.5 font-mono text-[11px]">
                          {toolLabel(t)}
                        </span>
                      ))}
                      {rbac.tools.length > 16 && <Chip>{lt("另有")} {rbac.tools.length - 16} {lt("个")}</Chip>}
                    </div>
                  </div>
                )}
                {!runtime && rbac.tools.length === 0 && (
                  <div className="text-xs text-muted-foreground">
                    {lt("该主体已有策略投影（")}{rbac.policyCount} {lt("条），但当前没有解析出可调用工具；以策略与运行域实际挂载为准。")}
                  </div>
                )}
                {rbac.directPolicies.length > 0 && (
                  <div>
                    <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{lt("直接策略资源")}</div>
                    <div className="space-y-1">
                      {rbac.directPolicies.slice(0, 12).map((p) => {
                        const row = p as { resource?: string; actions?: string[]; effect?: string; mode?: string };
                        return (
                          <div key={`${row.resource ?? "policy"}-${(row.actions ?? []).join(",")}-${row.effect ?? ""}-${row.mode ?? ""}`} className="flex flex-wrap items-center gap-1.5 rounded border border-border/70 bg-background px-2 py-1 text-[11px]">
                            <span className="break-all font-mono text-foreground">{row.resource ?? "—"}</span>
                            {Array.isArray(row.actions) && row.actions.length > 0 && <span className="font-mono text-muted-foreground">[{row.actions.join(", ")}]</span>}
                            {row.effect && <Chip tone={row.effect === "deny" ? "red" : "green"}>{row.effect}</Chip>}
                            {row.mode && <span className="text-muted-foreground">{row.mode}</span>}
                          </div>
                        );
                      })}
                      {rbac.directPolicies.length > 12 && <Chip>{lt("另有")} {rbac.directPolicies.length - 12} {lt("条")}</Chip>}
                    </div>
                  </div>
                )}
                {runtime && (agent.allowedResources?.length ?? 0) > 0 && (
                  <div>
                    <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{lt("放行资源")}</div>
                    <div className="space-y-1">
                      {(agent.allowedResources ?? []).slice(0, 12).map((r) => (
                        <div key={`${r.resource ?? "resource"}-${(r.actions ?? []).join(",")}`} className="rounded border border-border/70 bg-background px-2 py-1 font-mono text-[11px] text-muted-foreground">
                          {r.resource ?? "—"} {r.actions?.length ? `[${r.actions.join(", ")}]` : ""}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </Card>
        </div>
      </div>

      {agent.notes.length > 0 && (
        <div className="flex items-start gap-2 rounded-lg border border-border/70 bg-muted/20 px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <div className="space-y-1">
            {agent.notes.map((n) => (
              <div key={n}>{n}</div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function AgentsView({
  overview,
  selectedKey,
  onSelect,
}: {
  overview: InfraOverview;
  selectedKey: string | null;
  onSelect: (agentKey: string) => void;
}) {
  const agents = overview.capabilities.agents;
  const roleTemplates = agents.filter((a) => a.kind === "role_template");
  const runtimeAgents = agents.filter((a) => a.kind === "runtime");
  const selected = agents.find((a) => a.key === selectedKey) ?? agents[0] ?? null;
  const unboundTemplates = roleTemplates.filter((a) => !a.rbac.bound).length;
  return (
    <div className="space-y-4" data-testid="infra-agents-view">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
        <span>{roleTemplates.length} {lt("个 Pack 角色模板")}</span>
        <span>{runtimeAgents.length} {lt("个运行时主体")}</span>
        {unboundTemplates > 0 && <span className="font-medium text-amber-700">{unboundTemplates} {lt("个角色模板未绑定 RBAC")}</span>}
        <span className="ml-auto">{lt("同一主体在“声明面 / 有效工具面 / RBAC 放行面”分开看；模板 ≠ 正在运行的会话。")}</span>
      </div>
      {agents.length === 0 ? (
        <EmptyHint>{lt("当前没有 pack 角色模板，也没有观测到运行时 Agent 主体。")}</EmptyHint>
      ) : (
        <div className="grid gap-4 xl:grid-cols-[300px_minmax(0,1fr)] xl:items-start">
          <div className="min-w-0 xl:sticky xl:top-[48px] xl:max-h-[calc(100vh-70px)] xl:overflow-y-auto">
          <Card title={ltFmt("主体清单（{{0}}）", [agents.length])} subtitle={lt("先选主体，右侧看它实际装配出什么。")} testId="infra-agent-roster">
            <div className="space-y-3">
              {runtimeAgents.length > 0 && (
                <div>
                  <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{lt("运行时主体（")}{runtimeAgents.length}{lt("）")}</div>
                  <div className="space-y-1.5">
                    {runtimeAgents.map((a) => {
                      const active = selected?.key === a.key;
                      return (
                        <button
                          key={a.key}
                          type="button"
                          data-testid={`infra-agent-item-${a.key}`}
                          aria-pressed={active}
                          onClick={() => onSelect(a.key)}
                          className={cn(
                            "w-full rounded-lg border px-2.5 py-2 text-left transition-colors",
                            active ? "border-primary bg-primary/[0.05] ring-1 ring-primary/20" : "border-border/80 bg-background hover:border-primary/40 hover:bg-muted/20",
                          )}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-xs font-semibold">{a.name}</span>
                            <Chip tone="amber">runtime</Chip>
                          </div>
                          <div className="mt-0.5 truncate text-[11px] text-muted-foreground">{a.description}</div>
                          <div className="mt-1 flex flex-wrap gap-1">
                            <Chip>{a.rbac.policyCount} {lt("条策略")}</Chip>
                            <Chip>{a.rbac.allowedActionCount} {lt("个放行动作")}</Chip>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
              {roleTemplates.length > 0 && (
                <div>
                  <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{lt("Pack 角色模板（")}{roleTemplates.length}{lt("）")}</div>
                  <div className="space-y-1.5">
                    {roleTemplates.map((a) => {
                      const active = selected?.key === a.key;
                      return (
                        <button
                          key={a.key}
                          type="button"
                          data-testid={`infra-agent-item-${a.key}`}
                          aria-pressed={active}
                          onClick={() => onSelect(a.key)}
                          className={cn(
                            "w-full rounded-lg border px-2.5 py-2 text-left transition-colors",
                            active ? "border-primary bg-primary/[0.05] ring-1 ring-primary/20" : "border-border/80 bg-background hover:border-primary/40 hover:bg-muted/20",
                          )}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-xs font-semibold">{a.name}</span>
                            <span className="font-mono text-[10px] text-muted-foreground">{a.agentId}</span>
                          </div>
                          <div className="mt-0.5 truncate text-[11px] text-muted-foreground">{a.packName}</div>
                          <div className="mt-1 flex flex-wrap gap-1">
                            <Chip>{a.toolkits.length} {lt("工具包")}</Chip>
                            <Chip tone={a.rbac.bound ? "green" : "amber"}>{a.rbac.bound ? lt("已绑定 RBAC") : lt("未绑定 RBAC")}</Chip>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </Card>
          </div>
          {selected && <AgentDetailCard agent={selected} />}
        </div>
      )}
    </div>
  );
}

// ── 右侧：Agent 视角 / 来源与缺口 / 可读出口 ───────────────────────────────

function AgentViewCard({ layer }: { layer: InfraLayer }) {
  const agent = layer.agent;
  const tools = agent?.tools ?? [];
  const rows = agent?.rows ?? [];
  const scopes = agent?.scopes ?? [];
  const notes = agent?.notes ?? [];
  return (
    <Card title={lt("Agent 看到的是什么")} testId="infra-agent-card" className="border-primary/30 bg-primary/[0.025]">
      <p className="text-sm leading-relaxed text-foreground">{agent?.headline}</p>
      {scopes.length > 0 && (
        <dl className="mt-3 space-y-1.5">
          {scopes.map((s) => (
            <div key={s.label} className="grid grid-cols-[84px_minmax(0,1fr)] gap-2 text-xs">
              <dt className="text-muted-foreground">{s.label}</dt>
              <dd className="break-words text-foreground">{s.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {tools.length > 0 && (
        <div className="mt-3">
          <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{lt("可调用工具 / 动作（")}{tools.length}{lt("）")}</div>
          <div className="space-y-1">
            {tools.slice(0, 12).map((t) => (
              <div key={[t.principal ?? "", t.server ?? "", t.name, t.description ?? ""].join("|")} className="rounded-md border border-border/70 bg-background/70 px-2 py-1.5 text-xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-mono font-medium text-foreground">{t.name}</span>
                  {t.server && <Chip>{t.server}</Chip>}
                  {t.principal && <Chip tone="primary">{t.principal}</Chip>}
                </div>
                {t.description && <div className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">{t.description}</div>}
              </div>
            ))}
            {tools.length > 12 && <div className="text-[11px] text-muted-foreground">{lt("另有")} {tools.length - 12} {lt("个；完整清单见 JSON 快照。")}</div>}
          </div>
        </div>
      )}
      {layer.id === "mcp" && rows.length > 0 && (
        <div className="mt-3">
          <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{lt("pack 绑定 → allowTools（")}{rows.length}{lt("）")}</div>
          <div className="space-y-1.5">
            {rows.map((b) => {
              const binding = b as unknown as McpBindingRow;
              return (
                <div key={`${binding.packId}-${binding.server}`} className="rounded-md border border-border/70 bg-background/70 px-2 py-1.5 text-xs">
                  <div className="flex flex-wrap items-center gap-1">
                    <Chip tone="primary">{binding.packName}</Chip>
                    <span className="text-muted-foreground">→</span>
                    <span className="font-mono">{binding.server}</span>
                  </div>
                  <div className="mt-0.5 break-words font-mono text-[11px] text-muted-foreground">
                    {binding.allowTools?.length ? binding.allowTools.join(", ") : lt("未限制工具清单")}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
      {layer.id !== "mcp" && layer.id !== "rbac" && rows.length > 0 && (
        <div className="mt-3">
          <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{lt("绑定 / 生效行（")}{rows.length}{lt("）")}</div>
          <div className="space-y-1">
            {rows.slice(0, 8).map((r) => {
              const row = r as Record<string, unknown>;
              const allowTools = Array.isArray(row.allowTools) ? (row.allowTools as string[]) : [];
              return (
                <div key={Object.values(row).map(String).join("|")} className="rounded-md border border-border/70 bg-background/70 px-2 py-1.5 text-xs">
                  {typeof row.packName === "string" ? (
                    <>
                      <Chip tone="primary">{row.packName}</Chip>
                      <span className="ml-1 text-muted-foreground">→</span>
                      <span className="ml-1 font-mono">{String(row.server ?? "")}</span>
                      <div className="mt-0.5 break-words font-mono text-[11px] text-muted-foreground">
                        {allowTools.length ? allowTools.join(", ") : lt("未限制工具清单")}
                      </div>
                    </>
                  ) : (
                    <span className="break-words">{typeof row.name === "string" ? row.name : JSON.stringify(row)}</span>
                  )}
                </div>
              );
            })}
            {rows.length > 8 && <div className="text-[11px] text-muted-foreground">{lt("另有")} {rows.length - 8} {lt("行；完整清单见 JSON 快照。")}</div>}
          </div>
        </div>
      )}
      {notes.length > 0 && (
        <ul className="mt-3 space-y-1 border-t border-border/60 pt-2.5 text-[11.5px] leading-relaxed text-muted-foreground">
          {notes.map((n) => (
            <li key={n} className="flex gap-1.5">
              <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-muted-foreground/60" />
              <span>{n}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function SourcesCard({ layer }: { layer: InfraLayer }) {
  const sources = layer.sources ?? [];
  const gaps = layer.gaps ?? [];
  return (
    <div className="space-y-4" data-testid="infra-sources">
      <Card title={lt("数据来源")} subtitle={lt("未配置 / 空 / 不可达分开说；来源名与真实端点一致。")}>
        {sources.length === 0 ? (
          <div className="text-xs text-muted-foreground">{lt("没有来源记录。")}</div>
        ) : (
          <ul className="space-y-2">
            {sources.map((s: InfraSource) => (
              <li key={s.id} className="rounded-md border border-border/70 bg-background/70 px-2.5 py-2 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <span className="font-medium text-foreground">{s.label}</span>
                  <span className={cn("inline-flex items-center rounded-full border px-1.5 py-0.5 text-[10px] font-medium", sourceTone(s.state))}>
                    {s.state}
                  </span>
                </div>
                {s.detail && <div className="mt-1 break-words font-mono text-[11px] leading-relaxed text-muted-foreground">{s.detail}</div>}
              </li>
            ))}
          </ul>
        )}
      </Card>
      {gaps.length > 0 && (
        <Card title={ltFmt("缺口与降级说明（{{0}}）", [gaps.length])} testId="infra-gaps" className="border-amber-200/80 bg-amber-50/40">
          <ul className="space-y-2">
            {gaps.map((g) => (
              <li key={g.code} className="flex gap-2 text-xs leading-relaxed text-amber-900">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                <span>
                  <span className="mr-1 font-mono text-[10px] text-amber-700">{g.code}</span>
                  {g.message}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

function AgentExportsCard({ overview }: { overview: InfraOverview }) {
  const [copied, setCopied] = useState<"json" | "md" | null>(null);
  const [busy, setBusy] = useState<"json" | "md" | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const copy = useCallback(
    async (kind: "json" | "md") => {
      setBusy(kind);
      setErr(null);
      try {
        const text = kind === "json" ? JSON.stringify(overview, null, 2) : await fetchInfraMarkdown();
        await copyToClipboard(text);
        setCopied(kind);
        setTimeout(() => setCopied((cur) => (cur === kind ? null : cur)), 1800);
      } catch (e) {
        setErr(String((e as { message?: string })?.message ?? e));
      } finally {
        setBusy(null);
      }
    },
    [overview],
  );
  return (
    <Card title={lt("Agent 可读出口")} subtitle={lt("人类页面与 Agent 读同一份对象；不额外维护摘要。")}>
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2 rounded-md border border-border/70 bg-background/70 px-2.5 py-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-xs font-medium"><FileJson className="h-3.5 w-3.5 text-primary" /> {lt("JSON 快照")}</div>
            <a href={overview.links.json} target="_blank" rel="noreferrer" className="block truncate font-mono text-[11px] text-muted-foreground hover:text-primary hover:underline">
              {overview.links.json}
            </a>
          </div>
          <button
            type="button"
            data-testid="infra-copy-json"
            onClick={() => copy("json")}
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] font-medium hover:border-primary/50 hover:text-primary"
          >
            {busy === "json" ? <Loader2 className="h-3 w-3 animate-spin" /> : copied === "json" ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
            {copied === "json" ? lt("已复制") : lt("复制")}
          </button>
        </div>
        <div className="flex items-center justify-between gap-2 rounded-md border border-border/70 bg-background/70 px-2.5 py-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-xs font-medium"><FileText className="h-3.5 w-3.5 text-primary" /> {lt("Markdown 快照")}</div>
            <a href={overview.links.markdown} target="_blank" rel="noreferrer" className="block truncate font-mono text-[11px] text-muted-foreground hover:text-primary hover:underline">
              {overview.links.markdown}
            </a>
          </div>
          <button
            type="button"
            data-testid="infra-copy-md"
            onClick={() => copy("md")}
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] font-medium hover:border-primary/50 hover:text-primary"
          >
            {busy === "md" ? <Loader2 className="h-3 w-3 animate-spin" /> : copied === "md" ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
            {copied === "md" ? lt("已复制") : lt("复制")}
          </button>
        </div>
        {err && <div className="text-[11px] text-red-600">{lt("复制失败：")}{err}{lt("（可直接打开右侧链接读取原文）")}</div>}
        <div className="text-[11px] leading-relaxed text-muted-foreground">
          schemaVersion {overview.schemaVersion} {lt("· 生成于")} {formatWhen(overview.generatedAt)} · viewer {overview.viewer?.email ?? lt("匿名")}
        </div>
      </div>
    </Card>
  );
}

// ── 主视图 ──────────────────────────────────────────────────────────────────

export function InfraView({ fetchImpl = fetch }: { fetchImpl?: typeof fetch } = {}) {
  const [overview, setOverview] = useState<InfraOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<InfraMode>(() => readInfraHash().mode);
  const [active, setActive] = useState<string>(() => readLayerFromHash() ?? "knowledge");
  const [selectedPackId, setSelectedPackId] = useState<string | null>(() => readInfraHash().pack);
  const [selectedAgentKey, setSelectedAgentKey] = useState<string | null>(() => readInfraHash().agent);
  const [notice, setNotice] = useState<string | null>(null);
  const [showMd, setShowMd] = useState(false);
  const [mdText, setMdText] = useState<string | null>(null);
  const [mdError, setMdError] = useState<string | null>(null);
  const [mdLoading, setMdLoading] = useState(false);
  const [mdCopied, setMdCopied] = useState(false);
  const noticeTimer = useRef<number | null>(null);
  const requestSeq = useRef(0);
  const modeTabsRef = useRef<HTMLDivElement | null>(null);

  // The three infra faces stay on one scrollable line on narrow screens; keep
  // the active face visible on mode changes and deep links.
  // biome-ignore lint/correctness/useExhaustiveDependencies: mode is the deliberate scroll trigger; the selected face is read from the DOM after render.
  useEffect(() => {
    const nav = modeTabsRef.current;
    const active = nav?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!nav || !active || nav.scrollWidth <= nav.clientWidth) return;
    const left = active.offsetLeft - (nav.clientWidth - active.offsetWidth) / 2;
    nav.scrollTo({ left: Math.max(0, left), behavior: "smooth" });
  }, [mode]);

  const flash = useCallback((message: string) => {
    setNotice(message);
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(null), 2400);
  }, []);

  const load = useCallback(async () => {
    const seq = ++requestSeq.current;
    setLoading(true);
    setError(null);
    try {
      const doc = await fetchInfraOverview({ fetchImpl });
      if (seq !== requestSeq.current) return;
      setOverview(doc);
      setActive((cur) => (doc.layers.some((l) => l.id === cur) ? cur : doc.layers[0]?.id ?? "knowledge"));
      const packsLayer = doc.layers.find((l) => l.id === "packs");
      const packs = ((packsLayer?.details as { packs?: { packId?: string }[] } | undefined)?.packs ?? []).filter(
        (p): p is { packId: string } => typeof p.packId === "string" && p.packId.length > 0,
      );
      setSelectedPackId((cur) => (cur && packs.some((p) => p.packId === cur) ? cur : packs[0]?.packId ?? null));
      const agents = doc.capabilities?.agents ?? [];
      setSelectedAgentKey((cur) => (cur && agents.some((a) => a.key === cur) ? cur : agents[0]?.key ?? null));
    } catch (e) {
      if (seq !== requestSeq.current) return;
      setError(String((e as { message?: string })?.message ?? e));
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [fetchImpl]);

  useEffect(() => {
    void load();
    return () => {
      if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    };
  }, [load]);

  useEffect(() => {
    const onHash = () => {
      const state = readInfraHash();
      setMode(state.mode);
      if (state.layer) setActive(state.layer);
      if (state.pack !== null) setSelectedPackId(state.pack);
      if (state.agent !== null) setSelectedAgentKey(state.agent);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const selectLayer = useCallback(
    (id: string) => {
      setMode("layers");
      setActive(id);
      writeInfraHash({ layer: id, ...(id === "packs" && selectedPackId ? { pack: selectedPackId } : {}) });
    },
    [selectedPackId],
  );

  const selectPack = useCallback((packId: string) => {
    setMode("layers");
    setActive("packs");
    setSelectedPackId(packId);
    writeInfraHash({ layer: "packs", pack: packId });
  }, []);

  const openAgent = useCallback((agentKey: string) => {
    setMode("agents");
    setSelectedAgentKey(agentKey);
    writeInfraHash({ view: "agents", agent: agentKey });
  }, []);

  const changeMode = useCallback(
    (next: InfraMode) => {
      setMode(next);
      if (next === "layers") {
        writeInfraHash({ layer: active, ...(active === "packs" && selectedPackId ? { pack: selectedPackId } : {}) });
      } else if (next === "agents") {
        writeInfraHash({ view: "agents", ...(selectedAgentKey ? { agent: selectedAgentKey } : {}) });
      } else {
        writeInfraHash({ view: "capabilities" });
      }
    },
    [active, selectedAgentKey, selectedPackId],
  );

  const copyJson = useCallback(async () => {
    if (!overview) return;
    try {
      await copyToClipboard(JSON.stringify(overview, null, 2));
      flash(lt("已复制 Agent JSON 快照（与页面同一份）"));
    } catch (e) {
      flash(ltFmt("复制失败：{{0}}", [String((e as { message?: string })?.message ?? e)]));
    }
  }, [flash, overview]);

  useEffect(() => {
    if (!showMd) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setShowMd(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showMd]);

  const openMarkdown = useCallback(async () => {
    setShowMd(true);
    setMdCopied(false);
    if (mdText !== null && !mdError) return;
    setMdLoading(true);
    setMdError(null);
    try {
      setMdText(await fetchInfraMarkdown({ fetchImpl }));
    } catch (e) {
      setMdError(String((e as { message?: string })?.message ?? e));
    } finally {
      setMdLoading(false);
    }
  }, [fetchImpl, mdError, mdText]);

  const copyMarkdown = useCallback(async () => {
    try {
      const text = mdText ?? (await fetchInfraMarkdown({ fetchImpl }));
      if (mdText === null) setMdText(text);
      await copyToClipboard(text);
      setMdCopied(true);
      flash(lt("已复制 Agent Markdown 快照"));
    } catch (e) {
      flash(ltFmt("复制失败：{{0}}", [String((e as { message?: string })?.message ?? e)]));
    }
  }, [fetchImpl, flash, mdText]);

  const activeLayer = overview?.layers.find((l) => l.id === active) ?? overview?.layers[0] ?? null;
  const agentSummary = overview?.summary?.agent;
  const capCounts = overview?.capabilities
    ? {
        dashboards: overview.capabilities.dashboards.length,
        toolkits: overview.capabilities.toolkits.length,
        views: overview.capabilities.views?.length ?? 0,
        roleTemplates: overview.capabilities.agents.filter((a) => a.kind === "role_template").length,
        runtimeAgents: overview.capabilities.agents.filter((a) => a.kind === "runtime").length,
      }
    : null;
  const modeTabs: { id: InfraMode; label: string; hint: string; icon: LucideIcon; count: string }[] = [
    { id: "layers", label: lt("基础层"), hint: lt("七层供给面：健康 / 来源 / 缺口"), count: ltFmt("{{0}} 层", [overview?.layers.length ?? 7]), icon: Layers },
    {
      id: "capabilities",
      label: lt("能力目录"),
      hint: lt("dashboards / toolkits / remote views 跨层注册表"),
      count: capCounts
        ? ltFmt("{{0}} 看板 · {{1}} 工具包{{2}}", [capCounts.dashboards, capCounts.toolkits, capCounts.views ? ltFmt(" · {{0}} 只读视图", [capCounts.views]) : ""])
        : "—",
      icon: Boxes,
    },
    { id: "agents", label: lt("Agent 视角"), hint: lt("角色模板 / 运行时主体实际装配面"), count: capCounts ? ltFmt("{{0}} 模板 · {{1}} 运行时", [capCounts.roleTemplates, capCounts.runtimeAgents]) : "—", icon: Bot },
  ];

  return (
    <Container className="space-y-3 px-4 pb-10 pt-5 sm:px-6">
      <div data-testid="infra-view" className="space-y-3.5">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-[0.16em] text-muted-foreground">
                <Layers className="h-3.5 w-3.5" /> Facet Infrastructure
              </span>
              <span className="text-border">/</span>
              <h1 className="text-[22px] font-semibold leading-tight tracking-tight">{lt("平台基础层观测台")}</h1>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              {lt("七层供给、能力注册表与 Agent 装配面共用同一份快照；你在这里看到的，就是 Agent 读")}{" "}
              <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px] text-foreground">/api/infra/overview</code> {lt("得到的。")}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="infra-refresh"
              onClick={() => void load()}
              disabled={loading}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-background px-2.5 text-xs font-medium hover:border-primary/50 hover:text-primary disabled:opacity-50"
            >
              <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} /> {lt("刷新")}
            </button>
            <button
              type="button"
              data-testid="infra-copy-json-top"
              onClick={() => void copyJson()}
              disabled={!overview}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-background px-2.5 text-xs font-medium hover:border-primary/50 hover:text-primary disabled:opacity-50"
            >
              <FileJson className="h-3.5 w-3.5" /> {lt("复制 Agent JSON")}
            </button>
            <button
              type="button"
              data-testid="infra-open-markdown"
              onClick={() => void openMarkdown()}
              disabled={!overview}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-background px-2.5 text-xs font-medium hover:border-primary/50 hover:text-primary disabled:opacity-50"
            >
              <FileText className="h-3.5 w-3.5" /> Agent Markdown
            </button>
          </div>
        </header>

        {notice && (
          <div data-testid="infra-notice" className="rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-xs text-primary">
            {notice}
          </div>
        )}

        {error && !overview ? (
          <Card title={lt("基础层快照读取失败")}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-2 text-sm text-red-700">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
              <button type="button" onClick={() => void load()} className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground">
                {lt("重试")}
              </button>
            </div>
          </Card>
        ) : !overview ? (
          <div className="flex items-center gap-2 rounded-xl border border-border bg-card px-4 py-12 text-sm text-muted-foreground" data-testid="infra-loading">
            <Loader2 className="h-4 w-4 animate-spin" /> {lt("正在读取七层基础层快照…")}
          </div>
        ) : (
          <>
            {error && (
              <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800" data-testid="infra-refresh-error">
                {lt("刷新失败，当前显示上一次快照：")}{error}
              </div>
            )}

            <div data-testid="infra-health-line" className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 rounded-lg border border-border/70 bg-muted/20 px-3 py-2 text-[11px] text-muted-foreground">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="font-medium text-foreground">
                  {overview.summary.total} {lt("层：")}{overview.summary.ok} {lt("可用 ·")} {overview.summary.degraded} {lt("部分可用 ·")} {overview.summary.unconfigured} {lt("未配置 ·")} {overview.summary.unavailable} {lt("读不到")}
                </span>
                {agentSummary && (
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="text-border">|</span>
                    <span>MCP {agentSummary.mcpServers}</span>
                    <span>{lt("允许工具")} {agentSummary.mcpAllowTools}</span>
                    <span>RBAC Agent {agentSummary.rbacAgents}</span>
                    <span>{lt("技能")} {agentSummary.skills}</span>
                    <span>Packs {agentSummary.packs}</span>
                    <span>{lt("知库")} {agentSummary.knowledgePages ?? lt("未观测")}</span>
                    <span>{lt("永忆")} {agentSummary.memoryEntries ?? lt("未观测")}</span>
                    {overview.capabilities && (
                      <span>
                        {lt("｜")} {overview.capabilities.dashboards.length} {lt("看板 ·")} {overview.capabilities.toolkits.length} {lt("工具包 ·")} {overview.capabilities.agents.length} Agent
                        {overview.capabilities.views?.length ? ltFmt(" · {{0}} 云端视图", [overview.capabilities.views.length]) : ""}
                      </span>
                    )}
                  </span>
                )}
              </div>
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                <Clock className="h-3.5 w-3.5" /> {formatWhen(overview.generatedAt)} · {overview.viewer?.email ?? lt("匿名")}
              </span>
            </div>

            <div data-testid="infra-mode-bar" className="sticky top-0 z-20 -mx-1 rounded-b-xl border-b border-border bg-background/95 px-1 backdrop-blur supports-[backdrop-filter]:bg-background/85">
              <div className="flex items-end justify-between gap-3">
                <div
                  ref={modeTabsRef}
                  className="flex min-w-0 flex-1 flex-nowrap items-end gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                  role="tablist"
                  aria-label={lt("基础层视图")}
                >
                  {modeTabs.map((tab) => {
                    const Icon = tab.icon;
                    const selected = mode === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={selected}
                        data-testid={`infra-mode-${tab.id}`}
                        onClick={() => changeMode(tab.id)}
                        className={cn(
                          "-mb-px inline-flex shrink-0 items-center gap-2 whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium transition-colors sm:px-3.5",
                          selected ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:border-border hover:text-foreground",
                        )}
                      >
                        <Icon className={cn("h-4 w-4", selected ? "text-primary" : "text-muted-foreground")} />
                        {tab.label}
                        <span className={cn("rounded-full px-1.5 py-0.5 text-[10px] font-medium tabular-nums", selected ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground")}>
                          {tab.count}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <div className="hidden pb-2.5 text-[11px] text-muted-foreground lg:block">
                  {modeTabs.find((t) => t.id === mode)?.hint}
                </div>
              </div>
            </div>

            {mode === "layers" && (
              <>
                <div className="sticky top-[43px] z-10 grid grid-cols-2 gap-1 rounded-xl border border-border bg-background/95 p-1 shadow-sm backdrop-blur supports-[backdrop-filter]:bg-background/90 sm:grid-cols-3 xl:grid-cols-7" data-testid="infra-layer-rail">
                  {overview.layers.map((layer) => {
                    const Icon = layerIcon(layer.id);
                    const first = layer.summary?.[0];
                    const selected = activeLayer?.id === layer.id;
                    const statusText = layer.status === "ok" ? "text-emerald-700" : layer.status === "degraded" ? "text-amber-700" : layer.status === "unavailable" ? "text-red-600" : "text-muted-foreground";
                    return (
                      <button
                        key={layer.id}
                        type="button"
                        data-testid={`infra-layer-tab-${layer.id}`}
                        aria-pressed={selected}
                        onClick={() => selectLayer(layer.id)}
                        className={cn(
                          "relative flex flex-col gap-1 rounded-lg px-3 py-2.5 text-left transition-all",
                          selected ? "bg-primary/[0.06] shadow-sm ring-1 ring-primary/35" : "hover:bg-muted/50",
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-2 text-[13px] font-semibold">
                            <Icon className={cn("h-4 w-4", selected ? "text-primary" : "text-muted-foreground")} />
                            {lt(layer.name)}
                          </span>
                          <span data-testid={`infra-status-${layer.id}`} className={cn("inline-flex items-center gap-1 text-[10px] font-medium", statusText)}>
                            <span className={cn("h-1.5 w-1.5 rounded-full", infraStatusDot(layer.status))} />
                            {infraStatusLabel(layer.status)}
                          </span>
                        </div>
                        <div className="flex items-baseline gap-2">
                          <span className="text-lg font-semibold leading-none tabular-nums" data-testid={`infra-headline-${layer.id}`}>
                            {first && first.value !== null && first.value !== undefined && first.value !== "" ? first.value : "—"}
                          </span>
                          <span className="truncate text-[11px] text-muted-foreground">
                            {first?.label ?? layer.englishName}{first?.hint ? ` · ${first.hint}` : ""}
                          </span>
                        </div>
                        {selected && <span className="absolute inset-x-3 bottom-0 h-0.5 rounded-full bg-primary" />}
                      </button>
                    );
                  })}
                </div>

                {activeLayer && (
                  <div data-testid="infra-layer-detail" data-layer={activeLayer.id} className="space-y-4">
                    <div className="rounded-xl border border-border bg-card p-4">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            {(() => {
                              const Icon = layerIcon(activeLayer.id);
                              return <Icon className="h-5 w-5 text-primary" />;
                            })()}
                            <h2 className="text-lg font-semibold tracking-tight">{lt(activeLayer.name)}</h2>
                            <span className="text-xs text-muted-foreground">{activeLayer.englishName}</span>
                            <StatusPill status={activeLayer.status} testId={`infra-active-status-${activeLayer.id}`} />
                          </div>
                          <p className="mt-1.5 max-w-4xl text-sm leading-relaxed text-muted-foreground">{activeLayer.role}</p>
                        </div>
                        <HumanLinks layer={activeLayer} />
                      </div>
                      <div className="mt-4">
                        <MetricTiles layer={activeLayer} />
                      </div>
                    </div>

                    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
                      <div className="min-w-0 space-y-4">
                        <LayerCapabilitiesCard layer={activeLayer} capabilities={overview.capabilities} onOpenAgent={openAgent} />
                        {activeLayer.id === "knowledge" && <KnowledgeSection key={`${activeLayer.id}-${overview.generatedAt}`} layer={activeLayer} />}
                        {activeLayer.id === "memory" && <MemorySection layer={activeLayer} />}
                        {activeLayer.id === "rbac" && <RbacSection layer={activeLayer} />}
                        {activeLayer.id === "mcp" && <McpSection layer={activeLayer} />}
                        {activeLayer.id === "ciyuan" && <CiyuanSection layer={activeLayer} onRefresh={() => void load()} />}
                        {activeLayer.id === "skills" && <SkillsSection layer={activeLayer} />}
                        {activeLayer.id === "packs" && (
                          <PacksSection
                            layer={activeLayer}
                            selectedPackId={selectedPackId}
                            onSelectPack={selectPack}
                            onOpenAgent={openAgent}
                          />
                        )}
                      </div>
                      <div className="min-w-0 space-y-4">
                        <AgentViewCard layer={activeLayer} />
                        <SourcesCard layer={activeLayer} />
                        <AgentExportsCard overview={overview} />
                      </div>
                    </div>

                    {activeLayer.human?.notes?.length > 0 && (
                      <div className="flex items-start gap-2 rounded-lg border border-border/70 bg-muted/20 px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">
                        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        <div className="space-y-1">
                          {activeLayer.human.notes.map((n) => (
                            <div key={n}>{n}</div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}

            {mode === "capabilities" && (
              <CapabilitiesView
                overview={overview}
                onOpenAgent={openAgent}
                onOpenLayer={selectLayer}
                onOpenPack={selectPack}
              />
            )}

            {mode === "agents" && (
              <AgentsView overview={overview} selectedKey={selectedAgentKey} onSelect={openAgent} />
            )}
          </>
        )}

        {showMd && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="infra-markdown-title"
            onClick={() => setShowMd(false)}
          >
            <div
              className="flex max-h-[85vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-border bg-background shadow-xl"
              data-testid="infra-markdown-modal"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-5 py-3">
                <div>
                  <div id="infra-markdown-title" className="text-sm font-semibold">{lt("Agent Markdown 快照")}</div>
                  <div className="font-mono text-[11px] text-muted-foreground">GET /api/infra/overview.md</div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    data-testid="infra-markdown-copy"
                    onClick={() => void copyMarkdown()}
                    disabled={mdLoading}
                    className="inline-flex items-center gap-1 rounded-md border border-border px-2.5 py-1.5 text-xs font-medium hover:border-primary/50 hover:text-primary disabled:opacity-50"
                  >
                    {mdCopied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                    {mdCopied ? lt("已复制") : lt("复制 Markdown")}
                  </button>
                  <button
                    type="button"
                    data-testid="infra-markdown-close"
                    onClick={() => setShowMd(false)}
                    className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                    aria-label={lt("关闭")}
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>
              <div className="min-h-0 flex-1 overflow-auto p-5">
                {mdLoading ? (
                  <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> {lt("生成 Markdown 快照…")}</div>
                ) : mdError ? (
                  <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{lt("读取失败：")}{mdError}</div>
                ) : (
                  <pre data-testid="infra-markdown-preview" className="whitespace-pre-wrap break-words font-mono text-[12px] leading-relaxed">
                    {mdText}
                  </pre>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </Container>
  );
}