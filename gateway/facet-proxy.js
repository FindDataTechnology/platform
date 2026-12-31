import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// ── Anonymous public artifact face (knowledge-public-artifact-face 1.1) ─────
//
// GET /public/health + GET /public/artifacts/<sha256>: anonymous, read-only,
// cacheable for a minute. The knowledge REST runs inside each user's cell (no
// standalone knowledge HTTP service exists in the gateway topology), so
// "forwarding" here means: resolve the sha against the pod-wide public
// projection set (KNOWLEDGE_PUBLIC_DIR — the same snapshot the
// /api/knowledge/public/* siblings read) and read the content-addressed blob
// from the cell data roots on this pod's one filesystem. The projection list
// IS the ACL: a sha nobody published is a 404, never a 200 with an empty body.
// The bytes are re-hashed before serving — the reference is a judge, not an
// assertion.
export const PUBLIC_ARTIFACT_CACHE = "public, max-age=60";
const SHA256_HEX = /^[0-9a-f]{64}$/;
// Header-injection guard for the stored mime; anything else is opaque bytes.
const WELL_FORMED_MIME = /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*(;\s*charset=[\w-]+)?$/i;

// The anonymous artifact ACL, projected from the public pages the gateway
// already reads (listPublicProjections). sha256 → {name, mime}; first wins.
export function publicArtifactRefs(pages) {
  const out = new Map();
  for (const page of Array.isArray(pages) ? pages : []) {
    for (const a of Array.isArray(page?.artifacts) ? page.artifacts : []) {
      if (a && typeof a.sha256 === "string" && SHA256_HEX.test(a.sha256) && !out.has(a.sha256)) {
        out.set(a.sha256, a);
      }
    }
  }
  return out;
}

