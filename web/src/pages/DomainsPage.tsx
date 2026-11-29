// 领域方案（壹座面）——渲染与官网 /domains、谦面 #/domains 同源的 `public/domains.json`。
// `access` 是浏览器能到什么（public/login/auth/tool），不是探针读数；只有 public/login 是真链接。
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { PageShell } from "@/components/ui/page-shell";

type Entry = { kind: string; name: string; name_en?: string; url: string };
type Line = { id: string; label: string; label_en?: string; note?: string; note_en?: string };
type Domain = {
  id: string; label: string; label_en?: string; tagline: string; tagline_en?: string;
  intro?: string; intro_en?: string; line: string; entry: Entry; state: string;
  access?: string; externalLinkAllowed: boolean;
};
type Payload = { lines: Line[]; domains: Domain[] };

const DEMO = "https://demo.finddatatech.cloud";
const ACCESS: Record<string, { zh: string; en: string }> = {
  public: { zh: "可直接打开", en: "Open" },
  login: { zh: "需登录", en: "Sign-in" },
  auth: { zh: "需登录", en: "Sign-in" },
  tool: { zh: "工具面 / API", en: "Tool face / API" },
  internal: { zh: "内部", en: "Internal" },
};

export function DomainsPage() {
  const { i18n } = useTranslation();
  const zh = (i18n.resolvedLanguage ?? i18n.language ?? "zh").toLowerCase().startsWith("zh");
  const [data, setData] = useState<Payload | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => {
    fetch("/domains.json").then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d) => setData(d)).catch(() => setErr(true));
  }, []);
  const pick = (z: string, e?: string) => (zh ? z : e || z);
  const groups = (data?.lines ?? []).map((l) => ({ line: l, items: (data?.domains ?? []).filter((d) => d.line === l.id) })).filter((g) => g.items.length > 0);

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
        <p className="text-sm text-muted-foreground">{zh ? "加载中…" : "Loading…"}</p>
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
                  const isTool = access === "tool";
                  const badge = ACCESS[access] ?? ACCESS.login;
                  const body = (
                    <>
                      <span className="text-sm font-semibold">{pick(d.label, d.label_en)}</span>
                      <span className="text-sm text-muted-foreground">{pick(d.intro ?? d.tagline, d.intro_en ?? d.tagline_en)}</span>
                      <span className="mt-1 flex flex-wrap items-center gap-2 text-xs">
                        {/* py-1 rather than the tighter pill: this badge sits inside the
                            card's <a>, so it is not itself a hit target — but the
                            design-lint floor scans text and cannot tell a badge from a
                            button. 28px is a cheap bar to clear. */}
                        <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-1 ${access === "public" ? "border-primary/50 text-foreground" : "border-border text-muted-foreground"}`}>
                          <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${access === "public" ? "bg-primary" : "bg-muted-foreground"}`} />
                          {badge[zh ? "zh" : "en"]}
                        </span>
                        {clickable ? (
                          <span className="font-mono text-[0.75rem] text-primary">{pick(d.entry.name, d.entry.name_en)} ↗</span>
                        ) : isTool ? (
                          <a href={DEMO} target="_blank" rel="noopener noreferrer" className="font-mono text-[0.75rem] text-primary no-underline">{zh ? "在 demo 试 ↗" : "try at demo ↗"}</a>
                        ) : (
                          <span className="font-mono text-[0.75rem] text-muted-foreground">{pick(d.entry.name, d.entry.name_en)}</span>
                        )}
                      </span>
                    </>
                  );
                  return (
                    <li key={d.id} className={`rounded-lg border p-4 ${clickable ? "border-border hover:border-primary/50" : "border-border bg-muted/30"}`}>
                      {clickable ? (
                        <a href={d.entry.url} target="_blank" rel="noopener noreferrer" className="flex flex-col gap-1 text-inherit no-underline">{body}</a>
                      ) : (
                        <div className="flex flex-col gap-1">{body}</div>
                      )}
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
