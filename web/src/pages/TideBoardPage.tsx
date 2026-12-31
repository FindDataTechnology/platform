// TideBoardPage — 壹座's mount of the shared Tide human console.
//
// The console (attention / agents / lanes / stories / evidence / mappings /
// activity / config + task intervention) is the SAME component FACET renders
// at #/tide (packages/core/src/shared/components/tide/HumanBoardView.tsx).
// 壹座 only adapts routing: Base uses path routes, so the active sub-view rides
// `?view=` instead of FACET's `#/tide?view=`. The legacy flat task ledger stays
// reachable at `?view=tasks` until the console replaces it everywhere.
//
// Tunnel: all data goes same-origin through /api/tide/*. The cell/gateway
// proxies that prefix to TIDE_BOARD_URL (server.js local, gateway facet proxy
// hosted); the browser never talks to a cluster-internal board address.

import { useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { PageShell } from "@ds/blocks/page-shell";
import { EmptyState } from "@ds/blocks/states-kit";
import { useAppConfig } from "@/hooks/useAppConfig";
import { HumanBoardView, type FleetView } from "@platform/core/shared/components/tide/HumanBoardView";
import { TideTaskBoard } from "./TideTaskBoard";

const FLEET_VIEWS: readonly FleetView[] = [
  "attention",
  "agents",
  "lanes",
  "stories",
  "activity",
  "config",
  "evidence",
  "mappings",
];

function viewOf(raw: string | null): FleetView | "tasks" {
  if (raw === "tasks") return "tasks";
  return FLEET_VIEWS.includes(raw as FleetView) ? (raw as FleetView) : "attention";
}

export function TideBoardPage() {
  const { t } = useTranslation();
  const config = useAppConfig();
  const [searchParams, setSearchParams] = useSearchParams();
  const view = viewOf(searchParams.get("view"));
  const configured = Boolean(String(config?.tideBoardUrl ?? "").trim());

  // Legacy deep links from Communication Center (`/tide?change=<id>`) address
  // the flat ledger's change filter. Keep them landing on that table instead
  // of silently dropping the filter in the console.
  if (view === "tasks" || searchParams.has("change")) return <TideTaskBoard />;

  const navigate = (next: FleetView) => {
    const params = new URLSearchParams(searchParams);
    if (next === "attention") params.delete("view");
    else params.set("view", next);
    setSearchParams(params, { replace: true });
  };

  return (
    <PageShell title={t("tideBoard.title")} titleTestId="tide-board-title" subtitle={t("tideBoard.subtitle")}>
      <div className="w-full px-4 pb-8 md:px-6" data-testid="tide-board-page" data-page-state="ready">
        {!configured ? (
          <EmptyState title={t("tideBoard.notConfigured.title")} hint={t("tideBoard.notConfigured.hint")} />
        ) : (
          <HumanBoardView view={view} onNavigate={navigate} />
        )}
      </div>
    </PageShell>
  );
}

export default TideBoardPage;
