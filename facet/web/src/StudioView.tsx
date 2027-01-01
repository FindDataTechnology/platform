// Studio face host (add-supply-studio-migration 1.6): the three-pane creation
// surface moves to the supply domain — this shell wraps the single-sourced
// AgentStudioPage (imported through the `@` alias into web/src, zero copy)
// with a MemoryRouter so the page's react-router hooks (useSearchParams for
// the ?new/?doc/?fork deep links, useNavigate) resolve against the deep-link
// query the hash view carries in. Runtime-domain affordances the page renders
// for a signed-in 壹座 session (deploy actions hitting /api/mypacks + from-
// template) answer honestly on this host: the API plane replies 501 guided
// (pack-marketplace v1 scope) and the deploy dialog's honest-boundary wording
// covers the run-domain account requirement (spec: 部署动作的诚实边界).
//
// Routing (overhaul-facet-shell-ia-and-space D4): the router is scoped — a
// route table holding the creation face and nothing else. Before it, the page
// mounted with no table at all, so its own back/team/market navigations were
// silent no-ops on this host (supply-studio: 不存在静默无操作). Every
// destination leaves through `handleNavigate`: run-domain targets open real
// links to 壹座, 壹座-page targets become the host's own view change, and only
// the creation face's own ?doc= deep links stay inside the local router.
//
// Chat store: the page reads the model roster for the judge-model picker; on
// the facet host no chat plane feeds it, so the roster stays empty and the
// judge lane resolves through the deployment env route (LLM_BASE_URL route —
// same posture the 壹座 cell processes already run with an empty roster).
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { AgentStudioPage } from "@platform/core/shared/pages/AgentStudioPage";
import { Button } from "@platform/core/shared/components/ui/button";
import { useAuthStoreShim } from "./studioAuthShim";

const QUERY_KEYS = ["new", "doc", "fork", "prompt"];

// The run domain (壹座) origin for the optional "open on platform" exit
// (facet-owns-its-fleets D5). Casting no longer opens it automatically: the
// user lands in this domain's own team management and may choose the platform
// as a secondary action.
const RUN_ORIGIN = import.meta.env.VITE_RUN_ORIGIN ?? "https://platform.finddatatech.cloud";

/** Extract the studio deep-link query (?new=agent&doc=&fork=&prompt=) from the hash
 * fragment: `#/studio?doc=bp_x` → `?doc=bp_x`. Unknown keys are dropped —
 * the page's own deep-link contract (supply-studio 深链契约) is the only
 * surface this host forwards. */
export function studioQueryFromHash(hash: string): string {
  const idx = hash.indexOf("?");
  if (idx < 0) return "";
  const params = new URLSearchParams(hash.slice(idx + 1));
  const out = new URLSearchParams();
  for (const key of QUERY_KEYS) {
    const v = params.get(key);
    if (v) out.set(key, v);
  }
  const s = out.toString();
  return s ? `?${s}` : "";
}

