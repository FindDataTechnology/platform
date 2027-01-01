// ── 知验台资源主视图（openspec: bench-contract-parity §3 / facet-bench-resources）──
//
// 千面是知验台数据的**客户主视图**：已发布本体 + 覆盖率 + 按可见性裁剪。这个组件
// 只做三件事——取数、把 payload 交给共享投影、把投影结果画成卡片。判定一行都不在
// 这里：可见性裁剪、覆盖率换算、新鲜度都在 `lib/bench-resources.ts`（纯函数，
// `node --test` 直接测）。理由见该文件头：`.tsx` 在 Node 里 import 不了，判定住在
// 组件里就等于「只能靠眼看」。
//
// 未接入不是空表：没配置 `VITE_BENCH_BASE_URL`（standalone 主机）时，
// `resolveBenchOverviewUrl` 返回 null，这里**不发请求**，如实说「未接入」。
// 空列表与「连不上」对读的人是相反的结论，不能画成同一个空。
//
// 视觉契约（facet/web/DESIGN.md）：不新造第二个视觉体系。卡片沿用入口页既有的
// 版式（section `rounded-lg border border-border p-6`，卡 `rounded-md border
// border-border/60 bg-muted/30 px-3 py-2`，与「1. 素材有什么」同款）+ 语义字号阶梯
// （正文 text-sm，脚注 text-xs ≥12px）；徽标复用共享 `StatusPill`，不另画一套 pill。

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { StatusPill } from "@platform/core/shared/components/ui/status-pill";
import {
  coveragePercent,
  projectBenchOverview,
  resolveBenchOverviewUrl,
  type BenchDomainCard,
  type BenchResourcesView,
  type BenchVisibility,
} from "./lib/bench-resources";

// 五语 chrome：en 全量；es/fr/ja 按平台「不机翻」纪律回填 zh 源（同
// CapabilityDomainsSection / site-plaza 的既有做法）。
const ZH = {
  title: "知验台 · 已发布本体",
  lead: "公开的本体快照：每域一卡，给出已发布概念数、覆盖率与新鲜度；只列已发布的域。",
  notConnected: "未接入知验台（未配置 VITE_BENCH_BASE_URL）——这里不显示任何占位读数。",
  loading: "读取中…",
  unavailable: "知验台暂不可达；读数留空，不估计。",
  empty: "知验台暂无已发布的本体域。",
  publishedAt: "发布",
  version: "版本",
  entities: "概念",
  relations: "关系",
  coverage: "覆盖率",
  coverageMissing: "未取得",
  stale: "陈旧",
  fresh: "新鲜",
  ageUnknown: "时间未知",
  hidden: (n: number) => `另有 ${n} 个域需登录后可见`,
  visibility: { public: "公开", login: "需登录", private: "私有" } as Record<BenchVisibility, string>,
};
const CHROME = {
  zh: ZH,
  en: {
    title: "Bench · published ontologies",
    lead: "Public ontology snapshots: one card per domain with published concept count, coverage and freshness. Published domains only.",
    notConnected: "Bench is not connected (VITE_BENCH_BASE_URL unset) — no placeholder readings are shown.",
    loading: "Loading…",
    unavailable: "Bench is unreachable; readings stay blank rather than estimated.",
    empty: "Bench has no published ontology domain yet.",
    publishedAt: "Published",
    version: "Version",
    entities: "Concepts",
    relations: "Relations",
    coverage: "Coverage",
    coverageMissing: "Not available",
    stale: "Stale",
    fresh: "Fresh",
    ageUnknown: "Age unknown",
    hidden: (n: number) => `${n} more domain(s) need sign-in`,
    visibility: { public: "Public", login: "Sign-in", private: "Private" } as Record<BenchVisibility, string>,
  },
  es: ZH, fr: ZH, ja: ZH,
};

type Chrome = (typeof CHROME)["zh"];

function chrome(locale: string): Chrome {
  const want = String(locale || "en").toLowerCase();
  return (CHROME as Record<string, Chrome>)[want] ?? (CHROME as Record<string, Chrome>)[want.split("-")[0]] ?? CHROME.zh;
}

/**
 * 可见性徽标用共享 StatusPill 的既有词表（`StatusKind` 是固定的六个），不新造
 * 第二个 pill：
 *   public  → neutral（没什么特别）
 *   login   → waiting（读的人要动一下：登录）
 *   private → paused （刻意不对外，不是「读不到」—— unknown 的虚线语义是后者）
 */
