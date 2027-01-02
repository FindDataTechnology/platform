// ── FACET chat task_plan_event/1 capture ──────────────────────────────────
//
// A chat turn with a pack has a real, inspectable capability surface: the
// atoms derived from that pack manifest (skills / MCP servers / ability refs).
// This module turns that surface into a capability-set assembly decision and
// appends a decision-time task_plan_event/1 record to the FACET work book.
//
// Design constraints:
// - Decision-time snapshot only; no outcome fields. The observed run outcome
//   is appended afterwards as a separate task_plan_outcome/1 envelope linked
//   by event_id (recordChatTaskPlanOutcome) — never written back into the
//   decision row.
// - Best-effort: chat must never fail because the work store or plan capture
//   is unavailable. Callers get `{ skipped }` and keep chatting.
// - No pack / no capability atoms => still record an honest uninstrumented
//   decision snapshot (empty candidates, fallback_required=true,
//   catalog_snapshot.capture_reason=no_pack|no_capability_atoms) so real
//   bare-chat traffic is countable as coverage_gap instead of silently lost.
//   Never invent candidates or plan ids.

import path from "node:path";
import { catalogFromManifest } from "./capability-catalog.js";
import {
  appendTaskPlanEvent,
  appendTaskPlanOutcome,
  resolveAssembly,
  summarizeTaskPlanEvent,
  summarizeTaskPlanOutcome,
} from "./capability-assembly-service.js";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";
import { buildRuleCandidatesForTask } from "./task-plan-candidates.js";

/**
 * Open the canonical FACET work store for chat capture when the runtime has
 * explicitly configured one. Mirrors `facet work`:
 * - FACET_WORK_STORE_URL => postgres canonical book;
 * - FACET_ROOT => isolated/local book (backend via FACET_WORK_STORE_BACKEND);
 * - otherwise null (bare CLI chats in arbitrary repos never create ./data).
 */
export function openChatWorkStore(env = process.env) {
  const url = typeof env?.FACET_WORK_STORE_URL === "string" && env.FACET_WORK_STORE_URL.trim()
    ? env.FACET_WORK_STORE_URL.trim()
    : null;
  if (url) return createWorkStore({ backend: "postgres", url });
  const explicitRoot = typeof env?.FACET_ROOT === "string" && env.FACET_ROOT.trim() ? env.FACET_ROOT.trim() : null;
  if (!explicitRoot) return null;
  const backend = typeof env?.FACET_WORK_STORE_BACKEND === "string" && env.FACET_WORK_STORE_BACKEND.trim()
    ? env.FACET_WORK_STORE_BACKEND.trim()
    : "sqlite";
  return createWorkStore({ dir: path.join(path.resolve(explicitRoot), "work"), backend });
}

/** Empty-capability assembly for a chat turn with no inspectable pack surface. */
function buildUninstrumentedAssembly({ goal, role = null, env, reason, packId = null }) {
  const assembled = resolveAssembly({ goal, role, catalog: [], permissions: [], env });
  return {
    skipped: null,
    packId,
    role,
    atomCount: 0,
    permissions: [],
    catalog: [],
    capabilitySet: assembled.capabilitySet,
    registry: assembled.registry ?? null,
    adm: assembled.adm ?? null,
    captureReason: reason,
  };
}

/** Build the candidate assembly for one chat turn's pack surface. */
export function buildChatCapabilityAssembly({ prompt, pack, agentId = null, env = process.env } = {}) {
  const goal = typeof prompt === "string" ? prompt.trim() : "";
  if (!goal) return { skipped: "empty_prompt" };
  const manifest = pack?.manifest;
  const wanted = typeof agentId === "string" && agentId.trim() ? agentId.trim() : null;
  const agents = manifest && Array.isArray(manifest.agents) ? manifest.agents.filter((a) => a && typeof a.id === "string") : [];
  const role = wanted || agents[0]?.id || null;
  if (!manifest || typeof manifest !== "object") {
    return buildUninstrumentedAssembly({ goal, role, env, reason: "no_pack" });
  }
  const packId = pack?.packId ?? pack?.id ?? manifest.id ?? null;
  let atoms = [];
  try {
    atoms = catalogFromManifest(manifest, { packId }) || [];
  } catch (err) {
    return { skipped: "catalog_error", error: String(err?.message ?? err).slice(0, 200) };
  }
  if (!Array.isArray(atoms) || atoms.length === 0) {
    return buildUninstrumentedAssembly({ goal, role, env, reason: "no_capability_atoms", packId });
  }
  const permissions = [...new Set(
    atoms.flatMap((atom) => (Array.isArray(atom?.permissions) ? atom.permissions : []))
      .filter((p) => typeof p === "string" && p.trim()),
  )].sort();
  const assembled = resolveAssembly({ goal, role, catalog: atoms, permissions, env });
  return {
    skipped: null,
    packId,
    role,
    atomCount: atoms.length,
    permissions,
    catalog: atoms,
    capabilitySet: assembled.capabilitySet,
    registry: assembled.registry ?? null,
    adm: assembled.adm ?? null,
  };
}

