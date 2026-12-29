// ── Ability registry routes ──────────────────────────────────────────────────
//
// GET  /api/abilities                               list abilities (public read)
// GET  /api/abilities/stats                         read-only operations stats
// GET  /api/abilities/:id[?version=]                latest/stable/selected version
// GET  /api/abilities/:id/versions/:version          immutable version record
// GET  /api/abilities/:id/versions/:version/lifecycle current version lifecycle
// POST /api/abilities/:id/versions/:version/lifecycle append lifecycle event (creator/platform)
// POST /api/abilities/validate                      validate an ability manifest
// POST /api/abilities                               publish immutable version (creator/platform)
// POST /api/abilities/resolve                       resolve refs/packId → mount snapshot
// GET  /api/abilities/mounts?abilityId=&limit=      list recorded mounts / consumers
// GET  /api/abilities/mounts/:id                    inspect a recorded mount
// POST /api/abilities/mounts/:id/refresh            re-resolve at current catalog
// PUT  /api/abilities/:id/channels/:channel         move channel pointer (promote/rollback, creator/platform)
// GET  /api/abilities/channels/events?abilityId=    append-only channel pointer audit trail
// GET  /api/abilities/relations?abilityId=&version= list append-only ability lineage
// POST /api/abilities/relations                     append lineage edge (creator/platform)
// GET  /api/abilities/executions/:id                inspect a spawn execution snapshot
// GET  /api/abilities/executions?taskId=&mountId=   list spawn execution snapshots
//
// This is a new namespace (`/api/abilities`, schema ability-catalog/2) and does
// not overwrite the existing display-only `/api/ability-catalog` v1 projection.

import { validateAbilityManifest, normalizeAbilityRefs, ABILITY_SCHEMA } from "../packages/facet-kernel/src/ability.js";

const DEFAULT_PUBLISH_GROUPS = ["creators", "platform", "admin"];
const LIFECYCLE_STATUSES = new Set(["deprecated", "archived", "retired"]);

function isValidReplacedBy(value) {
  if (typeof value === "string") return value.trim().length > 0;
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const abilityId = String(value.abilityId ?? value.id ?? value.ability_id ?? "").trim();
  const version = String(value.version ?? "").trim();
  return Boolean(abilityId && version);
}

function sendError(res, status, error, message, extra = {}) {
  res.status(status).json({ error, message, ...extra });
}

function handleStoreError(res, err) {
  const status = Number(err?.status) || 400;
  const details = err?.details;
  const hasDetails = Array.isArray(details)
    ? details.length > 0
    : Boolean(details && typeof details === "object" && Object.keys(details).length > 0);
  res.status(status).json({
    error: String(err?.code || "ability_error").toLowerCase(),
    message: err?.message || String(err),
    ...(hasDetails ? { details } : {}),
  });
}

