// DomainSolutionView — the shared domain-solution detail body for 壹座 and 千面.
// Same reading order as the official site's /domains/<id>: a live-run console
// hero, an asymmetric 12-column core, then the try-it walkthrough band.
// Pages own data loading, routing and the back link; this file owns the shape.
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { packLabels, cardEvidenceState, packHref, domainTrialPrompt, readVerdict, verdictView, employerAnchorKind, capabilityUsesRows, abilityRows, employerReadingStale, type Domain, type DomainCapability, type Surface } from "../../lib/domainsRender";
import { localizeAbilityDescription, localizeAbilityLabel, localizeDomainLabel, localizeLineLabel, localizePackLabel } from "../../lib/localizedContent";
import { abilityFormGroups, type AbilityFormKind } from "../../lib/ability-forms";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SolutionOpsSection, type SolutionOpsPayload } from "./SolutionOpsSection";
import { AlertDeliveryLogSection, type AlertDeliveryLogPayload } from "./AlertDeliveryLogSection";
import { SolutionLayers } from "./SolutionLayers";

const DEMO = "https://demo.finddatatech.cloud";
const SHOT_VERSION = "20261130";

type Related = { label: string; href: string };

// Face kinds resolved as dynamic keys `domainsPage.face.<kind>`; unknown kinds
// fall back to the raw kind string, matching the previous behaviour.
const FACE_KINDS = new Set([
  "site",
  "web",
  "console",
  "workspace",
  "board",
  "mcp",
  "gateway_mcp",
  "cli",
  "embed",
  "facet_pack",
  "product",
  "in_platform",
]);

// `faces[].kind` 有两套词表并存：旧载荷写 `workspace`，三面统一后的新载荷写
// `console`（官网 `FACE_LABEL` 的词）。两者指的是同一个入口——「在壹座里打开
// 这个领域去试跑」——只是名字不同。只认其中一个，会让 serious-text /
// investment-research / erp 三个域的「去壹座试跑」按钮静默消失。
const WORKSPACE_FACE_KINDS = new Set(["workspace", "console"]);

function workspaceFaceUrl(faces: { kind: string; url?: string }[] | undefined) {
  return (faces ?? []).find((f) => WORKSPACE_FACE_KINDS.has(f.kind) && f.url)?.url;
}

// 2.2 (onboard-commitment-market-solution): green is reserved for a *current*
// pass. A stale pass, a fail, or an undecidable verdict must never read green.
const VERDICT_TONE: Record<"pass" | "stale" | "fail" | "undecidable", string> = {
  pass: "border-primary text-primary",
  stale: "border-warning/60 text-warning",
  fail: "border-destructive/60 text-destructive",
  undecidable: "border-border text-muted-foreground",
};

type LangText = { zh?: string; en?: string };
type SolveStep = { step: LangText; evidence?: LangText };
type SolutionDossier = {
  distinct?: string | LangText;
  solves?: {
    step?: LangText;
    evidence?: LangText;
    problem_zh?: string;
    problem_en?: string;
    evidence_zh?: string;
    evidence_en?: string;
  }[];
  // 2.4: opt-in marker. The six boundary lines live in locale bundles, so only
  // a dossier that declares `boundary` grows this block; all others stay as-is.
  boundary?: boolean;
};

// `dossier` 里这两轴有**两种历史形状**并存：账本用 `distinct`(字符串) +
// `distinct_en` 与 `solves[].step/evidence`；三面统一后的载荷沿用官网扁平形
// `distinct{zh,en}` 与 `solves[]{problem_zh,problem_en,evidence_zh,evidence_en}`。
// 只认一种的后果分别是：`distinct?.trim is not a function` 直接抛错（详情页白屏），
// 或 15 个域的「三步解法」被 filter 掉、静默消失。
function readSolutionAxes(dossier: SolutionDossier | null | undefined, zh: boolean): { distinct: string; solves: SolveStep[] } {
  const pickText = (z?: string, e?: string) => (zh ? z ?? "" : e || z || "");
  const raw = dossier?.distinct;
  let distinct = "";
  if (typeof raw === "string") distinct = raw.trim() ? raw : "";
  else if (raw && (raw.zh || raw.en)) distinct = pickText(raw.zh, raw.en);

  const solves: SolveStep[] = [];
  for (const s of dossier?.solves ?? []) {
    if (!s) continue;
    if (s.step && (s.step.zh || s.step.en)) {
      solves.push({ step: s.step, evidence: s.evidence });
    } else if (s.problem_zh || s.problem_en) {
      solves.push({
        step: { zh: s.problem_zh, en: s.problem_en },
        evidence: s.evidence_zh || s.evidence_en ? { zh: s.evidence_zh, en: s.evidence_en } : undefined,
      });
    }
  }
  return { distinct, solves };
}

const pretty = (v: unknown) => {
  const t = String(v ?? "");
  try {
    return JSON.stringify(JSON.parse(t), null, 2);
  } catch {
    return t;
  }
};

function Block({ title, className = "", id, children }: { title: string; className?: string; id?: string; children: ReactNode }) {
  return (
    <section id={id} className={`scroll-mt-24 border-t border-border pt-5 ${className}`}>
      <h2 className="mb-4 text-[1.02rem] font-semibold tracking-tight text-foreground">{title}</h2>
      {children}
    </section>
  );
}

