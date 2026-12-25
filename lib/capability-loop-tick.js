// ── Capability loop tick (host side, capability-loop-tick/1) ─────────────────
//
// One scheduled step of the verification-driven growth loop:
//
//   policy file (<root>/capability-loop-policy.json, FACET_CAPABILITY_LOOP_POLICY_FILE)
//        │  {schema:"capability-loop-policy/1", enabled:true,
//        │   allow:["recalibrate-cost","request-permission"],
//        │   by:"tide-drive", minIntervalMs:600000}
//        ▼
//   throttle state (<root>/capability-loop-tick.json, lastRunAt)
//        ▼
//   readCapabilityLoop(7d window) ──► autoApplyRevisions(allow, by, dryRun)
//        ▼
//   re-read loop + write state {lastRunAt, applied, failures, drafts}
//
// Default (no policy file) is disabled: the tick returns action="disabled"
// without reading the work book. This keeps tide-drive's every-15s patrol cheap
// and keeps auto-application an explicit opt-in. Auto-application itself is
// still bounded by autoApplyRevisions' allowlist (recalibrate-cost /
// request-permission only; verification-system is never auto-approved).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readCapabilityLoop } from "./capability-loop.js";
import { defaultProfilesDir } from "./capability-profiles.js";
import {
  AUTO_APPLY_ACTIONS,
  autoApplyRevisions,
  resolveRevisionsFile,
} from "./capability-revisions.js";
import {
  CAPABILITY_APPLIED_RECONCILE_SCHEMA,
  reconcileAppliedFiles,
  resolveAppliedStoreDir,
} from "./capability-applied-store.js";

export const CAPABILITY_LOOP_POLICY_SCHEMA = "capability-loop-policy/1";
export const CAPABILITY_LOOP_TICK_SCHEMA = "capability-loop-tick/1";
export const CAPABILITY_LOOP_TICK_STATE_SCHEMA = "capability-loop-tick-state/1";
export const DEFAULT_LOOP_TICK_INTERVAL_MS = 10 * 60 * 1000;

