// DomainSolutionView — the shared domain-solution detail body for 壹座 and 谦面.
// Same reading order as the official site's /domains/<id>: a live-run console
// hero, an asymmetric 12-column core, then the try-it walkthrough band.
// Pages own data loading, routing and the back link; this file owns the shape.
import { useState, type ReactNode } from "react";
import type { CapabilityDomain, Domain } from "@/lib/domainsRender";

const DEMO = "https://demo.finddatatech.cloud";
const MARKET = "https://facet.finddatatech.cloud/";
const SHOT_VERSION = "20261130";

type Related = { label: string; href: string };

const pretty = (v: unknown) => {
  const t = String(v ?? "");
  try {
    return JSON.stringify(JSON.parse(t), null, 2);
  } catch {
    return t;
  }
};

function Block({ title, className = "", children }: { title: string; className?: string; children: ReactNode }) {
  return (
    <section className={`border-t border-border pt-5 ${className}`}>
      <h2 className="mb-4 text-[1.02rem] font-semibold tracking-tight text-foreground">{title}</h2>
      {children}
    </section>
  );
}

function DemoBand({ d, zh, trialHref }: { d: Domain; zh: boolean; trialHref?: string }) {
  const demo = d.demo!;
  const pick = (z?: string, e?: string) => (zh ? z ?? "" : e || z || "");
  const screens = demo.screens ?? [];
  const shotScreen = screens[0];
  const shot = shotScreen?.src ? `${shotScreen.src}?v=${SHOT_VERSION}` : "";
  // In-domain hosts (壹座) hand the reader a real trial conversation; hosts
  // without a chat surface (facet shell) keep the anonymous demo link.
  const sandboxHref = trialHref ?? `${DEMO}/chat?domain=${encodeURIComponent(d.id)}&prompt=${encodeURIComponent(demo.prompt ?? "")}`;
  const [copied, setCopied] = useState(false);
  const expected = pick(demo.expected?.zh, demo.expected?.en);
  const sampleBody = demo.sample ? pretty(pick(demo.sample.body, demo.sample.body_en)) : "";
  const source = demo.sample
    ? String(demo.sample.source).includes(demo.sample.as_of)
      ? demo.sample.source
      : `${demo.sample.source} · ${demo.sample.as_of}`
    : "";
  const channelLabel = (c: string) =>
    c === "workspace" ? (zh ? "进入演示工作区" : "Open the demo workspace") : c === "sandbox" ? (trialHref ? (zh ? "进入试用对话" : "Try it in a conversation") : zh ? "免登录沙箱试" : "Try in the sandbox (no login)") : (zh ? "打开产品页" : "Open the product");

  return (
    <section className="border-t border-border pt-6" data-testid="domain-demo-walkthrough">
      <header className="grid gap-5 pb-5 lg:grid-cols-[1.1fr_0.9fr] lg:items-end">
        <div>
          <p className="mb-2 font-mono text-[0.68rem] uppercase tracking-[0.14em] text-primary">{zh ? "现场试 · 跟着走" : "TRY IT · GUIDED DEMO"}</p>
          <h2 className="text-[1.35rem] font-semibold leading-snug tracking-tight">{zh ? "三步看到真实结果" : "Follow three steps, see a real result"}</h2>
        </div>
        {demo.agent ? (
          <div className="flex items-start gap-3">
            <span aria-hidden className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary text-[0.78rem] font-semibold text-primary-foreground">
              {pick(demo.agent.name, demo.agent.name_en).slice(0, 2)}
            </span>
            <div className="min-w-0">
              <p className="font-mono text-[0.66rem] uppercase tracking-[0.12em] text-muted-foreground">{zh ? "谁在帮你" : "Who helps you"}</p>
              <p className="text-[0.95rem] font-semibold">{pick(demo.agent.name, demo.agent.name_en)}</p>
              <p className="mt-0.5 text-[0.86rem] leading-6 text-muted-foreground">{pick(demo.agent.blurb, demo.agent.blurb_en)}</p>
            </div>
          </div>
        ) : null}
      </header>

      {demo.steps?.length ? (
        <ol className="grid gap-5 border-y border-border py-5 md:grid-cols-3">
          {demo.steps.map((s, i) => (
            <li key={s.zh} className="flex flex-col gap-2 text-[0.9rem] leading-6">
              <span className="flex h-[22px] w-[22px] items-center justify-center rounded-full border border-primary font-mono text-[0.68rem] text-primary">{i + 1}</span>
              <span>{pick(s.zh, s.en)}</span>
            </li>
          ))}
        </ol>
      ) : null}

      <div className="grid lg:grid-cols-2">
        <div className="py-6 lg:border-r lg:border-border lg:pr-9">
          <p className="mb-2 font-mono text-[0.66rem] uppercase tracking-[0.12em] text-muted-foreground">{zh ? "发这句话" : "THE REQUEST"}</p>
          <div className="flex items-stretch overflow-hidden rounded-lg border border-border bg-background">
            <code className="min-w-0 flex-1 p-3.5 font-mono text-[0.82rem] leading-6">{pick(demo.prompt, demo.prompt_en)}</code>
            <button
              type="button"
              onClick={() => navigator.clipboard?.writeText(demo.prompt).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => {})}
              className="border-l border-border bg-muted/30 px-3.5 font-mono text-[0.72rem] hover:text-primary"
            >
              {copied ? (zh ? "已复制" : "Copied") : zh ? "复制" : "Copy"}
            </button>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            {/* Main action = the trial conversation (conversational-build-and-trial
                3.4); the channel links below demote to secondary when it exists. */}
            {trialHref && demo.prompt ? (
              <a
                href={trialHref}
                data-testid="domain-trial-cta"
                target={/^https?:/i.test(trialHref) ? "_blank" : undefined}
                rel={/^https?:/i.test(trialHref) ? "noopener noreferrer" : undefined}
                className="inline-flex rounded-lg bg-primary px-4 py-2 text-[0.88rem] font-semibold text-primary-foreground no-underline hover:brightness-105"
              >
                {zh ? "进入试用对话" : "Try it in a conversation"}
              </a>
            ) : null}
            {(demo.channels ?? []).map((c) => (
              <a
                key={c}
                href={c === "sandbox" ? sandboxHref : demo.entry?.url}
                target={c === "sandbox" && trialHref && !/^https?:/i.test(trialHref) ? undefined : "_blank"}
                rel={c === "sandbox" && trialHref && !/^https?:/i.test(trialHref) ? undefined : "noopener noreferrer"}
                className={
                  c === "sandbox" || (trialHref && demo.prompt)
                    ? "inline-flex rounded-lg border border-border px-4 py-2 text-[0.86rem] no-underline hover:border-primary/60"
                    : "inline-flex rounded-lg bg-primary px-4 py-2 text-[0.88rem] font-semibold text-primary-foreground no-underline hover:brightness-105"
                }
              >
                {channelLabel(c)} ↗
              </a>
            ))}
          </div>
          {demo.account ? (
            <p className="mt-4 text-[0.8rem] text-muted-foreground">
              {zh ? "演示账号" : "Demo account"}: <code className="font-mono text-foreground">{demo.account.email}</code> · <code className="font-mono text-foreground">{demo.account.password}</code>
            </p>
          ) : null}
          {demo.cold_start ? (
            <p className="mt-2 text-[0.8rem] leading-6 text-muted-foreground">
              {zh ? "如果慢" : "If it takes a while"}: {zh ? "首次进入约" : "first visit about"} {Math.round((demo.cold_start.typical_sec ?? 120) / 60)} {zh ? "分钟" : "min"}. {pick(demo.cold_start.message_zh, demo.cold_start.message_en)}
            </p>
          ) : null}
        </div>

        <div className="flex flex-col py-6 lg:pl-9">
          <p className="mb-2 font-mono text-[0.66rem] uppercase tracking-[0.12em] text-muted-foreground">{zh ? "你应该看到" : "WHAT YOU SHOULD SEE"}</p>
          {demo.sample ? (
            <div>
              <p className="mb-2 text-[0.9rem] font-semibold">{pick(demo.sample.title, demo.sample.title_en)}</p>
              <pre className="max-h-64 overflow-auto rounded-lg border border-border bg-background p-3.5 font-mono text-[0.73rem] leading-6 whitespace-pre-wrap break-words">{sampleBody}</pre>
              <p className="mt-2 font-mono text-[0.66rem] text-muted-foreground">
                {zh ? "来源" : "Source"}: {source}
                {shot ? <> · <a href={shot} target="_blank" rel="noopener noreferrer" className="text-primary no-underline">{zh ? "现场截图" : "Screenshot"} ↗</a></> : null}
              </p>
            </div>
          ) : shot && shotScreen ? (
            <figure>
              <img src={shot} alt={pick(shotScreen.alt, shotScreen.alt_en)} loading="lazy" className="w-full rounded-lg border border-border" />
              <figcaption className="mt-2 font-mono text-[0.66rem] text-muted-foreground">{zh ? "截图于" : "Captured"} {shotScreen.captured_at} · {pick(shotScreen.alt, shotScreen.alt_en)}</figcaption>
            </figure>
          ) : expected ? (
            <p className="text-[0.86rem] leading-6 text-muted-foreground">{expected}</p>
          ) : null}
        </div>
      </div>

      <footer className="flex flex-wrap items-baseline gap-x-5 gap-y-2 border-t border-border pt-4">
        <p className="font-mono text-[0.66rem] uppercase tracking-[0.12em] text-muted-foreground">{zh ? "下一步" : "NEXT"}</p>
        <p className="text-[0.88rem]">
          {d.backing?.packs?.length ? (
            <>
              {zh ? "可装套装：" : "Installable bundle: "}
              <strong>{d.backing.packs.join(" · ")}</strong> · <a href={MARKET} target="_blank" rel="noopener noreferrer" className="text-primary no-underline">{zh ? "去谦面市场找套装" : "Find the bundle in the Facet market"} ↗</a>
            </>
          ) : demo.entry ? (
            <a href={demo.entry.url} target="_blank" rel="noopener noreferrer" className="text-primary no-underline">{channelLabel(demo.channels?.[0] ?? "product")} ↗</a>
          ) : null}
        </p>
      </footer>
    </section>
  );
}

