// Extensions management API (MCP servers + custom skills).

import { getFileSkills } from "../skills.js";
import { getMarketEntries, fetchMarketSkillContent, isMarketInstallableEntry, marketInstallConfig } from "../../registry-bridge.js";
import * as credentialRefs from "../../credential-refs.js";
import { ownerKey } from "../../registry-credentials.js";
import { getPreflightStatus } from "../../mcp-preflight.js";
import { createExternalSourceRegistry, requestedPageSize } from "../../external-sources.js";
import { createCuratedAdapters } from "../../lib/curated-sources.js";
import { previewInstall, performInstall, previewUpdate, performUpdate } from "../../external-install.js";
import { previewUpload, performUpload, seedUpload } from "../../skill-package-upload.js";
import { fetchMarketManifest, fetchMarketDetail } from "../pack-manifest-source.js";
import { validatePackManifest } from "../../lib/pack-manifest.js";
import { planDashboardAssets, dashboardDisclosure } from "../../lib/pack-dashboard-spec.js";
import { resolveLocale } from "../../lib/pack-locale.js";
import { projectAnnotation } from "../../lib/supply-annotations.js";
import { getRepoSkillAnnotation } from "../../lib/market-annotations.js";
import { publicError, redactDetail } from "../../lib/error-redaction.js";

// Read-facing credential redaction (fix-facet-catalog-credential-parity D3/D4).
//
// MASK, DON'T MIGRATE. Rows written before the parity fix carry an inline
// Authorization (measured 2026-11-22: 1 of 39 rows, `fd-quant`). Rewriting a
// stored credential silently would turn "my token is set but the server 401s"
// into an unfalsifiable bug — and an inline token may be the user's own
// third-party PAT, which no platform ref can reproduce. So the read face hides
// it and labels the shape; the user decides whether to re-install through the
// connect flow.
//
// Kept at the route layer (not `extensionStore.listMcpServers`) on purpose:
// the profile writer reads the same store and NEEDS the real value to inject.
const AUTH_HEADER_KEYS = new Set(["authorization", "x-authorization"]);
const MASK = "Bearer …";

function redactMcpCredential(server) {
  // `configJson` is the raw DB column for the same row `config` already carries
  // parsed. It is not in the wire type, no client reads it, and it holds the
  // token verbatim — masking `config` alone left the secret readable here (the
  // e2e probe caught it 2026-11-22). Drop it rather than mask it: one less copy
  // of the credential on the wire, and no future field can ride along unseen.
  const { configJson: _rawColumn, ...row } = server;
  const config = row.config;
  if (!config || typeof config !== "object") return row;
  const headers = config.headers;
  const hasInline = headers && typeof headers === "object" &&
    Object.keys(headers).some((k) => AUTH_HEADER_KEYS.has(String(k).toLowerCase()));
  const credentialShape = config.credentialRef ? "ref" : hasInline ? "inline" : "none";
  if (!hasInline) return { ...row, credentialShape };
  const redacted = {};
  for (const [k, v] of Object.entries(headers)) {
    redacted[k] = AUTH_HEADER_KEYS.has(String(k).toLowerCase()) ? MASK : v;
  }
  return { ...row, config: { ...config, headers: redacted }, credentialShape };
}

// ── Account-scoped pack installs (account-scoped-pack-install 2.1) ─────────
//
// The install is a property of the ACCOUNT (pack_installs account layer), not
// of the process: writing the owner row is the install — the materialized trees
// are a cache replayed from these rows by rematerializeInstalledPacks (1.2).
// The global `installed_packs` layer is the image-shipped builtin projection and
// is never touched from here, so installing for A can never make the pack appear
// for B. Exported because the admin surrogate face (server/routes/admin.js)
// installs through the same rule instead of a second copy of it.

export function accountPackReport(manifest) {
  const report = {
    skills: (manifest.skills ?? []).map((s) => ({ name: s.name, status: "declared" })),
    mcpServers: (manifest.mcpServers ?? []).map((m) => ({ name: m.registryName, status: "declared" })),
  };
  if (manifest.dashboard) {
    const plan = planDashboardAssets(manifest.dashboard);
    if (!plan.ok) {
      throw Object.assign(new Error("Invalid dashboard declaration"), { status: 400, code: "dashboard_plan_invalid", details: plan.errors });
    }
    report.dashboard = dashboardDisclosure(plan);
  }
  return report;
}

export function accountPackInstall({ db, packId, ownerId, version, manifest, force = false }) {
  const errors = validatePackManifest(manifest);
  if (errors.length > 0) {
    throw Object.assign(new Error("Invalid manifest"), { status: 400, details: errors });
  }
  const ver = Number(version);
  const existing = db.getPackInstall(packId, ownerId);
  // Same downgrade rule as the global path (pack-store.installPack): an older
  // version would drop rows only the newer one declared, so refuse without force.
  if (existing && !force && ver < Number(existing.version)) {
    throw Object.assign(
      new Error(`Cannot downgrade pack '${packId}' from v${existing.version} to v${ver}; pass force to override`),
      { status: 409, code: "pack-downgrade-refused" },
    );
  }
  const report = accountPackReport(manifest);
  const installed = db.upsertPackInstall({
    packId,
    ownerId,
    name: manifest.name,
    version: ver,
    manifest,
    report,
    source: "market",
  });
  return { installed, report };
}

