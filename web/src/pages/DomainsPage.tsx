// 领域方案（壹座面）——渲染与官网 /domains、谦面 #/domains 同源的 `public/domains.json`。
// `access` 是浏览器能到什么（public/login/auth/tool），不是探针读数；只有 public/login 是真链接。
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { PageShell } from "@/components/ui/page-shell";
import { SkeletonList } from "@/components/ui/states-kit";
import { groupDomains, type DomainPayload } from "@/lib/domainsRender";

const ACCESS: Record<string, { zh: string; en: string }> = {
  public: { zh: "可直接打开", en: "Open" },
  login: { zh: "需登录", en: "Sign-in" },
  auth: { zh: "需登录", en: "Sign-in" },
  tool: { zh: "工具面 / API", en: "Tool face / API" },
  internal: { zh: "内部", en: "Internal" },
};

/**
 * domain-card-field-parity 1.1/1.2: the field set this card promises to render,
 * declared here so the parity check can diff it against the other faces instead
 * of grepping JSX. Every flag must stay `true` — a face that drops a field has
 * to say so explicitly rather than silently render less than its neighbour.
 */
export const CARD_FIELDS = { tagline: true, screenshot: true, agent: true, outcome: true } as const;

export function DomainsPage() {
  const { i18n } = useTranslation();
  const zh = (i18n.resolvedLanguage ?? i18n.language ?? "zh").toLowerCase().startsWith("zh");
  const [data, setData] = useState<DomainPayload | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => {
    fetch("/domains.json").then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d) => setData(d)).catch(() => setErr(true));
  }, []);
  const pick = (z: string, e?: string) => (zh ? z : e || z);
  const groups = data ? groupDomains(data) : [];

  return (
    <PageShell
      data-testid="domains-page"
      title={zh ? "领域方案" : "Domain solutions"}
      subtitle={
        zh
          ? "每个规划中的领域一条入口，按产品线分组。「能否直接用」按浏览器真实访问方式标注；工具面/API 是给 agent 调用的接口，最快用一句话在 demo 沙箱试。"
          : "Each planned domain as one entry, grouped by product line. Access is labeled by what a browser really gets; Tool face / API cards are agent-callable — try them in one line at the demo sandbox."
      }
    >
      {err ? (
        <p className="text-sm text-muted-foreground">{zh ? "领域目录暂时不可用。" : "The domain catalog is unavailable right now."}</p>
      ) : !data ? (
        <SkeletonList rows={3} />
      ) : (
        <div className="space-y-10">
          {groups.map((g) => (
            <section key={g.line.id} className="space-y-3">
              <div>
                <h2 className="text-lg font-semibold">{pick(g.line.label, g.line.label_en)}</h2>
                {g.line.note ? <p className="text-xs text-muted-foreground">{pick(g.line.note, g.line.note_en)}</p> : null}
              </div>
              <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {g.items.map((d) => {
                  const access = d.access ?? "login";
                  const clickable = access === "public" || access === "login";
                  const badge = ACCESS[access] ?? ACCESS.login!;
                  const body = (
                    <>
                      <span className="text-sm font-semibold">{pick(d.label, d.label_en)}</span>
                      {d.demo?.agent ? <span className="font-mono text-[0.7rem] text-primary">{pick(d.demo.agent.name, d.demo.agent.name_en)}</span> : null}
                      {/* tagline is its own line above the outcome line: the outcome answers
                          "what do I get", the tagline answers "what is this". Falls back to
                          nothing rather than repeating the label. */}
                      {CARD_FIELDS.tagline && d.tagline ? (
                        <span className="text-sm text-muted-foreground" data-testid="domain-card-tagline">{pick(d.tagline, d.tagline_en)}</span>
                      ) : null}
                      {/* First real screen only. `loading="lazy"` keeps a 15-card grid from
                          fetching every screenshot up front; a domain with no screens keeps
                          an equal-height dashed box so one grid row stays aligned. */}
                      {CARD_FIELDS.screenshot ? (
                        d.demo?.screens?.[0]?.src ? (
                          <img
                            src={d.demo.screens[0].src}
                            alt={pick(d.demo.screens[0].alt, d.demo.screens[0].alt_en)}
                            loading="lazy"
                            decoding="async"
                            data-testid="domain-card-shot"
                            className="mt-1 h-28 w-full rounded border border-border object-cover"
                          />
                        ) : (
                          <div aria-hidden data-testid="domain-card-shot-placeholder" className="mt-1 h-28 w-full rounded border border-dashed border-border bg-muted/30" />
                        )
                      ) : null}
                      <span className="text-sm text-muted-foreground">{pick(d.dossier?.outcomes?.[0]?.zh ?? d.intro ?? d.tagline, d.dossier?.outcomes?.[0]?.en ?? d.intro_en ?? d.tagline_en)}</span>
                      {/* The same two axes the other surfaces show, from the same
                          payload: a card's door comes from `faces`, and `uses`
                          is the reverse of a capability's `used_by`. */}
                      {d.faces?.length ? (
                        <span className="font-mono text-[0.68rem] text-muted-foreground">
                          {zh ? "对外形态" : "Faces"}: {d.faces.map((f) => f.kind).join(" · ")}
                        </span>
                      ) : null}
                      {d.uses?.length ? (
                        <span className="font-mono text-[0.68rem] text-muted-foreground">
                          {zh ? `用到 ${d.uses.length} 个能力域` : `${d.uses.length} capability domain(s)`}
                        </span>
                      ) : null}
                      <span className="mt-1 flex flex-wrap items-center gap-2 text-xs">
                        {/* py-1 rather than the tighter pill: this badge sits inside the
                            card's <a>, so it is not itself a hit target — but the
                            design-lint floor scans text and cannot tell a badge from a
                            button. 28px is a cheap bar to clear. */}
                        <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-1 ${access === "public" ? "border-primary/50 text-foreground" : "border-border text-muted-foreground"}`}>
                          <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${access === "public" ? "bg-primary" : "bg-muted-foreground"}`} />
                          {badge[zh ? "zh" : "en"]}
                        </span>
                        <span className="font-mono text-[0.75rem] text-primary">{zh ? "看完整方案 →" : "Read the solution →"}</span>
                      </span>
                    </>
                  );
                  return (
                    <li key={d.id} className={`rounded-lg border p-4 ${clickable ? "border-border hover:border-primary/50" : "border-border bg-muted/30"}`}>
                      <Link to={`/domains/${d.id}`} className="flex flex-col gap-1 text-inherit no-underline">{body}</Link>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      )}
    </PageShell>
  );
}
