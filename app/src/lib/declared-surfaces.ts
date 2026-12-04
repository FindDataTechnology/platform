// Pack-declared nav surfaces for the mobile tab shell
// (openspec: mobile-tabs-follow-declared-surfaces).
//
// The server ships the pack-declared entries in `resolvedLayout.declared` and
// the visible slugs in `resolvedLayout.nav` (pack-declared-builtin-surfaces).
// The app only maps slugs it actually has screens for — currently `zhiyu`.
// `null` means "no declared field" (older server, or the fetch failed): the
// caller must fall back to the pre-change tab list, never hide an entry.

export const DECLARED_TAB_SLUGS = ["zhiyu"] as const;

interface DeclaredEntry {
  container?: unknown;
  slug?: unknown;
}

interface ConfigBody {
  resolvedLayout?: { declared?: unknown; nav?: unknown } | null;
}

/**
 * Nav slugs declared by installed packs, narrowed to what the layout resolved
 * visible (`nav`) when that list is present. Returns null when the server has
 * no `declared` field — the fallback signal.
 */
export function declaredNavSlugs(body: unknown): string[] | null {
  const layout = (body as ConfigBody | null)?.resolvedLayout;
  if (!layout || typeof layout !== "object" || !Array.isArray(layout.declared)) return null;
  const nav = Array.isArray(layout.nav) ? layout.nav.filter((s): s is string => typeof s === "string") : null;
  const slugs = layout.declared
    .filter((e): e is DeclaredEntry => Boolean(e) && typeof e === "object" && (e as DeclaredEntry).container === "nav")
    .map((e) => e.slug)
    .filter((s): s is string => typeof s === "string");
  return nav ? slugs.filter((s) => nav.includes(s)) : slugs;
}

/** A tab is visible when the config has no declared list (fallback) or names it. */
export function tabDeclared(declaredNav: string[] | null, slug: string): boolean {
  return declaredNav === null || declaredNav.includes(slug);
}

/** Fetch /api/config and reduce it to the declared nav slugs (null on any failure). */
export async function fetchDeclaredNav(
  baseUrl: string,
  token: string | null,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 3000,
): Promise<string[] | null> {
  try {
    const res = await fetchImpl(`${baseUrl.replace(/\/+$/, "")}/api/config`, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    return declaredNavSlugs(await res.json());
  } catch {
    return null;
  }
}
