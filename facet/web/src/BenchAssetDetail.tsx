import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import type { CatalogItem } from "./catalog-model";

type TypeRow = { type: string; count: number };
type Criterion = { key: string; question: string };
type GoldItem = { key: string | null; name: string | null; date?: string; sentiment?: string; tier?: string; hash?: string; raw?: string | null; parsed?: boolean };
type RawEntry = { key: string | null; name: string | null; summary: string | null };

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
  entry_count?: number;
  truncated?: boolean;
  group?: string | null;
  criteria?: Criterion[];
  items?: GoldItem[];
  parsed?: boolean;
  entries?: RawEntry[];
};

type State =
  | { kind: "loading" }
  | { kind: "unavailable"; reason: string }
  | { kind: "ready"; data: DetailData };

/** 资产详情（bench-asset-detail）：登录门内，经 facet 后端取 law-bench 机器面内容。 */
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
        if (!body || body.available !== true) {
          return { kind: "unavailable", reason: (body && body.reason) || "unavailable" } as State;
        }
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
  const sub = [domain, data?.version != null ? `v${data.version}` : "", data?.digest ? data.digest.slice(0, 8) : ""]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="max-w-3xl space-y-6" data-testid={`catalog-bench-detail-${item.id}`}>
      <div className="flex items-center justify-between gap-3">
        <button type="button" onClick={onBack} className="text-sm text-primary hover:underline" data-testid="catalog-bench-back">
          ← {t("catalog.back")}
        </button>
        {data && (
          <div className="flex items-center gap-3">
            <CopyLink text={JSON.stringify(data, null, 2)} label={t("catalog.benchDetail.copyAsset")} testid="catalog-bench-copy-asset" />
            <a
              href="https://lawbench.finddatatech.cloud/"
              target="_blank"
              rel="noreferrer"
              className="text-xs text-muted-foreground hover:text-foreground hover:underline"
            >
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

      {data && <DetailBody data={data} />}
    </div>
  );
}