export function StudioView({ onExit, onOpenFleets }: { onExit?: () => void; onOpenFleets?: (fleetId?: string) => void } = {}) {
  // Hook call (add-supply-studio-migration 1.6): the shim mirrors the facet
  // session into the shared auth store. It was previously rendered as
  // `<useAuthStoreShim />` — lowercase JSX is a DOM tag to React, so the
  // mount effect never ran; call it as the hook it is.
  useAuthStoreShim();
  const { t } = useTranslation();
  const query = studioQueryFromHash(window.location.hash);
  // The cast handoff result (facet-owns-its-fleets D5): after "deploy team" we
  // stay in this domain and offer "进入团队管理". The platform exit below is a
  // SECONDARY action the user must click — casting never opens a window.
  const [cast, setCast] = useState<{ castPackId: string; castPackVersion: number | null } | null>(null);
  // from-pack landing state (facet-fleet-from-cast): "进入团队管理" no longer
  // lands on an empty shell — it lands the pack's编制 as this domain's fleet
  // first, then navigates to it. A failure is shown in place, never a silent
  // empty fleet.
  const [landing, setLanding] = useState(false);
  const [landErr, setLandErr] = useState<string | null>(null);

  const enterFleet = async () => {
    if (!cast) return;
    setLandErr(null);
    setLanding(true);
    try {
      const r = await fetch("/api/fleets/from-pack", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ packId: cast.castPackId, version: cast.castPackVersion ?? undefined }),
      });
      const body = (await r.json().catch(() => ({}))) as {
        fleet?: { id?: string; sourcePackVersion?: number | null };
        error?: string;
        deduped?: boolean;
        staleSource?: { fleetPackVersion: number; latestPackVersion: number } | null;
      };
      if (!r.ok || !body.fleet?.id) {
        setLandErr(body.error || t("facetShell.cast.landFailed", { status: r.status }));
        return;
      }
      // Drift (facet-fleet-source-tracking 3.4): re-deploy hit an existing fleet
      // whose source pack moved ahead. Do NOT silently jump — the source has a
      // newer version; ask the owner to keep their edits (default) or rebuild
      // structure from the new version (explicit, destructive).
      if (body.staleSource) {
        const { fleetPackVersion, latestPackVersion } = body.staleSource;
        const rebuild = window.confirm(
          t("facetShell.cast.rebuildConfirm", { fleet: fleetPackVersion, latest: latestPackVersion }),
        );
        if (rebuild) {
          const rr = await fetch("/api/fleets/from-pack", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ packId: cast.castPackId, rebuild: true }),
          });
          const rb = await rr.json().catch(() => ({}));
          if (!rr.ok) {
            setLandErr(rb.error || t("facetShell.cast.rebuildFailed", { status: rr.status }));
            return;
          }
        }
      }
      onOpenFleets?.(body.fleet.id);
    } catch (err) {
      setLandErr((err as Error).message || t("facetShell.cast.landFailedGeneric"));
    } finally {
      setLanding(false);
    }
  };

  /** Host-owned exit (4.1): the cast lands here. No window, no fleet mutation —
   *  management happens in this domain's own team surface, the platform is a
   *  click away only. */
  const onCastHere = (doc: { castPackId?: string | null; castPackVersion?: number | null }) => {
    setCast({ castPackId: doc.castPackId ?? "", castPackVersion: doc.castPackVersion ?? null });
  };

  /** Claim a destination that has no page on this host. Returns false for the
   *  creation face's own doc deep links, which the local table serves. */
  const handleNavigate = (to: string): boolean => {
    // The ONE cross-domain exit (4.2): a run-domain team or the cast handoff is
    // opened on 壹座 only when the user asks for it, never automatically.
    if (to.startsWith("/fleets/") || to.startsWith("/packs?deployCastPack=")) {
      window.open(`${RUN_ORIGIN}${to}`, "_blank", "noopener,noreferrer");
      return true;
    }
    // 壹座's own pages — the market is this host's packs view.
    // fix-agent-document-emit D3: an emit/secondary action may name ONE pack
    // (`/agents/<id>`) — that maps to this host's detail view `#/packs/<id>`,
    // not a bare exit-to-list (the user asked to see the entry just published).
    if (to.startsWith("/agents/")) {
      const id = to.slice("/agents/".length).split(/[?#]/)[0];
      if (id) {
        window.location.hash = `#/packs/${encodeURIComponent(decodeURIComponent(id))}`;
        return true;
      }
    }
    if (to.startsWith("/agents")) {
      onExit?.();
      return true;
    }
    return false;
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col h-full" data-testid="facet-studio-face">
      {/* The workspace is full-bleed by contract (one chrome layer), so the
          page title rides as an accessible heading rather than a second bar. */}
      <h1 className="sr-only">{t("facetShell.entries.studio")}</h1>
      {cast ? (
        <div className="flex flex-wrap items-center gap-3 border-b border-border bg-muted/40 px-4 py-2" data-testid="facet-cast-landed">
          <span className="text-sm text-foreground">{t("facetShell.cast.landed")}</span>
          <Button size="sm" onClick={() => void enterFleet()} disabled={landing} data-testid="facet-cast-manage">
            {landing ? t("facetShell.cast.landing") : t("facetShell.cast.enterFleets")}
          </Button>
          {landErr ? (
            <span className="text-xs text-destructive" data-testid="facet-cast-manage-error">
              {landErr}
            </span>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            onClick={() =>
              handleNavigate(
                `/packs?deployCastPack=${encodeURIComponent(cast.castPackId)}${cast.castPackVersion ? `&v=${cast.castPackVersion}` : ""}`,
              )
            }
            data-testid="facet-cast-open-platform"
          >
            {t("facetShell.cast.openPlatform")}
          </Button>
        </div>
      ) : null}
      <MemoryRouter initialEntries={[`/studio${query}`]}>
        {/* Scoped route table: the creation face only. Nothing else on this
            host can be reached by a borrowed view's navigation. */}
        <Routes>
          <Route
            path="/studio"
            element={
              <AgentStudioPage
                runOrigin={RUN_ORIGIN}
                onExit={onExit}
                onNavigate={handleNavigate}
                // The host claims the deploy action so the cast lands here.
                onDeployTeam={onCastHere}
              />
            }
          />
        </Routes>
      </MemoryRouter>
    </div>
  );
}
