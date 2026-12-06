// 领域方案详情（壹座面）——与官网 /domains/<id>、谦面 #/domains/<id> 同源。
// 版式由共享的 DomainSolutionView 负责；这里只做取数、路由与页面容器。
import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { DomainSolutionView } from "@/components/domain/DomainSolutionView";
import { SkeletonList } from "@/components/ui/states-kit";
import { domainById, type DomainPayload } from "@/lib/domainsRender";
import { buildTrialHandoff } from "@/lib/trialHandoff";

export function DomainDetailPage() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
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
        .map((x) => ({ label: pick(x.label, x.label_en), href: `/domains/${x.id}` }))
    : [];

  return (
    <div className="h-full overflow-y-auto px-4 pb-10 pt-6 md:px-6">
      {err ? <p className="text-sm text-muted-foreground">{zh ? "领域目录暂时不可用。" : "The domain catalog is unavailable right now."}</p>
        : !data ? <SkeletonList rows={3} />
        : !d ? <p className="text-sm text-muted-foreground">{zh ? "找不到这个领域。" : "Domain not found."}</p>
        : (() => {
            const handoff = buildTrialHandoff(
              { kind: "domain", id: d.id },
              zh ? `领域：${pick(d.label, d.label_en)}` : `Domain: ${pick(d.label, d.label_en)}`,
              d.demo?.prompt ?? null,
            );
            return (
              <DomainSolutionView
                d={d}
                zh={zh}
                onBack={() => navigate("/domains")}
                related={related}
                surface="app"
                trialHref={handoff.ok ? handoff.path : undefined}
                capabilities={data.capabilities ?? []}
              />
            );
          })()}
    </div>
  );
}
