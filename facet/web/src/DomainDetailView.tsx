// 领域方案详情（千面面）——与官网 /domains/<id>、壹座 /domains/:id 同源。
// 版式由共享的 DomainSolutionView 负责；这里只做取数、hash 路由、返回与安装态。
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { DomainSolutionView } from "@platform/core/shared/components/domain/DomainSolutionView";
import type { SolutionOpsPayload } from "@platform/core/shared/components/domain/SolutionOpsSection";
import type { AlertDeliveryLogPayload } from "@platform/core/shared/components/domain/AlertDeliveryLogSection";
import { domainById, domainTrialPrompt, hydrateDomainAbilities, type DomainPayload } from "@platform/core/shared/lib/domainsRender";
import { buildTrialHandoff } from "@platform/core/shared/lib/trialHandoff";
import { DomainObjectLinks } from "./ObjectDocsView";

const PLATFORM_ORIGIN = "https://platform.finddatatech.cloud";

export function DomainDetailView({ id }: { id: string }) {
  const { t, i18n } = useTranslation();
  const zh = (i18n.resolvedLanguage ?? i18n.language ?? "zh").toLowerCase().startsWith("zh");
  const [data, setData] = useState<DomainPayload | null>(null);
  const [err, setErr] = useState(false);
  const [user, setUser] = useState<string | null | undefined>(undefined);
  const [installState, setInstallState] = useState<Record<string, boolean> | null>(null);
  const [ops, setOps] = useState<SolutionOpsPayload | null>(null);
  const [alertDeliveryLog, setAlertDeliveryLog] = useState<AlertDeliveryLogPayload | null>(null);
  const [installedDashboards, setInstalledDashboards] = useState<Set<string> | null>(null);

  useEffect(() => {
    // 与能力目录/壹座领域页同一份装配：domains.json 的 abilityCatalog + 绑定要经
    // hydrateDomainAbilities 挂回各领域的 abilities[]，否则这页会印出「0 Ability」，
    // 和目录里的 73 项对不上（2026-12-31 真机实测过）。
    fetch("/domains.json").then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((raw) => setData(hydrateDomainAbilities(raw as DomainPayload))).catch(() => setErr(true));
    fetch("/api/whoami").then((r) => r.json()).then((d) => setUser(d?.email ?? null)).catch(() => setUser(null));
  }, []);

  useEffect(() => {
    if (!user || !data) return;
    const d = domainById(data, id);
    if (!d?.backing?.packBindings?.length) return;
    fetch(`/api/solutions/${encodeURIComponent(id)}/install-state`)
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((res) => setInstallState(Object.fromEntries((res.domains ?? []).map((x: { packId: string; subscribed: boolean }) => [x.packId, x.subscribed]))))
      .catch(() => setInstallState({}));
  }, [user, data, id]);

  useEffect(() => {
    let cancelled = false;
    setOps(null);
    fetch(`/api/solutions/${encodeURIComponent(id)}/ops`)
      .then((r) => (r.ok ? r.json() : null))
      .then((res) => { if (!cancelled) setOps(res); })
      .catch(() => { if (!cancelled) setOps(null); });
    return () => { cancelled = true; };
  }, [id]);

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

  useEffect(() => {
    if (user === undefined) return;
    if (!user) {
      setInstalledDashboards(null);
      return;
    }
    let cancelled = false;
    fetch("/api/dashboards")
      .then((r) => (r.ok ? r.json() : null))
      .then((res) => {
        if (cancelled) return;
        const set = new Set<string>();
        for (const b of res?.dashboards ?? []) {
          if (b?.packId) set.add(`${b.packId}:${b.dashboardId ?? b.id}`);
        }
        setInstalledDashboards(set);
      })
      .catch(() => { if (!cancelled) setInstalledDashboards(null); });
    return () => { cancelled = true; };
  }, [user]);

  const pick = (z?: string, e?: string) => (zh ? z ?? "" : e || z || "");
  const d = data ? domainById(data, id) : null;
  // 标签页/书签要写领域名，而不是「领域方案」这个入口名。App 的通用 effect
  // 在 view 变化时先落入口名（避免裸 key），这里在目录数据到达后覆盖成具体领域。
  const domainLabel = d ? pick(d.label, d.label_en) : "";
  useEffect(() => {
    if (!domainLabel) return;
    document.title = `${domainLabel} · 千面 FACET`;
  }, [domainLabel]);
  const related = d && data
    ? data.domains
        .filter((x) => x.line === d.line && x.id !== d.id)
        .slice(0, 4)
        .map((x) => ({ label: pick(x.label, x.label_en), href: `#/domains/${x.id}` }))
    : [];

  if (err) return <p className="p-6 text-sm text-muted-foreground">{t("facetDomains.errorLoad")}</p>;
  if (!data) return <p className="p-6 text-sm text-muted-foreground">{t("domainsPage.detail.loading")}</p>;
  if (!d) return <p className="p-6 text-sm text-muted-foreground">{t("facetDomains.notFound")}</p>;

  const bindings = d.backing?.packBindings ?? [];
  const showInstall = user !== undefined && bindings.length > 0;
  const trialPrompt = domainTrialPrompt(d.demo, i18n.language);
  const trialHref = trialPrompt
    ? `${PLATFORM_ORIGIN}${buildTrialHandoff({ kind: "domain", id: d.id }, t("domainsPage.trialContext", { label: pick(d.label, d.label_en), defaultValue: `来自方案页 ${pick(d.label, d.label_en)}` }), trialPrompt).path || ""}`
    : undefined;

  return (
    <>
      <DomainSolutionView d={d} onBack={() => { window.location.hash = "#/domains"; }} related={related} capabilities={data.capabilities ?? []} trialHref={trialHref} ops={ops} installedDashboards={installedDashboards} alertDeliveryLog={alertDeliveryLog} />
      <DomainObjectLinks domainId={d.id} />
      {showInstall && (
        <section className="border-t border-border pt-5 mt-8" data-testid="domain-install-state">
          <h2 className="mb-3 text-[1.02rem] font-semibold">{zh ? "套装安装状态" : "Bundle install status"}</h2>
          <div className="flex flex-wrap gap-3">
            {bindings.map((pb: { packId: string; displayName: string; requirement: string }) => {
              const subscribed = installState?.[pb.packId];
              return (
                <a key={pb.packId} href={"#/packs/" + encodeURIComponent(pb.packId)} className={`block rounded-lg border px-3 py-2 text-[0.86rem] no-underline hover:border-primary/60 ${pb.requirement === "required" ? "border-primary/40 bg-primary/5" : "border-border"}`}>
                  <span className="font-medium">{pb.displayName}</span>
                  <span className={`ml-2 font-mono text-[0.7rem] ${subscribed ? "text-success" : "text-muted-foreground"}`}>
                    {subscribed === undefined ? (zh ? "加载中…" : "loading…") : subscribed ? (zh ? "已订阅" : "subscribed") : (zh ? "未订阅" : "not subscribed")}
                  </span>
                </a>
              );
            })}
          </div>
          {installState === null && user && <p className="mt-2 text-[0.8rem] text-muted-foreground">{zh ? "安装态需到壹座确认。" : "Cell install status needs confirmation in 壹座."}</p>}
        </section>
      )}
      {user === null && bindings.length > 0 && (
        <section className="border-t border-border pt-5 mt-8" data-testid="domain-install-anon">
          <p className="text-[0.88rem] text-muted-foreground">{zh ? "登录后可查看套装安装状态。" : "Sign in to view bundle install status."}</p>
        </section>
      )}
    </>
  );
}