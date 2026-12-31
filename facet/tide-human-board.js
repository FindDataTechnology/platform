// ── Tide human board — the three read faces a PERSON reads ────────────────
// (openspec: add-human-tide-board 1.1; user 2026-12-12 18:30: "coding 方案最大的
// 问题是只有命令行和 skills，不适合人查看")
//
// WHY: the tide read faces were flat tables — /api/tide/overview (waves) and
// /api/tide/tasks (every row). The facts were already in the ledger
// (task_ledger / task_claims / task_events / wave_reviews), but nothing put
// them in the order a human needs: 我现在该关心什么 / 产品做到哪了 / 系统最近在
// 干什么. This module holds the three projections behind those questions.
//
// SHAPE: pure builders (injected rows + `now`) + thin adapters that open the
// ledger READ-ONLY and hand rows over. Auth / CORS stay in
// facet/tide-overview-routes.js — one seam, not three copies that drift.
//
// HONESTY (spec Requirement 诚实读面): a missing ledger is the EMPTY state
// (`ok:true` + `empty.reason`), an unreadable/corrupt one is the ERROR state
// (`ok:false` + `error.reason`, and NO counts/groups keys at all). A zero is a
// fact, never a fallback.
//
// The story verdict is NEVER recomputed here: buildStoryPanorama passes
// scripts/tide-blueprint.mjs::buildBoard output through untouched (D2 — a
// second verdict implementation is exactly the F23 fork this repo already
// fixed once).

import { existsSync } from "node:fs";
import { createRequire } from "node:module";
// PG-first read handle (TIDE_PG_* → shared Postgres, otherwise SQLite readonly).
import { openTideReadDb, tideReadTarget } from "./tide-read-db.js";
import { sqliteTestMode } from "../lib/platform-pg-url.js";
import { summarizeBoardAcceptance } from "../lib/story-acceptance-audit.js";

const require = createRequire(import.meta.url);

/** Group order is the attention contract (spec: failed → blocked → 待裁决 → 在跑). */
export const ATTENTION_GROUPS = Object.freeze(["failed", "blocked", "awaiting-verdict", "running"]);

export const ATTENTION_GROUP_LABELS = Object.freeze({
  failed: "失败",
  blocked: "受阻",
  "awaiting-verdict": "待裁决",
  running: "在跑",
});

/** 待裁决 = a verdict-kind card that is queued/offered/ready and has no verdict yet. */
export const AWAITING_KINDS = Object.freeze(["review", "verify"]);
export const AWAITING_STATES = Object.freeze(["queued", "offered", "ready"]);

/** 证据文件的只读取数口（facet/tide-overview-routes.js 的 GET /api/tide/evidence）。 */
export const EVIDENCE_URL_PREFIX = "/api/tide/evidence?path=";

export const ACTIVITY_DEFAULT_LIMIT = 100;
export const ACTIVITY_MAX_LIMIT = 200;

/** task_ledger.kind → the 岗位 that owns it (server/tide-dispatch.js agrees). */
export const ROLE_OF_KIND = Object.freeze({
  implement: "tide-implementer",
  review: "tide-reviewer",
  verify: "tide-verifier",
  merge: "steward",
});

/**
 * The attention queue asks the SERVER, never the card, whether the human may
 * intervene (spec: intervention.available). A posture we were not told about is
 * `false` + `posture_unknown` — "no write face" is the safe default, and a
 * local dashboard that forgot to pass its posture must not advertise buttons
 * for a route that may not exist.
 */
export function interventionFor(posture = null) {
  if (posture == null) return { available: false, reason: "posture_unknown" };
  if (posture.localMode === true) return { available: true, reason: posture.reason ?? "local_mode" };
  return { available: false, reason: posture.reason ?? "hosted_posture" };
}

/**
 * The posture the READ face can honestly observe from the identity it already
 * resolved. facet/index.js mounts these routes WITHOUT a posture argument (that
 * mount site belongs to change 2.1), so without this the production board would
 * answer `posture_unknown` → buttons never render even on a real local
 * dashboard. `via:"local"` is minted ONLY by localIdentityPosture's localMode
 * fallback (board-dispatch.js:113) — any session/call-key/token identity is a
 * hosted face. An injected posture always wins.
 */
export function postureFromIdentity(user = null) {
  if (user == null) return { localMode: false, reason: "posture_unknown" };
  if (user.via === "local") return { localMode: true, reason: "loopback_no_login" };
  return { localMode: false, reason: "authenticated_non_local" };
}

