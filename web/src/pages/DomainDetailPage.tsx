// 领域方案详情（壹座面）——与官网 /domains/<id>、千面 #/domains/<id> 同源。
// 版式由共享的 DomainSolutionView 负责；这里只做取数、路由与页面容器。
import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { DomainSolutionView } from "@/components/domain/DomainSolutionView";
import type { AlertDeliveryLogPayload } from "@/components/domain/AlertDeliveryLogSection";
import { SkeletonList, ErrorState } from "@/components/ui/states-kit";
import { domainById, domainTrialPrompt, hydrateDomainAbilities, type DomainPayload } from "@/lib/domainsRender";
import { localizeDomainLabel } from "@/lib/localizedContent";
import { buildTrialHandoff } from "@/lib/trialHandoff";

export function DomainDetailPage() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "zh-CN";
  const zh = (i18n.resolvedLanguage ?? i18n.language ?? "zh").toLowerCase().startsWith("zh");
  const [data, setData] = useState<DomainPayload | null>(null);
  const [err, setErr] = useState(false);
  const [alertDeliveryLog, setAlertDeliveryLog] = useState<AlertDeliveryLogPayload | null>(null);
  useEffect(() => {
    fetch("/domains.json").then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d) => setData(hydrateDomainAbilities(d as DomainPayload))).catch(() => setErr(true));
  }, []);

  useEffect(() => {
    let cancelled = false;
    setAlertDeliveryLog(null);
    if (id !== "investment-research") return;
    fetch("/api/investment-research/alerts/delivery-log", { credentials: "include" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((res) => { if (!cancelled) setAlertDeliveryLog(res); })
      .catch(() => { if (!cancelled) setAlertDeliveryLog(null); });
    return () => { cancelled = true; };
  }, [id]);

  const d = data ? domainById(data, id) : null;
  const related = d && data
    ? data.domains
        .filter((x) => x.line === d.line && x.id !== d.id)
        .slice(0, 4)
        .map((x) => ({ label: localizeDomainLabel(x, locale), href: `/domains/${x.id}` }))
    : [];

  return (
    <div className="h-full overflow-y-auto px-4 pb-10 pt-6 md:px-6">
      {err ? <ErrorState message={t("domainsPage.detail.loadFailed", { defaultValue: zh ? "领域目录暂时不可用。" : "The domain catalog is unavailable right now." })} />
        : !data ? <SkeletonList rows={3} />
        : !d ? <p className="text-sm text-muted-foreground">{zh ? "找不到这个领域。" : "Domain not found."}</p>
        : (() => {
            const handoff = buildTrialHandoff(
              { kind: "domain", id: d.id },
              t("domainsPage.trialContext", { label: localizeDomainLabel(d, locale), defaultValue: zh ? `领域：${localizeDomainLabel(d, locale)}` : `Domain: ${localizeDomainLabel(d, locale)}` }),
              domainTrialPrompt(d.demo, i18n.language) || null,
            );
            return (
              <DomainSolutionView
                d={d}
                onBack={() => navigate("/domains")}
                related={related}
                surface="app"
                capabilities={data.capabilities ?? []}
                trialHref={handoff.ok ? handoff.path : undefined}
                alertDeliveryLog={alertDeliveryLog}
              />
            );
          })()}
    </div>
  );
}
