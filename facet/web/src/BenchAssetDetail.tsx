import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { CatalogItem } from "./catalog-model";
import { OntologyGraph } from "./OntologyGraph";

type Dict = Record<string, unknown>;
type TypeRow = { type: string; count: number };
type StandardRow = { id: string; edition?: string | null; alignments: number };
type CoverageSummary = {
  ratio?: number;
  aligned?: number;
  denominator?: number;
  unaligned?: number;
  deliberate_unanchored?: number;
  stale?: number;
  unregistered?: number;
  as_of?: string | null;
};

type DetailData = {
  kind?: string;
  domain?: string | null;
  version?: number | null;
  digest?: string | null;
  template_name?: string | null;
  template_version?: number | null;
  entity_types?: TypeRow[];
  relationship_kinds?: TypeRow[];
  total_entities?: number;
  total_relationships?: number;
  standards?: StandardRow[];
  coverage?: CoverageSummary | null;
  entry_count?: number;
  truncated?: boolean;
  schema?: Dict | null;
  schema_error?: string | null;
  export_error?: string | null;
  rubrics?: Dict[];
  units?: Dict[];
  // 回退形状（export 不可用时）
  group?: string | null;
  criteria?: Dict[];
  items?: Dict[];
  entries?: Dict[];
  parsed?: boolean;
};

type State =
  | { kind: "loading" }
  | { kind: "unavailable"; reason: string }
  | { kind: "ready"; data: DetailData };

/** 资产详情（bench-asset-deep-content）：登录门内，取 true content（schema/guidance/body）。 */
export function BenchAssetDetail({
  item,
  base = "",
  fetchImpl = fetch,
  onBack,
}: {
  item: CatalogItem;
  base?: string;
  fetchImpl?: typeof fetch;
  onBack: () => void;
}) {
  const { t } = useTranslation();
  const sep = item.id.indexOf(":");
  const domain = sep >= 0 ? item.id.slice(0, sep) : "";
  const kind = sep >= 0 ? item.id.slice(sep + 1) : item.id;
  const [state, setState] = useState<State>({ kind: "loading" });

  useEffect(() => {
    let alive = true;
    setState({ kind: "loading" });
    const url = `${base}/api/bench-asset-detail?domain=${encodeURIComponent(domain)}&kind=${encodeURIComponent(kind)}`;
    fetchImpl(url, { headers: { accept: "application/json" }, credentials: "include" })
      .then(async (r) => {
        if (r.status === 401) return { kind: "unavailable", reason: "login_required" } as State;
        const body = await r.json().catch(() => ({}));
        if (!body || body.available !== true) return { kind: "unavailable", reason: (body && body.reason) || "unavailable" } as State;
        return { kind: "ready", data: body as DetailData } as State;
      })
      .catch(() => ({ kind: "unavailable", reason: "upstream_unreachable" }) as State)
      .then((s) => {
        if (alive) setState(s);
      });
    return () => {
      alive = false;
    };
  }, [base, fetchImpl, domain, kind]);

  const data = state.kind === "ready" ? state.data : null;
  const sub = [domain, data?.version != null ? `v${data.version}` : "", data?.digest ? data.digest.slice(0, 8) : ""].filter(Boolean).join(" · ");

  return (
    <div className="max-w-3xl space-y-6" data-testid={`catalog-bench-detail-${item.id}`}>
      <div className="flex items-center justify-between gap-3">
        <button type="button" onClick={onBack} className="text-sm text-primary hover:underline" data-testid="catalog-bench-back">
          ← {t("catalog.back")}
        </button>
        {data && (
          <div className="flex items-center gap-3">
            <CopyLink text={JSON.stringify(data, null, 2)} label={t("catalog.benchDetail.copyAsset")} testid="catalog-bench-copy-asset" />
            <a href="https://lawbench.finddatatech.cloud/" target="_blank" rel="noreferrer" className="text-xs text-muted-foreground hover:text-foreground hover:underline">
              {t("catalog.benchDetail.openLawbench")} ↗
            </a>
          </div>
        )}
      </div>

      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{item.title}</h1>
        <p className="text-xs text-muted-foreground">{sub || item.summary}</p>
      </header>

      {state.kind === "loading" && <p className="text-sm text-muted-foreground">{t("catalog.loading")}</p>}

      {state.kind === "unavailable" && (
        <div className="rounded-md border border-border bg-card p-4 text-sm" role="status">
          <p className="text-foreground">{t(`catalog.benchDetail.reason.${state.reason}`, { defaultValue: t("catalog.benchDetail.reason.unavailable") })}</p>
          {state.reason === "login_required" && <p className="mt-1 text-muted-foreground">{t("catalog.benchDetail.loginHint")}</p>}
        </div>
      )}

      {data && <DetailBody data={data} domain={domain} />}
    </div>
  );
}

