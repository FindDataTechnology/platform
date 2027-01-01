// ── Capability loop (host layer, capability-loop/1) ─────────────────────────
//
// ONE shared implementation of the verification-driven growth loop reading:
// the work book (tasks / evidence / ledger resolved exactly like `facet work`)
// + the capability catalog → capabilityAttribution() → proposeCapabilityRevisions().
// Everything that shows the loop reads through here:
//   · facet capability attribute|propose   (CLI)
//   · facet-capability collector           (facet metrics snapshot)
//   · GET /api/capability/loop             (observability HTTP read face)
//   · drive capability-loop patrol         (tide-drive alarm line)
// so the numbers/drafts have a single definition and never drift between faces.
//
// Pure kernel stays in packages/facet-kernel/src/capability-attribution.js; this
// module only resolves paths, opens the same work store the CLI uses, and joins
// the catalog. Nothing here writes files or applies drafts.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { catalogFromPacksDir } from "./capability-catalog.js";
import { capabilityAttribution, proposeCapabilityRevisions } from "../packages/facet-kernel/src/capability-attribution.js";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";
import {
  mergeProposalWithRevision,
  readRevisionLedger,
  resolveRevisionsFile,
  summarizeRevisionLedger,
} from "./capability-revisions.js";

export const CAPABILITY_LOOP_SCHEMA = "capability-loop/1";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");

/** Work root: explicit > FACET_ROOT > ~/.facet (same rule as facet work). */
export function resolveLoopRoot({ root = null, env = process.env, home = null } = {}) {
  const explicit = typeof root === "string" && root.trim() ? root.trim() : null;
  const fromEnv = typeof env?.FACET_ROOT === "string" && env.FACET_ROOT.trim() ? env.FACET_ROOT.trim() : null;
  return path.resolve(explicit || fromEnv || path.join(home || os.homedir(), ".facet"));
}

/** Work space: explicit > FACET_WORK_SPACE > local. */
export function resolveLoopSpace({ space = null, env = process.env } = {}) {
  const explicit = typeof space === "string" && space.trim() ? space.trim() : null;
  const fromEnv = typeof env?.FACET_WORK_SPACE === "string" && env.FACET_WORK_SPACE.trim() ? env.FACET_WORK_SPACE.trim() : null;
  return explicit || fromEnv || "local";
}

/** Packs dir: explicit > FACET_PACKS_DIR > repo packs/ > dist/guides. */
export function resolveLoopPacksDir({ packsDir = null, env = process.env } = {}) {
  if (typeof packsDir === "string" && packsDir.trim()) return path.resolve(packsDir.trim());
  const fromEnv = typeof env?.FACET_PACKS_DIR === "string" && env.FACET_PACKS_DIR.trim() ? env.FACET_PACKS_DIR.trim() : null;
  if (fromEnv) return path.resolve(fromEnv);
  for (const cand of [path.join(REPO_ROOT, "packs"), path.join(REPO_ROOT, "dist", "guides")]) {
    if (fs.existsSync(path.join(cand, "facet-guide", "manifest.json"))) return cand;
  }
  return null;
}

/**
 * Read the loop for one window (default: all time when since/until are null).
 *
 * Returns `{ schema, root, space, backend, packsDir, packs, skipped, attribution,
 * proposals }` where `attribution` is a capability-attribution/1 result and
 * `proposals` is a capability-proposals/1 draft set (all drafts
 * status="draft" + requiresHumanApproval — never applied here).
 *
 * `createStore` is a test seam (defaults to the kernel work store); any store
 * failure throws so callers (CLI error payload / collector status=error /
 * HTTP 503) fail closed instead of reporting zeroed numbers.
 */
