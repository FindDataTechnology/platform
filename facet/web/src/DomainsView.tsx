// 领域方案（domain solutions）——谦面面。渲染与官网 /domains 同源的
// `public/domains.json`。`access` 是**浏览器**能到什么（public/login/auth/tool），
// 与探针读数 state 不是一回事：只有 public/login 是真链接，绝不把卡片点进 401/JSON。
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, Skeleton } from "@/components/ui/states-kit";
import { groupDomains, type DomainPayload } from "@/lib/domainsRender";

/**
 * domain-card-field-parity 1.1/1.2: the field set this card promises to render,
 * kept identical to the 壹座 face (`web/src/pages/DomainsPage.tsx`) so the parity
 * check can diff declarations instead of grepping JSX.
 */
export const CARD_FIELDS = { tagline: true, screenshot: true, agent: true, outcome: true } as const;

export function DomainsView() {
  const { t, i18n } = useTranslation();
  const zh = (i18n.resolvedLanguage ?? i18n.language ?? "zh").toLowerCase().startsWith("zh");
  const [data, setData] = useState<DomainPayload | null>(null);
  const [err, setErr] = useState(false);
  const [nonce, setNonce] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: nonce is the retry trigger; the effect reads the URL, not the counter.
  useEffect(() => {
    let alive = true;
    setErr(false);
    fetch("/domains.json").then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d) => { if (alive) setData(d); }).catch(() => { if (alive) setErr(true); });
    return () => { alive = false; };
  }, [nonce]);

  const retry = () => { setData(null); setNonce((n) => n + 1); };
  // access 里 public/tool/internal 各自一义，auth 与 login 同义。
  const accessLabel = (access: string) =>
    t(`facetDomains.access.${access === "public" || access === "tool" || access === "internal" ? access : "login"}`);
  const pick = (z: string, e?: string) => (zh ? z : e || z);

  if (err) {
    return (
      <div className="p-6">
        <ErrorState message={t("facetDomains.errorLoad")} onRetry={retry} retryLabel={t("common.retry")} />
      </div>
    );
  }
  if (!data) return <DomainsSkeleton />;

  const groups = groupDomains(data);

  return (
    <div className="space-y-10">
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">{t("facetDomains.title")}</h1>
        <p className="max-w-3xl text-sm text-muted-foreground">{t("facetDomains.subtitle")}</p>
      </header>

      {groups.map((g) => (
        <section key={g.line.id} className="space-y-4">
          <div>
            <h2 className="text-lg font-semibold">{pick(g.line.label, g.line.label_en)}</h2>
            {g.line.note ? <p className="text-xs text-muted-foreground">{pick(g.line.note, g.line.note_en)}</p> : null}
          </div>
          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {g.items.map((d) => {
              const access = d.access ?? "login";
              const clickable = access === "public" || access === "login";
              const body = (
                <>
                  <span className="text-base font-semibold">{pick(d.label, d.label_en)}</span>
                  {d.demo?.agent ? <span className="font-mono text-[0.7rem] text-primary">{pick(d.demo.agent.name, d.demo.agent.name_en)}</span> : null}
                  {/* Same two additions as the 壹座 card, in the same order: tagline line
                      above the outcome line, then the first screen (lazy) or an
                      equal-height dashed box when the domain declares no screens. */}
                  {CARD_FIELDS.tagline && d.tagline ? (
                    <span className="text-sm text-muted-foreground" data-testid="domain-card-tagline">{pick(d.tagline, d.tagline_en)}</span>
                  ) : null}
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
                  <span className="mt-1 flex flex-wrap items-center gap-2 text-xs">
                    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 ${access === "public" ? "border-primary/50 text-foreground" : "border-border text-muted-foreground"}`}>
                      <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${access === "public" ? "bg-primary" : "bg-muted-foreground"}`} />
                      {accessLabel(access)}
                    </span>
                    <span className="font-mono text-[0.75rem] text-primary" aria-hidden>→</span>
                  </span>
                </>
              );
              return (
                <li key={d.id} className={`rounded-lg border p-4 ${clickable ? "border-border hover:border-primary/50" : "border-border bg-muted/30"}`}>
                  <a href={`#/domains/${d.id}`} className="flex flex-col gap-1 text-inherit no-underline">{body}</a>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}

function DomainsSkeleton() {
  return (
    <div className="space-y-10" aria-busy="true">
      <header className="space-y-2">
        <Skeleton className="h-7 w-40" />
        <Skeleton className="h-4 w-full max-w-3xl" />
        <Skeleton className="h-4 w-2/3 max-w-2xl" />
      </header>
      {["g1", "g2"].map((g) => (
        <section key={g} className="space-y-4">
          <Skeleton className="h-5 w-28" />
          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {["a", "b", "c"].map((i) => (
              <li key={i} className="space-y-2 rounded-lg border p-4">
                <Skeleton className="h-4 w-1/2" />
                <Skeleton className="h-3 w-full" />
                <Skeleton className="h-3 w-4/5" />
                <Skeleton className="h-5 w-24 rounded-full" />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
