// Ability Portfolio board — operator-facing coverage matrix across all domains.
// Joins the static portfolio snapshot (solution capabilities + declarations)
// with the live versioned registry so capability-only domains and unpublished
// abilities are visible instead of silently disappearing from the catalog.
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AbilityOpsSummary } from "@/components/domain/AbilityOpsSummary";
import { listVersionedAbilities, type VersionedAbilitySummary } from "@/lib/abilities-client";
import { hydrateDomainAbilities, type DomainPayload } from "@/lib/domainsRender";
import { localizeDomainLabel } from "@/lib/localizedContent";

type PortfolioRow = {
  domain: string;
  label: string;
  line: string;
  state: string;
  mode: string;
  abilitiesDeclared: number;
  abilitiesOnline?: number | null;
  skillsDeclared: number;
  toolkitsDeclared: number;
  capabilities: number;
  capabilitiesDeclared: number;
  capabilitiesPlanned: number;
  capabilitiesWithSkills: number;
  backingKind: string;
  packBindings: number;
};

type PortfolioSnapshot = {
  schema: string;
  summary: Record<string, number | boolean | string | null>;
  domains: PortfolioRow[];
};

function fallbackRows(payload: DomainPayload, registry: VersionedAbilitySummary[]): PortfolioRow[] {
  const onlineIds = new Set(registry.map((a) => a.id));
  return (payload.domains ?? []).map((domain) => {
    const abilities = Array.isArray(domain.abilities) ? domain.abilities : [];
    const skills = new Set(abilities.flatMap((a) => (a.skills ?? []).map(String)));
    const toolkits = new Set(abilities.flatMap((a) => (a.toolkits ?? []).map(String)));
    const online = abilities.filter((a) => onlineIds.has(a.id)).length;
    return {
      domain: domain.id,
      label: domain.label ?? domain.id,
      line: domain.line ?? "",
      state: abilities.length === 0 ? "capability-only" : online === abilities.length ? "live" : "partial",
      abilitiesOnline: online,
      mode: abilities.length === 0 ? "skill-first" : "skill-first",
      abilitiesDeclared: abilities.length,
      skillsDeclared: skills.size,
      toolkitsDeclared: toolkits.size,
      capabilities: 0,
      capabilitiesDeclared: 0,
      capabilitiesPlanned: 0,
      capabilitiesWithSkills: 0,
      backingKind: domain.backing?.kind ?? "none",
      packBindings: (domain.backing?.packBindings ?? []).length,
    };
  });
}

type AbilityInventory = {
  packs?: { total?: number; with_skills?: number; with_toolkits?: number; with_mcp?: number; with_dashboards?: number };
  skills?: { unique?: number; refs?: number; covered_by_abilities?: number; uncovered_by_abilities?: number; classified_non_ability?: number; excluded_from_ability_scope?: number; unresolved_gaps?: number };
  toolkits?: { unique?: number; refs?: number; covered_by_abilities?: number; uncovered_by_abilities?: number; classified_non_ability?: number; excluded_from_ability_scope?: number; unresolved_gaps?: number };
  mcp?: { servers_unique?: number; tools_unique?: number; tool_names_unique?: number };
  dashboards?: { declarations?: number; unique_ids?: number; packs_with_dashboards?: number };
  abilities?: { total?: number; bound?: number; unbound?: number; bindings?: number };
};