/** The fleet visibility rule the board's write face uses (one implementation). */
export function canSeeFleet(user, fleet, adminGroups = []) {
  return Boolean(
    fleet && user &&
      ((fleet.ownerEmail ?? fleet.owner_email) === user.email ||
        adminGroups.some((g) => (user.groups ?? []).includes(g))),
  );
}

/**
 * Who may see which ledger rows (tide-board-per-operator 1.1). Local mode is
 * the historical single-operator board: no filtering, zero configuration.
 * A hosted identity sees ONLY its own fleets' waves/tasks; admins see all.
 * An explicit fleet=/change= naming a foreign id is a REFUSAL (403), not an
 * empty 200 — an empty answer would hide a cross-tenant probe.
 */
export function resolveBoardScope({
  user = null,
  posture = null,
  adminGroups = [],
  fleets = [],
  waves = [],
  tasks = [],
  query = {},
} = {}) {
  const p = posture ?? postureFromIdentity(user);
  const localMode = p?.localMode === true;
  const admin = !localMode && adminGroups.some((g) => (user?.groups ?? []).includes(g));
  const base = {
    localMode,
    admin,
    scoped: !localMode && !admin,
    reason: localMode ? (p?.reason ?? "local_mode") : admin ? "admin" : "operator",
  };
  if (!base.scoped) {
    return { ...base, ownedFleetIds: null, ownedWaveIds: null, ownedChangeIds: null, denial: null };
  }
  const ownedFleetIds = new Set(
    fleets.filter((f) => f && (f.ownerEmail ?? f.owner_email) === user?.email).map((f) => f.id),
  );
  const ownedWaveIds = new Set(
    waves.filter((w) => w && ownedFleetIds.has(w.fleet_id)).map((w) => w.wave_id),
  );
  const ownedChangeIds = new Set(
    tasks.filter((t) => t && ownedWaveIds.has(t.wave_id) && t.change_id).map((t) => t.change_id),
  );
  const fleetId = typeof query?.fleet === "string" ? query.fleet.trim() : null;
  const changeId = typeof query?.change === "string" ? query.change.trim() : null;
  let denial = null;
  if (fleetId && !ownedFleetIds.has(fleetId)) denial = { reason: "fleet_forbidden", fleetId };
  else if (changeId && !ownedChangeIds.has(changeId)) denial = { reason: "change_forbidden", changeId };
  return { ...base, ownedFleetIds, ownedWaveIds, ownedChangeIds, denial };
}

/** One row's visibility: wave ownership first, change as the fallback. */
export function rowInScope(scope, row = {}) {
  if (!scope?.scoped) return true;
  const waveId = row.wave_id ?? row.waveId;
  if (waveId != null) return scope.ownedWaveIds.has(waveId);
  const changeId = row.change_id ?? row.changeId;
  return changeId != null && scope.ownedChangeIds.has(changeId);
}

/** Only the caller's changes' stories survive; no verdict is recomputed. */
export function scopeBoardStories(board, scope) {
  if (!scope?.scoped || !board) return board;
  const allowed = (s) => (Array.isArray(s?.changes) ? s.changes : []).some((c) =>
    scope.ownedChangeIds.has(c?.changeId ?? c),
  );
  const boards = (Array.isArray(board.boards) ? board.boards : [board]).map((b) => ({
    ...b,
    stories: (Array.isArray(b?.stories) ? b.stories : []).filter(allowed),
  }));
  return { ...board, boards };
}

export function scopeDescriptor(scope) {
  if (!scope) return { mode: "unknown" };
  if (scope.localMode) return { mode: "local", reason: scope.reason ?? "local_mode" };
  return { mode: scope.admin ? "admin" : "operator" };
}

/** Activity page size: default 100, hard ceiling 200, never 0/NaN. */
export function normalizeActivityLimit(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return ACTIVITY_DEFAULT_LIMIT;
  return Math.min(Math.floor(n), ACTIVITY_MAX_LIMIT);
}

/** `since` accepts epoch-ms or an ISO timestamp; anything unparseable is ignored. */
export function parseSince(raw) {
  if (raw == null || raw === "") return null;
  const n = typeof raw === "number" ? raw : Number(String(raw).trim());
  if (Number.isFinite(n)) return n;
  const t = Date.parse(String(raw));
  return Number.isFinite(t) ? t : null;
}

function shortError(err) {
  return String(err?.message ?? err ?? "unknown").slice(0, 200);
}

