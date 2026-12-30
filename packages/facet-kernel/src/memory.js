// ── Memory routing (substrate-kernel-package) ──────────────────────────────
//
// Memory is user-rooted and harness-neutral: content lives on a user root
// (plain markdown), and this route is the host-agnostic seam. Two forms:
//   - createMemoryRoute(client): wrap any host-supplied client (read/write)
//   - createHttpMemoryRoute({baseUrl, token}): talk to a memory server's HTTP
//     surface directly (fetch, zero deps) — the user-root is the server's.
// Both degrade open: without their prerequisite (no client / no token), calls
// return null. A REAL HTTP refusal is not a missing prerequisite — the route
// throws an Error carrying `status` so hosts can map it (404, 409, …).

/** Wrap a host-supplied memory client. */
export function createMemoryRoute(client = null) {
  const has = Boolean(client) && typeof client.read === "function" && typeof client.write === "function";
  return {
    available: has,
    read: has ? client.read.bind(client) : async () => null,
    write: has ? client.write.bind(client) : async () => null,
    mutate: typeof client?.mutate === "function" ? client.mutate.bind(client) : async () => null,
    injectFor: typeof client?.injectFor === "function" ? client.injectFor.bind(client) : async () => ({}),
    importFrom: typeof client?.importFrom === "function" ? client.importFrom.bind(client) : async () => null,
  };
}

/** Closed set of fd-memory /pages/mutate operations (mirrors fd-memory src/http.ts). */
export const MEMORY_MUTATE_OPS = Object.freeze(["set_tier", "set_tags"]);

/**
 * Talk to a fd-memory HTTP surface directly. Endpoints (verified):
 *   POST {baseUrl}/pages/write  {project,type,title,body,tags,tier?,source_ref?,slug?} -> {path,created}
 *   POST {baseUrl}/pages/mutate {path,op,tier,tags,origin}                              -> {changed}
 *   GET  {baseUrl}/pages?project=&q=                                                   -> {project,pages:[...]}
 * Auth: Authorization: Bearer <token> (person token = that user's root).
 * `mutate` rejects any op outside MEMORY_MUTATE_OPS — an unknown op must never
 * be forwarded to the server. `fetchImpl` is the injected transport seam.
 */
export function createHttpMemoryRoute({ baseUrl = "", token = "", project = "default", fetchImpl = fetch } = {}) {
  const available = Boolean(baseUrl && token);
  const authHeaders = () => ({ authorization: `Bearer ${token}`, "content-type": "application/json" });
  const call = async (endpoint, init) => {
    const res = await fetchImpl(`${baseUrl}/pages${endpoint}`, init);
    if (res.ok) return res.json();
    const err = new Error(`pages${endpoint} HTTP ${res.status}`);
    err.status = res.status;
    err.endpoint = `pages${endpoint}`;
    throw err;
  };
  return {
    available,
    async write(entry = {}) {
      if (!available) return null;
      return call("/write", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          project: entry.project ?? project,
          type: entry.type ?? "note",
          title: entry.title,
          body: entry.body ?? "",
          ...(Array.isArray(entry.tags) ? { tags: entry.tags } : {}),
          ...(entry.tier !== undefined ? { tier: entry.tier } : {}),
          ...(entry.source_ref !== undefined ? { source_ref: entry.source_ref } : {}),
          ...(entry.slug !== undefined ? { slug: entry.slug } : {}),
        }),
      });
    },
    async mutate({ path: pagePath, op, tier, tags, origin = "human" } = {}) {
      if (!available) return null;
      if (!MEMORY_MUTATE_OPS.includes(op)) {
        const err = new Error(`unknown memory op: ${String(op)}`);
        err.code = "INVALID_MEMORY_OP";
        err.op = op;
        err.allowed = MEMORY_MUTATE_OPS;
        throw err;
      }
      return call("/mutate", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ path: pagePath, op, tier, tags, origin }),
      });
    },
    async read({ q } = {}) {
      if (!available) return null;
      const url = new URL(`${baseUrl}/pages`);
      url.searchParams.set("project", project);
      if (q) url.searchParams.set("q", q);
      const res = await fetchImpl(url, { headers: authHeaders() });
      return res.ok ? res.json() : null;
    },
    injectFor: async () => ({}),
    importFrom: async () => null,
  };
}
