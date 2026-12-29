// Cross-domain ability catalog — browse solutions by what they can do instead
// of by agent-pack bundles. Reads the same /domains.json payload as the domain
// pages and flattens every domain's authored `abilities[]`. Above the legacy
// projection it renders the versioned `/api/abilities` registry (immutable
// versions, contracts and append-only lineage).
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { catalogAbilities, filterCatalogAbilities, packHref, type DomainPayload } from "@/lib/domainsRender";
import {
  abilityManifestList,
  getVersionedAbility,
  listVersionedAbilities,
  listVersionedAbilityRelations,
  shortAbilityDigest,
  type VersionedAbilityDetail,
  type VersionedAbilityRelation,
  type VersionedAbilitySummary,
} from "@/lib/abilities-client";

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
  const [query, setQuery] = useState("");

  const [registry, setRegistry] = useState<VersionedAbilitySummary[]>([]);
  const [registryLoading, setRegistryLoading] = useState(true);
  const [registryError, setRegistryError] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<VersionedAbilityDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState(false);
  const [relations, setRelations] = useState<VersionedAbilityRelation[]>([]);
  const [relationsLoading, setRelationsLoading] = useState(false);
  const [relationsError, setRelationsError] = useState(false);
  const detailSeqRef = useRef(0);

  useEffect(() => {
    let alive = true;
    fetch("/domains.json")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d) => { if (alive) setData(d); })
      .catch(() => { if (alive) setErr(true); });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    let alive = true;
    setRegistryLoading(true);
    listVersionedAbilities()
      .then((abilities) => { if (alive) { setRegistry(abilities); setRegistryError(false); } })
      .catch(() => { if (alive) setRegistryError(true); })
      .finally(() => { if (alive) setRegistryLoading(false); });
    return () => { alive = false; };
  }, []);

  const loadAbilityDetail = async (id: string, version?: string) => {
    const seq = ++detailSeqRef.current;
    setDetailLoading(true);
    setDetailError(false);
    try {
      const next = await getVersionedAbility(id, version);
      if (seq === detailSeqRef.current) setDetail(next);
    } catch {
      if (seq === detailSeqRef.current) { setDetail(null); setDetailError(true); }
    } finally {
      if (seq === detailSeqRef.current) setDetailLoading(false);
    }
  };

  const toggleAbility = (id: string) => {
    if (expandedId === id) {
      detailSeqRef.current += 1;
      setExpandedId(null);
      setDetail(null);
      setDetailError(false);
      setDetailLoading(false);
      setRelations([]);
      return;
    }
    setExpandedId(id);
    setDetail(null);
    setRelations([]);
    setRelationsError(false);
    setRelationsLoading(true);
    void loadAbilityDetail(id);
    listVersionedAbilityRelations(id)
      .then((rows) => setRelations(rows))
      .catch(() => setRelationsError(true))
      .finally(() => setRelationsLoading(false));
  };

  const formatDate = (value?: string | null) => {
    if (!value) return "—";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    return date.toLocaleDateString(zh ? "zh-CN" : "en-US", { year: "numeric", month: "2-digit", day: "2-digit" });
  };

  const all = useMemo(() => catalogAbilities(data?.domains), [data]);
  const filtered = useMemo(() => filterCatalogAbilities(all, { q: query, audience }), [all, query, audience]);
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

  const relationLabel = (relation: string) => {
    switch (relation) {
      case "split": return t("domainsPage.abilityCatalog.versioned.relationSplit");
      case "merge": return t("domainsPage.abilityCatalog.versioned.relationMerge");
      case "rename": return t("domainsPage.abilityCatalog.versioned.relationRename");
      case "replace": return t("domainsPage.abilityCatalog.versioned.relationReplace");
      case "deprecate": return t("domainsPage.abilityCatalog.versioned.relationDeprecate");
      default: return relation;
    }
  };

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

  const contractFieldLabels: Record<string, string> = {
    usage: t("domainsPage.abilityCatalog.versioned.contractUsage"),
    inputs: t("domainsPage.abilityCatalog.versioned.contractInputs"),
    input: t("domainsPage.abilityCatalog.versioned.contractInputs"),
    outputs: t("domainsPage.abilityCatalog.versioned.contractOutputs"),
    output: t("domainsPage.abilityCatalog.versioned.contractOutputs"),
    verifiers: t("domainsPage.abilityCatalog.versioned.contractVerifiers"),
    boundary: t("domainsPage.abilityCatalog.versioned.contractBoundary"),
  };
  const contractOrder = ["usage", "inputs", "input", "outputs", "output", "verifiers", "boundary"];
  const contractEntries = (() => {
    const contract = detail?.manifest?.contract;
    if (!contract || typeof contract !== "object" || Array.isArray(contract)) return [];
    return Object.entries(contract as Record<string, unknown>)
      .map(([key, value]) => ({ key, label: contractFieldLabels[key] ?? key, values: abilityManifestList(value) }))
      .filter((entry) => entry.values.length > 0)
      .sort((a, b) => {
        const ai = contractOrder.indexOf(a.key);
        const bi = contractOrder.indexOf(b.key);
        return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi) || a.key.localeCompare(b.key);
      });
  })();
  const manifestSkills = abilityManifestList(detail?.manifest?.skills);
  const manifestMcp = abilityManifestList(
    detail?.manifest?.mcpServers ?? (detail?.manifest as { mcp_servers?: unknown } | null)?.mcp_servers,
  );
  const manifestPermissions = abilityManifestList(detail?.manifest?.permissions);

  return (
    <div className="space-y-8" data-testid="ability-catalog">
      <div>
        <a href={backHref} className="text-xs text-muted-foreground no-underline hover:text-foreground">
          ← {t("domainsPage.abilityCatalog.back")}
        </a>
      </div>
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">{t("domainsPage.abilityCatalog.title")}</h1>
        <p className="max-w-3xl text-sm text-muted-foreground">{t("domainsPage.abilityCatalog.subtitle")}</p>
      </header>

      <section className="space-y-3" data-testid="versioned-ability-registry">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold tracking-tight">{t("domainsPage.abilityCatalog.versioned.title")}</h2>
            <p className="mt-0.5 max-w-3xl text-xs text-muted-foreground">{t("domainsPage.abilityCatalog.versioned.subtitle")}</p>
          </div>
          {!registryLoading && !registryError ? (
            <span className="text-xs text-muted-foreground" data-testid="versioned-ability-count">
              {t("domainsPage.abilityCatalog.versioned.count", { count: registry.length })}
            </span>
          ) : null}
        </div>

        {registryError ? (
          <p className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive" data-testid="versioned-ability-error">
            {t("domainsPage.abilityCatalog.versioned.error")}
          </p>
        ) : registryLoading ? (
          <p className="text-sm text-muted-foreground">{t("domainsPage.detail.loading")}</p>
        ) : registry.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground" data-testid="versioned-ability-empty">
            {t("domainsPage.abilityCatalog.versioned.empty")}
          </p>
        ) : (
          <ul className="space-y-3" data-testid="versioned-ability-list">
            {registry.map((ability) => {
              const expanded = expandedId === ability.id;
              return (
                <li
                  key={ability.id}
                  className="rounded-lg border border-border"
                  data-testid="versioned-ability-item"
                  data-ability-id={ability.id}
                >
                  <div className="flex flex-wrap items-start gap-3 p-4">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-foreground">{ability.name}</span>
                        <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.68rem] text-muted-foreground">{ability.id}</code>
                        {ability.domain ? (
                          <span className="rounded border border-border px-1.5 py-0.5 text-[0.68rem] text-muted-foreground">{ability.domain}</span>
                        ) : null}
                        {ability.deprecated ? (
                          <span className="rounded border border-destructive/40 px-1.5 py-0.5 text-[0.68rem] text-destructive">
                            {t("domainsPage.abilityCatalog.versioned.deprecated")}
                          </span>
                        ) : null}
                      </div>
                      {ability.description ? (
                        <p className="mt-1 text-[0.86rem] leading-6 text-muted-foreground">{ability.description}</p>
                      ) : null}
                      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[0.68rem] text-muted-foreground">
                        <span>
                          {t("domainsPage.abilityCatalog.versioned.stable")}{" "}
                          {ability.stableVersion ? `v${ability.stableVersion}` : "—"}
                        </span>
                        <span>
                          {t("domainsPage.abilityCatalog.versioned.latest")} v{ability.latestVersion}
                        </span>
                        <span title={ability.digest}>
                          {t("domainsPage.abilityCatalog.versioned.digest")} {shortAbilityDigest(ability.digest)}
                        </span>
                        <span>
                          {t("domainsPage.abilityCatalog.versioned.updated")} {formatDate(ability.updatedAt)}
                        </span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => toggleAbility(ability.id)}
                      aria-expanded={expanded}
                      className="shrink-0 rounded-md border border-border px-2.5 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                      data-testid={`versioned-ability-expand-${ability.id}`}
                    >
                      {expanded
                        ? t("domainsPage.abilityCatalog.versioned.collapse")
                        : t("domainsPage.abilityCatalog.versioned.inspect")}
                    </button>
                  </div>

                  {expanded ? (
                    <div className="space-y-4 border-t border-border bg-muted/20 p-4" data-testid={`versioned-ability-detail-${ability.id}`}>
                      {detailError ? (
                        <p className="text-sm text-destructive">{t("domainsPage.abilityCatalog.versioned.detailError")}</p>
                      ) : detailLoading && !detail ? (
                        <p className="text-sm text-muted-foreground">{t("domainsPage.detail.loading")}</p>
                      ) : detail ? (
                        <>
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="font-medium text-foreground">{t("domainsPage.abilityCatalog.versioned.versions")}</span>
                            {detail.versions.map((entry) => (
                              <button
                                key={entry.version}
                                type="button"
                                onClick={() => void loadAbilityDetail(ability.id, entry.version)}
                                aria-pressed={detail.version === entry.version}
                                className={`rounded border px-1.5 py-0.5 font-mono text-[0.68rem] transition-colors ${
                                  detail.version === entry.version
                                    ? "border-primary/50 bg-primary/10 text-foreground"
                                    : "border-border text-muted-foreground hover:text-foreground"
                                }`}
                                title={entry.digest}
                                data-testid={`versioned-ability-version-${ability.id}-${entry.version}`}
                              >
                                v{entry.version}
                              </button>
                            ))}
                            {detailLoading ? <span className="text-muted-foreground">…</span> : null}
                            <span className="ml-auto font-mono text-[0.68rem] text-muted-foreground" title={detail.digest}>
                              {t("domainsPage.abilityCatalog.versioned.digest")} {shortAbilityDigest(detail.digest, 16)}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[0.7rem] text-muted-foreground">
                            <span>
                              {t("domainsPage.abilityCatalog.versioned.publishedAt")} {formatDate(detail.publishedAt)}
                            </span>
                            {detail.publishedBy ? (
                              <span>
                                {t("domainsPage.abilityCatalog.versioned.publishedBy")} {detail.publishedBy}
                              </span>
                            ) : null}
                            {Object.entries(detail.channels ?? {}).map(([channel, version]) => (
                              <span key={channel} className="rounded bg-background px-1.5 py-0.5 font-mono">
                                {channel} → v{version}
                              </span>
                            ))}
                          </div>

                          {contractEntries.length > 0 ? (
                            <div className="space-y-1.5" data-testid="versioned-ability-contract">
                              <div className="text-xs font-medium text-foreground">
                                {t("domainsPage.abilityCatalog.versioned.contract")}
                              </div>
                              <dl className="space-y-1 text-[0.8rem] leading-6">
                                {contractEntries.map((entry) => (
                                  <div key={entry.key} className="flex flex-wrap gap-x-2">
                                    <dt className="shrink-0 font-medium text-muted-foreground">{entry.label}</dt>
                                    <dd className="min-w-0 flex-1 text-foreground">{entry.values.join(" · ")}</dd>
                                  </div>
                                ))}
                              </dl>
                            </div>
                          ) : null}

                          <div className="grid grid-cols-1 gap-2 text-[0.78rem] md:grid-cols-3" data-testid="versioned-ability-parts">
                            <div className="rounded-md border border-border bg-background p-2.5">
                              <div className="font-medium text-muted-foreground">
                                {t("domainsPage.abilityCatalog.versioned.skills")} ({manifestSkills.length})
                              </div>
                              <div className="mt-1 break-words text-foreground">
                                {manifestSkills.length > 0 ? manifestSkills.join(" · ") : "—"}
                              </div>
                            </div>
                            <div className="rounded-md border border-border bg-background p-2.5">
                              <div className="font-medium text-muted-foreground">
                                {t("domainsPage.abilityCatalog.versioned.mcp")} ({manifestMcp.length})
                              </div>
                              <div className="mt-1 break-words text-foreground">
                                {manifestMcp.length > 0 ? manifestMcp.join(" · ") : "—"}
                              </div>
                            </div>
                            <div className="rounded-md border border-border bg-background p-2.5">
                              <div className="font-medium text-muted-foreground">
                                {t("domainsPage.abilityCatalog.versioned.permissions")} ({manifestPermissions.length})
                              </div>
                              <div className="mt-1 break-words text-foreground">
                                {manifestPermissions.length > 0 ? manifestPermissions.join(" · ") : "—"}
                              </div>
                            </div>
                          </div>
                        </>
                      ) : null}

                      <div className="space-y-1.5" data-testid={`versioned-ability-lineage-${ability.id}`}>
                        <div className="text-xs font-medium text-foreground">
                          {t("domainsPage.abilityCatalog.versioned.lineage")}
                        </div>
                        {relationsError ? (
                          <p className="text-xs text-destructive">{t("domainsPage.abilityCatalog.versioned.lineageError")}</p>
                        ) : relationsLoading ? (
                          <p className="text-xs text-muted-foreground">{t("domainsPage.detail.loading")}</p>
                        ) : relations.length === 0 ? (
                          <p className="text-xs text-muted-foreground">{t("domainsPage.abilityCatalog.versioned.lineageEmpty")}</p>
                        ) : (
                          <ul className="space-y-1">
                            {relations.map((relation) => (
                              <li
                                key={relation.id}
                                className="flex flex-wrap items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1.5 text-[0.72rem]"
                                data-testid="versioned-ability-relation"
                              >
                                <code className="font-mono text-foreground">
                                  {relation.from.abilityId}@{relation.from.version}
                                </code>
                                <span className="rounded bg-muted px-1.5 py-0.5 text-muted-foreground">
                                  {relationLabel(relation.relation)}
                                </span>
                                <code className="font-mono text-foreground">
                                  {relation.to
                                    ? `${relation.to.abilityId}@${relation.to.version}`
                                    : t("domainsPage.abilityCatalog.versioned.noSuccessor")}
                                </code>
                                {relation.reason ? (
                                  <span className="text-muted-foreground">— {relation.reason}</span>
                                ) : null}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="space-y-4" data-testid="legacy-ability-catalog">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">{t("domainsPage.abilityCatalog.legacyTitle")}</h2>
          <p className="mt-0.5 max-w-3xl text-xs text-muted-foreground">{t("domainsPage.abilityCatalog.legacySubtitle")}</p>
        </div>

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
      </section>
    </div>
  );
}
