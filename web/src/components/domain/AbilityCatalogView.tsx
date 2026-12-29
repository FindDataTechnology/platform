// Cross-domain ability catalog — browse solutions by what they can do instead
// of by agent-pack bundles. Reads the same /domains.json payload as the domain
// pages and flattens every domain's authored `abilities[]`.
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { catalogAbilities, filterCatalogAbilities, packHref, type DomainPayload } from "@/lib/domainsRender";

export function AbilityCatalogView({
  surface,
  backHref,
}: {
  surface: "app" | "facet";
  backHref: string;
}) {
  const { t, i18n } = useTranslation();
  const zh = (i18n.resolvedLanguage ?? i18n.language ?? "zh").toLowerCase().startsWith("zh");
  const [data, setData] = useState<DomainPayload | null>(null);
  const [err, setErr] = useState(false);
  const [audience, setAudience] = useState("all");
  const [domainFilter, setDomainFilter] = useState("all");
  const [query, setQuery] = useState("");

  useEffect(() => {
    let alive = true;
    fetch("/domains.json")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d) => { if (alive) setData(d); })
      .catch(() => { if (alive) setErr(true); });
    return () => { alive = false; };
  }, []);

  const all = useMemo(() => catalogAbilities(data?.domains), [data]);
  const filtered = useMemo(() => filterCatalogAbilities(all, { q: query, audience, domainId: domainFilter }), [all, query, audience, domainFilter]);
  const domainOptions = useMemo(() => {
    const seen = new Map<string, { id: string; label: string; count: number }>();
    for (const a of all) {
      const cur = seen.get(a.domainId);
      const label = zh ? a.domainLabel || a.domainLabel_en || a.domainId : a.domainLabel_en || a.domainLabel || a.domainId;
      if (cur) cur.count += 1;
      else seen.set(a.domainId, { id: a.domainId, label, count: 1 });
    }
    return Array.from(seen.values());
  }, [all, zh]);
  const pick = (z?: string, e?: string) => (zh ? z || e || "" : e || z || "");
  const domainHref = (id: string) =>
    surface === "facet" ? `#/domains/${encodeURIComponent(id)}` : `/domains/${encodeURIComponent(id)}`;
  const packLink = (packId?: string) =>
    packId ? packHref(packId, surface) : packHref("", surface);
  const active = (key: string) => (audience === key || (audience === "all" && key === "all") ? true : false);
  const chipCls = (on: boolean) =>
    `inline-flex min-h-7 items-center rounded-full border bg-transparent px-3 py-1 text-xs ${on ? "border-primary/50 text-foreground" : "border-border text-muted-foreground"}`;
  const audienceLabel = (a?: string) =>
    a === "self-service"
      ? t("domainsPage.abilityCatalog.selfService")
      : t("domainsPage.abilityCatalog.professional");

  if (err) {
    return <p className="text-sm text-muted-foreground">{t("facetDomains.errorLoad")}</p>;
  }
  if (!data) {
    return <p className="text-sm text-muted-foreground">{t("domainsPage.detail.loading")}</p>;
  }

  const skillsCount = all.reduce((n, a) => n + (a.skills?.length ?? 0), 0);
  const toolkitsCount = all.reduce((n, a) => n + (a.toolkits?.length ?? 0), 0);
  const packsCount = new Set(all.map((a) => a.packId).filter(Boolean)).size;
  const domainsCount = new Set(all.map((a) => a.domainId)).size;

  return (
    <div className="space-y-6" data-testid="ability-catalog">
      <div>
        <a href={backHref} className="text-xs text-muted-foreground no-underline hover:text-foreground">
          ← {t("domainsPage.abilityCatalog.back")}
        </a>
      </div>
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">{t("domainsPage.abilityCatalog.title")}</h1>
        <p className="max-w-3xl text-sm text-muted-foreground">{t("domainsPage.abilityCatalog.subtitle")}</p>
      </header>

      <section
        className="flex flex-wrap items-baseline gap-x-5 gap-y-1 border-y border-border py-2 text-xs text-muted-foreground"
        data-testid="ability-catalog-summary"
      >
        <span>{t("domainsPage.abilityCatalog.summaryAbilities", { count: all.length })}</span>
        <span>{t("domainsPage.abilityCatalog.summarySkills", { count: skillsCount })}</span>
        <span>{t("domainsPage.abilityCatalog.summaryToolkits", { count: toolkitsCount })}</span>
        <span>{t("domainsPage.abilityCatalog.summaryPacks", { count: packsCount })}</span>
        <span>{t("domainsPage.abilityCatalog.summaryDomains", { count: domainsCount })}</span>
      </section>

      <div className="flex flex-wrap items-center gap-2" data-testid="ability-catalog-filter">
        <button type="button" onClick={() => setAudience("all")} aria-pressed={active("all")} className={chipCls(active("all"))}>
          {t("domainsPage.abilityCatalog.all")}
        </button>
        <button type="button" onClick={() => setAudience("professional")} aria-pressed={active("professional")} className={chipCls(active("professional"))}>
          {t("domainsPage.abilityCatalog.professional")}
        </button>
        <button type="button" onClick={() => setAudience("self-service")} aria-pressed={active("self-service")} className={chipCls(active("self-service"))}>
          {t("domainsPage.abilityCatalog.selfService")}
        </button>
        <select
          value={domainFilter}
          onChange={(e) => setDomainFilter(e.target.value)}
          aria-label={zh ? "按方案筛选 Ability" : "Filter Abilities by solution"}
          data-testid="ability-catalog-domain-filter"
          className="h-8 rounded-md border border-border bg-background px-2.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
        >
          <option value="all">{zh ? `全部方案（${domainOptions.length}）` : `All solutions (${domainOptions.length})`}</option>
          {domainOptions.map((o) => (
            <option key={o.id} value={o.id}>{o.label} ({o.count})</option>
          ))}
        </select>
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("domainsPage.abilityCatalog.searchPlaceholder")}
          className="h-8 w-64 rounded-md border border-border bg-background px-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
          aria-label={t("domainsPage.abilityCatalog.searchPlaceholder")}
        />
      </div>

      {filtered.length === 0 ? (
        <p className="text-sm text-muted-foreground" data-testid="ability-catalog-empty">
          {t("domainsPage.abilityCatalog.empty")}
        </p>
      ) : (
        <ul className="grid grid-cols-1 gap-4 lg:grid-cols-2" data-testid="ability-catalog-list">
          {filtered.map((a) => (
            <li
              key={`${a.domainId}:${a.id}`}
              data-testid="ability-catalog-item"
              data-ability-id={a.id}
              data-domain-id={a.domainId}
              className="rounded-lg border border-border p-4"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold text-foreground">{pick(a.label, a.label_en)}</span>
                <span className="rounded border border-border px-1.5 py-0.5 font-mono text-[0.62rem] uppercase tracking-[0.08em] text-muted-foreground">
                  {audienceLabel(a.audience)}
                </span>
                <a
                  href={domainHref(a.domainId)}
                  className="ml-auto text-xs text-muted-foreground no-underline hover:text-primary hover:underline"
                >
                  {pick(a.domainLabel, a.domainLabel_en)} →
                </a>
              </div>
              {a.description || a.description_en ? (
                <p className="mt-1 text-[0.86rem] leading-6 text-muted-foreground">{pick(a.description, a.description_en)}</p>
              ) : null}
              {a.packId || a.pack ? (
                <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <span className="font-mono text-[0.62rem] uppercase tracking-[0.08em]">{t("domainsPage.abilityCatalog.providedBy")}</span>
                  <a
                    href={packLink(a.packId)}
                    className="font-mono text-[0.7rem] text-primary no-underline hover:underline"
                  >
                    {a.pack ?? t("domainsPage.detail.abilities.pack")} ↗
                  </a>
                </div>
              ) : null}
              {a.skills?.length ? (
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <span className="font-mono text-[0.62rem] uppercase tracking-[0.08em] text-muted-foreground">{t("domainsPage.abilityCatalog.skills")}</span>
                  {a.skills.map((s) => (
                    <span key={s} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.68rem] text-muted-foreground">{s}</span>
                  ))}
                </div>
              ) : null}
              {a.toolkits?.length ? (
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <span className="font-mono text-[0.62rem] uppercase tracking-[0.08em] text-muted-foreground">{t("domainsPage.abilityCatalog.toolkits")}</span>
                  {a.toolkits.map((tk) => (
                    <span key={tk} className="rounded border border-border px-1.5 py-0.5 font-mono text-[0.68rem] text-muted-foreground">{tk}</span>
                  ))}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}