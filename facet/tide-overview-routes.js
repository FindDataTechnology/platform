// ── Tide progress read face (user 2026-12-10: "tide 的看板看不到进度") ─────
//
// The local board's fleet routes read DATA_ROOT/fleets.db, but every tide wave
// and task lands in the TIDE ledger (~/.facet/tide.db) — two different files,
// so the board showed nothing. This module serves a STRICTLY read-only
// projection of the tide ledger so `facet dashboard` can show wave progress.
//
// Local mode only (mounted next to registerBoardRoutes): the tide ledger is
// this machine's operator data, never a hosted surface.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import path from "node:path";

// Human-board read faces (openspec: add-human-tide-board 1.1). The projections
// live in tide-human-board.js (pure + thin adapters); this module keeps the
// CORS/auth seams so the three faces cannot drift from the two existing ones.
import { readAttentionQueue, readActivityFeed, buildStoryPanorama, postureFromIdentity, readBoardScope, scopeBoardStories, scopeDescriptor } from "./tide-human-board.js";
// PG-first read handle (TIDE_PG_* → shared Postgres, otherwise SQLite readonly).
import { openTideReadDb, tideReadTarget } from "./tide-read-db.js";
// D2: the story verdict has ONE implementation. The route re-exports what
// buildBoard judged; it never recomputes verdicts from the ledger.
import { buildBoard } from "../scripts/tide-blueprint.mjs";
// Role-preference plane (user 2026-12-13:「tide 的系统配置其实就是 pack 的配置，
// 也应该能让人看到和管理」): the same writable face the dispatcher reads.
import { readRolePrefs, applyRolePrefUpdate } from "./role-prefs.js";
// Pool policy plane (tide-task-pool 1.4): the same config the pool builder hot-reads.
import { readPoolPolicy, applyPoolPolicyUpdate } from "../packages/facet-runtime/src/index.js";
import { listManagedMappings } from "../lib/verify-evidence-mapping.js";
import { reportRetro } from "../scripts/tide-retro.mjs";
import { readEvalV2Report } from "../packages/facet-runtime/src/index.js";
import { createBenchObsClientFromEnv } from "../lib/bench-obs-client.js";
import { explainDefinition } from "../lib/bench-obs-definition-trace.js";
import { readSwitchState, readMetricGroup, mergeEvalV2MetricGroup, EVAL_V2_READ_DEFINITIONS } from "../lib/bench-obs-read-switch.js";
import {
  buildCustomerView,
  validateCustomerView,
  validateVerifyEvidenceBundle,
  verifyBundleIntegrity,
  verifyEvidenceProvenance,
} from "../packages/facet-runtime/src/index.js";
import {
  compactRuntimeResponse,
  createRuntimeCache,
  createWorkerCollector,
  freshRuntimeResponse,
  RUNTIME_SCHEMA,
  RUNTIME_STALE_MS,
  RUNTIME_TTL_MS,
} from "./tide-runtime.js";

const require = createRequire(import.meta.url);

const WAVE_LIMIT = 50;

// ── stories TTL cache (add-human-tide-board 2.2 / review BLOCK 2) ───────────
// buildBoard re-reads every blueprint + per-story ledger verdict: measured
// 6.5–22s per call, blocking the whole facet event loop (the attention first
// screen hung 22s behind a stories request). design.md:79 fixes the remedy: an
// in-memory TTL cache whose `sampledAt` is the CACHE time — a hit must never
// be stamped as if it had just been read live.
export const STORIES_TTL_MS = 30_000;

export function createStoriesCache({ ttlMs = STORIES_TTL_MS, now = Date.now } = {}) {
  let entry = null; // { key, at, board }
  let pending = null; // { key, promise } — concurrent misses share ONE build
  const cache = {
    get(key) {
      return entry && entry.key === key && now() - entry.at < ttlMs ? entry : null;
    },
    /**
     * Returns { at, board, cached } — `at` is the CACHE time (the moment the
     * board was built), never the request time. A build in flight is joined,
     * not duplicated: one 20s build, one event-loop block, not two.
     */
    async load(key, build) {
      const hit = cache.get(key);
      if (hit) return { ...hit, cached: true };
      if (pending?.key === key) return { ...(await pending.promise), cached: false };
      const at = now();
      const promise = build().then((board) => (entry = { key, at, board }));
      pending = { key, promise };
      try {
        return { ...(await promise), cached: false };
      } finally {
        if (pending?.promise === promise) pending = null;
      }
    },
  };
  return cache;
}

export function tideDbPath({ env = process.env } = {}) {
  return env.TIDE_DB || path.join(homedir(), ".facet", "tide.db");
}

/**
 * Same-origin discovery payload (tide-portable-onboarding 3.3). Pure.
 *
 * The SPA fetches /api/config once at boot, and `boardUrlOf` treats an empty
 * `tideBoardUrl` as "not connected". A local `facet dashboard` serves BOTH the
 * SPA and /api/tide/* from this one process, so the honest answer is this
 * service's own base — that is what lets the board read the machine's own
 * ledger with zero configuration.
 *
 * Precedence: an explicitly configured deployment base (PAAS_BASE_URL) wins;
 * otherwise loopback plus the port the socket ACTUALLY holds. `PORT=0` binds an
 * ephemeral port, so the configured value would be a lie (the listening log
 * carries the same warning).
 */
export function tideConfigPayload({ publicBase = "", port = null, env = process.env } = {}) {
  // Blank is "not configured", not a value: `??` alone would short-circuit on
  // the "" default and silently drop PAAS_BASE_URL.
  const explicit = String(publicBase ?? "").trim() || String(env.PAAS_BASE_URL ?? "").trim();
  const actual = port ?? Number(env.PORT || 8080);
  return {
    tideBoardUrl: (explicit || `http://127.0.0.1:${actual}`).replace(/\/+$/, ""),
    // Same capability bit the gateway exposes (gateway/index.js), same gate:
    // the device-pairing doors (/api/app/*, /api/mp/bindcode) answer 503 while
    // MP_TOKEN_SECRET is unset, so the phone pairing probe must read false
    // until it is configured (the App treats false as "older server").
    capabilities: { devicePairing: Boolean(String(env.MP_TOKEN_SECRET ?? "").trim()) },
  };
}

/**
 * GET /api/config — read-only, unauthenticated, same-origin discovery.
 *
 * Deliberately NOT behind resolveUser: it carries no operator data (only the
 * base of the process that answered), and the SPA reads it before any identity
 * exists. Same posture as the gateway's anonymous /api/config.
 *
 * Never 5xx: a failed config read degrades the whole SPA to defaults
 * (app-config-store), so even a broken port getter answers with the configured
 * PORT instead of an error status.
 */
export function registerTideConfigRoute(app, { publicBase = "", getPort = null } = {}) {
  app.get("/api/config", (_req, res) => {
    let payload;
    try {
      const port = typeof getPort === "function" ? getPort() : null;
      payload = tideConfigPayload({ publicBase, port });
    } catch {
      payload = tideConfigPayload({ publicBase });
    }
    res.setHeader("Cache-Control", "no-store");
    res.json(payload);
  });
}

/** Project the ledger rows into the overview the panel renders. Pure. */
export function buildTideOverview({ waves = [], tasks = [], now = Date.now(), dbFile = null, empty = null } = {}) {
  const byWave = new Map();
  for (const t of tasks) {
    if (!byWave.has(t.wave_id)) byWave.set(t.wave_id, []);
    byWave.get(t.wave_id).push(t);
  }
  const rows = waves.map((w) => {
    const ts = byWave.get(w.wave_id) ?? [];
    const counts = {};
    for (const t of ts) counts[t.status] = (counts[t.status] ?? 0) + 1;
    return {
      waveId: w.wave_id,
      fleetId: w.fleet_id ?? null,
      status: w.status,
      startedAt: w.started_at ?? null,
      closedAt: w.closed_at ?? null,
      ageMs: w.started_at ? now - w.started_at : null,
      tasks: ts.map((t) => ({
        taskId: t.task_id,
        changeId: t.change_id ?? null,
        status: t.status,
        gateVerdict: gateVerdictOf(t.evidence_ref),
        updatedAt: t.updated_at ?? null,
      })),
      counts,
    };
  });
  return { ok: true, db: dbFile, sampledAt: now, waves: rows, empty };
}

