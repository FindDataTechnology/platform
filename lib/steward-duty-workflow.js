// ── Steward team duty workflow runner helpers ──────────────────────────────
// (openspec: steward-duty-workflow)
//
// `lib/steward-team-duty.js` answers "who holds the capability"; this module
// answers "how does one duty round actually run on its own":
//   1. collect read-only telemetry for the duty (pump heartbeat, disk, load,
//      swap, facet work store, tide ledger status) — never throws, every probe
//      declares ok:false + error instead of fabricating a healthy reading;
//   2. parse + validate the duty JSON contract the resolved role returns —
//      an unparsable or contract-breaking answer is NEVER healthy/pass;
//   3. offer small formatting helpers for the persisted duty report.
//
// Pure/injectable: fs / exec / loadavg / clock all passed in, so unit tests
// run offline without real processes.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { DUTY_STATUSES } from "./steward-team-duty.js";

export const DUTY_REPORT_SCHEMA = "steward-duty-report/1";
export const PUMP_STALE_MS = 10 * 60 * 1000; // 泵心跳超过 10 分钟 = 停摆红线
export const DISK_RED_LINE_GIB = 2;

function isObj(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function round(n, digits = 2) {
  const p = 10 ** digits;
  return Math.round(n * p) / p;
}

/**
 * Extract the duty JSON object from the agent's answer text.
 * Accepts: pure JSON, a ```json fenced block, or JSON embedded in prose.
 * Returns {ok:true, value} | {ok:false, error}.
 */
export function parseDutyJsonFromText(text) {
  const raw = String(text ?? "").trim();
  if (!raw) return { ok: false, error: "empty answer text" };
  const attempts = [];
  attempts.push(raw);
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced && fenced[1]) attempts.push(fenced[1].trim());
  const first = raw.indexOf("{");
  const last = raw.lastIndexOf("}");
  if (first >= 0 && last > first) attempts.push(raw.slice(first, last + 1));
  for (const candidate of attempts) {
    try {
      const value = JSON.parse(candidate);
      if (isObj(value)) return { ok: true, value };
    } catch { /* try next shape */ }
  }
  return { ok: false, error: "no JSON object found in answer text" };
}

/**
 * Validate the structured duty output contract:
 *   {status:"healthy|issue|unknown", summary, evidence:[{command,result}],
 *    changes:[...], escalate:null|{to,reason,options?}, needsUserDecision}
 * Returns {ok, errors}. `ok:false` means the answer is NOT a valid verdict —
 * callers must not translate it into healthy/pass.
 */
export function validateDutyOutput(output) {
  const errors = [];
  if (!isObj(output)) return { ok: false, errors: ["duty output must be a JSON object"] };
  if (!DUTY_STATUSES.includes(output.status)) {
    errors.push(`status must be one of ${DUTY_STATUSES.join("|")} (got ${JSON.stringify(output.status)})`);
  }
  if (typeof output.summary !== "string" || !output.summary.trim()) {
    errors.push("summary must be a non-empty string");
  }
  if (!Array.isArray(output.evidence)) {
    errors.push("evidence must be an array");
  } else if (output.evidence.length === 0) {
    errors.push("evidence must not be empty (读不到证据时只能 status=unknown)");
  } else {
    output.evidence.forEach((item, i) => {
      if (!isObj(item)) {
        errors.push(`evidence[${i}] must be an object`);
        return;
      }
      if (typeof item.command !== "string" || !item.command.trim()) errors.push(`evidence[${i}].command must be a non-empty string`);
      if (typeof item.result !== "string" || !item.result.trim()) errors.push(`evidence[${i}].result must be a non-empty string`);
    });
  }
  if (!Array.isArray(output.changes)) errors.push("changes must be an array");
  if (output.escalate !== null) {
    if (!isObj(output.escalate)) errors.push("escalate must be null or an object");
    else {
      if (typeof output.escalate.to !== "string" || !output.escalate.to.trim()) errors.push("escalate.to must be a non-empty string");
      if (typeof output.escalate.reason !== "string" || !output.escalate.reason.trim()) errors.push("escalate.reason must be a non-empty string");
      if (output.escalate.options !== undefined && !Array.isArray(output.escalate.options)) errors.push("escalate.options must be an array when present");
    }
  }
  if (typeof output.needsUserDecision !== "boolean") errors.push("needsUserDecision must be boolean");
  return { ok: errors.length === 0, errors };
}

function defaultExec(file, args, { timeout = 15_000, env = process.env } = {}) {
  try {
    const out = execFileSync(file, args, {
      encoding: "utf8",
      timeout,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 8 << 20,
    });
    return { ok: true, code: 0, stdout: String(out ?? "") };
  } catch (err) {
    return {
      ok: false,
      code: typeof err?.status === "number" ? err.status : null,
      stdout: String(err?.stdout ?? ""),
      error: String(err?.message ?? err).slice(0, 240),
    };
  }
}