// 2.3 (onboard-commitment-market-solution): employer attestation. The live
// read belongs to the commitment probe (3.1); until it is wired this block
// states the reading discipline and refuses brand-name anchors. It never
// prints a result it does not have.
function EmployerAttestationBlock({ zh, employer }: { zh: boolean; employer?: NonNullable<Domain["dossier"]>["employer"] }) {
  const [anchor, setAnchor] = useState("");
  const kind = anchor.trim() ? employerAnchorKind(anchor) : null;
  const rejected = kind === "rejected";
  const read = employer;
  const readStale = employerReadingStale(read?.as_of);
  const limitations = zh
    ? ["检索基于标题匹配，不是全量语义检索", "语料是存量快照，增量爬取已暂停，覆盖窗口有已知缺口", "文书隐名导致假阴性；零命中不能反过来证明「没有争议」"]
    : ["Search is title-matched, not semantic over the full corpus", "The corpus is a frozen snapshot; incremental crawling is paused", "Anonymised rulings cause false negatives; a miss never proves there is no dispute"];
  const states = zh
    ? [["命中", "列出条目与条数"], ["零命中", "检索成功、无命中"], ["通道不可用", "通道不可用：<失败分类>"]]
    : [["Hit", "List the entries and their count"], ["No hit", "Search succeeded, no hits"], ["Channel unavailable", "Channel unavailable: <failure class>"]];
  const wages = zh
    ? [["urban_unit", "城镇单位就业人员平均工资"], ["urban_on_post", "在岗职工平均工资"]]
    : [["urban_unit", "Urban unit employees"], ["urban_on_post", "On-post staff"]];
  return (
    <Block title={zh ? "雇主核验" : "Employer attestation"} className="lg:col-span-7">
      <div data-testid="domain-employer" className="flex flex-col gap-3 text-[0.9rem] leading-7">
        <div>
          <span className="mb-1.5 block font-mono text-[0.66rem] uppercase tracking-[0.1em] text-muted-foreground">{zh ? "主体锚：统一社会信用代码或企业法律全称" : "Anchor: unified social credit code or legal entity name"}</span>
          <div className="flex flex-wrap gap-2">
            <Input unstyled
              data-testid="employer-anchor"
              value={anchor}
              onChange={(e) => setAnchor(e.target.value)}
              placeholder={zh ? "例如 91440300708461136T 或 华为技术有限公司" : "e.g. 91440300708461136T or a full legal name"}
              className="min-w-0 flex-1 rounded-lg border border-border bg-background px-3 py-2 text-[0.86rem]"
            />
            <Button variant="bare" type="button" className="rounded-lg border border-border px-4 py-2 text-[0.86rem] hover:border-primary/60">{zh ? "核验" : "Verify"}</Button>
          </div>
          {rejected ? (
            <p data-testid="employer-anchor-rejected" className="mt-1.5 text-[0.82rem] text-destructive">{zh ? "不接受品牌名：请改用统一社会信用代码或企业法律全称" : "Brand names are not accepted: use a credit code or a full legal name"}</p>
          ) : kind ? (
            <p className="mt-1.5 text-[0.82rem] text-muted-foreground">{zh ? "入口已通过格式检查；工具面待复测，本块不代替核验结论。" : "Anchor accepted; the tool surface awaits a re-run. This block does not stand in for a verdict."}</p>
          ) : null}
        </div>
        {read ? (
          <div data-testid="employer-reading" className="rounded-md border border-border bg-muted/30 px-3 py-2 text-[0.82rem] leading-6">
            <p className="font-mono text-[0.66rem] uppercase tracking-[0.1em] text-muted-foreground">
              {zh ? "最近读数" : "Latest reading"} · {read.as_of}
              {readStale ? (zh ? " · 待复测（>30 天）" : " · needs re-check (>30 days)") : ""}
            </p>
            <p className="mt-1 text-muted-foreground">{read.source}</p>
            <p className="mt-1">
              {read.disputes ? <span className="mr-3">{zh ? "劳动争议" : "Labour disputes"} · <b className="text-foreground">{read.disputes.hit}</b> {zh ? "命中" : "hits"} / <b className="text-foreground">{read.disputes.zero}</b> {zh ? "零命中（空格反例）" : "zero (spaced counter-example)"}</span> : null}
              {read.wage ? <span className="mr-3">urban_unit <b className="text-foreground">{read.wage.urban_unit ?? (zh ? "未测" : "not measured")}</b></span> : null}
              {read.wage ? <span>urban_on_post <b className="text-foreground">{read.wage.urban_on_post ?? (zh ? "未测" : "not measured")}</b></span> : null}
            </p>
            {read.channel_state === "unavailable" ? <p className="mt-1 text-warning">{zh ? "通道不可用" : "Channel unavailable"}{zh ? "：" : ": "}{read.unavailable_reason || "—"}</p> : null}
          </div>
        ) : null}
        <ul data-testid="employer-states" className="list-disc pl-5 text-muted-foreground">
          {states.map(([k, v]) => <li key={k}><span className="font-mono text-[0.72rem] uppercase tracking-[0.08em] text-foreground">{k}</span> · {v}</li>)}
        </ul>
        <ul data-testid="employer-limits" className="list-disc pl-5 text-muted-foreground">
          {limitations.map((l) => <li key={l}>{l}</li>)}
        </ul>
        <div data-testid="employer-wage" className="grid gap-1">
          <span className="font-mono text-[0.66rem] uppercase tracking-[0.1em] text-muted-foreground">{zh ? "薪资两口径分列，不合并" : "Two salary calibers, never merged"}</span>
          {wages.map(([k, v]) => <p key={k}><code className="font-mono text-[0.76rem]">{k}</code> · {v}</p>)}
        </div>
      </div>
    </Block>
  );
}

