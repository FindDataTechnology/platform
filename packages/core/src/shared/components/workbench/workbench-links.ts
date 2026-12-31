// Workbench route adapter: the shared Pack Workbench component was born in
// FACET, where navigation is hash-addressed (`#/dashboards`, `#/packs`, ...).
// 壹座 (Base) mounts the same component under path routes (`/dashboards`,
// `/packs`, `/tide`), so this small pure layer translates FACET hash targets
// into the equivalent Base paths and reads the deep-link selection from
// either `#/dashboards?...` or `/dashboards?...`.

import { selectionFromHash, type WorkbenchSelection } from "./pack-workbench-model.ts";

export type WorkbenchLinkMode = "hash" | "path";

/** Translate one FACET hash target to the host's URL shape. Unknown targets
 * keep the original href rather than inventing a dead Base route. */
export function workbenchLink(href: string, mode: WorkbenchLinkMode = "hash"): string {
  if (mode !== "path" || !href.startsWith("#/")) return href;
  if (href.startsWith("#/dashboards")) return `/dashboards${href.slice("#/dashboards".length)}`;
  if (href.startsWith("#/packs/")) return `/agents/${href.slice("#/packs/".length)}`;
  if (href === "#/packs" || href.startsWith("#/packs?")) return `/${href.slice(2)}`;
  if (href === "#/mypacks") return "/packs?view=mine";
  if (href === "#/tide" || href.startsWith("#/tide?")) return `/${href.slice(2)}`;
  if (href === "#/abilities" || href.startsWith("#/abilities/")) return `/${href.slice(2)}`;
  if (href === "#/workbench") return "/workbench";
  return href;
}

/** Read the workbench deep-link selection in either route mode. */
export function readWorkbenchSelection(
  mode: WorkbenchLinkMode,
  hash: string,
  pathname: string,
  search: string,
): WorkbenchSelection | null {
  if (mode === "path" && (pathname === "/dashboards" || pathname === "/dashboards/")) {
    return selectionFromHash(`#/dashboards${search || ""}`);
  }
  return selectionFromHash(hash);
}
