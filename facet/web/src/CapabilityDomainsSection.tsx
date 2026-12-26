// 能力域 · 整体解决方案 — 入口页（#/）首章（add-capability-domain-overview）。
//
// 这是「平台能做什么」的能力轴总览，与 #/domains（领域方案，按产品线的业务归类）
// 正交：那里一个条目是一个业务领域，这里一个条目是平台的一块基础设施能力面
// （数据获取、爬虫、文档、视频、记忆、通信、客服、运行时…）。
//
// 单一策展真源在仓内 site-plaza/capability-domains.json（导出器据此产出机器面
// llms.txt / infrastructure.md）。本组件内联同一组数据供 SPA 渲染——两份文本若
// 改动须同步（en 全量；es/fr/ja 回填 zh 源，遵守平台不机翻纪律）。
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

// 五语 chrome：en 全量；es/fr/ja 按平台「不机翻」纪律回填 zh 源（与 site-plaza 一致）。
const ZH = {
  title: "能力域 · 整体解决方案",
  lead: "平台能做什么，一屏看全：每一块基础设施能力是一域，如实标出入口与边界；再往下才是可装的素材。",
  boundary: "边界",
  entry: "进入",
  noFace: "无独立门脸",
  usedBy: "被方案使用",
  noUsedBy: "暂无方案列出",
};
const CHROME = {
  zh: ZH,
  en: {
    title: "Capability domains · overall solution",
    lead: "What the platform can do, at a glance: each infrastructure capability is one domain, with its truthful entry and boundary — the installable materials follow.",
    boundary: "Boundary",
    entry: "Open",
    noFace: "No standalone front door",
    usedBy: "Used by",
    noUsedBy: "No solution lists it yet",
  },
  es: ZH, fr: ZH, ja: ZH,
};

const CLUSTERS: { id: string; zh: string; en: string }[] = [
  { id: "supply", zh: "供给", en: "Supply" },
  { id: "create", zh: "创作", en: "Creation" },
  { id: "collaborate", zh: "协同与记忆", en: "Collaboration & Memory" },
  { id: "run", zh: "运行与市场", en: "Runtime & Market" },
];

type Domain = { slug: string; cluster: string; url?: string; zh: { name: string; summary: string; boundary: string }; en: { name: string; summary: string; boundary: string } };