//: 三个值都在 StatusPill 的 StatusKind 词表里；就地声明字面量，少一层类型依赖。
const VISIBILITY_STATUS: Record<BenchVisibility, "neutral" | "waiting" | "paused"> = {
  public: "neutral",
  login: "waiting",
  private: "paused",
};

function num(n: number | null): string {
  return n === null ? "—" : String(n);
}

function DomainCard({ card, c }: { card: BenchDomainCard; c: Chrome }) {
  return (
    <article
      className="rounded-md border border-border/60 bg-muted/30 px-3 py-2"
      data-testid={`facet-bench-domain-${card.key}`}
    >
      <header className="flex items-baseline justify-between gap-2">
        <h3 className="text-sm font-medium">{card.title}</h3>
        <StatusPill status={VISIBILITY_STATUS[card.visibility]} label={c.visibility[card.visibility]} />
      </header>
      <dl className="mt-2 grid grid-cols-3 gap-2 text-xs text-muted-foreground">
        <div>
          <dt>{c.entities}</dt>
          <dd className="font-mono text-foreground" data-testid={`facet-bench-entities-${card.key}`}>
            {num(card.entities)}
          </dd>
        </div>
        <div>
          <dt>{c.coverage}</dt>
          <dd className="font-mono text-foreground" data-testid={`facet-bench-coverage-${card.key}`}>
            {coveragePercent(card.coverage) ?? c.coverageMissing}
          </dd>
        </div>
        <div>
          <dt>{c.relations}</dt>
          <dd className="font-mono text-foreground">{num(card.relations)}</dd>
        </div>
      </dl>
      <p className="mt-2 text-xs text-muted-foreground">
        {card.asOf ? `${c.publishedAt} ${card.asOf} · ${c.version} ${card.version ?? "—"}` : `${c.ageUnknown}`}
        {card.stale === true && <span className="ml-2">· {c.stale}</span>}
        {card.stale === false && <span className="ml-2">· {c.fresh}</span>}
      </p>
    </article>
  );
}

export function BenchResourcesSection({ signedIn = false }: { signedIn?: boolean }) {
  const { i18n } = useTranslation();
  const locale = (i18n.resolvedLanguage ?? i18n.language ?? "en").toLowerCase();
  const c = chrome(locale);
  const [state, setState] = useState<"loading" | "ready" | "unavailable" | "not-connected">("loading");
  const [view, setView] = useState<BenchResourcesView>({ state: "empty" });

  const refresh = useCallback(async () => {
    const url = resolveBenchOverviewUrl(import.meta.env, window.location.origin);
    if (!url) {
      // 未接入：不发请求（standalone 主机上没有这条路由，请求只会换来一次 404）。
      setState("not-connected");
      return;
    }
    try {
      const res = await fetch(url, { credentials: "include" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setView(projectBenchOverview(await res.json(), { signedIn, locale }));
      setState("ready");
    } catch {
      setState("unavailable");
    }
  }, [signedIn, locale]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return (
    <section
      className="rounded-lg border border-border p-6"
      data-testid="facet-bench-resources"
    >
      <h2 className="text-lg font-semibold">{c.title}</h2>
      <p className="mt-2 max-w-3xl text-sm leading-relaxed text-muted-foreground">{c.lead}</p>

      {state === "not-connected" ? (
        <p className="mt-3 text-sm text-muted-foreground" data-testid="facet-bench-resources-not-connected">
          {c.notConnected}
        </p>
      ) : state === "unavailable" ? (
        <p className="mt-3 text-sm text-muted-foreground" data-testid="facet-bench-resources-unavailable">
          {c.unavailable}
        </p>
      ) : state === "loading" ? (
        <p className="mt-3 text-sm text-muted-foreground">{c.loading}</p>
      ) : view.state === "empty" ? (
        <p className="mt-3 text-sm text-muted-foreground" data-testid="facet-bench-resources-empty">
          {c.empty}
        </p>
      ) : view.state === "ok" ? (
        <>
          <div
            className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3"
            data-testid="facet-bench-domain-list"
          >
            {view.domains.map((card) => (
              <DomainCard key={card.key} card={card} c={c} />
            ))}
          </div>
          {view.hiddenByVisibility > 0 && (
            <p className="mt-3 text-xs text-muted-foreground" data-testid="facet-bench-hidden">
              {c.hidden(view.hiddenByVisibility)}
            </p>
          )}
        </>
      ) : null}
    </section>
  );
}
