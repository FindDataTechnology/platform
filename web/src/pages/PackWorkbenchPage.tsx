import { PackWorkbenchView } from "@platform/core/shared/components/workbench/PackWorkbenchView";

// /dashboards — 壹座's route wrapper around the shared Pack Workbench.
// The component itself is single-sourced with FACET; linkMode="path" maps
// its FACET hash deep links to Base path routes (/dashboards, /packs, /tide).
// host="base" labels the ownership boundary: installed packs/runtime cells
// are Base-owned, while the dashboard catalog/runtime plane is FACET's.
export function PackWorkbenchPage() {
  return (
    <div className="h-full min-h-0 w-full overflow-hidden" data-page-state="ready">
      <PackWorkbenchView linkMode="path" host="base" />
    </div>
  );
}
