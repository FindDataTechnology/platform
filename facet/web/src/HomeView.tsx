// HomeView.tsx — 工作台首页（#/home）。
//
// 这一页是这次 IA 收紧的落点：旧壳登录后落在「介绍页」，入口是一排功能名
// （对话 / 基础层 / 创作台 / 看板 / 舰队 / 权限），用户看不出"这里有什么可干"。
// 新首页只回答三个问题，并且每一条都由读面支撑：
//   1. 我这台宿主能打开哪些看板（平台面 / 各功能集）
//   2. 有哪些工作台样板（workbench-spec/1）
//   3. 能力铺在哪些领域、装了几个功能集
// 没有"最近用过"这类本地账本编出来的假序位——外壳没有那份数据。
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@platform/core/shared/components/ui/button";
import { EmptyState, ErrorState, Skeleton } from "@platform/core/shared/components/ui/states-kit";
import { Container } from "./Container";
import {
  boardHref,
  boardOpensNewTab,
  buildHomeFacts,
  domainHref,
  specHref,
  type HomeFacts,
  type SpecsPayloadLike,
} from "./home-model";
import type { DashboardPayloadLike, MyPacksPayloadLike, WorkbenchBoard } from "./pack-workbench-model";

type Face<T> = { ok: true; data: T } | { ok: false; reason: string };

async function readFace<T>(url: string, pick: (body: unknown) => T): Promise<Face<T>> {
  try {
    const res = await fetch(url, { credentials: "same-origin", cache: "no-store" });
    if (!res.ok) return { ok: false, reason: `http_${res.status}` };
    const body = (await res.json()) as unknown;
    return { ok: true, data: pick(body) };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message.slice(0, 80) : "network_error" };
  }
}

type HomeState =
  | { status: "loading" }
  | { status: "error"; reason: string }
  | { status: "ready"; facts: HomeFacts; failures: string[] };

const FACE_LABELS: Array<[string, string]> = [
  ["dashboards", "dashboards"],
  ["mypacks", "mypacks"],
  ["specs", "specs"],
  ["catalog", "catalog"],
  ["published", "abilities"],
];

export function HomeView({ email }: { email?: string }) {
  const { t } = useTranslation();
  const [state, setState] = useState<HomeState>({ status: "loading" });
  const [nonce, setNonce] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: nonce is the retry trigger
  useEffect(() => {
    let alive = true;
    setState({ status: "loading" });
    (async () => {
      const [dashboards, mypacks, specs, catalog, published] = await Promise.all([
        readFace<DashboardPayloadLike>("/api/dashboards", (body) => body as DashboardPayloadLike),
        readFace<MyPacksPayloadLike>("/api/mypacks", (body) => body as MyPacksPayloadLike),
        readFace<SpecsPayloadLike>("/api/workbench-specs", (body) => body as SpecsPayloadLike),
        readFace<unknown>("/api/ability-catalog", (body) => body),
        readFace<unknown>("/api/abilities", (body) => body),
      ]);
      if (!alive) return;
      if (!dashboards.ok && !mypacks.ok && !specs.ok && !catalog.ok && !published.ok) {
        setState({ status: "error", reason: dashboards.ok ? "unreachable" : dashboards.reason });
        return;
      }
      const facts = buildHomeFacts({
        dashboards: dashboards.ok ? dashboards.data : null,
        mypacks: mypacks.ok ? mypacks.data : null,
        specs: specs.ok ? specs.data : null,
        catalog: catalog.ok ? (catalog.data as never) : null,
        published: published.ok ? (published.data as never) : null,
      });
      const failures = FACE_LABELS.filter(([key]) =>
        key === "dashboards" ? !dashboards.ok
          : key === "mypacks" ? !mypacks.ok
            : key === "specs" ? !specs.ok
              : key === "catalog" ? !catalog.ok
                : !published.ok,
      ).map(([, label]) => label);
      setState({ status: "ready", facts, failures });
    })();
    return () => {
      alive = false;
    };
  }, [nonce]);

  const retry = useCallback(() => setNonce((n) => n + 1), []);

  const shellActions = (
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" onClick={() => { window.location.hash = "#/dashboards"; }}>
        {t("facetHome.actions.dashboards")}
      </Button>
      <Button size="sm" variant="outline" onClick={() => { window.location.hash = "#/abilities"; }}>
        {t("facetHome.actions.abilities")}
      </Button>
      <Button size="sm" variant="ghost" onClick={() => { window.location.hash = "#/packs"; }}>
        {t("facetHome.actions.packs")}
      </Button>
    </div>
  );

  return (
    <Container className="space-y-8 pb-10">
      {/* 壳层已经给好页内距（main p-6）；这里沿用 facet 其它面的一级标题
          字形，不再套第二层带滚动条的 PageShell——那会变成"滚动里再滚动"。 */}
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight" data-testid="facet-home-title">
            {t("facetHome.title")}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {email ? `${t("facetHome.greeting", { email })} · ` : ""}
            {t("facetHome.subtitle")}
          </p>
        </div>
        {shellActions}
      </header>
      {state.status === "loading" && <HomeSkeleton />}
      {state.status === "error" && (
        <ErrorState
          message={t("facetHome.error.load", { reason: state.reason })}
          data-testid="facet-home-error"
          onRetry={retry}
          retryLabel={t("common.retry")}
        />
      )}
      {state.status === "ready" && (
        <HomeBody facts={state.facts} failures={state.failures} />
      )}
    </Container>
  );
}

