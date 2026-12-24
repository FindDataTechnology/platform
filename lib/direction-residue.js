// ── Direction residue: worktree / leftover-code disposition kernel (pure) ──
//
// When blueprints change mid-flight, `tide direction apply` decides whether a
// change is keep / quarantine / superseded / cancelled. That decision is about
// commitments, not files. This module classifies physical residue — drive
// worktrees, lane branches and uncommitted WIP — against that decision and
// liveness, producing a reviewable plan:
//
//   preserve        active/keep/unknown-live work stays untouched
//   freeze          quarantine: stop dispatching, keep files in place
//   archive-remove  terminal (superseded/cancelled/archived/landed) + not live:
//                   snapshot first, keep branch/ref, then remove worktree;
//                   with includeOrphanMerged, unknown worktrees whose HEAD is an
//                   ancestor of main are also archive-remove (reason orphan_merged)
//   skip            out of scope / locked / live lane / unknown change / inspect error
//
// No IO, no DB, no git shell-outs in this file: callers pass worktree inventory,
// change rows, liveness sets and git-observed stats. That keeps the policy
// deterministic and testable; `tide direction residue` wraps it with IO.

export const RESIDUE_LIST_SCHEMA = "tide-direction-residue-list/v1";
export const RESIDUE_PLAN_SCHEMA = "tide-direction-residue-plan/v1";
export const RESIDUE_APPLY_SCHEMA = "tide-direction-residue-apply/v1";

export const RESIDUE_ACTIONS = Object.freeze(["preserve", "freeze", "archive-remove", "skip"]);

/** Normalize a change id / lane slug by dropping the historical `tide-` prefix. */
export function normResidueSlug(id) {
  return String(id ?? "").trim().replace(/^tide-/, "");
}

/**
 * Parse `git worktree list --porcelain` into structured entries.
 * First entry is the main worktree; linked worktrees carry branch or detached,
 * plus optional locked/prunable/bare flags. `locked` keeps its optional reason.
 */
export function parseWorktreeListPorcelain(text) {
  const entries = [];
  let cur = null;
  const flush = () => {
    if (!cur) return;
    if (!cur.branch && cur.branchRef) cur.branch = cur.branchRef;
    delete cur.branchRef;
    entries.push(cur);
    cur = null;
  };
  for (const rawLine of String(text ?? "").split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line) { flush(); continue; }
    const sp = line.indexOf(" ");
    const key = sp === -1 ? line : line.slice(0, sp);
    const rest = sp === -1 ? "" : line.slice(sp + 1).trim();
    if (key === "worktree") {
      flush();
      cur = {
        path: rest,
        head: null,
        branch: null,
        branchRef: null,
        detached: false,
        locked: false,
        lockReason: null,
        prunable: false,
        pruneReason: null,
        bare: false,
        isMain: false,
      };
      continue;
    }
    if (!cur) continue;
    if (key === "HEAD") cur.head = rest || null;
    else if (key === "branch") {
      cur.branchRef = rest.replace(/^refs\/heads\//, "") || null;
    } else if (key === "detached") cur.detached = true;
    else if (key === "locked") { cur.locked = true; cur.lockReason = rest || null; }
    else if (key === "prunable") { cur.prunable = true; cur.pruneReason = rest || null; }
    else if (key === "bare") cur.bare = true;
  }
  flush();
  entries.forEach((entry, index) => {
    entry.isMain = index === 0 && !entry.bare;
  });
  return entries;
}

/**
 * Only Tide/Facet-owned drive/lane worktrees are eligible for automatic
 * residue handling. Main checkouts, merge temporaries and unrelated user
 * worktrees (even though they share the same .git common dir) never match.
 */