function safeJson(text) {
  if (text == null) return null;
  if (typeof text === "object") return text;
  try {
    const v = JSON.parse(String(text));
    return v && typeof v === "object" ? v : null;
  } catch {
    return null;
  }
}

/**
 * Gate snapshot off one evidence_ref. A malformed or absent evidence object is
 * an honest null — never a guessed verdict.
 */
export function gateSnapshotOf(evidenceRef) {
  const e = safeJson(evidenceRef);
  if (!e) return null;
  const checks = Array.isArray(e.checks) ? e.checks : [];
  return {
    verdict: e.gateVerdict ?? e.verdict ?? null,
    settledAt: e.settledAt ?? null,
    missing: Array.isArray(e.missing) ? e.missing : [],
    open: checks
      .filter((c) => c?.status === "fail" || c?.status === "unknown")
      .map((c) => ({ id: c?.id ?? null, status: c?.status ?? null, reason: c?.reason ?? null })),
  };
}

function recoveryFor({ taskId, changeId }, status) {
  if (status === "blocked") {
    // blocked → ready is a legal edge (TASK_REQUEUE_EDGES), and tide-rework
    // routes the card to whoever owns the failing checks. Both paths are real.
    return {
      note: "blocked 卡可被路由回实施岗，或就地重排队（wave 不变）",
      commands: ["tide rework --apply", `tide requeue ${taskId}`],
    };
  }
  // failed is NOT in TASK_REQUEUE_EDGES (only blocked|cancelled): the honest
  // exit is a follow-up turn on the worker session, or a re-dispatch of the
  // change (done siblings are preserved — G13).
  return {
    note: "failed 卡不在 tide requeue 的白名单（仅 blocked|cancelled）；追加指令或重派本 change",
    commands: [
      `tide ask ${taskId} "…"`,
      changeId ? `tide dispatch --changes ${changeId}` : "tide dispatch --changes <changeId>",
    ],
  };
}

function attentionRowOf(task, { now, claimsByTask, evidence = [] }) {
  const taskId = task.task_id ?? task.taskId;
  const status = task.status;
  const kind = task.kind ?? "implement";
  const changeId = task.change_id ?? task.changeId ?? null;
  const updatedAt = task.updated_at ?? task.updatedAt ?? null;
  const row = {
    taskId,
    waveId: task.wave_id ?? task.waveId ?? null,
    changeId,
    repo: task.repo ?? null,
    kind,
    role: ROLE_OF_KIND[kind] ?? null,
    status,
    attempt: task.attempt ?? 0,
    priority: task.priority ?? 0,
    updatedAt,
    ageMs: updatedAt ? Math.max(0, now - updatedAt) : null,
    // 验证证据（截图/视频的相对路径 + 可直取 URL）；无证据 = 空数组，不是 null。
    evidence,
  };
  if (status === "failed") {
    return { ...row, verdict: gateSnapshotOf(task.evidence_ref ?? task.evidenceRef), recovery: recoveryFor(row, "failed") };
  }
  if (status === "blocked") {
    const gate = gateSnapshotOf(task.evidence_ref ?? task.evidenceRef);
    return {
      ...row,
      verdict: gate,
      missing: gate?.missing ?? [],
      blockers: gate?.open ?? [],
      recovery: recoveryFor(row, "blocked"),
    };
  }
  if (status === "running") {
    const claim = claimsByTask.get(taskId) ?? null;
    return {
      ...row,
      progress: claim
        ? {
            attempt: claim.attempt ?? row.attempt,
            startedAt: claim.started_at ?? null,
            elapsedMs: claim.started_at ? Math.max(0, now - claim.started_at) : null,
            heartbeatAt: claim.heartbeat_at ?? null,
            heartbeatAgeMs: claim.heartbeat_at ? Math.max(0, now - claim.heartbeat_at) : null,
            leaseExpiresAt: claim.lease_expires_at ?? null,
            leaseExpired: claim.lease_expires_at ? now > claim.lease_expires_at : null,
            claimSeen: true,
          }
        : {
            attempt: row.attempt,
            claimSeen: false,
            lastSeenAt: updatedAt,
            lastSeenMs: updatedAt ? Math.max(0, now - updatedAt) : null,
          },
    };
  }
  // awaiting-verdict
  return { ...row, awaiting: "verdict" };
}

function withinGroup(a, b) {
  return (
    (b.priority - a.priority) ||
    ((a.updatedAt ?? 0) - (b.updatedAt ?? 0)) ||
    String(a.taskId).localeCompare(String(b.taskId))
  );
}