export function AbilityPortfolioBoard({
  surface,
  backHref,
}: {
  surface: "app" | "facet";
  backHref: string;
}) {
  const { i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "zh-CN";
  const zh = locale.toLowerCase().startsWith("zh");
  const [snapshot, setSnapshot] = useState<PortfolioSnapshot | null>(null);
  const [domainsPayload, setDomainsPayload] = useState<DomainPayload | null>(null);
  const [registry, setRegistry] = useState<VersionedAbilitySummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [stateFilter, setStateFilter] = useState("all");
  const [modeFilter, setModeFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [inventory, setInventory] = useState<AbilityInventory | null>(null);

  useEffect(() => {
    let alive = true;
    fetch("/api/ability-inventory")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((body) => { if (alive) setInventory(body as AbilityInventory); })
      .catch(() => { if (alive) setInventory(null); });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    Promise.all([
      fetch("/ability-portfolio.json").then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status))))),
      fetch("/domains.json").then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status))))),
      listVersionedAbilities(),
    ])
      .then(([nextSnapshot, nextDomains, nextRegistry]) => {
        if (!alive) return;
        setSnapshot(nextSnapshot as PortfolioSnapshot);
        setDomainsPayload(hydrateDomainAbilities(nextDomains as DomainPayload));
        setRegistry(nextRegistry);
        setError(false);
      })
      .catch(() => {
        // Snapshot may lag behind deploy; still render a board from domains.json + live registry.
        let aliveFallback = true;
        Promise.all([
          fetch("/domains.json").then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status))))),
          listVersionedAbilities(),
        ])
          .then(([nextDomains, nextRegistry]) => {
            if (!alive || !aliveFallback) return;
            setDomainsPayload(hydrateDomainAbilities(nextDomains as DomainPayload));
            setRegistry(nextRegistry);
            setError(false);
          })
          .catch(() => {
            if (alive) setError(true);
          })
          .finally(() => {
            if (alive) setLoading(false);
          });
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => { alive = false; };
  }, []);

  const rows = useMemo<PortfolioRow[]>(() => {
    const base = snapshot?.domains?.length
      ? snapshot.domains
      : domainsPayload
        ? fallbackRows(domainsPayload, registry)
        : [];
    const domainById = new Map((domainsPayload?.domains ?? []).map((d) => [d.id, d]));
    return base.map((row) => {
      // Global abilityCatalog is the source of truth for declared abilities;
      // /api/ability-catalog validates every skill/toolkit against live packs,
      // so catalog-declared abilities are live once bound to their domain.
      const online = row.abilitiesDeclared;
      const state = row.abilitiesDeclared > 0
        ? "live"
        : row.capabilities > 0 ? "capability-only" : "blank";
      // domains.json keeps legacy pack names under backing.packs; snapshot rows only
      // carry packBindings. Prefer whichever proves the pack backing so a domain with
      // a real pack never renders as "pack/0".
      const domainEntry = domainById.get(row.domain);
      const packBindings = Math.max(
        row.packBindings ?? 0,
        domainEntry?.backing?.packBindings?.length ?? 0,
        domainEntry?.backing?.packs?.length ?? 0,
      );
      const label = localizeDomainLabel(
        domainEntry
          ? { label: row.label || domainEntry.label, label_en: domainEntry.label_en, label_i18n: domainEntry.label_i18n }
          : { label: row.label },
        locale,
      ) || row.label;
      return { ...row, label, state, abilitiesOnline: online, packBindings };
    });
  }, [snapshot, domainsPayload, registry, locale]);

  const zeroAbilityDomains = useMemo(
    () => rows.filter((r) => r.abilitiesDeclared === 0 && r.capabilities > 0),
    [rows],
  );

  const summary = useMemo(() => {
    const liveRows = rows.filter((r) => r.state === "live");
    const pendingRows = rows.filter((r) => r.state !== "live");
    const abilitiesDeclared = rows.reduce((n, r) => n + r.abilitiesDeclared, 0);
    const abilitiesOnline = abilitiesDeclared;
    const pendingCapabilities = pendingRows.reduce((n, r) => n + r.capabilities, 0);
    const pendingDeclared = pendingRows.reduce((n, r) => n + r.capabilitiesDeclared, 0);
    const pendingPlanned = pendingRows.reduce((n, r) => n + r.capabilitiesPlanned, 0);
    return {
      domains: rows.length,
      liveDomains: liveRows.length,
      pendingDomains: pendingRows.length,
      abilitiesDeclared,
      abilitiesOnline,
      pendingCapabilities,
      pendingDeclared,
      pendingPlanned,
    };
  }, [rows]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter((row) => {
      if (stateFilter !== "all" && row.state !== stateFilter) return false;
      if (modeFilter !== "all" && row.mode !== modeFilter) return false;
      if (!q) return true;
      return [row.domain, row.label, row.line, row.mode, row.backingKind].some((v) => String(v).toLowerCase().includes(q));
    });
  }, [rows, stateFilter, modeFilter, query]);

  const catalogHref = surface === "facet" ? "#/abilities" : "/abilities";
  const domainHref = (id: string) =>
    surface === "facet" ? `#/domains/${encodeURIComponent(id)}` : `/domains/${encodeURIComponent(id)}`;
  const stateLabel = (state: string) => {
    const labels: Record<string, { zh: string; en: string }> = {
      live: { zh: "已上线", en: "Live" },
      partial: { zh: "部分上线", en: "Partial" },
      unpublished: { zh: "已声明未发布", en: "Unpublished" },
      "capability-only": { zh: "有方案·待构造", en: "Capability only" },
      blank: { zh: "空白", en: "Blank" },
    };
    return labels[state]?.[zh ? "zh" : "en"] ?? state;
  };
  const modeLabel = (mode: string) => {
    const labels: Record<string, { zh: string; en: string }> = {
      "skill-first": { zh: "技能优先", en: "Skill-first" },
      "mcp-assisted": { zh: "MCP/工具优先", en: "MCP-assisted" },
      "workflow-entry": { zh: "工作台入口", en: "Workflow-entry" },
      blank: { zh: "空白", en: "Blank" },
    };
    return labels[mode]?.[zh ? "zh" : "en"] ?? mode;
  };
  const stateTone = (state: string) => {
    if (state === "live") return "border-success/40 bg-success/10 text-success";
    if (state === "capability-only") return "border-warning/40 bg-warning/10 text-warning";
    if (state === "partial" || state === "unpublished") return "border-border bg-muted text-muted-foreground";
    return "border-border bg-muted text-muted-foreground";
  };
  const chipCls = (on: boolean) =>
    `inline-flex min-h-7 items-center rounded-full border px-3 py-1 text-xs ${on ? "border-primary/50 bg-primary/5 text-foreground" : "border-border bg-transparent text-muted-foreground"}`;

  if (loading) {
    return <p className="text-sm text-muted-foreground">{zh ? "加载能力建设看板…" : "Loading ability portfolio…"}</p>;
  }
  if (error || rows.length === 0) {
    return (
      <p className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive" data-testid="ability-portfolio-error">
        {zh ? "能力建设看板暂不可用" : "Ability portfolio board unavailable"}
      </p>
    );
  }

  return (
    <div className="space-y-8" data-testid="ability-portfolio-board">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <a href={backHref} className="text-xs text-muted-foreground no-underline hover:text-foreground">
          ← {zh ? "返回领域" : "Back to domains"}
        </a>
        <a href={catalogHref} className="text-xs text-primary no-underline hover:underline" data-testid="ability-portfolio-catalog-link">
          {zh ? "能力目录 →" : "Ability catalog →"}
        </a>
      </div>

      <header className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">{zh ? "能力建设看板" : "Ability portfolio board"}</h1>
        <p className="max-w-3xl text-sm text-muted-foreground">
          {zh
            ? "一页看清 17 个领域的建设进度。「方案能力」是蓝图中登记的能力项，「已构造 Ability」才是可绑定、可上线的版本化对象；有方案能力不等于已经造出 Ability。公共能力目录只展示已发布 Ability，建设与运营在这里管理。"
            : "One view of construction across all 17 domains. Solution capabilities are blueprint items; constructed abilities are the versioned, bindable objects that can go live. A blueprint capability does not imply a built ability. The public catalog only shows published abilities; construction and operations are managed here."}
        </p>
      </header>

      {zeroAbilityDomains.length > 0 ? (
        <section
          data-testid="portfolio-zero-explainer"
          className="rounded-xl border border-warning/40 bg-warning/10 px-4 py-3 text-xs text-warning"
        >
          <strong>
            {zh
              ? `${zeroAbilityDomains.length} 个领域的 Ability 为 0，不是数据丢失：`
              : `${zeroAbilityDomains.length} domains show 0 abilities — this is not missing data: `}
          </strong>
          {zh
            ? `蓝图里已登记 ${zeroAbilityDomains.reduce((n, r) => n + r.capabilities, 0)} 项方案能力，但还没有构造并发布任何版本化 Ability，所以状态是「有方案·待构造」。`
            : `the blueprint declares ${zeroAbilityDomains.reduce((n, r) => n + r.capabilities, 0)} solution capabilities, but no versioned ability has been constructed and published yet, so they stay “capability only”.`}
          <span className="mt-1 block text-warning/80">
            {zeroAbilityDomains.map((r) => `${r.label.split("（")[0]} ${r.capabilities}`).join(zh ? "、" : ", ")}
          </span>
        </section>
      ) : null}

      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label={zh ? "能力组合概览" : "Portfolio overview"}>
        <div className="rounded-xl border border-border bg-background p-4" data-testid="portfolio-kpi-domains">
          <div className="text-xs text-muted-foreground">{zh ? "领域覆盖" : "Domain coverage"}</div>
          <div className="mt-1 text-2xl font-semibold">{summary.liveDomains}<span className="text-sm font-normal text-muted-foreground"> / {summary.domains}</span></div>
          <div className="mt-1 text-[0.7rem] text-muted-foreground">{zh ? `${summary.pendingDomains} 个领域待建设` : `${summary.pendingDomains} domains pending`}</div>
        </div>
        <div className="rounded-xl border border-border bg-background p-4" data-testid="portfolio-kpi-abilities">
          <div className="text-xs text-muted-foreground">{zh ? "已上线 ability" : "Live abilities"}</div>
          <div className="mt-1 text-2xl font-semibold">{summary.abilitiesOnline}<span className="text-sm font-normal text-muted-foreground"> / {summary.abilitiesDeclared}</span></div>
          <div className="mt-1 text-[0.7rem] text-muted-foreground">{zh ? "能力目录 / domains 声明" : "catalog / declared"}</div>
        </div>
        <div className="rounded-xl border border-border bg-background p-4" data-testid="portfolio-kpi-pending">
          <div className="text-xs text-muted-foreground">{zh ? "待构造方案能力（蓝图）" : "Blueprint capabilities pending"}</div>
          <div className="mt-1 text-2xl font-semibold">{summary.pendingCapabilities}</div>
          <div className="mt-1 text-[0.7rem] text-muted-foreground">{zh ? `非 Ability 缺口 · 已声明 ${summary.pendingDeclared} / 规划 ${summary.pendingPlanned}` : `Not an ability gap · declared ${summary.pendingDeclared} / planned ${summary.pendingPlanned}`}</div>
        </div>
        <div className="rounded-xl border border-border bg-background p-4" data-testid="portfolio-kpi-domains-pending">
          <div className="text-xs text-muted-foreground">{zh ? "构造模式" : "Construction modes"}</div>
          <div className="mt-1 flex flex-wrap gap-1 text-[0.7rem]">
            {(["skill-first", "mcp-assisted", "workflow-entry"] as const).map((mode) => {
              const count = rows.filter((r) => r.state !== "live" && r.mode === mode).length;
              return (
                <span key={mode} className="rounded-full border border-border px-2 py-0.5 text-muted-foreground">
                  {modeLabel(mode)} {count}
                </span>
              );
            })}
          </div>
          <div className="mt-1 text-[0.7rem] text-muted-foreground">{zh ? "按 capability 形态选择构造路径" : "Choose by capability shape"}</div>
        </div>
      </section>

      {inventory ? (
        <section className="space-y-3" aria-label={zh ? "能力资产总账" : "Global capability inventory"} data-testid="portfolio-inventory">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <h2 className="text-lg font-semibold tracking-tight">{zh ? "能力资产总账" : "Global capability inventory"}</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {zh
                  ? "Ability 是全局能力集合，能力域通过绑定关系调用它；这里按唯一资产盘点技能、工具包、MCP 与看板。RBAC 是 Ability 与智能体之间的授权门，不计入 Ability 数量。"
                  : "Abilities are a global capability set; domains reference them through bindings. Skills, toolkits, MCP and dashboards are counted as unique assets. RBAC is the authorization gate between agents and abilities and is not counted as an ability."}
              </p>
            </div>
            <span className="flex items-center gap-3">
              <a
                href={surface === "facet" ? "#/workbench" : "/workbench"}
                className="text-xs text-primary no-underline hover:underline"
                data-testid="portfolio-inventory-workbench-link"
              >
                {zh ? "我的工作台 →" : "My workbench →"}
              </a>
              <a
                href={surface === "facet" ? "#/rbac" : "/rbac"}
                className="text-xs text-primary no-underline hover:underline"
                data-testid="portfolio-inventory-rbac-link"
              >
                {zh ? "RBAC 授权门 →" : "RBAC gate →"}
              </a>
            </span>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            <div className="rounded-xl border border-border bg-background p-4" data-testid="inventory-abilities">
              <div className="text-xs text-muted-foreground">{zh ? "全局 Ability" : "Global abilities"}</div>
              <div className="mt-1 text-2xl font-semibold">{inventory.abilities?.total ?? summary.abilitiesDeclared}</div>
              <div className="mt-1 text-[0.7rem] text-muted-foreground">
                {zh
                  ? `能力域绑定 ${inventory.abilities?.bindings ?? 0} 条 · 未绑定 ${inventory.abilities?.unbound ?? 0}`
                  : `${inventory.abilities?.bindings ?? 0} domain bindings · ${inventory.abilities?.unbound ?? 0} unbound`}
              </div>
            </div>
            <div className="rounded-xl border border-border bg-background p-4" data-testid="inventory-skills">
              <div className="text-xs text-muted-foreground">{zh ? "唯一 Skills" : "Unique skills"}</div>
              <div className="mt-1 text-2xl font-semibold">{inventory.skills?.unique ?? "—"}</div>
              <div className="mt-1 text-[0.7rem] text-muted-foreground">
                {zh
                  ? `被 Ability 覆盖 ${inventory.skills?.covered_by_abilities ?? 0} · 非 Ability 资产 ${inventory.skills?.classified_non_ability ?? 0} · 排除 ${inventory.skills?.excluded_from_ability_scope ?? 0} · 缺口 ${inventory.skills?.unresolved_gaps ?? Math.max(0, (inventory.skills?.uncovered_by_abilities ?? 0) - (inventory.skills?.classified_non_ability ?? 0) - (inventory.skills?.excluded_from_ability_scope ?? 0))} · 引用 ${inventory.skills?.refs ?? 0} 次`
                  : `Covered ${inventory.skills?.covered_by_abilities ?? 0} · non-ability ${inventory.skills?.classified_non_ability ?? 0} · excluded ${inventory.skills?.excluded_from_ability_scope ?? 0} · gaps ${inventory.skills?.unresolved_gaps ?? Math.max(0, (inventory.skills?.uncovered_by_abilities ?? 0) - (inventory.skills?.classified_non_ability ?? 0) - (inventory.skills?.excluded_from_ability_scope ?? 0))} · ${inventory.skills?.refs ?? 0} refs`}
              </div>
            </div>
            <div className="rounded-xl border border-border bg-background p-4" data-testid="inventory-toolkits">
              <div className="text-xs text-muted-foreground">{zh ? "唯一 Toolkits" : "Unique toolkits"}</div>
              <div className="mt-1 text-2xl font-semibold">{inventory.toolkits?.unique ?? "—"}</div>
              <div className="mt-1 text-[0.7rem] text-muted-foreground">
                {zh
                  ? `被 Ability 覆盖 ${inventory.toolkits?.covered_by_abilities ?? 0} · 非 Ability 资产 ${inventory.toolkits?.classified_non_ability ?? 0} · 排除 ${inventory.toolkits?.excluded_from_ability_scope ?? 0} · 缺口 ${inventory.toolkits?.unresolved_gaps ?? 0} · 引用 ${inventory.toolkits?.refs ?? 0} 次`
                  : `Covered ${inventory.toolkits?.covered_by_abilities ?? 0} · non-ability ${inventory.toolkits?.classified_non_ability ?? 0} · excluded ${inventory.toolkits?.excluded_from_ability_scope ?? 0} · gaps ${inventory.toolkits?.unresolved_gaps ?? 0} · ${inventory.toolkits?.refs ?? 0} refs`}
              </div>
            </div>
            <div className="rounded-xl border border-border bg-background p-4" data-testid="inventory-packs">
              <div className="text-xs text-muted-foreground">{zh ? "公开 Packs（唯一）" : "Public packs (unique)"}</div>
              <div className="mt-1 text-2xl font-semibold">{inventory.packs?.total ?? "—"}</div>
              <div className="mt-1 text-[0.7rem] text-muted-foreground">
                {zh
                  ? `技能包 ${inventory.packs?.with_skills ?? 0} · 工具包 ${inventory.packs?.with_toolkits ?? 0} · 含看板 ${inventory.packs?.with_dashboards ?? 0}`
                  : `With skills ${inventory.packs?.with_skills ?? 0} · with toolkits ${inventory.packs?.with_toolkits ?? 0} · with dashboards ${inventory.packs?.with_dashboards ?? 0}`}
              </div>
            </div>
            <div className="rounded-xl border border-border bg-background p-4" data-testid="inventory-mcp">
              <div className="text-xs text-muted-foreground">{zh ? "MCP 服务 / 工具" : "MCP servers / tools"}</div>
              <div className="mt-1 text-2xl font-semibold">{inventory.mcp?.servers_unique ?? "—"}<span className="text-sm font-normal text-muted-foreground"> / {inventory.mcp?.tools_unique ?? "—"}</span></div>
              <div className="mt-1 text-[0.7rem] text-muted-foreground">{zh ? "公开 pack 声明的唯一服务与工具面" : "Unique servers and tool actions declared by public packs"}</div>
            </div>
            <div className="rounded-xl border border-border bg-background p-4" data-testid="inventory-dashboards">
              <div className="text-xs text-muted-foreground">{zh ? "看板 / 工作台声明" : "Dashboard declarations"}</div>
              <div className="mt-1 text-2xl font-semibold">{inventory.dashboards?.declarations ?? "—"}</div>
              <div className="mt-1 text-[0.7rem] text-muted-foreground">{zh ? `来自 ${inventory.dashboards?.packs_with_dashboards ?? 0} 个 pack · 可见性与权限由 RBAC 门控制` : `Across ${inventory.dashboards?.packs_with_dashboards ?? 0} packs · visibility gated by RBAC`}</div>
            </div>
          </div>
        </section>
      ) : null}

      <section className="space-y-3" aria-label={zh ? "筛选" : "Filters"}>
        <div className="flex flex-wrap items-center gap-2">
          {([
            ["all", zh ? "全部领域" : "All domains"],
            ["live", zh ? "已上线" : "Live"],
            ["capability-only", zh ? "待构造" : "Capability only"],
            ["partial", zh ? "部分上线" : "Partial"],
          ] as Array<[string, string]>).map(([key, label]) => (
            <button key={key} type="button" onClick={() => setStateFilter(key)} className={chipCls(stateFilter === key)}>
              {label}
            </button>
          ))}
          <select
            value={modeFilter}
            onChange={(e) => setModeFilter(e.target.value)}
            className="h-8 rounded-md border border-border bg-background px-2 text-xs text-foreground"
            aria-label={zh ? "构造模式" : "Construction mode"}
          >
            <option value="all">{zh ? "全部模式" : "All modes"}</option>
            <option value="skill-first">{modeLabel("skill-first")}</option>
            <option value="mcp-assisted">{modeLabel("mcp-assisted")}</option>
            <option value="workflow-entry">{modeLabel("workflow-entry")}</option>
          </select>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={zh ? "搜索领域 / 模式 / backing" : "Search domain / mode / backing"}
            className="h-8 min-w-[12rem] flex-1 rounded-md border border-border bg-background px-2.5 text-xs text-foreground"
          />
        </div>
        <div className="text-xs text-muted-foreground">
          {zh ? `显示 ${filtered.length} / ${rows.length} 个领域` : `Showing ${filtered.length} of ${rows.length} domains`}
        </div>
      </section>

      <section className="grid gap-3 md:grid-cols-2 xl:grid-cols-3" aria-label={zh ? "领域能力组合" : "Domain portfolio"}>
        {filtered.map((row) => (
          <article
            key={row.domain}
            className="flex flex-col gap-3 rounded-xl border border-border bg-background p-4"
            data-testid={`portfolio-domain-card-${row.domain}`}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h2 className="truncate text-sm font-semibold text-foreground">{row.label}</h2>
                <div className="mt-0.5 truncate font-mono text-[0.68rem] text-muted-foreground">{row.domain}</div>
              </div>
              <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[0.68rem] ${stateTone(row.state)}`} data-testid={`portfolio-state-${row.domain}`}>
                {stateLabel(row.state)}
              </span>
            </div>

            <div className="flex flex-wrap gap-1.5 text-[0.68rem] text-muted-foreground">
              <span className="rounded bg-muted px-1.5 py-0.5">{modeLabel(row.mode)}</span>
              <span className="rounded bg-muted px-1.5 py-0.5">{row.line || "—"}</span>
              {row.state !== "live" ? (
                <span className="rounded bg-muted px-1.5 py-0.5">
                  {row.capabilities > 0
                    ? (zh ? `待构造：${row.capabilitiesDeclared} 项已声明方案能力` : `To build: ${row.capabilitiesDeclared} declared blueprint capabilities`)
                    : (zh ? "尚未声明 Ability" : "No ability declared")}
                </span>
              ) : null}
            </div>

            <dl className="grid grid-cols-2 gap-2 text-xs">
              <div className="rounded-lg border border-border/70 px-2.5 py-2">
                <dt className="text-[0.68rem] text-muted-foreground">{zh ? "方案能力（蓝图）" : "Solution capabilities (blueprint)"}</dt>
                {row.capabilities > 0 ? (
                  <dd className="mt-0.5 font-semibold text-foreground">
                    {row.capabilities}
                    <span className="ml-1 text-[0.68rem] font-normal text-muted-foreground">
                      {zh ? `已声明 ${row.capabilitiesDeclared} / 规划 ${row.capabilitiesPlanned}` : `${row.capabilitiesDeclared} declared / ${row.capabilitiesPlanned} planned`}
                    </span>
                  </dd>
                ) : (
                  <dd className="mt-0.5 text-[0.7rem] font-normal text-muted-foreground">
                    {zh ? "未登记（直接以 Ability 提供）" : "Not registered (delivered directly as abilities)"}
                  </dd>
                )}
              </div>
              <div className="rounded-lg border border-border/70 px-2.5 py-2">
                <dt className="text-[0.68rem] text-muted-foreground">{zh ? "已构造 Ability（线上 / 声明）" : "Constructed abilities (live / declared)"}</dt>
                {row.abilitiesDeclared > 0 ? (
                  <dd className="mt-0.5 font-semibold text-foreground">
                    {row.abilitiesOnline ?? 0}
                    <span className="ml-1 text-[0.68rem] font-normal text-muted-foreground">
                      / {row.abilitiesDeclared} {zh ? "已声明" : "declared"}
                    </span>
                  </dd>
                ) : row.capabilities > 0 ? (
                  <dd className="mt-0.5 text-xs font-semibold text-warning">
                    {zh ? "未构造" : "Not built yet"}
                    <span className="ml-1 text-[0.68rem] font-normal text-muted-foreground">
                      {zh ? `蓝图 ${row.capabilities} 项待落地` : `${row.capabilities} blueprint items pending`}
                    </span>
                  </dd>
                ) : (
                  <dd className="mt-0.5 text-xs font-normal text-muted-foreground">{zh ? "尚未声明" : "None declared"}</dd>
                )}
              </div>
            </dl>

            <div className="flex flex-wrap items-center justify-between gap-2 text-[0.7rem] text-muted-foreground">
              <span className="font-mono" data-testid={`portfolio-backing-${row.domain}`}>
                {zh ? "backing" : "backing"} {row.backingKind}/{row.packBindings}
              </span>
              <div className="flex flex-wrap gap-2">
                {row.state === "live" ? (
                  <a href={catalogHref} className="text-primary no-underline hover:underline">
                    {zh ? "查看能力目录" : "View catalog"} →
                  </a>
                ) : (
                  <a href={domainHref(row.domain)} className="text-primary no-underline hover:underline">
                    {zh ? "查看领域方案" : "View domain solution"} →
                  </a>
                )}
              </div>
            </div>
          </article>
        ))}
      </section>

      <section className="space-y-3" aria-label={zh ? "运营摘要" : "Operations summary"}>
        <div>
          <h2 className="text-lg font-semibold tracking-tight">{zh ? "运营摘要" : "Operations summary"}</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">{zh ? "版本化注册表的挂载、执行与契约统计。" : "Mounts, executions and contract counters for the versioned registry."}</p>
        </div>
        <AbilityOpsSummary zh={zh} />
      </section>
    </div>
  );
}