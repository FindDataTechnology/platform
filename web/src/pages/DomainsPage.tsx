// 领域方案（壹座面）——渲染与官网 /domains、谦面 #/domains 同源的
// `public/domains.json`（工作区 domain-catalog 生成，含就绪读数派生的 state）。
// 「可试」由每日就绪探针派生；内部领域不给死链。
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { PageShell } from "@/components/ui/page-shell";

type Entry = { kind: string; name: string; name_en?: string; url: string };
type Line = { id: string; label: string; label_en?: string; note?: string; note_en?: string };
type Domain = {
  id: string;
  label: string;
  label_en?: string;
  tagline: string;
  tagline_en?: string;
  line: string;
  entry: Entry;
  state: string;
  externalLinkAllowed: boolean;
};
type Payload = { lines: Line[]; domains: Domain[] };

const KIND: Record<string, { zh: string; en: string }> = {
  facet_pack: { zh: "套装", en: "pack" },
  gateway_mcp: { zh: "工具面", en: "MCP" },
  web: { zh: "网页", en: "web" },
};

export function DomainsPage() {
  const { i18n } = useTranslation();
  const zh = (i18n.resolvedLanguage ?? i18n.language ?? "zh").toLowerCase().startsWith("zh");
  const [data, setData] = useState<Payload | null>(null);
  const [err, setErr] = useState(false);

  useEffect(() => {
    fetch("/domains.json")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d) => setData(d))
      .catch(() => setErr(true));
  }, []);

  const pick = (z: string, e?: string) => (zh ? z : e || z);
  const groups = (data?.lines ?? [])
    .map((l) => ({ line: l, items: (data?.domains ?? []).filter((d) => d.line === l.id) }))
    .filter((g) => g.items.length > 0);

  return (
    <PageShell
      data-testid="domains-page"
      title={zh ? "领域方案" : "Domain solutions"}
      subtitle={
        zh
          ? "每个规划中的领域一条入口，按产品线分组。「可试」由每日就绪探针派生、不人工设定；内部领域不给死链接。"
          : 'Each planned domain as one entry, grouped by product line. "Tryable" is derived from the daily readiness probe, never hand-set; internal-only domains carry no dead link.'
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
                  const live = d.externalLinkAllowed;
                  const body = (
                    <>
                      <span className="text-sm font-semibold">{pick(d.label, d.label_en)}</span>
                      <span className="text-sm text-muted-foreground">{pick(d.tagline, d.tagline_en)}</span>
                      <span className="mt-1 flex flex-wrap items-center gap-2 text-xs">
                        <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 ${live ? "border-primary/50 text-foreground" : "border-border text-muted-foreground"}`}>
                          <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${live ? "bg-primary" : "bg-muted-foreground"}`} />
                          {live ? (zh ? "可试" : "Tryable") : zh ? "内部" : "Internal"}
                        </span>
                        <span className="font-mono text-[0.7rem] text-muted-foreground">{KIND[d.entry.kind]?.[zh ? "zh" : "en"] ?? d.entry.kind}</span>
                        <span className={`font-mono text-[0.75rem] ${live ? "text-primary" : "text-muted-foreground"}`}>
                          {pick(d.entry.name, d.entry.name_en)} {live ? "↗" : ""}
                        </span>
                      </span>
                    </>
                  );
                  return (
                    <li key={d.id} className={`rounded-lg border p-4 ${live ? "border-border hover:border-primary/50" : "border-border bg-muted/30"}`}>
                      {live ? (
                        <a href={d.entry.url} target="_blank" rel="noopener noreferrer" className="flex flex-col gap-1 text-inherit no-underline">
                          {body}
                        </a>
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