export function registerExtensionRoutes(ctx) {
  const { app, db, extensionStore, skillMaterialize, broadcast } = ctx;
  const bundle = ctx.bundle;

  // External skill-source mirror (add-external-skill-sources 刀一): the shelf
  // endpoints never touch the database, the skill store, or the
  // materialization tree; their only state is the snapshot cache inside the
  // registry. Same read posture as the market catalog GET (viewer-aware, no
  // admin gate). 刀二 adds TWO install endpoints whose consent gate lives
  // SERVER-SIDE (a direct API call without `confirm` is refused — the UI
  // panel is the explanation, not the enforcement). `ctx.externalSources` is
  // a test seam; production leaves it unset and the registry builds from env.
  const externalSources =
    ctx.externalSources ??
    createExternalSourceRegistry({ env: process.env, extraAdapters: createCuratedAdapters() });
  const pageSize = () => requestedPageSize(process.env.EXTERNAL_SOURCE_PAGE_SIZE);

  // Map an install/preview failure's `.code` to an HTTP status; anything
  // unmapped is a 502 (upstream-facing by default, never a silent 200).
  const externalErrorStatus = (err) =>
    err?.status ?? (
      err?.code === "upstream-not-found" ? 502
      : err?.code === "limit-exceeded" ? 422
      : err?.code === "invalid-package" ? 422
      : err?.code === "invalid-name" ? 422
      : err?.code === "name-conflict" ? 409
      : err?.code === "unknown-source" ? 404
      : err?.code === "upstream-host-rejected" ? 502
      : 502
    );

  const requireMcpManage = (req, res) => {
    if (!ctx.requireMcpManage(req, res)) return false;
    return true;
  };

  // List all MCP server configurations (from database). Supply annotations
  // (add-mcp-annotation-overlay) ride by name from the merged catalog — the
  // config store itself never stores annotations — projected to the request
  // locale server-side (the ONE projection helper; zh 唯一回落). Unannotated
  // servers carry no annotation key: the pre-change payload, byte-identical.
  app.get("/api/extensions/mcp", async (req, res) => {
    if (!db.isDbReady()) {
      return res.status(503).json({ error: "Extensions management is disabled (database unavailable)" });
    }
    const servers = extensionStore.listMcpServers();
    const locale = resolveLocale({ locale: req.query.locale, acceptLanguage: req.headers["accept-language"] });
    let annotationsByName = null;
    try {
      annotationsByName = await extensionStore.getAnnotationsByName();
    } catch {
      annotationsByName = null; // catalog unavailable → raw rendering
    }
    res.json({
      servers: (annotationsByName
        ? servers.map((s) => {
            const raw = annotationsByName.get(s.name);
            if (!raw) return s;
            const projected = projectAnnotation(raw, locale);
            return projected ? { ...s, annotation: projected } : s;
          })
        : servers).map(redactMcpCredential),
    });
  });

  // ── Per-owner MCP endpoint override (add-user-supplied-credentials, L3) ────
  //
  // Read: what this caller currently points at, and whether the server even
  // allows it. Write: validated by the SSRF gate and refused outright unless
  // the server's manifest declares `endpointOverridable`. The declaration is
  // the whole safety story — without it the registry's "registered ==
  // connected" judgement would stop meaning anything for every server.
  app.get("/api/extensions/mcp/:name/endpoint", async (req, res) => {
    // auth off (or an unidentified caller) falls back to the machine owner —
    // the same convention every other credential route uses (`ownerKey`).
    // Returning 401 here made the panel unreachable on a single-user
    // deployment where every other credential surface works.
    const owner = ownerKey(req.user?.email ?? null);
    if (!owner) return res.status(401).json({ error: "Authentication required" });
    try {
      const endpoints = await import("../../lib/mcp-endpoints.js");
      const server = extensionStore.getMcpServer(req.params.name);
      if (!server) return res.status(404).json({ error: "unknown MCP server" });
      const url = await endpoints.getOwnerEndpoint({ owner, serverName: req.params.name });
      res.json(endpoints.projectEndpoint({
        serverName: req.params.name,
        url,
        overridable: endpoints.isEndpointOverridable(server?.config),
      }));
    } catch (err) {
      res.status(500).json(publicError(err));
    }
  });

  app.put("/api/extensions/mcp/:name/endpoint", async (req, res) => {
    // auth off (or an unidentified caller) falls back to the machine owner —
    // the same convention every other credential route uses (`ownerKey`).
    // Returning 401 here made the panel unreachable on a single-user
    // deployment where every other credential surface works.
    const owner = ownerKey(req.user?.email ?? null);
    if (!owner) return res.status(401).json({ error: "Authentication required" });
    try {
      const endpoints = await import("../../lib/mcp-endpoints.js");
      const server = extensionStore.getMcpServer(req.params.name);
      if (!server) return res.status(404).json({ error: "unknown MCP server" });
      const r = await endpoints.setOwnerEndpoint({
        owner,
        serverName: req.params.name,
        serverConfig: server?.config,
        url: req.body?.url ?? "",
        allowHttp: Boolean(req.body?.allowHttp),
      });
      // Rebuild the MCP patch so the next turn connects to the new URL; without
      // this the user sees "saved" and keeps talking to the old endpoint.
      await ctx.dshUpdateMcp?.(ctx.runtimeMcpOverlay, req.user?.groups ?? null, owner);
      res.json(endpoints.projectEndpoint({
        serverName: req.params.name, url: r.url ?? null,
        overridable: endpoints.isEndpointOverridable(server?.config),
      }));
    } catch (err) {
      const status =
        err?.kind === "not-overridable" ? 403 :
        err?.kind === "auth" ? 401 : 400;
      res.status(status).json({ error: redactDetail(err.message), kind: err?.kind });
    }
  });

  // ── Tool-level credentials (add-user-supplied-credentials, L4) ─────────────
  //
  // Read reports `supported: false` for servers that did not declare the
  // capability — the UI then shows "not supported" instead of offering a form
  // whose value would resolve nowhere (design D4).
  app.get("/api/extensions/mcp/:name/tool-credentials", async (req, res) => {
    // auth off (or an unidentified caller) falls back to the machine owner —
    // the same convention every other credential route uses (`ownerKey`).
    // Returning 401 here made the panel unreachable on a single-user
    // deployment where every other credential surface works.
    const owner = ownerKey(req.user?.email ?? null);
    if (!owner) return res.status(401).json({ error: "Authentication required" });
    try {
      const tc = await import("../../lib/tool-credentials.js");
      const server = extensionStore.getMcpServer(req.params.name);
      if (!server) return res.status(404).json({ error: "unknown MCP server" });
      res.json(tc.projectToolCredentials({
        owner, serverName: req.params.name, serverConfig: server?.config,
      }));
    } catch (err) {
      res.status(500).json(publicError(err));
    }
  });

  app.put("/api/extensions/mcp/:name/tool-credentials/:tool", async (req, res) => {
    // auth off (or an unidentified caller) falls back to the machine owner —
    // the same convention every other credential route uses (`ownerKey`).
    // Returning 401 here made the panel unreachable on a single-user
    // deployment where every other credential surface works.
    const owner = ownerKey(req.user?.email ?? null);
    if (!owner) return res.status(401).json({ error: "Authentication required" });
    try {
      const tc = await import("../../lib/tool-credentials.js");
      const server = extensionStore.getMcpServer(req.params.name);
      if (!server) return res.status(404).json({ error: "unknown MCP server" });
      const r = await tc.setToolCredential({
        owner,
        serverName: req.params.name,
        serverConfig: server?.config,
        toolName: req.params.tool,
        apiKey: req.body?.apiKey ?? "",
      });
      await ctx.dshUpdateMcp?.(ctx.runtimeMcpOverlay, req.user?.groups ?? null, owner);
      res.json({ configured: r.configured, tool: req.params.tool });
    } catch (err) {
      const status =
        err?.kind === "not-supported" || err?.kind === "no-destination" ? 403 :
        err?.kind === "auth" ? 401 : 400;
      res.status(status).json({ error: redactDetail(err.message), kind: err?.kind });
    }
  });

  // Supply annotation index (add-mcp-annotation-overlay D5): the light
  // per-callable-name index the chat tool blocks look up once per session.
  // Locale follows the shared resolver (?locale= > Accept-Language > zh).
  app.get("/api/supply-annotations", async (req, res) => {
    const locale = resolveLocale({ locale: req.query.locale, acceptLanguage: req.headers["accept-language"] });
    res.json(await extensionStore.getSupplyAnnotationIndex(locale));
  });

  // MCP preflight health signal (add-mcp-credential-hygiene): the per-server
  // ok/auth-rejected/server-error/unreachable/unknown verdict from the last
  // patch composition. Read-only, same auth gate as the config list — the
  // "installed + enabled but zero tools" state stops being undiagnosable.
  app.get("/api/diagnostics/mcp", (_req, res) => {
    res.json({ servers: getPreflightStatus() });
  });

  // Add a new MCP server configuration.
  app.post("/api/extensions/mcp", async (req, res) => {
    if (!db.isDbReady()) {
      return res.status(503).json({ error: "Extensions management is disabled (database unavailable)" });
    }
    if (!requireMcpManage(req, res)) return;
    const { name, config: submitted, enabled } = req.body || {};
    if (!name || !submitted) {
      return res.status(400).json({ error: "Missing name or config" });
    }
    // `credentialRef` is system-managed (add-connector-credentials D8): a
    // client-stamped ref could route the requester's own stored credential to
    // an arbitrary URL or wedge resolution on an unknown name. Only the
    // platform stamps it (market installs); operators declare refs in mcp.json.
    if (submitted.credentialRef !== undefined) {
      return res.status(400).json({ error: "credentialRef is system-managed; remove it from the submitted config" });
    }
    // Market install admission (design D3): resolve the merged catalog entry
    // by the submitted name. A gated entry requires the requester's groups to
    // intersect and stamps requiredGroups onto the record for runtime
    // filtering. No catalog match (hand-entered config) or no groups ⇒
    // ungated, exactly the pre-change behavior. Auth off = machine owner ⇒
    // unrestricted, still stamped.
    let requiredGroups = null;
    const entry = await extensionStore.findMarketMcpEntry(name);
    if (entry?.groups?.length) {
      requiredGroups = entry.groups;
      if (ctx.authEnabled && !(req.user?.groups ?? []).some((g) => requiredGroups.includes(g))) {
        return res.status(403).json({ error: `MCP server "${name}" requires one of groups: ${requiredGroups.join(", ")}` });
      }
    }
    // Market installs are credential-shaped (registry-sso-credentials,
    // extended by add-facet-market-credentials D4 / add-paper-trading-credentials):
    // the record references the installer's stored credential for the ref the
    // registering line declared (metadata.credential_ref — "registry",
    // "facet-market", "paper-trading", …), and the Authorization header is
    // resolved at profile-write time. Installing without a live credential for
    // THAT ref is refused — storing the template's placeholder would create a
    // server that can never authenticate, and judging by the wrong ref's
    // liveness would wire one service's token into another. The UI routes the
    // user to the connect flow for the named ref and retries.
    let config = submitted;
    // Both market channels are credential-shaped, not just the legacy feed.
    // `isMarketInstallableEntry` is the existing single judgment (registry-bridge
    // comment: "Comparing against 'registry' by hand is what silently turned the
    // whole chain off when the deployment moved to the facet projection") — and
    // this route had done exactly that. A `facet-catalog` entry therefore fell
    // through to the plaintext branch and stored the user's pasted
    // Authorization verbatim. `pack-store.js` already uses this predicate.
    if (isMarketInstallableEntry(entry)) {
      const refName = credentialRefs.credentialRefForEntry(entry);
      // Same gate as the pack path: gateway-hosted entries may install on the
      // deployment credential (credential-refs.js `credentialInstallable`).
      if (!credentialRefs.credentialInstallable(refName, req.user?.email ?? null, entry.configTemplate ?? submitted)) {
        return res.status(409).json({
          error: `Connect the required credential before installing this server (${credentialRefs.credentialMissingReason(refName)})`,
          code: "credential-required",
          ref: refName,
          connectPath: credentialRefs.connectPathForRef(refName),
        });
      }
      // Shape choice + endpointOverridable carry: the SAME function the pack
      // install path uses (registry-bridge.marketInstallConfig), so the two
      // paths cannot disagree about what a market install stores.
      const { form, ...submittedRest } = submitted;
      config = { ...marketInstallConfig(entry, { form, submitted: submittedRest }), credentialRef: refName };
    }
    try {
      const server = extensionStore.addMcpServer({ name, config, enabled, requiredGroups });
      // broadcast immediately so the UI refreshes right away, then
      // connect in the background. The connection attempt can take up to 10s
      // (timeout); we don't want to block the UI on it. The config is already
      // saved; the connection is best-effort.
      broadcast({ type: "extensions_changed", resource: "mcp", action: "added", name });
      res.json(server);
      ctx.dshUpdateMcp?.(ctx.runtimeMcpOverlay, req.user?.groups ?? null, req.user?.email ?? undefined).catch((e) => console.warn(`[extensions] dsh MCP update failed: ${e.message}`));
    } catch (err) {
      if (err.message?.includes("UNIQUE constraint")) {
        return res.status(409).json({ error: `MCP server "${name}" already exists` });
      }
      res.status(500).json(publicError(err));
    }
  });

  // Update an MCP server configuration.
  app.put("/api/extensions/mcp/:name", async (req, res) => {
    if (!db.isDbReady()) {
      return res.status(503).json({ error: "Extensions management is disabled (database unavailable)" });
    }
    if (!requireMcpManage(req, res)) return;
    const { name } = req.params;
    const { config, enabled } = req.body || {};
    try {
      const oldServer = extensionStore.getMcpServer(name);
      if (!oldServer) {
        return res.status(404).json({ error: `MCP server "${name}" not found` });
      }
      if (oldServer.locked) {
        return res.status(400).json({ error: `MCP server "${name}" is locked (bundled) and cannot be updated` });
      }
      // Same system-managed-field gate as the add path (D8): an update is just
      // a slower way to stamp a ref the client must not control.
      if (config?.credentialRef !== undefined) {
        return res.status(400).json({ error: "credentialRef is system-managed; remove it from the submitted config" });
      }
      const server = extensionStore.updateMcpServer(name, { config, enabled });
      // Hot-reload: disconnect old, connect new if config changed or enabled changed.
      const configChanged = config && JSON.stringify(config) !== JSON.stringify(oldServer.config);
      const enabledChanged = enabled !== undefined && enabled !== oldServer.enabled;
      if (configChanged || enabledChanged) {
        // dsh owns MCP connections via the profile; rewrite the watched patch so
        // cordis HMR hot-swaps dsh-mcp-client (no restart on the primary path).
        ctx.dshUpdateMcp?.(ctx.runtimeMcpOverlay, req.user?.groups ?? null, req.user?.email ?? undefined).catch((e) => console.warn(`[extensions] dsh MCP update failed: ${e.message}`));
        broadcast({ type: "extensions_changed", resource: "mcp", action: "updated", name });
      }
      res.json(server);
    } catch (err) {
      res.status(500).json(publicError(err));
    }
  });

  // Remove an MCP server configuration.
  app.delete("/api/extensions/mcp/:name", async (req, res) => {
    if (!db.isDbReady()) {
      return res.status(503).json({ error: "Extensions management is disabled (database unavailable)" });
    }
    if (!requireMcpManage(req, res)) return;
    const { name } = req.params;
    const server = extensionStore.getMcpServer(name);
    if (!server) {
      return res.status(404).json({ error: `MCP server "${name}" not found` });
    }
    if (server.locked) {
      return res.status(400).json({ error: `MCP server "${name}" is locked (bundled) and cannot be removed` });
    }
    extensionStore.removeMcpServer(name);
    broadcast({ type: "extensions_changed", resource: "mcp", action: "removed", name });
    res.json({ ok: true });
    ctx.dshUpdateMcp?.(ctx.runtimeMcpOverlay, req.user?.groups ?? null, req.user?.email ?? undefined).catch((e) => console.warn(`[extensions] dsh MCP update failed: ${e.message}`));
  });

  // Enable or disable an MCP server.
  app.patch("/api/extensions/mcp/:name/enable", async (req, res) => {
    if (!db.isDbReady()) {
      return res.status(503).json({ error: "Extensions management is disabled (database unavailable)" });
    }
    if (!requireMcpManage(req, res)) return;
    const { name } = req.params;
    const { enabled } = req.body || {};
    if (typeof enabled !== "boolean") {
      return res.status(400).json({ error: "Missing enabled (boolean)" });
    }
    const server = extensionStore.getMcpServer(name);
    if (!server) {
      return res.status(404).json({ error: `MCP server "${name}" not found` });
    }
    if (server.locked) {
      return res.status(400).json({ error: `MCP server "${name}" is locked (bundled) and cannot be disabled` });
    }
    const updated = extensionStore.toggleMcpServer(name, enabled);
    // broadcast + respond immediately; update (dsh hot-swap) in background.
    broadcast({ type: "extensions_changed", resource: "mcp", action: "toggled", name, enabled });
    res.json(updated);
    ctx.dshUpdateMcp?.(ctx.runtimeMcpOverlay, req.user?.groups ?? null, req.user?.email ?? undefined).catch((e) => console.warn(`[extensions] dsh MCP update failed: ${e.message}`));
  });

  // List all skills (file-based + custom from database).
  // File skills are not DB rows; their extension metadata is derived from the
  // bundle manifest: names in manifest `skills` are "bundled" and take
  // locked/permissions from the manifest's permissions map ("skill:<name>").
  app.get("/api/extensions/skills", async (req, res) => {
    // add-skill-display-annotations 2.2: the list face projects supply
    // annotations per request locale (same resolution as /api/extensions/mcp).
    // File skills read the repo annotation source's `skills` key (origin
    // yizuo-file); unannotated entries stay byte-identical (no key added).
    const locale = resolveLocale({ locale: req.query.locale, acceptLanguage: req.headers["accept-language"] });
    const project = (ann) => {
      try {
        return projectAnnotation(ann, locale) ?? undefined;
      } catch {
        return undefined; // corrupt annotation → raw rendering, never a 500
      }
    };
    const fileSkills = getFileSkills().map((s) => {
      const bundled = bundle.skills.includes(s.name);
      const policy = bundled ? ctx.splitPolicy(bundle.permissions[`skill:${s.name}`]) : { locked: false, permissions: null };
      const row = {
        name: s.name,
        description: s.description,
        source: "file",
        enabled: true,
        origin: bundled ? "bundled" : "file",
        locked: policy.locked,
        permissions: policy.permissions,
      };
      // R1=方案 B: look up by name only — one namespace across both domains.
      const repo = getRepoSkillAnnotation(s.name);
      const ann = repo ? project(repo.annotation) : undefined;
      if (ann) row.annotation = ann;
      return row;
    });
    const customSkills = db.isDbReady()
      ? extensionStore.listCustomSkills().map((s) => ({
          name: s.name,
          description: s.description,
          source: "database",
          enabled: s.enabled,
          origin: "user",
          locked: false,
          permissions: null,
          // add-external-skill-install (刀二 3.4): auxiliary file PATHS only
          // (contents stay server-side) + external provenance when present;
          // both null/absent for every legacy single-file row.
          files: s.files ? Object.keys(s.files) : null,
          originMeta: s.originMeta ?? null,
        }))
      : [];
    // DB custom skills (registry installs land here) project by name from the
    // same repo source — the name namespace is the two-domain union.
    for (const row of customSkills) {
      const repo = getRepoSkillAnnotation(row.name);
      const ann = repo ? project(repo.annotation) : undefined;
      if (ann) row.annotation = ann;
    }
    res.json({ skills: [...fileSkills, ...customSkills] });
  });

  // Add a new custom skill — multipart channel first (add-packaged-skills D7,
  // entry 1): a zip package uploads as `file` with mode=preview|install.
  // Non-multipart requests fall through to the legacy JSON path untouched.
  // Same parse pipeline and limits as the external install line; the script
  // consent gate is enforced server-side inside performUpload.
  const uploadSkillPackage = ctx.upload ? ctx.upload.single("file") : null;
  app.post("/api/extensions/skills", (req, res, next) => {
    if (!String(req.headers["content-type"] ?? "").startsWith("multipart/form-data")) return next();
    if (!uploadSkillPackage) {
      return res.status(501).json({ error: "Skill package uploads are not available on this deployment" });
    }
    uploadSkillPackage(req, res, (err) => {
      if (err) return res.status(400).json({ error: `Upload rejected: ${err.message}` });
      if (!req.file) return res.status(400).json({ error: "Missing file field (the skill package zip)" });
      const mode = ["install", "seed"].includes(req.body?.mode) ? req.body.mode : "preview";
      const finish = (out) => {
        if (mode === "install") {
          broadcast({ type: "extensions_changed", resource: "skill", action: out.replaced ? "updated" : "added", name: out.skill.name });
        }
        res.json(mode === "install"
          ? {
            skill: {
              name: out.skill.name,
              description: out.skill.description,
              fileCount: out.skill.files ? Object.keys(out.skill.files).length : 0,
              originMeta: out.skill.originMeta,
            },
            replaced: out.replaced,
          }
          : mode === "seed" ? { seed: out } : { preview: out });
      };
      if (mode === "install") {
        if (!db.isDbReady()) {
          return res.status(503).json({ error: "Extensions management is disabled (database unavailable)" });
        }
        performUpload({
          buffer: req.file.buffer,
          fileName: req.file.originalname,
          fields: req.body ?? {},
          store: extensionStore,
          materialize: skillMaterialize,
          dbReady: () => db.isDbReady(),
        }).then(finish, (err) => {
          res.status(externalErrorStatus(err)).json({ error: `Package upload failed: ${err.message}`, code: err.code ?? null });
        });
      } else if (mode === "seed") {
        seedUpload({
          buffer: req.file.buffer,
          fileName: req.file.originalname,
          fields: req.body ?? {},
        }).then(finish, (err) => {
          res.status(externalErrorStatus(err)).json({ error: `Package upload failed: ${err.message}`, code: err.code ?? null });
        });
      } else {
        previewUpload({
          buffer: req.file.buffer,
          fileName: req.file.originalname,
          fields: req.body ?? {},
        }).then(finish, (err) => {
          res.status(externalErrorStatus(err)).json({ error: `Upload preview failed: ${err.message}`, code: err.code ?? null });
        });
      }
    });
  });

  // Add a new custom skill (legacy JSON path, unchanged).
  app.post("/api/extensions/skills", (req, res) => {
    if (!db.isDbReady()) {
      return res.status(503).json({ error: "Extensions management is disabled (database unavailable)" });
    }
    const { name, description, content, enabled } = req.body || {};
    if (!name || !content) {
      return res.status(400).json({ error: "Missing name or content" });
    }
    try {
      const skill = extensionStore.addCustomSkill({ name, description, content, enabled });
      // Materialize as SKILL.md so dsh-skill-filesystem hot-loads it (no restart).
      try { skillMaterialize.writeSkill(skill); } catch (e) { console.warn(`[skills] materialize write failed for "${name}": ${e.message}`); }
      broadcast({ type: "extensions_changed", resource: "skill", action: "added", name });
      res.json(skill);
    } catch (err) {
      if (err.message?.includes("UNIQUE constraint")) {
        return res.status(409).json({ error: `Skill "${name}" already exists` });
      }
      res.status(500).json(publicError(err));
    }
  });

  // Update a custom skill.
  app.put("/api/extensions/skills/:name", (req, res) => {
    if (!db.isDbReady()) {
      return res.status(503).json({ error: "Extensions management is disabled (database unavailable)" });
    }
    const { name } = req.params;
    const { description, content, enabled } = req.body || {};
    // Locked bundled skills are immutable (D6) — the manifest lock wins over
    // any DB row sharing the name.
    const updatePolicy = bundle.skills.includes(name)
      ? ctx.splitPolicy(bundle.permissions[`skill:${name}`])
      : { locked: false };
    if (updatePolicy.locked) {
      return res.status(400).json({ error: `Skill "${name}" is locked (bundled) and cannot be modified` });
    }
    const skill = extensionStore.getCustomSkill(name);
    if (!skill) {
      return res.status(404).json({ error: `Skill "${name}" not found` });
    }
    const updated = extensionStore.updateCustomSkill(name, { description, content, enabled });
    // Rewrite the materialized SKILL.md (atomic temp+rename) so the watcher
    // hot-reloads the new content; enabled=false removes the file instead.
    try { skillMaterialize.writeSkill(updated); } catch (e) { console.warn(`[skills] materialize rewrite failed for "${name}": ${e.message}`); }
    broadcast({ type: "extensions_changed", resource: "skill", action: "updated", name });
    res.json(updated);
  });

  // Remove a custom skill.
  app.delete("/api/extensions/skills/:name", (req, res) => {
    if (!db.isDbReady()) {
      return res.status(503).json({ error: "Extensions management is disabled (database unavailable)" });
    }
    const { name } = req.params;
    // A name listed in the bundle manifest's skills is bundled; its lock policy
    // wins over any DB row with the same name (locked ⇒ immutable, D6).
    const deletePolicy = bundle.skills.includes(name)
      ? ctx.splitPolicy(bundle.permissions[`skill:${name}`])
      : { locked: false };
    if (deletePolicy.locked) {
      return res.status(400).json({ error: `Skill "${name}" is locked (bundled) and cannot be removed` });
    }
    const skill = extensionStore.getCustomSkill(name);
    if (!skill) {
      return res.status(404).json({ error: `Skill "${name}" not found` });
    }
    extensionStore.removeCustomSkill(name);
    // Remove the materialized SKILL.md so the watcher hot-unloads it. The row
    // (not just the name) routes pack-owned skills out of their pack root.
    try { skillMaterialize.removeSkill(skill); } catch (e) { console.warn(`[skills] materialize remove failed for "${name}": ${e.message}`); }
    broadcast({ type: "extensions_changed", resource: "skill", action: "removed", name });
    res.json({ ok: true });
  });

  // Enable or disable a custom skill.
  app.patch("/api/extensions/skills/:name/enable", (req, res) => {
    if (!db.isDbReady()) {
      return res.status(503).json({ error: "Extensions management is disabled (database unavailable)" });
    }
    const { name } = req.params;
    const { enabled } = req.body || {};
    if (typeof enabled !== "boolean") {
      return res.status(400).json({ error: "Missing enabled (boolean)" });
    }
    // Locked bundled skills cannot be disabled (D6). Lock state comes from the
    // manifest, not the DB — file skills are never custom_skills rows.
    const togglePolicy = bundle.skills.includes(name)
      ? ctx.splitPolicy(bundle.permissions[`skill:${name}`])
      : { locked: false };
    if (togglePolicy.locked) {
      return res.status(400).json({ error: `Skill "${name}" is locked (bundled) and cannot be disabled` });
    }
    const skill = extensionStore.getCustomSkill(name);
    if (!skill) {
      return res.status(404).json({ error: `Skill "${name}" not found` });
    }
    const updated = extensionStore.toggleCustomSkill(name, enabled);
    // enabled → write SKILL.md (hot-load); disabled → remove it (hot-unload,
    // from the row's root — pack-owned skills disable out of the pack root).
    try { enabled ? skillMaterialize.writeSkill(updated) : skillMaterialize.removeSkill(updated); }
    catch (e) { console.warn(`[skills] materialize toggle failed for "${name}": ${e.message}`); }
    broadcast({ type: "extensions_changed", resource: "skill", action: "toggled", name, enabled });
    res.json(updated);
  });

  // Get the market catalog (MCP servers + skills), filtered per user: bundled
  // entries are always visible; registry entries carrying groups require a
  // user-group intersection (extension-marketplace spec). req.user is null
  // when auth is off — the machine owner, who sees everything.
  app.get("/api/extensions/market", async (req, res) => {
    try {
      const catalog = await extensionStore.getMarketCatalog(req.user ?? null);
      // Supply annotations project to the request locale server-side (the ONE
      // helper); unannotated entries pass through byte-identical.
      const locale = resolveLocale({ locale: req.query.locale, acceptLanguage: req.headers["accept-language"] });
      const project = (entry) => {
        if (!entry?.annotation) return entry;
        const projected = projectAnnotation(entry.annotation, locale);
        return projected ? { ...entry, annotation: projected } : entry;
      };
      res.json({ mcpServers: catalog.mcpServers.map(project), skills: catalog.skills.map(project) });
    } catch (err) {
      res.status(500).json(publicError(err));
    }
  });

  // Install a registry-sourced skill: fetch its SKILL.md server-side with the
  // service token (never sent to the browser), then create it through the
  // normal custom-skill path (DB row + materialized SKILL.md hot-load).
  app.post("/api/extensions/market/skills/:name/install", async (req, res) => {
    if (!db.isDbReady()) {
      return res.status(503).json({ error: "Extensions management is disabled (database unavailable)" });
    }
    const { name } = req.params;
    const entry = getMarketEntries().skills.find((s) => s.name === name);
    if (!entry) {
      return res.status(404).json({ error: `Registry skill "${name}" not found` });
    }
    // Admission mirrors the MCP market rule: a gated entry requires the
    // requester's groups to intersect. Auth off = machine owner ⇒ unrestricted.
    if (entry.groups?.length && ctx.authEnabled && !(req.user?.groups ?? []).some((g) => entry.groups.includes(g))) {
      return res.status(403).json({ error: `Skill "${name}" requires one of groups: ${entry.groups.join(", ")}` });
    }
    let raw;
    try {
      raw = await fetchMarketSkillContent(entry);
    } catch (err) {
      return res.status(502).json({ error: `Failed to fetch content for "${name}": ${redactDetail(err.message)}` });
    }
    // The fetched SKILL.md carries its own frontmatter; the materializer
    // re-adds frontmatter from the DB row, so keep only the body.
    const content = raw.replace(/^---[\s\S]*?---\s*/, "").trim();
    if (!content) {
      return res.status(502).json({ error: `Registry skill "${name}" has empty content` });
    }
    try {
      const skill = extensionStore.addCustomSkill({ name, description: entry.description, content, enabled: true });
      try { skillMaterialize.writeSkill(skill); } catch (e) { console.warn(`[skills] materialize write failed for "${name}": ${e.message}`); }
      broadcast({ type: "extensions_changed", resource: "skill", action: "added", name });
      res.json(skill);
    } catch (err) {
      if (err.message?.includes("UNIQUE constraint")) {
        return res.status(409).json({ error: `Skill "${name}" already exists` });
      }
      res.status(500).json(publicError(err));
    }
  });

  // ── External skill sources (read-only mirror, add-external-skill-sources) ──

  // Enabled sources + health, for the shelf's initial render (which tabs of
  // data to expect and how to caption them).
  app.get("/api/extensions/external/sources", (_req, res) => {
    res.json({ sources: externalSources.enabled });
  });

  // Aggregated search: fan out server-side (the browser never talks to the
  // external APIs — spec), top-N per source, grouped as returned. A failing
  // source yields its own failed/stale group; it never fails the response.
  app.get("/api/extensions/external/search", async (req, res) => {
    const q = String(req.query.q ?? "").trim();
    if (!q) return res.status(400).json({ error: "Missing q" });
    if (q.length > 200) return res.status(400).json({ error: "q too long" });
    try {
      const groups = await externalSources.searchAll(q, pageSize());
      res.json({ query: q, groups });
    } catch (err) {
      res.status(502).json({ error: `External source aggregation failed: ${redactDetail(err.message)}` });
    }
  });

  // One entry's detail, resolved through the same snapshot cache. A disabled
  // or unknown source resolves to null → 404 (no data is invented).
  app.get("/api/extensions/external/entry/:source/:slug", async (req, res) => {
    const { source, slug } = req.params;
    if (!source || !slug || String(slug).length > 200) {
      return res.status(400).json({ error: "Bad source or slug" });
    }
    try {
      const out = await externalSources.getEntry(source, String(slug));
      if (!out) return res.status(404).json({ error: "Entry not found" });
      res.json(out);
    } catch (err) {
      res.status(502).json({ error: `External source fetch failed: ${redactDetail(err.message)}` });
    }
  });

  // ── External install (刀二) ────────────────────────────────────────────────
  // Preflight description of what installing the entry would produce: fetched
  // server-side, parsed, and returned — read-only, nothing stored. This is
  // the consent panel's data source.
  app.get("/api/extensions/external/install-preview/:source/:slug", async (req, res) => {
    const { source, slug } = req.params;
    if (!source || !slug || String(slug).length > 200) {
      return res.status(400).json({ error: "Bad source or slug" });
    }
    try {
      const preview = await previewInstall({ source: String(source), slug: String(slug), registry: externalSources });
      res.json({ preview });
    } catch (err) {
      res.status(externalErrorStatus(err)).json({ error: `Install preview failed: ${err.message}`, code: err.code ?? null });
    }
  });

  // The install itself. The consent gate is enforced HERE, not in the UI: a
  // request without `confirm: true` is refused before anything is fetched or
  // written, so an API caller cannot skip the informed-consent contract.
  app.post("/api/extensions/external/install", async (req, res) => {
    const { source, slug, confirm } = req.body || {};
    if (!source || !slug || String(slug).length > 200) {
      return res.status(400).json({ error: "Missing source or slug" });
    }
    if (confirm !== true) {
      return res.status(400).json({
        error: "Installation requires explicit confirmation (confirm: true) after reviewing the install preview",
        code: "confirm-required",
      });
    }
    try {
      const out = await performInstall({
        source: String(source),
        slug: String(slug),
        registry: externalSources,
        store: extensionStore,
        materialize: skillMaterialize,
        dbReady: () => db.isDbReady(),
      });
      broadcast({ type: "extensions_changed", resource: "skill", action: out.replaced ? "updated" : "added", name: out.skill.name });
      res.json({ skill: { name: out.skill.name, description: out.skill.description, originMeta: out.skill.originMeta }, replaced: out.replaced });
    } catch (err) {
      res.status(externalErrorStatus(err)).json({ error: `Install failed: ${err.message}`, code: err.code ?? null });
    }
  });

  // ── External skill update (chat-interaction-round2) ──────────────────────
  // Keyed by the INSTALLED skill's name (its origin_meta carries the upstream
  // source/slug). Preview is read-only; the update enforces the same
  // server-side confirm gate as install, replaces the row in place (local name
  // pinned), and re-materializes through the install path — hot-reload comes
  // from the watched directory, no runtime restart.
  app.get("/api/extensions/external/update-preview/:name", async (req, res) => {
    const { name } = req.params;
    if (!name || String(name).length > 200) {
      return res.status(400).json({ error: "Bad skill name" });
    }
    try {
      const preview = await previewUpdate({
        name: String(name),
        registry: externalSources,
        store: extensionStore,
        dbReady: () => db.isDbReady(),
      });
      res.json({ preview });
    } catch (err) {
      res.status(externalErrorStatus(err)).json({ error: `Update preview failed: ${err.message}`, code: err.code ?? null });
    }
  });

  app.post("/api/extensions/external/update", async (req, res) => {
    const { name, confirm } = req.body || {};
    if (!name || String(name).length > 200) {
      return res.status(400).json({ error: "Missing skill name" });
    }
    if (confirm !== true) {
      return res.status(400).json({
        error: "Update requires explicit confirmation (confirm: true) after reviewing the update preview",
        code: "confirm-required",
      });
    }
    try {
      const out = await performUpdate({
        name: String(name),
        registry: externalSources,
        store: extensionStore,
        materialize: skillMaterialize,
        dbReady: () => db.isDbReady(),
      });
      broadcast({ type: "extensions_changed", resource: "skill", action: "updated", name: out.skill.name });
      res.json({ skill: { name: out.skill.name, description: out.skill.description, originMeta: out.skill.originMeta } });
    } catch (err) {
      res.status(externalErrorStatus(err)).json({ error: `Update failed: ${err.message}`, code: err.code ?? null });
    }
  });

  // ── Account-scoped pack installs (account-scoped-pack-install 2.1) ────────
  //
  // The identity-scoped write face the change exists for: install / upgrade /
  // uninstall an owner row in `pack_installs`. The owner comes from the SAME
  // identity source the market purchase face uses (req.user; auth off = the
  // machine owner, exactly like every credential route's `ownerKey`). The
  // global `installed_packs` layer is the image-shipped builtin projection and
  // is never written here — which is why an install for A can never appear in
  // B's list. Materializing the bytes is rematerializeInstalledPacks' job
  // (1.2): the row is the durable fact, the disk is its cache.
  //
  // No identity ⇒ 401 (the negative the change names: a process-level install
  // without an identity is only the builtin path, which stays on
  // /api/mypacks and never reaches this route).
  const packOwner = (req, res) => {
    const owner = ownerKey(req.user?.email ?? null);
    if (ctx.authEnabled && !req.user?.email) {
      res.status(401).json({ error: "Authentication required" });
      return null;
    }
    return owner;
  };

  app.get("/api/extensions/packs", (req, res) => {
    if (!db.isDbReady()) {
      return res.status(503).json({ error: "Extensions management is disabled (database unavailable)" });
    }
    const owner = packOwner(req, res);
    if (!owner) return;
    res.json({ packs: db.listEffectiveInstalledPacks(owner) });
  });

  app.post("/api/extensions/packs/install", async (req, res) => {
    if (!db.isDbReady()) {
      return res.status(503).json({ error: "Extensions management is disabled (database unavailable)" });
    }
    const owner = packOwner(req, res);
    if (!owner) return;
    const { packId, version, manifest: bodyManifest, force } = req.body || {};
    if (!packId || (bodyManifest === undefined && (version === undefined || version === null || !Number.isInteger(Number(version))))) {
      return res.status(400).json({ error: "packId and version (or a manifest) are required" });
    }
    let manifest = bodyManifest ?? null;
    const viewer = req.user ?? { email: ctx.cellUserEmail || "owner@local", groups: [] };
    // Purchase gate, same semantics as /api/mypacks/install (market-purchase-
    // gate-fail-open): paid content is not installable for an account that has
    // not bought it, and an unreachable market must not be read as "bought".
    // The code is the twin there; the two faces must move together.
    try {
      const detail = await fetchMarketDetail({ packId, viewer, localMarket: ctx.localPackMarket ?? null });
      if (detail?.pricing && !detail.purchased) {
        return res.status(402).json({
          error: "This pack is not in your purchases — buy it on the market first",
          code: "market-purchase-required",
        });
      }
    } catch (e) {
      if (e?.status === 404) {
        if (!manifest) return res.status(404).json({ error: "Pack version not found" });
      } else {
        return res.status(e?.status || 502).json({
          error: `pack marketplace unavailable — cannot verify purchase: ${e?.message || e}`,
          code: "market-unavailable",
        });
      }
    }
    try {
      if (!manifest) {
        manifest = await fetchMarketManifest({ packId, version, viewer, localMarket: ctx.localPackMarket ?? null });
      }
      const { installed, report } = accountPackInstall({ db, packId, ownerId: owner, version, manifest, force: force === true });
      broadcast({ type: "extensions_changed", resource: "pack", action: "installed", name: packId });
      res.json({ installed, report });
    } catch (err) {
      res.status(err?.status || 500).json({
        error: err.message || "install failed",
        ...(err.code ? { code: err.code } : {}),
        ...(err.details ? { details: err.details } : {}),
      });
    }
  });

  app.delete("/api/extensions/packs/:packId", (req, res) => {
    if (!db.isDbReady()) {
      return res.status(503).json({ error: "Extensions management is disabled (database unavailable)" });
    }
    const owner = packOwner(req, res);
    if (!owner) return;
    const removed = db.deletePackInstall(req.params.packId, owner);
    if (removed) {
      broadcast({ type: "extensions_changed", resource: "pack", action: "removed", name: req.params.packId });
    }
    res.status(removed ? 200 : 404).json({ removed });
  });
}
