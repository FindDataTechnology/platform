// DomainGuide — the in-product tutorial for a domain entry (`?domain=<id>`).
// It outranks generic onboarding: the reader came for this domain, so this card
// introduces the agent, gives the three steps, the expected result, and only the
// channels that actually work for the domain.
import { useEffect, useState } from "react";
import { Compass, Copy, ExternalLink } from "lucide-react";
import type { DomainPayload } from "@/lib/domainsRender";

const SANDBOX = "https://demo.finddatatech.cloud";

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
  const demo = d.demo;
  const pick = (z?: string, e?: string) => (zh ? z ?? "" : e || z || "");
  const prompt = demo?.prompt ?? d.dossier?.quickstart ?? "";
  const channels = demo?.channels ?? [];
  const sandboxHref = `${SANDBOX}/chat?domain=${encodeURIComponent(d.id)}&prompt=${encodeURIComponent(prompt)}`;
  const expected = pick(demo?.expected?.zh, demo?.expected?.en) || (demo?.sample ? pick(demo.sample.body, demo.sample.body_en) : "");
  const cold = demo?.cold_start;

  return (
    <section data-testid="domain-guide" data-domain={d.id} className="rounded-lg border border-primary/30 bg-primary/5 p-4">
      <div className="flex items-center gap-2">
        <Compass className="h-4 w-4 text-primary" />
        <h2 className="text-sm font-semibold text-foreground">
          {zh ? `你在试：${d.label}` : `Trying: ${d.label_en || d.label}`}
        </h2>
      </div>
      <p className="mt-1 text-sm text-muted-foreground">{pick(d.tagline, d.tagline_en)}</p>

      {demo?.agent ? (
        <div className="mt-3 flex items-start gap-3 rounded-md border border-border bg-background p-3">
          <span aria-hidden className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground">
            {pick(demo.agent.name, demo.agent.name_en).slice(0, 2)}
          </span>
          <div className="min-w-0">
            <p className="text-xs text-muted-foreground">{zh ? "谁在帮你" : "Who helps you"}</p>
            <p className="text-sm font-semibold">{pick(demo.agent.name, demo.agent.name_en)}</p>
            <p className="text-xs leading-5 text-muted-foreground">{pick(demo.agent.blurb, demo.agent.blurb_en)}</p>
          </div>
        </div>
      ) : null}

      {demo?.steps?.length ? (
        <ol className="mt-3 space-y-1.5">
          {demo.steps.map((s, i) => (
            <li key={i} className="flex gap-2 text-xs leading-5">
              <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-border text-[0.65rem]">{i + 1}</span>
              <span>{pick(s.zh, s.en)}</span>
            </li>
          ))}
        </ol>
      ) : null}

      {prompt ? (
        <div className="mt-3 flex flex-wrap items-stretch gap-2">
          <code className="min-w-0 flex-1 rounded-md border border-border bg-background p-2 font-mono text-xs leading-5">{pick(demo?.prompt, demo?.prompt_en) || prompt}</code>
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

      {expected ? (
        <div className="mt-3 rounded-md border border-border bg-background p-3">
          <p className="text-xs text-muted-foreground">{zh ? "你应该看到" : "What you should see"}</p>
          <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-words font-mono text-[0.7rem] leading-5">{expected.slice(0, 600)}</pre>
        </div>
      ) : null}

      {cold ? (
        <p className="mt-2 text-[0.7rem] text-muted-foreground">
          {zh ? `首次准备约 ${Math.round(cold.typical_sec / 60)} 分钟：` : `First warm-up about ${Math.round(cold.typical_sec / 60)} min: `}
          {pick(cold.message_zh, cold.message_en)}
        </p>
      ) : null}

      <div className="mt-3 flex flex-wrap items-center gap-3 text-xs">
        {channels.includes("product") && demo?.entry ? (
          <a href={demo.entry.url} target="_blank" rel="noopener noreferrer" className="text-primary no-underline">
            {zh ? "打开产品页" : "Open the product"} <ExternalLink className="inline h-3 w-3" />
          </a>
        ) : null}
        {channels.includes("sandbox") ? (
          <a href={sandboxHref} target="_blank" rel="noopener noreferrer" className="text-primary no-underline">
            {zh ? "免登录沙箱试" : "Try in the sandbox"} <ExternalLink className="inline h-3 w-3" />
          </a>
        ) : null}
        {channels.includes("workspace") ? (
          <span className="text-muted-foreground">{zh ? "你已在这个演示工作区" : "You are already in this demo workspace"}</span>
        ) : null}
        {d.backing?.packs?.length ? (
          <span className="text-muted-foreground">
            {zh ? "可装套装：" : "Installable bundle: "}
            {d.backing.packs.map((p) => <strong key={p} className="mr-1">{p}</strong>)}
          </span>
        ) : null}
      </div>
    </section>
  );
}
