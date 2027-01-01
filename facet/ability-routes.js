// ── Ability registry routes ──────────────────────────────────────────────────
//
// GET  /api/abilities                               list abilities (public read)
// GET  /api/abilities/stats                         read-only operations stats
// GET  /api/abilities/:id[?version=]                latest/stable/selected version
// GET  /api/abilities/:id/consumers                 packs that reference this ability via abilityRefs
// GET  /api/abilities/:id/versions/:version          immutable version record
// GET  /api/abilities/:id/versions/:version/lifecycle current version lifecycle
// POST /api/abilities/:id/versions/:version/lifecycle append lifecycle event (creator/platform)
// POST /api/abilities/validate                      validate an ability manifest
// POST /api/abilities                               publish immutable version (creator/platform)
// POST /api/abilities/resolve                       resolve refs/packId → mount snapshot
// GET  /api/abilities/mounts?abilityId=&limit=      list recorded mounts / consumers
// GET  /api/abilities/mounts/:id                    inspect a recorded mount
// POST /api/abilities/mounts/:id/refresh            re-resolve at current catalog
// GET  /api/abilities/:id/health?windowDays=&now=   per-version mounts/executions + contract health (read-only)
// GET  /api/abilities/:id/diff?from=&to=            manifest diff between two versions
// GET  /api/abilities/:id/channels/:channel/impact?version=  read-only mount impact preview for a channel move
// PUT  /api/abilities/:id/channels/:channel         move channel pointer (promote/rollback, creator/platform)
// GET  /api/abilities/channels/events?abilityId=    append-only channel pointer audit trail
// GET  /api/abilities/relations?abilityId=&version= list append-only ability lineage
// POST /api/abilities/relations                     append lineage edge (creator/platform)
// GET  /api/abilities/executions/:id                inspect a spawn execution snapshot
// GET  /api/abilities/executions?taskId=&mountId=   list spawn execution snapshots
// POST /api/abilities/executions/:id/outcome        record observed outcome/cost of a spawn execution
//
// This is a new namespace (`/api/abilities`, schema ability-catalog/2) and does
// not overwrite the existing display-only `/api/ability-catalog` v1 projection.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateAbilityManifest, normalizeAbilityRefs, ABILITY_SCHEMA, abilitySurfaceSummary } from "../packages/facet-kernel/src/ability.js";
import { projectAbilitySummaryForLocale, normalizeAbilityLocale } from "../lib/ability-i18n.js";
import { decideAbilityWrite } from "../lib/ability-auth.js";

const DEFAULT_PUBLISH_GROUPS = ["creators", "platform", "admin"];
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function abilityRefId(ref) {
  if (typeof ref === "string") {
    const at = ref.lastIndexOf("@");
    return { id: at > 0 ? ref.slice(0, at) : ref, range: at > 0 ? ref.slice(at + 1) : "" };
  }
  if (ref && typeof ref === "object") {
    return { id: String(ref.id || ""), range: String(ref.range ?? ref.version ?? "") };
  }
  return { id: "", range: "" };
}

