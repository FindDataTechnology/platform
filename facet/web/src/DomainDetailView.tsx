// 领域方案详情（谦面面）——与官网 /domains/<id>、壹座 /domains/:id 同源。
// 版式由共享的 DomainSolutionView 负责；这里只做取数、hash 路由、返回与安装态。
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { DomainSolutionView } from "@/components/domain/DomainSolutionView";
import { domainById, type DomainPayload } from "@/lib/domainsRender";
import { buildTrialHandoff } from "@/lib/trialHandoff";

const PLATFORM_ORIGIN = "https://platform.finddatatech.cloud";

export function DomainDetailView({ id }: { id: string }) {
  const { i18n } = useTranslation();
  const zh = (i18n.resolvedLanguage ?? i18n.language ?? "zh").toLowerCase().startsWith("zh");
  const [data, setData] = useState<DomainPayload | null>(null);
  const [err, setErr] = useState(false);
  const [user, setUser] = useState<string | null | undefined>(undefined);
  const [installState, setInstallState] = useState<Record<string, boolean> | null>(null);

  useEffect(() => {
    fetch("/domains.json").then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then(setData).catch(() => setErr(true));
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

  const pick = (z?: string, e?: string) => (zh ? z ?? "" : e || z || "");
  const d = data ? domainById(data, id) : null;
  // 标签页/书签要写领域名，而不是「领域方案」这个入口名。App 的通用 effect
  // 在 view 变化时先落入口名（避免裸 key），这里在目录数据到达后覆盖成具体领域。
  const domainLabel = d ? pick(d.label, d.label_en) : "";
  useEffect(() => {
    if (!domainLabel) return;
    document.title = `${domainLabel} · 谦面 Facet`;
  }, [domainLabel]);
  const related = d && data
    ? data.domains
        .filter((x) => x.line === d.line && x.id !== d.id)
        .slice(0, 4)
        .map((x) => ({ label: pick(x.label, x.label_en), href: `#/domains/${x.id}` }))
    : [];

  if (err) return <p className="p-6 text-sm text-muted-foreground">{zh ? "领域目录暂时不可用。" : "The domain catalog is unavailable right now."}</p>;
  if (!data) return <p className="p-6 text-sm text-muted-foreground">{zh ? "加载中…" : "Loading…"}</p>;
  if (!d) return <p className="p-6 text-sm text-muted-foreground">{zh ? "找不到这个领域。" : "Domain not found."}</p>;

  const bindings = d.backing?.packBindings ?? [];
  // 只有登录后才谈安装态：匿名时 user 是 null，早先的判断（!== undefined）
  // 会把 8 个套装都渲染成永远「加载中…」，同时再重复一条「登录后可查看」。
  const showInstall = typeof user === "string" && bindings.length > 0;
  const trialHref = d.demo?.prompt
    ? `${PLATFORM_ORIGIN}${buildTrialHandoff({ kind: "domain", id: d.id }, `来自方案页 ${d.label}`, d.demo.prompt).path || ""}`
    : undefined;

  return (
    <>
      <DomainSolutionView d={d} zh={zh} onBack={() => { window.location.hash = "#/domains"; }} related={related} trialHref={trialHref} capabilities={data.capabilities ?? []} />
      {showInstall && (
        <section className="border-t border-border pt-5 mt-8" data-testid="domain-install-state">
          <h2 className="mb-3 text-[1.02rem] font-semibold">{zh ? "套装安装状态" : "Bundle install status"}</h2>
          <div className="flex flex-wrap gap-3">
            {bindings.map((pb: { packId: string; displayName: string; requirement: string }) => {
              const subscribed = installState?.[pb.packId];
              return (
                <div key={pb.packId} className={`rounded-lg border px-3 py-2 text-[0.86rem] ${pb.requirement === "required" ? "border-primary/40 bg-primary/5" : "border-border"}`}>
                  <span className="font-medium">{pb.displayName}</span>
                  <span className={`ml-2 font-mono text-[0.7rem] ${subscribed ? "text-success" : "text-muted-foreground"}`}>
                    {subscribed === undefined ? (zh ? "加载中…" : "loading…") : subscribed ? (zh ? "已订阅" : "subscribed") : (zh ? "未订阅" : "not subscribed")}
                  </span>
                </div>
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