const DOMAINS: Domain[] = [
  {
    slug: "data-intelligence",
    cluster: "supply",
    url: "https://mcp.finddatatech.cloud/",
    zh: { name: "数据获取与分析", summary: "把开放数据源落进一张统一语义表，人与 AI 都从同一个 MCP 取真实数据行。", boundary: "只提供取数与语义面，不负责按源的抓取调度（归爬虫平台）。" },
    en: { name: "Data acquisition & analysis", summary: "Open data sources land in one semantic schema; humans and AI read real data rows from the same MCP surface.", boundary: "Provides the fetch and semantic surface only; per-source crawl scheduling belongs to the crawler platform." },
  },
  {
    slug: "crawl-platform",
    cluster: "supply",
    zh: { name: "爬虫平台", summary: "按源声明即可上线的抓取运行面：每源一个调度，结果流式落进统一库。", boundary: "不对外提供数据问答；只负责采集与落库。" },
    en: { name: "Crawler platform", summary: "A crawl runtime that goes live from a per-source manifest: one schedule per source, results streamed into the shared store.", boundary: "Does not answer data questions; it only collects and lands rows." },
  },
  {
    slug: "legal-text",
    cluster: "supply",
    url: "https://lex.finddatatech.cloud/",
    zh: { name: "法律文本（识律）", summary: "法律与政务文本的检索与文书套件，按文书口径取数、结论带出处。", boundary: "只做检索与文书，不替代通用数据取数面。" },
    en: { name: "Legal text (Lex)", summary: "Legal and government text retrieval and drafting suites, fetched by document caliber with sourced conclusions.", boundary: "Retrieval and drafting only; does not replace the general data-fetch surface." },
  },
  {
    slug: "document-processing",
    cluster: "create",
    zh: { name: "文档处理", summary: "让智能体读写可编辑的文档：文字、表格、幻灯片都能生成并原地修改。", boundary: "只处理文档，不做视频与图像生成。" },
    en: { name: "Document processing", summary: "Agents read and write editable documents: text, sheets and slides are generated and edited in place.", boundary: "Documents only; no video or image generation." },
  },
  {
    slug: "video-generation",
    cluster: "create",
    zh: { name: "视频生成", summary: "用代码合成视频：分镜、动效、字幕到成片，可在自有算力上渲染。", boundary: "只产出视频与渲染，不处理办公文档。" },
    en: { name: "Video generation", summary: "Compose video with code: storyboards, motion, captions to a finished cut, rendered on your own compute.", boundary: "Video and rendering only; does not process office documents." },
  },
  {
    slug: "coding-workspace",
    cluster: "create",
    zh: { name: "文件系统·编码工作区", summary: "给智能体一个可读写的文件工作区，在其上写代码、跑任务、留产物。", boundary: "只提供工作区，不承载集群编排与运行时。" },
    en: { name: "Filesystem & coding workspace", summary: "A readable and writable file workspace where agents write code, run tasks and keep artifacts.", boundary: "The workspace only; does not host cluster orchestration or runtime." },
  },
  {
    slug: "zhiyu-communication",
    cluster: "collaborate",
    url: "https://zhiyu.finddatatech.cloud/",
    zh: { name: "智语·协同通信", summary: "让智能体团队和人类同桌说话：站内空间、四平台 IM 群桥、可嵌入的网站接待。", boundary: "只负责说话与在场，不负责记忆持久化（归永忆）。" },
    en: { name: "Zhiyu communication", summary: "Agent teams and humans talk at one table: in-app space, a four-platform IM bridge, and embeddable web reception.", boundary: "Speaking and presence only; memory persistence belongs to Yongyi." },
  },
  {
    slug: "yongyi-memory",
    cluster: "collaborate",
    url: "https://yongyi.finddatatech.cloud/",
    zh: { name: "永忆·记忆", summary: "组织记得：会话会结束，记忆不结束——跨会话延续任务、成员共享事实与交接。", boundary: "只管记忆，不负责会话接待与人机对话（归智语）。" },
    en: { name: "Yongyi memory", summary: "The organization remembers: sessions end, memory does not — tasks continue across sessions, members share facts and handoffs.", boundary: "Memory only; it does not run reception or human conversation (that is Zhiyu)." },
  },
  {
    slug: "service-desk",
    cluster: "collaborate",
    url: "https://facet.finddatatech.cloud/#/tide?view=attention",
    zh: { name: "客服台（Facet 线程）", summary: "人工客服的桌：在 Facet 线程收件箱查看会话、认领并跟进，与智能体接待并存。", boundary: "是人工客服面，不做智能体编排。" },
    en: { name: "Service desk (Facet threads)", summary: "The human service desk in Facet threads: watch conversations, claim and follow up — alongside agent reception.", boundary: "A human service surface; it does not orchestrate agents." },
  },
  {
    slug: "wanxing-runtime",
    cluster: "run",
    url: "https://wanxing.finddatatech.cloud/",
    zh: { name: "萬星·运行时与连接器", summary: "把集群上线运行：驻留、门面、按量计费，连到外部工具与服务。", boundary: "负责运行，不负责素材发布与市场分发。" },
    en: { name: "Wanxing runtime & connectors", summary: "Take clusters online: residency, facade, usage billing, connected to external tools and services.", boundary: "Runs clusters; it does not publish or distribute materials." },
  },
  {
    slug: "yizuo-cluster",
    cluster: "run",
    url: "https://agent.finddatatech.cloud/",
    zh: { name: "壹座·集群编排与团队", summary: "集群的主人在这里组队、管理与迭代：把能力域组合成持续运行的智能体团队。", boundary: "负责编排，不负责跨机驻留与计费（归萬星）。" },
    en: { name: "Yizuo cluster orchestration", summary: "Cluster owners compose, manage and iterate here: combine capability domains into a continuously-running agent team.", boundary: "Orchestrates; cross-machine residency and billing belong to Wanxing." },
  },
];

// The capability cards now come from the SAME derived payload the other two
// surfaces read (`/domains.json` → `capabilities`), so a card's entry and a
// solution's `uses` cannot drift apart. The inline DOMAINS list stays only as
// a fallback for an unreachable payload.
type Card = { slug: string; name: string; summary: string; boundary?: string; faces: { kind: string; url: string }[]; usedBy: { id: string; name: string; href: string }[] };
type PayloadDomain = { id: string; label: string; label_en?: string };
type PayloadCapability = {
  id: string;
  label: string;
  label_en?: string;
  description?: string;
  description_en?: string;
  tagline?: string;
  tagline_en?: string;
  faces?: { kind: string; url: string }[];
  used_by?: string[];
};
type Payload = { capabilities?: PayloadCapability[]; domains?: PayloadDomain[] };

function cardsFromPayload(payload: Payload, zh: boolean): Card[] | null {
  const caps = payload?.capabilities;
  if (!Array.isArray(caps) || !caps.length) return null;
  const nameById = new Map<string, string>(
    (payload?.domains ?? []).map((d) => [d.id, zh ? d.label : d.label_en || d.label]),
  );
  return caps.map((c) => ({
    slug: c.id,
    name: zh ? c.label : c.label_en || c.label,
    summary: (zh ? c.description || c.tagline : c.description_en || c.tagline_en || c.tagline) || "",
    faces: (c.faces ?? []).map((f) => ({ kind: f.kind, url: f.url })),
    // 反向方案列表：由方案 uses 投影得到；卡上取计数 + 前三条（design Open Question）。
    // 5.2: keep the id so the card can link back to `#/domains/<id>` instead of
    // printing a dead name.
    usedBy: (c.used_by ?? []).map((id: string) => ({ id, name: nameById.get(id) || id, href: `#/domains/${encodeURIComponent(id)}` })),
  }));
}