function gateVerdictOf(evidenceRef) {
  const gate = gateOf(evidenceRef);
  return gate?.verdict ?? null;
}

/**
 * Gate verdict + missing checks off one evidence_ref. Pure; a malformed or
 * absent evidence object is an honest null, never a guessed "pass".
 */
function gateOf(evidenceRef) {
  if (!evidenceRef) return null;
  try {
    const e = JSON.parse(evidenceRef);
    if (!e || typeof e !== "object") return null;
    return { verdict: e.gateVerdict ?? e.verdict ?? null, missing: Array.isArray(e.missing) ? e.missing : [] };
  } catch {
    return null;
  }
}

/**
 * Project task_ledger rows into the global task view (facet-board-hardening
 * D2). Pure over injected rows: change=/status= filters are applied by the
 * caller (the DB layer already narrows), and `sources` names the tables this
 * projection reads so a consumer can never mistake it for a live feed.
 */
export const TIDE_TASKS_MAX_LIMIT = 200;
const TIDE_TASKS_EVIDENCE_CHUNK = 400;

/**
 * Parse the /api/tide/tasks query (round 22). Bad input is an explicit error,
 * never a silent fallback to "all rows": that fallback is what let one phone
 * request pull 2330 rows / 516KB and spend 12–44s in the evidence lookup.
 *
 * `offset` is only meaningful with `limit` (SQLite cannot OFFSET without
 * LIMIT), so an offset without a limit is rejected instead of half-honoured.
 */
export function parseTideTasksQuery(query = {}) {
  const str = (v) => (v === undefined || v === null ? "" : String(v).trim());
  const out = { change: str(query.change) || null, status: str(query.status) || null, limit: null, offset: 0, sort: "updatedAt", dir: "desc", error: null };
  const lim = str(query.limit);
  if (lim !== "") {
    if (!/^\d+$/.test(lim)) return { ...out, error: { reason: "invalid_limit", detail: `limit 必须是 1..${TIDE_TASKS_MAX_LIMIT} 的整数` } };
    const n = Number.parseInt(lim, 10);
    if (n < 1 || n > TIDE_TASKS_MAX_LIMIT) {
      return { ...out, error: { reason: "invalid_limit", detail: `limit 必须在 1..${TIDE_TASKS_MAX_LIMIT} 之间（拿到 ${n}）` } };
    }
    out.limit = n;
  }
  const off = str(query.offset);
  if (off !== "") {
    if (out.limit === null) return { ...out, error: { reason: "invalid_offset", detail: "offset 需要和 limit 一起用" } };
    if (!/^\d+$/.test(off)) return { ...out, error: { reason: "invalid_offset", detail: "offset 必须是非负整数" } };
    out.offset = Number.parseInt(off, 10);
  }
  const sort = str(query.sort);
  if (sort !== "") {
    if (sort !== "updatedAt" && sort !== "taskId") return { ...out, error: { reason: "invalid_sort", detail: "sort 只能是 updatedAt 或 taskId" } };
    out.sort = sort;
  }
  const dir = str(query.dir).toLowerCase();
  if (dir !== "") {
    if (dir !== "asc" && dir !== "desc") return { ...out, error: { reason: "invalid_dir", detail: "dir 只能是 asc 或 desc" } };
    out.dir = dir;
  }
  return out;
}

/**
 * ORDER BY for a parsed query. Lives next to parseTideTasksQuery so the page's
 * sort buttons and the server's page cut cannot disagree; rows without a usable
 * timestamp always sort last (same rule as the kernel's sortTideBoardRows).
 */
export function tideTasksOrderBy(sort = "updatedAt", dir = "desc") {
  const d = dir === "asc" ? "ASC" : "DESC";
  if (sort === "taskId") return `task_id ${d}, updated_at DESC`;
  return `updated_at ${d} NULLS LAST, task_id ASC`;
}

export function buildTideTasks({ tasks = [], now = Date.now(), dbFile = null, db = null, total = null, limit = null, offset = 0 } = {}) {
  // Latest browser evidence per task, harvested from its most-recent task.gate
  // event's checks[].evidence.browser.artifacts. This is what lets the dashboard
  // show the 验证岗's screenshots next to the task — organised storage becomes a
  // visible read face. Absent/old gates simply carry no evidence (never a fake).
  //
  // Round 22: one query per CHUNK of tasks (task_id IN (…) ORDER BY id DESC,
  // first row per task = its latest gate) instead of one query per task. The
  // per-task loop was an N+1 over the synchronous PG bridge: 2330 tasks meant
  // 2330 round trips, measured 12–44s on the real ledger. Same rows, same
  // "latest gate wins" rule, same best-effort empty on an unreadable ledger.
  const evidenceByTask = (() => {
    if (!db) return {};
    const out = {};
    const ids = [...new Set(tasks.map((t) => t?.task_id).filter((id) => typeof id === "string" && id !== ""))];
    if (ids.length === 0) return out;
    try {
      for (let i = 0; i < ids.length; i += TIDE_TASKS_EVIDENCE_CHUNK) {
        const slice = ids.slice(i, i + TIDE_TASKS_EVIDENCE_CHUNK);
        const ph = slice.map(() => "?").join(", ");
        const events = db
          .prepare(`SELECT task_id, detail FROM task_events WHERE kind = 'task.gate' AND task_id IN (${ph}) ORDER BY id DESC`)
          .all(...slice);
        const seen = new Set();
        for (const ev of events) {
          if (seen.has(ev.task_id)) continue; // first row for a task is its latest gate
          seen.add(ev.task_id);
          if (!ev?.detail) continue;
          let d;
          try { d = JSON.parse(ev.detail); } catch { continue; }
          const shots = [];
          for (const c of Array.isArray(d?.checks) ? d.checks : []) {
            // acceptance check evidence is { items: [{id, status, evidence:{browser:{artifacts}}}] };
            // other checks may carry artifacts directly under evidence.browser.
            const direct = c?.evidence?.browser?.artifacts;
            if (Array.isArray(direct)) for (const a of direct) shots.push({ check: c.id, ...a });
            for (const it of Array.isArray(c?.evidence?.items) ? c.evidence.items : []) {
              const arts = it?.evidence?.browser?.artifacts;
              if (Array.isArray(arts)) for (const a of arts) shots.push({ check: c.id, assertion: it.id ?? null, ...a });
            }
          }
          if (shots.length) out[ev.task_id] = shots;
        }
      }
    } catch { /* best-effort: no evidence on an unreadable ledger */ }
    return out;
  })();
  const rows = tasks.map((t) => {
    const gate = gateOf(t.evidence_ref);
    return {
      taskId: t.task_id,
      waveId: t.wave_id,
      changeId: t.change_id ?? null,
      status: t.status,
      gateVerdict: gate?.verdict ?? null,
      gateMissing: gate?.missing ?? [],
      evidence: evidenceByTask[t.task_id] ?? [],
      updatedAt: t.updated_at ?? null,
    };
  });
  // Paging metadata: `count` stays the number of rows in THIS response (what a
  // caller reads as a list length); `total` is how many match the filter.
  const loaded = rows.length;
  const totalCount = Number.isFinite(total) && total !== null ? Math.max(Number(total), loaded) : loaded;
  const off = Number.isFinite(offset) && offset > 0 ? Number(offset) : 0;
  return {
    ok: true,
    db: dbFile,
    sampledAt: now,
    sources: ["task_ledger", "task_events"],
    count: loaded,
    total: totalCount,
    limit: Number.isFinite(limit) && limit > 0 ? Number(limit) : null,
    offset: off,
    hasMore: off + loaded < totalCount,
    tasks: rows,
  };
}

