// ── Spec-Driven Harness layer HTTP faces (harness-layer-api/1) ─────────────
//
// Read/write surfaces for:
//   · harness contract audit             GET  /api/harness/contract
//   · reusable capability ledger         GET/POST /api/harness/capabilities, POST .../capabilities/reuse
//   · multi-harness memory contract      GET/POST /api/harness/memory/candidates, entries, health,
//                                        context-pack (JSON or markdown), eval, feedback, accept/reject,
//                                        maintenance/runs, reviews (keep/pin/unpin/expire)
//   · multi-perspective ledger           GET  /api/harness/perspective, GET/POST /api/harness/interactions, ack
//   · runtime assemblies                 GET/POST /api/harness/runtime/assemblies, GET .../:id
//   · runtime executions/checkpoints/leases/turns: read faces + POST execution audit
//   · one overview for the observability board: GET /api/harness/overview
//
// Auth matches /api/collab/*: anonymous 401, missing PG 503, invalid input 400,
// cross-tenant 403 (never silent coercion).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHarnessLayerStore } from "../lib/harness-layer-store.js";
import { createWorkNarrativeStore } from "../lib/work-narrative-store.js";
import {
  renderMemoryContextMarkdown,
  summarizeBoardMemoryHealth,
} from "../lib/harness-memory-contract.js";
import {
  projectPerspective,
  renderPerspectiveMarkdown,
} from "../lib/perspective-ledger.js";
import {
  buildMemoryReviewQueue,
  filterMemoryReviewQueue,
} from "../lib/memory-review-queue.js";
import { summarizeBoardContract } from "../lib/harness-contract.js";
import {
  buildRuntimeAssembly,
  verifyRuntimeAssembly,
  runtimeAssemblySummary,
} from "../lib/capability-runtime.js";
import { auditContractRepo } from "../scripts/lib/harness-contract-repo.js";
import { summarizeMemoryConflicts } from "../lib/memory-conflict.js";

export const HARNESS_LAYER_API_SCHEMA = "harness-layer-api/1";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, authorization, x-facet-token, x-facet-user",
  "Access-Control-Allow-Credentials": "false",
};

function sendError(res, err) {
  const code = err?.code ?? "HARNESS_LAYER_FAILED";
  const statusMap = {
    HARNESS_LAYER_PG_REQUIRED: 503,
    WORK_NARRATIVE_PG_REQUIRED: 503,
    HARNESS_CROSS_TENANT: 403,
    CAPABILITY_NOT_FOUND: 404,
    CAPABILITY_NOT_READY: 409,
    CAPABILITY_CANDIDATE_NOT_FOUND: 404,
    CAPABILITY_CANDIDATE_REJECTED: 409,
    CAPABILITY_CANDIDATE_ALREADY_PROMOTED: 409,
    MEMORY_CANDIDATE_NOT_FOUND: 404,
    MEMORY_ENTRY_NOT_FOUND: 404,
    MEMORY_REVIEW_BATCH_NOT_FOUND: 404,
    MEMORY_REVIEW_BATCH_CONFLICT: 409,
    MEMORY_TRANSFER_RUN_NOT_FOUND: 404,
    MEMORY_TRANSFER_RUN_CONFLICT: 409,
    MEMORY_CONFLICT_NOT_FOUND: 404,
    MEMORY_CONFLICT_ALREADY_RESOLVED: 409,
    MEMORY_CONFLICT_TARGET_STALE: 409,
    MEMORY_LINEAGE_ENTRY_NOT_FOUND: 404,
    MEMORY_AS_OF_INVALID: 400,
    INTERACTION_NOT_FOUND: 404,
    PERSPECTIVE_NOT_FOUND: 404,
    RUNTIME_ASSEMBLY_NOT_FOUND: 404,
  };
  let status = statusMap[code] ?? 400;
  if (code.startsWith("CAPABILITY_") && code !== "CAPABILITY_NOT_FOUND" && code !== "CAPABILITY_NOT_READY") status = 400;
  if (code.startsWith("MEMORY_") && !["MEMORY_CANDIDATE_NOT_FOUND", "MEMORY_ENTRY_NOT_FOUND", "MEMORY_REVIEW_BATCH_NOT_FOUND", "MEMORY_REVIEW_BATCH_CONFLICT", "MEMORY_TRANSFER_RUN_NOT_FOUND", "MEMORY_TRANSFER_RUN_CONFLICT", "MEMORY_CONFLICT_NOT_FOUND", "MEMORY_CONFLICT_ALREADY_RESOLVED", "MEMORY_CONFLICT_TARGET_STALE", "MEMORY_LINEAGE_ENTRY_NOT_FOUND"].includes(code)) status = 400;
  if (code.startsWith("INTERACTION_") && code !== "INTERACTION_NOT_FOUND") status = 400;
  if (code.startsWith("PERSPECTIVE_") && code !== "PERSPECTIVE_NOT_FOUND") status = 400;
  if (!["GET", "POST"].includes(String(err?.method ?? "")) && status === 400) status = 400;
  res.status(status).json({
    ok: false,
    schema: HARNESS_LAYER_API_SCHEMA,
    error: code,
    message: err?.message ?? String(err),
    ...(err?.details ? { details: err.details } : {}),
  });
}

function actorFromUser(user, env = process.env) {
  if (!user) return null;
  const groups = Array.isArray(user.groups)
    ? user.groups
    : typeof user.groups === "string"
      ? user.groups.split(",").map((s) => s.trim()).filter(Boolean)
      : [];
  const tenantId = String(user.tenantId ?? user.tenant ?? env?.FACET_HARNESS_TENANT_ID ?? env?.FACET_COLLAB_TENANT_ID ?? "").trim() || null;
  const email = user.email ?? null;
  const id = email ?? (user.id !== undefined ? String(user.id) : user.name ? String(user.name) : null);
  if (!id) return null;
  return { id, email: email ?? (id.includes("@") ? id : null), name: user.name ?? id, tenantId, groups };
}

function parseLimit(v, def = 100, max = 500) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.min(max, Math.trunc(n)) : def;
}