/**
 * GET /api/tide/attention — 我现在该关心什么. Pure over injected rows.
 *
 * Group order is fixed: failed → blocked → 待裁决 → 在跑. `failed` rows carry a
 * verdict summary + recovery path, `blocked` rows carry the missing items,
 * `running` rows carry progress (claim heartbeat when there is a claim).
 *
 * A readable ledger with nothing to look at is `ok:true` + four empty groups +
 * `empty.reason`; an unreadable one is `ok:false` + `error.reason` and NO
 * counts — the two states must never be confused.
 */
export function buildAttentionQueue({
  tasks = [],
  claims = [],
  evidence = {},
  now = Date.now(),
  dbFile = null,
  posture = null,
  sources = ["task_ledger"],
  scope = null,
  empty = null,
  error = null,
} = {}) {
  const intervention = interventionFor(posture);
  const base = { db: dbFile, sampledAt: now, sources: [...sources], intervention, ...(scope ? { scope } : {}) };

  if (error) {
    return {
      ok: false,
      ...base,
      error: { reason: error.reason ?? "attention_read_failed", ...(error.detail ? { detail: error.detail } : {}) },
    };
  }

  const claimsByTask = new Map();
  for (const c of Array.isArray(claims) ? claims : []) {
    const id = c?.task_id ?? c?.taskId;
    if (id) claimsByTask.set(id, c);
  }

  const buckets = new Map(ATTENTION_GROUPS.map((id) => [id, []]));
  for (const task of Array.isArray(tasks) ? tasks : []) {
    const status = task?.status;
    const kind = task?.kind ?? "implement";
    let group = null;
    if (status === "failed") group = "failed";
    else if (status === "blocked") group = "blocked";
    else if (status === "running") group = "running";
    else if (AWAITING_KINDS.includes(kind) && AWAITING_STATES.includes(status)) group = "awaiting-verdict";
    if (!group) continue;
    buckets.get(group).push(attentionRowOf(task, { now, claimsByTask, evidence: evidence[task.task_id] ?? [] }));
  }
  for (const list of buckets.values()) list.sort(withinGroup);

  const groups = ATTENTION_GROUPS.map((id) => ({
    id,
    label: ATTENTION_GROUP_LABELS[id],
    items: buckets.get(id),
  }));
  const counts = {};
  for (const g of groups) counts[g.id] = g.items.length;
  // camelCase alias: JSON consumers that cannot index a dashed key still read
  // the same number (the group id stays canonical).
  counts.awaitingVerdict = counts["awaiting-verdict"];
  const total = ATTENTION_GROUPS.reduce((n, id) => n + counts[id], 0);

  const out = { ok: true, ...base, groups, counts, total };
  if (total === 0) out.empty = empty ?? { reason: "no_attention_items" };
  else if (empty) out.empty = empty;
  return out;
}

function activityRowOf(r) {
  const detail = safeJson(r.detail) ?? {};
  const taskKind = r.task_kind ?? r.taskKind ?? null;
  return {
    id: r.id,
    at: r.at,
    kind: r.kind,
    taskId: r.task_id ?? r.taskId ?? null,
    changeId: r.change_id ?? r.changeId ?? null,
    waveId: r.wave_id ?? r.waveId ?? null,
    role: taskKind ? (ROLE_OF_KIND[taskKind] ?? null) : null,
    attempt: r.attempt ?? null,
    // 判词 — only what the event itself said; a transition's target is an
    // outcome, not a verdict, and it is labelled as such.
    verdict: detail.gateVerdict ?? detail.verdict ?? null,
    outcome: detail.target ?? detail.to ?? null,
    reason: detail.reason ?? null,
  };
}

/**
 * GET /api/tide/activity — 系统最近在干什么. Pure over injected rows.
 *
 * Rows are `at` desc (id desc as tie-break), `limit` defaults to 100 with a hard
 * ceiling of 200, `change` filters by change id and `since` (ms) keeps rows
 * strictly after it. `total` is the UNTRUNCATED count under the same filters
 * (the adapter counts in SQL; the projection trusts an injected total only when
 * it is at least what it can see).
 */
