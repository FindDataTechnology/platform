import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import type { CatalogItem } from "./catalog-model";

type DetailData = {
  kind?: string;
  domain?: string | null;
  version?: number | null;
  digest?: string | null;
  template_name?: string | null;
  template_version?: number | null;
  entity_types?: { type: string; count: number }[];
  relationship_kinds?: { type: string; count: number }[];
  total_entities?: number;
  total_relationships?: number;
  entry_count?: number;
  truncated?: boolean;
  entries?: { key: string | null; name: string | null; summary: string | null }[];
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

  const version = state.kind === "ready" ? state.data.version : null;
  const digest = state.kind === "ready" ? state.data.digest : null;
  const sub = [domain, version != null ? `v${version}` : "", digest ? digest.slice(0, 8) : ""]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="space-y-6" data-testid={`catalog-bench-detail-${item.id}`}>
      <button type="button" onClick={onBack} className="text-sm text-primary hover:underline" data-testid="catalog-bench-back">
        ← {t("catalog.back")}
      </button>
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{item.title}</h1>
        <p className="text-xs text-muted-foreground">{sub || item.summary}</p>
      </header>

      {state.kind === "loading" && <p className="text-sm text-muted-foreground">{t("catalog.loading")}</p>}

      {state.kind === "unavailable" && (
        <div className="rounded-md border border-border bg-card p-4 text-sm" role="status">
          <p className="text-foreground">{t(`catalog.benchDetail.reason.${state.reason}`, { defaultValue: t("catalog.benchDetail.reason.unavailable") })}</p>
          {state.reason === "login_required" && (
            <p className="mt-1 text-muted-foreground">{t("catalog.benchDetail.loginHint")}</p>
          )}
        </div>
      )}

      {state.kind === "ready" && <DetailBody data={state.data} />}
    </div>
  );
}

function DetailBody({ data }: { data: DetailData }) {
  const { t } = useTranslation();
  const isOntology = data.template_name != null || Array.isArray(data.entity_types) || Array.isArray(data.relationship_kinds);
  if (isOntology) {
    return (
      <div className="space-y-6">
        {data.template_name && (
          <dl className="grid grid-cols-[max-content_1fr] gap-x-5 gap-y-1 text-sm">
            <dt className="text-muted-foreground">{t("catalog.benchDetail.template")}</dt>
            <dd className="font-medium">
              {data.template_name}
              {data.template_version != null ? ` v${data.template_version}` : ""}
            </dd>
          </dl>
        )}
        <VocabSection title={t("catalog.benchDetail.entityTypes")} rows={data.entity_types ?? []} total={data.total_entities} />
        <VocabSection title={t("catalog.benchDetail.relationships")} rows={data.relationship_kinds ?? []} total={data.total_relationships} />
      </div>
    );
  }
  const entries = data.entries ?? [];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold">
          {t("catalog.benchDetail.entries", { n: data.entry_count ?? entries.length })}
        </h2>
        {data.truncated && (
          <span className="text-xs text-muted-foreground">
            {t("catalog.benchDetail.truncated", { shown: entries.length, total: data.entry_count ?? entries.length })}
          </span>
        )}
      </div>
      {entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("catalog.benchDetail.empty")}</p>
      ) : (
        <ul className="divide-y divide-border rounded-md border border-border">
          {entries.map((e, i) => (
            <li key={e.key ?? i} className="px-4 py-3">
              <div className="flex items-start justify-between gap-3">
                <p className="text-sm font-medium break-words">{e.name ?? e.key ?? "—"}</p>
                {e.summary && <CopyButton text={e.summary} />}
              </div>
              {e.summary && (
                <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground break-words">{e.summary}</p>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function VocabSection({ title, rows, total }: { title: string; rows: { type: string; count: number }[]; total?: number }) {
  return (
    <section className="space-y-3">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        {total != null && <span className="text-xs text-muted-foreground tabular-nums">{total}</span>}
      </div>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">—</p>
      ) : (
        <ul className="grid grid-cols-1 gap-1 sm:grid-cols-2">
          {rows.map((r) => (
            <li key={r.type} className="flex items-baseline justify-between gap-3 rounded-sm px-2 py-1 text-sm hover:bg-muted/40">
              <span className="break-all font-mono text-xs">{r.type}</span>
              <span className="tabular-nums text-muted-foreground">{r.count}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function CopyButton({ text }: { text: string }) {
  const { t } = useTranslation();
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        const clip = navigator.clipboard;
        if (clip && typeof clip.writeText === "function") {
          clip.writeText(text).then(() => {
            setDone(true);
            setTimeout(() => setDone(false), 1500);
          }).catch(() => {});
        }
      }}
      className="shrink-0 text-xs text-primary hover:underline"
    >
      {done ? t("catalog.benchDetail.copied") : t("catalog.benchDetail.copy")}
    </button>
  );
}