function DetailBody({ data }: { data: DetailData }) {
  const { t } = useTranslation();
  const isOntology = data.template_name != null || Array.isArray(data.entity_types) || Array.isArray(data.relationship_kinds);
  if (isOntology) {
    return (
      <div className="space-y-7">
        {data.template_name && (
          <dl className="grid grid-cols-[max-content_1fr] gap-x-5 gap-y-1 text-sm">
            <dt className="text-muted-foreground">{t("catalog.benchDetail.template")}</dt>
            <dd className="font-medium">
              {data.template_name}
              {data.template_version != null ? ` v${data.template_version}` : ""}
            </dd>
          </dl>
        )}
        <VocabList title={t("catalog.benchDetail.entityTypes")} rows={data.entity_types ?? []} total={data.total_entities} />
        <VocabList title={t("catalog.benchDetail.relationships")} rows={data.relationship_kinds ?? []} total={data.total_relationships} />
      </div>
    );
  }
  if (Array.isArray(data.criteria) && data.criteria.length > 0) {
    return (
      <div className="space-y-3">
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="text-sm font-semibold">
            {t("catalog.benchDetail.criteriaTitle")}
            {data.group ? <span className="ml-2 font-mono text-xs font-normal text-muted-foreground">{data.group}</span> : null}
          </h2>
          <span className="text-xs text-muted-foreground tabular-nums">{data.criteria.length}</span>
        </div>
        <ol className="space-y-2">
          {data.criteria.map((c, i) => (
            <li key={c.key} className="flex items-start gap-3 rounded-md border border-border px-3 py-2">
              <span className="mt-0.5 shrink-0 text-xs tabular-nums text-muted-foreground">{i + 1}.</span>
              <div className="min-w-0 flex-1">
                <p className="font-mono text-xs text-muted-foreground">{c.key}</p>
                <p className="mt-0.5 text-sm leading-relaxed break-words">{c.question}</p>
              </div>
              <CopyLink text={JSON.stringify(c)} label={t("catalog.benchDetail.copy")} />
            </li>
          ))}
        </ol>
      </div>
    );
  }
  if (Array.isArray(data.items) && data.items.length > 0) {
    const parsed = data.parsed !== false;
    return (
      <div className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-sm font-semibold">{t("catalog.benchDetail.entries", { n: data.entry_count ?? data.items.length })}</h2>
          {data.truncated && <span className="text-xs text-muted-foreground">{t("catalog.benchDetail.truncated", { shown: data.items.length, total: data.entry_count ?? data.items.length })}</span>}
        </div>
        {!parsed && <p className="text-xs text-muted-foreground">{t("catalog.benchDetail.rawFallback")}</p>}
        <ul className="divide-y divide-border rounded-md border border-border">
          {data.items.map((it, i) => (
            <li key={it.key ?? i} className="flex items-start gap-3 px-3 py-2 text-sm">
              {parsed ? (
                <div className="grid min-w-0 flex-1 grid-cols-[1fr_auto] gap-x-3 gap-y-1 sm:grid-cols-[9rem_6rem_5rem_1fr]">
                  <span className="font-mono text-xs break-all">{it.key ?? "—"}</span>
                  <span className="text-xs text-muted-foreground tabular-nums">{it.date ?? "—"}</span>
                  <Sentiment value={it.sentiment} />
                  <span className="min-w-0 text-xs text-muted-foreground">
                    <span className="mr-2 rounded-sm bg-muted px-1.5 py-0.5">{it.tier ?? "—"}</span>
                    <span className="font-mono break-all">{it.hash ? it.hash.slice(0, 12) : "—"}</span>
                  </span>
                </div>
              ) : (
                <p className="min-w-0 flex-1 whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground break-words">{it.raw ?? "—"}</p>
              )}
              <CopyLink text={JSON.stringify(it)} label={t("catalog.benchDetail.copy")} />
            </li>
          ))}
        </ul>
      </div>
    );
  }
  const entries = data.entries ?? [];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold">{t("catalog.benchDetail.entries", { n: data.entry_count ?? entries.length })}</h2>
        {data.truncated && <span className="text-xs text-muted-foreground">{t("catalog.benchDetail.truncated", { shown: entries.length, total: data.entry_count ?? entries.length })}</span>}
      </div>
      {entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("catalog.benchDetail.empty")}</p>
      ) : (
        <ul className="divide-y divide-border rounded-md border border-border">
          {entries.map((e, i) => (
            <li key={e.key ?? i} className="px-4 py-2.5">
              <div className="flex items-start justify-between gap-3">
                <p className="text-sm font-medium break-words">{e.name ?? e.key ?? "—"}</p>
                {e.summary && <CopyLink text={e.summary} label={t("catalog.benchDetail.copy")} />}
              </div>
              {e.summary && <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground break-words">{e.summary}</p>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function VocabList({ title, rows, total }: { title: string; rows: TypeRow[]; total?: number }) {
  const sum = total != null && total > 0 ? total : rows.reduce((a, r) => a + r.count, 0);
  return (
    <section className="space-y-2">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        {total != null && <span className="text-xs text-muted-foreground tabular-nums">{total}</span>}
      </div>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">—</p>
      ) : (
        <ul className="space-y-1.5">
          {rows.map((r) => {
            const pct = sum > 0 ? Math.max(2, Math.round((r.count / sum) * 100)) : 0;
            return (
              <li key={r.type} className="grid grid-cols-[8rem_1fr_auto] items-center gap-3">
                <span className="truncate font-mono text-xs text-muted-foreground" title={r.type}>{r.type}</span>
                <span className="h-1.5 rounded-full bg-muted" aria-hidden>
                  <span className="block h-1.5 rounded-full bg-primary/60" style={{ width: `${pct}%` }} />
                </span>
                <span className="text-xs tabular-nums text-foreground">{r.count.toLocaleString()}</span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

// 情绪：本地化名 + 方向语义色（看多 success / 看空 destructive / 其它次要前景）。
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
