// Tide dashboard core — pure projections, no DOM, no fetch.
//
// This module is the testable half of the pack-native dashboard: every number
// the page shows is computed here from the payloads of the EXISTING read
// endpoints (/api/tide/overview, /api/tide/tasks, /api/mypacks,
// /api/marketplace/marketplace.json). `app.js` only renders what this returns,
// so "what the table paginates over" and "what the KPI claims" are assertions
// in `core.test.mjs` instead of eyeballs in a browser.
//
// Run: node --test core.test.mjs

export const ACTIVE_STATUSES = Object.freeze(["queued", "offered", "running", "ready"]);
export const STATUS_ORDER = Object.freeze(["queued", "offered", "running", "ready", "blocked", "done", "failed"]);
export const PAGE_SIZE = 20;
export const DAY_MS = 24 * 60 * 60 * 1000;

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/** Counts by status, in the canonical order (unknown statuses kept, sorted). */
export function statusCounts(tasks = []) {
  const counts = {};
  for (const t of tasks) {
    const s = String(t?.status ?? "unknown");
    counts[s] = (counts[s] ?? 0) + 1;
  }
  const ordered = {};
  for (const s of STATUS_ORDER) if (counts[s]) ordered[s] = counts[s];
  for (const s of Object.keys(counts).sort()) if (!(s in ordered)) ordered[s] = counts[s];
  return ordered;
}

function isRecent(updatedAt, now, windowMs = DAY_MS) {
  const ts = Number(updatedAt);
  if (!Number.isFinite(ts) || ts <= 0) return false;
  return now - ts <= windowMs;
}

/**
 * The six KPIs the spec names. `gatePassRate24h` is null when nothing was
 * gated in the window — the page renders "—", never a fake 0%.
 */
export function kpiFrom({ overview = null, tasks = [], now = Date.now() } = {}) {
  const waves = Array.isArray(overview?.waves) ? overview.waves : [];
  const rows = Array.isArray(tasks) ? tasks : [];
  const counts = statusCounts(rows);
  const active = ACTIVE_STATUSES.reduce((n, s) => n + (counts[s] ?? 0), 0);
  const recent = rows.filter((t) => isRecent(t.updatedAt, now));
  const gated = recent.filter((t) => typeof t.gateVerdict === "string" && t.gateVerdict !== "");
  const passed = gated.filter((t) => t.gateVerdict === "pass");
  return {
    openWaves: waves.filter((w) => w?.status === "open").length,
    activeTasks: active,
    gatePassRate24h: gated.length === 0 ? null : passed.length / gated.length,
    blocked: counts.blocked ?? 0,
    failed24h: recent.filter((t) => t.status === "failed").length,
    unassigned: counts.queued ?? 0,
    totalWaves: waves.length,
    totalTasks: rows.length,
    sampledAt: Number(overview?.sampledAt ?? now),
  };
}

/** One wave card's view model: distribution bars + gate summary. */
export function waveRow(wave, { now = Date.now() } = {}) {
  const tasks = Array.isArray(wave?.tasks) ? wave.tasks : [];
  const counts = statusCounts(tasks);
  const total = tasks.length || 1;
  const bars = Object.entries(counts).map(([status, count]) => ({
    status,
    count,
    pct: Math.round((count / total) * 100),
  }));
  const gates = { pass: 0, fail: 0, unknown: 0 };
  for (const t of tasks) {
    const v = t?.gateVerdict;
    if (v === "pass") gates.pass += 1;
    else if (v === "fail" || v === "block") gates.fail += 1;
    else gates.unknown += 1;
  }
  const startedAt = Number(wave?.startedAt);
  const closedAt = Number(wave?.closedAt);
  const end = Number.isFinite(closedAt) && closedAt > 0 ? closedAt : now;
  const ageMs = Number.isFinite(startedAt) && startedAt > 0 ? Math.max(0, end - startedAt) : Number(wave?.ageMs ?? 0);
  return {
    waveId: String(wave?.waveId ?? ""),
    fleetId: wave?.fleetId ?? null,
    status: String(wave?.status ?? "unknown"),
    open: wave?.status === "open",
    ageMs,
    taskCount: tasks.length,
    counts,
    bars,
    gates,
  };
}

/** True pagination: slice the full set, clamp the page, report page count. */
export function paginate(rows = [], page = 1, pageSize = PAGE_SIZE) {
  const list = Array.isArray(rows) ? rows : [];
  const size = Math.max(1, Math.floor(num(pageSize)) || PAGE_SIZE);
  const pageCount = Math.max(1, Math.ceil(list.length / size));
  const current = Math.min(Math.max(1, Math.floor(num(page)) || 1), pageCount);
  const start = (current - 1) * size;
  return {
    page: current,
    pageSize: size,
    pageCount,
    total: list.length,
    start,
    rows: list.slice(start, start + size),
    hasPrev: current > 1,
    hasNext: current < pageCount,
  };
}

/** What the row expansion shows: verdict, missing checks and visual evidence. */
export function gateDetail(task) {
  const verdict = typeof task?.gateVerdict === "string" && task.gateVerdict ? task.gateVerdict : "unknown";
  const missing = Array.isArray(task?.gateMissing) ? task.gateMissing.filter((m) => typeof m === "string") : [];
  const evidence = Array.isArray(task?.evidence)
    ? task.evidence.filter((e) => e && typeof e.path === "string" && e.path)
    : [];
  const reason =
    missing.length > 0
      ? `missing: ${missing.join(", ")}`
      : verdict === "unknown"
        ? "no gate verdict recorded yet"
        : verdict === "pass"
          ? "all checks passed"
          : "gate reported a failure (no missing-check list recorded)";
  return { verdict, missing, evidence, reason, explainable: missing.length > 0 || verdict !== "unknown" };
}