const OBS_DAY_MS = 86_400_000;
const OBS_SH_OFFSET_MS = 8 * 3600_000;

/** Window for the unified observation read face: complete natural days only. */
export function observationRange(days = 7, now = Date.now()) {
  const n = Math.max(1, Math.min(30, Number.parseInt(String(days ?? "7"), 10) || 7));
  const shToday = new Date(Number(now) + OBS_SH_OFFSET_MS).toISOString().slice(0, 10);
  const shift = (dateStr, delta) => new Date(Date.parse(`${dateStr}T00:00:00Z`) + delta * OBS_DAY_MS).toISOString().slice(0, 10);
  const to = shift(shToday, -1);
  const from = shift(to, -(n - 1));
  return { days: n, from, to };
}

/**
 * Pure projection of the kernel `/api/v1/obs/*` payloads for the dashboard.
 *
 * Story `us-bench-obs-ontology-metric-defs`: every snapshot travels with its
 * published MetricDefinition caliber — exclusions, denominator composition,
 * null policy, owner and definition_version — so a number can always be
 * explained without a second local formula. A snapshot whose definition is
 * missing from the published catalog, lacks caliber fields, or disagrees on
 * definition_version / catalog_digest is never treated as complete:
 * `ok=false` with named gaps (fail-closed, per-definition gaps deduplicated).
 */
export function summarizeObservation({ snapshots = [], definitions = [], catalogDigest = null, state, range, now = Date.now() }) {
  const gaps = [];
  const seenGaps = new Set();
  const addGap = (gap) => {
    const key = `${gap.code}|${gap.definition_id ?? ""}|${gap.snapshot_id ?? ""}`;
    if (seenGaps.has(key)) return;
    seenGaps.add(key);
    gaps.push(gap);
  };
  const explainedById = new Map();
  const projectedDefinitions = definitions.map((d) => {
    const explained = explainDefinition(d, { catalogDigest });
    const id = explained.definition?.id ?? (typeof d?.id === "string" ? d.id : null);
    if (id) explainedById.set(id, explained);
    return {
      id,
      title: explained.definition?.title ?? id,
      unit: explained.definition?.unit ?? null,
      version: explained.definition?.version ?? d?.version ?? d?.definition_version ?? null,
      definition_version: explained.definition?.version ?? d?.definition_version ?? null,
      status: explained.definition?.status ?? d?.status ?? null,
      kind: explained.definition?.kind ?? d?.kind ?? null,
      owner: explained.definition?.owner ?? null,
      catalog_digest: explained.definition?.catalog_digest ?? catalogDigest ?? null,
      explainable: explained.explainable,
      population: explained.caliber?.population ?? null,
      numerator: explained.caliber?.numerator ?? null,
      denominator: explained.caliber?.denominator ?? null,
      exclusions: explained.caliber?.exclusions ?? [],
      null_policy: explained.caliber?.null_policy ?? null,
      dimensions: explained.caliber?.dimensions ?? [],
      aliases: explained.caliber?.aliases ?? [],
      caliber_gaps: explained.gaps,
    };
  });
  const byBucket = new Map();
  for (const s of snapshots) {
    if (!s || typeof s !== "object" || !s.bucket) continue;
    let row = byBucket.get(s.bucket);
    if (!row) {
      row = { bucket: s.bucket, values: {}, quality: {}, definition_versions: {}, catalog_digests: {} };
      byBucket.set(s.bucket, row);
    }
    row.values[s.definition_id] = s.value;
    row.quality[s.definition_id] = s.quality?.status ?? null;
    row.definition_versions[s.definition_id] = s.definition_version ?? null;
    row.catalog_digests[s.definition_id] = s.catalog_digest ?? null;
    const explained = explainedById.get(s.definition_id);
    if (!explained) {
      addGap({
        code: "definition_not_published",
        definition_id: s.definition_id ?? null,
        snapshot_id: s.snapshot_id ?? null,
        detail: `snapshot ${s.snapshot_id ?? "?"} references ${s.definition_id ?? "?"} which is not in the published catalog`,
      });
      continue;
    }
    if (!explained.explainable) {
      addGap({
        code: "definition_caliber_incomplete",
        definition_id: s.definition_id ?? null,
        snapshot_id: s.snapshot_id ?? null,
        detail: `definition ${s.definition_id} misses caliber fields: ${explained.gaps.map((gap) => gap.field ?? gap.code).join(",")}`,
      });
    }
    const publishedVersion = explained.definition?.version ?? null;
    const snapshotVersion = Number.isInteger(s.definition_version) ? s.definition_version : null;
    if (publishedVersion !== null && snapshotVersion !== null && publishedVersion !== snapshotVersion) {
      addGap({
        code: "definition_version_mismatch",
        definition_id: s.definition_id ?? null,
        snapshot_id: s.snapshot_id ?? null,
        detail: `snapshot definition_version=${snapshotVersion} but published definition version=${publishedVersion}`,
      });
    }
    const expectedDigest = explained.definition?.catalog_digest ?? catalogDigest ?? null;
    if (expectedDigest && typeof s.catalog_digest === "string" && s.catalog_digest && s.catalog_digest !== expectedDigest) {
      addGap({
        code: "catalog_digest_mismatch",
        definition_id: s.definition_id ?? null,
        snapshot_id: s.snapshot_id ?? null,
        detail: `snapshot catalog_digest=${s.catalog_digest} but published catalog release digest=${expectedDigest}`,
      });
    }
  }
  const days = [...byBucket.values()].sort((a, b) => String(a.bucket).localeCompare(String(b.bucket)));
  const digests = [...new Set(snapshots.map((s) => s.catalog_digest).filter(Boolean))];
  const ok = gaps.length === 0;
  return {
    ok,
    available: true,
    caliber_complete: ok,
    gaps,
    schema: "tide-observation-read/v1",
    group: state?.group ?? "tide_eval_v2",
    backend: "bench_obs",
    switch: state ?? null,
    range,
    catalog_digests: digests,
    definitions: projectedDefinitions,
    days,
    snapshot_count: snapshots.length,
    fetched_at: new Date(Number(now)).toISOString(),
  };
}

