// ── Direction evolution: story lifecycle × change disposition (pure kernel) ──
//
// BDD means blueprints change often. This module is the single deterministic
// adjudication used by `tide align`, `tide direction plan/apply`, the dispatch
// preflight, /api/tide/runtime and tests. No IO, no DB, no LLM:
//
//   story lifecycle (blueprint-rules.js)  →  active | superseded | retired
//   change disposition (PG changes row)   →  keep | quarantine | superseded | cancelled
//   change.target_story_hash              →  contract fingerprint the change was accepted against
//
// Invariants:
//   L1  a terminal change (archived/cancelled) never needs alignment work
//   L2  any non-terminal change whose story is missing/retired/superseded is stale
//   L3  a pinned contract hash that no longer matches the current story is stale
//   L4  quarantine blocks dispatch without forcing a terminal verdict yet;
//       suspended/cancelled dispositions require a terminal phase (apply sets it)
//   L5  legacy rows with no hash get a warning (unpinned), never silently "aligned"

import { storyContractHash, storyLifecycle } from "./blueprint-rules.js";

export const DIRECTION_DISPOSITIONS = Object.freeze(["keep", "quarantine", "superseded", "cancelled"]);
export const BLOCKING_DISPOSITIONS = Object.freeze(["quarantine", "superseded", "cancelled"]);
export const TERMINAL_CHANGE_PHASES = Object.freeze(["archived", "cancelled"]);
export const ALIGN_CHANGE_PHASES = Object.freeze(["planned", "executing", "verifying", "landing"]);

export function normalizeDisposition(value) {
  if (value == null) return null;
  const raw = String(value).trim();
  return raw || null;
}

export function isBlockingDisposition(value) {
  return BLOCKING_DISPOSITIONS.includes(normalizeDisposition(value));
}

export function isTerminalChangePhase(phase) {
  return TERMINAL_CHANGE_PHASES.includes(String(phase ?? ""));
}

export function isValidDisposition(value) {
  const d = normalizeDisposition(value);
  return d == null || DIRECTION_DISPOSITIONS.includes(d);
}

// ── tiny frontmatter reader (stories: [...] or block list) ───────────────────

function unquote(value) {
  const raw = String(value ?? "").trim();
  if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) {
    return raw.slice(1, -1).trim();
  }
  return raw;
}

/**
 * Read `stories:` from a proposal's YAML frontmatter without pulling a YAML
 * parser into the pure kernel (the browser bundle imports blueprint rules, and
 * this kernel stays plain data). Handles the two shapes proposals actually use:
 * inline `stories: ["a", "b"]` and block `stories:\n  - a\n  - b`.
 */
export function storiesFromProposalText(text) {
  const raw = String(text ?? "");
  const fm = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!fm) return [];
  const lines = fm[1].split(/\r?\n/);
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const m = line.match(/^stories\s*:\s*(.*)$/);
    if (!m) continue;
    const rest = m[1].trim();
    if (rest.startsWith("[") && rest.endsWith("]")) {
      for (const part of rest.slice(1, -1).split(",")) {
        const id = unquote(part);
        if (id) out.push(id);
      }
      break;
    }
    if (rest && rest !== "|" && rest !== ">") {
      const id = unquote(rest);
      if (id) out.push(id);
      break;
    }
    for (let j = i + 1; j < lines.length; j += 1) {
      const next = lines[j];
      if (/^\s*$/.test(next)) continue;
      const item = next.match(/^\s*-\s+(.+)\s*$/);
      if (item) {
        const id = unquote(item[1]);
        if (id) out.push(id);
        continue;
      }
      if (/^\s/.test(next)) continue;
      break;
    }
    break;
  }
  return [...new Set(out)];
}

/**
 * Read the `story: none` exemption from proposal frontmatter (`story: none` +
 * `story_exempt_reason`, the legitimate story-less form in story-change-relation).
 * Returns `{ reason }` when present and valid, otherwise null.
 */
export function storyExemptionFromProposalText(text) {
  const raw = String(text ?? "");
  const fm = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!fm) return null;
  const lines = fm[1].split(/\r?\n/);
  let none = false;
  let reason = "";
  for (const line of lines) {
    const mNone = line.match(/^story\s*:\s*(.*)$/);
    if (mNone && unquote(mNone[1]).toLowerCase() === "none") none = true;
    const mReason = line.match(/^story_exempt_reason\s*:\s*(.*)$/);
    if (mReason) reason = unquote(mReason[1]);
  }
  if (!none || !reason.trim()) return null;
  return { reason: reason.trim() };
}