function HomeSkeleton() {
  return (
    <div className="space-y-6" data-testid="facet-home-skeleton">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {[0, 1, 2, 3].map((n) => (
          <Skeleton key={n} className="h-20 rounded-lg" />
        ))}
      </div>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {[0, 1, 2, 3, 4, 5].map((n) => (
          <Skeleton key={n} className="h-28 rounded-lg" />
        ))}
      </div>
    </div>
  );
}

const BOARD_PREVIEW = 9;

function HomeBody({ facts, failures }: { facts: HomeFacts; failures: string[] }) {
  const { t } = useTranslation();
  // 平台面（内建 + 图层）在这里逐块列出，最多九块；功能集的面在「已装功能集」
  // 里按 pack 汇总（点进去是按 pack 运营的画布），两种视角不重复铺同一批卡片。
  const platform = facts.model.platform;
  const groups = platform.length
    ? [{ id: "platform", title: "", boards: platform.slice(0, BOARD_PREVIEW) }]
    : [];
  const stats: Array<[string, number, string]> = [
    ["boards", facts.counts.boards, "#/dashboards"],
    ["specs", facts.counts.specs, "#/workbench"],
    ["abilities", facts.counts.abilities, "#/abilities"],
    ["domains", facts.counts.domains, "#/domains"],
  ];

  return (
    <>
      {failures.length > 0 && (
        <p
          className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning"
          data-testid="facet-home-partial"
          role="status"
        >
          {t("facetHome.partial", { faces: failures.map((face) => t(`facetHome.faces.${face}`)).join(" · ") })}
        </p>
      )}

      <section aria-label={t("facetHome.stats.label")} data-testid="facet-home-stats">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {stats.map(([key, count, href]) => (
            <a
              key={key}
              href={href}
              data-testid={`facet-home-stat-${key}`}
              className="rounded-lg border border-border px-4 py-3 transition-colors hover:border-primary/40 hover:bg-muted/40"
            >
              <div className="text-xs text-muted-foreground">{t(`facetHome.stats.${key}`)}</div>
              <div className="mt-1 text-2xl font-semibold tabular-nums">{count}</div>
            </a>
          ))}
        </div>
      </section>

      <section aria-label={t("facetHome.boards.title")} data-testid="facet-home-boards">
        <SectionHeading title={t("facetHome.boards.title")} hint={t("facetHome.boards.hint")} href="#/dashboards" cta={t("facetHome.boards.open")} />
        {platform.length > BOARD_PREVIEW && (
          <p className="mb-2 text-xs text-muted-foreground" data-testid="facet-home-boards-more">
            {t("facetHome.boards.more", { shown: BOARD_PREVIEW, total: platform.length })}
          </p>
        )}
        {groups.length === 0 ? (
          <EmptyState title={t("facetHome.boards.emptyTitle")} hint={t("facetHome.boards.emptyHint")} />
        ) : (
          <div className="space-y-5">
            {groups.map((group) => (
              <div key={group.id} className="space-y-2">
                {group.title && (
                  <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{group.title}</div>
                )}
                <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                  {group.boards.map((board) => (
                    <BoardCard key={board.key} board={board} />
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section aria-label={t("facetHome.packs.title")} data-testid="facet-home-packs">
        <SectionHeading title={t("facetHome.packs.title")} hint={t("facetHome.packs.hint")} href="#/packs?view=mine" cta={t("facetHome.packs.open")} />
        {facts.model.packs.length === 0 ? (
          <EmptyState title={t("facetHome.packs.emptyTitle")} hint={t("facetHome.packs.emptyHint")} />
        ) : (
          <div className="flex flex-wrap gap-2">
            {facts.model.packs.map((pack) => (
              <a
                key={pack.packId}
                href={`#/dashboards?pack=${encodeURIComponent(pack.packId)}`}
                data-testid={`facet-home-pack-${pack.packId}`}
                className="inline-flex items-center gap-2 rounded-md border border-border px-3 py-1.5 text-sm transition-colors hover:border-primary/40 hover:bg-muted/40"
              >
                <span className="font-medium">{pack.name}</span>
                <span className="text-xs text-muted-foreground">
                  {t("facetHome.packs.views", { count: pack.boards.length })}
                </span>
              </a>
            ))}
          </div>
        )}
      </section>
      <section aria-label={t("facetHome.specs.title")} data-testid="facet-home-specs">
        <SectionHeading title={t("facetHome.specs.title")} hint={t("facetHome.specs.hint")} />
        {facts.specs.length === 0 ? (
          <EmptyState title={t("facetHome.specs.emptyTitle")} hint={t("facetHome.specs.emptyHint")} />
        ) : (
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {facts.specs.map((spec) => (
              <a
                key={spec.id}
                href={specHref(spec)}
                data-testid={`facet-home-spec-${spec.id}`}
                className="group rounded-lg border border-border p-4 transition-colors hover:border-primary/40 hover:bg-muted/40"
              >
                <div className="flex items-start justify-between gap-2">
                  <h3 className="text-sm font-semibold leading-6">{spec.title}</h3>
                  <span className="shrink-0 rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground">
                    {spec.surface}
                  </span>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {t("facetHome.specs.meta", { groups: spec.groups })}
                </p>
                <code className="mt-2 block truncate font-mono text-[11px] text-muted-foreground">{spec.id}</code>
              </a>
            ))}
          </div>
        )}
      </section>

      <section aria-label={t("facetHome.abilities.title")} data-testid="facet-home-abilities">
        <SectionHeading title={t("facetHome.abilities.title")} hint={t("facetHome.abilities.hint")} href="#/abilities" cta={t("facetHome.abilities.open")} />
        {facts.domains.length === 0 ? (
          <EmptyState title={t("facetHome.abilities.emptyTitle")} hint={t("facetHome.abilities.emptyHint")} />
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {facts.domains.slice(0, 8).map((row) => (
              <li key={row.id}>
                <a
                  href={domainHref(row)}
                  data-testid={`facet-home-domain-${row.id}`}
                  className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm transition-colors hover:bg-muted/40"
                >
                  <span className="min-w-0 truncate">{row.label}</span>
                  <span className="shrink-0 tabular-nums text-xs text-muted-foreground">
                    {t("facetHome.abilities.count", { count: row.abilities })}
                  </span>
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>

    </>
  );
}

function SectionHeading({ title, hint, href, cta }: { title: string; hint: string; href?: string; cta?: string }) {
  return (
    <div className="mb-3 flex items-end justify-between gap-3">
      <div className="min-w-0">
        <h2 className="text-base font-semibold tracking-tight">{title}</h2>
        <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>
      </div>
      {href && cta && (
        <a href={href} className="shrink-0 text-xs font-medium text-primary hover:underline">
          {cta}
        </a>
      )}
    </div>
  );
}

function BoardCard({ board }: { board: WorkbenchBoard }) {
  const { t } = useTranslation();
  const href = boardHref(board);
  const newTab = boardOpensNewTab(board, href);
  const badge = board.source === "pack"
    ? board.packName || t("facetHome.sourcePack")
    : board.source === "layer"
      ? t("facetWorkbench.sourceLayer")
      : t("facetWorkbench.sourceBuiltin");
  return (
    <a
      href={href}
      data-testid={`facet-home-board-${board.key}`}
      target={newTab ? "_blank" : undefined}
      rel={newTab ? "noreferrer" : undefined}
      className="group rounded-lg border border-border p-4 transition-colors hover:border-primary/40 hover:bg-muted/40"
    >
      <div className="flex items-start justify-between gap-2">
        <h3 className="text-sm font-semibold leading-6">{board.title}</h3>
        <span className="shrink-0 rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground">
          {badge}
        </span>
      </div>
      {board.description && (
        <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{board.description}</p>
      )}
    </a>
  );
}

export default HomeView;
