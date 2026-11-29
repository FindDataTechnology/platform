// DomainGuide — the compact first-run card for a domain entry (`?domain=<id>`).
// It outranks the generic onboarding surfaces: the reader already said which
// domain they came for, so the card repeats that domain's one-line request and
// the honest next step (install its bundle, or run the tool face).
import { useEffect, useState } from "react";
import { Compass, Copy, ExternalLink } from "lucide-react";
import type { DomainPayload } from "@/lib/domainsRender";

export function DomainGuide({ domainId, onPrefill }: { domainId: string; onPrefill: (text: string) => void }) {
  const [data, setData] = useState<DomainPayload | null>(null);
  const [copied, setCopied] = useState(false);
  const [zh, setZh] = useState(true);
  useEffect(() => {
    setZh((navigator.language || "zh").toLowerCase().startsWith("zh"));
    fetch("/domains.json")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then(setData)
      .catch(() => setData(null));
  }, []);
  const d = data?.domains.find((x) => x.id === domainId);
  if (!d) return null;
  const pick = (z?: string, e?: string) => (zh ? z ?? "" : e || z || "");
  const prompt = d.demo?.prompt ?? d.dossier?.quickstart ?? "";
  const backing = d.backing;
  const kind = backing && backing.kind === "pack" && backing.packs.length ? "pack" : backing?.recipe ? "recipe" : "none";
  const ctaHref = kind === "pack" || kind === "recipe" ? "/agents" : d.demo?.entry?.url ?? "";
  const ctaLabel =
    kind === "pack" ? (zh ? "去市场找这个套装" : "Find the bundle in the market")
      : kind === "recipe" ? (zh ? "用这个角色开始" : "Start with this role")
        : "";

  return (
    <section data-testid="domain-guide" data-domain={d.id} className="rounded-lg border border-primary/30 bg-primary/5 p-4">
      <div className="flex items-center gap-2">
        <Compass className="h-4 w-4 text-primary" />
        <h2 className="text-sm font-semibold text-foreground">
          {zh ? `你在试：${d.label}` : `Trying: ${d.label_en || d.label}`}
        </h2>
      </div>
      <p className="mt-1 text-sm text-muted-foreground">{pick(d.tagline, d.tagline_en)}</p>
      {prompt ? (
        <div className="mt-3 flex flex-wrap items-stretch gap-2">
          <code className="min-w-0 flex-1 rounded-md border border-border bg-background p-2 font-mono text-xs leading-5">{prompt}</code>
          <button
            type="button"
            onClick={() => onPrefill(prompt)}
            className="rounded-md border border-border px-3 text-xs hover:border-primary/50"
          >
            {zh ? "填入输入框" : "Use this request"}
          </button>
          <button
            type="button"
            aria-label={zh ? "复制请求" : "Copy request"}
            onClick={() => navigator.clipboard?.writeText(prompt).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1400); }, () => {})}
            className="rounded-md border border-border px-3 text-xs hover:border-primary/50"
          >
            <Copy className="mr-1 inline h-3 w-3" />{copied ? (zh ? "已复制" : "Copied") : (zh ? "复制" : "Copy")}
          </button>
        </div>
      ) : null}
      {kind !== "none" ? (
        <p className="mt-2 text-xs text-muted-foreground">
          {zh ? "可装套装：" : "Installable bundle: "}
          {(backing?.packs ?? []).map((p) => <strong key={p} className="mr-2">{p}</strong>)}
          <a href={ctaHref} className="text-primary no-underline">{ctaLabel} <ExternalLink className="inline h-3 w-3" /></a>
        </p>
      ) : (
        <p className="mt-2 text-xs text-muted-foreground">
          {zh ? "这个领域以工具面提供；先用上面这句请求试，再按需接 MCP。" : "This domain is served as a tool face — run the request above, then connect its MCP if needed."}
        </p>
      )}
    </section>
  );
}
