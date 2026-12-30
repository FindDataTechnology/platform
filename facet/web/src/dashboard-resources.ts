// Where the facet dashboard entry reads `type=chart` resources from.
//
// A chart is a 壹座 resource, not a facet one. Embedded inside 壹座 the facet
// SPA is served same-origin (`/external/...`), so the platform's own
// `/api/resources` answers. The standalone facet host has no such route —
// calling it there only produces a 404 per visit. Standalone therefore uses a
// configured platform base (VITE_PLATFORM_BASE_URL, credentials included) and,
// with no base configured, makes no request at all: the caller keeps the
// honest "go to platform" link.

export const FACET_STANDALONE_ORIGIN = "https://facet.finddatatech.cloud";

const CHART_RESOURCES_PATH = "/api/resources?type=chart&limit=50";

/** Absolute (cross-origin) or same-origin URL for the chart list, or null when
 *  this host cannot reach the platform API — callers must degrade, not fetch. */
export function resolveDashboardResourcesUrl(
  env: Record<string, string | undefined>,
  origin: string,
): string | null {
  const base = (env.VITE_PLATFORM_BASE_URL ?? "").replace(/\/+$/, "");
  if (base) return `${base}${CHART_RESOURCES_PATH}`;
  // Any origin other than the standalone facet host is the platform's own
  // (embedded proxy / local dev proxy), where relative paths stay same-origin.
  // shortcut: custom standalone domains look embedded; set VITE_PLATFORM_BASE_URL.
  return origin === FACET_STANDALONE_ORIGIN ? null : CHART_RESOURCES_PATH;
}