export function buildActivityFeed({
  events = [],
  total = null,
  now = Date.now(),
  limit = null,
  change = null,
  since = null,
  dbFile = null,
  sources = ["task_events", "task_ledger"],
  scope = null,
  empty = null,
  error = null,
} = {}) {
  const limitApplied = normalizeActivityLimit(limit);
  const base = { db: dbFile, sampledAt: now, sources: [...sources], limit: limitApplied, ...(scope ? { scope } : {}) };

  if (error) {
    return {
      ok: false,
      ...base,
      error: { reason: error.reason ?? "activity_read_failed", ...(error.detail ? { detail: error.detail } : {}) },
    };
  }

  const changeId = change == null ? null : String(change).trim() || null;
  const sinceMs = parseSince(since);
  const rows = (Array.isArray(events) ? events : [])
    .map(activityRowOf)
    .filter((r) => (changeId ? r.changeId === changeId : true))
    .filter((r) => (sinceMs == null ? true : Number(r.at) > sinceMs));
  rows.sort((a, b) => (b.at - a.at) || (Number(b.id) - Number(a.id)));

  const counted = Number.isFinite(Number(total)) ? Math.max(Number(total), rows.length) : rows.length;
  const page = rows.slice(0, limitApplied);
  const out = { ok: true, ...base, count: page.length, total: counted, events: page };
  if (page.length === 0) out.empty = empty ?? { reason: "no_events" };
  else if (empty) out.empty = empty;
  return out;
}

function scenarioStats(story) {
  const scenarios = Array.isArray(story?.scenarios) ? story.scenarios : [];
  return {
    total: scenarios.length,
    covered: scenarios.filter((s) => s?.covered === true).length,
    open: scenarios.filter((s) => s?.covered !== true).map((s) => s?.id ?? null),
  };
}

/**
 * GET /api/tide/stories — 产品做到哪了. Pure over the buildBoard document.
 *
 * NOTHING is recomputed: every story row is the one buildBoard produced
 * (verdict, declaredStatus, reasons, changes, scenarios), and stories are
 * merely INDEXED by their declared domains. A story with no domain lands in
 * the `null` group — "如实为空分组", never dropped and never invented.
 */
export function buildStoryPanorama({ board = null, now = Date.now(), root = null, error = null, scope = null } = {}) {
  const gateSource = board?.gateSource ?? null;
  const sources = ["product-blueprints", "openspec/changes"];
  if (gateSource === "ledger") sources.push("task_ledger", "wave_reviews");
  const scopeField = scope ? { scope } : {};

  if (error) {
    return {
      ok: false,
      root: root ?? board?.root ?? null,
      sampledAt: now,
      sources,
      ...scopeField,
      error: { reason: error.reason ?? "stories_read_failed", ...(error.detail ? { detail: error.detail } : {}) },
    };
  }

  const boards = Array.isArray(board?.boards) ? board.boards : board ? [board] : [];
  const parseErrors = boards
    .filter((b) => b?.parseError)
    .map((b) => ({ product: b?.product?.id ?? b?.sourceFile ?? null, error: String(b.parseError).slice(0, 400) }));

  const hasLedger = gateSource === "ledger" || gateSource === "fixture";
  const verdictSource = {
    kind: gateSource ?? "unknown",
    ok: hasLedger,
    ...(hasLedger ? {} : { reason: gateSource ? String(gateSource) : "gate_source_unknown" }),
  };

  const domainBuckets = new Map();
  const products = [];
  const totals = { products: boards.length, stories: 0, verified: 0, ready: 0, blocked: 0, draft: 0 };

  for (const b of boards) {
    const stories = Array.isArray(b?.stories) ? b.stories : [];
    const rows = [];
    for (const story of stories) {
      const domains = Array.isArray(story?.domains) && story.domains.length ? story.domains : [null];
      const stats = scenarioStats(story);
      const index = {
        product: b?.product?.id ?? null,
        storyId: story?.id ?? null,
        title: story?.title ?? null,
        domains: Array.isArray(story?.domains) ? story.domains : [],
        verdict: story?.verdict ?? null,
        declaredStatus: story?.declaredStatus ?? null,
        scenarios: stats,
        // acceptance.yaml declaration coverage (additive; null when the board
        // was built without declarations — never a fake 0/total).
        scenarioCoverage: story?.scenarioCoverage ?? null,
        changes: (Array.isArray(story?.changes) ? story.changes : []).map((c) => c?.changeId ?? null),
        reasons: Array.isArray(story?.reasons) ? story.reasons : [],
        repoUnresolved: story?.repoUnresolved ?? [],
      };
      rows.push(index);
      for (const d of domains) {
        const key = d == null ? "" : String(d);
        if (!domainBuckets.has(key)) domainBuckets.set(key, []);
        domainBuckets.get(key).push(index);
      }
      totals.stories += 1;
      const verdict = String(story?.verdict ?? "").toLowerCase();
      if (verdict === "verified" || verdict === "pass") totals.verified += 1;
      else if (verdict === "ready") totals.ready += 1;
      else if (verdict === "blocked" || verdict === "fail") totals.blocked += 1;
      else if (verdict === "draft") totals.draft += 1;
    }
    products.push({
      productId: b?.product?.id ?? null,
      name: b?.product?.name ?? null,
      vision: b?.product?.vision ?? null,
      version: b?.product?.version ?? null,
      sourceFile: b?.sourceFile ?? null,
      kpis: b?.kpis ?? null,
      parseError: b?.parseError ?? null,
      validationOk: b?.validation ? !(b.validation.errors?.length > 0) : null,
      validationErrors: b?.validation?.errors ?? [],
      // The untouched story rows: no projection loss, no second verdict.
      stories: b?.stories ?? [],
      index: rows,
    });
  }

  const groups = [...domainBuckets.entries()]
    .map(([domain, stories]) => ({
      domain: domain === "" ? null : domain,
      label: domain === "" ? "未声明领域" : domain,
      count: stories.length,
      storyIds: stories.map((s) => `${s.product ?? "-"}/${s.storyId ?? "-"}`),
    }))
    .sort((a, b) => String(a.domain ?? "\uffff").localeCompare(String(b.domain ?? "\uffff")));

  const acceptance = summarizeBoardAcceptance(
    boards.flatMap((b) => (Array.isArray(b?.stories) ? b.stories : [])),
  );
  const base = {
    ok: parseErrors.length === 0,
    root: root ?? board?.root ?? null,
    sampledAt: now,
    sources,
    gateSource,
    verdictSource,
    ...scopeField,
    unresolvedRepos: board?.unresolvedRepos ?? [],
    acceptance,
    totals: { ...totals, domains: groups.length },
    groups,
    products,
  };

  if (parseErrors.length > 0) {
    return {
      ...base,
      error: {
        reason: "blueprint_parse_error",
        // The partial set rides along: a parse error must not look like "no stories".
        products: parseErrors,
      },
    };
  }
  if (boards.length === 0) base.empty = { reason: "no_blueprints" };
  return base;
}

