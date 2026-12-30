// 领域方案（壹座面）——渲染与官网 /domains、千面 #/domains 同源的 `public/domains.json`。
// `access` 是浏览器能到什么（public/login/auth/tool），不是探针读数；只有 public/login 是真链接。
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { PageShell } from "@/components/ui/page-shell";
import { ErrorState, SkeletonList } from "@/components/ui/states-kit";
import { Input } from "@/components/ui/input";
import { groupDomains, cardEvidenceState, filterDomains, coverageStats, hydrateDomainAbilities, type DomainPayload } from "@/lib/domainsRender";
import { localizeDomainLabel, localizeLineLabel, localizeLineNote } from "@/lib/localizedContent";
import { CARD_FIELDS } from "@/lib/cardFields";
import { Button } from "@/components/ui/button";

// domain-card-field-parity: 字段面声明已搬到纯常量 `@/lib/cardFields`，让闸能用
// Node 直接 import 三份 `.ts`（不必解析 `.tsx`）。这里 re-export 保持既有引用
// 路径与类型不变；JSX 仍用同一份声明。
export { CARD_FIELDS };

const ACCESS: Record<string, { zh: string; en: string }> = {
  available: { zh: "可直接打开", en: "Open" },
  stale: { zh: "待复测", en: "Needs re-check" },
  login: { zh: "需登录", en: "Sign-in" },
  auth: { zh: "需登录", en: "Sign-in" },
  tool: { zh: "工具面 / API", en: "Tool face / API" },
  internal: { zh: "内部", en: "Internal" },
  web: { zh: "可直接打开", en: "Open" },
  none: { zh: "无公开入口", en: "No public entry" },
};