export function registerAbilityRoutes(app, { store, resolveUser = null, publishGroups = DEFAULT_PUBLISH_GROUPS } = {}) {
  if (!store) throw new TypeError("registerAbilityRoutes requires an ability store");
  const allowed = new Set((publishGroups || DEFAULT_PUBLISH_GROUPS).map((g) => String(g).toLowerCase()));

  const auth = (req) => (typeof resolveUser === "function" ? resolveUser(req) : null);
  const canPublish = (user) => Boolean(user) && (user.groups || []).some((g) => allowed.has(String(g).toLowerCase()));

  app.get("/api/abilities", (_req, res) => {
    res.setHeader("cache-control", "no-store");
    const abilities = store.listAbilities();
    res.json({ schema: "ability-catalog/2", count: abilities.length, abilities });
  });

  app.get("/api/abilities/stats", (req, res) => {
    try {
      const now = typeof req.query.now === "string" && req.query.now.trim() ? req.query.now.trim() : undefined;
      const stats = store.getStats(now ? { now } : {});
      res.setHeader("cache-control", "no-store");
      res.json({ ok: true, stats });
    } catch (err) {
      handleStoreError(res, err);
    }
  });

  app.post("/api/abilities/validate", (req, res) => {
    const manifest = req.body?.manifest ?? req.body;
    const verdict = validateAbilityManifest(manifest);
    res.status(verdict.ok ? 200 : 400).json({ ok: verdict.ok, schema: ABILITY_SCHEMA, errors: verdict.errors });
  });

  app.post("/api/abilities/resolve", (req, res) => {
    try {
      const body = req.body || {};
      const mode = body.mode === "resident" ? "resident" : "spawn";
      const record = body.record !== false;
      const hasRefs = Array.isArray(body.bindings) || Array.isArray(body.refs);
      const result = store.resolve({
        bindings: hasRefs ? (body.bindings ?? body.refs) : null,
        packId: body.packId ?? null,
        agentId: body.agentId ?? null,
        mode,
        record,
      });
      res.json({ ok: true, mountId: result.mountId, snapshot: result.snapshot });
    } catch (err) {
      handleStoreError(res, err);
    }
  });

  app.get("/api/abilities/mounts", (req, res) => {
    try {
      const filters = {
        abilityId: req.query.abilityId ?? req.query.ability_id ?? null,
        agentId: req.query.agentId ?? req.query.agent_id ?? null,
        mode: req.query.mode ?? null,
        version: req.query.version ?? null,
      };
      const limit = Math.max(1, Math.min(500, Math.floor(Number(req.query.limit) || 100)));
      const offset = Math.max(0, Math.floor(Number(req.query.offset) || 0));
      const mounts = store.listMounts({ ...filters, limit, offset });
      const total = typeof store.countMounts === "function" ? store.countMounts(filters) : mounts.length;
      res.setHeader("cache-control", "no-store");
      res.json({
        ok: true,
        schema: "ability-mounts/1",
        count: mounts.length,
        total,
        limit,
        offset,
        hasMore: offset + mounts.length < total,
        mounts,
      });
    } catch (err) {
      handleStoreError(res, err);
    }
  });

  app.post("/api/abilities/mounts/refresh", (req, res) => {
    const user = auth(req);
    if (!user) return sendError(res, 401, "authentication_required", "Authentication is required to refresh ability mounts");
    if (!canPublish(user)) return sendError(res, 403, "forbidden", `Refreshing ability mounts requires one of groups: ${[...allowed].join(", ")}`);
    try {
      const body = req.body || {};
      const result = store.refreshMounts({
        abilityId: body.abilityId ?? body.ability_id ?? null,
        agentId: body.agentId ?? body.agent_id ?? null,
        dryRun: body.dryRun === true || body.dry_run === true,
        limit: body.limit,
      });
      res.json({ ok: true, schema: "ability-mount-refresh/1", ...result });
    } catch (err) {
      handleStoreError(res, err);
    }
  });

  app.get("/api/abilities/channels/events", (req, res) => {
    try {
      const events = store.listChannelEvents({
        abilityId: req.query.abilityId ?? req.query.ability_id ?? null,
        channel: req.query.channel ?? null,
        limit: req.query.limit,
      });
      res.setHeader("cache-control", "no-store");
      res.json({ ok: true, schema: "ability-channel-events/1", count: events.length, events });
    } catch (err) {
      handleStoreError(res, err);
    }
  });

  app.get("/api/abilities/mounts/:id", (req, res) => {
    const mount = store.getMount(req.params.id);
    if (!mount) return sendError(res, 404, "ability_mount_not_found", `ability mount '${req.params.id}' not found`);
    res.json({ ok: true, mount });
  });

  app.post("/api/abilities/mounts/:id/refresh", (req, res) => {
    try {
      const result = store.refreshMount(req.params.id);
      res.json({
        ok: true,
        mountId: result.mountId,
        changed: result.changed,
        retained: Boolean(result.retained),
        ...(result.warning ? { warning: result.warning } : {}),
        previousDigest: result.previousDigest,
        digest: result.digest,
        snapshot: result.snapshot,
        mount: result.mount,
      });
    } catch (err) {
      handleStoreError(res, err);
    }
  });

  app.get("/api/abilities/relations", (req, res) => {
    try {
      const relation = typeof req.query.relation === "string" && req.query.relation.trim() ? req.query.relation.trim() : null;
      const relations = store.listRelations({
        abilityId: req.query.abilityId ?? req.query.ability_id ?? null,
        version: req.query.version ?? null,
        direction: req.query.direction ?? "both",
        relation,
        limit: req.query.limit,
      });
      res.setHeader("cache-control", "no-store");
      res.json({ ok: true, schema: "ability-lineage/1", count: relations.length, relations });
    } catch (err) {
      handleStoreError(res, err);
    }
  });

  app.post("/api/abilities/relations", (req, res) => {
    const user = auth(req);
    if (!user) return sendError(res, 401, "authentication_required", "Authentication is required to record an ability relation");
    if (!canPublish(user)) return sendError(res, 403, "forbidden", `Recording an ability relation requires one of groups: ${[...allowed].join(", ")}`);
    try {
      const body = req.body || {};
      const result = store.recordRelation({
        from: body.from,
        to: body.to ?? null,
        relation: body.relation,
        reason: body.reason ?? null,
        createdBy: user.email || null,
      });
      res.status(result.unchanged ? 200 : 201).json({ ok: true, unchanged: result.unchanged, relation: result.relation });
    } catch (err) {
      handleStoreError(res, err);
    }
  });

  app.get("/api/abilities/executions", (req, res) => {
    const executions = store.listSpawnExecutions({
      taskId: req.query.taskId ?? req.query.task_id ?? null,
      mountId: req.query.mountId ?? req.query.mount_id ?? null,
      limit: req.query.limit,
    });
    res.setHeader("cache-control", "no-store");
    res.json({ ok: true, schema: "ability-spawn-executions/1", count: executions.length, executions });
  });

  app.get("/api/abilities/executions/:id", (req, res) => {
    const execution = store.getSpawnExecution(req.params.id);
    if (!execution) return sendError(res, 404, "ability_execution_not_found", `ability spawn execution '${req.params.id}' not found`);
    res.json({ ok: true, execution });
  });

  app.post("/api/abilities", (req, res) => {
    const user = auth(req);
    if (!user) return sendError(res, 401, "authentication_required", "Authentication is required to publish an ability");
    if (!canPublish(user)) return sendError(res, 403, "forbidden", `Publishing an ability requires one of groups: ${[...allowed].join(", ")}`);
    try {
      const body = req.body || {};
      const manifest = body.manifest ?? body;
      const result = store.publish({ manifest, channel: body.channel || "stable", publishedBy: user.email || null });
      res.status(result.unchanged ? 200 : 201).json({
        ok: true,
        unchanged: result.unchanged,
        abilityId: result.abilityId,
        version: result.version,
        digest: result.digest,
        channel: result.channel || body.channel || "stable",
        publishedAt: result.publishedAt,
        compatibility: result.compatibility ?? null,
      });
    } catch (err) {
      handleStoreError(res, err);
    }
  });

  app.put("/api/abilities/:id/channels/:channel", (req, res) => {
    const user = auth(req);
    if (!user) return sendError(res, 401, "authentication_required", "Authentication is required to move an ability channel pointer");
    if (!canPublish(user)) return sendError(res, 403, "forbidden", `Moving an ability channel requires one of groups: ${[...allowed].join(", ")}`);
    try {
      const body = req.body || {};
      const result = store.setChannel({
        abilityId: req.params.id,
        channel: req.params.channel,
        version: body.version,
        reason: body.reason ?? null,
        actor: user.email || null,
      });
      res.json({
        ok: true,
        unchanged: result.unchanged,
        abilityId: result.abilityId,
        channel: result.channel,
        fromVersion: result.fromVersion,
        version: result.version,
        event: result.event ?? null,
        ability: result.ability,
      });
    } catch (err) {
      handleStoreError(res, err);
    }
  });

  app.get("/api/abilities/:id/versions/:version/lifecycle", (req, res) => {
    try {
      const lifecycle = store.getVersionLifecycle(req.params.id, req.params.version);
      if (!lifecycle) return sendError(res, 404, "ability_version_not_found", `ability '${req.params.id}@${req.params.version}' not found`);
      res.setHeader("cache-control", "no-store");
      res.json({ ok: true, abilityId: req.params.id, version: req.params.version, lifecycle });
    } catch (err) {
      handleStoreError(res, err);
    }
  });

  app.post("/api/abilities/:id/versions/:version/lifecycle", (req, res) => {
    const user = auth(req);
    if (!user) return sendError(res, 401, "authentication_required", "Authentication is required to change an ability version lifecycle");
    if (!canPublish(user)) return sendError(res, 403, "forbidden", `Changing an ability version lifecycle requires one of groups: ${[...allowed].join(", ")}`);
    try {
      const body = req.body || {};
      const status = typeof body.status === "string" ? body.status.trim().toLowerCase() : "";
      if (!LIFECYCLE_STATUSES.has(status)) {
        return sendError(res, 400, "ability_lifecycle_invalid", "status must be one of: deprecated, archived, retired");
      }
      const replacedBy = body.replacedBy ?? null;
      if (replacedBy !== null && !isValidReplacedBy(replacedBy)) {
        return sendError(res, 400, "ability_lifecycle_invalid", "replacedBy must identify an ability version (abilityId + version or 'id@version')");
      }
      if (body.reason !== undefined && body.reason !== null && typeof body.reason !== "string") {
        return sendError(res, 400, "ability_lifecycle_invalid", "reason must be a string");
      }
      const result = store.setVersionLifecycle({
        abilityId: req.params.id,
        version: req.params.version,
        status,
        replacedBy,
        reason: body.reason ?? null,
        actor: user.email || null,
      });
      res.status(result.unchanged ? 200 : 201).json({
        ok: true,
        unchanged: result.unchanged,
        abilityId: result.abilityId,
        version: result.version,
        lifecycle: result.lifecycle,
        relation: result.relation,
        ability: result.ability,
      });
    } catch (err) {
      handleStoreError(res, err);
    }
  });

  app.get("/api/abilities/:id/versions/:version", (req, res) => {
    const version = store.getVersion(req.params.id, req.params.version);
    if (!version) return sendError(res, 404, "ability_version_not_found", `ability '${req.params.id}@${req.params.version}' not found`);
    res.json({ ok: true, abilityId: req.params.id, ...version });
  });

  app.get("/api/abilities/:id", (req, res) => {
    const version = typeof req.query.version === "string" && req.query.version.trim() ? req.query.version.trim() : null;
    const ability = store.getAbility(req.params.id, { version });
    if (!ability) return sendError(res, 404, "ability_not_found", `ability '${req.params.id}' not found`);
    res.json({ ok: true, ability });
  });

  return app;
}

export { normalizeAbilityRefs, validateAbilityManifest };