function tickError(code, message, details = {}) {
  return Object.assign(new Error(message), { code, ...(Object.keys(details).length ? { details } : {}) });
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function isoOf(now) {
  const ms = now instanceof Date ? now.getTime() : Number(now);
  return new Date(Number.isFinite(ms) ? ms : Date.now()).toISOString();
}

export function resolveLoopTickRoot({ root = null, env = process.env, home = null } = {}) {
  if (typeof root === "string" && root.trim()) return path.resolve(root.trim());
  const effEnv = env ?? process.env;
  if (typeof effEnv?.FACET_ROOT === "string" && effEnv.FACET_ROOT.trim()) return path.resolve(effEnv.FACET_ROOT.trim());
  return path.join(home || effEnv?.HOME || os.homedir(), ".facet");
}

export function resolveLoopPolicyFile({ root = null, env = process.env, home = null } = {}) {
  const effEnv = env ?? process.env;
  if (typeof effEnv?.FACET_CAPABILITY_LOOP_POLICY_FILE === "string" && effEnv.FACET_CAPABILITY_LOOP_POLICY_FILE.trim()) {
    return path.resolve(effEnv.FACET_CAPABILITY_LOOP_POLICY_FILE.trim());
  }
  return path.join(resolveLoopTickRoot({ root, env: effEnv, home }), "capability-loop-policy.json");
}

export function resolveLoopTickStateFile({ root = null, env = process.env, home = null } = {}) {
  const effEnv = env ?? process.env;
  if (typeof effEnv?.FACET_CAPABILITY_LOOP_STATE_FILE === "string" && effEnv.FACET_CAPABILITY_LOOP_STATE_FILE.trim()) {
    return path.resolve(effEnv.FACET_CAPABILITY_LOOP_STATE_FILE.trim());
  }
  return path.join(resolveLoopTickRoot({ root, env: effEnv, home }), "capability-loop-tick.json");
}

function normalizeAllow(raw, { code = "INVALID_LOOP_POLICY" } = {}) {
  const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(",") : null;
  if (!list) throw tickError(code, "allow must be an array of actions");
  const clean = [...new Set(list.map((s) => String(s).trim()).filter(Boolean))];
  const bad = clean.filter((a) => !AUTO_APPLY_ACTIONS.includes(a));
  if (bad.length > 0) {
    throw tickError(code, `auto-apply allowlist must be a subset of [${AUTO_APPLY_ACTIONS.join(", ")}] (got: ${bad.join(", ")})`, {
      allow: clean,
      allowed: AUTO_APPLY_ACTIONS,
    });
  }
  return clean;
}

/**
 * Read <root>/capability-loop-policy.json. Missing file → disabled defaults.
 * Invalid JSON/schema/allowlist → INVALID_LOOP_POLICY (fail closed, never guess).
 */
export function readCapabilityLoopPolicy({ file = null, root = null, env = process.env, home = null } = {}) {
  const f = file || resolveLoopPolicyFile({ root, env, home });
  const base = {
    schema: CAPABILITY_LOOP_POLICY_SCHEMA,
    file: f,
    exists: false,
    enabled: false,
    allow: [],
    by: "capability-loop-tick",
    minIntervalMs: DEFAULT_LOOP_TICK_INTERVAL_MS,
  };
  if (!fs.existsSync(f)) return base;
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(f, "utf8"));
  } catch (err) {
    throw tickError("INVALID_LOOP_POLICY", `capability loop policy '${f}' is not valid JSON: ${err?.message || err}`, { file: f });
  }
  if (!isPlainObject(doc)) throw tickError("INVALID_LOOP_POLICY", "capability loop policy must be a JSON object", { file: f });
  if (doc.schema !== undefined && doc.schema !== CAPABILITY_LOOP_POLICY_SCHEMA) {
    throw tickError("INVALID_LOOP_POLICY", `capability loop policy schema must be '${CAPABILITY_LOOP_POLICY_SCHEMA}'`, { file: f, schema: doc.schema });
  }
  if (doc.enabled !== undefined && typeof doc.enabled !== "boolean") {
    throw tickError("INVALID_LOOP_POLICY", "capability loop policy enabled must be a boolean", { file: f });
  }
  const allow = doc.allow === undefined ? [] : normalizeAllow(doc.allow);
  const enabled = doc.enabled === true;
  if (enabled && allow.length === 0) {
    throw tickError("INVALID_LOOP_POLICY", "enabled capability loop policy needs a non-empty allow subset", { file: f, allowed: AUTO_APPLY_ACTIONS });
  }
  if (doc.by !== undefined && (typeof doc.by !== "string" || !doc.by.trim())) {
    throw tickError("INVALID_LOOP_POLICY", "capability loop policy by must be a non-empty string", { file: f });
  }
  let minIntervalMs = DEFAULT_LOOP_TICK_INTERVAL_MS;
  if (doc.minIntervalMs !== undefined) {
    if (!Number.isInteger(doc.minIntervalMs) || doc.minIntervalMs < 0) {
      throw tickError("INVALID_LOOP_POLICY", "capability loop policy minIntervalMs must be a non-negative integer", { file: f });
    }
    minIntervalMs = doc.minIntervalMs;
  }
  return {
    schema: CAPABILITY_LOOP_POLICY_SCHEMA,
    file: f,
    exists: true,
    enabled,
    allow,
    by: typeof doc.by === "string" && doc.by.trim() ? doc.by.trim() : "capability-loop-tick",
    minIntervalMs,
  };
}

export function readLoopTickState({ file }) {
  if (!file || !fs.existsSync(file)) return { lastRunAt: null, updatedAt: null };
  try {
    const doc = JSON.parse(fs.readFileSync(file, "utf8"));
    const last = Number(doc?.lastRunAt);
    return { lastRunAt: Number.isFinite(last) && last > 0 ? last : null, updatedAt: typeof doc?.updatedAt === "string" ? doc.updatedAt : null };
  } catch {
    return { lastRunAt: null, updatedAt: null };
  }
}

function writeJsonAtomic(file, doc) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

