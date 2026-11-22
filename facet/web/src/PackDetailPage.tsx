// ── 智能体详情页（pack-detail-as-page 1.x）───────────────────────────────────
//
// 把详情从 672×691 的模态弹窗换成有地址的整页。为什么换：弹窗里塞了 3,763px 内容
// （6 个屏），八段平级堆叠、无导航、版本历史折叠在最末——它承担不了「详细介绍 /
// 内容发现 / 历史迭代」。
//
// 形态（D1/D3）：三栏 —— 左章节导航（sticky）、中内容、右订阅卡（sticky）。
// 章节用锚点 + IntersectionObserver 高亮，**不新增 hash 路由**（hash 属于视图层）。
//
// 交易可见性（D2）：由**登录态**决定，不由来源决定。未登录看到「登录后可订阅」
// 说明行而不是置灰按钮——置灰会让人以为是 bug 或权限不足。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import * as api from "@/lib/packs-api";
import { sectionsFor, type DetailSection } from "./pack-sections";
import type { PackDetail, PackManifest } from "@/lib/packs-api";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/packs/Badge";
import { AgentSpecSheet, type SpecPillars, type SpecTeam } from "@/components/packs/AgentSpecSheet";
import { PackVersionSection } from "./PackVersionSection";
import { FleetTemplateWizard } from "@/components/packs/FleetTemplateWizard";

export { sectionsFor } from "./pack-sections";
export type { DetailSection } from "./pack-sections";

