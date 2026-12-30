// DomainGuide — the in-product tutorial for a domain entry (`?domain=<id>`).
// It outranks generic onboarding: the reader came for this domain, so this card
// introduces the agent, gives the three steps, the expected result, and only the
// channels that actually work for the domain.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Compass, Copy, Download, ExternalLink, Loader2 } from "lucide-react";
import { packLabels, domainTrialPrompt, type DomainPayload } from "@/lib/domainsRender";
import { installPack, listInstalledPacks, listPacks, subscribePack } from "@/lib/packs-api";
import { Button } from "@/components/ui/button";

const SANDBOX = "https://demo.finddatatech.cloud";

export function DomainGuide({ domainId, onPrefill, showSolutionLink = false }: { domainId: string; onPrefill: (text: string) => void; showSolutionLink?: boolean }) {
  const { t } = useTranslation();
  const [data, setData] = useState<DomainPayload | null>(null);
  const [copied, setCopied] = useState(false);
  const [zh, setZh] = useState(true);
  const [pack, setPack] = useState<{ id: string; name: string; version: number } | null>(null);
  const [packState, setPackState] = useState<"idle" | "resolving" | "ready" | "installing" | "confirm" | "installed" | "failed">("idle");
  const [packError, setPackError] = useState<string | null>(null);
  useEffect(() => {
    setZh((navigator.language || "zh").toLowerCase().startsWith("zh"));
    fetch("/domains.json")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then(setData)
      .catch(() => setData(null));
  }, []);

  // Resolve the domain's declared pack (display name) against the market and
  // this cell. If it is installable, offer one explicit install; if the caller
  // lacks the group, the failure is shown rather than hidden behind a dead link.
  useEffect(() => {
    const names = packLabels(data?.domains.find((x) => x.id === domainId)?.backing ?? null);
    if (!names.length) {
      setPackState("idle");
      return;
    }
    let cancelled = false;
    setPackState("resolving");
    setPackError(null);
    (async () => {
      try {
        const installed = await listInstalledPacks();
        for (const name of names) {
          const hit = installed.packs.find((p) => p.name === name);
          if (hit) {
            if (!cancelled) {
              setPack({ id: hit.packId, name: hit.name, version: hit.version });
              setPackState("installed");
            }
            return;
          }
        }
        for (const name of names) {
          const res = await listPacks({ search: name, pageSize: 5 });
          const hit = res.packs.find((p) => p.name === name) ?? res.packs[0];
          if (hit) {
            if (!cancelled) {
              setPack({ id: hit.id, name: hit.name, version: hit.version });
              setPackState("ready");
            }
            return;
          }
        }
        if (!cancelled) {
          setPackState("failed");
          setPackError(null);
        }
      } catch (e) {
        if (!cancelled) {
          setPackState("failed");
          setPackError((e as Error)?.message?.slice(0, 160) ?? null);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [domainId, data]);
  const d = data?.domains.find((x) => x.id === domainId);
  if (!d) return null;

  async function installDomainPack(confirm = false) {
    if (!pack) return;
    setPackState("installing");
    setPackError(null);
    try {
      const sub = await subscribePack(pack.id);
      await installPack(sub.packId, sub.version, confirm);
      setPack({ ...pack, version: sub.version });
      setPackState("installed");
    } catch (e) {
      const code = (e as { body?: { code?: string } })?.body?.code;
      const detail = (e as { body?: { error?: string } })?.body?.error || (e as Error)?.message;
      setPackError(detail ? String(detail).slice(0, 200) : null);
      setPackState(code === "script-confirm-required" ? "confirm" : "failed");
    }
  }
  const demo = d.demo;
  const pick = (z?: string, e?: string) => (zh ? z ?? "" : e || z || "");
  const prompt = domainTrialPrompt(demo, zh ? "zh" : "en") || d.dossier?.quickstart || "";
  const channels = demo?.channels ?? [];
  const available = d.status?.kind === "available";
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

      {d.dossier?.audience?.fit?.length ? (
        <p className="mt-2 text-xs text-muted-foreground">
          <b>{zh ? "适合：" : "Fit: "}</b>{pick(d.dossier.audience.fit[0]?.zh, d.dossier.audience.fit[0]?.en)}
          {d.dossier.boundaries?.[0] ? <> · <b>{zh ? "边界：" : "Boundary: "}</b>{pick(d.dossier.boundaries[0].zh, d.dossier.boundaries[0].en)}</> : null}
        </p>
      ) : null}

      {demo?.steps?.length ? (
        <ol className="mt-3 space-y-1.5">
          {demo.steps.map((s, i) => (
            <li key={s.zh} className="flex gap-2 text-xs leading-5">
              <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-border text-[0.65rem]">{i + 1}</span>
              <span>{pick(s.zh, s.en)}</span>
            </li>
          ))}
        </ol>
      ) : null}

      {prompt ? (
        <div className="mt-3 flex flex-wrap items-stretch gap-2">
          <code className="min-w-0 flex-1 rounded-md border border-border bg-background p-2 font-mono text-xs leading-5">{pick(demo?.prompt, demo?.prompt_en) || prompt}</code>
          <Button variant="bare"
            type="button"
            onClick={() => onPrefill(prompt)}
            className="rounded-md border border-border px-3 text-xs hover:border-primary/50"
          >
            {zh ? "填入输入框" : "Use this request"}
          </Button>
          <Button variant="bare"
            type="button"
            aria-label={zh ? "复制请求" : "Copy request"}
            onClick={() => navigator.clipboard?.writeText(prompt).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1400); }, () => {})}
            className="rounded-md border border-border px-3 text-xs hover:border-primary/50"
          >
            <Copy className="mr-1 inline h-3 w-3" />{copied ? (zh ? "已复制" : "Copied") : (zh ? "复制" : "Copy")}
          </Button>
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
        {available && channels.includes("product") && demo?.entry ? (
          <a href={demo.entry.url} target="_blank" rel="noopener noreferrer" className="text-primary no-underline">
            {zh ? "打开产品页" : "Open the product"} <ExternalLink className="inline h-3 w-3" />
          </a>
        ) : null}
        {available && channels.includes("sandbox") ? (
          <a href={sandboxHref} target="_blank" rel="noopener noreferrer" className="text-primary no-underline">
            {zh ? "免登录沙箱试" : "Try in the sandbox"} <ExternalLink className="inline h-3 w-3" />
          </a>
        ) : null}
        {channels.includes("workspace") ? (
          packState === "installed" && pack ? (
            <span className="text-muted-foreground" data-testid="domain-pack-installed">
              {zh ? `已装：${pack.name}` : `Installed: ${pack.name}`}
            </span>
          ) : packState === "ready" && pack ? (
            <Button variant="bare"
              type="button"
              onClick={() => void installDomainPack()}
              data-testid="domain-pack-install"
              className="inline-flex items-center gap-1 rounded-md border border-primary/40 px-3 py-1 text-xs text-primary hover:bg-primary/5"
            >
              <Download className="h-3 w-3" />
              {zh ? `安装 ${pack.name}` : `Install ${pack.name}`}
            </Button>
          ) : packState === "installing" || packState === "resolving" ? (
            <span className="inline-flex items-center gap-1 text-muted-foreground">
              <Loader2 className="h-3 w-3 animate-spin" />
              {zh ? "正在准备套装…" : "Preparing the bundle…"}
            </span>
          ) : packState === "confirm" && pack ? (
            <Button variant="bare"
              type="button"
              onClick={() => void installDomainPack(true)}
              className="rounded-md border border-primary/40 px-3 py-1 text-xs text-primary hover:bg-primary/5"
            >
              {zh ? "确认安装（含脚本文件）" : "Confirm install (includes scripts)"}
            </Button>
          ) : packState === "failed" ? (
            <span className="text-muted-foreground" data-testid="domain-pack-unavailable">
              {zh
                ? `需登录并开通识律权限后可安装${pack?.name ? `「${pack.name}」` : "该领域套装"}${packError ? `（${packError}）` : ""}`
                : `Sign in with the required access to install${pack?.name ? ` ${pack.name}` : " this domain's bundle"}${packError ? ` (${packError})` : ""}`}
            </span>
          ) : (
            <span className="text-muted-foreground">{zh ? "你已在这个演示工作区" : "You are already in this demo workspace"}</span>
          )
        ) : null}
        {d.backing?.packs?.length ? (
          <span className="text-muted-foreground">
            {zh ? "可装套装：" : "Installable bundle: "}
            {packLabels(d.backing).map((p) => <strong key={p} className="mr-1">{p}</strong>)}
          </span>
        ) : null}
        {showSolutionLink ? (
          <a href={`/domains/${encodeURIComponent(d.id)}`} className="text-primary no-underline">
            {t("domainsPage.fullSolution", { defaultValue: zh ? "查看完整方案" : "View the full solution" })} →
          </a>
        ) : null}
      </div>
    </section>
  );
}