function DemoBand({ d, zh, surface = "facet", trialHref }: { d: Domain; zh: boolean; surface?: Surface; trialHref?: string }) {
  const { t } = useTranslation();
  const demo = d.demo!;
  const pick = (z?: string, e?: string) => (zh ? z ?? "" : e || z || "");
  const screens = demo.screens ?? [];
  const shotScreen = screens[0];
  const shot = shotScreen?.src ? `${shotScreen.src}?v=${SHOT_VERSION}` : "";
  const sandboxHref = `${DEMO}/chat?domain=${encodeURIComponent(d.id)}&prompt=${encodeURIComponent(domainTrialPrompt(demo, zh ? "zh" : "en"))}`;
  const prompt = domainTrialPrompt(demo, zh ? "zh" : "en");
  const [copied, setCopied] = useState(false);
  const expected = pick(demo.expected?.zh, demo.expected?.en);
  const sampleBody = demo.sample ? pretty(pick(demo.sample.body, demo.sample.body_en)) : "";
  const source = demo.sample
    ? String(demo.sample.source).includes(demo.sample.as_of)
      ? demo.sample.source
      : `${demo.sample.source} · ${demo.sample.as_of}`
    : "";
  const expectedSource = demo.expected?.source
    ? String(demo.expected.source).includes(demo.expected.as_of ?? "")
      ? demo.expected.source
      : `${demo.expected.source} · ${demo.expected.as_of ?? ""}`
    : "";
  const channelLabel = (c: string) =>
    t(`domainsPage.detail.demo.channel.${c === "workspace" ? "workspace" : c === "sandbox" ? "sandbox" : "product"}`);

  return (
    <section className="border-t border-border pt-6" data-testid="domain-demo-walkthrough">
      <header className="grid gap-5 pb-5 lg:grid-cols-[1.1fr_0.9fr] lg:items-end">
        <div>
          <p className="mb-2 font-mono text-[0.68rem] uppercase tracking-[0.14em] text-primary">{t("domainsPage.detail.demo.eyebrow")}</p>
          <h2 className="text-[1.35rem] font-semibold leading-snug tracking-tight">{t("domainsPage.detail.demo.title")}</h2>
        </div>
        {demo.agent ? (
          <div className="flex items-start gap-3">
            <span aria-hidden className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary text-[0.78rem] font-semibold text-primary-foreground">
              {pick(demo.agent.name, demo.agent.name_en).slice(0, 2)}
            </span>
            <div className="min-w-0">
              <p className="font-mono text-[0.66rem] uppercase tracking-[0.12em] text-muted-foreground">{t("domainsPage.detail.demo.whoHelps")}</p>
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
          <p className="mb-2 font-mono text-[0.66rem] uppercase tracking-[0.12em] text-muted-foreground">{t("domainsPage.detail.demo.request")}</p>
          <div className="flex items-stretch overflow-hidden rounded-lg border border-border bg-background">
            <code className="min-w-0 flex-1 p-3.5 font-mono text-[0.82rem] leading-6">{prompt}</code>
            <Button variant="bare"
              type="button"
              onClick={() => navigator.clipboard?.writeText(prompt).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => {})}
              className="border-l border-border bg-muted/30 px-3.5 font-mono text-[0.72rem] hover:text-primary"
            >
              {copied ? t("domainsPage.detail.demo.copied") : t("domainsPage.detail.demo.copy")}
            </Button>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            {trialHref && demo.prompt ? (
              <a
                href={trialHref}
                data-testid="domain-trial-cta"
                target={/^https?:/.test(trialHref) ? "_blank" : undefined}
                rel={/^https?:/.test(trialHref) ? "noopener noreferrer" : undefined}
                className="inline-flex rounded-lg bg-primary px-4 py-2 text-[0.88rem] font-semibold text-primary-foreground no-underline hover:brightness-105"
              >
                {t("domainsPage.tryInWorkspace")} ↗
              </a>
            ) : null}
            {(demo.channels ?? []).map((c) => (
              <a
                key={c}
                href={c === "sandbox" ? sandboxHref : demo.entry?.url}
                target="_blank"
                rel="noopener noreferrer"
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
          {demo.channel_evidence && Object.keys(demo.channel_evidence).length ? (
            <div className="mt-2 space-y-1">
              {(demo.channels ?? []).map((c) => {
                const ev = demo.channel_evidence?.[c];
                if (!ev) return null;
                return (
                  <p key={c} className="font-mono text-[0.66rem] leading-5 text-muted-foreground">
                    {t("domainsPage.detail.channelEvidence.verified")}: {ev.verified_at} · {t("domainsPage.detail.channelEvidence.evidence")}: {ev.evidence}
                  </p>
                );
              })}
            </div>
          ) : null}
          {demo.account ? (
            <p className="mt-4 text-[0.8rem] text-muted-foreground">
              {t("domainsPage.detail.demo.account")}: <code className="font-mono text-foreground">{demo.account.email}</code> · <code className="font-mono text-foreground">{demo.account.password}</code>
            </p>
          ) : null}
          {demo.cold_start ? (
            <p className="mt-2 text-[0.8rem] leading-6 text-muted-foreground">
              {t("domainsPage.detail.demo.ifSlow")}: {demo.cold_start.typical_sec! > 0 ? <>{t("domainsPage.detail.demo.firstVisit")} {Math.round(demo.cold_start.typical_sec / 60)} {t("domainsPage.detail.demo.minute")}.</> : null}{pick(demo.cold_start.message_zh, demo.cold_start.message_en)}
            </p>
          ) : null}
        </div>

        <div className="flex flex-col py-6 lg:pl-9">
          <p className="mb-2 font-mono text-[0.66rem] uppercase tracking-[0.12em] text-muted-foreground">{t("domainsPage.detail.demo.shouldSee")}</p>
          {demo.media?.type === "video" ? (
            <figure className="mb-4">
              <video controls preload="metadata" poster={demo.media.poster ? `${demo.media.poster}?v=${SHOT_VERSION}` : undefined} className="w-full rounded-lg border border-border">
                <source src={`${demo.media.src}?v=${SHOT_VERSION}`} />
              </video>
              {demo.media.caption_zh ? (
                <figcaption className="mt-2 font-mono text-[0.66rem] text-muted-foreground">{pick(demo.media.caption_zh, demo.media.caption_en)}</figcaption>
              ) : null}
            </figure>
          ) : demo.media?.type === "image" ? (
            <figure className="mb-4">
              <img src={`${demo.media.src}?v=${SHOT_VERSION}`} alt={pick(demo.media.caption_zh, demo.media.caption_en)} loading="lazy" className="w-full rounded-lg border border-border" />
              {demo.media.caption_zh ? (
                <figcaption className="mt-2 font-mono text-[0.66rem] text-muted-foreground">{pick(demo.media.caption_zh, demo.media.caption_en)}</figcaption>
              ) : null}
            </figure>
          ) : null}
          {demo.sample ? (
            <div>
              <p className="mb-2 text-[0.9rem] font-semibold">{pick(demo.sample.title, demo.sample.title_en)}</p>
              <pre className="max-h-64 overflow-auto rounded-lg border border-border bg-background p-3.5 font-mono text-[0.73rem] leading-6 whitespace-pre-wrap break-words">{sampleBody}</pre>
              <p className="mt-2 font-mono text-[0.66rem] text-muted-foreground">
                {t("domainsPage.detail.demo.source")}: {source}
                {shot ? <> · <a href={shot} target="_blank" rel="noopener noreferrer" className="text-primary no-underline">{t("domainsPage.detail.demo.screenshot")} ↗</a></> : null}
              </p>
            </div>
          ) : shot && shotScreen ? (
            <figure>
              <img src={shot} alt={pick(shotScreen.alt, shotScreen.alt_en)} loading="lazy" className="w-full rounded-lg border border-border" />
              <figcaption className="mt-2 font-mono text-[0.66rem] text-muted-foreground">{t("domainsPage.detail.demo.captured")} {shotScreen.captured_at} · {pick(shotScreen.alt, shotScreen.alt_en)} · {t("domainsPage.detail.demo.interfaceHint")}</figcaption>
            </figure>
          ) : expected ? (
            <div>
              <p className="text-[0.86rem] leading-6 text-muted-foreground">{expected}</p>
              <p className="mt-2 font-mono text-[0.66rem] text-muted-foreground">
                {t("domainsPage.detail.demo.source")}: {expectedSource} · {t("domainsPage.detail.demo.nonMeasured")}
              </p>
            </div>
          ) : (
            <p data-testid="domain-empty-expected" className="text-[0.86rem] leading-6 text-muted-foreground">{t("domainsPage.detail.emptyState.expected")}</p>
          )}
        </div>
      </div>

      <footer className="flex flex-wrap items-baseline gap-x-5 gap-y-2 border-t border-border pt-4">
        <p className="font-mono text-[0.66rem] uppercase tracking-[0.12em] text-muted-foreground">{t("domainsPage.detail.demo.next")}</p>
        <p className="text-[0.88rem]">
          {d.backing?.packs?.length || (d.backing?.packBindings?.length ?? 0) ? (
            <>
              {t("domainsPage.detail.demo.installableBundle")}
              <strong>{packLabels(d.backing).join(" · ")}</strong> · <a href={packHref("", surface)} target="_blank" rel="noopener noreferrer" className="text-primary no-underline">{t("domainsPage.detail.demo.findBundle")} ↗</a>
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
  onBack,
  related = [],
  surface = "facet",
  trialHref,
  capabilities = [],
  ops = null,
  installedDashboards = null,
  alertDeliveryLog = null,
}: {
  d: Domain;
  // Callers (壹座 DomainDetailPage / 千面 DomainDetailView) pass the locale flag;
  // the value is re-derived from i18n below, so the prop is accepted for API
  // parity only. The re-merge that dropped it left both callers passing an
  // unknown prop (TS error) — keep it in the type.
  zh?: boolean;
  onBack?: () => void;
  related?: Related[];
  surface?: Surface;
  trialHref?: string;
  capabilities?: DomainCapability[];
  // 方案运行面（toolkit / dashboard / 评估 / 监控）。仅千面详情页取数后传入；
  // 官网与壹座不传时渲染完全不变。
  ops?: SolutionOpsPayload | null;
  installedDashboards?: Set<string> | null;
  // 订阅告警投递回执日志（us-inv-alert-delivery-log）：触发时间、投递时间、
  // 渠道回执状态、失败原因与补投记录。仅已接入
  // /api/investment-research/alerts/delivery-log 的详情页传入；缺省渲染不变。
  alertDeliveryLog?: AlertDeliveryLogPayload | null;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "zh-CN";
  const zh = locale.toLowerCase().startsWith("zh");
  const pick = (z?: string, e?: string) => (zh ? z ?? "" : e || z || "");
  const faceLabel = (kind: string) => (FACE_KINDS.has(kind) ? t(`domainsPage.face.${kind}`) : kind);
  const dossier = d.dossier ?? null;
  const abilities = abilityRows(d.abilities);
  // 能力的实现形式：种类名走静态键（语言闸门可静态核到），点击后进能力解释页。
  const formKindLabel: Record<AbilityFormKind, string> = {
    skill: t("domainsPage.abilityCatalog.forms.skill"),
    toolkit: t("domainsPage.abilityCatalog.forms.toolkit"),
    interface: t("domainsPage.abilityCatalog.forms.interface"),
    action: t("domainsPage.abilityCatalog.forms.action"),
  };
  const abilityExplainHref = (id: string) =>
    surface === "facet" ? `#/abilities/${encodeURIComponent(id)}` : `/abilities/${encodeURIComponent(id)}`;
  const useCount = capabilityUsesRows(d.dossier?.uses ?? d.uses ?? [], capabilities ?? [], zh).length;
  const packCount = packLabels(d.backing).length;
  const skillCount = abilities.reduce((n, a) => n + (a.skills?.length ?? 0), 0);
  const status = d.status ?? { kind: "internal", last_verified: null, time_to_try_sec: null };
  const cls = cardEvidenceState(d);
  const isAvailable = cls === "available";
  const canLink = isAvailable && (d.access === "public" || d.access === "login");
  const statusLabel = isAvailable ? t("facetDomains.access.available") : cls === "stale" ? t("facetDomains.access.stale") : cls === "internal" ? t("facetDomains.access.internal") : cls === "web" ? t("facetDomains.access.web") : cls === "none" ? t("facetDomains.access.none") : cls === "unknown" ? t("facetDomains.access.unknown") : t("facetDomains.access.login");
  const agent = d.demo?.agent;
  const sample = d.demo?.sample;
  const declaredSource = d.demo?.expected?.source
    ? String(d.demo.expected.source).includes(d.demo.expected.as_of ?? "")
      ? d.demo.expected.source
      : `${d.demo.expected.source} · ${d.demo.expected.as_of ?? ""}`
    : "";
  const heroOutput = sample
    ? pretty(pick(sample.body, sample.body_en))
    : pick(d.demo?.expected?.zh, d.demo?.expected?.en) || pick(dossier?.outcomes?.[0]?.zh, dossier?.outcomes?.[0]?.en);
  const heroSource = sample
    ? String(sample.source).includes(sample.as_of)
      ? sample.source
      : `${sample.source} · ${sample.as_of}`
    : declaredSource
      ? `${declaredSource} · ${t("domainsPage.detail.demo.nonMeasured")}` // 无 sample 的文案声明不得看起来像实测返回
      : localizeLineLabel(d, locale);
  const scrollDemo = () => document.getElementById("domain-demo")?.scrollIntoView({ behavior: "smooth", block: "start" });
  const included = dossier?.included;
  const faq = dossier?.faq ?? [];
  const ex = dossier?.example_exchange;
  // 2.2: three-state verdict, derived from the real get_verdict reply embedded
  // in the dossier's example_exchange. Absent → no block (other dossiers unaffected).
  const verdict = readVerdict(ex);
  const vv = verdict ? verdictView(verdict, zh) : null;
  // 2.1 (onboard-commitment-market-solution): both blocks are optional. Older
  // dossiers carry neither, so they must render byte-identically to before —
  // no heading, no empty list, no placeholder.
  const { distinct, solves } = readSolutionAxes(dossier, zh);

  return (
    <article id="domain-overview" className="mx-auto max-w-6xl scroll-mt-24 pb-16" data-testid="domain-solution-view" data-domain={d.id}>
      <p className="mb-6 font-mono text-[0.78rem] text-muted-foreground">
        {onBack ? (
          <Button variant="bare" type="button" onClick={onBack} className="text-primary no-underline">{t("facetDomains.backAll")}</Button>
        ) : null}
        {" · "}{localizeLineLabel(d, locale)}
      </p>

      <section className="grid items-center gap-8 border-b border-border pb-10 lg:grid-cols-[1.16fr_0.84fr] lg:gap-12">
        <div>
          <h1 className="text-[2.2rem] font-semibold leading-[1.12] tracking-[-0.03em] lg:text-[2.6rem]">{localizeDomainLabel(d, locale)}</h1>
          <p className="mt-3 max-w-[46ch] text-[1.06rem] leading-7 text-muted-foreground">{pick(d.tagline, d.tagline_en)}</p>
          <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[0.74rem] text-muted-foreground">
            <span className={`rounded-full border px-2.5 py-1 ${isAvailable ? "border-primary text-primary" : "border-border"}`}>{statusLabel}</span>
            <span>{t("domainsPage.detail.lastVerified")}: {status.last_verified || t("domainsPage.detail.notVerified")}</span>
            {status.time_to_try_sec ? <span>{t("domainsPage.detail.firstWarmup")}: ~{Math.max(1, Math.round(status.time_to_try_sec / 60))} {t("domainsPage.detail.demo.minute")}</span> : null}
          </div>
          <div className="mt-4 flex flex-wrap gap-2" data-testid="domain-stats">
            <a href="#domain-abilities" className="inline-flex items-baseline gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs text-muted-foreground no-underline hover:border-primary/50">
              <b className="font-mono text-[0.95rem] text-primary">{abilities.length}</b><span>{zh ? "Ability" : "Abilities"}</span>
            </a>
            <a href="#domain-abilities" className="inline-flex items-baseline gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs text-muted-foreground no-underline hover:border-primary/50">
              <b className="font-mono text-[0.95rem] text-primary">{useCount}</b><span>{zh ? "能力域" : "Capability domains"}</span>
            </a>
            <a href="#domain-stack" className="inline-flex items-baseline gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs text-muted-foreground no-underline hover:border-primary/50">
              <b className="font-mono text-[0.95rem] text-primary">{packCount}</b><span>Packs</span>
            </a>
            <a href="#domain-abilities" className="inline-flex items-baseline gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs text-muted-foreground no-underline hover:border-primary/50">
              <b className="font-mono text-[0.95rem] text-primary">{skillCount}</b><span>{zh ? "技能" : "Skills"}</span>
            </a>
          </div>
          <div className="mt-6 flex flex-wrap gap-2.5">
            {canLink ? <a href={d.entry.url} target="_blank" rel="noopener noreferrer" className="inline-flex rounded-lg bg-primary px-5 py-2.5 text-[0.92rem] font-semibold text-primary-foreground no-underline">{t("domainsPage.detail.open")} ↗</a> : null}
            {d.demo ? <Button variant="bare" type="button" onClick={scrollDemo} className="inline-flex rounded-lg border border-border px-4 py-2.5 text-[0.9rem] hover:border-primary/60">{t("domainsPage.detail.tryIt")} ↓</Button> : null}
            {workspaceFaceUrl(d.faces) ? (
              <a href={workspaceFaceUrl(d.faces)} target="_blank" rel="noopener noreferrer" className="inline-flex rounded-lg border border-border px-4 py-2.5 text-[0.9rem] hover:border-primary/60">{t("domainsPage.detail.tryInYizuo")} ↗</a>
            ) : null}
            {/* Facet channel entry — always rendered, not gated by canLink/demo/faces.
                spec domain-solution-surface:124 requires it; internal domains otherwise
                have an empty hero CTA with no next action. */}
            <a href={`https://facet.finddatatech.cloud/#/domains/${encodeURIComponent(d.id)}`} target="_blank" rel="noopener noreferrer" className="inline-flex rounded-lg border border-border px-4 py-2.5 text-[0.9rem] hover:border-primary/60">{t("domainsPage.detail.openInFacet")} ↗</a>
          </div>
        </div>

        <aside className={`overflow-hidden rounded-xl border bg-background ${isAvailable ? "border-primary/40" : "border-border"}`} data-kind={status.kind}>
          <div className="flex items-center gap-2.5 border-b border-border bg-muted/30 px-4 py-2.5 font-mono text-[0.74rem] text-muted-foreground">
            <span className={`h-1.5 w-1.5 rounded-full ${isAvailable ? "bg-primary" : "bg-border"}`} aria-hidden />
            <span className="font-semibold text-foreground">{agent ? pick(agent.name, agent.name_en) : localizeDomainLabel(d, locale)}</span>
            <span className={`ml-auto text-[0.68rem] tracking-[0.08em] ${isAvailable ? "text-primary" : "text-muted-foreground"}`}>{statusLabel}</span>
          </div>
          {d.demo?.prompt ? (
            <div className="border-b border-border px-4 py-3.5">
              <span className="mb-1.5 block font-mono text-[0.66rem] uppercase tracking-[0.12em] text-muted-foreground">{t("domainsPage.detail.sendThis")}</span>
              <code className="block text-[0.82rem] leading-6">{pick(d.demo.prompt, d.demo.prompt_en)}</code>
            </div>
          ) : null}
          <div className="border-b border-border px-4 py-3.5">
            <span className="mb-1.5 block font-mono text-[0.66rem] uppercase tracking-[0.12em] text-muted-foreground">{sample ? t("domainsPage.detail.realRunShort") : t("domainsPage.detail.capabilitySummary")}</span>
            <p className="line-clamp-5 whitespace-pre-line text-[0.84rem] leading-6">{heroOutput}</p>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 font-mono text-[0.66rem] text-muted-foreground">
            <span className="max-w-[78%] truncate">{heroSource}</span>
            {d.demo ? <Button variant="bare" type="button" onClick={scrollDemo} className="text-primary">{t("domainsPage.detail.seeWalkthrough")} →</Button> : null}
          </div>
        </aside>
      </section>

      <nav aria-label={zh ? "本页导航" : "On this page"} className="mt-4 flex flex-wrap items-center gap-2 rounded-xl border border-border bg-muted/20 px-3 py-2 font-mono text-[0.74rem]" data-testid="domain-jump-nav">
        <a href="#domain-overview" className="rounded-md px-2 py-1 text-muted-foreground no-underline hover:bg-background hover:text-primary">{zh ? "概览" : "Overview"}</a>
        <a href="#domain-stack" className="rounded-md px-2 py-1 text-muted-foreground no-underline hover:bg-background hover:text-primary">{zh ? "分层架构" : "Architecture"}</a>
        <a href="#domain-abilities" className="rounded-md px-2 py-1 text-muted-foreground no-underline hover:bg-background hover:text-primary">{zh ? "能力域与 Ability" : "Capabilities"}</a>
        <a href="#domain-demo" className="rounded-md px-2 py-1 text-muted-foreground no-underline hover:bg-background hover:text-primary">{zh ? "现场试" : "Try it"}</a>
        <span className="ml-auto text-primary">{abilities.length} Ability · {useCount} {zh ? "能力域" : "domains"}</span>
      </nav>

      {dossier?.problem ? <p className="mt-8 max-w-[68ch] text-[1.08rem] leading-8">{pick(dossier.problem, dossier.problem_en)}</p> : null}

      {distinct ? (
        <section className="mt-8 border-l-2 border-primary pl-5" data-testid="domain-distinct">
          <p className="font-mono text-[0.66rem] uppercase tracking-[0.12em] text-muted-foreground">{t("domainsPage.detail.distinct")}</p>
          <p className="mt-1.5 max-w-[68ch] text-[1.02rem] leading-8">{distinct}</p>
        </section>
      ) : null}

      {dossier?.boundary ? (
        <section className="mt-8 rounded-md border border-border bg-muted/30 p-5" data-testid="domain-boundary-declaration">
          <h2 className="font-mono text-[0.66rem] uppercase tracking-[0.12em] text-muted-foreground">{t("domainsPage.detail.boundary.title")}</h2>
          <ul className="mt-2 list-disc pl-5 text-[0.92rem] leading-7 text-muted-foreground">
            {(["noJobList", "noResumeMatch", "noAts", "noLiability", "noGuaranteedHire", "trialTrio"] as const).map((key) => (
              <li key={key}>{t(`domainsPage.detail.boundary.items.${key}`)}</li>
            ))}
          </ul>
        </section>
      ) : null}

      <SolutionLayers d={d} capabilities={capabilities} zh={zh} locale={locale} />

      <div className="mt-8 grid gap-x-12 gap-y-9 lg:grid-cols-12">
        {dossier?.audience ? (
          <Block title={t("domainsPage.detail.audience.title")} className="lg:col-span-5">
            <p className="mb-1.5 font-mono text-[0.68rem] uppercase tracking-[0.1em] text-muted-foreground">{t("domainsPage.detail.audience.fit")}</p>
            <ul className="list-disc pl-5 text-[0.92rem] leading-7 text-muted-foreground">
              {dossier.audience.fit.map((x) => <li key={x.zh}>{pick(x.zh, x.en)}</li>)}
            </ul>
            <p className="mb-1.5 mt-4 font-mono text-[0.68rem] uppercase tracking-[0.1em] text-muted-foreground">{t("domainsPage.detail.audience.notFit")}</p>
            <ul className="list-disc pl-5 text-[0.92rem] leading-7 text-muted-foreground">
              {dossier.audience.not_fit.map((x) => <li key={x.zh}>{pick(x.zh, x.en)}</li>)}
            </ul>
          </Block>
        ) : null}

        {dossier?.outcomes?.length ? (
          <Block title={t("domainsPage.detail.outcomes.title")} className="lg:col-span-7">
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

        {/* 2.1: `solves` is the same three steps as `how_it_works` plus the evidence
            that proves each one happened (see commitment-market: identical steps,
            solves adds the ledger entries). Rendering both would print two 3-step
            lists side by side, so solves wins when present; dossiers that never
            carried solves have no how_it_works block to regress. */}
        {solves.length ? (
          <Block title={t("domainsPage.detail.solves.title")} className="lg:col-span-7">
            <ol data-testid="domain-solves">
              {solves.map((s, i) => (
                <li key={s.step.zh || s.step.en} className="border-t border-border py-3 first:border-t-0 first:pt-0">
                  <div className="flex items-baseline gap-3.5 leading-7">
                    <span className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full border border-primary font-mono text-[0.68rem] text-primary">{i + 1}</span>
                    <span>{pick(s.step.zh, s.step.en)}</span>
                  </div>
                  {s.evidence && (s.evidence.zh || s.evidence.en) ? (
                    <p className="mt-1.5 pl-[36px] font-mono text-[0.74rem] leading-6 text-muted-foreground">
                      <span className="uppercase tracking-[0.1em]">{t("domainsPage.detail.solves.evidence")}</span> · {pick(s.evidence.zh, s.evidence.en)}
                    </p>
                  ) : null}
                </li>
              ))}
            </ol>
          </Block>
        ) : null}

        {/* 2.2: `uses`（能力域，反向投影与能力卡 used_by 互查）。无使用能力时
            渲染 uses_reason 说明，不留空壳。5.2: 每行链回能力域卡（同一份
            payload 的 `capabilities`，未知 id 仍显形，不静默隐藏）。 */}
        {(dossier?.uses?.length || dossier?.uses_reason) ? (
          <Block title={zh ? "用到哪些能力域" : "Capability domains in use"} className="lg:col-span-5">
            {dossier.uses && dossier.uses.length ? (
              <ul className="space-y-1 text-[0.88rem] leading-7" data-testid="domain-uses">
                {capabilityUsesRows(dossier.uses, capabilities, zh).map((row) => (
                  <li key={row.id} className="flex items-center gap-2">
                    <span className="font-mono text-[0.66rem] text-muted-foreground uppercase tracking-[0.1em]">{row.id}</span>
                    <a href={row.href} target="_blank" rel="noopener noreferrer" className="text-foreground no-underline hover:text-primary hover:underline">{row.label}</a>
                  </li>
                ))}
              </ul>
            ) : dossier.uses_reason ? (
              <p className="text-[0.88rem] leading-7 text-muted-foreground">
                {pick(dossier.uses_reason.zh, dossier.uses_reason.en)}
              </p>
            ) : null}
          </Block>
        ) : null}

        {abilities.length ? (
          <Block id="domain-abilities" title={`${t("domainsPage.detail.abilities.title")} · ${abilities.length}`} className="lg:col-span-7">
            <ul className="space-y-4" data-testid="domain-abilities">
              {abilities.map((a) => (
                <li key={a.id} className="border-t border-border pt-4 first:border-t-0 first:pt-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-foreground">{localizeAbilityLabel(a, locale)}</span>
                    {a.audience ? (
                      <span className="rounded border border-border px-1.5 py-0.5 font-mono text-[0.62rem] uppercase tracking-[0.08em] text-muted-foreground">
                        {a.audience === "self-service" ? t("domainsPage.detail.abilities.selfService") : t("domainsPage.detail.abilities.professional")}
                      </span>
                    ) : null}
                    {a.packId || a.pack ? (
                      <a
                        href={packHref(a.packId ?? "", surface)}
                        target={surface === "app" ? undefined : "_blank"}
                        rel="noopener noreferrer"
                        className="ml-auto font-mono text-[0.68rem] text-primary no-underline hover:underline"
                      >
                        {localizePackLabel(a, locale) || t("domainsPage.detail.abilities.pack")} ↗
                      </a>
                    ) : null}
                  </div>
                  {localizeAbilityDescription(a, locale) ? (
                    <p className="mt-1 text-[0.86rem] leading-6 text-muted-foreground">{localizeAbilityDescription(a, locale)}</p>
                  ) : null}
                  {/* 能力在前、形式收进折叠：技能/工具包是实现形式，不占正文；进解释页看全貌。 */}
                  <div className="mt-2 flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                    {abilityFormGroups(a, locale).length ? (
                      <details className="min-w-0 flex-1" data-testid="domain-ability-forms">
                        <summary className="cursor-pointer text-xs text-muted-foreground">
                          <span className="font-mono text-[0.62rem] uppercase tracking-[0.08em]">{t("domainsPage.abilityCatalog.forms.title")}</span>{" "}
                          {abilityFormGroups(a, locale)
                            .map((g) => `${formKindLabel[g.kind]} ×${g.items.length}`)
                            .join(" · ")}
                        </summary>
                        {abilityFormGroups(a, locale).map((g) => (
                          <div key={g.kind} className="mt-1.5 flex flex-wrap items-center gap-1.5">
                            <span className="font-mono text-[0.62rem] uppercase tracking-[0.08em] text-muted-foreground">{formKindLabel[g.kind]}</span>
                            {g.items.map((item) => (
                              <span key={item} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.68rem] text-muted-foreground">{item}</span>
                            ))}
                          </div>
                        ))}
                      </details>
                    ) : (
                      <span className="text-xs text-muted-foreground">{t("domainsPage.abilityCatalog.forms.none")}</span>
                    )}
                    <a
                      href={abilityExplainHref(a.id)}
                      data-testid="domain-ability-explain"
                      className="inline-flex min-h-11 items-center whitespace-nowrap text-[0.8rem] text-primary no-underline hover:underline md:min-h-0 md:text-xs"
                    >
                      {t("domainsPage.abilityCatalog.explainLink")} →
                    </a>
                  </div>
                </li>
              ))}
            </ul>
          </Block>
        ) : (
          <Block id="domain-abilities" title={`${t("domainsPage.detail.abilities.title")} · 0`} className="lg:col-span-7">
            <p data-testid="domain-empty-abilities" className="m-0 text-[0.88rem] leading-7 text-muted-foreground">
              {zh ? "该方案尚未在统一 Ability 目录中登记独立 Ability；当前通过能力域与入口交付。" : "No standalone Ability has been registered for this solution yet; current delivery runs through the capability domains and entry points."}
            </p>
            <p className="mt-3 font-mono text-[0.76rem]">
              <a href="#/abilities" className="text-primary no-underline">{zh ? "在千面查看全部 Ability" : "Browse all Abilities in FACET"} →</a>
            </p>
          </Block>
        )}

        <Block title={t("domainsPage.detail.included.title")} className="lg:col-span-5">
          <div className="space-y-2 text-[0.88rem] leading-7 text-muted-foreground">
            {included?.packs?.length ? (
              <div>
                <b className="block font-mono text-[0.66rem] font-normal uppercase tracking-[0.1em]">{t("domainsPage.detail.included.packs")}</b>
                <ul className="mt-1 space-y-1">
                  {(d.backing?.packBindings ?? []).length > 0 ? (
                    d.backing!.packBindings!.map((pb) => (
                      <li key={pb.packId} className="flex items-center gap-2">
                        <a href={packHref(pb.packId, surface)} target={surface === "app" ? undefined : "_blank"} rel="noopener noreferrer" className="text-primary no-underline hover:underline">{pb.displayName}</a>
                        <span className="font-mono text-[0.66rem] text-muted-foreground">{pb.requirement === "required" ? t("domainsPage.detail.included.required") : t("domainsPage.detail.included.optional")}</span>
                      </li>
                    ))
                  ) : packLabels(d.backing).map((p) => (
                    <li key={p}><a href={packHref("", surface)} target={surface === "app" ? undefined : "_blank"} rel="noopener noreferrer" className="text-primary no-underline hover:underline">{p}</a></li>
                  ))}
                </ul>
              </div>
            ) : null}
            {included?.skills?.length ? <p><b className="block font-mono text-[0.66rem] font-normal uppercase tracking-[0.1em]">{t("domainsPage.detail.included.skills")}</b>{included.skills.join(" · ")}</p> : null}
            {included?.mcp?.length ? <p><b className="block font-mono text-[0.66rem] font-normal uppercase tracking-[0.1em]">MCP</b>{included.mcp.join(" · ")}</p> : null}
            {included?.tools ? <p><b className="block font-mono text-[0.66rem] font-normal uppercase tracking-[0.1em]">{t("domainsPage.detail.included.tools")}</b>{included.tools}</p> : null}
          </div>
        </Block>

        {(d.faces && d.faces.length > 0) ? (
          <Block title={t("domainsPage.detail.faces.title")} className="lg:col-span-7">
            <div className="flex flex-wrap gap-2">
              {d.faces.map((f: { kind: string; url?: string; verified_at?: string }) => (
                f.url ? (
                  <a
                    key={`${f.kind}:${f.url}`}
                    href={f.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-[0.82rem] no-underline hover:border-primary/50 hover:text-primary"
                  >
                    <span className="font-mono text-[0.66rem] text-muted-foreground">{faceLabel(f.kind)}</span>
                    ↗
                  </a>
                ) : (
                  <span key={`${f.kind}:off`} className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-[0.82rem] text-muted-foreground">
                    {faceLabel(f.kind)}
                  </span>
                )
              ))}
            </div>
          </Block>
        ) : (
          <Block title={t("domainsPage.detail.faces.title")} className="lg:col-span-7">
            <p data-testid="domain-empty-faces" className="text-[0.9rem] leading-7 text-muted-foreground">{t("domainsPage.detail.emptyState.faces", { surface: localizeLineLabel(d, locale) || d.entry.name })}</p>
          </Block>
        )}
      </div>

      <div id="domain-demo" className="scroll-mt-20">
        {d.demo ? <DemoBand d={d} zh={zh} surface={surface} trialHref={trialHref} /> : (
          <section className="border-t border-border pt-6 text-[0.9rem] text-muted-foreground">
            {t("domainsPage.detail.emptyState.demo")}
          </section>
        )}
      </div>

      {ops ? <SolutionOpsSection ops={ops} zh={zh} installedDashboards={installedDashboards} /> : null}

      {alertDeliveryLog ? <AlertDeliveryLogSection log={alertDeliveryLog} zh={zh} /> : null}

      <div className="mt-10 grid gap-x-12 gap-y-9 lg:grid-cols-12">
        {dossier?.boundaries?.length ? (
          <Block title={t("domainsPage.detail.boundaries.title")} className="lg:col-span-5">
            <ul className="list-disc pl-5 text-[0.9rem] leading-7 text-muted-foreground">
              {dossier.boundaries.map((b) => <li key={b.zh}>{pick(b.zh, b.en)}</li>)}
            </ul>
          </Block>
        ) : (
          <Block title={t("domainsPage.detail.boundaries.title")} className="lg:col-span-5">
            <p data-testid="domain-empty-boundaries" className="text-[0.9rem] leading-7 text-muted-foreground">{t("domainsPage.detail.emptyState.boundaries")}</p>
          </Block>
        )}

        {faq.length ? (
          <Block title={t("domainsPage.detail.faq.title")} className="lg:col-span-7">
            <div>
              {faq.map((f, i) => (
                <details key={f.q_zh} className={`border-t border-border py-3 ${i === 0 ? "border-t-0 pt-0" : ""}`}>
                  <summary className="cursor-pointer text-[0.94rem] font-semibold">{pick(f.q_zh, f.q_en)}</summary>
                  <p className="mt-2 text-[0.92rem] leading-7 text-muted-foreground">{pick(f.a_zh, f.a_en)}</p>
                </details>
              ))}
            </div>
          </Block>
        ) : (
          <Block title={t("domainsPage.detail.faq.title")} className="lg:col-span-7">
            <p data-testid="domain-empty-faq" className="text-[0.9rem] leading-7 text-muted-foreground">{t("domainsPage.detail.emptyState.faq")}</p>
          </Block>
        )}

        {verdict && vv ? (
          <Block title={zh ? "裁决状态" : "Verdict"} className="lg:col-span-7">
            <div data-testid="domain-verdict" data-tone={vv.tone} className="flex flex-col gap-2.5">
              <span className={`inline-flex w-fit items-center rounded-full border px-2.5 py-1 font-mono text-[0.72rem] ${VERDICT_TONE[vv.tone]}`}>{vv.label}</span>
              {verdict.stale && verdict.staleReasons.length ? (
                <p className="text-[0.88rem] leading-7 text-muted-foreground">
                  <span className="font-mono text-[0.66rem] uppercase tracking-[0.1em]">{zh ? "陈旧原因" : "Stale reasons"}</span> · {verdict.staleReasons.join(" · ")}
                </p>
              ) : null}
              {verdict.missing.length ? (
                <p className="text-[0.88rem] leading-7 text-muted-foreground">
                  <span className="font-mono text-[0.66rem] uppercase tracking-[0.1em]">{zh ? "缺失" : "Missing"}</span> · {verdict.missing.join(" · ")}
                </p>
              ) : null}
              {verdict.reruns.length ? (
                <div className="font-mono text-[0.72rem] leading-6 text-muted-foreground">
                  <span className="uppercase tracking-[0.1em]">{zh ? "复跑" : "Re-run"}</span>
                  {verdict.reruns.map((r) => <code key={r} className="mt-1 block whitespace-pre-wrap break-words text-foreground">{r}</code>)}
                </div>
              ) : null}
            </div>
          </Block>
        ) : null}

        {d.id === "commitment-market" ? <EmployerAttestationBlock zh={zh} employer={dossier?.employer} /> : null}

        {ex?.turns?.length ? (
          <Block title={t("domainsPage.detail.realRunBlock")} className="lg:col-span-7">
            <div className="flex flex-col gap-2.5">
              {ex.turns.map((turn) => (
                <div key={turn.zh} className={`max-w-[92%] rounded-xl border p-3 ${turn.role === "user" ? "self-end border-border bg-muted/30" : "border-border bg-muted/20"}`}>
                  <span className="font-mono text-[0.66rem] tracking-[0.06em] text-muted-foreground">{turn.role === "user" ? t("domainsPage.detail.realRun.user") : "Agent"}</span>
                  <p className="mt-1 text-[0.92rem] leading-7">{pick(turn.zh, turn.en)}</p>
                </div>
              ))}
            </div>
            <p className="mt-2.5 font-mono text-[0.68rem] text-muted-foreground">{t("domainsPage.detail.demo.source")}: {ex.source} · {ex.as_of}</p>
          </Block>
        ) : (
          <Block title={t("domainsPage.detail.realRunBlock")} className="lg:col-span-7">
            <p data-testid="domain-empty-realRun" className="text-[0.9rem] leading-7 text-muted-foreground">{t("domainsPage.detail.emptyState.realRun")}</p>
          </Block>
        )}

        <Block title={t("domainsPage.detail.entry.title")} className="lg:col-span-5">
          {canLink ? (
            <a href={d.entry.url} target="_blank" rel="noopener noreferrer" className="inline-flex rounded-lg border border-primary px-4 py-2.5 text-[0.9rem] text-primary no-underline hover:bg-primary/5">{pick(d.entry.name, d.entry.name_en)} ↗</a>
          ) : d.access === "auth" ? (
            <p className="text-[0.9rem] leading-7 text-muted-foreground">{t("domainsPage.detail.entry.auth")}</p>
          ) : d.access === "web" ? (
            <p className="text-[0.9rem] leading-7 text-muted-foreground">{t("domainsPage.detail.entry.web")}</p>
          ) : d.access === "tool" ? (
            <p className="text-[0.9rem] leading-7 text-muted-foreground">{t("domainsPage.detail.entry.tool")}</p>
          ) : d.access === "none" ? (
            <p className="text-[0.9rem] leading-7 text-muted-foreground">{t("domainsPage.detail.entry.none")}</p>
          ) : cls === "stale" ? (
            <p className="text-[0.9rem] leading-7 text-muted-foreground">{t("domainsPage.detail.entry.stale")}</p>
          ) : d.visibility === "internal" ? (
            <p className="text-[0.9rem] leading-7 text-muted-foreground">{t("domainsPage.detail.entry.internal")}</p>
          ) : (
            <p className="text-[0.9rem] leading-7 text-muted-foreground">{t("domainsPage.detail.entry.noEntry")}</p>
          )}
        </Block>

        {related.length ? (
          <Block title={t("domainsPage.detail.related.title")} className="lg:col-span-12">
            <p className="flex flex-wrap gap-x-5 gap-y-2 font-mono text-[0.82rem]">
              {related.map((r) => <a key={r.href} href={r.href} className="text-primary no-underline">{r.label}</a>)}
            </p>
          </Block>
        ) : null}
      </div>
    </article>
  );
}
