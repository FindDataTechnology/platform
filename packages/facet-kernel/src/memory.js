// ── Memory routing (substrate-kernel-package) ──────────────────────────────
//
// Memory is user-rooted and harness-neutral: content lives on a user root
// (plain markdown), and this route is the host-agnostic seam. Two forms:
//   - createMemoryRoute(client): wrap any host-supplied client (read/write)
//   - createHttpMemoryRoute({baseUrl, token}): talk to a memory server's HTTP
//     surface directly (fetch, zero deps) — the user-root is the server's.
// Both degrade open: without their prerequisite, calls return null, never throw.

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

/**
 * Talk to a fd-memory HTTP surface directly. Endpoints (verified):
 *   POST {baseUrl}/pages/write  {project,type,title,body,tags}  -> {path,created}
 *   POST {baseUrl}/pages/mutate {path,op,tier,tags,origin}       -> {changed}
 *   GET  {baseUrl}/pages?project=&q=                            -> {project,pages:[...]}
 * Auth: Authorization: Bearer <token> (person token = that user's root).
 */
export function createHttpMemoryRoute({ baseUrl = "", token = "", project = "default" } = {}) {
  const available = Boolean(baseUrl && token);
  const authHeaders = () => ({ authorization: `Bearer ${token}`, "content-type": "application/json" });
  return {
    available,
    async write(entry = {}) {
      if (!available) return null;
      const res = await fetch(`${baseUrl}/pages/write`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          project,
          type: entry.type ?? "note",
          title: entry.title,
          body: entry.body ?? "",
          ...(Array.isArray(entry.tags) ? { tags: entry.tags } : {}),
        }),
      });
      return res.ok ? res.json() : null;
    },
    async mutate({ path: pagePath, op, tier, tags, origin = "human" } = {}) {
      if (!available) return null;
      const res = await fetch(`${baseUrl}/pages/mutate`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ path: pagePath, op, tier, tags, origin }),
      });
      return res.ok ? res.json() : null;
    },
    async read({ q } = {}) {
      if (!available) return null;
      const url = new URL(`${baseUrl}/pages`);
      url.searchParams.set("project", project);
      if (q) url.searchParams.set("q", q);
      const res = await fetch(url, { headers: authHeaders() });
      return res.ok ? res.json() : null;
    },
    injectFor: async () => ({}),
    importFrom: async () => null,
  };
}