export function readCapabilityLoop({
  root = null,
  space = null,
  packsDir = null,
  storeUrl = null,
  backend = null,
  since = null,
  until = null,
  env = process.env,
  home = null,
  generatedAt = null,
  revisionsFile = null,
  createStore = createWorkStore,
} = {}) {
  const effEnv = env ?? process.env;
  const effRoot = resolveLoopRoot({ root, env: effEnv, home });
  const effSpace = resolveLoopSpace({ space, env: effEnv });
  const effStoreUrl =
    typeof storeUrl === "string" && storeUrl.trim()
      ? storeUrl.trim()
      : typeof effEnv.FACET_WORK_STORE_URL === "string" && effEnv.FACET_WORK_STORE_URL
        ? effEnv.FACET_WORK_STORE_URL
        : null;
  const explicitRoot = Boolean(typeof root === "string" && root.trim())
    || Boolean(typeof effEnv.FACET_ROOT === "string" && effEnv.FACET_ROOT.trim());
  const effBackend =
    backend ??
    (effStoreUrl
      ? "postgres"
      : explicitRoot && typeof effEnv.FACET_WORK_STORE_BACKEND === "string" && effEnv.FACET_WORK_STORE_BACKEND
        ? effEnv.FACET_WORK_STORE_BACKEND
        : "auto");
  const effPacksDir = resolveLoopPacksDir({ packsDir, env: effEnv });
  let atoms = [];
  let skipped = [];
  let packs = 0;
  if (effPacksDir && fs.existsSync(effPacksDir)) {
    ({ atoms, skipped, packCount: packs } = catalogFromPacksDir(effPacksDir));
  }
  const store = createStore({ dir: path.join(effRoot, "work"), backend: effBackend, url: effStoreUrl });
  let tasks;
  let evidence;
  let ledger;
  try {
    tasks = store.listTasks(effSpace);
    const taskIds = new Set(tasks.map((task) => task?.id).filter((id) => typeof id === "string" && id));
    // Records live in a space-shared table (PostgreSQL fleet book): only keep
    // rows belonging to tasks in the selected space, otherwise another space's
    // executions would leak into this space's attribution.
    evidence = store.listRecords("evidence").filter((row) => row && taskIds.has(row.taskId));
    ledger = store.listRecords("ledger").filter((row) => row && taskIds.has(row.taskId ?? row.task));
  } finally {
    store.close?.();
  }
  const window = {};
  if (since != null) window.since = since;
  if (until != null) window.until = until;
  const attribution = capabilityAttribution({
    tasks,
    evidence,
    ledger,
    catalog: atoms,
    window: Object.keys(window).length > 0 ? window : null,
  });
  const proposals = proposeCapabilityRevisions(attribution, {
    generatedAt: generatedAt ?? new Date().toISOString(),
  });
  // Overlay the revision ledger (capability-revisions/1): approved/rejected/
  // applied drafts keep their decision trail visible on every read face.
  const effRevisionsFile =
    typeof revisionsFile === "string" && revisionsFile.trim()
      ? path.resolve(revisionsFile.trim())
      : resolveRevisionsFile({ root: effRoot, env: effEnv });
  const revisionLedger = readRevisionLedger(effRevisionsFile);
  const mergedProposals = {
    ...proposals,
    proposals: proposals.proposals.map((p) => mergeProposalWithRevision(p, revisionLedger.revisions[p.id])),
  };
  const revisions = summarizeRevisionLedger(revisionLedger, effRevisionsFile);
  return {
    schema: CAPABILITY_LOOP_SCHEMA,
    root: effRoot,
    space: effSpace,
    backend: store.backend ?? effBackend,
    packsDir: effPacksDir,
    packs,
    skipped,
    attribution,
    proposals: mergedProposals,
    revisions,
  };
}

/**
 * Pure decision for the drive patrol: attribution + drafts → alarm lines.
 * Only draft proposals alarm (a clean loop prints nothing). The alarm-set key
 * is the sorted proposal id list, so an unchanged draft set stays silent while
 * a new/vanished draft speaks once (same print discipline as role-quality).
 */
export function capabilityLoopRound({ loop = null, prevKeys = [], dryRun = false } = {}) {
  const allProposals = Array.isArray(loop?.proposals?.proposals) ? loop.proposals.proposals : [];
  // Only drafts waiting for a decision and approved revisions waiting to be
  // applied alarm; rejected/applied revisions are closed and stay silent.
  const proposals = allProposals.filter((p) => {
    const status = p?.status ?? "draft";
    return status === "draft" || status === "approved";
  });
  const keys = proposals.map((p) => String(p?.id ?? "")).filter(Boolean).sort();
  if (keys.length === 0) return { action: "silent", keys: [], lines: [], proposals: [] };
  const lines = proposals.map((p) => {
    const cap = p.capabilityId ?? "global";
    const review = p.requiresIndependentReview === true ? "（需独立复核）" : "";
    const status = p.status === "approved" ? "（已批准，待应用）" : "";
    return `${p.target}/${p.action} ${cap} — ${p.title}${review}${status}`;
  });
  const summaries = proposals.map((p) => ({
    id: p.id,
    target: p.target,
    action: p.action,
    capabilityId: p.capabilityId ?? null,
    title: p.title,
    status: p.status ?? "draft",
    requiresHumanApproval: p.requiresHumanApproval === true,
    requiresIndependentReview: p.requiresIndependentReview === true,
  }));
  if (dryRun) return { action: "print-only", keys, lines, proposals: summaries };
  const prev = new Set(Array.isArray(prevKeys) ? prevKeys : []);
  if (keys.length === prev.size && keys.every((k) => prev.has(k))) return { action: "silent", keys, lines, proposals: summaries };
  return { action: "print-and-emit", keys, lines, proposals: summaries };
}

/** Previous drive.capability_loop_alarm detail → sorted proposal key list. */
export function prevCapabilityLoopKeysOf(lastDetailJson) {
  try {
    const d = typeof lastDetailJson === "string" ? JSON.parse(lastDetailJson) : lastDetailJson;
    const list = Array.isArray(d?.proposals) ? d.proposals : [];
    return list.map((p) => String(p?.id ?? "")).filter(Boolean).sort();
  } catch {
    return [];
  }
}