/** Story exemption carried by a change row's intent text, if any. */
export function storyExemptionOfChange(change) {
  if (typeof change?.intent !== "string") return null;
  return storyExemptionFromProposalText(change.intent);
}

/**
 * AI 执行计划（execution-plan/1）物化的 change 由 goal contract 驱动，
 * 不挂蓝图 story；不能因为 blueprint_id 指向 goalId（不是 story id）被方向门
 * 判 STORY_MISSING 而永远进不了 pull-plan。
 */
export function isExecutionPlanChange(change) {
  const meta = change?.acceptance?.meta;
  return meta?.source === "execution-plan/1" || Boolean(meta?.planId && meta?.goalId);
}

/** Story ids a change declaration points at (acceptance `stories`, intent frontmatter, blueprint_id). */
export function storyIdsOfChange(change) {
  const ids = [];
  if (Array.isArray(change?.stories)) {
    for (const raw of change.stories) {
      const id = String(raw ?? "").trim();
      if (id) ids.push(id);
    }
  }
  if (ids.length === 0 && typeof change?.intent === "string") {
    ids.push(...storiesFromProposalText(change.intent));
  }
  if (ids.length === 0 && change?.blueprint_id != null) {
    const id = String(change.blueprint_id).trim();
    if (id) ids.push(id);
  }
  return [...new Set(ids)];
}

/** Flatten parsed blueprint docs (or rows carrying `.doc`) into id → story. */
export function storyMapOfBlueprints(blueprints) {
  const map = new Map();
  for (const row of Array.isArray(blueprints) ? blueprints : []) {
    const doc = row?.doc ?? row;
    for (const story of Array.isArray(doc?.user_stories) ? doc.user_stories : []) {
      const id = typeof story?.id === "string" ? story.id.trim() : "";
      if (id) map.set(id, story);
    }
  }
  return map;
}

// ── contract hash (combined across all stories a change points at) ──────────

