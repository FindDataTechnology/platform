// 领域方案详情（谦面面）——与官网 /domains/<id>、壹座 /domains/:id 同源。
// 版式由共享的 DomainSolutionView 负责；这里只做取数、hash 路由与返回。
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { EmptyState, ErrorState, Skeleton } from "@/components/ui/states-kit";
import { DomainSolutionView } from "@/components/domain/DomainSolutionView";
import { domainById, type DomainPayload } from "@/lib/domainsRender";
import { buildTrialHandoff } from "@/lib/trialHandoff";

// The run domain (壹座) is where a facet reader actually gets a conversation
// (conversational-build-and-trial 4.3): a facet page hands off with the same
// trial contract instead of inventing a local chat it cannot run.
const RUN_ORIGIN = "https://platform.finddatatech.cloud";

export function DomainDetailView({ id }: { id: string }) {
  const { t, i18n } = useTranslation();
  const zh = (i18n.resolvedLanguage ?? i18n.language ?? "zh").toLowerCase().startsWith("zh");
  const [data, setData] = useState<DomainPayload | null>(null);
  const [err, setErr] = useState(false);
  const [nonce, setNonce] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: nonce is the retry trigger; the effect reads the URL, not the counter.
  useEffect(() => {
    let alive = true;
    setErr(false);
    fetch("/domains.json").then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d) => { if (alive) setData(d); }).catch(() => { if (alive) setErr(true); });
    return () => { alive = false; };
  }, [nonce]);

  const retry = () => { setData(null); setNonce((n) => n + 1); };
  const pick = (z?: string, e?: string) => (zh ? z ?? "" : e || z || "");
  const d = data ? domainById(data, id) : null;
  const related = d && data
    ? data.domains
        .filter((x) => x.line === d.line && x.id !== d.id)
        .slice(0, 4)
        .map((x) => ({ label: pick(x.label, x.label_en), href: `#/domains/${x.id}` }))
    : [];

  if (err) {
    return (
      <div className="p-6">
        <ErrorState message={t("facetDomains.errorLoad")} onRetry={retry} retryLabel={t("common.retry")} />
      </div>
    );
  }
  if (!data) return <DomainDetailSkeleton />;
  if (!d) {
    return (
      <div className="p-6">
        <EmptyState
          title={t("facetDomains.notFound")}
          action={<a href="#/domains" className="text-sm text-primary hover:underline">{t("facetDomains.backAll")}</a>}
        />
      </div>
    );
  }

  const handoff = buildTrialHandoff(
    { kind: "domain", id: d.id },
    zh ? `领域：${pick(d.label, d.label_en)}` : `Domain: ${pick(d.label, d.label_en)}`,
    d.demo?.prompt ?? null,
  );
  return (
    <DomainSolutionView
      d={d}
      zh={zh}
      onBack={() => { window.location.hash = "#/domains"; }}
      related={related}
      trialHref={handoff.ok ? `${RUN_ORIGIN}${handoff.path}` : undefined}
      capabilities={data.capabilities ?? []}
    />
  );
}

function DomainDetailSkeleton() {
  return (
    <div className="space-y-6 p-1" aria-busy="true">
      <Skeleton className="h-8 w-56" />
      <Skeleton className="h-4 w-full max-w-3xl" />
      <Skeleton className="h-4 w-2/3 max-w-2xl" />
      <div className="grid gap-4 md:grid-cols-3">
        {["a", "b", "c"].map((i) => (
          <Skeleton key={i} className="h-32 w-full" />
        ))}
      </div>
    </div>
  );
}