function parseDfK(stdout) {
  const lines = String(stdout ?? "").trim().split("\n").filter(Boolean);
  if (lines.length < 2) return null;
  // macOS/BSD df -k: Filesystem 1024-blocks Used Available Capacity iused ifree %iused Mounted-on
  // GNU df -k:       Filesystem       1K-blocks     Used Available Use% Mounted on
  const parts = lines[lines.length - 1].trim().split(/\s+/);
  const avail = Number(parts[3]);
  const capRaw = String(parts[4] ?? "").replace("%", "");
  if (!Number.isFinite(avail)) return null;
  const usedPercent = Number(capRaw);
  return {
    availKiB: avail,
    availGiB: round(avail / 1024 / 1024, 2),
    usedPercent: Number.isFinite(usedPercent) ? usedPercent : null,
  };
}

function parseSwapTotal(stdout) {
  // macOS: "total = 3072.00M  used = 2709.00M  free = 363.00M  (encrypted)"
  const m = String(stdout ?? "").match(/total\s*=\s*([\d.]+)M\s+used\s*=\s*([\d.]+)M/i);
  if (!m) return null;
  const totalMiB = Number(m[1]);
  const usedMiB = Number(m[2]);
  if (!Number.isFinite(totalMiB) || !Number.isFinite(usedMiB)) return null;
  return {
    totalMiB: round(totalMiB, 0),
    usedMiB: round(usedMiB, 0),
    usedPercent: totalMiB > 0 ? round((usedMiB / totalMiB) * 100, 0) : null,
  };
}

/**
 * Read-only telemetry for one `tide-watch` duty round. Every probe is
 * independent: a failing probe lands as `{ok:false, error}` in its slot and
 * never aborts the collection. Returns {collectedAt, host, pump, disk, load,
 * swap, facetWork, tide, flags}.
 */