export function registerTideOverviewRoutes(app, {
  resolveUser,
  dbFile = null,
  posture = null,
  // Test seam only: production always gets the one verdict source (D2).
  buildBoardFn = buildBoard,
  // Test seam only: the stories TTL window (see createStoriesCache).
  storiesTtlMs = STORIES_TTL_MS,
  // tide-board-per-operator 1.1: hosted callers see only their own fleets.
  // Production index.js injects its fleetDb handle (PG-backed); the SQLite
  // fleetDbFile seam is retained only for isolated route tests.
  adminGroups = [],
  fleetDb = null,
  fleetDbFile = null,
  listFleetsFn = null,
  // Test seam only: inject a fake runtime snapshot cache; production builds
  // the worker-backed cache below.
  runtimeCache = null,
  // Test seam only: inject a fake bench observation client.
  benchObsClient = null,
  // Workspace that owns openspec/changes/*/notes/verify-evidence-map.json.
  // Defaults to TIDE_WORKSPACE / FACET_WORKSPACE, then the process cwd (a local
  // `facet dashboard` normally starts from the Tide checkout).
  mappingWorkspace = null,
} = {}) {
  if (typeof resolveUser !== "function") throw new TypeError("registerTideOverviewRoutes requires resolveUser(req)");
  const file = dbFile || tideDbPath();
  const storiesCache = createStoriesCache({ ttlMs: storiesTtlMs });
  const obsClient = benchObsClient || createBenchObsClientFromEnv(process.env);
  // 一个只读聚合快照（GET /api/tide/runtime）服务看板、助手与巡检；采集在
  // worker_threads 里跑 ps/psql/tail，主事件循环只读缓存，不再同步阻塞。
  const sharedRuntimeCache = runtimeCache ?? createRuntimeCache({
    collect: createWorkerCollector(),
    ttlMs: Number(process.env.TIDE_RUNTIME_TTL_MS || RUNTIME_TTL_MS) || RUNTIME_TTL_MS,
    staleMs: Number(process.env.TIDE_RUNTIME_STALE_MS || RUNTIME_STALE_MS) || RUNTIME_STALE_MS,
  });

  // Cross-origin read (tide-board-runtime-config): the dashboard may load from
  // a different origin than the broker. These routes are read-only and
  // authenticated, so an open CORS read is safe; credentials are NOT allowed.
  const corsRead = (res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "content-type, authorization, x-facet-token, x-facet-user");
    res.setHeader("Access-Control-Allow-Credentials", "false");
  };
  app.options("/api/tide/tasks", (_req, res) => { corsRead(res); res.sendStatus(204); });
  app.options("/api/tide/overview", (_req, res) => { corsRead(res); res.sendStatus(204); });
  for (const route of ["/api/tide/attention", "/api/tide/stories", "/api/tide/activity", "/api/tide/runtime", "/api/tide/observation"]) {
    app.options(route, (_req, res) => { corsRead(res); res.sendStatus(204); });
  }

  app.get("/api/tide/overview", (req, res) => {
    corsRead(res);
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return;
    }
    let opened = null;
    const overviewTarget = tideReadTarget(file);
    // SQLite: "No ledger yet" is a legitimate state, distinct from unreadable.
    // PG: the local file need not exist — the shared ledger is the source.
    if (overviewTarget.backend === "sqlite" && !existsSync(file)) {
      res.json(buildTideOverview({ dbFile: file, empty: { reason: "tide_db_missing", path: file } }));
      return;
    }
    try {
      opened = openTideReadDb(file);
      const db = opened.db;
      const waves = db.prepare("SELECT wave_id, fleet_id, status, capacity, started_at, closed_at FROM wave_ledger ORDER BY started_at DESC LIMIT ?").all(WAVE_LIMIT);
      const tasks = db.prepare("SELECT task_id, wave_id, change_id, status, evidence_ref, updated_at FROM task_ledger").all();
      res.json(buildTideOverview({ waves, tasks, dbFile: file }));
    } catch (err) {
      // Loud while this face is new: a silent empty panel reads as "no waves".
      console.error("[tide-overview] read failed:", err?.message ?? err);
      res.json(buildTideOverview({ dbFile: file, empty: { reason: "tide_db_unreadable", detail: String(err?.message ?? err).slice(0, 200) } }));
    } finally {
      opened?.close();
    }
  });

  // ── GET /api/tide/tasks ────────────────────────────────────────────────────
  // Global task view (facet-board-hardening D2): change=/status= filtering over
  // task_ledger, complementing the wave-level overview. STRICTLY read-only —
  // the same authentication and the same honest-empty states as the overview.
  app.get("/api/tide/tasks", (req, res) => {
    corsRead(res);
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return;
    }
    let opened = null;
    const tasksTarget = tideReadTarget(file);
    if (tasksTarget.backend === "sqlite" && !existsSync(file)) {
      res.json(buildTideTasks({ dbFile: file, tasks: [], count: 0 }));
      return;
    }
    try {
      const q = parseTideTasksQuery(req.query);
      if (q.error) {
        res.status(400).json({ ok: false, error: q.error });
        return;
      }
      opened = openTideReadDb(file);
      const db = opened.db;
      const where = [];
      const params = [];
      if (q.change) { where.push("change_id = ?"); params.push(q.change); }
      if (q.status) { where.push("status = ?"); params.push(q.status); }
      const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
      // total = how many match the filter, so a page knows whether there is
      // more without fetching the rest. One COUNT() is cheap next to the
      // evidence lookup this route used to pay per row.
      const totalRow = db.prepare(`SELECT COUNT(*) AS n FROM task_ledger ${whereSql}`).get(...params);
      const total = Number(totalRow?.n ?? 0);
      let sql = `SELECT task_id, wave_id, change_id, status, evidence_ref, updated_at
                   FROM task_ledger ${whereSql}
                   ORDER BY ${tideTasksOrderBy(q.sort, q.dir)}`;
      const qparams = [...params];
      if (q.limit !== null) { sql += " LIMIT ? OFFSET ?"; qparams.push(q.limit, q.offset); }
      const tasks = db.prepare(sql).all(...qparams);
      res.json(buildTideTasks({ tasks, dbFile: file, db, total, limit: q.limit, offset: q.offset }));
    } catch (err) {
      console.error("[tide-tasks] read failed:", err?.message ?? err);
      res.json(buildTideTasks({ dbFile: file, tasks: [], count: 0 }));
    } finally {
      opened?.close();
    }
  });

  // ── the human board's three read faces (add-human-tide-board 1.1) ──────────
  //
  // 我现在该关心什么 / 产品做到哪了 / 系统最近在干什么. Same CORS + resolveUser
  // seams as the two faces above; the honest states differ on purpose: a missing
  // ledger is 200 + `empty.reason`, an unreadable one is 503 + `error.reason`
  // with NO counts (a zero must never stand in for "I could not read it").
  const authFail = (req, res) => {
    corsRead(res);
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return null;
    }
    return user;
  };

  // A hosted identity's ledger scope. An explicit fleet/change that is not the
  // caller's is a 403 + reason — never a 200 empty set (silence would hide a
  // cross-tenant probe). Local mode cannot fail this check.
  const scopedRead = (req, res) => {
    const user = authFail(req, res);
    if (!user) return null;
    const postureNow = posture ?? postureFromIdentity(user);
    const scope = readBoardScope({
      dbFile: file,
      user,
      posture: postureNow,
      adminGroups,
      query: req.query,
      fleetDb,
      fleetDbFile,
      listFleetsFn,
    });
    if (scope.denial) {
      res.status(403).json({ ok: false, error: { reason: scope.denial.reason, ...(scope.denial.fleetId ? { fleetId: scope.denial.fleetId } : { changeId: scope.denial.changeId }) } });
      return null;
    }
    return { postureNow, scope };
  };

  app.get("/api/tide/attention", (req, res) => {
    const read = scopedRead(req, res);
    if (!read) return;
    // An injected posture wins; otherwise derive it from the identity this route
    // already resolved (index.js mounts without one — see postureFromIdentity).
    const payload = readAttentionQueue({
      dbFile: file,
      posture: read.postureNow,
      now: Date.now(),
      scope: read.scope,
    });
    res.setHeader("Cache-Control", "no-store");
    res.status(payload.ok ? 200 : 503).json(payload);
  });

  app.get("/api/tide/activity", (req, res) => {
    const read = scopedRead(req, res);
    if (!read) return;
    const payload = readActivityFeed({
      dbFile: file,
      now: Date.now(),
      limit: typeof req.query?.limit === "string" ? req.query.limit : null,
      change: typeof req.query?.change === "string" ? req.query.change : null,
      since: typeof req.query?.since === "string" ? req.query.since : null,
      scope: read.scope,
    });
    res.setHeader("Cache-Control", "no-store");
    res.status(payload.ok ? 200 : 503).json(payload);
  });

  app.get("/api/tide/stories", async (req, res) => {
    const read = scopedRead(req, res);
    if (!read) return;
    const product = typeof req.query?.product === "string" ? req.query.product.trim() || null : null;
    try {
      // buildBoard is the ONLY verdict source (D2). A ledger it cannot read is
      // surfaced as `gateSource: "unavailable: …"` + verdictSource.ok=false,
      // never as a silent "everything ready".
      //
      // A MISSING ledger is not opened at all: wave-ledger's reader CREATES the
      // file on first use, and a read face must not write. Zero gates is the
      // honest answer for a machine with no ledger yet. PG mode: the shared
      // ledger is present even when no local sqlite file exists.
      const storiesTarget = tideReadTarget(file);
      const ledgerExists = storiesTarget.backend === "pg" || existsSync(file);
      // The TTL cache is shared by every caller: the owner's change set MUST be
      // part of the key, or B gets A's cached stories for free.
      const scopeKey = read.scope.scoped
        ? [...read.scope.ownedChangeIds].sort().join(",")
        : read.scope.admin ? "*" : "local";
      const key = `${file}\u0000${product ?? ""}\u0000${ledgerExists ? "ledger" : "noledger"}\u0000${scopeKey}`;
      const { at, board, cached } = await storiesCache.load(key, () =>
        buildBoardFn({
          product,
          dbPath: storiesTarget.backend === "sqlite" && ledgerExists ? file : null,
          gates: ledgerExists ? undefined : new Map(),
          now: new Date().toISOString(),
        }),
      );
      // sampledAt is the CACHE time — a hit is honestly older than the request,
      // and the response says so (`cached: true`).
      const payload = {
        ...buildStoryPanorama({ board: scopeBoardStories(board, read.scope), now: at, root: board?.root ?? null, scope: scopeDescriptor(read.scope) }),
        cached,
      };
      res.setHeader("Cache-Control", "no-store");
      res.status(payload.ok ? 200 : 503).json(payload);
    } catch (err) {
      console.error("[tide-stories] read failed:", err?.message ?? err);
      res.status(503).json(buildStoryPanorama({ now: Date.now(), error: { reason: "build_board_failed", detail: String(err?.message ?? err).slice(0, 200) } }));
    }
  });

  // ── 验证证据文件面（2026-12-13）：证据落盘了但没有人把文件发出去 ─────────
  //
  // The goal: 验证岗的截图/视频要组织化存储、并且能在看板上看到。The WRITE side
  // already exists (facet/browser-domain/evidence-store.js persists under
  // FACET_EVIDENCE_DIR/<owner>/<runId>/step-N.png + manifest.json), and
  // /api/tide/tasks carries the artifact ROWS — but nothing served the FILES,
  // so every screenshot reference on the board was a path to nowhere.
  //
  // GET /api/tide/evidence?path=<rel> serves one file from the evidence root,
  // strictly: the path must resolve INSIDE the root (no .. escape), and only
  // the extensions the store writes (png/jpg/webp/gif/mp4/webm/json). Unauthenticated
  // like every other tide read face (same authFail seam).
  const evidenceRoot = (() => {
    try {
      const { defaultEvidenceRoot } = require("./browser-domain/evidence-store.js");
      return defaultEvidenceRoot();
    } catch {
      return process.env.FACET_EVIDENCE_DIR || null;
    }
  })();
  app.get("/api/tide/evidence", (req, res) => {
    const user = authFail(req, res);
    if (!user) return;
    if (!evidenceRoot) {
      res.status(503).json({ ok: false, error: { reason: "evidence_root_unset" } });
      return;
    }
    const rel = typeof req.query?.path === "string" ? req.query.path : "";
    if (!rel) {
      res.status(400).json({ ok: false, error: { reason: "path_required" } });
      return;
    }
    const rootReal = path.resolve(evidenceRoot);
    const abs = path.resolve(rootReal, rel);
    // Containment check on the RESOLVED path: `..` and absolute inputs can
    // never climb out of the root.
    if (abs !== rootReal && !abs.startsWith(rootReal + path.sep)) {
      res.status(400).json({ ok: false, error: { reason: "path_escapes_evidence_root" } });
      return;
    }
    const ext = path.extname(abs).toLowerCase();
    const MIME = {
      ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
      ".webp": "image/webp", ".gif": "image/gif", ".mp4": "video/mp4",
      ".webm": "video/webm",
      ".json": "application/json", ".txt": "text/plain; charset=utf-8",
      ".log": "text/plain; charset=utf-8", ".md": "text/plain; charset=utf-8",
    };
    if (!MIME[ext]) {
      res.status(415).json({ ok: false, error: { reason: `extension_not_served: ${ext || "(none)"}` } });
      return;
    }
    if (!existsSync(abs)) {
      res.status(404).json({ ok: false, error: { reason: "evidence_missing", path: rel } });
      return;
    }
    res.setHeader("Content-Type", MIME[ext]);
    res.setHeader("Cache-Control", "private, max-age=300");
    res.sendFile(abs);
  });

  // Verify Evidence Bundle 客户视图的统一加载器：detail 路由与列表路由共用同一条
  // fail-closed 路径（结构校验 → artifact 重哈希 → customerView 安全扫描），
  // 列表绝不会把内部 manifest 或未脱敏字段漏出去。
  // Integrity verification re-hashes every screenshot/video in a bundle. Cache
  // successful loads keyed by the bundle manifest + directory metadata fingerprint
  // so dashboard polling does not re-read hundreds of MB per request, while any
  // added/removed/edited artifact invalidates the entry immediately (fail-closed).
  const customerBundleCache = new Map();
  const bundleDirFingerprint = (dir) => {
    const parts = [];
    const walk = (d, rel, depth) => {
      if (depth > 6 || parts.length > 5000) return;
      let entries;
      try {
        entries = readdirSync(d, { withFileTypes: true });
      } catch {
        parts.push(`!${rel}`);
        return;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const ent of entries) {
        if (ent.name === "node_modules" || ent.name.startsWith(".")) continue;
        const child = path.join(d, ent.name);
        const childRel = rel ? `${rel}/${ent.name}` : ent.name;
        try {
          const st = statSync(child);
          if (ent.isDirectory()) {
            parts.push(`d:${childRel}:${st.mtimeMs}`);
            walk(child, childRel, depth + 1);
          } else if (ent.isFile()) {
            parts.push(`f:${childRel}:${st.size}:${st.mtimeMs}:${st.ctimeMs}:${st.ino}`);
          }
        } catch {
          parts.push(`?:${childRel}`);
        }
      }
    };
    walk(dir, "", 0);
    return parts.join("|");
  };

  const loadCustomerBundle = (abs, rootReal) => {
    if (path.extname(abs).toLowerCase() !== ".json") {
      return { status: 415, error: { reason: "bundle_manifest_must_be_json" } };
    }
    if (!existsSync(abs)) {
      return { status: 404, error: { reason: "evidence_missing", path: path.relative(rootReal, abs).split(path.sep).join("/") } };
    }
    let bundle;
    try {
      bundle = JSON.parse(readFileSync(abs, "utf8"));
    } catch (err) {
      return {
        status: 422,
        error: { reason: "invalid_verify_evidence_bundle", details: [`not valid JSON: ${String(err?.message ?? err).slice(0, 200)}`] },
      };
    }
    const structural = validateVerifyEvidenceBundle(bundle);
    if (!structural.ok) {
      return { status: 422, error: { reason: "invalid_verify_evidence_bundle", details: structural.errors.slice(0, 20) } };
    }
    const bundleDir = path.dirname(abs);
    const manifestStat = statSync(abs);
    const fingerprint = `${manifestStat.size}:${manifestStat.mtimeMs}:${manifestStat.ctimeMs}:${manifestStat.ino}|${bundleDirFingerprint(bundleDir)}`;
    const cached = customerBundleCache.get(abs);
    if (cached && cached.fingerprint === fingerprint) {
      return cached.result;
    }
    const integrity = verifyBundleIntegrity({ bundle, rootDir: bundleDir });
    if (!integrity.ok) {
      customerBundleCache.delete(abs);
      return { status: 409, error: { reason: "artifact_integrity_failed", details: integrity.errors.slice(0, 20) } };
    }
    const provenance = verifyEvidenceProvenance({ bundle, bundleAbs: abs });
    if (!provenance.ok) {
      customerBundleCache.delete(abs);
      return { status: 409, error: { reason: "evidence_provenance_failed", details: provenance.errors.slice(0, 20) } };
    }
    if (bundle.customerView?.visible !== true) {
      customerBundleCache.delete(abs);
      return { status: 404, error: { reason: "customer_view_unavailable" } };
    }
    const bundleDirRel = path.relative(rootReal, bundleDir).split(path.sep).join("/");
    const artifactUrl = (artifactPath) =>
      `/api/tide/evidence?path=${encodeURIComponent(bundleDirRel ? `${bundleDirRel}/${artifactPath}` : artifactPath)}`;
    const customerView = buildCustomerView(bundle, { artifactUrl });
    const safe = validateCustomerView(customerView);
    if (!safe.ok) {
      customerBundleCache.delete(abs);
      return { status: 409, error: { reason: "customer_view_unsafe", details: safe.errors.slice(0, 20) } };
    }
    const customerArtifacts = customerView.scenarios.reduce((n, sc) => n + sc.artifacts.length, 0);
    const result = {
      status: 200,
      bundle: {
        bundleId: bundle.bundleId,
        changeId: bundle.changeId,
        title: bundle.title,
        commit: bundle.commit,
        verdict: bundle.verdict,
        executedAt: bundle.executedAt,
        environment: bundle.environment,
        scenarios: customerView.scenarios.length,
        artifacts: customerArtifacts,
      },
      customerView,
      bundleDirRel,
    };
    if (customerBundleCache.size >= 128) {
      const oldest = customerBundleCache.keys().next().value;
      if (oldest !== undefined) customerBundleCache.delete(oldest);
    }
    customerBundleCache.set(abs, { fingerprint, result });
    return result;
  };

  // 看板「客户证据」入口的清单面：只扫描 evidence root 下有界深度内的
  // bundle.json，逐个走 loadCustomerBundle 同一道安全闸；内部/损坏/未脱敏的
  // bundle 不进入列表，只计入 skipped（不返回其路径或原因样本）。
  const findCustomerBundleManifests = (rootAbs, { maxDepth = 4, maxVisited = 2000, maxBundles = 100 } = {}) => {
    const out = [];
    let visited = 0;
    const walk = (dir, depth) => {
      if (depth > maxDepth || visited >= maxVisited || out.length >= maxBundles) return;
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        if (visited >= maxVisited || out.length >= maxBundles) break;
        if (ent.name.startsWith(".") || ent.name === "node_modules") continue;
        const abs = path.join(dir, ent.name);
        visited += 1;
        if (ent.isDirectory()) walk(abs, depth + 1);
        else if (ent.isFile() && ent.name === "bundle.json") out.push(abs);
      }
    };
    walk(rootAbs, 0);
    return out.sort();
  };

  app.get("/api/tide/evidence-bundles", (req, res) => {
    const user = authFail(req, res);
    if (!user) return;
    if (!evidenceRoot) {
      res.status(503).json({ ok: false, error: { reason: "evidence_root_unset" } });
      return;
    }
    const rootReal = path.resolve(evidenceRoot);
    if (!existsSync(rootReal)) {
      res.setHeader("Cache-Control", "no-store");
      res.status(200).json({ ok: true, sampledAt: Date.now(), count: 0, skipped: 0, bundles: [] });
      return;
    }
    const bundles = [];
    let skipped = 0;
    for (const abs of findCustomerBundleManifests(rootReal)) {
      const loaded = loadCustomerBundle(abs, rootReal);
      if (loaded.status !== 200) {
        skipped += 1;
        continue;
      }
      const rel = path.relative(rootReal, abs).split(path.sep).join("/");
      // Customer-facing counts only: internal traces never inflate the card.
      const customerArtifacts = loaded.customerView.scenarios.reduce((n, sc) => n + sc.artifacts.length, 0);
      bundles.push({
        path: rel,
        bundleId: loaded.bundle.bundleId,
        title: loaded.customerView.title,
        summary: loaded.customerView.summary,
        verdict: loaded.bundle.verdict,
        outcomeLabel: loaded.customerView.outcomeLabel,
        executedAt: loaded.bundle.executedAt,
        environment: loaded.bundle.environment?.name ?? null,
        customerVisible: true,
        scenarioCount: loaded.customerView.scenarios.length,
        artifactCount: customerArtifacts,
        highlights: loaded.customerView.highlights,
      });
    }
    bundles.sort((a, b) => String(b.executedAt).localeCompare(String(a.executedAt)) || a.bundleId.localeCompare(b.bundleId));
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json({ ok: true, sampledAt: Date.now(), count: bundles.length, skipped, bundles });
  });

  // ── 受管证据映射读面（2026-12-26）─────────────────────────────────────────
  //
  // The managed mapping file is the human-owned bridge between raw CI
  // materials and the verify-evidence bundle. The board needs to see which
  // changes declare one, whether it is still a DRAFT, whether it resolves into
  // a bundle, and what each rule maps — without handing the browser arbitrary
  // filesystem access. Workspace is fixed by option/env/cwd, never by query.
  const mappingWorkspaceDir = mappingWorkspace || process.env.TIDE_WORKSPACE || process.env.FACET_WORKSPACE || process.cwd();
  app.get("/api/tide/evidence-mappings", (req, res) => {
    const user = authFail(req, res);
    if (!user) return;
    let listed;
    try {
      listed = listManagedMappings(mappingWorkspaceDir);
    } catch (err) {
      const missing = String(err?.code ?? "") === "WORKSPACE_MISSING";
      res.setHeader("Cache-Control", "no-store");
      res.status(missing ? 503 : 500).json({
        ok: false,
        error: { reason: missing ? "workspace_unavailable" : "mapping_list_unreadable", detail: String(err?.message ?? err).slice(0, 200) },
      });
      return;
    }
    const mappings = listed.mappings.map((m) => ({
      pathRel: m.pathRel,
      mappingId: m.mappingId,
      changeId: m.changeId,
      title: m.title,
      verdict: m.verdict,
      valid: m.valid,
      errors: m.errors,
      lifecycle: m.lifecycle,
      customerVisible: m.customerVisible,
      scenarioCount: m.scenarioCount,
      ruleCount: m.ruleCount,
      scenarios: m.scenarios,
      mapped: m.mapped,
      resolution: m.resolution,
      stale: m.stale === true,
      ...(m.staleReason ? { staleReason: m.staleReason } : {}),
      ...(m.bundleRel ? { bundleRel: m.bundleRel } : {}),
    }));
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json({
      ok: true,
      sampledAt: Date.now(),
      workspaceName: path.basename(path.resolve(mappingWorkspaceDir)),
      count: mappings.length,
      mappings,
    });
  });

  // ── Verify Evidence Bundle 客户视图面（2026-12-26）─────────────────────────
  //
  // The verifier's portable evidence package (lib/verify-evidence-bundle.js,
  // schema verify-evidence-bundle/1) keeps an internal manifest (scenarios with
  // real/mock labels, internal traces, commit) and an OPT-IN customer
  // projection. This route is the read face for the projection:
  //
  //   GET /api/tide/evidence-bundle?path=<rel>/bundle.json
  //
  // It never returns the raw manifest. Steps, in order, each failing closed:
  //   1. path must resolve inside the evidence root and name a .json file;
  //   2. manifest must pass validateVerifyEvidenceBundle (422 otherwise);
  //   3. every artifact is re-hashed under the bundle's own directory, so an
  //      altered/missing/path-escaping file is 409, not a broken screenshot;
  //   3b. CI/provenance receipts are re-verified: a CI bundle without
  //      import-receipt.json, or whose bundle.json/snapshots/raw inventory no
  //      longer match, is 409 evidence_provenance_failed;
  //   4. customerView.visible must be true (404 if the verifier kept it
  //      internal);
  //   5. only scenarios in customerView.scenarioIds and artifacts with
  //      visibility="customer" are projected; artifact URLs point back to
  //      /api/tide/evidence?path=… relative to the evidence root;
  //   6. the projection is scanned for emails/tokens (409 customer_view_unsafe)
  //      before a single byte leaves.
  app.get("/api/tide/evidence-bundle", (req, res) => {
    const user = authFail(req, res);
    if (!user) return;
    if (!evidenceRoot) {
      res.status(503).json({ ok: false, error: { reason: "evidence_root_unset" } });
      return;
    }
    const rel = typeof req.query?.path === "string" ? req.query.path : "";
    if (!rel) {
      res.status(400).json({ ok: false, error: { reason: "path_required" } });
      return;
    }
    const rootReal = path.resolve(evidenceRoot);
    const abs = path.resolve(rootReal, rel);
    if (abs !== rootReal && !abs.startsWith(rootReal + path.sep)) {
      res.status(400).json({ ok: false, error: { reason: "path_escapes_evidence_root" } });
      return;
    }
    const loaded = loadCustomerBundle(abs, rootReal);
    if (loaded.status !== 200) {
      res.status(loaded.status).json({ ok: false, error: { ...loaded.error, ...(loaded.error?.reason === "evidence_missing" ? { path: rel } : {}) } });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json({ ok: true, bundle: loaded.bundle, customerView: loaded.customerView });
  });

  // ── 岗位/编制配置：读面 + 写面（user 2026-12-13：「tide 的系统配置其实就是
  // pack（agent teams）的配置，也应该能让人看到和管理」）─────────────────────
  //
  // GET  = 当前每个岗位的 harness/model 偏好 + 可选项（catalog 的 ACP 集合，
  //        每个 harness 带自己的模型列表与 smart 档）。
  // PUT  = 一次改一个岗位；校验与派发器同一判据（跨家族 model 拒收，未装入口
  //        允许保存但回 available:false）。
  // 写面只在 local 模式开放：配置写与「要求返工」同一安全线——托管/非回环
  // 看板必须没有写入口（与 intervention.available 同一 posture 判断）。
  const rolePrefsFile = process.env.FACET_HARNESS_CONFIG || null;
  let availableHarnesses = [];
  try {
    const { availableLocalHarnesses } = require("../server/acp-local-harnesses.js");
    availableHarnesses = availableLocalHarnesses();
  } catch { /* bundle without server tree: availability stays unknown */ }

  app.options("/api/tide/role-prefs", (_req, res) => { corsRead(res); res.sendStatus(204); });
  app.get("/api/tide/role-prefs", (req, res) => {
    const user = authFail(req, res);
    if (!user) return;
    const payload = readRolePrefs({ file: rolePrefsFile, available: availableHarnesses });
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json(payload);
  });
  app.put("/api/tide/role-prefs", (req, res) => {
    // Body parsing: index.js mounts express.json globally; the standalone
    // mount sites (tests) may not — a JSON body we cannot read is a 400, never
    // a silent no-op write.
    if (!req.body || typeof req.body !== "object") {
      res.status(400).json({ ok: false, code: "body_required", error: "PUT 需要 JSON body：{role, harness, model}" });
      return;
    }
    const user = authFail(req, res);
    if (!user) return;
    const postureNow = posture ?? postureFromIdentity(user);
    if (!postureNow.localMode) {
      res.status(403).json({ ok: false, code: "write_face_hosted", error: "岗位配置写面只在 local 模式开放（本机回环、无登录配置）——托管看板只读" });
      return;
    }
    const out = applyRolePrefUpdate({
      role: req.body?.role,
      harness: req.body?.harness ?? null,
      model: req.body?.model ?? null,
      file: rolePrefsFile,
      available: availableHarnesses,
    });
    res.status(out.ok ? 200 : 400).json(out);
  });

  // ── 任务池配置：批化规则 + 槽位策略（tide-task-pool 1.4）─────────────────────
  // GET = 当前 pool-policy（缺文件=内置默认，不 5xx）；PUT = 改一项，写时校验。
  // 与 role-prefs 同一安全线：写面只在 local 模式开放，托管看板只读。
  const poolPolicyFile = process.env.FACET_POOL_POLICY || null;
  app.options("/api/tide/pool-policy", (_req, res) => { corsRead(res); res.sendStatus(204); });
  app.get("/api/tide/pool-policy", (req, res) => {
    if (!authFail(req, res)) return;
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json(readPoolPolicy({ file: poolPolicyFile, env: process.env }));
  });
  app.put("/api/tide/pool-policy", (req, res) => {
    if (!req.body || typeof req.body !== "object") {
      res.status(400).json({ ok: false, code: "body_required", error: "PUT 需要 JSON body：{role, rule} 或 {slots}" });
      return;
    }
    const user = authFail(req, res);
    if (!user) return;
    const postureNow = posture ?? postureFromIdentity(user);
    if (!postureNow.localMode) {
      res.status(403).json({ ok: false, code: "write_face_hosted", error: "任务池配置写面只在 local 模式开放（本机回环、无登录配置）——托管看板只读" });
      return;
    }
    const out = applyPoolPolicyUpdate({
      role: req.body.role ?? null,
      rule: req.body.rule ?? null,
      slots: req.body.slots ?? null,
      file: poolPolicyFile,
      env: process.env,
    });
    res.status(out.ok ? 200 : 400).json(out);
  });

  // ── 会话收尾观测 + 业务迭代指标（openspec: add-tide-retro-observability）───────
  // GET /api/tide/retro?days=7 → {bucket, metrics, previous, compare, closings, markdown}
  // 纯读：tide_retro_snapshots / tide_session_closings 由 tide-retro（每小时 launchd）写入。
  app.options("/api/tide/retro", (_req, res) => { corsRead(res); res.sendStatus(204); });
  app.get("/api/tide/retro", (req, res) => {
    if (!authFail(req, res)) return;
    res.setHeader("Cache-Control", "no-store");
    const days = Math.max(0, Math.min(30, Number.parseInt(String(req.query?.days ?? "7"), 10) || 7));
    let opened = null;
    try {
      opened = openTideReadDb(file);
      const raw = opened.db;
      const dbx = { all: (sql, params = []) => raw.prepare(sql).all(...params) };
      const report = reportRetro(dbx, { days });
      res.json({ ok: true, backend: opened.backend, ...report });
    } catch (err) {
      res.json({ ok: true, empty: { reason: "retro_unreadable", detail: String(err?.message ?? err).slice(0, 200) }, bucket: null, metrics: {}, closings: [], markdown: "" });
    } finally {
      opened?.close();
    }
  });

  // ── Tide 评测 v2（tide-eval/v2：同刻对齐 + gate 拆 CI + 节拍分解 + 单卡成本）──
  // GET /api/tide/eval?days=7 → 读 tide_eval_v2_snapshots（cloud.finddata.tide-eval 小时写）。
  // 口径唯一实现 lib/tide-eval-v2.js；这里只读最近 days 个桶，不重算、不写库。
  //
  // 2026-12-28 切读面（facet-bench-observation-client 1.8/1.9）：开关 tide_eval_v2
  // 默认走 bench_obs → 指标经 readMetricGroup 读统一观测面（只读完整自然日，与
  // /api/tide/observation 同窗口）。
  // 2027-01-01 全字段迁移（facet-bench-observation-readface 2.1）：41 个日字段 +
  // 23 个 tide.batch.* 滚动批指标全部按 EVAL_V2_READ_DEFINITIONS 从 bench_obs 覆盖；
  // 仅非指标字段（slot_target / partial_day / policy_sha）仍取 legacy 快照骨架。
  // bench_obs 不可用 → fail-closed 返回 ok:false / available:false / gaps，不回退
  // 旧公式。回滚：BENCH_OBS_READ_GROUPS=legacy。
  app.options("/api/tide/eval", (_req, res) => { corsRead(res); res.sendStatus(204); });
  app.get("/api/tide/eval", async (req, res) => {
    if (!authFail(req, res)) return;
    res.setHeader("Cache-Control", "no-store");
    const days = Math.max(1, Math.min(31, Number.parseInt(String(req.query?.days ?? "7"), 10) || 7));
    let opened = null;
    try {
      opened = openTideReadDb(file);
      const raw = opened.db;
      const dbx = { all: (sql, params = []) => raw.prepare(sql).all(...params) };
      const state = readSwitchState("tide_eval_v2", process.env);
      if (state.backend !== "bench_obs") {
        const report = readEvalV2Report(dbx, { days });
        res.json({ ...report, backend: opened.backend, switch: state });
        return;
      }
      const range = observationRange(days, Date.now());
      const group = await readMetricGroup({
        group: "tide_eval_v2",
        client: obsClient,
        params: { from: range.from, to: range.to, tenant: process.env.BENCH_OBS_TENANT || "finddata" },
        env: process.env,
        definitions: EVAL_V2_READ_DEFINITIONS,
      });
      if (!group.available) {
        res.status(200).json({
          ok: false,
          available: false,
          schema: "tide-eval/v2",
          backend: "bench_obs",
          switch: group.state,
          range,
          days: [],
          gaps: group.quality?.gaps ?? [{ code: "bench_obs_unavailable", detail: "unified observation read unavailable" }],
          generatedAt: Date.now(),
        });
        return;
      }
      const legacy = readEvalV2Report(dbx, { days });
      const merged = mergeEvalV2MetricGroup({
        days: legacy.ok ? legacy.days : [],
        snapshots: group.snapshots,
        from: range.from,
        to: range.to,
      });
      if (!merged.days.length) {
        res.json({
          ok: false,
          available: true,
          empty: { reason: "no_eval_snapshot", hint: "bench_obs 在该窗口无 tide_eval_v2 快照；回滚 BENCH_OBS_READ_GROUPS=legacy" },
          schema: "tide-eval/v2",
          backend: "bench_obs",
          switch: group.state,
          range,
          days: [],
          gaps: merged.gaps,
        });
        return;
      }
      const latest = merged.days[merged.days.length - 1];
      res.json({
        ok: true,
        available: true,
        schema: "tide-eval/v2",
        backend: "bench_obs",
        switch: group.state,
        range,
        generatedAt: Date.now(),
        slots: latest.slot_target ?? null,
        latest,
        days: merged.days,
        gaps: merged.gaps,
        batch_metrics: merged.batch_latest ? merged.batch_latest.values : null,
        batch_bucket: merged.batch_latest ? merged.batch_latest.bucket : null,
        field_sources: { eval_fields: "bench_obs", batch_metrics: "bench_obs", other: "legacy_snapshot" },
      });
    } catch (err) {
      res.json({ ok: false, error: "eval_unreadable", detail: String(err?.message ?? err).slice(0, 200), days: [] });
    } finally {
      opened?.close();
    }
  });

  // ── 统一观测读面（bench_obs 预览；人类看板与 Agent MCP 同源）──────────────
  // GET /api/tide/observation?days=7 → 薄客户端直读知验台 /api/v1/obs/*，
  // 只返回完整自然日；无分母为 null（UI 显示 —），上游失败 fail-closed 返回
  // available=false + gap，不在 FACET 本地重算公式。cutover 开关状态随响应
  // 透出，但本读面是显式预览，不等同于旧 /api/tide/eval 的默认切换。
  app.get("/api/tide/observation", async (req, res) => {
    if (!authFail(req, res)) return;
    res.setHeader("Cache-Control", "no-store");
    const range = observationRange(req.query?.days, Date.now());
    let state = null;
    try { state = readSwitchState("tide_eval_v2", process.env); } catch { state = null; }
    let defsBody = null;
    try { defsBody = await obsClient.definitions({ domain: "tide" }); } catch { defsBody = null; }
    const result = await obsClient.snapshotsSafe({
      from: range.from,
      to: range.to,
      tenant: process.env.BENCH_OBS_TENANT || "finddata",
    });
    if (!result.available) {
      res.status(200).json({
        ok: false,
        available: false,
        schema: "tide-observation-read/v1",
        group: state?.group ?? "tide_eval_v2",
        backend: "bench_obs",
        switch: state,
        range,
        definitions: [],
        days: [],
        quality: result.quality ?? { status: "unavailable", gaps: [{ code: "bench_obs_unavailable", detail: "unified observation read unavailable" }] },
        gaps: result.quality?.gaps ?? [],
        fetched_at: new Date().toISOString(),
      });
      return;
    }
    const allowed = new Set(state?.definitions ?? []);
    // bench_obs may host multiple domain catalogs (platform/tide/collab...).
    // This read face is Tide-only: keep Tide/retro definitions returned by the
    // Tide-domain catalog plus the legacy namespace prefix fallback.
    const tideDefinitionIds = new Set(
      (Array.isArray(defsBody?.definitions) ? defsBody.definitions : [])
        .map((d) => d?.id)
        .filter(Boolean),
    );
    const isTideDefinition = (id) =>
      tideDefinitionIds.has(id) || /^(tide|retro)\./.test(String(id ?? ""));
    let snapshots = result.snapshots.filter((s) => isTideDefinition(s?.definition_id));
    if (allowed.size) snapshots = snapshots.filter((s) => allowed.has(s.definition_id));
    res.status(200).json(summarizeObservation({
      snapshots,
      definitions: Array.isArray(defsBody?.definitions) ? defsBody.definitions : [],
      catalogDigest: typeof defsBody?.digest === "string" && defsBody.digest ? defsBody.digest : null,
      state,
      range,
    }));
  });

  // GET /api/tide/runtime → 一站式只读运行快照（slots / dispatch / tasks / changes /
  // blueprints / services / resources / ci / errors）。默认返回全量；?view=summary
  // 只返回 summary + sections 状态，供巡检 agent 省 token。只读，不夹带任何操作。
  app.get("/api/tide/runtime", async (req, res) => {
    corsRead(res);
    if (!authFail(req, res)) return;
    res.setHeader("Cache-Control", "no-store");
    try {
      const envelope = await sharedRuntimeCache.get({ waitMs: 20_000 });
      const view = String(req.query?.view ?? "").toLowerCase();
      if (view === "summary" || view === "compact") {
        res.json(compactRuntimeResponse(envelope));
        return;
      }
      res.json(freshRuntimeResponse(envelope));
    } catch (err) {
      res.status(503).json({
        ok: false,
        schema: RUNTIME_SCHEMA,
        error: "runtime_unreadable",
        detail: String(err?.message ?? err).slice(0, 200),
      });
    }
  });

  // GET /api/tide/slots → 兼容旧看板/调用方；数据来自同一个 runtime 快照，
  // 不再在 HTTP 请求里同步跑 ps/psql。
  app.options("/api/tide/slots", (_req, res) => { corsRead(res); res.sendStatus(204); });
  app.get("/api/tide/slots", async (req, res) => {
    if (!authFail(req, res)) return;
    res.setHeader("Cache-Control", "no-store");
    try {
      const envelope = await sharedRuntimeCache.get({ waitMs: 20_000 });
      const slots = envelope.snapshot?.slots;
      if (!slots) {
        const detail = envelope.snapshot?.sectionErrors?.find((x) => x.section === "slots")?.error || "slots_missing";
        throw new Error(detail);
      }
      res.json({
        ...slots,
        observedAt: envelope.snapshot.observedAt,
        ageMs: envelope.ageMs,
        stale: envelope.stale,
        schema: RUNTIME_SCHEMA,
      });
    } catch (err) {
      res.json({ ok: false, error: "slots_unreadable", detail: String(err?.message ?? err).slice(0, 200), slots: [], blueprints: [] });
    }
  });
}