export function PackDetailPage({
  packId,
  signedIn,
  onBack,
  onRequireLogin,
}: {
  packId: string | null;
  signedIn: boolean;
  onBack: () => void;
  onRequireLogin: () => void;
}) {
  const { t } = useTranslation();
  const [pack, setPack] = useState<PackDetail | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "missing" | "error">("loading");
  const [err, setErr] = useState<string | null>(null);
  const [active, setActive] = useState("overview");
  const contentRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!packId) {
      setState("missing");
      return;
    }
    let alive = true;
    setState("loading");
    api
      .getPack(packId)
      .then((p) => {
        if (!alive) return;
        setPack(p);
        setState("ready");
      })
      .catch((e) => {
        if (!alive) return;
        // 404 与取数失败是两件事：前者是「这个包不在」，后者是「这次没取到」。
        const msg = String((e as Error)?.message ?? e);
        if (/404|not found/i.test(msg)) setState("missing");
        else {
          setErr(msg);
          setState("error");
        }
      });
    return () => {
      alive = false;
    };
  }, [packId]);

  const sections = useMemo(() => sectionsFor(pack), [pack]);

  // 当前章节高亮：IntersectionObserver 而不是自己算 scrollTop —— sticky 左栏、
  // 长短不一的段落让手工计算很容易漂。
  useEffect(() => {
    if (state !== "ready") return;
    const root = contentRef.current;
    if (!root) return;
    const els = sections
      .map((s) => root.querySelector(`[data-section="${s.id}"]`))
      .filter((e): e is Element => !!e);
    if (els.length === 0) return;
    const io = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
        if (visible) setActive(visible.target.getAttribute("data-section") ?? "overview");
      },
      { rootMargin: "-20% 0px -60% 0px", threshold: 0 },
    );
    for (const el of els) io.observe(el);
    return () => io.disconnect();
  }, [state, sections]);

  const jump = useCallback((id: string) => {
    const el = contentRef.current?.querySelector(`[data-section="${id}"]`);
    el?.scrollIntoView({ behavior: "smooth", block: "start" });
    setActive(id);
  }, []);

  if (state === "missing") {
    return (
      <div className="p-8" data-testid="pack-page-missing">
        <p className="text-sm text-muted-foreground">{t("packPage.missing")}</p>
        <Button variant="outline" className="mt-4" onClick={onBack} data-testid="pack-page-back">
          ← {t("packPage.back")}
        </Button>
      </div>
    );
  }

  if (state === "error") {
    return (
      <div className="p-8" data-testid="pack-page-error">
        <p className="text-sm text-destructive">{t("packPage.error", { message: err ?? "" })}</p>
        <Button variant="outline" className="mt-4" onClick={onBack}>
          ← {t("packPage.back")}
        </Button>
      </div>
    );
  }

  if (state === "loading" || !pack) {
    return (
      <div className="p-8" data-testid="pack-page-loading">
        <p className="text-sm text-muted-foreground">{t("packPage.loading")}</p>
      </div>
    );
  }

  const m = pack.manifest ?? {};

  return (
    <div className="flex gap-6 p-6" data-testid="pack-page">
      {/* 左：章节导航（sticky） */}
      <nav className="hidden w-44 shrink-0 lg:block" aria-label={t("packPage.outline")}>
        <div className="sticky top-4 space-y-1" data-testid="pack-page-outline">
          {sections.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => jump(s.id)}
              data-testid={`pack-section-link-${s.id}`}
              aria-current={active === s.id ? "true" : undefined}
              className={`block w-full rounded-md px-3 py-1.5 text-left text-sm transition-colors ${
                active === s.id
                  ? "bg-primary/10 font-medium text-primary"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {t(s.labelKey)}
            </button>
          ))}
        </div>
      </nav>

      {/* 中：内容 */}
      <div className="min-w-0 flex-1" ref={contentRef} data-testid="pack-page-content">
        <button type="button" onClick={onBack} className="mb-4 text-sm text-primary hover:underline" data-testid="pack-page-back">
          ← {t("packPage.back")}
        </button>

        <header data-section="overview" className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight">{pack.name}</h1>
            {pack.badge && <Badge>{pack.badge}</Badge>}
            {pack.official && <Badge>{t("packPage.official")}</Badge>}
          </div>
          <p className="text-sm text-muted-foreground">
            {pack.authorEmail} · v{pack.version}
            {pack.publishedAt ? ` · ${new Date(pack.publishedAt).toLocaleDateString()}` : ""}
          </p>
          <p className="max-w-3xl text-sm leading-relaxed">{pack.description}</p>
        </header>

        <section data-section="roles" className="mt-8">
          <AgentSpecSheet
            variant="full"
            testIdPrefix="pack"
            badge={pack.badge ?? null}
            facade={pack.facade === true}
            official={pack.official === true}
            adopted={pack.adopted === true}
            roles={(m.agents ?? []).map((a) => ({
              id: a.id,
              name: a.name,
              persona: a.persona,
              serving: a.serving != null,
              rhythm: a.serving?.rhythm,
            }))}
            skills={m.skills ?? []}
            mcp={(m.mcpServers ?? []).map((r) => ({ ...r, totalTools: null }))}
            bindings={m.connector_bindings ?? []}
            pillars={(pack as { pillars?: SpecPillars | null }).pillars ?? null}
            team={(pack as { team?: SpecTeam | null }).team ?? null}
            skillHref={(name) => `/api/packs/${pack.id}/versions/${pack.version}/skills/${encodeURIComponent(name)}.md`}
          />
        </section>

        <section data-section="versions" className="mt-8" data-testid="pack-page-versions">
          <h2 className="mb-3 text-lg font-semibold">{t("packPage.sections.versions")}</h2>
          {/* 常驻 + 快照对比（pack-page 3.x）：把当前版 manifest 传进去，
              对比才有另一侧。 */}
          <PackVersionSection
            packId={pack.id}
            currentVersion={pack.version}
            currentManifest={(pack.manifest ?? null) as PackManifest | null}
          />
        </section>
      </div>

      {/* 右：订阅卡（sticky） */}
      <aside className="hidden w-64 shrink-0 xl:block">
        <div className="sticky top-4 rounded-lg border border-border p-4" data-testid="pack-page-subscribe">
          {signedIn ? <SubscribeCard pack={pack} /> : (
            <div data-testid="pack-page-login-required">
              <p className="text-sm text-muted-foreground">{t("packPage.loginToSubscribe")}</p>
              <Button className="mt-3 w-full" onClick={onRequireLogin}>
                {t("packPage.signIn")}
              </Button>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}

/** 订阅卡：登录后才有。未登录时整块被替换为说明行（不是置灰按钮）。 */
function SubscribeCard({ pack }: { pack: PackDetail }) {
  const { t } = useTranslation();
  const [subscribing, setSubscribing] = useState(false);
  const [report, setReport] = useState<string | null>(null);
  const [showWizard, setShowWizard] = useState(false);

  const subscribe = useCallback(async () => {
    setSubscribing(true);
    try {
      const sub = { packId: pack.id, version: pack.version };
      const { report: r } = await api.installPack(sub.packId, sub.version, false);
      setReport(r ? t("packPage.installed") : t("packPage.installed"));
    } catch (e) {
      setReport(String((e as Error)?.message ?? e));
    } finally {
      setSubscribing(false);
    }
  }, [pack.id, pack.version, t]);

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">
        {pack.pricing && pack.purchased !== true
          ? t("packPage.price", { price: pack.pricing.priceUsd.toFixed(2) })
          : t("packPage.free")}
      </p>
      <Button className="w-full" onClick={() => void subscribe()} disabled={subscribing} data-testid="pack-page-subscribe-btn">
        {subscribing ? t("common.loading") : t("packPage.subscribe")}
      </Button>
      {pack.manifest?.fleet && !showWizard && (
        <Button variant="outline" className="w-full" onClick={() => setShowWizard(true)} data-testid="pack-page-fleet-wizard-open">
          {t("packPage.castTeam")}
        </Button>
      )}
      {showWizard && <FleetTemplateWizard pack={pack} onCancel={() => setShowWizard(false)} onDone={() => setShowWizard(false)} />}
      {report && <p className="text-xs text-muted-foreground" data-testid="pack-page-report">{report}</p>}
    </div>
  );
}

export default PackDetailPage;