export function DomainSolutionView({
  d,
  zh,
  onBack,
  related = [],
  trialHref,
  capabilities = [],
}: {
  d: Domain;
  zh: boolean;
  capabilities?: CapabilityDomain[];
  onBack?: () => void;
  related?: Related[];
  /** A real in-domain trial conversation for this domain (hosts with chat). */
  trialHref?: string;
}) {
  const pick = (z?: string, e?: string) => (zh ? z ?? "" : e || z || "");
  const dossier = d.dossier ?? null;
  const status = d.status ?? { kind: "internal", last_verified: null, time_to_try_sec: null };
  const isAvailable = status.kind === "available";
  const canLink = isAvailable && (d.access === "public" || d.access === "login");
  const statusLabel = isAvailable ? (zh ? "可用" : "Available") : status.kind === "stale" ? (zh ? "待复测" : "Needs re-check") : (zh ? "内部" : "Internal");
  const agent = d.demo?.agent;
  const sample = d.demo?.sample;
  const heroOutput = sample
    ? pretty(pick(sample.body, sample.body_en))
    : pick(d.demo?.expected?.zh, d.demo?.expected?.en) || pick(dossier?.outcomes?.[0]?.zh, dossier?.outcomes?.[0]?.en);
  const heroSource = sample
    ? String(sample.source).includes(sample.as_of)
      ? sample.source
      : `${sample.source} · ${sample.as_of}`
    : pick(d.lineLabel, d.lineLabel_en);
  const scrollDemo = () => document.getElementById("domain-demo")?.scrollIntoView({ behavior: "smooth", block: "start" });
  const included = dossier?.included;
  // Three orthogonal axes (decouple-capability-solution-faces): the door comes
  // from `faces`; `uses` are the capability domains this solution is built on;
  // `distinct`/`solves` are the two prose fields that must not be a template.
  const faces = d.faces ?? [];
  const distinct = d.distinct ? pick(d.distinct.zh, d.distinct.en) : "";
  const solves = d.solves ?? [];
  const capById = new Map(capabilities.map((c) => [c.id, c]));
  const usedCaps = (d.uses ?? []).map((id) => capById.get(id)).filter((c): c is NonNullable<typeof c> => Boolean(c));
  const faq = dossier?.faq ?? [];
  const ex = dossier?.example_exchange;

  return (
    <article className="mx-auto max-w-6xl pb-16" data-testid="domain-solution-view" data-domain={d.id}>
      <p className="mb-6 font-mono text-[0.78rem] text-muted-foreground">
        {onBack ? (
          <button type="button" onClick={onBack} className="text-primary no-underline">{zh ? "← 全部领域方案" : "← All domain solutions"}</button>
        ) : null}
        {" · "}{pick(d.lineLabel, d.lineLabel_en)}
      </p>

      <section className="grid items-center gap-8 border-b border-border pb-10 lg:grid-cols-[1.16fr_0.84fr] lg:gap-12">
        <div>
          <h1 className="text-[2.2rem] font-semibold leading-[1.12] tracking-[-0.03em] lg:text-[2.6rem]">{pick(d.label, d.label_en)}</h1>
          <p className="mt-3 max-w-[46ch] text-[1.06rem] leading-7 text-muted-foreground">{pick(d.tagline, d.tagline_en)}</p>
          <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[0.74rem] text-muted-foreground">
            <span className={`rounded-full border px-2.5 py-1 ${isAvailable ? "border-primary text-primary" : "border-border"}`}>{statusLabel}</span>
            <span>{zh ? "上次实测" : "Last verified"}: {status.last_verified || (zh ? "尚未实测" : "not yet verified")}</span>
            {status.time_to_try_sec ? <span>{zh ? "首次准备" : "First warm-up"}: ~{Math.max(1, Math.round(status.time_to_try_sec / 60))} {zh ? "分钟" : "min"}</span> : null}
          </div>
          <div className="mt-6 flex flex-wrap gap-2.5">
            {canLink ? <a href={d.entry.url} target="_blank" rel="noopener noreferrer" className="inline-flex rounded-lg bg-primary px-5 py-2.5 text-[0.92rem] font-semibold text-primary-foreground no-underline">{zh ? "打开" : "Open"} ↗</a> : null}
            {d.demo ? <button type="button" onClick={scrollDemo} className="inline-flex rounded-lg border border-border px-4 py-2.5 text-[0.9rem] hover:border-primary/60">{zh ? "现场试" : "Try it"} ↓</button> : null}
          </div>
        </div>

        <aside className={`overflow-hidden rounded-xl border bg-background ${isAvailable ? "border-primary/40" : "border-border"}`} data-kind={status.kind}>
          <div className="flex items-center gap-2.5 border-b border-border bg-muted/30 px-4 py-2.5 font-mono text-[0.74rem] text-muted-foreground">
            <span className={`h-1.5 w-1.5 rounded-full ${isAvailable ? "bg-primary" : "bg-border"}`} aria-hidden />
            <span className="font-semibold text-foreground">{agent ? pick(agent.name, agent.name_en) : pick(d.label, d.label_en)}</span>
            <span className={`ml-auto text-[0.68rem] tracking-[0.08em] ${isAvailable ? "text-primary" : "text-muted-foreground"}`}>{statusLabel}</span>
          </div>
          {d.demo?.prompt ? (
            <div className="border-b border-border px-4 py-3.5">
              <span className="mb-1.5 block font-mono text-[0.66rem] uppercase tracking-[0.12em] text-muted-foreground">{zh ? "发这句话" : "SEND THIS"}</span>
              <code className="block text-[0.82rem] leading-6">{pick(d.demo.prompt, d.demo.prompt_en)}</code>
            </div>
          ) : null}
          <div className="border-b border-border px-4 py-3.5">
            <span className="mb-1.5 block font-mono text-[0.66rem] uppercase tracking-[0.12em] text-muted-foreground">{sample ? (zh ? "一次真实运行" : "A REAL RUN") : zh ? "能力摘要" : "CAPABILITY SUMMARY"}</span>
            <p className="line-clamp-5 whitespace-pre-line text-[0.84rem] leading-6">{heroOutput}</p>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 font-mono text-[0.66rem] text-muted-foreground">
            <span className="max-w-[78%] truncate">{heroSource}</span>
            {d.demo ? <button type="button" onClick={scrollDemo} className="text-primary">{zh ? "看完整走法" : "See the walkthrough"} →</button> : null}
          </div>
        </aside>
      </section>

      {dossier?.problem ? <p className="mt-8 max-w-[68ch] text-[1.08rem] leading-8">{pick(dossier.problem, dossier.problem_en)}</p> : null}

      <div className="mt-8 grid gap-x-12 gap-y-9 lg:grid-cols-12">
        {dossier?.audience ? (
          <Block title={zh ? "适合谁" : "Who it is for"} className="lg:col-span-5">
            <p className="mb-1.5 font-mono text-[0.68rem] uppercase tracking-[0.1em] text-muted-foreground">{zh ? "适合" : "A GOOD FIT"}</p>
            <ul className="list-disc pl-5 text-[0.92rem] leading-7 text-muted-foreground">
              {dossier.audience.fit.map((x) => <li key={x.zh}>{pick(x.zh, x.en)}</li>)}
            </ul>
            <p className="mb-1.5 mt-4 font-mono text-[0.68rem] uppercase tracking-[0.1em] text-muted-foreground">{zh ? "不适合" : "NOT FOR"}</p>
            <ul className="list-disc pl-5 text-[0.92rem] leading-7 text-muted-foreground">
              {dossier.audience.not_fit.map((x) => <li key={x.zh}>{pick(x.zh, x.en)}</li>)}
            </ul>
          </Block>
        ) : null}

        {dossier?.outcomes?.length ? (
          <Block title={zh ? "你会得到什么" : "What you get"} className="lg:col-span-7">
            <ul>
              {dossier.outcomes.map((o, i) => (
                <li key={o.zh} className="relative border-t border-border py-3 pl-10 leading-7 first:border-t-0 first:pt-0">
                  <span className="absolute left-0 top-3 font-mono text-[0.7rem] text-primary first:top-0">{String(i + 1).padStart(2, "0")}</span>
                  {pick(o.zh, o.en)}
                </li>
              ))}
            </ul>
          </Block>
        ) : null}

        {dossier?.how_it_works?.length ? (
          <Block title={zh ? "怎么做到" : "How it works"} className="lg:col-span-7">
            <ol>
              {dossier.how_it_works.map((s, i) => (
                <li key={s.zh} className="flex items-baseline gap-3.5 border-t border-border py-3 leading-7 first:border-t-0 first:pt-0">
                  <span className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full border border-primary font-mono text-[0.68rem] text-primary">{i + 1}</span>
                  <span>{pick(s.zh, s.en)}</span>
                </li>
              ))}
            </ol>
          </Block>
        ) : null}

        <Block title={zh ? "包含什么" : "What is included"} className="lg:col-span-5">
          <div className="space-y-2 text-[0.88rem] leading-7 text-muted-foreground">
            {included?.packs?.length ? <p><b className="block font-mono text-[0.66rem] font-normal uppercase tracking-[0.1em]">{zh ? "套装" : "PACKS"}</b>{included.packs.join(" · ")}</p> : null}
            {included?.skills?.length ? <p><b className="block font-mono text-[0.66rem] font-normal uppercase tracking-[0.1em]">{zh ? "技能" : "SKILLS"}</b>{included.skills.join(" · ")}</p> : null}
            {included?.mcp?.length ? <p><b className="block font-mono text-[0.66rem] font-normal uppercase tracking-[0.1em]">MCP</b>{included.mcp.join(" · ")}</p> : null}
            {included?.tools ? <p><b className="block font-mono text-[0.66rem] font-normal uppercase tracking-[0.1em]">{zh ? "工具" : "TOOLS"}</b>{included.tools}</p> : null}
          </div>
        </Block>
      </div>

      <div id="domain-demo" className="scroll-mt-20">
        {d.demo ? <DemoBand d={d} zh={zh} trialHref={trialHref} /> : (
          <section className="border-t border-border pt-6 text-[0.9rem] text-muted-foreground">
            {zh ? "这个领域暂不提供公开 demo——需要登录或属于内部能力；下面的介绍与入口仍然如实。" : "No public demo for this domain yet — it needs sign-in or is internal. The details here are still the honest entry."}
          </section>
        )}
      </div>

      <div className="mt-10 grid gap-x-12 gap-y-9 lg:grid-cols-12">
        {dossier?.boundaries?.length ? (
          <Block title={zh ? "边界与不做" : "Boundaries"} className="lg:col-span-5">
            <ul className="list-disc pl-5 text-[0.9rem] leading-7 text-muted-foreground">
              {dossier.boundaries.map((b) => <li key={b.zh}>{pick(b.zh, b.en)}</li>)}
            </ul>
          </Block>
        ) : null}

        {faq.length ? (
          <Block title={zh ? "常见问题" : "FAQ"} className="lg:col-span-7">
            <div>
              {faq.map((f, i) => (
                <details key={f.q_zh} className={`border-t border-border py-3 ${i === 0 ? "border-t-0 pt-0" : ""}`}>
                  <summary className="cursor-pointer text-[0.94rem] font-semibold">{pick(f.q_zh, f.q_en)}</summary>
                  <p className="mt-2 text-[0.92rem] leading-7 text-muted-foreground">{pick(f.a_zh, f.a_en)}</p>
                </details>
              ))}
            </div>
          </Block>
        ) : null}

        {ex?.turns?.length ? (
          <Block title={zh ? "一次真实运行" : "One real run"} className="lg:col-span-7">
            <div className="flex flex-col gap-2.5">
              {ex.turns.map((t) => (
                <div key={t.zh} className={`max-w-[92%] rounded-xl border p-3 ${t.role === "user" ? "self-end border-border bg-muted/30" : "border-border bg-muted/20"}`}>
                  <span className="font-mono text-[0.66rem] tracking-[0.06em] text-muted-foreground">{t.role === "user" ? (zh ? "用户" : "User") : "Agent"}</span>
                  <p className="mt-1 text-[0.92rem] leading-7">{pick(t.zh, t.en)}</p>
                </div>
              ))}
            </div>
            <p className="mt-2.5 font-mono text-[0.68rem] text-muted-foreground">{zh ? "来源" : "Source"}: {ex.source} · {ex.as_of}</p>
          </Block>
        ) : null}

        <Block title={zh ? "入口" : "Entry"} className="lg:col-span-5">
          {faces.length ? (
            <ul className="space-y-2">
              {faces.map((f) => (
                <li key={f.url} className="flex flex-wrap items-baseline gap-2.5">
                  <span className="font-mono text-[0.68rem] uppercase tracking-[0.1em] text-muted-foreground">{f.kind}</span>
                  <a href={f.url} target="_blank" rel="noopener noreferrer" className="text-[0.9rem] text-primary no-underline hover:underline">{f.url.replace(/^https?:\/\//, "")} ↗</a>
                  {f.verified_at ? <span className="font-mono text-[0.66rem] text-muted-foreground">{zh ? "上次实测" : "verified"}: {f.verified_at}</span> : null}
                </li>
              ))}
            </ul>
          ) : canLink ? (
            <a href={d.entry.url} target="_blank" rel="noopener noreferrer" className="inline-flex rounded-lg border border-primary px-4 py-2.5 text-[0.9rem] text-primary no-underline hover:bg-primary/5">{pick(d.entry.name, d.entry.name_en)} ↗</a>
          ) : d.access === "tool" ? (
            <p className="text-[0.9rem] leading-7 text-muted-foreground">{zh ? "这是给 agent 调用的工具面；上面那句请求是最快的验证。" : "This is an agent-callable tool face; the one-line request above is the fastest check."}</p>
          ) : (
            <p className="text-[0.9rem] leading-7 text-muted-foreground">{zh ? "内部试用，暂不提供对外入口。" : "Internal trial — no public entry is offered yet."}</p>
          )}
        </Block>

        {distinct ? (
          <Block title={zh ? "不同之处" : "What is different"} className="lg:col-span-12">
            <p className="text-[0.95rem] leading-7">{distinct}</p>
          </Block>
        ) : null}

        {solves.length ? (
          <Block title={zh ? "它解决什么" : "What it solves"} className="lg:col-span-12">
            <ol className="space-y-4">
              {solves.map((s2) => (
                <li key={s2.problem_zh}>
                  <p className="font-semibold leading-7">{pick(s2.problem_zh, s2.problem_en)}</p>
                  <p className="mt-1 text-[0.9rem] leading-7 text-muted-foreground">
                    <b className="mr-2 font-mono text-[0.66rem] font-normal uppercase tracking-[0.1em]">{zh ? "证据" : "EVIDENCE"}</b>
                    {pick(s2.evidence_zh, s2.evidence_en)}
                  </p>
                </li>
              ))}
            </ol>
          </Block>
        ) : null}

        {usedCaps.length ? (
          <Block title={zh ? "用到的能力域" : "Capability domains it uses"} className="lg:col-span-12">
            <ul className="space-y-1.5">
              {usedCaps.map((c) => (
                <li key={c.id} className="text-[0.92rem] leading-7">
                  <b className="mr-2">{pick(c.label, c.label_en)}</b>
                  <span className="text-muted-foreground">{pick(c.tagline, c.tagline_en)}</span>
                </li>
              ))}
            </ul>
          </Block>
        ) : null}

        {related.length ? (
          <Block title={zh ? "相关领域" : "Related domains"} className="lg:col-span-12">
            <p className="flex flex-wrap gap-x-5 gap-y-2 font-mono text-[0.82rem]">
              {related.map((r) => <a key={r.href} href={r.href} className="text-primary no-underline">{r.label}</a>)}
            </p>
          </Block>
        ) : null}
      </div>
    </article>
  );
}