/** Throttle decision for a resolved policy + state snapshot. */
export function loopTickDue({ policy, state = null, now = Date.now() } = {}) {
  if (!policy?.enabled || !Array.isArray(policy.allow) || policy.allow.length === 0) {
    return { due: false, reason: "disabled" };
  }
  const interval = Number.isInteger(policy.minIntervalMs) ? policy.minIntervalMs : DEFAULT_LOOP_TICK_INTERVAL_MS;
  const last = Number(state?.lastRunAt);
  if (interval > 0 && Number.isFinite(last) && last > 0 && now - last < interval) {
    return { due: false, reason: "throttled", nextAt: last + interval };
  }
  return { due: true, reason: "due" };
}

/**
 * Run one loop tick. Disabled policy → action "disabled" (no work-book read);
 * throttled → action "throttled"; otherwise reads the loop, runs
 * autoApplyRevisions with the effective allowlist, re-reads and records state.
 * `allow` / `enabled` / `minIntervalMs` / `by` override file values (CLI flags).
 */
export function runCapabilityLoopTick({
  root = null,
  space = null,
  packsDir = null,
  storeUrl = null,
  backend = null,
  since = null,
  until = null,
  windowMs = 7 * 24 * 3600 * 1000,
  env = process.env,
  home = null,
  now = Date.now(),
  policyFile = null,
  stateFile = null,
  allow = null,
  enabled = null,
  by = null,
  minIntervalMs = null,
  dryRun = false,
  profilesDir = null,
  read = readCapabilityLoop,
  apply = autoApplyRevisions,
} = {}) {
  const effEnv = env ?? process.env;
  const effRoot = resolveLoopTickRoot({ root, env: effEnv, home });
  let policy = readCapabilityLoopPolicy({ file: policyFile, root: effRoot, env: effEnv, home });
  if (allow !== null && allow !== undefined) {
    const list = normalizeAllow(allow, { code: "INVALID_LOOP_POLICY" });
    if (list.length === 0) throw tickError("INVALID_LOOP_POLICY", "allow override needs at least one action");
    policy = {
      ...policy,
      enabled: enabled !== false,
      allow: list,
      // An explicit --allow one-off runs now unless the caller also sets an interval.
      ...(minIntervalMs === null || minIntervalMs === undefined ? { minIntervalMs: 0 } : {}),
    };
  } else if (enabled === true) {
    if (policy.allow.length === 0) throw tickError("INVALID_LOOP_POLICY", "enabled tick needs an allowlist (policy or --allow)");
    policy = { ...policy, enabled: true };
  } else if (enabled === false) {
    policy = { ...policy, enabled: false };
  }
  if (minIntervalMs !== null && minIntervalMs !== undefined) {
    if (!Number.isInteger(minIntervalMs) || minIntervalMs < 0) {
      throw tickError("INVALID_LOOP_POLICY", "minIntervalMs must be a non-negative integer");
    }
    policy = { ...policy, minIntervalMs };
  }
  if (by !== null && by !== undefined) {
    const actor = typeof by === "string" ? by.trim() : "";
    if (!actor) throw tickError("INVALID_LOOP_POLICY", "by must be a non-empty actor identity");
    policy = { ...policy, by: actor };
  }
  const effStateFile = stateFile || resolveLoopTickStateFile({ root: effRoot, env: effEnv, home });
  const policyOut = { file: policy.file, exists: policy.exists, enabled: policy.enabled, allow: policy.allow, by: policy.by, minIntervalMs: policy.minIntervalMs };
  const state = readLoopTickState({ file: effStateFile });
  const due = loopTickDue({ policy, state, now });
  const appliedStoreDir = resolveAppliedStoreDir({ root: effRoot, env: effEnv });
  const initialPacksDir = packsDir ?? (typeof effEnv?.FACET_PACKS_DIR === "string" && effEnv.FACET_PACKS_DIR.trim() ? path.resolve(effEnv.FACET_PACKS_DIR.trim()) : null);
  const initialProfilesDir = profilesDir ?? defaultProfilesDir({ env: effEnv }) ?? null;
  let reconcile = null;
  try {
    reconcile = reconcileAppliedFiles({
      storeDir: appliedStoreDir,
      packsDir: initialPacksDir,
      profilesDir: initialProfilesDir,
      dryRun,
      env: effEnv,
    });
  } catch (err) {
    reconcile = {
      schema: CAPABILITY_APPLIED_RECONCILE_SCHEMA,
      ok: false,
      storeDir: appliedStoreDir,
      checked: 0,
      restored: [],
      upToDate: [],
      skipped: [],
      missingSnapshots: [],
      corruptSnapshots: [],
      error: { code: err?.code ?? "CAPABILITY_APPLIED_STORE_ERROR", message: err?.message || String(err) },
      dryRun,
    };
  }
  if (!due.due) {
    return {
      schema: CAPABILITY_LOOP_TICK_SCHEMA,
      ok: reconcile.ok !== false,
      action: due.reason,
      at: isoOf(now),
      policy: policyOut,
      ...(due.nextAt ? { nextAt: new Date(due.nextAt).toISOString() } : {}),
      ...(reconcile.checked > 0 || reconcile.restored?.length || reconcile.ok === false ? { reconcile } : {}),
    };
  }
  const from = since ?? now - windowMs;
  const to = until ?? now;
  const readArgs = {
    root: effRoot,
    space,
    packsDir,
    storeUrl,
    backend,
    since: from,
    until: to,
    env: effEnv,
    generatedAt: isoOf(now),
  };
  let loop = read(readArgs);
  const effPacksDir = loop?.packsDir ?? packsDir ?? null;
  const effProfilesDir = profilesDir ?? defaultProfilesDir({ env: effEnv }) ?? null;
  if (effPacksDir && path.resolve(effPacksDir) !== (initialPacksDir ? path.resolve(initialPacksDir) : null)) {
    try {
      reconcile = reconcileAppliedFiles({
        storeDir: appliedStoreDir,
        packsDir: effPacksDir,
        profilesDir: effProfilesDir,
        dryRun,
        env: effEnv,
      });
    } catch (err) {
      reconcile = {
        ...reconcile,
        ok: false,
        error: { code: err?.code ?? "CAPABILITY_APPLIED_STORE_ERROR", message: err?.message || String(err) },
      };
    }
  }
  if (!dryRun && (reconcile?.restored?.length ?? 0) > 0) {
    try {
      loop = read(readArgs);
    } catch {
      /* keep the pre-reconcile loop summary if the re-read fails */
    }
  }
  const file = loop?.revisions?.file || resolveRevisionsFile({ root: effRoot, env: effEnv });
  const applyResult = apply({
    file,
    loop,
    by: policy.by,
    allow: policy.allow,
    dryRun,
    packsDir: effPacksDir,
    profilesDir: effProfilesDir,
    appliedStoreDir,
    env: effEnv,
    now,
  });
  let afterLoop = loop;
  if (!dryRun && ((applyResult.applied?.length ?? 0) > 0 || (applyResult.failures?.length ?? 0) > 0)) {
    try {
      afterLoop = read(readArgs);
    } catch {
      /* keep the pre-apply loop summary if the re-read fails */
    }
  }
  const result = {
    schema: CAPABILITY_LOOP_TICK_SCHEMA,
    ok: applyResult.ok !== false && reconcile?.ok !== false,
    action: dryRun ? "dry-run" : "applied",
    at: isoOf(now),
    root: effRoot,
    window: { since: isoOf(from), until: isoOf(to) },
    policy: policyOut,
    reconcile,
    draftsBefore: loop?.proposals?.count ?? 0,
    draftsAfter: afterLoop?.proposals?.count ?? loop?.proposals?.count ?? 0,
    attribution: afterLoop?.attribution?.totals ?? loop?.attribution?.totals ?? null,
    revisions: afterLoop?.revisions?.counts ?? null,
    autoApply: applyResult,
  };
  if (!dryRun) {
    const stateDoc = {
      schema: CAPABILITY_LOOP_TICK_STATE_SCHEMA,
      updatedAt: isoOf(now),
      lastRunAt: now,
      applied: applyResult.applied?.length ?? 0,
      planned: applyResult.planned?.length ?? 0,
      failures: applyResult.failures?.length ?? 0,
      drafts: result.draftsAfter,
      reconciled: reconcile?.restored?.length ?? 0,
      allow: policy.allow,
      by: policy.by,
    };
    try {
      writeJsonAtomic(effStateFile, stateDoc);
      result.stateFile = effStateFile;
    } catch (err) {
      result.ok = false;
      result.stateError = err?.message || String(err);
    }
  }
  return result;
}