function findWorkspaceRoot(env = process.env) {
  const starts = [
    env?.FACET_WORKSPACE_ROOT,
    env?.TIDE_WORKSPACE_ROOT,
    process.cwd(),
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."),
  ].filter(Boolean);
  for (const start of starts) {
    let dir = path.resolve(start);
    for (let i = 0; i < 8; i += 1) {
      if (fs.existsSync(path.join(dir, "product-blueprints"))) return dir;
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return process.cwd();
}

export function registerHarnessRoutes(
  app,
  {
    resolveUser,
    env = process.env,
    now = () => Date.now(),
    createStore = () => createHarnessLayerStore({ env }),
    createNarrativeStore = () => createWorkNarrativeStore({ env }),
    contractRoot = null,
    adminIds = null,
  } = {},
) {
  if (typeof resolveUser !== "function") {
    throw new TypeError("registerHarnessRoutes requires resolveUser(req)");
  }
  const admins = Array.isArray(adminIds)
    ? adminIds
    : String(env?.FACET_HARNESS_ADMINS ?? env?.FACET_COLLAB_MEMORY_ADMINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const workspaceRoot = contractRoot || findWorkspaceRoot(env);

  const routes = [
    "/api/harness/overview",
    "/api/harness/contract",
    "/api/harness/capabilities",
    "/api/harness/capabilities/reuse",
    "/api/harness/capability-candidates",
    "/api/harness/capability-candidates/:id",
    "/api/harness/capability-candidates/:id/promote",
    "/api/harness/capability-candidates/:id/reject",
    "/api/harness/memory/candidates",
    "/api/harness/memory/entries",
    "/api/harness/memory/entries/:id/feedback",
    "/api/harness/memory/candidates/:id/accept",
    "/api/harness/memory/candidates/:id/reject",
    "/api/harness/memory/maintenance",
    "/api/harness/memory/maintenance/runs",
    "/api/harness/memory/reviews",
    "/api/harness/memory/review-queue",
    "/api/harness/memory/review-batches",
    "/api/harness/memory/review-batches/:id",
    "/api/harness/memory/transfer/export",
    "/api/harness/memory/transfer/import",
    "/api/harness/memory/transfer/runs",
    "/api/harness/memory/transfer/runs/:id",
    "/api/harness/memory/conflicts",
    "/api/harness/memory/conflicts/:id",
    "/api/harness/memory/conflicts/:id/resolve",
    "/api/harness/memory/lineage",
    "/api/harness/memory/entries/:id/lineage",
    "/api/harness/memory/health",
    "/api/harness/memory/context-pack",
    "/api/harness/memory/eval",
    "/api/harness/perspective",
    "/api/harness/interactions",
    "/api/harness/interactions/:id/ack",
    "/api/harness/runtime/assemblies",
    "/api/harness/runtime/assemblies/:id",
    "/api/harness/runtime/executions",
    "/api/harness/runtime/executions/:id",
    "/api/harness/runtime/checkpoints",
    "/api/harness/runtime/leases",
    "/api/harness/runtime/turns",
  ];
  const optionsHandler = (_req, res) => {
    for (const [k, v] of Object.entries(CORS_HEADERS)) res.setHeader(k, v);
    res.sendStatus(204);
  };
  for (const route of routes) app.options(route, optionsHandler);

  const setHeaders = (res) => {
    for (const [k, v] of Object.entries(CORS_HEADERS)) res.setHeader(k, v);
    res.setHeader("Cache-Control", "no-store");
  };
  const requireUser = (req, res) => {
    setHeaders(res);
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ ok: false, schema: HARNESS_LAYER_API_SCHEMA, error: "Authentication required", loginUrl: "/auth/login" });
      return null;
    }
    return user;
  };

  function resolveTenant(userOrReq, { body = null, query = null } = {}) {
    // Route handlers pass `req`; wrap() attaches the authenticated user on
    // `req.user`. Never treat a raw request object as a principal.
    const user = userOrReq?.user ?? userOrReq;
    const principal = actorFromUser(user, env);
    const actorTenant = principal?.tenantId || String(env?.FACET_HARNESS_TENANT_ID ?? env?.FACET_COLLAB_TENANT_ID ?? "").trim() || "default";
    const requestedRaw = body?.tenantId ?? body?.tenant_id ?? query?.tenantId ?? query?.tenant_id ?? actorTenant;
    const requested = String(requestedRaw ?? actorTenant).trim() || "default";
    const isPlatformAdmin = Boolean(
      principal && (principal.groups.includes("platform-admin") || admins.includes(principal.id) || (principal.email && admins.includes(principal.email))),
    );
    if (!isPlatformAdmin && principal?.tenantId && requested !== principal.tenantId) {
      const err = new Error(`不可访问其他租户的 Harness 层数据：actor=${principal.tenantId} requested=${requested}`);
      err.code = "HARNESS_CROSS_TENANT";
      err.details = { actorTenant: principal.tenantId, requested };
      throw err;
    }
    return { tenantId: requested, actorTenant, principal, isPlatformAdmin };
  }

  async function withStores(fn, { narrative = false } = {}) {
    let store = null;
    let narrativeStore = null;
    try {
      store = createStore();
      await store.ensureSchema();
      if (narrative) {
        try {
          narrativeStore = createNarrativeStore();
          await narrativeStore.ensureSchema();
        } catch {
          narrativeStore = null;
        }
      }
      return await fn({ store, narrativeStore });
    } finally {
      try { await store?.close?.(); } catch { /* best-effort */ }
      try { await narrativeStore?.close?.(); } catch { /* best-effort */ }
    }
  }

  function wrap(handler) {
    return async (req, res) => {
      const user = requireUser(req, res);
      if (!user) return;
      req.user = user;
      try {
        await handler(req, res, user);
      } catch (err) {
        sendError(res, err);
      }
    };
  }

  function resolveScopeQuery(query, body = null) {
    const projectId = String(body?.projectId ?? body?.project_id ?? query?.projectId ?? query?.project_id ?? "default").trim() || "default";
    const scope = String(body?.scope ?? query?.scope ?? "project").trim() || "project";
    return { projectId, scope };
  }

  app.get("/api/harness/contract", wrap(async (req, res) => {
    const { tenantId } = resolveTenant(req, { query: req.query });
    const result = await withStores(async ({ store }) => {
      const caps = await store.listCapabilities({ status: "ready", limit: 500 });
      const audit = auditContractRepo(workspaceRoot, { capabilities: caps });
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, tenantId, contractRoot: workspaceRoot, audit, board: summarizeBoardContract(audit) };
    });
    res.json(result);
  }));

  app.get("/api/harness/overview", wrap(async (req, res) => {
    const { tenantId, principal } = resolveTenant(req, { query: req.query });
    const { projectId, scope } = resolveScopeQuery(req.query);
    const role = String(req.query?.role ?? "agent").trim() || "agent";
    const result = await withStores(async ({ store }) => {
      const [caps, capAudit, health, evalRes] = await Promise.all([
        store.listCapabilities({ limit: 500 }),
        store.capabilityAudit(),
        store.memoryHealth({ tenantId, nowMs: now() }),
        store.memoryEvaluation({ tenantId, projectId, scope, role }),
      ]);
      let contract = null;
      let contractBoard = null;
      try {
        const audit = auditContractRepo(workspaceRoot, { capabilities: caps });
        contractBoard = summarizeBoardContract(audit);
        contract = {
          summary: audit.summary,
          openFailures: audit.openFailures,
          storyContracts: audit.storyContracts,
        };
      } catch (err) {
        contractBoard = { available: false, reason: String(err?.message ?? err) };
      }
      const interactions = await store.listInteractions({ tenantId, projectId, limit: 200 });
      const openInteractions = interactions.filter((i) => i.status === "open" || i.status === "acked").length;
      let runtimeAssemblies = [];
      let runtimeExecutions = [];
      let runtimeCheckpoints = [];
      let runtimeLeases = [];
      let capabilityCandidates = [];
      let capabilityCandidateAudit = null;
      let memoryCandidates = [];
      let memoryPrecipitationAudit = null;
      let memoryMaintenance = null;
      let memoryReviews = [];
      let memoryPinned = 0;
      let memoryReviewQueue = null;
      let memoryReviewBatches = [];
      let memoryTransferRuns = [];
      let memoryConflicts = [];
      let memoryLineage = null;
      let memoryLineageError = null;
      try {
        runtimeAssemblies = await store.listRuntimeAssemblies({ tenantId, projectId, limit: 20 });
      } catch { runtimeAssemblies = []; }
      try {
        runtimeExecutions = await store.listRuntimeExecutions({ tenantId, projectId, limit: 30 });
      } catch { runtimeExecutions = []; }
      try {
        runtimeCheckpoints = await store.listRuntimeCheckpoints({ tenantId, projectId, limit: 20 });
      } catch { runtimeCheckpoints = []; }
      try {
        runtimeLeases = await store.listRuntimeLeases({ tenantId, limit: 20 });
      } catch { runtimeLeases = []; }
      try {
        capabilityCandidates = await store.listCapabilityCandidates({ tenantId, projectId, limit: 20 });
        capabilityCandidateAudit = await store.capabilityCandidateAudit({ tenantId, projectId });
      } catch { capabilityCandidates = []; }
      try {
        memoryCandidates = await store.listMemoryCandidates({ tenantId, projectId, limit: 30 });
        memoryPrecipitationAudit = await store.memoryPrecipitationAudit({ tenantId, projectId });
      } catch { memoryCandidates = []; }
      try {
        if (typeof store.planMemoryMaintenance === "function") {
          const maintenancePlan = await store.planMemoryMaintenance({ tenantId, nowMs: now() });
          const maintenanceRuns = await store.listMemoryMaintenanceRuns({ tenantId, limit: 5 });
          memoryMaintenance = {
            schema: maintenancePlan.schema,
            plan: { ...maintenancePlan, actions: maintenancePlan.actions.slice(0, 20) },
            lastRun: maintenanceRuns[0] ?? null,
            runs: maintenanceRuns,
          };
        }
      } catch { memoryMaintenance = null; }
      try {
        if (typeof store.listMemoryReviews === "function") {
          const [reviewRows, activeEntries] = await Promise.all([
            store.listMemoryReviews({ tenantId, limit: 500 }),
            store.listMemoryEntries({ tenantId, status: "active", limit: 2000 }),
          ]);
          memoryReviews = reviewRows;
          memoryPinned = activeEntries.filter((e) => e.pinned).length;
        }
      } catch { memoryReviews = []; memoryPinned = 0; }
      try {
        if (typeof store.planMemoryMaintenance === "function") {
          const queuePlan = await store.planMemoryMaintenance({ tenantId, nowMs: now() });
          memoryReviewQueue = buildMemoryReviewQueue({ actions: queuePlan.actions, reviews: memoryReviews, now: now() });
        }
      } catch { memoryReviewQueue = null; }
      try {
        if (typeof store.listMemoryReviewBatches === "function") {
          memoryReviewBatches = await store.listMemoryReviewBatches({ tenantId, limit: 20 });
        }
      } catch { memoryReviewBatches = []; }
      try {
        if (typeof store.listMemoryTransferRuns === "function") {
          memoryTransferRuns = await store.listMemoryTransferRuns({ tenantId, limit: 200 });
        }
      } catch { memoryTransferRuns = []; }
      try {
        if (typeof store.listMemoryConflicts === "function") {
          memoryConflicts = await store.listMemoryConflicts({ tenantId, projectId, status: "all", limit: 500 });
        }
      } catch { memoryConflicts = []; }
      try {
        if (typeof store.listMemoryLineages === "function") {
          const explicitScope = req.query?.scope != null && String(req.query.scope).trim() ? scope : null;
          memoryLineage = await store.listMemoryLineages({ tenantId, projectId, scope: explicitScope, limit: 12 });
        }
      } catch (err) {
        memoryLineage = null;
        memoryLineageError = String(err?.message ?? err);
      }
      const memoryConflictSummary = summarizeMemoryConflicts(memoryConflicts, { now: now() });
      return {
        ok: true,
        schema: HARNESS_LAYER_API_SCHEMA,
        asOf: now(),
        tenantId,
        projectId,
        scope,
        role,
        actor: principal?.id ?? null,
        contract,
        contractBoard,
        capabilities: capAudit,
        memory: {
          health,
          board: summarizeBoardMemoryHealth(health),
          recall: evalRes,
          candidates: {
            total: memoryPrecipitationAudit?.total ?? memoryCandidates.length,
            pending: memoryPrecipitationAudit?.pending ?? memoryCandidates.filter((c) => c.status === "pending").length,
            accepted: memoryPrecipitationAudit?.accepted ?? memoryCandidates.filter((c) => c.status === "accepted").length,
            rejected: memoryPrecipitationAudit?.rejected ?? memoryCandidates.filter((c) => c.status === "rejected").length,
            byRecommendation: memoryPrecipitationAudit?.byRecommendation ?? {},
            recent: memoryCandidates.slice(0, 12),
            audit: memoryPrecipitationAudit,
          },
          maintenance: memoryMaintenance,
          reviews: {
            schema: "memory-review/1",
            pinned: memoryPinned,
            total: memoryReviews.length,
            recent: memoryReviews.slice(0, 10),
            lastReview: memoryReviews[0] ?? null,
          },
          reviewQueue: memoryReviewQueue
            ? {
                schema: memoryReviewQueue.schema,
                summary: memoryReviewQueue.summary,
                total: memoryReviewQueue.summary.total,
                items: memoryReviewQueue.items.slice(0, 20),
                top: memoryReviewQueue.items[0] ?? null,
              }
            : null,
          reviewBatches: {
            total: memoryReviewBatches.length,
            recent: memoryReviewBatches.slice(0, 8),
            lastBatch: memoryReviewBatches[0] ?? null,
          },
          transfer: {
            schema: "memory-transfer/1",
            total: memoryTransferRuns.length,
            recent: memoryTransferRuns.slice(0, 8),
            lastRun: memoryTransferRuns[0] ?? null,
          },
          conflicts: {
            schema: "memory-conflicts/1",
            summary: memoryConflictSummary,
            total: memoryConflictSummary.total,
            open: memoryConflictSummary.open,
            recent: memoryConflicts.slice(0, 12),
            recentOpen: memoryConflicts.filter((c) => c.status === "open").slice(0, 10),
          },
          lineage: memoryLineage
            ? {
                schema: memoryLineage.summary?.schema ?? "memory-lineage-summary/1",
                available: true,
                summary: memoryLineage.summary,
                total: memoryLineage.total,
                recent: memoryLineage.chains.slice(0, 12),
                anomalies: memoryLineage.anomalies,
              }
            : {
                schema: "memory-lineage-summary/1",
                available: false,
                reason: memoryLineageError,
                summary: null,
                total: null,
                recent: [],
                anomalies: [],
              },
        },
        interactions: {
          total: interactions.length,
          open: openInteractions,
          recent: interactions.slice(0, 20),
        },
        runtimeAssemblies: {
          total: runtimeAssemblies.length,
          recent: runtimeAssemblies.slice(0, 12).map((row) => ({
            ...runtimeAssemblySummary(row),
            tenantId: row.tenantId ?? tenantId,
            projectId: row.projectId ?? projectId,
            createdAt: row.createdAt ?? null,
            persistentLayers: {
              capability: row.persistentLayers?.capability ?? null,
              memory: row.persistentLayers?.memory ?? null,
            },
          })),
        },
        runtimeExecutions: {
          total: runtimeExecutions.length,
          recent: runtimeExecutions.slice(0, 12),
        },
        runtimeCheckpoints: {
          total: runtimeCheckpoints.length,
          recent: runtimeCheckpoints.slice(0, 8),
        },
        runtimeLeases: {
          total: runtimeLeases.length,
          active: runtimeLeases.filter((l) => Number(l.expiresAt ?? 0) > now()).length,
          recent: runtimeLeases.slice(0, 8),
        },
        capabilityCandidates: {
          total: capabilityCandidateAudit?.total ?? capabilityCandidates.length,
          proposed: capabilityCandidateAudit?.proposed ?? capabilityCandidates.filter((c) => c.status === "proposed").length,
          promoted: capabilityCandidateAudit?.promoted ?? capabilityCandidates.filter((c) => c.status === "promoted").length,
          rejected: capabilityCandidateAudit?.rejected ?? capabilityCandidates.filter((c) => c.status === "rejected").length,
          byRecommendation: capabilityCandidateAudit?.byRecommendation ?? {},
          recent: capabilityCandidates.slice(0, 12),
          audit: capabilityCandidateAudit,
        },
      };
    });
    res.json(result);
  }));

  app.get("/api/harness/capabilities", wrap(async (req, res) => {
    resolveTenant(req, { query: req.query });
    const status = req.query?.status ? String(req.query.status) : null;
    const kind = req.query?.kind ? String(req.query.kind) : null;
    const limit = parseLimit(req.query?.limit, 200, 500);
    const result = await withStores(async ({ store }) => {
      const capabilities = await store.listCapabilities({ status, kind, limit });
      const audit = await store.capabilityAudit();
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, capabilities, audit };
    });
    res.json(result);
  }));

  app.post("/api/harness/capabilities", wrap(async (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const { tenantId } = resolveTenant(req, { body });
    const result = await withStores(async ({ store }) => {
      const capability = await store.upsertCapability({ ...body, tenantId });
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, capability };
    });
    res.status(201).json(result);
  }));

  app.get("/api/harness/capabilities/reuse", wrap(async (req, res) => {
    resolveTenant(req, { query: req.query });
    const capabilityId = req.query?.capabilityId ? String(req.query.capabilityId) : null;
    const result = await withStores(async ({ store }) => {
      const events = await store.listCapabilityReuseEvents({ capabilityId, limit: parseLimit(req.query?.limit, 200, 500) });
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, events };
    });
    res.json(result);
  }));

  app.post("/api/harness/capabilities/reuse", wrap(async (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const { tenantId } = resolveTenant(req, { body });
    const result = await withStores(async ({ store }) => {
      const event = await store.recordCapabilityReuse({ ...body, tenantId });
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, event };
    });
    res.status(201).json(result);
  }));

  function assertCandidateTenant(candidate, tenantId, isPlatformAdmin) {
    if (candidate && candidate.tenantId !== tenantId && !isPlatformAdmin) {
      const err = new Error(`不可访问其他租户的能力候选：requested=${tenantId} candidate=${candidate.tenantId}`);
      err.code = "HARNESS_CROSS_TENANT";
      err.details = { requestedTenant: tenantId, candidateTenant: candidate.tenantId, candidateId: candidate.candidateId };
      throw err;
    }
  }

  app.get("/api/harness/capability-candidates", wrap(async (req, res) => {
    const { tenantId, isPlatformAdmin } = resolveTenant(req, { query: req.query });
    const { projectId } = resolveScopeQuery(req.query);
    const status = req.query?.status ? String(req.query.status) : null;
    const kind = req.query?.kind ? String(req.query.kind) : null;
    const recommendation = req.query?.recommendation ? String(req.query.recommendation) : null;
    const result = await withStores(async ({ store }) => {
      const candidates = await store.listCapabilityCandidates({
        tenantId: isPlatformAdmin && req.query?.tenantId === undefined ? null : tenantId,
        projectId,
        status,
        kind,
        recommendation,
        limit: parseLimit(req.query?.limit, 200, 500),
      });
      const audit = await store.capabilityCandidateAudit({ tenantId: isPlatformAdmin && req.query?.tenantId === undefined ? null : tenantId, projectId });
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, tenantId, projectId, candidates, audit };
    });
    res.json(result);
  }));

  app.post("/api/harness/capability-candidates", wrap(async (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const { tenantId, principal } = resolveTenant(req, { body });
    const { projectId } = resolveScopeQuery(null, body);
    const result = await withStores(async ({ store }) => {
      const proposed = await store.proposeCapabilityCandidate({
        ...body,
        tenantId,
        projectId,
        proposedBy: body.proposedBy ?? principal?.id ?? "api",
      });
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, tenantId, projectId, ...proposed };
    });
    res.status(result.created ? 201 : 200).json(result);
  }));

  app.get("/api/harness/capability-candidates/:id", wrap(async (req, res) => {
    const { tenantId, isPlatformAdmin } = resolveTenant(req, { query: req.query });
    const result = await withStores(async ({ store }) => {
      const candidate = await store.getCapabilityCandidate(req.params.id);
      if (!candidate) {
        const err = new Error(`能力候选不存在：${req.params.id}`);
        err.code = "CAPABILITY_CANDIDATE_NOT_FOUND";
        throw err;
      }
      assertCandidateTenant(candidate, tenantId, isPlatformAdmin);
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, candidate };
    });
    res.json(result);
  }));

  app.post("/api/harness/capability-candidates/:id/promote", wrap(async (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const { tenantId, principal, isPlatformAdmin } = resolveTenant(req, { body });
    const result = await withStores(async ({ store }) => {
      const existing = await store.getCapabilityCandidate(req.params.id);
      assertCandidateTenant(existing, tenantId, isPlatformAdmin);
      const promoted = await store.promoteCapabilityCandidate(req.params.id, body, { actor: principal?.id ?? "api" });
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, ...promoted };
    });
    res.status(result.alreadyPromoted ? 200 : 201).json(result);
  }));

  app.post("/api/harness/capability-candidates/:id/reject", wrap(async (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const { tenantId, principal, isPlatformAdmin } = resolveTenant(req, { body });
    const result = await withStores(async ({ store }) => {
      const existing = await store.getCapabilityCandidate(req.params.id);
      assertCandidateTenant(existing, tenantId, isPlatformAdmin);
      const candidate = await store.rejectCapabilityCandidate(req.params.id, {
        reason: body.reason ?? body.note ?? "rejected",
        actor: principal?.id ?? "api",
      });
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, candidate };
    });
    res.json(result);
  }));

  app.get("/api/harness/memory/candidates", wrap(async (req, res) => {
    const { tenantId } = resolveTenant(req, { query: req.query });
    const result = await withStores(async ({ store }) => {
      const candidates = await store.listMemoryCandidates({
        tenantId,
        projectId: req.query?.projectId ? String(req.query.projectId) : null,
        kind: req.query?.kind ? String(req.query.kind) : null,
        recommendation: req.query?.recommendation ? String(req.query.recommendation) : null,
        status: req.query?.status ? String(req.query.status) : null,
        limit: parseLimit(req.query?.limit, 200, 500),
      });
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, tenantId, candidates };
    });
    res.json(result);
  }));

  app.post("/api/harness/memory/candidates", wrap(async (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const { tenantId, principal } = resolveTenant(req, { body });
    const { projectId, scope } = resolveScopeQuery(req.query, body);
    const autoAccept = body.autoAccept !== false && body.auto_accept !== false;
    const result = await withStores(async ({ store }) => {
      const out = await store.writeMemoryCandidate(
        { ...body, tenantId, projectId, scope },
        { autoAccept, actor: principal?.id ?? body.actor ?? "api", nowMs: now() },
      );
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, ...out };
    });
    res.status(result.duplicate ? 200 : 201).json(result);
  }));

  app.post("/api/harness/memory/candidates/:id/accept", wrap(async (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    resolveTenant(req, { body });
    const id = decodeURIComponent(String(req.params?.id ?? ""));
    const result = await withStores(async ({ store }) => {
      const out = await store.acceptMemoryCandidate(id, { actor: body.actor ?? "api", nowMs: now() });
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, ...out };
    });
    res.json(result);
  }));

  app.post("/api/harness/memory/candidates/:id/reject", wrap(async (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    resolveTenant(req, { body });
    const id = decodeURIComponent(String(req.params?.id ?? ""));
    const result = await withStores(async ({ store }) => {
      const out = await store.rejectMemoryCandidate(id, { reason: body.reason ?? "rejected", actor: body.actor ?? "api", nowMs: now() });
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, ...out };
    });
    res.json(result);
  }));

  function maintenancePolicyFrom(raw = {}) {
    const out = {};
    for (const [key, aliases] of Object.entries({
      staleDays: ["staleDays", "stale_days"],
      maxAgeDays: ["maxAgeDays", "max_age_days"],
      maxContradictions: ["maxContradictions", "max_contradictions"],
      minConfidence: ["minConfidence", "min_confidence"],
    })) {
      for (const alias of aliases) {
        if (raw?.[alias] !== undefined && raw?.[alias] !== null && raw?.[alias] !== "") {
          out[key] = raw[alias];
          break;
        }
      }
    }
    return out;
  }

  app.get("/api/harness/memory/maintenance", wrap(async (req, res) => {
    const { tenantId } = resolveTenant(req, { query: req.query });
    const projectId = req.query?.projectId ? String(req.query.projectId) : null;
    const scope = req.query?.scope ? String(req.query.scope) : null;
    const policy = maintenancePolicyFrom(req.query ?? {});
    const result = await withStores(async ({ store }) => {
      const [plan, runs] = await Promise.all([
        store.planMemoryMaintenance({ tenantId, projectId, scope, nowMs: now(), policy }),
        store.listMemoryMaintenanceRuns({ tenantId, projectId, scope, limit: parseLimit(req.query?.limit, 20, 100) }),
      ]);
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, tenantId, plan, runs };
    });
    res.json(result);
  }));

  app.post("/api/harness/memory/maintenance", wrap(async (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const { tenantId, principal } = resolveTenant(req, { body });
    const projectId = body.projectId || body.project_id ? String(body.projectId ?? body.project_id) : null;
    const scope = body.scope ? String(body.scope) : null;
    const apply = body.apply === true || body.apply === "true";
    const policy = maintenancePolicyFrom(body);
    const result = await withStores(async ({ store }) => {
      const out = await store.runMemoryMaintenance({
        tenantId,
        projectId,
        scope,
        apply,
        actor: principal?.id ?? body.actor ?? "api",
        nowMs: now(),
        policy,
      });
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, tenantId, ...out };
    });
    res.json(result);
  }));

  app.get("/api/harness/memory/maintenance/runs", wrap(async (req, res) => {
    const { tenantId } = resolveTenant(req, { query: req.query });
    const projectId = req.query?.projectId ? String(req.query.projectId) : null;
    const scope = req.query?.scope ? String(req.query.scope) : null;
    const result = await withStores(async ({ store }) => {
      const runs = await store.listMemoryMaintenanceRuns({
        tenantId,
        projectId,
        scope,
        limit: parseLimit(req.query?.limit, 50, 200),
      });
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, tenantId, runs };
    });
    res.json(result);
  }));

  app.get("/api/harness/memory/reviews", wrap(async (req, res) => {
    const { tenantId } = resolveTenant(req, { query: req.query });
    const result = await withStores(async ({ store }) => {
      const [reviews, activeEntries] = await Promise.all([
        store.listMemoryReviews({
          tenantId,
          entryId: req.query?.entryId ? String(req.query.entryId) : (req.query?.entry ? String(req.query.entry) : null),
          decision: req.query?.decision ? String(req.query.decision) : null,
          batchId: req.query?.batchId ? String(req.query.batchId) : (req.query?.batch_id ? String(req.query.batch_id) : null),
          limit: parseLimit(req.query?.limit, 50, 200),
        }),
        store.listMemoryEntries({ tenantId, status: "active", limit: 2000 }),
      ]);
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, tenantId, pinned: activeEntries.filter((e) => e.pinned).length, reviews };
    });
    res.json(result);
  }));

  app.post("/api/harness/memory/reviews", wrap(async (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const { tenantId, principal } = resolveTenant(req, { body });
    const entryId = String(body.entryId ?? body.entry_id ?? body.id ?? "").trim();
    const result = await withStores(async ({ store }) => {
      const out = await store.reviewMemoryEntry({
        entryId,
        decision: body.decision ?? body.action,
        actor: principal?.id ?? body.actor ?? "api",
        note: body.note ?? body.reason ?? "",
        tenantId,
        nowMs: now(),
      });
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, tenantId, ...out };
    });
    res.json(result);
  }));

  app.get("/api/harness/memory/review-queue", wrap(async (req, res) => {
    const { tenantId } = resolveTenant(req, { query: req.query });
    const { projectId, scope } = resolveScopeQuery(req.query);
    const result = await withStores(async ({ store }) => {
      const plan = await store.planMemoryMaintenance({
        tenantId,
        projectId: req.query?.allProjects ? null : projectId,
        scope: req.query?.allScopes ? null : scope,
        nowMs: now(),
      });
      const reviews = await store.listMemoryReviews({ tenantId, limit: 500 });
      const queue = buildMemoryReviewQueue({ actions: plan.actions, reviews, now: now() });
      const filtered = filterMemoryReviewQueue(queue, {
        priority: req.query?.priority ? String(req.query.priority) : null,
        action: req.query?.action ? String(req.query.action) : null,
        reason: req.query?.reason ? String(req.query.reason) : null,
        limit: parseLimit(req.query?.limit, 100, 200),
      });
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, tenantId, queue: filtered };
    });
    res.json(result);
  }));

  app.get("/api/harness/memory/review-batches", wrap(async (req, res) => {
    const { tenantId } = resolveTenant(req, { query: req.query });
    const projectId = req.query?.projectId ? String(req.query.projectId) : null;
    const applyRaw = req.query?.apply;
    const apply = applyRaw === undefined ? null : ["1", "true", "yes"].includes(String(applyRaw).toLowerCase());
    const result = await withStores(async ({ store }) => {
      const batches = await store.listMemoryReviewBatches({
        tenantId,
        projectId,
        apply,
        limit: parseLimit(req.query?.limit, 50, 200),
      });
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, tenantId, batches };
    });
    res.json(result);
  }));

  app.get("/api/harness/memory/review-batches/:id", wrap(async (req, res) => {
    const { tenantId } = resolveTenant(req, { query: req.query });
    const id = decodeURIComponent(String(req.params?.id ?? ""));
    const result = await withStores(async ({ store }) => {
      const batch = await store.getMemoryReviewBatch(id, { tenantId });
      if (!batch) {
        const err = new Error(`批量评审不存在：${id}`);
        err.code = "MEMORY_REVIEW_BATCH_NOT_FOUND";
        throw err;
      }
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, tenantId, batch };
    });
    res.json(result);
  }));

  app.post("/api/harness/memory/review-batches", wrap(async (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const { tenantId, principal } = resolveTenant(req, { body });
    const projectId = String(body.projectId ?? body.project_id ?? "default").trim() || "default";
    const items = Array.isArray(body.items) ? body.items : [];
    const result = await withStores(async ({ store }) => {
      const out = await store.runMemoryReviewBatch({
        tenantId,
        projectId,
        items,
        actor: principal?.id ?? body.actor ?? "api",
        note: body.note ?? "",
        apply: body.apply === true,
        nowMs: now(),
        batchId: body.batchId ?? body.batch_id ?? null,
      });
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, tenantId, ...out };
    });
    res.json(result);
  }));

  app.get("/api/harness/memory/transfer/export", wrap(async (req, res) => {
    const { tenantId } = resolveTenant(req, { query: req.query });
    const { projectId, scope } = resolveScopeQuery(req.query);
    const harness = String(req.query?.harness ?? "unknown").trim() || "unknown";
    const note = String(req.query?.note ?? "");
    const result = await withStores(async ({ store }) => {
      const out = await store.exportMemoryTransfer({ tenantId, projectId, scope, harness, note, nowMs: now() });
      return { ok: true, schema: out.schema, tenantId, projectId, scope, bundle: out.bundle, entries: out.entries, exportedAt: out.exportedAt };
    });
    res.json(result);
  }));

  app.post("/api/harness/memory/transfer/import", wrap(async (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const { tenantId, principal } = resolveTenant(req, { body });
    const { projectId, scope } = resolveScopeQuery(null, body);
    const result = await withStores(async ({ store }) => {
      const out = await store.runMemoryTransferImport({
        tenantId,
        projectId,
        scope,
        bundle: body.bundle,
        onConflict: body.onConflict ?? body.on_conflict ?? "skip",
        apply: body.apply === true,
        actor: principal?.id ?? body.actor ?? "api",
        note: body.note ?? "",
        runId: body.runId ?? body.run_id ?? null,
        nowMs: now(),
      });
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, tenantId, ...out };
    });
    res.json(result);
  }));

  app.get("/api/harness/memory/transfer/runs", wrap(async (req, res) => {
    const { tenantId } = resolveTenant(req, { query: req.query });
    const projectId = req.query?.projectId ? String(req.query.projectId) : null;
    const scope = req.query?.scope ? String(req.query.scope) : null;
    const applyRaw = req.query?.apply;
    const apply = applyRaw === undefined ? null : ["1", "true", "yes"].includes(String(applyRaw).toLowerCase());
    const result = await withStores(async ({ store }) => {
      const runs = await store.listMemoryTransferRuns({ tenantId, projectId, scope, apply, limit: parseLimit(req.query?.limit, 50, 200) });
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, tenantId, runs };
    });
    res.json(result);
  }));

  app.get("/api/harness/memory/transfer/runs/:id", wrap(async (req, res) => {
    const { tenantId } = resolveTenant(req, { query: req.query });
    const id = decodeURIComponent(String(req.params?.id ?? ""));
    const result = await withStores(async ({ store }) => {
      const run = await store.getMemoryTransferRun(id, { tenantId });
      if (!run) {
        const err = new Error(`记忆传递批次不存在：${id}`);
        err.code = "MEMORY_TRANSFER_RUN_NOT_FOUND";
        throw err;
      }
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, tenantId, run };
    });
    res.json(result);
  }));

  app.get("/api/harness/memory/conflicts", wrap(async (req, res) => {
    const { tenantId } = resolveTenant(req, { query: req.query });
    const projectId = req.query?.projectId ? String(req.query.projectId) : null;
    const scope = req.query?.scope ? String(req.query.scope) : null;
    const runId = req.query?.runId ?? req.query?.run_id ?? null;
    const status = req.query?.status ? String(req.query.status) : "open";
    const result = await withStores(async ({ store }) => {
      const conflicts = await store.listMemoryConflicts({
        tenantId,
        projectId,
        scope,
        runId,
        status,
        limit: parseLimit(req.query?.limit, 100, 500),
      });
      return {
        ok: true,
        schema: HARNESS_LAYER_API_SCHEMA,
        tenantId,
        status,
        count: conflicts.length,
        conflicts,
      };
    });
    res.json(result);
  }));

  app.get("/api/harness/memory/conflicts/:id", wrap(async (req, res) => {
    const { tenantId } = resolveTenant(req, { query: req.query });
    const id = decodeURIComponent(String(req.params?.id ?? ""));
    const result = await withStores(async ({ store }) => {
      const conflict = await store.getMemoryConflict(id, { tenantId });
      if (!conflict) {
        const err = new Error(`记忆冲突不存在：${id}`);
        err.code = "MEMORY_CONFLICT_NOT_FOUND";
        throw err;
      }
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, tenantId, conflict };
    });
    res.json(result);
  }));

  app.post("/api/harness/memory/conflicts/:id/resolve", wrap(async (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const { tenantId, principal } = resolveTenant(req, { body });
    const id = decodeURIComponent(String(req.params?.id ?? ""));
    const result = await withStores(async ({ store }) => {
      const out = await store.resolveMemoryConflict(id, {
        tenantId,
        action: body.action ?? body.decision,
        actor: principal?.id ?? body.actor ?? "api",
        note: body.note ?? "",
        nowMs: now(),
      });
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, tenantId, ...out };
    });
    res.json(result);
  }));

  app.get("/api/harness/memory/lineage", wrap(async (req, res) => {
    const { tenantId } = resolveTenant(req, { query: req.query });
    const { projectId, scope } = resolveScopeQuery(req.query);
    const result = await withStores(async ({ store }) => {
      const out = await store.listMemoryLineages({
        tenantId,
        projectId: req.query?.allProjects ? null : projectId,
        scope: req.query?.allScopes ? null : scope,
        limit: parseLimit(req.query?.limit, 20, 50),
      });
      const { schema: lineageListSchema, ...rest } = out;
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, tenantId, lineageListSchema, ...rest };
    });
    res.json(result);
  }));

  app.get("/api/harness/memory/entries/:id/lineage", wrap(async (req, res) => {
    const { tenantId } = resolveTenant(req, { query: req.query });
    const id = decodeURIComponent(String(req.params?.id ?? ""));
    const result = await withStores(async ({ store }) => {
      const lineage = await store.getMemoryLineage(id, { tenantId });
      if (!lineage) {
        const err = new Error(`记忆条目不存在或不属于当前租户：${id}`);
        err.code = "MEMORY_LINEAGE_ENTRY_NOT_FOUND";
        throw err;
      }
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, tenantId, lineage };
    });
    res.json(result);
  }));

  app.get("/api/harness/memory/entries", wrap(async (req, res) => {
    const { tenantId } = resolveTenant(req, { query: req.query });
    const { projectId, scope } = resolveScopeQuery(req.query);
    const asOf = req.query?.asOf ?? req.query?.as_of ?? null;
    const result = await withStores(async ({ store }) => {
      const entries = await store.listMemoryEntries({
        tenantId,
        projectId: req.query?.allProjects ? null : projectId,
        scope: req.query?.allScopes ? null : scope,
        kind: req.query?.kind ? String(req.query.kind) : null,
        status: req.query?.status === "all" ? null : (req.query?.status ? String(req.query.status) : "active"),
        asOf: asOf === null || asOf === "" ? null : String(asOf),
        limit: parseLimit(req.query?.limit, 200, 500),
      });
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, tenantId, entries };
    });
    res.json(result);
  }));

  app.post("/api/harness/memory/entries/:id/feedback", wrap(async (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    resolveTenant(req, { body });
    const id = decodeURIComponent(String(req.params?.id ?? ""));
    const result = await withStores(async ({ store }) => {
      const out = await store.recordMemoryFeedback({ entryId: id, outcome: body.outcome, evidenceRef: body.evidenceRef ?? body.evidence_ref ?? null, actor: body.actor ?? "api" });
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, ...out };
    });
    res.json(result);
  }));

  app.get("/api/harness/memory/health", wrap(async (req, res) => {
    const { tenantId } = resolveTenant(req, { query: req.query });
    const result = await withStores(async ({ store }) => {
      const health = await store.memoryHealth({ tenantId, nowMs: now() });
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, tenantId, health, board: summarizeBoardMemoryHealth(health) };
    });
    res.json(result);
  }));

  app.get("/api/harness/memory/context-pack", wrap(async (req, res) => {
    const { tenantId } = resolveTenant(req, { query: req.query });
    const { projectId, scope } = resolveScopeQuery(req.query);
    const harness = String(req.query?.harness ?? "unknown").trim() || "unknown";
    const role = req.query?.role ? String(req.query.role) : null;
    const tokenBudget = Number(req.query?.tokenBudget ?? req.query?.token_budget ?? 1800) || 1800;
    const includeNarratives = ["1", "true", "yes"].includes(String(req.query?.includeNarratives ?? "").toLowerCase());
    const markdown = ["markdown", "md", "text"].includes(String(req.query?.format ?? "").toLowerCase()) || String(req.headers.accept ?? "").includes("text/markdown");
    const asOf = req.query?.asOf ?? req.query?.as_of ?? null;
    const result = await withStores(async ({ store, narrativeStore }) => {
      let narratives = [];
      if (includeNarratives && narrativeStore) {
        try {
          const list = await narrativeStore.listNarratives({ limit: 8 });
          narratives = list.map((n) => ({ narrativeId: n.narrativeId, title: n.title, kind: n.kind, status: n.status, phase: n.phase, summary: n.summary }));
        } catch { narratives = []; }
      }
      const pack = await store.memoryContextPack({ tenantId, projectId, scope, harness, role, tokenBudget, narratives, asOf: asOf === null || asOf === "" ? null : String(asOf) });
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, tenantId, pack };
    }, { narrative: includeNarratives });
    if (markdown) {
      res.type("text/markdown; charset=utf-8").send(renderMemoryContextMarkdown(result.pack));
      return;
    }
    res.json(result);
  }));

  app.get("/api/harness/memory/eval", wrap(async (req, res) => {
    const { tenantId } = resolveTenant(req, { query: req.query });
    const { projectId, scope } = resolveScopeQuery(req.query);
    const harnesses = String(req.query?.harnesses ?? "doubao-acp,doubao-cdp").split(",").map((s) => s.trim()).filter(Boolean);
    const result = await withStores(async ({ store }) => {
      const evalRes = await store.memoryEvaluation({ tenantId, projectId, scope, role: req.query?.role ? String(req.query.role) : "agent", harnesses });
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, tenantId, eval: evalRes };
    });
    res.json(result);
  }));

  app.get("/api/harness/interactions", wrap(async (req, res) => {
    const { tenantId } = resolveTenant(req, { query: req.query });
    const result = await withStores(async ({ store }) => {
      const interactions = await store.listInteractions({
        tenantId,
        projectId: req.query?.projectId ? String(req.query.projectId) : null,
        narrativeId: req.query?.narrativeId ? String(req.query.narrativeId) : null,
        changeId: req.query?.changeId ? String(req.query.changeId) : null,
        status: req.query?.status ? String(req.query.status) : null,
        limit: parseLimit(req.query?.limit, 200, 500),
      });
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, tenantId, interactions };
    });
    res.json(result);
  }));

  app.post("/api/harness/interactions", wrap(async (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const { tenantId } = resolveTenant(req, { body });
    const result = await withStores(async ({ store }) => {
      const interaction = await store.createInteraction({ ...body, tenantId, projectId: body.projectId ?? body.project_id ?? "default" });
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, interaction };
    });
    res.status(201).json(result);
  }));

  app.post("/api/harness/interactions/:id/ack", wrap(async (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    resolveTenant(req, { body });
    const id = decodeURIComponent(String(req.params?.id ?? ""));
    const result = await withStores(async ({ store }) => {
      const interaction = await store.ackInteraction(id, { by: body.by ?? "api", nowMs: now(), status: body.status ?? "acked" });
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, interaction };
    });
    res.json(result);
  }));

  app.get("/api/harness/perspective", wrap(async (req, res) => {
    const { tenantId } = resolveTenant(req, { query: req.query });
    const { projectId } = resolveScopeQuery(req.query);
    const scope = String(req.query?.scope ?? "all_tasks").trim() || "all_tasks";
    const targetId = req.query?.targetId ? String(req.query.targetId) : null;
    const markdown = ["markdown", "md", "text"].includes(String(req.query?.format ?? "").toLowerCase());
    const result = await withStores(async ({ store, narrativeStore }) => {
      const interactions = await store.listInteractions({ tenantId, projectId: req.query?.allProjects ? null : projectId, limit: 500 });
      let narratives = [];
      const eventsByNarrative = {};
      if (narrativeStore) {
        try {
          const list = await narrativeStore.listNarratives({ limit: scope === "all_tasks" ? parseLimit(req.query?.limit, 40, 100) : 200 });
          for (const n of list) narratives.push(n);
          let wanted = narratives;
          if (scope === "task") {
            wanted = narratives.filter((n) => n.narrativeId === targetId);
          } else if (scope === "change") {
            const id = String(targetId ?? "");
            wanted = narratives.filter((n) => n.narrativeId === id || n.narrativeId === `change:${id}` || (n.kind === "change" && n.subjectId === id));
            if (wanted.length === 0) narratives = [];
            else narratives = wanted;
          }
          for (const n of wanted) {
            try {
              const events = await narrativeStore.listEvents(n.narrativeId, { limit: scope === "all_tasks" ? 80 : 300 });
              eventsByNarrative[n.narrativeId] = events;
            } catch {
              eventsByNarrative[n.narrativeId] = [];
            }
          }
          if (scope === "task" || scope === "change") narratives = wanted;
        } catch { /* narrative store unavailable: perspective still projects interactions */ }
      }
      const perspective = projectPerspective({ scope, targetId, narratives, eventsByNarrative, interactions });
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, tenantId, projectId, perspective };
    }, { narrative: true });
    if (markdown) {
      res.type("text/markdown; charset=utf-8").send(renderPerspectiveMarkdown(result.perspective));
      return;
    }
    res.json(result);
  }));

  app.get("/api/harness/runtime/assemblies", wrap(async (req, res) => {
    const { tenantId } = resolveTenant(req, { query: req.query });
    const { projectId } = resolveScopeQuery(req.query);
    const limit = parseLimit(req.query?.limit, 50, 200);
    const result = await withStores(async ({ store }) => {
      const rows = await store.listRuntimeAssemblies({
        tenantId,
        projectId: req.query?.allProjects ? null : projectId,
        goal: req.query?.goal ? String(req.query.goal) : null,
        sessionKey: req.query?.sessionKey ? String(req.query.sessionKey) : null,
        limit,
      });
      const assemblies = rows.map((row) => ({
        ...runtimeAssemblySummary(row),
        tenantId: row.tenantId ?? tenantId,
        projectId: row.projectId ?? projectId,
        createdAt: row.createdAt ?? null,
        verification: verifyRuntimeAssembly(row),
        persistentLayers: row.persistentLayers ?? null,
        runtime: row.runtime ?? null,
      }));
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, tenantId, projectId, count: assemblies.length, assemblies };
    });
    res.json(result);
  }));

  app.post("/api/harness/runtime/assemblies", wrap(async (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const { tenantId, principal } = resolveTenant(req, { body });
    const projectId = String(body.projectId ?? body.project_id ?? "default").trim() || "default";
    const result = await withStores(async ({ store }) => {
      let ledgerCapabilities = Array.isArray(body.ledgerCapabilities) ? body.ledgerCapabilities : null;
      if (!ledgerCapabilities && body.useLedger !== false) {
        try { ledgerCapabilities = await store.listCapabilities({ tenantId, limit: 500 }); } catch { ledgerCapabilities = null; }
      }
      const assembly = buildRuntimeAssembly({
        goal: body.goal,
        role: body.role ?? null,
        capabilitySet: body.capabilitySet ?? body.capability_set ?? null,
        catalog: Array.isArray(body.catalog) ? body.catalog : null,
        memory: body.memory ?? null,
        memoryPack: body.memoryPack ?? body.memory_pack ?? null,
        permissions: Array.isArray(body.permissions) ? body.permissions : [],
        sandbox: body.sandbox && typeof body.sandbox === "object" ? body.sandbox : {},
        session: body.session && typeof body.session === "object" ? body.session : {},
        ledgerCapabilities,
        requireLedgerReady: body.requireLedgerReady === true || body.require_ledger_ready === true,
        checkpoint: body.checkpoint && typeof body.checkpoint === "object" ? body.checkpoint : null,
        tenantId,
        projectId,
        taskId: body.taskId ?? body.task_id ?? null,
        changeId: body.changeId ?? body.change_id ?? null,
      });
      const saved = await store.saveRuntimeAssembly(assembly, { tenantId, projectId, nowMs: now() });
      return { saved, ledgerChecked: Array.isArray(ledgerCapabilities) };
    });
    res.status(201).json({
      ok: true,
      schema: HARNESS_LAYER_API_SCHEMA,
      tenantId,
      projectId,
      assembly: result.saved,
      summary: runtimeAssemblySummary(result.saved),
      saved: Boolean(result.saved),
      actor: principal?.id ?? null,
    });
  }));

  app.get("/api/harness/runtime/assemblies/:id", wrap(async (req, res) => {
    const { tenantId } = resolveTenant(req, { query: req.query });
    const { projectId } = resolveScopeQuery(req.query);
    const id = decodeURIComponent(String(req.params?.id ?? ""));
    const result = await withStores(async ({ store }) => {
      const assembly = await store.getRuntimeAssembly(id, { tenantId, projectId });
      if (!assembly) {
        const err = new Error(`runtime assembly 不存在：${id}`);
        err.code = "RUNTIME_ASSEMBLY_NOT_FOUND";
        throw err;
      }
      return {
        ok: true,
        schema: HARNESS_LAYER_API_SCHEMA,
        tenantId,
        projectId,
        assembly,
        summary: runtimeAssemblySummary(assembly),
        verification: verifyRuntimeAssembly(assembly),
      };
    });
    res.json(result);
  }));

  app.get("/api/harness/runtime/executions", wrap(async (req, res) => {
    const { tenantId } = resolveTenant(req, { query: req.query });
    const { projectId } = resolveScopeQuery(req.query);
    const limit = parseLimit(req.query?.limit, 50, 300);
    const result = await withStores(async ({ store }) => {
      const executions = await store.listRuntimeExecutions({
        tenantId,
        projectId: req.query?.allProjects ? null : projectId,
        goal: req.query?.goal ? String(req.query.goal) : null,
        sessionKey: req.query?.sessionKey ? String(req.query.sessionKey) : null,
        assemblyId: req.query?.assemblyId ? String(req.query.assemblyId) : null,
        taskId: req.query?.taskId ? String(req.query.taskId) : null,
        status: req.query?.status ? String(req.query.status) : null,
        limit,
      });
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, tenantId, projectId, count: executions.length, executions };
    });
    res.json(result);
  }));

  app.post("/api/harness/runtime/executions", wrap(async (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const { tenantId, principal } = resolveTenant(req, { body });
    const projectId = String(body.projectId ?? body.project_id ?? "default").trim() || "default";
    const execution = await withStores(async ({ store }) => store.saveRuntimeExecution({
      ...body,
      tenantId,
      projectId,
      metadata: {
        ...(body.metadata && typeof body.metadata === "object" ? body.metadata : {}),
        recordedBy: principal?.id ?? "api",
      },
    }));
    res.status(201).json({ ok: true, schema: HARNESS_LAYER_API_SCHEMA, tenantId, projectId, execution });
  }));

  app.get("/api/harness/runtime/executions/:id", wrap(async (req, res) => {
    const { tenantId } = resolveTenant(req, { query: req.query });
    const id = decodeURIComponent(String(req.params?.id ?? ""));
    const execution = await withStores(async ({ store }) => store.getRuntimeExecution(id));
    if (!execution || execution.tenantId !== tenantId) {
      const err = new Error(`runtime execution 不存在：${id}`);
      err.code = "RUNTIME_EXECUTION_NOT_FOUND";
      throw err;
    }
    res.json({ ok: true, schema: HARNESS_LAYER_API_SCHEMA, tenantId, execution });
  }));

  app.get("/api/harness/runtime/checkpoints", wrap(async (req, res) => {
    const { tenantId } = resolveTenant(req, { query: req.query });
    const { projectId } = resolveScopeQuery(req.query);
    const limit = parseLimit(req.query?.limit, 50, 200);
    const result = await withStores(async ({ store }) => {
      const checkpoints = await store.listRuntimeCheckpoints({
        tenantId,
        projectId: req.query?.allProjects ? null : projectId,
        sessionKey: req.query?.sessionKey ? String(req.query.sessionKey) : null,
        limit,
      });
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, tenantId, projectId, count: checkpoints.length, checkpoints };
    });
    res.json(result);
  }));

  app.get("/api/harness/runtime/leases", wrap(async (req, res) => {
    const { tenantId } = resolveTenant(req, { query: req.query });
    const limit = parseLimit(req.query?.limit, 50, 200);
    const result = await withStores(async ({ store }) => {
      const leases = await store.listRuntimeLeases({
        tenantId,
        sessionKey: req.query?.sessionKey ? String(req.query.sessionKey) : null,
        limit,
      });
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, tenantId, count: leases.length, leases };
    });
    res.json(result);
  }));

  app.get("/api/harness/runtime/turns", wrap(async (req, res) => {
    const { tenantId } = resolveTenant(req, { query: req.query });
    const { projectId } = resolveScopeQuery(req.query);
    const limit = parseLimit(req.query?.limit, 50, 200);
    const result = await withStores(async ({ store }) => {
      const turns = await store.listRuntimeTurns({
        tenantId,
        projectId: req.query?.allProjects ? null : projectId,
        sessionKey: req.query?.sessionKey ? String(req.query.sessionKey) : null,
        taskId: req.query?.taskId ? String(req.query.taskId) : null,
        limit,
      });
      return { ok: true, schema: HARNESS_LAYER_API_SCHEMA, tenantId, projectId, count: turns.length, turns };
    });
    res.json(result);
  }));
}