export function DomainsPage() {
  const { t, i18n } = useTranslation();
  const zh = (i18n.resolvedLanguage ?? i18n.language ?? "zh").toLowerCase().startsWith("zh");
  const [data, setData] = useState<DomainPayload | null>(null);
  const [err, setErr] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  // 筛选状态写进地址（domain-solution-filters）：刷新/分享链接保留筛选态。
  // 壹座用 query 直写（与 PackMarketView 同模式），非法值由 filterDomains 回落。
  const [status, setStatus] = useState(() => new URLSearchParams(window.location.search).get("status") ?? "");
  const [query, setQuery] = useState(() => new URLSearchParams(window.location.search).get("q") ?? "");
  // biome-ignore lint/correctness/useExhaustiveDependencies: reloadKey is the explicit retry trigger; the effect reads nothing else.
  useEffect(() => {
    setErr(false);
    const url = reloadKey ? `/domains.json?retry=${reloadKey}` : "/domains.json";
    fetch(url).then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d) => setData(hydrateDomainAbilities(d as DomainPayload))).catch(() => setErr(true));
  }, [reloadKey]);
  const writeFilter = (nextStatus: string, nextQuery: string) => {
    const url = new URL(window.location.href);
    const set = (k: string, v: string) => (v ? url.searchParams.set(k, v) : url.searchParams.delete(k));
    set("status", nextStatus === "all" ? "" : nextStatus);
    set("q", nextQuery);
    window.history.replaceState({}, "", url.toString());
  };
  const pick = (z: string, e?: string) => (zh ? z : e || z);
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "zh-CN";
  const filtered = data ? filterDomains(data, { status, q: query }) : [];
  const groups = data ? groupDomains({ lines: data.lines, domains: filtered }) : [];
  const cov = data ? coverageStats(data) : null;
  const active = (key: string) => (status === key || (!status && key === "all") ? true : false);
  const chipCls = (on: boolean) =>
    `inline-flex min-h-7 items-center rounded-full border px-3 py-1 text-xs ${on ? "border-primary/50 text-foreground" : "border-border text-muted-foreground"}`;
  const choose = (next: string) => { setStatus(next); writeFilter(next, query); };

  return (
    <PageShell
      data-testid="domains-page"
      data-page-state={err ? "error" : !data ? "loading" : "ready"}
      title={t("facetDomains.title")}
      subtitle={t("facetDomains.subtitle")}
    >
      {err ? (
        <ErrorState
          data-testid="domains-load-error"
          message={t("facetDomains.errorLoad")}
          onRetry={() => setReloadKey((n) => n + 1)}
          retryLabel={t("common.retry")}
        />
      ) : !data ? (
        <SkeletonList rows={3} />
      ) : (
        <div className="space-y-10">
          <div className="flex flex-wrap justify-end gap-4">
            <Link to="/abilities" data-testid="domain-abilities-link" className="inline-flex min-h-11 items-center text-[0.8rem] text-primary no-underline hover:underline md:min-h-0 md:text-xs">
              {t("domainsPage.abilityCatalog.browse")} →
            </Link>
            {/* redesign-tide-workbench D6: /recruitment was URL-only; a domain
                is where hiring applications are reviewed, so the entry lives here. */}
            <Link to="/recruitment" data-testid="domain-recruitment-link" className="inline-flex min-h-11 items-center text-[0.8rem] text-primary no-underline hover:underline md:min-h-0 md:text-xs">
              {t("domainsPage.recruitment.browse")} →
            </Link>
          </div>
          {cov ? (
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
          ) : null}
          <div className="flex flex-wrap items-center gap-2" data-testid="domain-filter">
            <Button variant="bare" type="button" onClick={() => choose("all")} aria-pressed={active("all")} className={chipCls(active("all"))}>{t("domainsPage.filter.all")}</Button>
            <Button variant="bare" type="button" onClick={() => choose("available")} aria-pressed={active("available")} className={chipCls(active("available"))}>{t("domainsPage.filter.available")}</Button>
            <Button variant="bare" type="button" onClick={() => choose("login")} aria-pressed={active("login")} className={chipCls(active("login"))}>{t("domainsPage.filter.login")}</Button>
            <Button variant="bare" type="button" onClick={() => choose("internal")} aria-pressed={active("internal")} className={chipCls(active("internal"))}>{t("domainsPage.filter.internal")}</Button>
            <Input
              value={query}
              onChange={(e) => { setQuery(e.target.value); writeFilter(status, e.target.value); }}
              placeholder={t("domainsPage.filter.searchPlaceholder")}
              className="h-8 w-56"
              aria-label={t("domainsPage.filter.searchPlaceholder")}
            />
          </div>
          {groups.length === 0 ? <p className="text-sm text-muted-foreground">{t("domainsPage.filter.empty")}</p> : null}
          {groups.map((g, gIdx) => (
            <section key={g.line.id} className="space-y-3">
              <div>
                <h2 className="text-lg font-semibold">{localizeLineLabel({ lineLabel: g.line.label, lineLabel_en: g.line.label_en, lineLabel_i18n: g.line.label_i18n }, locale)}</h2>
                {g.line.note ? <p className="text-xs text-muted-foreground">{localizeLineNote({ note: g.line.note, note_en: g.line.note_en, note_i18n: g.line.note_i18n }, locale)}</p> : null}
              </div>
              <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {g.items.map((d, dIdx) => {
                  const cls = cardEvidenceState(d);
                  const clickable = cls === "available" || cls === "login" || cls === "stale" || cls === "web";
                  const badge = ACCESS[cls] ?? { zh: "未知访问方式", en: "Unknown access" };
                  const isGreen = cls === "available";
                  const body = (
                    <>
                      <img
                        src={`/domain-covers/${d.id}.svg`}
                        alt={`${localizeDomainLabel(d, locale)} 解决方案封面`}
                        loading={gIdx === 0 && dIdx < 2 ? "eager" : "lazy"}
                        fetchPriority={gIdx === 0 && dIdx === 0 ? "high" : undefined}
                        decoding="async"
                        data-testid="domain-card-cover"
                        className="mb-2 aspect-video w-full rounded-lg border border-border object-cover"
                      />
                      <span className="text-sm font-semibold">{localizeDomainLabel(d, locale)}</span>
                      {d.demo?.agent ? <span className="font-mono text-[0.7rem] text-primary">{pick(d.demo.agent.name, d.demo.agent.name_en)}</span> : null}
                      {/* tagline is its own line above the outcome line: the outcome answers
                          "what do I get", the tagline answers "what is this". Falls back to
                          nothing rather than repeating the label. */}
                      {CARD_FIELDS.tagline && d.tagline ? (
                        <span className="text-sm text-muted-foreground" data-testid="domain-card-tagline">{pick(d.tagline, d.tagline_en)}</span>
                      ) : null}
                      <span className="text-sm text-muted-foreground">{pick(d.dossier?.outcomes?.[0]?.zh ?? d.intro ?? d.tagline, d.dossier?.outcomes?.[0]?.en ?? d.intro_en ?? d.tagline_en)}</span>
                      {/* The same two axes the other surfaces show, from the same
                          payload: a card's door comes from `faces`, and `uses`
                          is the reverse of a capability's `used_by`. */}
                      {d.faces?.length ? (
                        <span className="font-mono text-[0.68rem] text-muted-foreground">
                          {t("domainsPage.list.facesLabel")}: {d.faces.map((f) => f.kind).join(" · ")}
                        </span>
                      ) : null}
                      {d.uses?.length ? (
                        <span className="font-mono text-[0.68rem] text-muted-foreground">
                          {t("domainsPage.list.uses", { count: d.uses.length })}
                        </span>
                      ) : null}
                      <span className="mt-1 flex flex-wrap items-center gap-2 text-xs">
                        {/* py-1 rather than the tighter pill: this badge sits inside the
                            card's <a>, so it is not itself a hit target — but the
                            design-lint floor scans text and cannot tell a badge from a
                            button. 28px is a cheap bar to clear. */}
                        <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-1 ${isGreen ? "border-primary/50 text-foreground" : "border-border text-muted-foreground"}`}>
                          <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${isGreen ? "bg-primary" : "bg-muted-foreground"}`} />
                          {badge[zh ? "zh" : "en"]}
                        </span>
                        <span className="font-mono text-[0.75rem] text-primary">{t("domainsPage.list.readSolution")}</span>
                      </span>
                    </>
                  );
                  return (
                    <li key={d.id} className={`flex flex-col overflow-hidden rounded-xl border transition-colors ${clickable ? "border-border bg-muted/10 hover:border-primary/50" : "border-border bg-muted/30"}`}>
                      <Link to={`/domains/${d.id}`} className="flex flex-col gap-1 p-4 pb-3 text-inherit no-underline">{body}</Link>
                      <div className="mt-auto flex items-center justify-between gap-2 border-t border-border px-4 py-2.5">
                        <a
                          href={`https://www.finddatatech.cloud/zh/lp/${encodeURIComponent(d.id)}/`}
                          target="_blank"
                          rel="noopener noreferrer"
                          data-testid="domain-card-lp"
                          className="inline-flex min-h-11 items-center font-mono text-[0.78rem] text-primary no-underline hover:underline md:min-h-0 md:text-[0.72rem]"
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
      )}
    </PageShell>
  );
}