// ── adapters: open the ledger read-only, hand rows to the pure builders ────

function openLedger(file, { openDatabase = null } = {}) {
  try {
    const opened = openTideReadDb(file, { openDatabase });
    return { db: opened.db, backend: opened.backend, close: opened.close };
  } catch (err) {
    const code = err?.code ?? "";
    const driverMissing = code === "MODULE_NOT_FOUND" || code === "ERR_MODULE_NOT_FOUND" || /better-sqlite3/i.test(shortError(err));
    return {
      error: {
        reason: driverMissing ? "sqlite_driver_missing" : "tide_db_unreadable",
        detail: shortError(err),
      },
    };
  }
}

/**
 * Resolve a hosted caller's scope from the real fleet registry + tide ledger.
 * Production receives the facet fleet DB handle (`fleetDb.listFleets()`, PG)
 * from index.js; `listFleetsFn` is a test seam. Direct `fleetDbFile` SQLite
 * reads are test-fixture only (2026-12-29 PG-only). A read failure returns
 * UNSCOPED on purpose: the readers then surface their honest 503, not a fake
 * empty board.
 */
export function readBoardScope({
  dbFile,
  user = null,
  posture = null,
  adminGroups = [],
  query = {},
  fleetDb = null,
  fleetDbFile = null,
  listFleetsFn = null,
  openDatabase = null,
} = {}) {
  const p = posture ?? postureFromIdentity(user);
  const unscoped = (reason) => ({
    ...resolveBoardScope({ user, posture: p, adminGroups, query }),
    scoped: false,
    denial: null,
    reason,
  });
  if (p?.localMode === true) return resolveBoardScope({ user, posture: p, adminGroups, query });
  let db = null;
  let opened = null;
  try {
    let fleets = [];
    if (typeof listFleetsFn === "function") {
      fleets = listFleetsFn() ?? [];
    } else if (fleetDb && typeof fleetDb.listFleets === "function") {
      fleets = fleetDb.listFleets({}) ?? [];
    } else if (fleetDbFile) {
      const fixtureAllowed =
        sqliteTestMode(process.env)
        || String(process.env.PLATFORM_ALLOW_SQLITE_TESTS ?? "") === "1"
        || typeof openDatabase === "function";
      if (!fixtureAllowed) {
        const err = new Error(
          "[tide-human-board] direct fleets SQLite file is test-fixture only; production must inject fleetDb (PostgreSQL)",
        );
        err.code = "LOCAL_FLEETS_SQLITE_TEST_ONLY";
        throw err;
      }
      if (existsSync(fleetDbFile)) {
        const Database = openDatabase ?? require("better-sqlite3");
        const fleetDb = new Database(fleetDbFile, { readonly: true, fileMustExist: true });
        try {
          fleets = fleetDb.prepare("SELECT id, owner_email FROM fleets").all();
        } finally {
          fleetDb.close();
        }
      }
    }
    const scopeTarget = tideReadTarget(dbFile);
    if (!dbFile || (scopeTarget.backend === "sqlite" && !existsSync(dbFile))) {
      return resolveBoardScope({ user, posture: p, adminGroups, query, fleets });
    }
    const opened = openLedger(dbFile, { openDatabase });
    if (opened.error) return unscoped("scope_ledger_unreadable");
    db = opened.db;
    const waves = db.prepare("SELECT wave_id, fleet_id FROM wave_ledger").all();
    const tasks = db.prepare("SELECT task_id, wave_id, change_id FROM task_ledger").all();
    return resolveBoardScope({ user, posture: p, adminGroups, query, fleets, waves, tasks });
  } catch {
    return unscoped("scope_unavailable");
  } finally {
    try { opened?.close(); } catch { /* read-only */ }
  }
}

