// 我的发布 — the facet creator console (add-facet-content-management):
// the author surface for packs published from this viewer's identity —
// list, version history, unpublish, visibility, and publish-from-manifest.
// Version history renders through the shared PackVersionList (add-facet-
// version-history) — the same presentation the public detail view uses, so
// the two surfaces cannot drift. Cell-side authoring (drafts assembled from
// installed content) stays a 壹座 surface by design; cell install stays
// refused (INSTALL_IS_A_BASE_SURFACE). All copy is keyed (five locales,
// parity enforced — polish-facet-usability replaced the bilingual inline
// precedent).
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import * as api from "@platform/core/shared/lib/packs-api";
import type { PackSummary, MySubscription } from "@platform/core/shared/lib/packs-api";
import { Button } from "@platform/core/shared/components/ui/button";
import { Input } from "@platform/core/shared/components/ui/input";
import { PackVersionList } from "@platform/core/shared/components/packs/PackVersionList";
import { ChannelBindingSection } from "./ChannelBindingSection";
import { DashboardSection } from "./DashboardSection";

export function MineView() {
  const { t } = useTranslation();
  const [packs, setPacks] = useState<PackSummary[] | null>(null);
  const [subs, setSubs] = useState<MySubscription[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setError(null);
    try {
      const r = await api.listPacks({ author: "me", pageSize: 100 });
      setPacks(r.packs);
    } catch (err) {
      setPacks([]);
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // fix-facet-subscription-ui-honest 2.1: load my subscriptions list
  useEffect(() => {
    let live = true;
    api.listMySubscriptions()
      .then((r) => live && setSubs(r.subscriptions))
      .catch(() => live && setSubs([]));
    return () => { live = false; };
  }, []);

  const act = async (label: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
      setNotice(t("facetMine.done", { label }));
      await refresh();
    } catch (err) {
      setNotice(t("facetMine.failed", { label, message: (err as Error).message }));
    }
  };

  if (error)
    return (
      <div className="text-sm text-destructive space-y-2" data-testid="facet-mine-error">
        <p>{t("facetMine.errorLoad", { message: error })}</p>
        <Button variant="outline" size="sm" onClick={() => void refresh()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  if (!packs) return <MineSkeleton />;

  return (
    <section data-testid="facet-mine-view" className="space-y-4">
      <header>
        {/* The view's own page title is the h1 (one per view); everything below
            it — including the publish panel's heading — nests under it. */}
        <h1 className="text-2xl font-semibold tracking-tight">{t("facetMine.title")}</h1>
        <p className="text-xs text-muted-foreground mt-1">{t("facetMine.subtitle")}</p>
      </header>

      <ChannelBindingSection />
      {/* 两种看板不同名（add-facet-pack-dashboard-ia D6）：本节是壹座图表，
          pack 自带看板在「我的功能集」；互链在 DashboardSection 内。 */}
      <div data-testid="facet-mine-charts-boundary">
        <DashboardSection />
      </div>

      {/* 我的订阅 (fix-facet-subscription-ui-honest 2.1): 千面只记录订阅,
          不执行安装，所以需要独立的读面让用户看到已订阅的包。 */}
      <section data-testid="facet-mine-subscriptions" className="space-y-2">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">{t("facetMine.subscriptions.title")}</h2>
          <a
            href="https://platform.finddatatech.cloud/settings/packs"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-7 items-center text-xs text-primary hover:underline"
            data-testid="facet-mine-subscriptions-install-link"
          >
            {t("facetMine.subscriptions.installLink")}
          </a>
        </div>
        <p className="text-xs text-muted-foreground">{t("facetMine.subscriptions.hint")}</p>
        {subs && subs.length === 0 && (
          <p className="text-sm text-muted-foreground" data-testid="facet-mine-subscriptions-empty">
            {t("facetMine.subscriptions.empty")}
          </p>
        )}
        {subs && subs.length > 0 && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {subs.map((s) => (
              <div key={s.packId} data-testid={`facet-mine-sub-${s.packId}`} className="border border-border rounded-lg p-4 space-y-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <a href={`#/packs/${encodeURIComponent(s.packId)}`} className="inline-flex min-h-7 items-center font-medium text-foreground hover:underline" data-testid={`facet-mine-sub-name-${s.packId}`}>
                    {s.name}
                  </a>
                  <span className="text-xs text-muted-foreground">v{s.latestVersion}</span>
                </div>
                <p className="text-xs text-muted-foreground break-all">{s.packId}</p>
                <p className="text-xs text-muted-foreground" data-testid={`facet-mine-sub-date-${s.packId}`}>
                  {t("facetMine.subscriptions.subscribedAt", { date: new Date(s.subscribedAt).toLocaleDateString() })}
                </p>
              </div>
            ))}
          </div>
        )}
      </section>

      {notice && (
        <p data-testid="facet-mine-notice" className="text-xs text-muted-foreground border border-border rounded-md px-3 py-2">
          {notice}
        </p>
      )}

      {packs.length === 0 && (
        <div className="text-sm text-muted-foreground space-y-1" data-testid="facet-mine-empty">
          <p>{t("facetMine.empty")}</p>
          <p className="text-xs">
            {t("facetMine.emptyGuide")}
            <a
              className="inline-flex min-h-7 items-center align-middle underline hover:text-foreground ml-1"
              href="https://github.com/FindDataTechnology/platform/blob/main/docs/creating-packs.md"
              target="_blank"
              rel="noopener noreferrer"
              data-testid="facet-mine-creating-guide"
            >
              docs/creating-packs.md
            </a>
          </p>
          {/* The empty state names where the next action happens, not just
              that there is nothing here (facet-platform: actionable empty). */}
          <a
            href="#/studio"
            className="inline-flex min-h-7 items-center text-xs underline underline-offset-2 hover:text-foreground"
            data-testid="facet-mine-empty-next"
          >
            {t("facetMine.emptyNext")}
          </a>
        </div>
      )}

      {/* Tiles, not one full-width column (facet-platform: listing surfaces
          use the responsive ladder instead of one full-width column). It stops
          at two columns, unlike the market's sm:2/lg:3/xl:4: an author row
          carries an expandable version table and two controls, so a third
          column would squeeze the nested table into a card too narrow to read. */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {packs.map((p) => (
          <div key={p.id} data-testid={`facet-mine-row-${p.id}`} className="border border-border rounded-lg p-4 space-y-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="font-medium text-foreground">{p.name}</span>
              <span className="text-xs text-muted-foreground">
                v{p.version} · {p.visibility === "private" ? t("facetMine.private") : t("facetMine.public")}
                {p.unlisted ? ` · ${t("facetMine.unlisted")}` : ""}
                {p.category ? ` · ${p.category}` : ""}
              </span>
            </div>
            <p className="text-xs text-muted-foreground break-all">{p.id}</p>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                title={p.unlisted ? t("facetMine.unpublishNote") : undefined}
                onClick={() =>
                  void act(
                    p.unlisted ? t("facetMine.unpublishNote") : t("facetMine.unpublish"),
                    () => (p.unlisted ? Promise.resolve() : api.unpublishPack(p.id)),
                  )
                }
                disabled={p.unlisted}
              >
                {t("facetMine.unpublish")}
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void act(t("facetMine.visibility"), () => api.setPackVisibility(p.id, p.visibility === "private" ? "public" : "private"))}
              >
                {p.visibility === "private" ? t("facetMine.makePublic") : t("facetMine.makePrivate")}
              </Button>
            </div>
            <PackVersionList packId={p.id} testId={`facet-mine-versions-${p.id}`} />
          </div>
        ))}
      </div>

      <PublishFromManifest onPublished={() => void refresh()} />
    </section>
  );
}

/** Structural skeleton matching a loaded row: title + meta + id + two controls + version strip. */
function MineSkeleton() {
  return (
    <section className="space-y-4" data-testid="facet-mine-skeleton">
      <div className="h-6 w-36 animate-pulse rounded bg-muted" />
      {/* Same grid as the loaded list — a skeleton that stacks while the data
          tiles makes the page jump when it lands (DESIGN.md §8). */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {[0, 1].map((i) => (
          <div key={i} className="border border-border rounded-lg p-4 space-y-2">
            <div className="flex items-center justify-between">
              <div className="h-4 w-32 animate-pulse rounded bg-muted" />
              <div className="h-4 w-44 animate-pulse rounded bg-muted" />
            </div>
            <div className="h-3 w-64 animate-pulse rounded bg-muted" />
            <div className="flex gap-2">
              <div className="h-7 w-20 animate-pulse rounded-md bg-muted" />
              <div className="h-7 w-24 animate-pulse rounded-md bg-muted" />
            </div>
            <div className="h-8 w-full animate-pulse rounded bg-muted" />
          </div>
        ))}
      </div>
    </section>
  );
}

function PublishFromManifest({ onPublished }: { onPublished: () => void }) {
  const { t } = useTranslation();
  const [manifest, setManifest] = useState("");
  const [packId, setPackId] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setResult(null);
    try {
      let parsed: unknown;
      try {
        parsed = JSON.parse(manifest);
      } catch {
        throw new Error(t("facetMine.notJson"));
      }
      const r = await api.publishPack({ packId: packId.trim() || null, manifest: parsed as never });
      setResult(t("facetMine.publishedResult", { id: r.id, version: r.version }));
      setManifest("");
      setPackId("");
      onPublished();
    } catch (err) {
      const e = err as Error & { body?: { errors?: { error: string }[] } };
      const details = e.body?.errors?.map((x) => x.error).join("；") ?? "";
      setResult(t("facetMine.publishFailed", { message: `${e.message}${details ? ` — ${details}` : ""}` }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="border border-border rounded-lg p-4 space-y-2" data-testid="facet-mine-publish">
      <h3 className="text-sm font-semibold">{t("facetMine.publishTitle")}</h3>
      <p className="text-xs text-muted-foreground">{t("facetMine.publishHint")}</p>
      <p className="text-xs text-muted-foreground" data-testid="facet-mine-publish-cli-hint">
        {t("facetMine.publishCliHint")}
        <code className="mx-1 px-1 rounded bg-muted font-mono">facet publish &lt;{t("facetMine.packIdWord")}&gt; --from {typeof window !== "undefined" ? window.location.origin : "<你的实例>"}</code>
      </p>
      <Input
        value={packId}
        onChange={(e) => setPackId(e.target.value)}
        placeholder={t("facetMine.publishIdPlaceholder")}
        data-testid="facet-mine-publish-id"
      />
      <textarea
        value={manifest}
        onChange={(e) => setManifest(e.target.value)}
        rows={8}
        placeholder='{ "name": "…", "skills": [...], "mcpServers": [...], "agents": [...] }'
        className="w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs"
        data-testid="facet-mine-publish-manifest"
      />
      <div className="flex items-center gap-2">
        <Button size="sm" disabled={busy || !manifest.trim()} onClick={() => void submit()} data-testid="facet-mine-publish-submit">
          {busy ? t("facetMine.publishing") : t("facetMine.publish")}
        </Button>
        {result && (
          <span className="text-xs text-muted-foreground break-all" data-testid="facet-mine-publish-result">
            {result}
          </span>
        )}
      </div>
    </div>
  );
}