export function collectTideWatchInput(opts = {}) {
  const {
    now = Date.now(),
    home = os.homedir(),
    repoRoot = process.cwd(),
    env = process.env,
    readFileSync = (p) => fs.readFileSync(p, "utf8"),
    exec = defaultExec,
    loadavg = () => os.loadavg(),
    hostname = () => os.hostname(),
    nodeBin = process.execPath,
  } = opts;

  const out = {
    collectedAt: new Date(now).toISOString(),
    host: (() => { try { return hostname(); } catch { return null; } })(),
    pump: null,
    disk: null,
    load: null,
    swap: null,
    facetWork: null,
    tide: null,
    runtime: null,
    flags: [],
  };

  // 1) pump heartbeat + processes
  const pump = { heartbeatAt: null, heartbeatAgeMs: null, heartbeatFresh: false, launchAlive: null, slotWorkers: null };
  try {
    const raw = String(readFileSync(path.join(home, ".facet", "dispatch", "pump.heartbeat")) ?? "").trim();
    const ts = Number(raw);
    if (Number.isFinite(ts) && ts > 0) {
      pump.heartbeatAt = ts;
      pump.heartbeatAgeMs = now - ts;
      pump.heartbeatFresh = pump.heartbeatAgeMs <= PUMP_STALE_MS && pump.heartbeatAgeMs >= -60_000;
    } else {
      pump.error = "pump.heartbeat is not an epoch-ms number";
    }
  } catch (err) {
    pump.error = `read pump.heartbeat failed: ${String(err?.message ?? err).slice(0, 120)}`;
  }
  try {
    const pg = exec("pgrep", ["-f", "tide-launch"], { timeout: 5_000, env });
    pump.launchAlive = pg.ok ? String(pg.stdout ?? "").trim().length > 0 : null;
    const sw = exec("pgrep", ["-f", "tide-slot-worker"], { timeout: 5_000, env });
    pump.slotWorkers = sw.ok ? String(sw.stdout ?? "").trim().split("\n").filter(Boolean).length : null;
  } catch { /* process probe is best-effort */ }
  out.pump = pump;
  if (pump.heartbeatAgeMs === null || !pump.heartbeatFresh) out.flags.push("pump_heartbeat_stale_or_unreadable");

  // 2) disk
  try {
    const r = exec("df", ["-k", "/"], { timeout: 8_000, env });
    const parsed = r.ok ? parseDfK(r.stdout) : null;
    out.disk = parsed ? { ok: true, mount: "/", ...parsed } : { ok: false, error: r.error ?? "df output not parseable" };
  } catch (err) {
    out.disk = { ok: false, error: String(err?.message ?? err).slice(0, 160) };
  }
  if (out.disk?.ok && out.disk.availGiB < DISK_RED_LINE_GIB) out.flags.push("disk_below_red_line");

  // 3) load average
  try {
    const la = loadavg();
    out.load = { ok: true, load1: round(Number(la[0]), 2), load5: round(Number(la[1]), 2), load15: round(Number(la[2]), 2) };
  } catch (err) {
    out.load = { ok: false, error: String(err?.message ?? err).slice(0, 120) };
  }

  // 4) swap
  try {
    const sw = exec("sysctl", ["-n", "vm.swapusage"], { timeout: 5_000, env });
    const parsed = sw.ok ? parseSwapTotal(sw.stdout) : null;
    out.swap = parsed ? { ok: true, ...parsed } : { ok: false, error: sw.error ?? "vm.swapusage not parseable" };
  } catch (err) {
    out.swap = { ok: false, error: String(err?.message ?? err).slice(0, 120) };
  }

  // 5) facet work store (FACET work runtime)
  try {
    const r = exec(env.FACET_BIN || "facet", ["work", "list", "--json"], { timeout: 12_000, env });
    let parsed = null;
    if (r.ok) { try { parsed = JSON.parse(String(r.stdout ?? "").trim()); } catch { parsed = null; } }
    out.facetWork = parsed && parsed.ok
      ? { ok: true, backend: parsed.backend ?? null, space: parsed.space ?? null, count: Number(parsed.count ?? (Array.isArray(parsed.tasks) ? parsed.tasks.length : 0)) }
      : { ok: false, error: r.error ?? "facet work list output not parseable" };
  } catch (err) {
    out.facetWork = { ok: false, error: String(err?.message ?? err).slice(0, 120) };
  }

  // 6) tide ledger status (read-only CLI; same env as the runner)
  try {
    const script = path.join(repoRoot, "scripts", "tide.mjs");
    const r = exec(nodeBin, [script, "status", "--json"], { timeout: 30_000, env });
    let parsed = null;
    if (r.ok) {
      const raw = String(r.stdout ?? "");
      const start = raw.indexOf("{");
      if (start >= 0) { try { parsed = JSON.parse(raw.slice(start)); } catch { parsed = null; } }
    }
    if (parsed && Array.isArray(parsed.waves)) {
      const waves = parsed.waves;
      const openWaves = waves.filter((w) => w.status === "open");
      out.tide = {
        ok: true,
        ledger: env.TIDE_PG_HOST ? "pg" : "sqlite-shadow",
        waves: waves.length,
        openWaves: openWaves.length,
        openDetailLimit: 6,
        openTruncated: openWaves.length > 6,
        open: openWaves.slice(0, 6).map((w) => ({
          waveId: w.waveId ?? null,
          status: w.status ?? null,
          tasks: w.tasks ?? null,
          counts: w.counts ?? null,
          changes: Array.isArray(w.changes) ? w.changes.map((c) => c?.changeId ?? c).slice(0, 4) : [],
        })),
      };
    } else {
      out.tide = { ok: false, error: r.error ?? "tide status output not parseable" };
    }
  } catch (err) {
    out.tide = { ok: false, error: String(err?.message ?? err).slice(0, 120) };
  }

  // 7) 只读聚合快照（GET /api/tide/runtime?view=summary）：槽位/泵/plan/tasks/蓝图/
  // 服务/资源/CI/最近错误一次拿全，值守不用再逐个 ps/psql/tail。只读，不触发操作。
  try {
    const base = String(env.FACET_BROKER_URL || "http://127.0.0.1:3155").replace(/\/+$/, "");
    const r = exec("curl", ["-sS", "-m", "10", `${base}/api/tide/runtime?view=summary`], { timeout: 12_000, env });
    let parsed = null;
    if (r.ok) { try { parsed = JSON.parse(String(r.stdout ?? "").trim()); } catch { parsed = null; } }
    if (parsed && parsed.ok) {
      out.runtime = {
        ok: true,
        schema: parsed.schema ?? null,
        observedAt: parsed.observedAt ?? null,
        ageMs: parsed.ageMs ?? null,
        stale: Boolean(parsed.stale),
        degraded: Boolean(parsed.degraded),
        summary: parsed.summary ?? null,
      };
    } else {
      out.runtime = { ok: false, error: r.error ?? "runtime snapshot output not parseable" };
    }
  } catch (err) {
    out.runtime = { ok: false, error: String(err?.message ?? err).slice(0, 120) };
  }

  return out;
}

/** `20261224-0033` style stamp from an epoch-ms clock, in local time. */
export function reportStamp(now = Date.now()) {
  const d = new Date(now);
  const p2 = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
}

/** File name for a persisted duty report. */
export function dutyReportFileName({ duty, status, now = Date.now() }) {
  const safeDuty = String(duty ?? "duty").replace(/[^a-zA-Z0-9_-]/g, "_");
  const safeStatus = String(status ?? "invalid").replace(/[^a-zA-Z0-9_-]/g, "_");
  return `${reportStamp(now)}-${safeDuty}-${safeStatus}.json`;
}