/** SQL filter for the activity adapter; empty owned set means no visible rows. */
export function scopeWaveParams(scope) {
  if (!scope?.scoped) return null;
  return [...scope.ownedWaveIds];
}
const ATTENTION_SQL = `SELECT task_id, wave_id, change_id, repo, kind, status, attempt, priority,
       evidence_ref, updated_at, created_at
  FROM task_ledger
 WHERE status IN ('failed', 'blocked', 'running')
    OR (kind IN ('review', 'verify') AND status IN ('queued', 'offered', 'ready'))
 ORDER BY priority DESC, updated_at DESC`;

const ACTIVE_CLAIMS_SQL = `SELECT task_id, attempt, started_at, heartbeat_at, lease_expires_at
  FROM task_claims WHERE status = 'active'`;

/**
 * Evidence rows for a set of task ids, harvested from each task's latest
 * `task.gate` event (checks[].evidence.browser.artifacts — the files
 * evidence-store.js persisted). The attention face needs these next to a task
 * so the dashboard can show the 验证岗's screenshots (user goal: 验证要有证据、
 * 组织化存储、看板可见); `/api/tide/tasks` already carries the same rows, this
 * one keeps the two faces consistent. Returns { taskId: [artifact…] }.
 */
export function harvestEvidenceByTask(db, taskIds) {
  const out = {};
  if (!db || !Array.isArray(taskIds) || taskIds.length === 0) return out;
  let stmt;
  try {
    stmt = db.prepare("SELECT detail FROM task_events WHERE task_id = ? AND kind = 'task.gate' ORDER BY id DESC LIMIT 1");
  } catch {
    return out;
  }
  const push = (arr, shots, checkId, assertion) => {
    for (const a of arr) shots.push({ check: checkId, assertion: assertion ?? null, ...a, url: EVIDENCE_URL_PREFIX + (a?.path ?? "") });
  };
  for (const id of taskIds) {
    const ev = stmt.get(id);
    if (!ev?.detail) continue;
    let d;
    try { d = JSON.parse(ev.detail); } catch { continue; }
    const shots = [];
    for (const c of Array.isArray(d?.checks) ? d.checks : []) {
      const direct = c?.evidence?.browser?.artifacts;
      if (Array.isArray(direct)) push(direct, shots, c.id);
      for (const it of Array.isArray(c?.evidence?.items) ? c.evidence.items : []) {
        const arts = it?.evidence?.browser?.artifacts;
        if (Array.isArray(arts)) push(arts, shots, c.id, it.id ?? null);
      }
    }
    if (shots.length) out[id] = shots;
  }
  return out;
}