/** Packs whose manifest abilityRefs point at this ability (read-only projection). */
export function listPackAbilityConsumers(abilityId, repoRoot = REPO_ROOT) {
  const packsDir = path.join(repoRoot, "packs");
  let entries = [];
  try {
    entries = fs.readdirSync(packsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const consumers = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    let manifest;
    try {
      manifest = JSON.parse(fs.readFileSync(path.join(packsDir, entry.name, "manifest.json"), "utf8"));
    } catch {
      continue;
    }
    if (!Array.isArray(manifest?.abilityRefs)) continue;
    for (const rawRef of manifest.abilityRefs) {
      const ref = abilityRefId(rawRef);
      if (ref.id !== abilityId) continue;
      consumers.push({
        packId: String(manifest.id || entry.name),
        name: String(manifest.name || manifest.id || entry.name),
        ...(ref.range ? { range: ref.range } : {}),
      });
    }
  }
  return consumers.sort((a, b) => a.packId.localeCompare(b.packId));
}
const LIFECYCLE_STATUSES = new Set(["deprecated", "archived", "retired"]);

class AbilityPromotionInputError extends Error {
  constructor(message) {
    super(message);
    this.code = "ABILITY_PROMOTION_POLICY_INVALID";
    this.status = 400;
  }
}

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

export function registerAbilityRoutes(app, { store, resolveUser = null, publishGroups = DEFAULT_PUBLISH_GROUPS, rbac = null } = {}) {
  if (!store) throw new TypeError("registerAbilityRoutes requires an ability store");
  const allowed = new Set((publishGroups || DEFAULT_PUBLISH_GROUPS).map((g) => String(g).toLowerCase()));

  const auth = (req) => (typeof resolveUser === "function" ? resolveUser(req) : null);
  const authorize = async (req, res, descriptor) => {
    const user = auth(req);
    const verdict = await decideAbilityWrite({ req, user, descriptor, allowedGroups: allowed, rbac });
    if (!verdict.ok) {
      sendError(res, verdict.status, verdict.error, verdict.message, verdict.extra ?? {});
      return null;
    }
    return user;
  };

  app.get("/api/abilities", (req, res) => {
    res.setHeader("cache-control", "no-store");
    const abilities = store.listAbilities().map((ability) => {
      const detail = store.getAbility(ability.id);
      const summary = abilitySurfaceSummary(detail?.manifest);
      const presentation =
        detail?.manifest?.presentation && typeof detail.manifest.presentation === "object" && !Array.isArray(detail.manifest.presentation)
          ? detail.manifest.presentation
          : undefined;
      return {
        ...ability,
        surfaces: summary.surfaces,
        surfaceCounts: summary.surfaceCounts,
        ...(presentation ? { presentation } : {}),
      };
    });
    const locale = normalizeAbilityLocale(req.query?.locale);
    const projected = locale ? abilities.map((ability) => projectAbilitySummaryForLocale(ability, locale)) : abilities;
    res.json({
      schema: "ability-catalog/2",
      count: projected.length,
      ...(locale ? { locale } : {}),
      abilities: projected,
    });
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

  app.post("/api/abilities/mounts/refresh", async (req, res) => {
    const user = await authorize(req, res, "mountsRefresh");
    if (!user) return;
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

  app.post("/api/abilities/mounts/:id/refresh", async (req, res) => {
    const user = await authorize(req, res, "mountRefresh");
    if (!user) return;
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

  app.post("/api/abilities/relations", async (req, res) => {
    const user = await authorize(req, res, "relationRecord");
    if (!user) return;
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

  app.post("/api/abilities/executions/:id/outcome", async (req, res) => {
    const user = await authorize(req, res, "executionOutcome");
    if (!user) return;
    try {
      const body = req.body || {};
      const execution = store.recordSpawnOutcome(req.params.id, {
        outcome: body.outcome ?? "unknown",
        durationMs: body.durationMs ?? body.duration_ms ?? null,
        tokens: body.tokens ?? null,
        costUsd: body.costUsd ?? body.cost_usd ?? null,
        turnCount: body.turnCount ?? body.turn_count ?? null,
        finishedAt: body.finishedAt ?? body.finished_at ?? null,
        error: body.error ?? null,
      });
      res.json({ ok: true, execution });
    } catch (err) {
      handleStoreError(res, err);
    }
  });

  app.post("/api/abilities", async (req, res) => {
    const user = await authorize(req, res, "publish");
    if (!user) return;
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

  app.get("/api/abilities/:id/health", (req, res) => {
    try {
      const windowDaysRaw = typeof req.query.windowDays === "string" ? req.query.windowDays.trim() : "";
      const windowDays = windowDaysRaw === "" ? 30 : Number(windowDaysRaw);
      const now = typeof req.query.now === "string" && req.query.now.trim() ? req.query.now.trim() : undefined;
      const health = store.getAbilityHealth({ abilityId: req.params.id, windowDays, ...(now ? { now } : {}) });
      res.setHeader("cache-control", "no-store");
      res.json({ ok: true, health });
    } catch (err) {
      handleStoreError(res, err);
    }
  });

  app.get("/api/abilities/:id/diff", (req, res) => {
    try {
      const from = typeof req.query.from === "string" ? req.query.from.trim() : "";
      const to = typeof req.query.to === "string" ? req.query.to.trim() : "";
      if (!from || !to) {
        return sendError(res, 400, "ability_diff_params_required", "query parameters 'from' and 'to' are required");
      }
      const diff = store.getAbilityDiff(req.params.id, from, to);
      res.setHeader("cache-control", "no-store");
      res.json({ ok: true, diff });
    } catch (err) {
      handleStoreError(res, err);
    }
  });

  app.get("/api/abilities/:id/channels/:channel/impact", (req, res) => {
    try {
      const version = typeof req.query.version === "string" ? req.query.version.trim() : "";
      if (!version) {
        return sendError(res, 400, "ability_impact_version_required", "query parameter 'version' is required");
      }
      const impact = store.previewChannelMove({ abilityId: req.params.id, channel: req.params.channel, version });
      const diff = impact.fromVersion ? store.getAbilityDiff(req.params.id, impact.fromVersion, impact.toVersion) : null;
      res.setHeader("cache-control", "no-store");
      res.json({ ok: true, schema: "ability-channel-impact/1", impact, diff });
    } catch (err) {
      handleStoreError(res, err);
    }
  });

  app.get("/api/abilities/:id/rollouts", (req, res) => {
    try {
      const rollouts = store.listRollouts({ abilityId: req.params.id });
      res.setHeader("cache-control", "no-store");
      res.json({ ok: true, schema: "ability-rollouts/1", count: rollouts.length, rollouts });
    } catch (err) {
      handleStoreError(res, err);
    }
  });

  app.put("/api/abilities/:id/channels/:channel/rollout", async (req, res) => {
    const user = await authorize(req, res, "rolloutSet");
    if (!user) return;
    try {
      const body = req.body || {};
      if (body.clear === true) {
        const cleared = store.clearRollout({ abilityId: req.params.id, channel: req.params.channel });
        return res.json({ ok: true, cleared: cleared.cleared, abilityId: cleared.abilityId, channel: cleared.channel });
      }
      const result = store.setRollout({
        abilityId: req.params.id,
        channel: req.params.channel,
        version: body.version,
        percentage: body.percentage,
        baselineVersion: body.baselineVersion ?? body.baseline_version ?? null,
        updatedBy: user.email || null,
      });
      res.json({ ok: true, rollout: result.rollout });
    } catch (err) {
      handleStoreError(res, err);
    }
  });

  app.get("/api/abilities/:id/channels/:channel/promotion", (req, res) => {
    try {
      const version = typeof req.query.version === "string" ? req.query.version.trim() : "";
      if (!version) return sendError(res, 400, "ability_promotion_version_required", "query parameter 'version' is required");
      const numeric = (key) => {
        const raw = req.query[key];
        if (raw == null || raw === "") return null;
        const n = Number(raw);
        if (!Number.isFinite(n)) throw new AbilityPromotionInputError(`query parameter '${key}' must be a number`);
        return n;
      };
      const policy = {};
      const windowDays = numeric("windowDays");
      const minContractSamples = numeric("minContractSamples");
      const maxBlockedRate = numeric("maxBlockedRate");
      const minOutcomeSamples = numeric("minOutcomeSamples");
      const maxFailureRate = numeric("maxFailureRate");
      if (windowDays != null) policy.windowDays = windowDays;
      if (minContractSamples != null) policy.minContractSamples = minContractSamples;
      if (maxBlockedRate != null) policy.maxBlockedRate = maxBlockedRate;
      if (minOutcomeSamples != null) policy.minOutcomeSamples = minOutcomeSamples;
      if (maxFailureRate != null) policy.maxFailureRate = maxFailureRate;
      if (req.query.requireHighRiskConfirmation === "false") policy.requireHighRiskConfirmation = false;
      const now = typeof req.query.now === "string" && req.query.now.trim() ? req.query.now.trim() : null;
      const evaluation = store.evaluateChannelPromotion({
        abilityId: req.params.id,
        channel: req.params.channel,
        version,
        policy: Object.keys(policy).length ? policy : null,
        now,
      });
      res.setHeader("cache-control", "no-store");
      res.json({ ok: true, schema: "ability-promotion-eval/1", evaluation });
    } catch (err) {
      handleStoreError(res, err);
    }
  });

  app.put("/api/abilities/:id/channels/:channel", async (req, res) => {
    const user = await authorize(req, res, "channelMove");
    if (!user) return;
    try {
      const body = req.body || {};
      const gate = body.gate === true || (body.policy != null && typeof body.policy === "object");
      const params = {
        abilityId: req.params.id,
        channel: req.params.channel,
        version: body.version,
        reason: body.reason ?? null,
        actor: user.email || null,
      };
      const result = gate
        ? store.promoteChannel({ ...params, policy: body.policy ?? null, confirm: body.confirm === true, windowDays: body.windowDays ?? null, now: body.now ?? null })
        : store.setChannel(params);
      res.json({
        ok: true,
        unchanged: result.unchanged,
        abilityId: result.abilityId,
        channel: result.channel,
        fromVersion: result.fromVersion,
        version: result.version,
        event: result.event ?? null,
        promotion: result.promotion ?? null,
        ability: result.ability,
      });
    } catch (err) {
      handleStoreError(res, err);
    }
  });

  app.post("/api/abilities/:id/channels/:channel/rollback", async (req, res) => {
    const user = await authorize(req, res, "channelRollback");
    if (!user) return;
    try {
      const body = req.body || {};
      const result = store.rollbackChannel({
        abilityId: req.params.id,
        channel: req.params.channel,
        toVersion: body.toVersion ?? body.to_version ?? null,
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
        rolledBackFrom: result.rolledBackFrom ?? null,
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

  app.post("/api/abilities/:id/versions/:version/lifecycle", async (req, res) => {
    const user = await authorize(req, res, "lifecycleSet");
    if (!user) return;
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

  app.get("/api/abilities/grants", (req, res) => {
    try {
      const scopeType = req.query.scopeType ?? req.query.scope_type ?? null;
      const scopeId = req.query.scopeId ?? req.query.scope_id ?? null;
      const grants = store.listGrants({ scopeType, scopeId });
      res.setHeader("cache-control", "no-store");
      res.json({ ok: true, schema: "ability-grants/1", count: grants.length, grants });
    } catch (err) {
      handleStoreError(res, err);
    }
  });

  app.put("/api/abilities/grants", async (req, res) => {
    const user = await authorize(req, res, "grantsSet");
    if (!user) return;
    try {
      const body = req.body || {};
      const permissions = Array.isArray(body.permissions) ? body.permissions : null;
      const grant = store.setGrant({
        agentId: typeof body.agentId === "string" && body.agentId.trim() ? body.agentId.trim() : null,
        packId: typeof body.packId === "string" && body.packId.trim() ? body.packId.trim() : null,
        permissions,
        updatedBy: user.email || null,
      });
      res.json({ ok: true, grant });
    } catch (err) {
      handleStoreError(res, err);
    }
  });

  app.get("/api/abilities/contract-events", (req, res) => {
    try {
      let ok = null;
      const rawOk = req.query.ok;
      if (rawOk === "true" || rawOk === "1") ok = true;
      else if (rawOk === "false" || rawOk === "0" || rawOk === "blocked") ok = false;
      const events = store.listContractEvents({
        abilityId: req.query.abilityId ?? req.query.ability_id ?? null,
        version: req.query.version ?? req.query.abilityVersion ?? req.query.ability_version ?? null,
        mountId: req.query.mountId ?? req.query.mount_id ?? null,
        ok,
        code: typeof req.query.code === "string" && req.query.code.trim() ? req.query.code.trim() : null,
        limit: req.query.limit,
      });
      res.setHeader("cache-control", "no-store");
      res.json({ ok: true, schema: "ability-contract-events/1", count: events.length, events });
    } catch (err) {
      handleStoreError(res, err);
    }
  });

  app.get("/api/abilities/:id/consumers", (req, res) => {
    const ability = store.getAbility(req.params.id);
    if (!ability) return sendError(res, 404, "ability_not_found", `ability '${req.params.id}' not found`);
    const consumers = listPackAbilityConsumers(req.params.id);
    res.json({ ok: true, schema: "ability-pack-consumers/1", count: consumers.length, consumers });
  });

  app.get("/api/abilities/:id", (req, res) => {
    const version = typeof req.query.version === "string" && req.query.version.trim() ? req.query.version.trim() : null;
    const ability = store.getAbility(req.params.id, { version });
    if (!ability) return sendError(res, 404, "ability_not_found", `ability '${req.params.id}' not found`);
    const locale = normalizeAbilityLocale(req.query?.locale);
    res.json({
      ok: true,
      ...(locale ? { locale } : {}),
      ability: locale ? projectAbilitySummaryForLocale(ability, locale) : ability,
    });
  });

  return app;
}

export { normalizeAbilityRefs, validateAbilityManifest };
