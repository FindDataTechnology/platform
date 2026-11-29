// 领域方案详情（壹座面）——渲染与官网 /domains/<id>、谦面 #/domains/<id>
// 同源的 `public/domains.json`。证据时效在这里按打开时刻重算：静态构建时间
// 不能代表读者看到页面的时间。
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { PageShell } from "@/components/ui/page-shell";
import { backingKind, domainById, evidenceState, type DomainPayload } from "@/lib/domainsRender";

const DEMO = "https://demo.finddatatech.cloud";
const MARKET = "https://facet.finddatatech.cloud/";

export function DomainDetailPage() {
  const { id = "" } = useParams();
  const { i18n } = useTranslation();
  const zh = (i18n.resolvedLanguage ?? i18n.language ?? "zh").toLowerCase().startsWith("zh");
  const [data, setData] = useState<DomainPayload | null>(null);
  const [err, setErr] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    fetch("/domains.json").then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then(setData).catch(() => setErr(true));
  }, []);

  const pick = (z?: string, e?: string) => (zh ? z ?? "" : e || z || "");
  const d = data ? domainById(data, id) : null;
  const access = d?.access ?? "login";
  const canLink = !!d && d.externalLinkAllowed && (access === "public" || access === "login");
  const ev = d?.evidence ?? null;
  const evState = evidenceState(ev);
  const backing = backingKind(d?.backing);
  const qs = pick(d?.dossier?.quickstart, d?.dossier?.quickstart_en);

  const copy = () => {
    if (!qs) return;
    navigator.clipboard?.writeText(qs).then(
      () => { setCopied(true); setTimeout(() => setCopied(false), 1600); },
      () => setCopied(false),
    );
  };

  return (
    <PageShell
      data-testid="domain-detail-page"
      title={d ? pick(d.label, d.label_en) : zh ? "领域方案" : "Domain solutions"}
      subtitle={d ? pick(d.tagline, d.tagline_en) : undefined}
    >
      <p className="mb-6 text-xs text-muted-foreground">
        <Link to="/domains" className="text-primary no-underline">{zh ? "← 全部领域方案" : "← All domain solutions"}</Link>
        {d ? ` · ${pick(d.lineLabel, d.lineLabel_en)}` : null}
      </p>
      {err ? <p className="text-sm text-muted-foreground">{zh ? "领域目录暂时不可用。" : "The domain catalog is unavailable right now."}</p>
        : !data ? <p className="text-sm text-muted-foreground">{zh ? "加载中…" : "Loading…"}</p>
        : !d ? <p className="text-sm text-muted-foreground">{zh ? "找不到这个领域。" : "Domain not found."}</p>
        : (
          <div className="max-w-3xl space-y-8">
            {d.demo?.agent ? (
              <section className="space-y-1 rounded-lg border border-border bg-muted/30 p-3" data-testid="domain-agent">
                <h2 className="font-mono text-xs uppercase tracking-wide text-muted-foreground">{zh ? "谁在帮你" : "Who helps you"}</h2>
                <p className="text-sm font-medium">{pick(d.demo.agent.name, d.demo.agent.name_en)}</p>
                <p className="text-sm text-muted-foreground">{pick(d.demo.agent.blurb, d.demo.agent.blurb_en)}</p>
              </section>
            ) : null}
            {d.dossier ? (
              <>
                <section className="space-y-2">
                  <h2 className="font-mono text-xs uppercase tracking-wide text-muted-foreground">{zh ? "要解决的问题" : "The problem"}</h2>
                  <p className="text-sm leading-7">{pick(d.dossier.problem, d.dossier.problem_en)}</p>
                </section>
                <section className="space-y-2">
                  <h2 className="font-mono text-xs uppercase tracking-wide text-muted-foreground">{zh ? "能做什么" : "What it can do"}</h2>
                  <ul className="space-y-2">
                    {d.dossier.outcomes.map((o) => (
                      <li key={o.zh} className="rounded-lg border border-border bg-muted/30 p-3 text-sm">{pick(o.zh, o.en)}</li>
                    ))}
                  </ul>
                </section>
                <section className="space-y-2">
                  <h2 className="font-mono text-xs uppercase tracking-wide text-muted-foreground">{zh ? "一句话试法" : "Try it in one line"}</h2>
                  <div className="flex flex-wrap items-stretch gap-2">
                    <code className="min-w-0 flex-1 rounded-lg border border-border bg-muted/30 p-3 font-mono text-sm leading-6">{qs}</code>
                    <button type="button" onClick={copy} className="rounded-lg border border-border px-4 font-mono text-xs hover:border-primary/50">
                      {copied ? (zh ? "已复制" : "Copied") : (zh ? "复制" : "Copy")}
                    </button>
                  </div>
                  <p className="text-sm"><a href={DEMO} target="_blank" rel="noopener noreferrer" className="text-primary no-underline">{zh ? "打开 demo 沙箱 ↗" : "Open the demo sandbox ↗"}</a></p>
                </section>
                {d.demo?.steps && d.demo.steps.length > 0 ? (
                  <section className="space-y-2" data-testid="domain-steps">
                    <h2 className="font-mono text-xs uppercase tracking-wide text-muted-foreground">{zh ? "怎么试" : "How to try"}</h2>
                    <ol className="space-y-1.5">
                      {d.demo.steps.map((s, i) => (
                        <li key={s.zh} className="flex gap-2 text-sm leading-6">
                          <span className="shrink-0 font-mono text-xs text-muted-foreground">{i + 1}</span>
                          <span>{pick(s.zh, s.en)}</span>
                        </li>
                      ))}
                    </ol>
                  </section>
                ) : null}
              </>
            ) : null}

            {/* 实际产出（surface-abilities-and-deeds 领域侧）：把目录里已策展、带来源与
                as-of 的证据样张（expected / sample / screens）呈现出来——读者看到的是
                「真跑出来过什么」，不是又一段声明。任一项都没有就整段不渲染。 */}
            {(() => {
              const dm = d.demo;
              const expected = dm?.expected;
              const sample = dm?.sample;
              const screens = dm?.screens ?? [];
              if (!expected && !sample && screens.length === 0) return null;
              return (
                <section className="space-y-3" data-testid="domain-demo-evidence">
                  <h2 className="font-mono text-xs uppercase tracking-wide text-muted-foreground">{zh ? "实际产出" : "What it has produced"}</h2>
                  {expected ? (
                    <p className="text-sm leading-7">
                      <span className="text-muted-foreground">{zh ? "最近实测：" : "Last verified: "}</span>
                      {pick(expected.zh, expected.en)}
                      <span className="ml-1 font-mono text-[0.75rem] text-muted-foreground">({expected.source} · {expected.as_of})</span>
                    </p>
                  ) : null}
                  {sample ? (
                    <div className="space-y-1">
                      <p className="font-mono text-[0.75rem] text-muted-foreground">{zh ? "产出样张" : "Sample output"} · {sample.source} · {sample.as_of}</p>
                      <pre className="max-h-72 overflow-auto rounded-lg border border-border bg-muted/30 p-3 font-mono text-xs leading-5 whitespace-pre-wrap">{pick(sample.body, sample.body_en)}</pre>
                    </div>
                  ) : null}
                  {screens.length > 0 ? (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      {screens.map((s) => (
                        <figure key={s.src} className="space-y-1">
                          <img src={s.src} alt={pick(s.alt, s.alt_en)} loading="lazy" className="w-full rounded-lg border border-border" />
                          <figcaption className="font-mono text-[0.7rem] text-muted-foreground">{s.captured_at}</figcaption>
                        </figure>
                      ))}
                    </div>
                  ) : null}
                </section>
              );
            })()}

            <section className="space-y-2">
              <h2 className="font-mono text-xs uppercase tracking-wide text-muted-foreground">{zh ? "最近实测" : "Last verification"}</h2>
              {ev?.present ? (
                <p className="font-mono text-xs text-muted-foreground">
                  {new Date(ev.checked_at ?? "").toLocaleString()} · {zh ? "公开页" : "public page"} {ev.public_ok ? (zh ? "通过" : "passed") : (zh ? "未通过" : "not passed")}
                  {" · "}{zh ? "点击脚本" : "click script"} {ev.click_ok ? (zh ? "通过" : "passed") : (zh ? "未通过" : "not passed")}
                  {" · "}{zh ? "复位" : "reset"} {ev.reset_ok == null ? (zh ? "不适用" : "n/a") : ev.reset_ok ? (zh ? "正常" : "ok") : (zh ? "未复位" : "not reset")}
                  {evState === "stale" ? <span className="text-foreground"> — {zh ? "已超过 24 小时，待复测" : "older than 24 hours — re-verification pending"}</span> : null}
                </p>
              ) : <p className="text-sm text-muted-foreground">{zh ? "还没有实测记录。" : "No verification recorded yet."}</p>}
            </section>

            <section className="space-y-2">
              <h2 className="font-mono text-xs uppercase tracking-wide text-muted-foreground">{zh ? "套装背书" : "Bundle backing"}</h2>
              {backing === "pack" ? (
                <p className="text-sm">{zh ? "可装套装" : "Installable bundle"}：{d.backing!.packs.map((p) => <strong key={p} className="mr-2">{p}</strong>)}
                  <a href={MARKET} target="_blank" rel="noopener noreferrer" className="text-primary no-underline">{zh ? "去谦面市场找 ↗" : "Find it in the Facet market ↗"}</a></p>
              ) : backing === "recipe" ? (
                <p className="text-sm">{zh ? "用这个角色开始" : "Start with this role"}：<strong>{d.backing!.recipe}</strong></p>
              ) : (
                <p className="text-sm text-muted-foreground">{zh ? "这个领域暂无可装套装——它通过自己的入口提供。" : "No installable bundle for this domain yet — it is served through its own entry."}</p>
              )}
            </section>

            <section className="space-y-2">
              <h2 className="font-mono text-xs uppercase tracking-wide text-muted-foreground">{zh ? "入口" : "Entry"}</h2>
              {canLink ? (
                <a href={d.entry.url} target="_blank" rel="noopener noreferrer" className="font-mono text-sm text-primary no-underline">{pick(d.entry.name, d.entry.name_en)} ↗</a>
              ) : access === "tool" ? (
                <p className="text-sm text-muted-foreground">{zh ? "这是给 agent 调用的工具面；最快的验证就是上面那句请求。" : "This is an agent-callable tool face; the fastest check is the one-line request above."}</p>
              ) : (
                <p className="text-sm text-muted-foreground">{zh ? "内部试用，暂不提供对外入口。" : "Internal trial — no public entry is offered yet."}</p>
              )}
            </section>
          </div>
        )}
    </PageShell>
  );
}