export function readAttentionQueue({ dbFile, posture = null, now = Date.now(), openDatabase = null, scope = null } = {}) {
  const sources = ["task_ledger", "task_claims"];
  const scopeInfo = scope ? scopeDescriptor(scope) : null;
  if (!dbFile) return buildAttentionQueue({ now, posture, sources, scope: scopeInfo, error: { reason: "tide_db_path_required" } });
  const attentionTarget = tideReadTarget(dbFile);
  if (attentionTarget.backend === "sqlite" && !existsSync(dbFile)) {
    return buildAttentionQueue({
      now,
      dbFile,
      posture,
      sources,
      scope: scopeInfo,
      empty: { reason: "tide_db_missing", path: dbFile },
    });
  }
  const opened = openLedger(dbFile, { openDatabase });
  if (opened.error) return buildAttentionQueue({ now, dbFile, posture, sources, scope: scopeInfo, error: opened.error });
  const db = opened.db;
  try {
    const tasks = db.prepare(ATTENTION_SQL).all().filter((t) => rowInScope(scope, t));
    const taskIds = new Set(tasks.map((t) => t.task_id));
    const claims = db.prepare(ACTIVE_CLAIMS_SQL).all().filter((c) => !scope?.scoped || taskIds.has(c.task_id));
    const evidence = harvestEvidenceByTask(db, tasks.map((t) => t.task_id));
    return buildAttentionQueue({ tasks, claims, evidence, now, dbFile, posture, sources, scope: scopeInfo });
  } catch (err) {
    return buildAttentionQueue({ now, dbFile, posture, sources, scope: scopeInfo, error: { reason: "tide_db_unreadable", detail: shortError(err) } });
  } finally {
    try { opened.close(); } catch { /* read-only */ }
  }
}

export function readActivityFeed({
  dbFile,
  now = Date.now(),
  limit = null,
  change = null,
  since = null,
  openDatabase = null,
  scope = null,
} = {}) {
  const sources = ["task_events", "task_ledger"];
  const limitApplied = normalizeActivityLimit(limit);
  const changeId = change == null ? null : String(change).trim() || null;
  const sinceMs = parseSince(since);
  const scopeInfo = scope ? scopeDescriptor(scope) : null;
  const scopeWaves = scopeWaveParams(scope);
  if (!dbFile) {
    return buildActivityFeed({ now, limit: limitApplied, change: changeId, since: sinceMs, sources, scope: scopeInfo, error: { reason: "tide_db_path_required" } });
  }
  const activityTarget = tideReadTarget(dbFile);
  if (activityTarget.backend === "sqlite" && !existsSync(dbFile)) {
    return buildActivityFeed({
      now,
      dbFile,
      limit: limitApplied,
      change: changeId,
      since: sinceMs,
      sources,
      scope: scopeInfo,
      empty: { reason: "tide_db_missing", path: dbFile },
    });
  }
  const opened = openLedger(dbFile, { openDatabase });
  if (opened.error) return buildActivityFeed({ now, dbFile, limit: limitApplied, change: changeId, since: sinceMs, sources, scope: scopeInfo, error: opened.error });
  const db = opened.db;
  try {
    const where = [];
    const params = [];
    if (changeId) { where.push("t.change_id = ?"); params.push(changeId); }
    if (sinceMs != null) { where.push("e.at > ?"); params.push(sinceMs); }
    if (scopeWaves) {
      where.push(scopeWaves.length ? `t.wave_id IN (${scopeWaves.map(() => "?").join(",")})` : "1 = 0");
      params.push(...scopeWaves);
    }
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const total = db
      .prepare(`SELECT COUNT(*) AS c FROM task_events e LEFT JOIN task_ledger t ON t.task_id = e.task_id ${clause}`)
      .get(...params)?.c ?? 0;
    const events = db
      .prepare(`SELECT e.id, e.task_id, e.attempt, e.kind, e.detail, e.at,
                      t.change_id, t.wave_id, t.kind AS task_kind
                 FROM task_events e LEFT JOIN task_ledger t ON t.task_id = e.task_id
                 ${clause}
                ORDER BY e.at DESC, e.id DESC
                LIMIT ?`)
      .all(...params, limitApplied);
    return buildActivityFeed({
      events,
      total,
      now,
      dbFile,
      limit: limitApplied,
      change: changeId,
      since: sinceMs,
      sources,
      scope: scopeInfo,
    });
  } catch (err) {
    return buildActivityFeed({
      now,
      dbFile,
      limit: limitApplied,
      change: changeId,
      since: sinceMs,
      sources,
      scope: scopeInfo,
      error: { reason: "tide_db_unreadable", detail: shortError(err) },
    });
  } finally {
    try { opened.close(); } catch { /* read-only */ }
  }
}