function DetailBody({ data, domain }: { data: DetailData; domain: string }) {
  const isOntology = data.schema != null || Array.isArray(data.entity_types) || Array.isArray(data.relationship_kinds);
  if (isOntology) {
    return (
      <div className="space-y-8">
        <OntologySchema data={data} />
        <OntologyStandards data={data} />
        <OntologyInstances domain={domain} entityTypes={data.entity_types ?? []} tiers={(data.schema && Array.isArray(data.schema.tier_vocabulary) ? (data.schema.tier_vocabulary as string[]) : [])} sens={(data.schema && Array.isArray(data.schema.sensitivity_vocabulary) ? (data.schema.sensitivity_vocabulary as string[]) : [])} />
      </div>
    );
  }
  if (Array.isArray(data.rubrics) && data.rubrics.length > 0) return <RubricDetail rubrics={data.rubrics} />;
  if (Array.isArray(data.units) && data.units.length > 0) return <GoldDetail units={data.units} entryCount={data.entry_count} />;
  return <FallbackDetail data={data} />;
}

function OntologySchema({ data }: { data: DetailData }) {
  const { t } = useTranslation();
  const s = data.schema;
  const arr = (k: string): string[] => (s && Array.isArray(s[k]) ? (s[k] as unknown[]).map(String) : []);
  const corpus = s && s.corpus && typeof s.corpus === "object" ? (s.corpus as Dict) : null;
  const locations = corpus && corpus.locations && typeof corpus.locations === "object" ? (corpus.locations as Dict) : null;
  const authority = s && s.authority && typeof s.authority === "object" ? (s.authority as Dict) : null;
  return (
    <section className="space-y-3">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold">{t("catalog.benchDetail.schema")}</h2>
        {data.schema_error && <span className="text-xs text-muted-foreground">{t("catalog.benchDetail.schemaUnavailable")}</span>}
      </div>
      {data.template_name && (
        <dl className="grid grid-cols-[max-content_1fr] gap-x-5 gap-y-1 text-sm">
          <dt className="text-muted-foreground">{t("catalog.benchDetail.template")}</dt>
          <dd className="font-medium">
            {data.template_name}
            {data.template_version != null ? ` v${data.template_version}` : ""}
          </dd>
          {s && s.layer != null && (
            <>
              <dt className="text-muted-foreground">{t("catalog.benchDetail.layer")}</dt>
              <dd className="font-mono text-xs">{String(s.layer)}</dd>
            </>
          )}
          {authority && authority.kind != null && (
            <>
              <dt className="text-muted-foreground">{t("catalog.benchDetail.authority")}</dt>
              <dd className="font-mono text-xs">{String(authority.kind)}</dd>
            </>
          )}
        </dl>
      )}
      {s ? (
        <div className="space-y-3">
          <ChipRow label={t("catalog.benchDetail.entityTypes")} values={arr("entity_types")} />
          <ChipRow label={t("catalog.benchDetail.relationships")} values={arr("relationship_kinds")} />
          <ChipRow label={t("catalog.benchDetail.tiers")} values={arr("tier_vocabulary")} />
          <ChipRow label={t("catalog.benchDetail.sensitivity")} values={arr("sensitivity_vocabulary")} />
          <ChipRow label={t("catalog.benchDetail.rubricRefs")} values={arr("rubric_refs")} />
          {locations && (
            <div className="text-xs text-muted-foreground">
              <span className="mr-2 text-foreground">{t("catalog.benchDetail.corpus")}</span>
              {Object.entries(locations).map(([k, v]) => (
                <span key={k} className="mr-3 font-mono">
                  {k}={String(v)}
                </span>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}

function OntologyStandards({ data }: { data: DetailData }) {
  const { t } = useTranslation();
  const cov = data.coverage ?? null;
  const stds = data.standards ?? [];
  if (!cov && stds.length === 0) return null;
  const pct = cov && typeof cov.ratio === "number" ? Math.round(cov.ratio * 1000) / 10 : null;
  return (
    <section className="space-y-3">
      <h2 className="text-sm font-semibold">{t("catalog.benchDetail.standardsTitle")}</h2>
      {cov ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1">
            <span className="text-2xl font-semibold tracking-tight">
              {pct != null ? `${pct}%` : "—"}
              <span className="ml-2 align-middle text-xs font-normal text-muted-foreground">{t("catalog.benchDetail.coverage")}</span>
            </span>
            <span className="text-xs text-muted-foreground">
              {t("catalog.benchDetail.aligned")} {cov.aligned ?? 0}/{cov.denominator ?? 0}
            </span>
            {(cov.deliberate_unanchored ?? 0) > 0 && (
              <span className="text-xs text-muted-foreground">{t("catalog.benchDetail.deliberate")} {cov.deliberate_unanchored}</span>
            )}
            {(cov.stale ?? 0) > 0 && (
              <span className="text-xs text-muted-foreground">{t("catalog.benchDetail.stale")} {cov.stale}</span>
            )}
            {cov.as_of && (
              <span className="text-xs text-muted-foreground">{t("catalog.benchDetail.asOf")} {String(cov.as_of).slice(0, 10)}</span>
            )}
          </div>
          <div className="h-2 w-full overflow-hidden rounded bg-muted" role="img" aria-label={`${pct ?? 0}%`}>
            <div className="h-full bg-primary" style={{ width: `${pct ?? 0}%` }} />
          </div>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">{t("catalog.benchDetail.coverageUnavailable")}</p>
      )}
      {stds.length > 0 && (
        <div className="flex flex-wrap items-baseline gap-2">
          {stds.map((s) => (
            <span key={s.id} className="inline-flex items-center gap-1.5 rounded-full border border-border px-2 py-0.5 text-xs">
              <span className="font-mono">{s.id}</span>
              <span className="text-muted-foreground">{s.alignments}</span>
            </span>
          ))}
        </div>
      )}
    </section>
  );
}

function ChipRow({ label, values }: { label: string; values: string[] }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
      <span className="w-24 shrink-0 text-xs text-muted-foreground">{label}</span>
      {values.length === 0 ? (
        <span className="text-xs text-muted-foreground">—</span>
      ) : (
        values.map((v) => (
          <span key={v} className="rounded border border-border px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
            {v}
          </span>
        ))
      )}
    </div>
  );
}

type InstState = { loading: boolean; error: string | null; items: Dict[]; total: number; offset: number };
function OntologyInstances({ domain, entityTypes, tiers, sens }: { domain: string; entityTypes: TypeRow[]; tiers: string[]; sens: string[] }) {
  const { t } = useTranslation();
  const [which, setWhich] = useState<"entities" | "relationships">("entities");
  const [type, setType] = useState("");
  const [qInput, setQInput] = useState("");
  const [q, setQ] = useState("");
  const [st, setSt] = useState<InstState>({ loading: true, error: null, items: [], total: 0, offset: 0 });
  const [sel, setSel] = useState<string | null>(null);
  const [tierSel, setTierSel] = useState("");
  const [sensSel, setSensSel] = useState("");
  const [exportNote, setExportNote] = useState("");
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setQ(qInput), 300);
    return () => clearTimeout(timer);
  }, [qInput]);

  const load = useCallback(
    async (off: number, append: boolean) => {
      setSt((s) => ({ ...s, loading: true, error: null }));
      const url = `/api/bench-asset-instances?domain=${encodeURIComponent(domain)}&which=${which}&type=${encodeURIComponent(type)}&q=${encodeURIComponent(q)}&tier=${encodeURIComponent(tierSel)}&sensitivity=${encodeURIComponent(sensSel)}&offset=${off}&limit=20`;
      try {
        const r = await fetch(url, { headers: { accept: "application/json" }, credentials: "include" });
        if (r.status === 401) {
          setSt({ loading: false, error: "login_required", items: [], total: 0, offset: 0 });
          return;
        }
        const b = await r.json();
        if (!b || b.available !== true) {
          setSt({ loading: false, error: (b && b.reason) || "unavailable", items: [], total: 0, offset: 0 });
          return;
        }
        const items = Array.isArray(b.items) ? b.items : [];
        setSt((s) => ({
          loading: false,
          error: null,
          items: append ? [...s.items, ...items] : items,
          total: Number.isFinite(b.total) ? b.total : items.length,
          offset: off + items.length,
        }));
      } catch {
        setSt({ loading: false, error: "upstream_unreachable", items: [], total: 0, offset: 0 });
      }
    },
    [domain, which, type, q, tierSel, sensSel],
  );

  useEffect(() => {
    load(0, false);
  }, [load]);

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting) && !st.loading && st.offset < st.total) load(st.offset, true);
      },
      { rootMargin: "240px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [st.offset, st.total, st.loading, load]);

  async function exportResults(format: "json" | "csv") {
    setExportNote("");
    const url = `/api/bench-asset-export?domain=${encodeURIComponent(domain)}&which=${which}&type=${encodeURIComponent(type)}&q=${encodeURIComponent(q)}&tier=${encodeURIComponent(tierSel)}&sensitivity=${encodeURIComponent(sensSel)}&format=${format}`;
    try {
      const r = await fetch(url, { credentials: "include" });
      if (!r.ok) {
        setExportNote(t("catalog.benchDetail.exportFailed"));
        return;
      }
      const total = Number(r.headers.get("X-Total-Count"));
      const exported = Number(r.headers.get("X-Row-Count"));
      const truncated = r.headers.get("X-Truncated") === "1";
      const blob = await r.blob();
      const u = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = u;
      a.download = `bench-${domain}-${which}.${format}`;
      a.click();
      URL.revokeObjectURL(u);
      setExportNote(truncated ? t("catalog.benchDetail.exportTruncated", { n: exported, total }) : t("catalog.benchDetail.exportDone", { n: exported }));
    } catch {
      setExportNote(t("catalog.benchDetail.exportFailed"));
    }
  }

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-sm font-semibold">{t("catalog.benchDetail.actualContent")}</h2>
        <div className="flex rounded-md border border-border text-xs">
          <button type="button" onClick={() => setWhich("entities")} className={which === "entities" ? "bg-muted px-2 py-1" : "px-2 py-1 text-muted-foreground"}>
            {t("catalog.benchDetail.entities")}
          </button>
          <button type="button" onClick={() => setWhich("relationships")} className={which === "relationships" ? "bg-muted px-2 py-1" : "px-2 py-1 text-muted-foreground"}>
            {t("catalog.benchDetail.relShort")}
          </button>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {which === "entities" && entityTypes.length > 0 && (
          <select value={type} onChange={(e) => setType(e.target.value)} className="rounded-md border border-border bg-background px-2 py-1 text-xs">
            <option value="">{t("catalog.benchDetail.allTypes")}</option>
            {entityTypes.map((e) => (
              <option key={e.type} value={e.type}>
                {e.type} ({e.count})
              </option>
            ))}
          </select>
        )}
        {which === "entities" && tiers.length > 0 && (
          <select value={tierSel} onChange={(e) => setTierSel(e.target.value)} className="rounded-md border border-border bg-background px-2 py-1 text-xs">
            <option value="">{t("catalog.benchDetail.allTiers")}</option>
            {tiers.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        )}
        {which === "entities" && sens.length > 0 && (
          <select value={sensSel} onChange={(e) => setSensSel(e.target.value)} className="rounded-md border border-border bg-background px-2 py-1 text-xs">
            <option value="">{t("catalog.benchDetail.allSensitivity")}</option>
            {sens.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        )}
        <input
          value={qInput}
          onChange={(e) => setQInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") setQ(qInput);
          }}
          placeholder={t("catalog.benchDetail.searchPlaceholder")}
          className="min-w-[12rem] flex-1 rounded-md border border-border bg-background px-2 py-1 text-xs"
        />
        <button type="button" onClick={() => setQ(qInput)} className="rounded-md border border-border px-2 py-1 text-xs hover:bg-muted">
          {t("catalog.benchDetail.search")}
        </button>
        <span className="text-xs text-muted-foreground tabular-nums">
          {st.total} {t("catalog.benchDetail.itemsUnit")}
        </span>
        <button type="button" onClick={() => exportResults("json")} className="rounded-md border border-border px-2 py-1 text-xs hover:bg-muted">{t("catalog.benchDetail.exportJson")}</button>
        <button type="button" onClick={() => exportResults("csv")} className="rounded-md border border-border px-2 py-1 text-xs hover:bg-muted">{t("catalog.benchDetail.exportCsv")}</button>
        {exportNote && <span className="text-xs text-muted-foreground">{exportNote}</span>}
      </div>

      {st.error && <p className="text-sm text-muted-foreground">{t(`catalog.benchDetail.reason.${st.error}`, { defaultValue: t("catalog.benchDetail.reason.unavailable") })}</p>}
      {st.loading && st.items.length === 0 && <p className="text-sm text-muted-foreground">{t("catalog.loading")}</p>}
      {!st.loading && !st.error && st.items.length === 0 && <p className="text-sm text-muted-foreground">{t("catalog.benchDetail.noResults")}</p>}
      {st.items.length > 0 && (
        <ul className="divide-y divide-border rounded-md border border-border">
          {st.items.map((x, i) => (
            <li
              key={String(x.key ?? i)}
              className={`px-3 py-2.5 ${which === "entities" ? "cursor-pointer hover:bg-muted/30" : ""}`}
              onClick={which === "entities" ? () => setSel((v) => (v === String(x.key) ? null : String(x.key))) : undefined}
            >
              {which === "entities" ? (
                <>
                  <div className="flex flex-wrap items-baseline gap-2">
                    <span className="font-mono text-xs break-all text-foreground">{String(x.key ?? "—")}</span>
                    {x.kind != null && <span className="rounded border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground">{String(x.kind)}</span>}
                    {x.tier != null && <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">{String(x.tier)}</span>}
                    {x.sensitivity != null && <span className="text-[11px] text-muted-foreground">{String(x.sensitivity)}</span>}
                    <span className="ml-auto"><CopyLink text={JSON.stringify(x)} label={t("catalog.benchDetail.copy")} /></span>
                  </div>
                  {x.body != null && <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground break-words"><Highlight text={String(x.body)} query={q} /></p>}
                  {sel === String(x.key) && x.attrs && typeof x.attrs === "object" && (
                    <dl className="mt-2 grid grid-cols-[max-content_1fr] gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground" data-testid="catalog-bench-entity-inline">
                      {Object.entries(x.attrs as Dict).map(([k, v]) => (
                        <div key={k} className="contents">
                          <dt className="font-mono">{k}</dt>
                          <dd className="break-words">{typeof v === "object" && v !== null ? JSON.stringify(v) : String(v)}</dd>
                        </div>
                      ))}
                    </dl>
                  )}
                </>
              ) : (
                <>
                  <div className="flex items-start justify-between gap-2">
                    <p className="text-xs break-words">
                      <span className="font-mono">{String(x.from_key ?? "—")}</span>
                      <span className="mx-1 text-muted-foreground">──{String(x.kind ?? "")}──▶</span>
                      <span className="font-mono">{String(x.to_key ?? "—")}</span>
                    </p>
                    <CopyLink text={JSON.stringify(x)} label={t("catalog.benchDetail.copy")} />
                  </div>
                  {x.body != null && <p className="mt-1 text-xs text-muted-foreground break-words"><Highlight text={String(x.body)} query={q} /></p>}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {st.items.length > 0 && st.offset < st.total && (
        <button type="button" onClick={() => load(st.offset, true)} className="text-xs text-primary hover:underline" disabled={st.loading}>
          {t("catalog.benchDetail.loadMore")}
        </button>
      )}
      <div ref={sentinelRef} aria-hidden />
      <div className="space-y-2 border-t border-border pt-4">
        <h3 className="text-sm font-semibold">{t("catalog.benchDetail.graph")}</h3>
        <OntologyGraph domain={domain} highlight={q} />
      </div>
    </section>
  );
}

function RubricDetail({ rubrics }: { rubrics: Dict[] }) {
  const { t } = useTranslation();
  return (
    <div className="space-y-6">
      {rubrics.map((r, ri) => {
        const criteria = Array.isArray(r.criteria) ? (r.criteria as Dict[]) : [];
        return (
          <section key={String(r.name ?? ri)} className="space-y-2">
            <div className="flex flex-wrap items-baseline gap-2">
              <h2 className="text-sm font-semibold">{String(r.name ?? "—")}</h2>
              {r.context != null && <span className="rounded border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground">{String(r.context)}</span>}
              <span className="ml-auto text-xs text-muted-foreground tabular-nums">{criteria.length}</span>
            </div>
            {r.description != null && <p className="text-xs leading-relaxed text-muted-foreground">{String(r.description)}</p>}
            <ol className="space-y-2">
              {criteria.map((c, i) => (
                <li key={String(c.name ?? i)} className="rounded-md border border-border px-3 py-2">
                  <div className="flex items-start gap-3">
                    <span className="mt-0.5 shrink-0 text-xs tabular-nums text-muted-foreground">{i + 1}.</span>
                    <div className="min-w-0 flex-1">
                      <p className="font-mono text-xs text-muted-foreground">{String(c.name ?? "—")}</p>
                      {c.description != null && <p className="mt-0.5 text-sm leading-relaxed break-words">{String(c.description)}</p>}
                      {c.guidance != null && <p className="mt-1 text-xs leading-relaxed text-muted-foreground break-words">{String(c.guidance)}</p>}
                    </div>
                    <CopyLink text={JSON.stringify(c)} label={t("catalog.benchDetail.copy")} />
                  </div>
                </li>
              ))}
            </ol>
          </section>
        );
      })}
    </div>
  );
}

function GoldDetail({ units, entryCount }: { units: Dict[]; entryCount?: number }) {
  const { t } = useTranslation();
  return (
    <div className="space-y-3">
      <h2 className="text-sm font-semibold">
        {t("catalog.benchDetail.entries", { n: entryCount ?? units.length })}
      </h2>
      <ul className="space-y-2">
        {units.map((u, i) => {
          const attrs = u.attrs && typeof u.attrs === "object" ? (u.attrs as Dict) : null;
          const direction = attrs && attrs.direction != null ? String(attrs.direction) : null;
          return (
            <li key={String(u.key ?? i)} className="rounded-md border border-border px-3 py-2.5">
              <div className="flex flex-wrap items-baseline gap-2">
                <span className="font-mono text-xs break-all text-foreground">{String(u.key ?? "—")}</span>
                {direction && <Sentiment value={direction} />}
                {u.tier != null && <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">{String(u.tier)}</span>}
                <span className="ml-auto">
                  <CopyLink text={JSON.stringify(u)} label={t("catalog.benchDetail.copy")} />
                </span>
              </div>
              {u.body != null && <GoldBody text={String(u.body)} id={String(u.key ?? i)} />}
              {attrs && (
                <dl className="mt-2 grid grid-cols-[max-content_1fr] gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
                  {Object.entries(attrs).slice(0, 8).map(([k, v]) => (
                    <div key={k} className="contents">
                      <dt className="font-mono">{k}</dt>
                      <dd className="break-words">{typeof v === "object" ? JSON.stringify(v) : String(v)}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function GoldBody({ text, id }: { text: string; id: string }) {
  const { t } = useTranslation();
  const LONG = 160;
  const [open, setOpen] = useState(false);
  const long = text.length > LONG;
  const shown = open || !long ? text : `${text.slice(0, LONG)}…`;
  return (
    <div>
      <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground break-words">{shown}</p>
      {long && (
        <button type="button" onClick={() => setOpen((v) => !v)} className="mt-1 text-xs text-primary hover:underline" data-testid={`gold-toggle-${id}`}>
          {open ? t("catalog.benchDetail.collapse") : t("catalog.benchDetail.expand")}
        </button>
      )}
    </div>
  );
}

function FallbackDetail({ data }: { data: DetailData }) {
  const { t } = useTranslation();
  const criteria = Array.isArray(data.criteria) ? data.criteria : [];
  const items = Array.isArray(data.items) ? data.items : [];
  const entries = Array.isArray(data.entries) ? data.entries : [];
  if (criteria.length > 0) {
    return (
      <div className="space-y-2">
        <p className="text-xs text-muted-foreground">{t("catalog.benchDetail.exportFallback")}</p>
        <ol className="space-y-2">
          {criteria.map((c, i) => (
            <li key={String(c.key ?? c.name ?? i)} className="rounded-md border border-border px-3 py-2 text-sm">
              <span className="mr-2 text-xs tabular-nums text-muted-foreground">{i + 1}.</span>
              <span className="font-mono text-xs text-muted-foreground">{String(c.key ?? "")}</span>
              <p className="mt-0.5 text-sm break-words">{String(c.question ?? "")}</p>
            </li>
          ))}
        </ol>
      </div>
    );
  }
  const rows = items.length > 0 ? items : entries;
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">{t("catalog.benchDetail.exportFallback")}</p>
      <ul className="divide-y divide-border rounded-md border border-border">
        {rows.map((e, i) => (
          <li key={String(e.key ?? i)} className="px-3 py-2 text-xs text-muted-foreground break-words">
            <span className="font-mono">{String(e.key ?? e.name ?? "—")}</span>
            {(e.raw ?? e.summary) != null && <p className="mt-0.5 whitespace-pre-wrap">{String(e.raw ?? e.summary)}</p>}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Highlight({ text, query }: { text: string; query: string }) {
  const q = query.trim();
  if (!q) return <>{text}</>;
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, i)}
      <mark className="rounded-sm bg-warning/25 px-0.5 text-foreground">{text.slice(i, i + q.length)}</mark>
      {text.slice(i + q.length)}
    </>
  );
}

function Sentiment({ value }: { value?: string }) {
  const { t } = useTranslation();
  const raw = String(value ?? "");
  const v = raw.toLowerCase();
  const cls = v.includes("bull") ? "text-success" : v.includes("bear") ? "text-destructive" : "text-muted-foreground";
  const label = raw ? t(`catalog.benchDetail.sentiment.${v}`, { defaultValue: raw }) : "—";
  return <span className={`text-xs font-medium ${cls}`}>{label}</span>;
}

function CopyLink({ text, label, testid }: { text: string; label: string; testid?: string }) {
  const { t } = useTranslation();
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      data-testid={testid}
      onClick={() => {
        const clip = navigator.clipboard;
        if (!clip || typeof clip.writeText !== "function") return;
        clip.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        }).catch(() => {});
      }}
      className="shrink-0 whitespace-nowrap text-xs text-primary hover:underline"
    >
      {done ? t("catalog.benchDetail.copied") : label}
    </button>
  );
}