// One artifact root per cell: the spawner pins a cell's PLATFORM_DATA_DIR to
// <CELL_DATA_ROOT>/<cellId>/data, and fd-knowledge stores blobs at
// <PLATFORM_DATA_DIR>/artifacts (a sibling of knowledge/). An unreadable root
// (nothing spawned yet) admits nothing — 404, not a crash.
export function publicArtifactRoots(dataRoot, readdir = fs.readdirSync) {
  let entries;
  try {
    entries = readdir(dataRoot, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((ent) => ent.isDirectory())
    .map((ent) => path.join(dataRoot, ent.name, "data", "artifacts"));
}

export function registerPublicArtifactFace(app, {
  health, // () => ({enabled, published})
  refs, // () => Map<sha256, {name, mime}> — what the public projections admit
  artifactRoots, // () => string[] — dirs that may hold <root>/<xx>/<sha256>
  readFile = fs.readFileSync,
  exists = fs.existsSync,
}) {
  app.get("/public/health", (_req, res) => {
    const h = health?.() ?? {};
    res.setHeader("Cache-Control", PUBLIC_ARTIFACT_CACHE);
    res.json({ ok: true, enabled: Boolean(h.enabled), published: Number(h.published) || 0 });
  });

  app.get("/public/artifacts/:sha256", (req, res) => {
    const sha = String(req.params.sha256 || "");
    // Not-a-sha is "no such artifact" — and keeps garbage out of path.join.
    if (!SHA256_HEX.test(sha)) return res.status(404).json({ error: "Not found" });
    const ref = refs?.()?.get?.(sha);
    if (!ref) return res.status(404).json({ error: "Not found" });
    let bytes = null;
    for (const root of artifactRoots?.() ?? []) {
      const abs = path.join(root, sha.slice(0, 2), sha);
      if (exists(abs)) {
        bytes = readFile(abs);
        break;
      }
    }
    if (!bytes) return res.status(404).json({ error: "artifact_not_found" });
    if (crypto.createHash("sha256").update(bytes).digest("hex") !== sha) {
      return res.status(409).json({ error: "artifact_corrupt" });
    }
    const name = typeof ref.name === "string" && ref.name ? ref.name : sha.slice(0, 12);
    res.setHeader("Cache-Control", PUBLIC_ARTIFACT_CACHE);
    res.setHeader("Content-Type", WELL_FORMED_MIME.test(String(ref.mime)) ? ref.mime : "application/octet-stream");
    res.setHeader("X-Content-Type-Options", "nosniff");
    // This origin carries the app's session cookies: a published byte must
    // never execute as a same-origin document (stored SVG/HTML script).
    res.setHeader("Content-Security-Policy", "sandbox");
    // encodeURIComponent leaves '()* bare — not RFC 5987 attr-chars; a bare '
    // breaks the charset'lang' delimiter.
    res.setHeader("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`);
    res.send(bytes);
  });

  // The face owns its namespace: an unknown /public/* path is a 404 here, never
  // the SPA shell registered after this face. A 200 index.html is what made the
  // 2.1 negative control (/public/definitely-not-a-route) read as green while
  // the whole face was dead — machine paths must not answer the app shell.
  app.use("/public", (_req, res) => res.status(404).json({ error: "Not found" }));
}

// ── 壹座's embedded-facet proxy (add-facet-platform 2.5) ────────────────────
//
// When FACET_BASE_URL is configured the gateway stops hosting the pack
// market and instead proxies the whole /api/packs prefix onto the facet
// service — same-origin for the browser, so web/src/lib/packs-api.ts and the
// whole Settings → 功能集 surface work with zero frontend change. The user
// the gateway already verified rides along as a forwarded identity, stamped
// with the internal shared credential so the facet service accepts it
// (facet/identity.js). Without that credential facet treats the request as
// anonymous — correct for its public read face and harmless here, since the
// gateway only stamps identities it verified itself.
//
// Rollback = unset FACET_BASE_URL (the local-market mount below the proxy
// branch in gateway/index.js is the fallback) and restart.
//
// The header construction and the request shape are exported because the
// cell-side install fetch (server/pack-manifest-source.js,
// pack-install-server-side-manifest) addresses the same channel: the browser
// sends {packId, version} and the SERVER retrieves the manifest over exactly
// this credential + identity route — one definition, no second channel.

// Forwarded-identity + service-credential headers for one facet call. Identity
// travels only when verified; facet's proxy channel requires the token, so an
// anonymous caller lands as facet-anonymous (public read face answers, write
// routes 401 — same wall as before cutover).
export function facetForwardHeaders({ user, token, contentType, authorization, idempotencyKey, actingUser, actingGroups } = {}) {
  return {
    ...(user
      ? {
          "x-facet-user": Buffer.from(JSON.stringify({ email: user.email, groups: user.groups ?? [] })).toString("base64url"),
          "x-facet-token": token,
        }
      : {}),
    // Service credentials (the runner's / the facade's Bearer) ride verbatim —
    // the internal routes authenticate on the facet side.
    ...(authorization ? { Authorization: authorization } : {}),
    // The console's service-config channel (agent-service-config): the ACTOR
    // the wanxing facade verified rides through to the packs internal twin,
    // which enforces deployer-or-admin against it. Trust is transitive: a
    // caller can only use these alongside the internal service credential the
    // twin requires — without it they are inert.
    ...(actingUser ? { "x-acting-user": actingUser } : {}),
    ...(actingGroups ? { "x-acting-groups": actingGroups } : {}),
    ...(contentType ? { "Content-Type": contentType } : {}),
    ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
  };
}

// One request shape for every facet call: the prefix proxy (verbatim method,
// body and caller headers) and the install fetch's version GET. Network
// failures and timeouts throw; HTTP status handling stays with the caller.
export function facetRequest({
  base,
  user,
  token,
  path,
  method = "GET",
  body,
  contentType,
  authorization,
  idempotencyKey,
  actingUser,
  actingGroups,
  fetchImpl = fetch,
  timeoutMs = 30_000,
}) {
  return fetchImpl(`${base}${path}`, {
    method,
    headers: facetForwardHeaders({ user, token, contentType, authorization, idempotencyKey, actingUser, actingGroups }),
    ...(body !== undefined ? { body } : {}),
    signal: AbortSignal.timeout(timeoutMs),
  });
}

// ── Facet-hosted read surfaces ───────────────────────────────────────────────
//
// Several screens in BOTH shells render the same shared components from
// @platform/core (AbilityCatalogView, AbilityPortfolioBoard, the Tide human
// console, WorkbenchRoute…). Their APIs live on the FACET service, not in a
// cell: versioned abilities / ability catalog+inventory / workbench specs /
// unified dashboards / Tide board. Without a same-origin door the Base shell
// mounted those pages but the browser got 404 from its own cell (2026-12-31
// Base audit). Proxy the exact facet-owned prefixes on the same verified-
// identity channel as the marketplace below; the cell never duplicates the
// data stores.
// Ownership boundary (2026-12-31): installed packs and their pack-dashboard
// bytes are Base-cell owned (Base's server/routes/packs.js mounts
// GET /api/mypacks and GET /api/pack-dashboard/* from the cell's own
// installed_packs). FACET may run as a shared service whose installed_packs is
// unrelated to a user's cell, so /api/mypacks and /api/pack-dashboard/* must
// NEVER be proxied here. Only read/runtime faces that operate on the pack
// (dashboards registry, workbench specs, abilities, workbench calls) forward.
export const FACET_HOSTED_SURFACE_PATHS = [
  "/api/abilities",
  "/api/abilities/*",
  "/api/ability-catalog",
  "/api/ability-inventory",
  "/api/ability-ops",
  "/api/ability-ops/*",
  "/api/ability-calls",
  "/api/ability-calls/*",
  "/api/dashboards",
  "/api/dashboards/*",
  "/api/workbench-specs",
  "/api/workbench-specs/*",
  "/api/whoami",
];
export const FACET_TIDE_BOARD_PATHS = [
  "/api/tide",
  "/api/tide/*",
  "/api/browser/evidence",
  "/api/browser/evidence/*",
];

function createFacetForwarder({
  base, // facet origin, no trailing slash
  resolveUser,
  token, // FACET_INTERNAL_TOKEN
  fetchImpl = fetch,
  timeoutMs = 30_000,
}) {
  return async (req, res) => {
    const user = resolveUser(req);

    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    // A GET/HEAD body cannot be forwarded at all: undici refuses to send one
    // ("Request with GET/HEAD method cannot have body"), so a client that sent
    // one (curl -X GET -d, some Java/ES-style clients) used to become a 502
    // "facet service unreachable" — our own request construction blamed on the
    // upstream. The internal GET routes never read a body, so drop it and
    // forward the request instead of failing it.
    const mayCarryBody = req.method !== "GET" && req.method !== "HEAD";
    const body = mayCarryBody && chunks.length > 0 ? Buffer.concat(chunks) : undefined;

    let upstream;
    try {
      upstream = await facetRequest({
        base,
        token,
        user,
        path: req.originalUrl,
        // `req.body` is set when a host mounted express.json() before this
        // forwarder (server.js does): the stream is already drained, so
        // re-serialize the parsed body instead of forwarding zero bytes.
        ...(mayCarryBody && req.body !== undefined && !Buffer.isBuffer(req.body)
          ? { body: Buffer.from(typeof req.body === "string" ? req.body : JSON.stringify(req.body)) }
          : body !== undefined
            ? { body }
            : {}),
        method: req.method,
        contentType: req.headers["content-type"],
        authorization: req.headers.authorization,
        idempotencyKey: req.headers["idempotency-key"],
        // The console config channel's actor headers (agent-service-config) —
        // enumerated like the rest (this proxy rebuilds the header set rather
        // than passing caller headers verbatim; a live probe caught the strip
        // on 2026-10-07: the facet twin answered "x-acting-user required").
        actingUser: req.headers["x-acting-user"],
        actingGroups: req.headers["x-acting-groups"],
        fetchImpl,
        timeoutMs,
      });
    } catch (e) {
      // Name the attempt, not just the failure: this message's provenance is
      // the one layer criterion for "the proxy is down" vs "the proxy broke
      // its own request" (and query strings stay out of logs).
      const where = `${req.method} ${String(req.originalUrl || "").split("?")[0]}`;
      return res.status(502).json({ error: `facet service unreachable: ${where} → ${e?.message || e}` });
    }
    const buf = Buffer.from(await upstream.arrayBuffer());
    res.status(upstream.status);
    const ctype = upstream.headers.get("content-type");
    if (ctype) res.type(ctype);
    res.send(buf);
  };
}

function mountAll(app, paths, forward) {
  for (const p of paths) app.all(p, forward);
}

export function registerFacetHostedSurfaces(app, {
  base, // facet origin, no trailing slash
  tideBase = base, // Tide board origin when it differs from the main facet service
  resolveUser,
  token,
  fetchImpl = fetch,
  timeoutMs = 30_000,
} = {}) {
  if (base) {
    const forward = createFacetForwarder({ base, resolveUser, token, fetchImpl, timeoutMs });
    mountAll(app, FACET_HOSTED_SURFACE_PATHS, forward);
    if (!tideBase || tideBase === base) mountAll(app, FACET_TIDE_BOARD_PATHS, forward);
  }
  if (tideBase && tideBase !== base) {
    const tideForward = createFacetForwarder({ base: tideBase, resolveUser, token, fetchImpl, timeoutMs });
    mountAll(app, FACET_TIDE_BOARD_PATHS, tideForward);
  }
}

export function registerFacetProxy(app, {
  base, // facet origin, no trailing slash
  resolveUser,
  token, // FACET_INTERNAL_TOKEN
  fetchImpl = fetch,
  timeoutMs = 30_000,
}) {
  const forward = createFacetForwarder({ base, resolveUser, token, fetchImpl, timeoutMs });

  // Every method, whole prefix — the facet service owns the marketplace API
  // surface entirely (including /api/packs/internal/*, which the runner and
  // the wanxing facade keep addressing through 壹座).
  mountAll(app, ["/api/packs", "/api/packs/*"], forward);
  // Vendor supply-open (add-vendor-supply-open): the same facet-owned plane —
  // 壹座-origin browsers must reach vendor identity + onboarding routes when
  // the marketplace is proxied, so the prefix rides the identical channel
  // (identity headers are injected by `forward`, same credential, same seam).
  mountAll(app, ["/api/vendors", "/api/vendors/*"], forward);
  // Market revenue share (add-market-revenue-share): 买家成交读面/装前闸读值
  // 同样经 facet 面 — 与 /api/packs 同一条 identity 通道。
  mountAll(app, ["/api/market", "/api/market/*"], forward);
  // Phone control plane (mobile-clients): the mini-program's request domain is
  // already this 壹座 origin, so its mp Bearer reaches FACET's multi-machine
  // plane (/api/facet/mobile/{machines,projects,work} + dispatch) through the
  // same verified-identity channel — no second whitelisted host, no second
  // login door. The App pairs with FACET directly (kind="app" Bearer).
  mountAll(app, ["/api/facet/mobile", "/api/facet/mobile/*"], forward);
  // Read faces mounted in the Base shell from shared @platform/core views.
  registerFacetHostedSurfaces(app, { base, resolveUser, token, fetchImpl, timeoutMs });
}