/**
 * Append one decision-time task_plan_event/1 for a chat turn.
 * Returns `{ skipped, result?, summary? }`; never throws on missing store.
 */
export function recordChatTaskPlanEvent({
  store,
  taskId,
  prompt,
  pack,
  agentId = null,
  env = process.env,
  source = "facet.chat",
  domain = null,
  tenantId = "default",
  now = Date.now(),
  splitGroup = null,
} = {}) {
  if (!store) return { skipped: "no_work_store" };
  if (typeof taskId !== "string" || !taskId.trim()) return { skipped: "no_task_id" };
  const assembly = buildChatCapabilityAssembly({ prompt, pack, agentId, env });
  if (assembly.skipped) return { skipped: assembly.skipped, ...(assembly.error ? { error: assembly.error } : {}) };
  const manifest = pack?.manifest ?? {};
  const resolvedDomain = (typeof domain === "string" && domain.trim())
    ? domain.trim()
    : (typeof manifest.domain === "string" && manifest.domain.trim() ? manifest.domain.trim() : "chat");
  const candidates = buildRuleCandidatesForTask({
    goal: String(prompt ?? ""),
    atoms: assembly.catalog,
    taskId,
    capabilitySet: assembly.capabilitySet,
  });
  const catalogMeta = assembly.captureReason
    ? { candidate_source: "uninstrumented", capture_reason: assembly.captureReason }
    : null;
  const result = appendTaskPlanEvent({
    store,
    taskId,
    capabilitySet: assembly.capabilitySet,
    registry: assembly.registry,
    source,
    domain: resolvedDomain,
    tenantId,
    now,
    splitGroup: splitGroup || `task:${taskId}`,
    ...(candidates ? { candidates } : {}),
    ...(catalogMeta ? { catalogMeta } : {}),
  });
  return {
    skipped: null,
    result,
    summary: summarizeTaskPlanEvent(result),
    assembly: {
      packId: assembly.packId,
      role: assembly.role,
      atomCount: assembly.atomCount,
      permissions: assembly.permissions,
      candidateSource: assembly.captureReason ? "uninstrumented" : "rule",
      captureReason: assembly.captureReason ?? null,
    },
  };
}

function nonNegative(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

/**
 * Append a task_plan_outcome/1 envelope for a finished chat run, linked to the
 * decision event captured at turn start (same `event_id` + `task_id`).
 *
 * What the chat path can honestly attest: the harness turn finished ("done")
 * or failed ("failed"). There is no deterministic verifier in this path, so
 * verification stays verdict="unknown" with label_source="none" — this is a
 * fallback-execution outcome, never a fabricated pass/fail gold label.
 * Returns `{ skipped, result?, summary? }`; never throws on missing store.
 */
export function recordChatTaskPlanOutcome({
  store,
  eventId,
  taskId,
  outcome,
  harness,
  error = null,
  durationMs = 0,
  tokens = 0,
  cost = 0,
  toolCalls = 0,
  source = "facet.chat",
  domain = "chat",
  tenantId = "default",
  runId = null,
  now = Date.now(),
} = {}) {
  if (!store) return { skipped: "no_work_store" };
  if (typeof eventId !== "string" || !eventId.trim()) return { skipped: "no_decision_event" };
  if (typeof taskId !== "string" || !taskId.trim()) return { skipped: "no_task_id" };
  if (outcome !== "success" && outcome !== "failed") return { skipped: "unknown_outcome" };
  if (typeof harness !== "string" || !harness.trim()) return { skipped: "no_harness" };
  const failed = outcome === "failed";
  const errorText = error ? String(error?.message ?? error).trim().slice(0, 300) : "";
  const result = appendTaskPlanOutcome({
    store,
    eventId,
    taskId,
    runId,
    source,
    domain,
    tenantId,
    now,
    execution: { status: failed ? "failed" : "done", harness: harness.trim(), retries: 0, steps: [] },
    verification: {
      verdict: "unknown",
      verifier_refs: [],
      failure_reasons: failed && errorText ? [errorText] : [],
      label_source: "none",
    },
    measurements: {
      latency_ms: nonNegative(durationMs),
      cost: nonNegative(cost),
      tokens: nonNegative(tokens),
      tool_calls: nonNegative(toolCalls),
    },
    attribution: { failure_class: failed ? "execution_error" : "none" },
  });
  return { skipped: null, result, summary: summarizeTaskPlanOutcome(result) };
}