export function CapabilityDomainsSection() {
  const { i18n } = useTranslation();
  const lang = (i18n.resolvedLanguage ?? i18n.language ?? "zh").toLowerCase();
  const isEn = lang.startsWith("en");
  const langKey = isEn ? "en" : lang.startsWith("es") ? "es" : lang.startsWith("fr") ? "fr" : lang.startsWith("ja") ? "ja" : "zh";
  const c = CHROME[langKey as keyof typeof CHROME];
  const [payloadCards, setPayloadCards] = useState<Card[] | null>(null);
  useEffect(() => {
    let alive = true;
    fetch("/domains.json")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d) => { if (alive) setPayloadCards(cardsFromPayload(d, !isEn)); })
      .catch(() => { if (alive) setPayloadCards(null); });
    return () => { alive = false; };
  }, [isEn]);
  const cards = payloadCards;
  // 5.2: a solution page's `uses` row links here as `#/?cap=<id>`; scroll to
  // the matching card once the payload-backed cards are on screen.
  useEffect(() => {
    if (!cards) return;
    const cap = new URLSearchParams(window.location.hash.split("?")[1] || "").get("cap");
    if (!cap) return;
    document.getElementById(`capability-${cap}`)?.scrollIntoView({ block: "center" });
  }, [cards]);
  if (cards) {
    return (
      <section className="rounded-lg border border-border p-6" data-testid="entry-capability-domains">
        <h2 className="text-lg font-semibold">{c.title}</h2>
        <p className="mt-2 max-w-3xl text-sm leading-relaxed text-muted-foreground">{c.lead}</p>
        <ul className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {cards.map((d) => (
            <li key={d.slug} id={`capability-${d.slug}`} className="rounded-md border border-border/60 bg-muted/30 px-3 py-3" data-testid={`entry-capability-${d.slug}`}>
              <p className="text-sm font-medium">{d.name}</p>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{d.summary}</p>
              {d.faces.length ? (
                <div className="mt-2 flex flex-wrap gap-2">
                  {d.faces.map((f) => (
                    <a key={f.url} href={f.url} target="_blank" rel="noopener" className="inline-flex min-h-7 items-center text-xs text-primary">
                      {f.kind} ↗
                    </a>
                  ))}
                </div>
              ) : (
                <span className="mt-2 inline-block font-mono text-[0.7rem] text-muted-foreground">{c.noFace}</span>
              )}
              {d.usedBy.length ? (
                <p className="mt-2 text-[0.7rem] leading-relaxed text-muted-foreground">
                  {c.usedBy}{isEn ? ` (${d.usedBy.length}): ` : `（${d.usedBy.length}）：`}{d.usedBy.slice(0, 3).map((u, i) => (
                    <span key={u.id}>{i ? " · " : ""}<a href={u.href} className="inline-flex min-h-7 items-center align-middle text-primary no-underline hover:underline">{u.name}</a></span>
                  ))}
                </p>
              ) : (
                <p className="mt-2 text-[0.7rem] leading-relaxed text-muted-foreground">{c.noUsedBy}</p>
              )}
            </li>
          ))}
        </ul>
      </section>
    );
  }
  const groups = CLUSTERS.map((cl) => ({ ...cl, items: DOMAINS.filter((d) => d.cluster === cl.id) })).filter((g) => g.items.length > 0);

  return (
    <section className="rounded-lg border border-border p-6" data-testid="entry-capability-domains">
      <h2 className="text-lg font-semibold">{c.title}</h2>
      <p className="mt-2 max-w-3xl text-sm leading-relaxed text-muted-foreground">{c.lead}</p>
      <div className="mt-5 space-y-5">
        {groups.map((g) => (
          <div key={g.id}>
            <h3 className="text-sm font-semibold text-primary">{isEn ? g.en : g.zh}</h3>
            <ul className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {g.items.map((d) => {
                const t = isEn ? d.en : d.zh;
                return (
                  <li key={d.slug} className="rounded-md border border-border/60 bg-muted/30 px-3 py-3" data-testid={`entry-capability-${d.slug}`}>
                    <p className="text-sm font-medium">{t.name}</p>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{t.summary}</p>
                    <p className="mt-2 text-[0.7rem] leading-relaxed text-muted-foreground">
                      <b className="text-foreground/80">{c.boundary}: </b>
                      {t.boundary}
                    </p>
                    {d.url ? (
                      <a href={d.url} target="_blank" rel="noopener" className="mt-2 inline-flex min-h-7 items-center text-xs text-primary">
                        {c.entry} ↗
                      </a>
                    ) : (
                      <span className="mt-2 inline-block font-mono text-[0.7rem] text-muted-foreground">{c.noFace}</span>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}