function fnv1a64(body) {
  let h = 0xcbf29ce484222325n;
  for (let i = 0; i < body.length; i += 1) {
    h ^= BigInt(body.charCodeAt(i));
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return h.toString(16).padStart(16, "0");
}

/**
 * Combined contract hash for one change. Order-independent on storyIds (sort)
 * so frontmatter reordering does not invalidate evidence; any real change to a
 * story's value triple or acceptance changes the hash.
 */
export function contractHashForStories(storyIds, storiesById) {
  const ids = [...new Set((Array.isArray(storyIds) ? storyIds : []).map((x) => String(x ?? "").trim()).filter(Boolean))].sort();
  if (ids.length === 0) return null;
  const parts = [];
  for (const id of ids) {
    const story = storiesById instanceof Map ? storiesById.get(id) : storiesById?.[id];
    if (!story) return null;
    parts.push(`${id}:${storyContractHash(story)}`);
  }
  return fnv1a64(parts.join("\n"));
}

// ── one change ───────────────────────────────────────────────────────────────

function issue(code, message, extra = {}) {
  return { code, severity: "error", message, ...extra };
}

function warning(code, message, extra = {}) {
  return { code, severity: "warning", message, ...extra };
}

/**
 * Adjudicate ONE change row against the current story map.
 * Pure; returns a full row usable by align, direction plan and preflight.
 */
export function evaluateChangeAlignment({ change, storyIds = null, storiesById = new Map() } = {}) {
  const changeId = String(change?.change_id ?? change?.changeId ?? "").trim();
  const phase = String(change?.phase ?? "").trim() || null;
  const rawDisposition = normalizeDisposition(change?.disposition);
  const disposition = isValidDisposition(rawDisposition) ? rawDisposition : rawDisposition;
  const targetHash = typeof change?.target_story_hash === "string" && change.target_story_hash.trim()
    ? change.target_story_hash.trim()
    : null;
  const planDriven = isExecutionPlanChange(change);
  const ids = planDriven
    ? []
    : Array.isArray(storyIds)
      ? [...new Set(storyIds.map((x) => String(x ?? "").trim()).filter(Boolean))]
      : storyIdsOfChange(change);
  const errors = [];
  const warnings = [];
  let currentHash = null;
  const storyStates = [];

  if (phase && isTerminalChangePhase(phase)) {
    return {
      changeId,
      phase,
      storyIds: ids,
      disposition,
      targetStoryHash: targetHash,
      currentStoryHash: null,
      storyStates,
      status: "terminal",
      errors: [],
      warnings: [],
      recommended: null,
      recommendedReason: null,
      pinHash: null,
    };
  }

  if (!isValidDisposition(rawDisposition)) {
    errors.push(issue("DISPOSITION_INVALID", `disposition=${rawDisposition} 不在 ${DIRECTION_DISPOSITIONS.join("/")}`, { suggestion: "quarantine" }));
  }

  if (rawDisposition === "quarantine") {
    errors.push(issue("CHANGE_QUARANTINED", "change 已隔离（quarantine），等待方向处置，不得派发", { suggestion: "quarantine" }));
  } else if ((rawDisposition === "superseded" || rawDisposition === "cancelled") && phase && !isTerminalChangePhase(phase)) {
    errors.push(issue(
      "DISPOSITION_PHASE_MISMATCH",
      `disposition=${rawDisposition} 但 phase=${phase} 仍非终态（应为 cancelled/archived）`,
      { suggestion: rawDisposition },
    ));
  }

  const storyExempt = ids.length === 0
    ? (planDriven
      ? { reason: "execution-plan/1（goal 契约驱动，不挂蓝图 story）" }
      : storyExemptionOfChange(change))
    : null;
  if (ids.length === 0) {
    if (storyExempt) {
      warnings.push(warning("STORY_EXEMPT", `change 以 story: none 豁免（${storyExempt.reason}）——无 story 契约可 pin`, { suggestion: "keep" }));
    } else {
      errors.push(issue("STORY_UNLINKED", "change 未挂任何 story（proposal stories / blueprint_id 均为空）", { suggestion: "quarantine" }));
    }
  }

  let missing = 0;
  for (const id of ids) {
    const story = storiesById instanceof Map ? storiesById.get(id) : storiesById?.[id];
    if (!story) {
      missing += 1;
      storyStates.push({ id, exists: false, lifecycle: null });
      errors.push(issue("STORY_MISSING", `story「${id}」不在当前蓝图里`, { storyId: id, suggestion: "quarantine" }));
      continue;
    }
    const lifecycle = storyLifecycle(story);
    storyStates.push({
      id,
      exists: true,
      lifecycle,
      supersededBy: typeof story.superseded_by === "string" ? story.superseded_by : null,
    });
    if (lifecycle === "retired") {
      errors.push(issue("STORY_RETIRED", `story「${id}」已 retired——旧 change 不应继续执行`, { storyId: id, suggestion: "cancelled" }));
    } else if (lifecycle === "superseded") {
      const to = typeof story.superseded_by === "string" ? story.superseded_by : "?";
      errors.push(issue("STORY_SUPERSEDED", `story「${id}」已被「${to}」取代`, { storyId: id, suggestion: "cancelled" }));
    }
  }

  currentHash = contractHashForStories(ids, storiesById);
  if (currentHash && targetHash && currentHash !== targetHash) {
    errors.push(issue(
      "STORY_CONTRACT_CHANGED",
      `change 立项时的 story 契约 hash=${targetHash} 与当前 ${currentHash} 不一致——验收标准已变化，需重新确认`,
      { expected: targetHash, actual: currentHash, suggestion: "quarantine" },
    ));
  } else if (currentHash && !targetHash && missing === 0) {
    warnings.push(warning("STORY_HASH_UNPINNED", "change 未登记 target_story_hash（旧行或未 pin）；方向对齐只按 lifecycle 判定", { suggestion: "keep" }));
  }

  let recommended = "keep";
  let recommendedReason = null;
  if (errors.length > 0) {
    if (errors.some((e) => e.code === "STORY_RETIRED" || e.code === "STORY_SUPERSEDED")) {
      recommended = "cancelled";
      recommendedReason = errors.find((e) => e.code === "STORY_RETIRED" || e.code === "STORY_SUPERSEDED").code.toLowerCase();
    } else if (errors.some((e) => e.code === "CHANGE_QUARANTINED")) {
      recommended = "quarantine";
      recommendedReason = "already_quarantined";
    } else {
      recommended = "quarantine";
      recommendedReason = errors.find((e) => e.suggestion === "quarantine")?.code.toLowerCase() ?? "stale";
    }
  } else if (rawDisposition === "superseded") {
    recommended = "superseded";
    recommendedReason = "existing_superseded";
  } else if (rawDisposition === "cancelled") {
    recommended = "cancelled";
    recommendedReason = "existing_cancelled";
  }

  const status = errors.length > 0
    ? (rawDisposition === "quarantine" || errors.every((e) => e.code === "CHANGE_QUARANTINED") ? "quarantined" : "stale")
    : "ok";

  return {
    changeId,
    phase,
    storyIds: ids,
    disposition,
    targetStoryHash: targetHash,
    currentStoryHash: currentHash,
    storyStates,
    status,
    errors,
    warnings,
    recommended,
    recommendedReason,
    pinHash: recommended === "keep" ? currentHash : null,
  };
}

/**
 * Compact dispatch gate for one change: only story-contract errors (not an
 * existing quarantine note or disposition/phase bookkeeping) decide whether the
 * change's commitment still exists. Callers check disposition separately first.
 */
export function directionStoryGate(change, storiesById) {
  const ev = evaluateChangeAlignment({ change, storiesById });
  const codes = ev.errors
    .map((e) => e.code)
    .filter((code) => code.startsWith("STORY_") || code === "DISPOSITION_INVALID");
  return { ok: codes.length === 0, codes: [...new Set(codes)], evaluation: ev };
}

// ── whole ledger ─────────────────────────────────────────────────────────────

/** Align all active (pre-landed) changes against the current story map. */
export function buildAlignReport({
  changes = [],
  storiesById = new Map(),
  phases = ALIGN_CHANGE_PHASES,
  now = Date.now(),
  includeLanded = false,
} = {}) {
  const phaseSet = new Set(phases);
  if (includeLanded) phaseSet.add("landed");
  const rows = [];
  for (const change of Array.isArray(changes) ? changes : []) {
    const phase = String(change?.phase ?? "");
    if (isTerminalChangePhase(phase)) continue;
    if (!phaseSet.has(phase)) continue;
    rows.push(evaluateChangeAlignment({ change, storiesById }));
  }
  rows.sort((a, b) => a.changeId.localeCompare(b.changeId));
  const errors = [];
  const warnings = [];
  for (const row of rows) {
    for (const e of row.errors) errors.push({ changeId: row.changeId, ...e });
    for (const w of row.warnings) warnings.push({ changeId: row.changeId, ...w });
  }
  const counts = {
    checked: rows.length,
    ok: rows.filter((r) => r.status === "ok").length,
    stale: rows.filter((r) => r.status === "stale").length,
    quarantined: rows.filter((r) => r.status === "quarantined").length,
    errors: errors.length,
    warnings: warnings.length,
  };
  return {
    schema: "tide-align/v1",
    generatedAt: now,
    ok: errors.length === 0,
    strictOk: errors.length === 0 && warnings.length === 0,
    counts,
    rows,
    errors,
    warnings,
  };
}

/**
 * Batch direction plan: one row per active change + the disposition it should
 * receive. Deterministic; meant to be reviewed once and fed to
 * `tide direction apply --from <plan.json>`.
 */
export function planDirection({
  changes = [],
  storiesById = new Map(),
  activeDirs = [],
  now = Date.now(),
} = {}) {
  const report = buildAlignReport({ changes, storiesById, now });
  const dirSet = new Set((Array.isArray(activeDirs) ? activeDirs : []).map(String));
  const items = report.rows.map((row) => ({
    changeId: row.changeId,
    phase: row.phase,
    storyIds: row.storyIds,
    currentDisposition: row.disposition,
    issueCodes: [...new Set(row.errors.map((e) => e.code))],
    warningCodes: [...new Set(row.warnings.map((w) => w.code))],
    action: row.recommended,
    reason: row.recommendedReason,
    supersededBy: null,
    targetStoryHash: row.recommended === "keep" ? row.pinHash : null,
    dirExists: dirSet.has(row.changeId),
  }));
  const pgIds = new Set((Array.isArray(changes) ? changes : []).map((c) => String(c?.change_id ?? c?.changeId ?? "")));
  const dirsWithoutPgRow = [...dirSet].filter((id) => id && !pgIds.has(id)).sort();
  const byAction = { keep: 0, quarantine: 0, superseded: 0, cancelled: 0 };
  for (const item of items) if (item.action in byAction) byAction[item.action] += 1;
  return {
    schema: "tide-direction-plan/v1",
    generatedAt: now,
    counts: {
      changes: items.length,
      ...byAction,
      dirsWithoutPgRow: dirsWithoutPgRow.length,
    },
    rows: items,
    dirsWithoutPgRow,
  };
}