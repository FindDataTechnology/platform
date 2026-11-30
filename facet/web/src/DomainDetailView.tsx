// 领域方案详情（谦面面）——与官网 /domains/<id>、壹座 /domains/:id 同源。
// 版式由共享的 DomainSolutionView 负责；这里只做取数、hash 路由与返回。
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { DomainSolutionView } from "@/components/domain/DomainSolutionView";
import { domainById, type DomainPayload } from "@/lib/domainsRender";
import { buildTrialHandoff } from "@/lib/trialHandoff";

// The run domain (壹座) is where a facet reader actually gets a conversation
// (conversational-build-and-trial 4.3): a facet page hands off with the same
// trial contract instead of inventing a local chat it cannot run.
const RUN_ORIGIN = "https://platform.finddatatech.cloud";

export function DomainDetailView({ id }: { id: string }) {
  const { i18n } = useTranslation();
  const zh = (i18n.resolvedLanguage ?? i18n.language ?? "zh").toLowerCase().startsWith("zh");
  const [data, setData] = useState<DomainPayload | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => {
    fetch("/domains.json").then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then(setData).catch(() => setErr(true));
  }, []);

  const pick = (z?: string, e?: string) => (zh ? z ?? "" : e || z || "");
  const d = data ? domainById(data, id) : null;
  const related = d && data
    ? data.domains
        .filter((x) => x.line === d.line && x.id !== d.id)
        .slice(0, 4)
        .map((x) => ({ label: pick(x.label, x.label_en), href: `#/domains/${x.id}` }))
    : [];

  if (err) return <p className="p-6 text-sm text-muted-foreground">{zh ? "领域目录暂时不可用。" : "The domain catalog is unavailable right now."}</p>;
  if (!data) return <p className="p-6 text-sm text-muted-foreground">{zh ? "加载中…" : "Loading…"}</p>;
  if (!d) return <p className="p-6 text-sm text-muted-foreground">{zh ? "找不到这个领域。" : "Domain not found."}</p>;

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
    />
  );
}
