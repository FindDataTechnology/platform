// The mechanism-first intro view, served at the hash root `#/` (facet-platform
// spec: "The facet web shell carries a product intro view"). It describes what
// the product itself does — what a pack holds, why subscribing and installing
// are two acts, how snapshots work, and the three install paths — not the
// product-line family (that lives in the footer). Static: no market or catalog
// live data, no loading states. Copy is fully keyed (five locales, parity
// enforced); the CLI command is a constant from cliFacts, never re-typed.
//
// Two sections carry what the mechanisms are FOR (facet-shell-entry-and-
// narrative): the team-template section (a pack can be a fleet of scheduled
// posts) and the creation-path section (the studio's four stages, with the
// human's adoption named as the gate). Without them the page explained the
// packaging and never the outcome — a visitor could not tell that this market
// also sells teams, or that they can build one here.
import { useTranslation } from "react-i18next";
import { TeamTemplatesSection, CreationPathSection } from "./EntrySections";
import { FACET_HELP_COMMAND, FACET_INSTALL_COMMAND, FACET_TARGETS } from "./cliFacts";

const CARDS = ["contents", "install", "version"] as const;
/** The team-template section's feature rows: a fleet's declaration surface. */

/** One node→node edge row: [node] —edge→ [node], with an optional note under the edge. */
function PathRow({
  from,
  edge,
  to,
  note,
}: {
  from: "creator" | "market";
  edge: "edgePublish" | "edgeSubscribe" | "edgeCli";
  to: "market" | "platform" | "editors";
  note?: "edgeSubscribeNote" | "edgeCliNote";
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2">
      <span className="shrink-0 rounded-md border border-border bg-background px-2.5 py-1 text-xs font-medium">
        {t(`facetIntro.pathGraph.${from}`)}
      </span>
      <span className="shrink-0 text-xs text-muted-foreground">
        <span aria-hidden className="mr-1">—</span>
        {t(`facetIntro.pathGraph.${edge}`)}
        <span aria-hidden className="ml-1">→</span>
      </span>
      <span className="shrink-0 rounded-md border border-primary/40 bg-primary/10 px-2.5 py-1 text-xs text-primary">
        {t(`facetIntro.pathGraph.${to}`)}
      </span>
      {note && (
        <span className="text-xs text-muted-foreground sm:ml-1">
          {t(`facetIntro.pathGraph.${note}`)}
        </span>
      )}
    </div>
  );
}

export function ProductIntroSection({ signedIn = false }: { signedIn?: boolean } = {}) {
  const { t, i18n } = useTranslation();
  const lang = (i18n.resolvedLanguage ?? i18n.language ?? "").toLowerCase();
  const lineUrl = lang.startsWith("zh")
    ? "https://www.finddatatech.cloud/zh/products/facet/"
    : "https://www.finddatatech.cloud/products/facet/";

  return (
    <div className="space-y-10">
      {/* Hero + path figure share the first screen: the copy keeps a reading
          measure on the left, the three-node graph fills the right. Capping the
          whole page at 768px (the pre-overhaul shape) left half a 1920 screen
          empty on both sides while the figure wrapped in the narrow column. */}
      <section className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,30rem)] lg:items-start">
        <div>
          {/* 降为 h2：入口页的 h1 是 hero（entryPlaza.hero.title）。一个页面只能有一个 h1 ——
              2026-11-21 浏览器实测 h1count=2。 */}
          <h2 className="text-lg font-semibold tracking-tight">{t("facetIntro.title")}</h2>
          <p className="mt-3 max-w-3xl text-sm text-muted-foreground">{t("facetIntro.subtitle")}</p>
          <p className="mt-2 text-xs text-muted-foreground">{t("facetIntro.factRow")}</p>
          <div className="mt-6 flex flex-wrap gap-3">
            <a
              href="#/packs"
              data-testid="intro-cta-packs"
              className="rounded-md bg-primary px-4 py-2 text-sm text-primary-foreground transition-opacity hover:opacity-90"
            >
              {t("facetIntro.ctaPacks")}
            </a>
            <a
              href="#/mcp"
              data-testid="intro-cta-mcp"
              className="rounded-md border border-border px-4 py-2 text-sm transition-colors hover:bg-muted"
            >
              {t("facetIntro.ctaMcp")}
            </a>
          </div>

          <div className="mt-8">
            <h2 className="text-sm font-semibold">{t("facetIntro.quickTitle")}</h2>
            <pre className="mt-3 overflow-x-auto rounded-lg border border-border bg-muted/40 p-4 text-xs">
              <code>{`${FACET_INSTALL_COMMAND} ${t("facetIntro.quickArg")}`}</code>
            </pre>
            <p className="mt-2 text-xs text-muted-foreground">
              {t("facetIntro.quickNote")} {t("facetIntro.quickHelpPrefix")}{" "}
              <code className="rounded bg-muted px-1 py-0.5 font-mono whitespace-nowrap">{FACET_HELP_COMMAND}</code>
            </p>
            {/* Which editors, rendered from cliFacts (the CLI's own table), not
                typed into five locale files: the target list is the CLI's
                contract, so it has one source and the copy cannot claim an
                editor the CLI cannot install into. Naming them is not a "count"
                under the spec — see the intro requirement's facts clause. */}
            <p className="mt-2 text-xs text-muted-foreground" data-testid="intro-targets">
              {t("facetIntro.targetsLabel")}{" "}
              <span className="font-mono">{FACET_TARGETS.map((x) => x.id).join(" · ")}</span>
            </p>
          </div>
        </div>

        <div>
          <h2 className="text-sm font-semibold">{t("facetIntro.pathTitle")}</h2>
          {/* Path figure (polish-facet-usability): the ASCII text lines became a
              three-node graph. Fully static, copy keyed, mobile-wrappable — the
              flex layout is the diagram; no SVG asset, no live data. */}
          <div className="mt-3 rounded-lg border border-border bg-muted/40 p-4 space-y-4">
            <PathRow from="creator" edge="edgePublish" to="market" />
            <div className="pl-4 sm:pl-6 space-y-3 border-l-2 border-border">
              <PathRow from="market" edge="edgeSubscribe" to="platform" note="edgeSubscribeNote" />
              <PathRow from="market" edge="edgeCli" to="editors" note="edgeCliNote" />
            </div>
          </div>
        </div>
      </section>

      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {CARDS.map((card) => (
          <div key={card} className="rounded-lg border border-border p-4">
            <h2 className="text-sm font-semibold">{t(`facetIntro.card.${card}.title`)}</h2>
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
              {t(`facetIntro.card.${card}.body`)}
            </p>
          </div>
        ))}
      </section>

      {/* 两段产品叙事已抽到 EntrySections（merge-plaza-into-facet-entry 3.1）：
          入口页与这里共用同一个组件，文案不分叉。两段都无条件渲染——
          团队模板不能因为"不是每个包都是团队"就消失；创作路径必须点名人的
          采用是唯一闸门，否则创作台会读成「AI 替你写完」。 */}
      <TeamTemplatesSection />
      <CreationPathSection signedIn={signedIn} />

      <a
        className="inline-flex min-h-7 items-center text-xs text-muted-foreground underline hover:text-foreground"
        href={lineUrl}
        target="_blank"
        rel="noopener noreferrer"
      >
        {t("facetIntro.lineLink")}
      </a>
    </div>
  );
}