export function formatDuration(ms) {
  if (ms === null || ms === undefined) return "—";
  const n = Number(ms);
  if (!Number.isFinite(n) || n < 0) return "—";
  const min = Math.floor(n / 60000);
  if (min < 60) return `${min}m`;
  const hours = Math.floor(min / 60);
  if (hours < 48) return `${hours}h ${min % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

export function formatRate(rate) {
  if (rate === null || rate === undefined || !Number.isFinite(Number(rate))) return "—";
  return `${Math.round(Number(rate) * 100)}%`;
}

export function formatBytes(bytes) {
  if (bytes === null || bytes === undefined) return "—";
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Base URL of the read endpoints. Runtime configuration, never a build-time
 * constant (spec: 基址可配 — the same artifact must work on another facet):
 *   1. `?base=<http(s) origin>` (explicit, wins),
 *   2. `window.__TIDE_BASE__` (the host may set it before loading the iframe),
 *   3. empty string — same origin as the page that served the asset.
 * A declared base is normalized (no trailing slash); a non-http(s) value is
 * refused rather than silently used.
 */
export function resolveBase(search = "", hostWindow = null) {
  let raw = "";
  try {
    const params = new URLSearchParams(String(search ?? ""));
    raw = params.get("base") ?? "";
  } catch {
    raw = "";
  }
  if (!raw && hostWindow && typeof hostWindow.__TIDE_BASE__ === "string") raw = hostWindow.__TIDE_BASE__;
  raw = String(raw).trim().replace(/\/+$/, "");
  if (!raw) return "";
  return /^https?:\/\//i.test(raw) ? raw : "";
}

export function buildTasksUrl(base = "", { change = "", status = "all" } = {}) {
  const qs = new URLSearchParams();
  const c = String(change ?? "").trim();
  const s = String(status ?? "all");
  if (c) qs.set("change", c);
  if (s && s !== "all") qs.set("status", s);
  const q = qs.toString();
  return `${base}/api/tide/tasks${q ? `?${q}` : ""}`;
}

/** Filter + sort the task rows the table shows. Filters mirror the URL state. */
export function filterTasks(tasks = [], { change = "", status = "all" } = {}) {
  const c = String(change ?? "").trim().toLowerCase();
  const s = String(status ?? "all");
  return (Array.isArray(tasks) ? tasks : [])
    .filter((t) => (s && s !== "all" ? t?.status === s : true))
    .filter((t) => (c ? String(t?.changeId ?? "").toLowerCase().includes(c) : true))
    .sort((a, b) => num(b?.updatedAt) - num(a?.updatedAt) || String(a?.taskId).localeCompare(String(b?.taskId)));
}

/**
 * Pack discovery rows: installed ∪ catalog, one row per pack id. `update`
 * carries both versions when the catalog is ahead; `dashboard` marks packs that
 * ship their own UI (the operator's right to know what runs executable code).
 */
export function packRows(installed = [], catalog = []) {
  const byId = new Map();
  const installedList = Array.isArray(installed) ? installed : [];
  const catalogList = Array.isArray(catalog) ? catalog : [];

  for (const p of installedList) {
    const id = String(p?.packId ?? p?.id ?? p?.name ?? "");
    if (!id) continue;
    byId.set(id, {
      packId: id,
      name: String(p?.name ?? p?.manifest?.name ?? id),
      version: Number(p?.version ?? 0) || null,
      installed: true,
      latest: null,
      updateAvailable: false,
      source: p?.source ?? null,
      marketCategory: p?.manifest?.category ?? p?.category ?? null,
      dashboard: p?.manifest?.dashboard
        ? {
            title: String(p.manifest.dashboard.title ?? "dashboard"),
            fileCount: Number(p.manifest.dashboard.files ? Object.keys(p.manifest.dashboard.files).length : 0),
            bytes: p.manifest.dashboard.files
              ? Object.values(p.manifest.dashboard.files).reduce((n, v) => n + String(v ?? "").length, 0)
              : 0,
          }
        : null,
    });
  }

  for (const p of catalogList) {
    const id = String(p?.packId ?? p?.id ?? p?.name ?? "");
    if (!id) continue;
    const version = Number(p?.version ?? p?.latestVersion ?? 0) || null;
    const row = byId.get(id) ?? {
      packId: id,
      name: String(p?.name ?? id),
      version: null,
      installed: false,
      latest: null,
      updateAvailable: false,
      source: "catalog",
      marketCategory: p?.category ?? null,
      dashboard: p?.dashboard ?? null,
    };
    row.latest = version;
    row.name = row.name || String(p?.name ?? id);
    if (!row.dashboard && p?.dashboard) {
      row.dashboard = {
        title: String(p.dashboard.title ?? "dashboard"),
        fileCount: Number(p.dashboard.fileCount ?? 0),
        bytes: Number(p.dashboard.bytes ?? 0),
      };
    }
    row.updateAvailable = Boolean(row.installed && version && row.version && version > row.version);
    byId.set(id, row);
  }

  return [...byId.values()].sort(
    (a, b) =>
      Number(b.installed) - Number(a.installed) ||
      Number(b.updateAvailable) - Number(a.updateAvailable) ||
      a.packId.localeCompare(b.packId),
  );
}

/** Escape for insertion into HTML text/attribute positions. */
export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
