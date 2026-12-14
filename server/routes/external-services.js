// External-service proxy for catalog-declared embedded apps.
//
// Embeds external-service apps from the catalog (agents.json) behind a
// token-injecting reverse proxy at /external/:appId. A server-held token is
// injected into the upstream request; the browser never sees the upstream URL
// or its credentials. The app's catalog entry determines whether to embed in an
// iframe (embedded !== false) or open in a new tab.
//
// Per-app credentials resolution:
//   - `apiKeyEnv` → process.env[apiKeyEnv] (preferred; never reaches the client)
//   - `apiKey`    → literal value (NOT serialized to the client; only available
//                    here on the server where the catalog is read at startup)
//   - missing     → no Authorization header sent (public upstream)
//
// The server-held token is authoritative: any client-supplied Authorization is
// stripped. The embedded page is same-origin, so without this a script from the
// third-party page could replace the server credential with its own. An app
// whose upstream genuinely needs the caller's session token opts in per id via
// EXTERNAL_AUTH_PASSTHROUGH (comma-separated catalog ids, default empty);
// listed apps forward the client header when present and fall back to the
// server token otherwise.
//
// Authenticated by the same forward-auth gate as the rest of the app; the
// embedded page lives on a same-origin /external/:appId path so the iframe
// inherits the session cookie when applicable.

// Generic token-injecting reverse proxy for embedding an external web UI
// same-origin in an <iframe>. Forwards method/body/query to getBase() + the
// upstream path, injects `Authorization: Bearer <getToken(upstream)>`, strips
// any client-supplied Authorization (unless `allowClientAuth` is set for this
// app), injects a <base href="<prefix>/"> tag into HTML so relative assets
// resolve under the proxy prefix, rewrites Location redirects to stay under
// <prefix>, and drops content-encoding/length (Node's fetch decompresses the
// body; express recomputes length).
function createWebProxy({ prefix, getBase, getToken, allowClientAuth = false, label = "Upstream" }) {
  const pathRe = new RegExp(`^${prefix}`);
  return async function webProxy(req, res) {
    const base = getBase();
    let upstream = req.originalUrl.replace(pathRe, "");
    if (upstream === "") upstream = "/";
    const url = base + upstream;

    const ct = req.headers["content-type"];
    const reqHeaders = {};
    if (ct) reqHeaders["content-type"] = ct;
    const token = getToken(upstream);
    const auth = allowClientAuth && req.headers.authorization
      ? req.headers.authorization
      : (token ? `Bearer ${token}` : null);
    if (auth) reqHeaders.authorization = auth;

    // JSON bodies were parsed by express.json → stringify; other content types
    // (multipart, form) are read raw from the stream.
    let body;
    const hasBody = ["POST", "PUT", "PATCH", "DELETE"].includes(req.method);
    if (hasBody) {
      const isJson = (ct || "").includes("application/json");
      if (isJson && req.body !== undefined) {
        body = JSON.stringify(req.body);
      } else if (!isJson) {
        const chunks = [];
        await new Promise((resolve, reject) => {
          req.on("data", (c) => chunks.push(c));
          req.on("end", resolve);
          req.on("error", reject);
        });
        body = Buffer.concat(chunks);
      }
    }

    let upstreamRes;
    try {
      // Exempt from the shared fetch timeout (harden-cell-execution-reliability):
      // reverse-proxy pass-through — the upstream body streams verbatim to the
      // caller and may be long-lived (arbitrary external service APIs,
      // including SSE faces); a deadline here would cut real traffic mid-body.
      upstreamRes = await fetch(url, {
        method: req.method,
        headers: reqHeaders,
        body,
        redirect: "manual",
      });
    } catch (err) {
      return res.status(502).send(`${label} unreachable: ${err.message}`);
    }

    res.status(upstreamRes.status);
    const respType = upstreamRes.headers.get("content-type") || "";
    if (respType) res.setHeader("content-type", respType);
    const loc = upstreamRes.headers.get("location");
    if (loc) {
      try {
        const u = new URL(loc, base);
        res.setHeader("location", `${prefix}${u.pathname}${u.search}`);
      } catch {
        res.setHeader("location", loc);
      }
    }

    // content-encoding/content-length are intentionally NOT forwarded: Node's
    // fetch decompresses the body, so forwarding them would corrupt it.
    let buf;
    try {
      buf = Buffer.from(await upstreamRes.arrayBuffer());
    } catch (err) {
      return res.status(502).send(`${label} response read failed: ${err.message}`);
    }

    if (respType.includes("text/html")) {
      let html = buf.toString("utf8");
      const baseTag = `<base href="${prefix}/">`;
      if (/<head[^>]*>/i.test(html)) {
        html = html.replace(/(<head[^>]*>)/i, `$1${baseTag}`);
      } else {
        html = baseTag + html;
      }
      return res.type("text/html").send(html);
    }

    res.send(buf);
  };
}

export function registerExternalServiceRoutes(ctx) {
  const { app, catalog } = ctx;

  // Explicit, default-empty allow-list, resolved at startup alongside the
  // per-app credentials (env changes take effect on restart).
  const passthroughIds = new Set(
    (process.env.EXTERNAL_AUTH_PASSTHROUGH || "").split(",").map((s) => s.trim()).filter(Boolean),
  );

  // Register a /external/:appId proxy for every external-service in the
  // catalog. Registered AFTER the app's own /api/* routes so those win on
  // conflict. Unknown /external/:appId values 404 — getExternalServices() is
  // the only source of truth, so a stale link in the browser fails fast.
  for (const svc of catalog.getExternalServices()) {
    // catalog.js never serializes apiKey/apiKeyEnv to the client (spec D5 —
    // tokens never reach the browser), so this lookup runs server-side only.
    const apiKey = (svc.apiKeyEnv && process.env[svc.apiKeyEnv]) || svc.apiKey || null;
    const proxy = createWebProxy({
      prefix: `/external/${svc.id}`,
      getBase: () => svc.url,
      getToken: () => apiKey,
      allowClientAuth: passthroughIds.has(svc.id),
      label: svc.name || svc.id,
    });
    app.all(`/external/${svc.id}`, proxy);
    app.all(`/external/${svc.id}/*`, proxy);
  }
}