export function isResidueWorktreePath(worktreePath, extraRoots = []) {
  const p = String(worktreePath ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
  if (!p) return false;
  for (const rawRoot of Array.isArray(extraRoots) ? extraRoots : []) {
    const root = String(rawRoot ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
    if (root && (p === root || p.startsWith(`${root}/`))) return true;
  }
  return (
    /\/paas-tide(?:-pump)?-wt-drive-[^/]+-wt$/.test(p)
    || /\/paas-tide-drive-[^/]+-wt$/.test(p)
    || /\/\.facet\/worktrees\/paas-tide\/[^/]+$/.test(p)
  );
}

/** Candidate lane slugs derived from a worktree path and/or branch. */
export function worktreeSlugCandidates(entry) {
  const out = [];
  const p = String(entry?.path ?? "").replace(/\\/g, "/");
  const base = p.replace(/\/+$/, "").split("/").pop() || "";
  const pathMatch = base.match(/^(?:paas-tide(?:-pump)?-wt-drive|paas-tide-drive)-(.+)-wt$/);
  if (pathMatch) out.push(pathMatch[1]);
  else if (p.includes("/.facet/worktrees/paas-tide/") && base.endsWith("-wt")) {
    out.push(base.slice(0, -3).replace(/-\d{8}(?:-\d+)?$/, ""));
  }
  const branch = String(entry?.branch ?? "");
  if (branch.startsWith("drive/")) out.push(branch.slice("drive/".length));
  return [...new Set(out.map(normResidueSlug).filter(Boolean))];
}

/**
 * Resolve which known change a worktree belongs to. Exact normalized slug wins;
 * unique prefix match is accepted (lane branch slugs are sometimes shortened);
 * ambiguous matches resolve to null instead of guessing.
 */
export function matchChangeIdForWorktree(entry, changeIds) {
  const rawIds = Array.isArray(changeIds)
    ? changeIds
    : (changeIds && typeof changeIds[Symbol.iterator] === "function" ? [...changeIds] : []);
  const ids = [...new Set(rawIds
    .map((x) => String(x ?? "").trim())
    .filter(Boolean))];
  const byNorm = new Map();
  for (const id of ids) {
    const norm = normResidueSlug(id);
    if (!byNorm.has(norm)) byNorm.set(norm, []);
    byNorm.get(norm).push(id);
  }
  const candidates = worktreeSlugCandidates(entry);
  for (const slug of candidates) {
    const exact = byNorm.get(slug);
    if (exact?.length === 1) return exact[0];
    if (exact?.length > 1) continue;
  }
  const prefixed = new Set();
  for (const slug of candidates) {
    for (const [norm, idsForNorm] of byNorm.entries()) {
      if (norm.startsWith(slug) || slug.startsWith(norm)) {
        for (const id of idsForNorm) prefixed.add(id);
      }
    }
  }
  return prefixed.size === 1 ? [...prefixed][0] : null;
}

/** Trace id for an orphan worktree (no PG change/openspec id) — never empty. */
export function orphanResidueChangeId(row = {}) {
  const p = String(row.worktreePath ?? row.path ?? row?.worktree?.path ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
  const base = p.split("/").pop() || "";
  const m = base.match(/^(?:paas-tide(?:-pump)?-wt-drive|paas-tide-drive)-(.+)-wt$/);
  const raw = m ? m[1] : base.replace(/-wt$/, "") || String(row.headSha ?? "unknown").slice(0, 12);
  const slug = String(raw).replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "unknown";
  return `orphan:${slug}`;
}

/**
 * Deterministic action for one residue row.
 * Precedence: scope → lock/liveness → missing change (opt-in merged orphan) →
 * disposition → phase → preserve.
 * Quarantine NEVER deletes; kept/active changes are preserved; terminal changes
 * (superseded/cancelled/archived/landed) with no live lane may be snapshot-removed.
 * Unknown worktrees stay skip unless `includeOrphanMerged` is true and their HEAD
 * is already an ancestor of main (`mergedIntoMain`); then they become a traceable
 * archive-remove with synthetic changeId `orphan:<slug>`.
 */
export function classifyResidueAction({
  change = null,
  live = false,
  locked = false,
  inScope = true,
  inspectError = null,
  mergedIntoMain = false,
  includeOrphanMerged = false,
} = {}) {
  if (!inScope) return { action: "skip", reason: "out_of_scope" };
  if (locked) return { action: "skip", reason: "worktree_locked" };
  if (live) return { action: "skip", reason: "live_lane" };
  if (inspectError) return { action: "skip", reason: "inspect_failed" };
  if (!change) {
    if (includeOrphanMerged && mergedIntoMain) {
      return { action: "archive-remove", reason: "orphan_merged" };
    }
    return { action: "skip", reason: "unknown_change" };
  }
  const disposition = String(change.disposition ?? "").trim();
  const phase = String(change.phase ?? "").trim();
  if (disposition === "keep") return { action: "preserve", reason: "keep" };
  if (disposition === "quarantine") return { action: "freeze", reason: "quarantine" };
  if (disposition === "superseded" || disposition === "cancelled") {
    return { action: "archive-remove", reason: `disposition_${disposition}` };
  }
  if (phase === "archived" || phase === "cancelled" || phase === "landed") {
    return { action: "archive-remove", reason: `phase_${phase}` };
  }
  return { action: "preserve", reason: "active_change" };
}

/** Parse live lane changes from `ps -eo args=` (macOS pgrep -af is unreliable). */
export function parseLiveProcessesFromPs(psOutput, worktreePaths = []) {
  const changeIds = new Set();
  const paths = new Set();
  const pathList = [...new Set((Array.isArray(worktreePaths) ? worktreePaths : []).map(String).filter(Boolean))];
  for (const rawLine of String(psOutput ?? "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.includes("tide-run-backlog.mjs")) {
      for (const m of line.matchAll(/--changes(?:=|\s+)([\w.,-]+)/g)) {
        for (const id of m[1].split(",")) if (id) changeIds.add(id);
      }
    }
    for (const p of pathList) {
      if (line.includes(p)) paths.add(p);
    }
  }
  return { changeIds, paths };
}

/**
 * Build the complete inventory/plan rows for all scoped worktrees.
 * `statsByPath[path]` is produced by git inspection: {dirty, dirtyFiles, error?}.
 */
export function buildResidueInventory({
  worktrees = [],
  changes = [],
  liveChangeIds = new Set(),
  livePaths = new Set(),
  statsByPath = {},
  extraRoots = [],
  includeAll = false,
  mergedHeads = new Set(),
  includeOrphanMerged = false,
} = {}) {
  const changeMap = new Map();
  for (const change of Array.isArray(changes) ? changes : []) {
    const id = String(change?.change_id ?? change?.changeId ?? "").trim();
    if (id) changeMap.set(id, change);
  }
  const liveIds = liveChangeIds instanceof Set ? liveChangeIds : new Set(liveChangeIds ?? []);
  const livePathSet = livePaths instanceof Set ? livePaths : new Set(livePaths ?? []);
  const mergedSet = mergedHeads instanceof Set ? mergedHeads : new Set(mergedHeads ?? []);
  const rows = [];
  let scanned = 0;
  for (const wt of Array.isArray(worktrees) ? worktrees : []) {
    scanned += 1;
    const inScope = isResidueWorktreePath(wt.path, extraRoots) && !wt.isMain;
    if (!includeAll && !inScope) continue;
    const changeId = inScope ? matchChangeIdForWorktree(wt, changeMap.keys()) : null;
    const change = changeId ? changeMap.get(changeId) : null;
    const stats = statsByPath?.[wt.path] ?? {};
    const dirtyFiles = Array.isArray(stats.dirtyFiles) ? stats.dirtyFiles : [];
    const headSha = wt.head ?? stats.headSha ?? null;
    const mergedIntoMain = Boolean(headSha && mergedSet.has(headSha));
    const orphanMerged = Boolean(inScope && !changeId && mergedIntoMain);
    const liveReasons = [];
    if (changeId && liveIds.has(changeId)) liveReasons.push("pg_or_ps_change");
    if (livePathSet.has(wt.path)) liveReasons.push("live_cwd_or_process");
    const live = liveReasons.length > 0;
    const locked = Boolean(wt.locked);
    const decision = classifyResidueAction({
      change,
      live,
      locked,
      inScope,
      inspectError: stats.error ?? null,
      mergedIntoMain,
      includeOrphanMerged,
    });
    rows.push({
      changeId,
      orphanMerged,
      mergedIntoMain,
      phase: change?.phase ?? null,
      disposition: change?.disposition ?? null,
      worktreePath: wt.path,
      branch: wt.branch ?? null,
      headSha,
      detached: Boolean(wt.detached),
      locked,
      lockReason: wt.lockReason ?? null,
      inScope,
      dirty: Boolean(stats.dirty),
      dirtyFiles,
      dirtyFilesCount: dirtyFiles.length,
      live,
      liveReasons,
      inspectError: stats.error ?? null,
      action: decision.action,
      reason: decision.reason,
    });
  }
  rows.sort((a, b) => {
    const ak = `${a.changeId ?? "~"}\u0000${a.worktreePath}`;
    const bk = `${b.changeId ?? "~"}\u0000${b.worktreePath}`;
    return ak.localeCompare(bk);
  });
  const counts = {
    scanned,
    scoped: rows.filter((r) => r.inScope).length,
    total: rows.length,
    preserve: rows.filter((r) => r.action === "preserve").length,
    freeze: rows.filter((r) => r.action === "freeze").length,
    archiveRemove: rows.filter((r) => r.action === "archive-remove").length,
    skip: rows.filter((r) => r.action === "skip").length,
    dirty: rows.filter((r) => r.dirty).length,
    live: rows.filter((r) => r.live).length,
    unknown: rows.filter((r) => r.inScope && !r.changeId).length,
    mergedOrphans: rows.filter((r) => r.orphanMerged).length,
  };
  return { counts, rows };
}

/** Build a reviewable residue plan (same rows + schema/timestamp). */
export function planResidue(args = {}) {
  const inventory = buildResidueInventory(args);
  return {
    schema: RESIDUE_PLAN_SCHEMA,
    generatedAt: Number(args.now ?? Date.now()),
    counts: inventory.counts,
    rows: inventory.rows,
  };
}

/**
 * Revalidate one plan row against fresh inventory state before applying.
 * Returns {ok, reason} — callers fail closed when anything drifted.
 */
export function validateResiduePlanRow({ planRow, freshRow }) {
  if (!planRow || !freshRow) return { ok: false, reason: "worktree_missing" };
  if (!freshRow.inScope) return { ok: false, reason: "out_of_scope" };
  if (freshRow.action !== planRow.action) {
    return { ok: false, reason: `plan_stale:${freshRow.action}` };
  }
  if (planRow.action === "archive-remove") {
    if (freshRow.locked) return { ok: false, reason: "worktree_locked" };
    if (freshRow.live) return { ok: false, reason: "live_lane" };
    if (!freshRow.changeId) {
      const orphanOk = freshRow.orphanMerged === true
        && freshRow.mergedIntoMain === true
        && freshRow.action === "archive-remove"
        && freshRow.reason === "orphan_merged"
        && String(planRow.reason ?? "") === "orphan_merged";
      if (!orphanOk) return { ok: false, reason: "unknown_change" };
      return { ok: true, reason: null };
    }
    const disp = String(freshRow.disposition ?? "").trim();
    const phase = String(freshRow.phase ?? "").trim();
    const allowed = disp === "superseded" || disp === "cancelled"
      || phase === "archived" || phase === "cancelled" || phase === "landed";
    if (!allowed) return { ok: false, reason: "disposition_no_longer_terminal" };
  }
  return { ok: true, reason: null };
}