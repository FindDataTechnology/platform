// 领域方案（domain solutions）——千面面。渲染与官网 /domains 同源的
// `public/domains.json`。`access` 是**浏览器**能到什么（public/login/auth/tool），
// 与探针读数 state 不是一回事：只有 public/login 是真链接，绝不把卡片点进 401/JSON。
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, Skeleton } from "@platform/core/shared/components/ui/states-kit";
import { Input } from "@platform/core/shared/components/ui/input";
import { groupDomains, cardEvidenceState, filterDomains, coverageStats, abilityRows, packLabels, hydrateDomainAbilities, type DomainPayload } from "@platform/core/shared/lib/domainsRender";
import { localizeDomainLabel, localizeLineLabel, localizeLineNote } from "@platform/core/shared/lib/localizedContent";
import { CARD_FIELDS } from "./lib/cardFields";

// domain-card-field-parity: 字段面声明在纯常量 `./lib/cardFields`（与本面
// 文件名相对，避免走 `@/*` 解析到壹座的同名文件），让闸能用 Node 直接 import
// 三份 `.ts`。这里 re-export 保持既有引用路径不变。
export { CARD_FIELDS };

export function DomainsView() {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "zh-CN";
  const zh = locale.toLowerCase().startsWith("zh");
  const [data, setData] = useState<DomainPayload | null>(null);
  // 已发布 Ability 来自版本化注册表；domains.json 的 73 条是蓝图声明/绑定，
  // 只能作为规划口径，不能当成已发布资产数（2027-01-02 可见面审计）。
  const [publishedIds, setPublishedIds] = useState<Set<string> | null>(null);
  const [err, setErr] = useState(false);
  const [nonce, setNonce] = useState(0);
  // 筛选状态写进 hash query（domain-solution-filters）：与 CatalogView 同模式
  // （千面壳没有 Router 祖先），`#/domains?status=&q=` 刷新/分享保态。
  const [status, setStatus] = useState(() => new URLSearchParams(window.location.hash.split("?")[1] ?? "").get("status") ?? "");
  const [query, setQuery] = useState(() => new URLSearchParams(window.location.hash.split("?")[1] ?? "").get("q") ?? "");

  // biome-ignore lint/correctness/useExhaustiveDependencies: nonce is the retry trigger; the effect reads the URL, not the counter.
  useEffect(() => {
    let alive = true;
    setErr(false);
    // 与能力目录/看板同一份装配：domains.json 的 abilityCatalog + 绑定要挂回
    // 各领域的 abilities[]，否则这页会印「0 Ability / 在 Ability 目录查看全部 0 个」，
    // 和目录里的 73 项对不上（2026-12-31 真机实测到）。
    Promise.all([
      fetch("/domains.json").then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status))))),
      fetch("/api/abilities").then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status))))).catch(() => null),
    ])
      .then(([raw, registry]) => {
        if (!alive) return;
        setData(hydrateDomainAbilities(raw as DomainPayload));
        const rows = Array.isArray(registry?.abilities) ? registry.abilities : null;
        setPublishedIds(rows ? new Set(rows.map((a: { id?: string }) => String(a?.id ?? "")).filter(Boolean)) : null);
      })
      .catch(() => { if (alive) setErr(true); });
    return () => { alive = false; };
  }, [nonce]);

  const retry = () => { setData(null); setNonce((n) => n + 1); };
  // cls 里 available/login/auth/tool/internal/stale/web/none/unknown 各自一义：
  // auth 是「需登录后使用」（domain-solution-surface 的事实文案），login 是通用「需登录」。
  const accessLabel = (cls: string) =>
    t(`facetDomains.access.${cls === "available" || cls === "tool" || cls === "internal" || cls === "stale" || cls === "web" || cls === "none" || cls === "unknown" || cls === "auth" ? cls : "login"}`);
  const pick = (z: string, e?: string) => (zh ? z : e || z);
  const writeFilter = (nextStatus: string, nextQuery: string) => {
    const url = new URL(window.location.href);
    const params = new URLSearchParams();
    if (nextStatus && nextStatus !== "all") params.set("status", nextStatus);
    if (nextQuery) params.set("q", nextQuery);
    const qs = params.toString();
    window.history.replaceState(null, "", `${url.pathname}${url.search}${qs ? `#/domains?${qs}` : "#/domains"}`);
  };

  if (err) {
    return (
      <div className="p-6">
        <ErrorState message={t("facetDomains.errorLoad")} onRetry={retry} retryLabel={t("common.retry")} />
      </div>
    );
  }
  if (!data) return <DomainsSkeleton />;

  const filtered = filterDomains(data, { status, q: query });
  const groups = groupDomains({ lines: data.lines, domains: filtered });
  const cov = coverageStats(data);
  const abilityTotal = data.domains.reduce((n, d) => n + abilityRows(d.abilities).length, 0);
  const publishedTotal = publishedIds ? publishedIds.size : null;
  const solutionsWithAbilities = publishedIds
    ? data.domains.filter((d) => abilityRows(d.abilities).some((a) => publishedIds.has(a.id))).length
    : 0;
  const active = (key: string) => (status === key || (!status && key === "all") ? true : false);
  const chipCls = (on: boolean) =>
    `inline-flex min-h-7 items-center rounded-full border px-3 py-1 text-xs ${on ? "border-primary/50 text-foreground" : "border-border text-muted-foreground"}`;
  const choose = (next: string) => { setStatus(next); writeFilter(next, query); };

  return (
    <div className="space-y-10">
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">{t("facetDomains.title")}</h1>
        <p className="max-w-3xl text-sm text-muted-foreground">{t("facetDomains.subtitle")}</p>
      </header>

      <section className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border bg-muted/20 p-4" data-testid="domains-summary">
        <div className="flex flex-wrap items-baseline gap-x-6 gap-y-2 text-xs text-muted-foreground">
          <span className="inline-flex items-baseline gap-1.5"><b className="font-mono text-xl leading-none text-primary">{data.domains.length}</b>{zh ? "个能力域" : "ability domains"}</span>
          <span className="inline-flex items-baseline gap-1.5"><b className="font-mono text-xl leading-none text-primary">{publishedTotal ?? "—"}</b>{zh ? "个已发布 Ability" : "published Abilities"}</span>
          <span className="inline-flex items-baseline gap-1.5"><b className="font-mono text-xl leading-none text-primary">{publishedIds ? solutionsWithAbilities : "—"}</b>{zh ? "个领域已绑定已发布能力" : "domains with published abilities"}</span>
          <span className="inline-flex items-baseline gap-1.5 text-muted-foreground">{zh ? `蓝图声明 ${abilityTotal} 条（规划口径，非已发布）` : `${abilityTotal} blueprint declarations (planned, not published)`}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <a href="#/abilities" data-testid="domain-abilities-link" className="inline-flex items-center rounded-lg bg-primary px-3.5 py-2 text-xs font-semibold text-primary-foreground no-underline hover:brightness-105">
            {zh ? `在 Ability 目录查看全部 ${publishedTotal ?? "—"} 个` : `Browse all ${publishedTotal ?? "—"} Abilities`} ↗
          </a>
          <a href="#/packs" data-testid="domain-packs-link" className="inline-flex items-center rounded-lg border border-border px-3.5 py-2 text-xs text-foreground no-underline hover:border-primary/50">
            {t("facetShell.entries.packs")} →
          </a>
        </div>
      </section>

      <section
        className="flex flex-wrap items-baseline gap-x-5 gap-y-1 border-y border-border py-2 text-xs text-muted-foreground"
        data-testid="domain-coverage"
      >
        <span>{t("domainsPage.coverage.total")} <span className="font-mono text-foreground">{cov.total}</span></span>
        <span>{t("domainsPage.coverage.dossier")} <span className="font-mono text-foreground">{cov.dossier.covered}/{cov.dossier.total}</span></span>
        {/* Mint is reserved for the one actionable number: real-run evidence. */}
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-primary" />
          {t("domainsPage.coverage.realRun")} <span className="font-mono text-foreground">{cov.realRun.covered}/{cov.realRun.total}</span>
        </span>
        <span>{t("domainsPage.coverage.demo")} <span className="font-mono text-foreground">{cov.demo.covered}/{cov.demo.total}</span></span>
        <span>{t("domainsPage.coverage.evidencePresent")} <span className="font-mono text-foreground">{cov.evidencePresent.covered}/{cov.evidencePresent.total}</span></span>
        <span>{t("domainsPage.coverage.evidenceFresh")} <span className="font-mono text-foreground">{cov.evidenceFresh.covered}/{cov.evidenceFresh.total}</span></span>
        <span>{t("domainsPage.coverage.backing")} <span className="font-mono text-foreground">{cov.backing.covered}/{cov.backing.total}</span></span>
      </section>

      <div className="flex flex-wrap items-center gap-2" data-testid="domain-filter">
        <button type="button" onClick={() => choose("all")} aria-pressed={active("all")} className={chipCls(active("all"))}>{t("domainsPage.filter.all")}</button>
        <button type="button" onClick={() => choose("available")} aria-pressed={active("available")} className={chipCls(active("available"))}>{t("domainsPage.filter.available")}</button>
        <button type="button" onClick={() => choose("login")} aria-pressed={active("login")} className={chipCls(active("login"))}>{t("domainsPage.filter.login")}</button>
        <button type="button" onClick={() => choose("internal")} aria-pressed={active("internal")} className={chipCls(active("internal"))}>{t("domainsPage.filter.internal")}</button>
        <Input
          value={query}
          onChange={(e) => { setQuery(e.target.value); writeFilter(status, e.target.value); }}
          placeholder={t("domainsPage.filter.searchPlaceholder")}
          className="h-8 w-56"
          aria-label={t("domainsPage.filter.searchPlaceholder")}
        />
      </div>
      {groups.length === 0 ? <p className="text-sm text-muted-foreground">{t("domainsPage.filter.empty")}</p> : null}

      {groups.map((g) => (
        <section key={g.line.id} className="space-y-4">
          <div>
            <h2 className="text-lg font-semibold">{localizeLineLabel({ lineLabel: g.line.label, lineLabel_en: g.line.label_en, lineLabel_i18n: g.line.label_i18n }, locale)}</h2>
            {g.line.note ? <p className="text-xs text-muted-foreground">{localizeLineNote({ note: g.line.note, note_en: g.line.note_en, note_i18n: g.line.note_i18n }, locale)}</p> : null}
          </div>
          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {g.items.map((d) => {
              const declaredRows = abilityRows(d.abilities);
              const publishedInDomain = publishedIds ? declaredRows.filter((a) => publishedIds.has(a.id)).length : null;
              const plannedGap = publishedInDomain === null ? 0 : Math.max(0, declaredRows.length - publishedInDomain);
              const cls = cardEvidenceState(d);
              const clickable = cls === "available" || cls === "login" || cls === "stale" || cls === "web";
              const isGreen = cls === "available";
              const body = (
                <>
                  <img
                    src={`/domain-covers/${d.id}.svg`}
                    alt={`${localizeDomainLabel(d, locale)} 解决方案封面`}
                    loading="lazy"
                    decoding="async"
                    data-testid="domain-card-cover"
                    className="mb-2 aspect-video w-full rounded-lg border border-border object-cover"
                  />
                  <span className="text-base font-semibold">{localizeDomainLabel(d, locale)}</span>
                  {d.demo?.agent ? <span className="font-mono text-[0.7rem] text-primary">{pick(d.demo.agent.name, d.demo.agent.name_en)}</span> : null}
                  {/* Same two additions as the 壹座 card, in the same order: tagline line
                      above the outcome line, then the first screen (lazy) or an
                      equal-height dashed box when the domain declares no screens. */}
                  {CARD_FIELDS.tagline && d.tagline ? (
                    <span className="text-sm text-muted-foreground" data-testid="domain-card-tagline">{pick(d.tagline, d.tagline_en)}</span>
                  ) : null}
                  <span className="text-sm text-muted-foreground">{pick(d.dossier?.outcomes?.[0]?.zh ?? d.intro ?? d.tagline, d.dossier?.outcomes?.[0]?.en ?? d.intro_en ?? d.tagline_en)}</span>
                  <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[0.72rem]" data-testid="domain-card-counts">
                    <span className="text-primary">{publishedInDomain ?? "—"} {zh ? "个已发布 Ability" : "published Abilities"}</span>
                    {plannedGap > 0 ? <span className="text-muted-foreground">{zh ? `规划 ${plannedGap}` : `planned ${plannedGap}`}</span> : null}
                    <span className="text-muted-foreground">{(d.dossier?.uses ?? d.uses ?? []).length} {zh ? "个能力域" : "capability domains"}</span>
                    {packLabels(d.backing).length ? <span className="text-muted-foreground">{packLabels(d.backing).length} Packs</span> : null}
                  </span>
                  <span className="mt-1 flex flex-wrap items-center gap-2 text-xs">
                    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 ${isGreen ? "border-primary/50 text-foreground" : "border-border text-muted-foreground"}`}>
                      <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${isGreen ? "bg-primary" : "bg-muted-foreground"}`} />
                      {accessLabel(cls)}
                    </span>
                    <span className="font-mono text-[0.75rem] text-primary" aria-hidden>→</span>
                  </span>
                </>
              );
              return (
                <li key={d.id} className={`flex flex-col overflow-hidden rounded-xl border transition-colors ${clickable ? "border-border bg-muted/10 hover:border-primary/50" : "border-border bg-muted/30"}`}>
                  <a href={`#/domains/${d.id}`} className="flex flex-col gap-1 p-4 pb-3 text-inherit no-underline">{body}</a>
                  <div className="mt-auto flex items-center justify-between gap-2 border-t border-border px-4 py-2.5">
                    <a
                      href={`https://www.finddatatech.cloud/zh/lp/${encodeURIComponent(d.id)}/`}
                      target="_blank"
                      rel="noopener noreferrer"
                      data-testid="domain-card-lp"
                      className="font-mono text-[0.72rem] text-primary no-underline hover:underline"
                    >
                      {zh ? "方案介绍 Landing Page ↗" : "Landing page ↗"}
                    </a>
                    <span className="font-mono text-[0.68rem] text-muted-foreground">{zh ? "官网 · 中文" : "official · 中文"}</span>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}

function DomainsSkeleton() {
  return (
    <div className="space-y-10" aria-busy="true">
      <header className="space-y-2">
        <Skeleton className="h-7 w-40" />
        <Skeleton className="h-4 w-full max-w-3xl" />
        <Skeleton className="h-4 w-2/3 max-w-2xl" />
      </header>
      {["g1", "g2"].map((g) => (
        <section key={g} className="space-y-4">
          <Skeleton className="h-5 w-28" />
          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {["a", "b", "c"].map((i) => (
              <li key={i} className="space-y-2 rounded-lg border p-4">
                <Skeleton className="h-4 w-1/2" />
                <Skeleton className="h-3 w-full" />
                <Skeleton className="h-3 w-4/5" />
                <Skeleton className="h-5 w-24 rounded-full" />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
