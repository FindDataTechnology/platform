// ── Tide 运行态聚合快照（只读） ──────────────────────────────────────────────
//
// 用户 2026-12-25 明确要求：全面运行监控/管理时不要陆陆续续发几十个 ps/psql/tail
// 请求，用一个只读聚合接口一次拿全量状态。本模块：
//   1. collectRuntimeSnapshot() 在 worker 线程里采集（不阻塞 facet 主事件循环）
//   2. buildRuntimeSnapshot()/纯解析函数供单测注入
//   3. createRuntimeCache() 定时刷新、请求命中缓存，带 observedAt/ageMs/stale/degraded
//
// 统计口径：slots.working 只认真实 agent 回合/会话/台账 running（见 tide-slots.js）；
// preparing 是已领 claim 但尚未起回合，不能算 working。查询接口绝不夹带写操作。

import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, readdirSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { load as loadYaml } from "js-yaml";
import { parsePsTable, readSlotsSnapshot } from "./tide-slots.js";
import { summarizeFlowSelections } from "../lib/tide-flow-templates.js";
import { buildAlignReport, storyMapOfBlueprints } from "../lib/direction-evolution.js";

export const RUNTIME_SCHEMA = "tide-runtime/v1";
export const PLAN_STALE_MS = 180_000;
export const RUNTIME_TTL_MS = 10_000;
export const RUNTIME_STALE_MS = 45_000;

export const REQUIRED_SERVICES = [
  "cloud.finddata.tide-dispatch",
  "cloud.finddata.facet-broker",
  "cloud.finddata.tide-ci-reader",
  "cloud.finddata.facet-metrics",
  "cloud.finddata.tide-retro",
];

const MODE_ORDER = Object.freeze({ steward: 0, first_dispatch: 1, rework: 2, pool: 3 });
const DEFAULT_PSQL = ["/opt/homebrew/opt/postgresql@17/bin/psql", "/opt/homebrew/bin/psql", "psql"];
const DEFAULT_LOG_PATHS = ["/tmp/pull-slots.log", "/tmp/tide-drive.log", "/tmp/tide-merge-queue.log", "/tmp/tide-inspect.log"];
const ERROR_LINE_RE = /(error|failed|失败|未找到|invalid|timeout|超时|blocked|429|快速退出|冷却|pack 未找到|拒绝重派|env_failure)/i;

// ── 纯解析函数（导出供单测） ────────────────────────────────────────────────

export function parseCountLines(text) {
  const out = {};
  for (const line of String(text ?? "").split("\n")) {
    if (!line.trim()) continue;
    const [keyRaw, countRaw] = line.split("\t");
    const key = String(keyRaw ?? "").trim();
    const n = Number(countRaw);
    if (!key || !Number.isFinite(n)) continue;
    out[key] = (out[key] ?? 0) + n;
  }
  return out;
}

export function parseLaunchctlList(text) {
  const map = new Map();
  for (const line of String(text ?? "").split("\n")) {
    if (!line.trim()) continue;
    const cols = line.split("\t");
    if (cols.length < 3) continue;
    const label = cols.slice(2).join("\t").trim();
    if (!label) continue;
    const pidRaw = String(cols[0] ?? "").trim();
    const statusRaw = String(cols[1] ?? "").trim();
    map.set(label, {
      loaded: true,
      pid: /^\d+$/.test(pidRaw) ? Number(pidRaw) : null,
      lastExitStatus: /^-?\d+$/.test(statusRaw) ? Number(statusRaw) : null,
    });
  }
  return map;
}

/** pull-plan.json → 计划摘要（模式分布 / 顺序是否满足 steward > first_dispatch > rework > pool / 是否过期）。 */
export function summarizePullPlan(plan, { now = Date.now(), staleMs = PLAN_STALE_MS } = {}) {
  const entries = Array.isArray(plan?.entries) ? plan.entries : [];
  const modeCounts = { steward: 0, first_dispatch: 0, rework: 0, pool: 0, other: 0 };
  const flowCounts = {};
  let entriesWithoutFlow = 0;
  const distinct = new Set();
  let orderOk = true;
  let disorderCount = 0;
  let prevRank = -1;
  for (const e of entries) {
    if (!e || !e.changeId) continue;
    const mode = String(e.mode ?? "pool");
    if (mode in modeCounts) modeCounts[mode] += 1;
    else modeCounts.other += 1;
    if (typeof e.flowId === "string" && e.flowId.trim()) {
      flowCounts[e.flowId] = (flowCounts[e.flowId] ?? 0) + 1;
    } else {
      entriesWithoutFlow += 1;
    }
    distinct.add(e.changeId);
    const rank = MODE_ORDER[mode] ?? 9;
    if (rank < prevRank) {
      orderOk = false;
      disorderCount += 1;
    }
    prevRank = rank;
  }
  const updatedAt = Number(plan?.updatedAt) || null;
  const ageMs = updatedAt ? Math.max(0, now - updatedAt) : null;
  return {
    updatedAt,
    ageMs,
    stale: ageMs == null || ageMs > staleMs,
    staleMs,
    entries: entries.length,
    distinctChanges: distinct.size,
    modeCounts,
    flows: { counts: flowCounts, missing: entriesWithoutFlow },
    orderOk,
    disorderCount,
    expectedModeOrder: ["steward", "first_dispatch", "rework", "pool"],
  };
}

/**
 * psql rows of (change_id, phase, blueprint_id, disposition, superseded_by,
 * target_story_hash, base64(intent)) → change rows for direction alignment.
 * Intent carries the proposal frontmatter (`stories:`) so the pure kernel can
 * derive story ids without reading the filesystem in the worker test path.
 */
export function parseDirectionChangeRows(text) {
  const raw = [];
  for (const line of String(text ?? "").split("\n")) {
    if (!line.trim()) continue;
    const parts = line.split("\t");
    if (parts.length >= 6 && parts[0]) {
      raw.push({
        change_id: parts[0],
        phase: parts[1] || null,
        blueprint_id: parts[2] || null,
        disposition: parts[3] || null,
        superseded_by: parts[4] || null,
        target_story_hash: parts[5] || null,
        b64: parts[6] ?? "",
      });
    } else if (raw.length) {
      raw[raw.length - 1].b64 += line.trim();
    }
  }
  return raw.map((row) => {
    let intent = "";
    if (row.b64) {
      try { intent = Buffer.from(row.b64.replace(/\s+/g, ""), "base64").toString("utf8"); } catch { intent = ""; }
    }
    return {
      change_id: row.change_id,
      changeId: row.change_id,
      phase: row.phase,
      blueprint_id: row.blueprint_id,
      disposition: row.disposition,
      superseded_by: row.superseded_by,
      target_story_hash: row.target_story_hash,
      intent,
    };
  });
}

/** Read product-blueprints/*.yaml into the story map used by direction alignment. */
export function loadStoriesForDirection(root, { readdir = readdirSync, readFile = readFileSync, exists = existsSync } = {}) {
  const dir = path.join(String(root ?? ""), "product-blueprints");
  if (!root || !exists(dir)) return { ok: false, error: "blueprints_dir_missing", root: dir, storiesById: new Map() };
  const docs = [];
  const errors = [];
  try {
    for (const name of readdir(dir)) {
      if (!/\.ya?ml$/i.test(name)) continue;
      try {
        docs.push(loadYaml(readFile(path.join(dir, name), "utf8")));
      } catch (err) {
        errors.push(`${name}: ${String(err?.message ?? err).slice(0, 120)}`);
      }
    }
  } catch (err) {
    return { ok: false, error: `blueprints_unreadable:${String(err?.message ?? err).slice(0, 120)}`, root: dir, storiesById: new Map() };
  }
  if (errors.length) return { ok: false, error: `blueprints_parse_error:${errors[0]}`, root: dir, storiesById: new Map() };
  return { ok: true, root: dir, storiesById: storyMapOfBlueprints(docs.filter(Boolean)) };
}

/** Locate a repo root that actually has product-blueprints/ (worker cwd/env first). */
function resolveBlueprintsRoot(defaultRoot, exists = existsSync) {
  const candidates = [
    process.env.TIDE_REPO_ROOT,
    process.env.FACET_TIDE_ROOT,
    process.cwd(),
    defaultRoot,
  ].filter((x) => typeof x === "string" && x.trim());
  for (const candidate of candidates) {
    const root = path.resolve(candidate);
    if (exists(path.join(root, "product-blueprints"))) return root;
  }
  return defaultRoot;
}

/** psql -At -F '\t' rows of (change_id, phase, base64(acceptance::text)) → change rows. */
export function parseFlowChangeRows(text) {
  // PostgreSQL's encode(..., 'base64') wraps at 76 chars with '\n'. `psql -At`
  // emits those wrap lines verbatim, so a long acceptance payload arrives as a
  // tabbed first line followed by tab-less continuation lines; merge them back
  // before decoding, or every acceptance silently parses as {} (all flows then
  // collapse to tide-standard — measured 2026-12-25).
  const raw = [];
  for (const line of String(text ?? "").split("\n")) {
    if (!line.trim()) continue;
    const parts = line.split("\t");
    if (parts.length >= 2 && parts[0] && parts[1]) {
      raw.push({ changeId: parts[0], phase: parts[1], b64: parts[2] ?? "" });
    } else if (raw.length) {
      raw[raw.length - 1].b64 += line.trim();
    }
  }
  const rows = [];
  for (const { changeId, phase, b64 } of raw) {
    let acceptance = {};
    if (b64) {
      try {
        const parsed = JSON.parse(Buffer.from(b64, "base64").toString("utf8"));
        if (parsed && typeof parsed === "object") acceptance = parsed;
      } catch {
        acceptance = {};
      }
    }
    rows.push({ change_id: changeId, phase, acceptance });
  }
  return rows;
}

export function parseFailureEvents(text) {
  const rows = [];
  for (const line of String(text ?? "").split("\n")) {
    if (!line.trim()) continue;
    const [taskId, kind, atRaw, detail] = line.split("\t");
    if (!taskId) continue;
    rows.push({
      taskId,
      kind: kind || "?",
      at: Number(atRaw) || null,
      detail: String(detail ?? "").slice(0, 240),
    });
  }
  return rows;
}

export function parseDfLine(text) {
  const lines = String(text ?? "").trim().split("\n").filter(Boolean);
  const last = lines[lines.length - 1] ?? "";
  const cols = last.split(/\s+/);
  if (cols.length < 5) return null;
  const totalKb = Number(cols[1]);
  const usedKb = Number(cols[2]);
  const availKb = Number(cols[3]);
  const pctRaw = cols[4]?.replace("%", "");
  const usedPercent = Number(pctRaw);
  if (!Number.isFinite(totalKb) || !Number.isFinite(availKb)) return null;
  return {
    filesystem: cols[0],
    totalKb,
    usedKb: Number.isFinite(usedKb) ? usedKb : null,
    availableKb: availKb,
    availableGB: Number((availKb / 1024 / 1024).toFixed(1)),
    usedPercent: Number.isFinite(usedPercent) ? usedPercent : null,
  };
}

export function latestErrorLines(text, { limit = 6, bytes = 64 * 1024 } = {}) {
  const slice = Buffer.byteLength(String(text ?? ""), "utf8") > bytes
    ? Buffer.from(String(text ?? ""), "utf8").subarray(-bytes).toString("utf8")
    : String(text ?? "");
  const lines = slice.split(/\r?\n/).map((x) => x.trimEnd()).filter(Boolean);
  const errors = [];
  let errorCount = 0;
  let packNotFound = 0;
  for (const line of lines) {
    if (/pack 未找到/.test(line)) packNotFound += 1;
    if (!ERROR_LINE_RE.test(line)) continue;
    errorCount += 1;
    errors.push(line.slice(0, 260));
  }
  return { errors: errors.slice(-limit), errorCount, packNotFound };
}

// ── 快照组合（纯函数，可单测） ──────────────────────────────────────────────

function sectionList(parts) {
  return Object.entries(parts).map(([name, part]) => ({
    name,
    ok: Boolean(part && part.ok !== false),
    ...(part?.error ? { error: String(part.error) } : {}),
  }));
}

export function buildRuntimeSnapshot({
  now = Date.now(),
  slots = null,
  slotsError = null,
  plan = null,
  pump = null,
  services = null,
  tasks = null,
  changes = null,
  direction = null,
  resources = null,
  ci = null,
  errors = null,
} = {}) {
  const taskCounts = tasks?.counts ?? {};
  const planSummary = plan ?? summarizePullPlan(null, { now });
  const serviceItems = services?.items ?? [];
  const downServices = serviceItems.filter((x) => !x.loaded).map((x) => x.label);
  const issues = [];
  if (!slots) issues.push(`slots_unreadable${slotsError ? `:${String(slotsError).slice(0, 80)}` : ""}`);
  for (const label of downServices) issues.push(`service_not_loaded:${label}`);
  if (planSummary.stale) issues.push(`pull_plan_stale:${planSummary.ageMs == null ? "missing" : `${Math.round(planSummary.ageMs / 1000)}s`}`);
  if (planSummary.orderOk === false) issues.push(`pull_plan_mode_order_violation:${planSummary.disorderCount}`);
  if (changes?.flows?.unknown > 0) issues.push(`flow_template_unknown:${changes.flows.unknown}`);
  if (direction?.available && Number(direction.align?.counts?.stale) > 0) {
    issues.push(`direction_stale:${direction.align.counts.stale}`);
  }
  if (slots) {
    if (slots.working === 0 && slots.preparing > 0) {
      issues.push(`no_real_working_while_${slots.preparing}_preparing`);
    } else if (slots.working === 0 && slots.liveSessions?.total === 0 && (slots.claimable > 0 || slots.queue > 0)) {
      issues.push(`no_real_working_while_${slots.claimable}_claimable`);
    }
    if (slots.stale > 0) issues.push(`stale_slots:${slots.stale}`);
    if (slots.dead > 0) issues.push(`dead_slots:${slots.dead}`);
    if (slots.budgetRefusals?.total > 0) issues.push(`budget_refusals:${slots.budgetRefusals.total}`);
  }
  if (tasks?.recentFailures?.length) issues.push(`recent_task_failures:${tasks.recentFailures.length}`);
  if (errors?.summary?.packNotFound > 0) issues.push(`pack_not_found:${errors.summary.packNotFound}`);
  if (Number(resources?.load1) > 30) issues.push(`high_load:${resources.load1}`);
  if (resources?.memFreePercent != null && Number(resources.memFreePercent) < 3) issues.push(`low_free_memory:${resources.memFreePercent}%`);

  const dispatch = {
    plan: planSummary,
    workers: slots?.workers ?? null,
    working: slots?.working ?? null,
    preparing: slots?.preparing ?? null,
    stale: slots?.stale ?? null,
    dead: slots?.dead ?? null,
    idle: slots?.idle ?? null,
    occupied: slots?.occupied ?? null,
    claims: slots?.claims ?? null,
    claimFiles: slots?.claimFiles ?? null,
    queue: slots?.queue ?? null,
    claimable: slots?.claimable ?? null,
    liveSessions: slots?.liveSessions ?? null,
    budgetRefusals: slots?.budgetRefusals ?? null,
  };
  const degraded = Boolean(slotsError) || Boolean(slots === null) || serviceItems.some((x) => !x.loaded);
  const summary = {
    issues,
    working: slots?.working ?? null,
    preparing: slots?.preparing ?? null,
    stale: slots?.stale ?? null,
    dead: slots?.dead ?? null,
    idle: slots?.idle ?? null,
    occupied: slots?.occupied ?? null,
    workers: slots?.workers ?? null,
    target: slots?.target ?? null,
    liveSessions: slots?.liveSessions?.total ?? null,
    liveSessionsByHarness: slots?.liveSessions?.byHarness ?? null,
    claims: slots?.claims ?? null,
    queue: slots?.queue ?? null,
    claimable: slots?.claimable ?? null,
    supervisors: slots?.supervisors ?? null,
    budgetRefusals: slots?.budgetRefusals ?? null,
    plan: planSummary,
    tasks: {
      counts: taskCounts,
      running: slots?.runningTasks?.length ?? tasks?.running?.length ?? 0,
      blocked: Number(taskCounts.blocked) || 0,
      failed: Number(taskCounts.failed) || 0,
      ready: Number(taskCounts.ready) || 0,
      queued: Number(taskCounts.queued) || 0,
      recentFailures: tasks?.recentFailures?.length ?? 0,
    },
    changes: changes?.phaseCounts ?? null,
    flows: changes?.flows ?? null,
    direction: direction ? {
      available: direction.available === true,
      reason: direction.reason ?? null,
      alignment: direction.align ? {
        ok: direction.align.ok,
        strictOk: direction.align.strictOk,
        counts: direction.align.counts,
        unpinned: direction.align.warnings?.filter((w) => w.code === "STORY_HASH_UNPINNED").length ?? 0,
      } : null,
      dispositions: direction.dispositionCounts ?? null,
      staleRows: direction.align?.staleRows ?? [],
    } : null,
    blueprints: slots ? {
      total: slots.blueprints?.length ?? 0,
      activeSlots: slots.blueprintActive?.totalActiveSlots ?? 0,
      unassignedActiveSlots: slots.blueprintActive?.unassignedActiveSlots ?? 0,
    } : null,
    services: {
      total: serviceItems.length,
      up: serviceItems.length - downServices.length,
      down: downServices,
    },
    resources: resources ? {
      load1: resources.load1,
      load5: resources.load5,
      load15: resources.load15,
      cpuCount: resources.cpuCount,
      memFreePercent: resources.memFreePercent,
      diskFreeGB: resources.disk?.availableGB ?? null,
      diskUsedPercent: resources.disk?.usedPercent ?? null,
      processCount: resources.processCount ?? null,
    } : null,
    ci: ci ? {
      lastProcessedSha: ci.lastProcessed?.sha ?? null,
      lastProcessedAt: ci.lastProcessed?.at ?? null,
      lastConclusion: ci.lastProcessed?.conclusion ?? null,
      progressSha: ci.progress?.sha ?? null,
      judgedCount: ci.progress?.judgedCount ?? null,
      ageMs: ci.ageMs ?? null,
    } : null,
    errors: errors ? {
      sourcesWithErrors: errors.summary?.sourcesWithErrors ?? 0,
      totalErrorLines: errors.summary?.totalErrorLines ?? 0,
      packNotFound: errors.summary?.packNotFound ?? 0,
      recent: errors.recent?.slice(0, 12) ?? [],
    } : null,
  };
  const sections = sectionList({
    slots: slots ? { ok: true } : { ok: false, error: slotsError },
    pump: pump ? { ok: true } : { ok: false, error: "unreadable" },
    services: services ? { ok: downServices.length === 0 } : { ok: false, error: "unreadable" },
    tasks: tasks ? { ok: true } : { ok: false, error: "unreadable" },
    changes: changes ? { ok: true } : { ok: false, error: "unreadable" },
    direction: direction ? { ok: true } : { ok: false, error: "unreadable" },
    resources: resources ? { ok: true } : { ok: false, error: "unreadable" },
    ci: ci ? { ok: true } : { ok: false, error: "unreadable" },
    errors: errors ? { ok: true } : { ok: false, error: "unreadable" },
  });
  return {
    ok: true,
    schema: RUNTIME_SCHEMA,
    observedAt: now,
    degraded,
    sections,
    summary,
    dispatch,
    slots,
    pump: pump ?? null,
    services: services ?? null,
    tasks: tasks ?? null,
    changes: changes ?? null,
    direction: direction ?? null,
    resources: resources ?? null,
    ci: ci ?? null,
    errors: errors ?? null,
  };
}

// ── 采集（在 worker 里同步执行，阻塞的是 worker 线程而非 facet 主循环） ──────

function defaultExec(cmd, args, { timeout = 8000 } = {}) {
  try {
    const env = { ...process.env };
    if (!env.LANG) env.LANG = "en_US.UTF-8";
    if (!env.LC_ALL) env.LC_ALL = env.LANG;
    return execFileSync(cmd, args, {
      encoding: "utf8",
      timeout,
      maxBuffer: 16 * 1024 * 1024,
      env,
      stdio: ["ignore", "pipe", "ignore"],
    }) ?? "";
  } catch {
    return "";
  }
}

function defaultPsql(sql, { env = process.env } = {}) {
  const host = env.TIDE_PG_HOST || "127.0.0.1";
  const port = env.TIDE_PG_PORT || "5432";
  const db = env.TIDE_PG_DATABASE || "tide";
  const user = env.TIDE_PG_USER || os.userInfo().username;
  const args = ["-h", host, "-p", port, "-d", db, "-U", user, "-At", "-F", "\t", "-c", sql];
  for (const bin of DEFAULT_PSQL) {
    try {
      return execFileSync(bin, args, {
        encoding: "utf8",
        timeout: 8000,
        env: { ...env, PGPASSWORD: env.TIDE_PG_PASSWORD || env.PGPASSWORD || "" },
        stdio: ["ignore", "pipe", "ignore"],
      }) ?? "";
    } catch (err) {
      if (err?.code === "ENOENT") continue;
      return "";
    }
  }
  return "";
}

function readTailText(file, bytes = 64 * 1024) {
  if (!existsSync(file)) return "";
  let fd = null;
  try {
    fd = openSync(file, "r");
    const size = fstatSync(fd).size;
    const len = Math.min(size, bytes);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    return buf.toString("utf8");
  } catch {
    return "";
  } finally {
    if (fd != null) try { closeSync(fd); } catch { /* ignore */ }
  }
}

function ageOfFile(file, now) {
  try {
    const st = statSync(file);
    return { exists: true, mtimeMs: st.mtimeMs, ageMs: Math.max(0, now - st.mtimeMs), size: st.size };
  } catch {
    return { exists: false, mtimeMs: null, ageMs: null, size: null };
  }
}

function safeSection(name, errors, fn) {
  try {
    return fn();
  } catch (err) {
    errors.push({ section: name, error: String(err?.message ?? err).slice(0, 200) });
    return null;
  }
}

export function collectRuntimeSnapshot({
  now = Date.now(),
  target = Number(process.env.TIDE_SLOT_TARGET || 18) || 18,
  dispatchDir = path.join(os.homedir(), ".facet", "dispatch"),
  ciStatePath = path.join(os.homedir(), ".facet", "ci-reader-state.json"),
  logPaths = DEFAULT_LOG_PATHS,
  repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."),
  exec = defaultExec,
  ledgerQuery = defaultPsql,
  readJsonFile = (p) => JSON.parse(readFileSync(p, "utf8")),
  exists = existsSync,
  readdir = readdirSync,
} = {}) {
  const sectionErrors = [];
  const psText = exec("ps", ["-eo", "pid=,ppid=,args="]);
  const psRows = parsePsTable(psText);

  let slots = null;
  let slotsError = null;
  try {
    slots = readSlotsSnapshot({ target, now, dispatchDir, psRows, ledgerQuery });
  } catch (err) {
    slotsError = String(err?.message ?? err).slice(0, 200);
    sectionErrors.push({ section: "slots", error: slotsError });
  }

  const planRaw = safeSection("dispatch", sectionErrors, () => {
    const planFile = path.join(dispatchDir, "pull-plan.json");
    return exists(planFile) ? readJsonFile(planFile) : null;
  });
  const plan = summarizePullPlan(planRaw, { now });

  const pump = safeSection("pump", sectionErrors, () => {
    const heartbeatFile = path.join(dispatchDir, "pump.heartbeat");
    const heartbeat = ageOfFile(heartbeatFile, now);
    if (heartbeat.exists) {
      try { heartbeat.value = readFileSync(heartbeatFile, "utf8").trim().slice(0, 80); } catch { /* ignore */ }
    }
    const locksDir = path.join(dispatchDir, "locks");
    const locks = [];
    if (exists(locksDir)) {
      for (const name of readdir(locksDir)) {
        if (!name || name.startsWith(".")) continue;
        const st = ageOfFile(path.join(locksDir, name), now);
        locks.push({ name, ageMs: st.ageMs, stale: (st.ageMs ?? 0) > 10 * 60 * 1000 });
      }
    }
    const processes = {
      launchers: psRows.filter((r) => /tide-launch\.sh/.test(r.args)).length,
      slotWorkers: psRows.filter((r) => /tide-slot-worker\.mjs/.test(r.args)).length,
      runBacklog: psRows.filter((r) => /tide-run-backlog\.mjs/.test(r.args)).length,
      facetChat: psRows.filter((r) => /facet\s+chat\b/.test(r.args)).length,
      acpServe: psRows.filter((r) => /doubao\s+acp\s+serve|acp-cdp-bridge\.mjs/.test(r.args)).length,
      supervisors: slots?.supervisors ?? null,
    };
    return {
      ok: true,
      dispatchDir,
      heartbeat,
      locks,
      locksStaleCount: locks.filter((x) => x.stale).length,
      processes,
      plan,
      planFile: ageOfFile(path.join(dispatchDir, "pull-plan.json"), now),
    };
  });

  const services = safeSection("services", sectionErrors, () => {
    const map = parseLaunchctlList(exec("launchctl", ["list"], { timeout: 8000 }));
    const items = REQUIRED_SERVICES.map((label) => {
      const row = map.get(label) ?? null;
      return {
        label,
        loaded: Boolean(row),
        pid: row?.pid ?? null,
        lastExitStatus: row?.lastExitStatus ?? null,
      };
    });
    return { ok: items.every((x) => x.loaded), items };
  });

  const tasks = safeSection("tasks", sectionErrors, () => {
    const counts = parseCountLines(ledgerQuery("SELECT status, count(*) FROM task_ledger GROUP BY 1 ORDER BY 1"));
    const recentEventWindowMs = 15 * 60 * 1000;
    const recentEventsByKind = parseCountLines(ledgerQuery(
      `SELECT kind, count(*) FROM task_events WHERE at > (extract(epoch from now())*1000 - ${recentEventWindowMs}) GROUP BY 1 ORDER BY 2 DESC`,
    ));
    const recentFailures = parseFailureEvents(ledgerQuery(
      `SELECT task_id, kind, at, left(regexp_replace(detail::text, E'[\\\\n\\\\t]+', ' ', 'g'), 220)
         FROM task_events
        WHERE at > (extract(epoch from now())*1000 - ${recentEventWindowMs})
          AND kind IN ('task.transition','task.session','task.settled','task.blocked_verdict','merge_queue.blocked')
          AND (detail::text LIKE '%"reason":"failed"%'
               OR detail::text LIKE '%"reason":"interrupted"%'
               OR detail::text LIKE '%rate_limit%'
               OR detail::text LIKE '%pack 未找到%'
               OR detail::text LIKE '%failed%')
        ORDER BY id DESC LIMIT 12`,
    ));
    return {
      ok: true,
      counts,
      running: slots?.runningTasks ?? [],
      recentEventWindowMinutes: 15,
      recentEventsByKind,
      recentFailures,
    };
  });

  const changes = safeSection("changes", sectionErrors, () => {
    const phaseCounts = parseCountLines(ledgerQuery("SELECT phase, count(*) FROM changes GROUP BY 1 ORDER BY 2 DESC"));
    const flowRows = parseFlowChangeRows(ledgerQuery(
      "SELECT change_id, phase, translate(encode(convert_to(coalesce(acceptance::text,'{}'),'UTF8'),'base64'), E'\\n\\r', '') FROM changes WHERE phase IN ('draft','planned','executing','landed') ORDER BY change_id",
    ));
    const flows = summarizeFlowSelections(flowRows);
    return { ok: true, phaseCounts, flows };
  });

  const direction = safeSection("direction", sectionErrors, () => {
    const dispositionCounts = parseCountLines(ledgerQuery(
      "SELECT coalesce(disposition,'none'), count(*) FROM changes WHERE phase NOT IN ('archived','cancelled') GROUP BY 1 ORDER BY 1",
    ));
    const root = resolveBlueprintsRoot(repoRoot, exists);
    const loaded = loadStoriesForDirection(root);
    if (!loaded.ok) {
      return { ok: true, available: false, reason: loaded.error, root, dispositionCounts };
    }
    const rawRows = ledgerQuery(
      "SELECT change_id, phase, coalesce(blueprint_id,''), coalesce(disposition,''), coalesce(superseded_by,''), coalesce(target_story_hash,''), translate(encode(convert_to(coalesce(intent,''),'UTF8'),'base64'), E'\\n\\r', '') FROM changes WHERE phase NOT IN ('archived','cancelled') ORDER BY change_id",
    );
    if (!String(rawRows ?? "").trim()) {
      return { ok: true, available: false, reason: "changes_unreadable", root, dispositionCounts };
    }
    const rows = parseDirectionChangeRows(rawRows);
    const report = buildAlignReport({ changes: rows, storiesById: loaded.storiesById, now });
    return {
      ok: true,
      available: true,
      root: loaded.root,
      dispositionCounts,
      align: {
        ok: report.ok,
        strictOk: report.strictOk,
        counts: report.counts,
        errors: report.errors.slice(0, 30),
        warnings: report.warnings.slice(0, 30),
        staleRows: report.rows
          .filter((r) => r.errors.length > 0)
          .slice(0, 30)
          .map((r) => ({
            changeId: r.changeId,
            phase: r.phase,
            codes: [...new Set(r.errors.map((e) => e.code))],
            recommendation: r.recommended,
          })),
      },
    };
  });

  const resources = safeSection("resources", sectionErrors, () => {
    const [load1, load5, load15] = os.loadavg();
    const totalmem = os.totalmem();
    const freemem = os.freemem();
    const disk = parseDfLine(exec("df", ["-k", "/"], { timeout: 8000 }));
    return {
      ok: true,
      load1: Number(load1.toFixed(2)),
      load5: Number(load5.toFixed(2)),
      load15: Number(load15.toFixed(2)),
      cpuCount: os.cpus()?.length ?? null,
      totalmemBytes: totalmem,
      freememBytes: freemem,
      memFreePercent: totalmem > 0 ? Number(((freemem / totalmem) * 100).toFixed(1)) : null,
      uptimeSec: Math.round(os.uptime()),
      disk,
      processCount: psRows.length,
    };
  });

  const ci = safeSection("ci", sectionErrors, () => {
    const st = ageOfFile(ciStatePath, now);
    if (!st.exists) return { ok: true, stateFile: ciStatePath, exists: false, lastProcessed: null, progress: null, ageMs: null };
    let state = {};
    try { state = readJsonFile(ciStatePath); } catch { state = {}; }
    const progress = state?.progress ?? null;
    return {
      ok: true,
      stateFile: ciStatePath,
      exists: true,
      ageMs: st.ageMs,
      lastProcessed: state?.lastProcessed ?? null,
      progress: progress ? {
        sha: progress.sha ?? null,
        judgedCount: Array.isArray(progress.judged) ? progress.judged.length : 0,
      } : null,
    };
  });

  const errors = safeSection("errors", sectionErrors, () => {
    const logRows = [];
    let totalErrorLines = 0;
    let packNotFound = 0;
    let sourcesWithErrors = 0;
    const recent = [];
    for (const file of logPaths) {
      const existsFile = exists(file);
      const parsed = latestErrorLines(readTailText(file), { limit: 6 });
      totalErrorLines += parsed.errorCount;
      packNotFound += parsed.packNotFound;
      if (parsed.errors.length) sourcesWithErrors += 1;
      logRows.push({
        source: file,
        exists: existsFile,
        errorCount: parsed.errorCount,
        packNotFound: parsed.packNotFound,
        recentErrors: parsed.errors,
      });
      for (const line of parsed.errors.slice(-3)) recent.push({ source: file, line });
    }
    return {
      ok: true,
      logs: logRows,
      recent: recent.slice(-12),
      summary: { sourcesWithErrors, totalErrorLines, packNotFound },
    };
  });

  const snapshot = buildRuntimeSnapshot({
    now, slots, slotsError, plan, pump, services, tasks, changes, direction, resources, ci, errors,
  });
  if (sectionErrors.length) {
    snapshot.degraded = true;
    snapshot.sectionErrors = sectionErrors;
  }
  snapshot.repoRoot = repoRoot;
  return snapshot;
}

// ── 后台缓存 + worker 采集 ─────────────────────────────────────────────────

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createRuntimeCache({
  collect,
  ttlMs = RUNTIME_TTL_MS,
  staleMs = RUNTIME_STALE_MS,
  now = Date.now,
  autoStart = true,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
} = {}) {
  if (typeof collect !== "function") throw new TypeError("createRuntimeCache requires collect()");
  let current = null; // { snapshot, at }
  let pending = null;
  let lastError = null;

  const refresh = () => {
    if (pending) return pending;
    pending = Promise.resolve()
      .then(() => collect())
      .then((snapshot) => {
        current = { snapshot, at: now() };
        lastError = null;
        return current;
      })
      .catch((err) => {
        lastError = String(err?.message ?? err).slice(0, 300);
        return null;
      })
      .finally(() => { pending = null; });
    return pending;
  };
  const timer = autoStart ? setIntervalFn(() => { refresh(); }, ttlMs) : null;
  timer?.unref?.();

  const envelope = (entry) => {
    const ageMs = Math.max(0, now() - entry.at);
    return {
      snapshot: entry.snapshot,
      at: entry.at,
      ageMs,
      stale: ageMs > staleMs,
      refreshing: Boolean(pending),
    };
  };

  async function get({ waitMs = 20_000 } = {}) {
    if (current && now() - current.at <= ttlMs) return envelope(current);
    if (!current) {
      if (!pending) refresh();
      await Promise.race([pending ?? refresh(), sleep(waitMs)]);
      if (!current) throw new Error(lastError || "runtime_snapshot_not_ready");
      return envelope(current);
    }
    refresh(); // stale-while-revalidate：立即返回上一份，后台刷新
    return { ...envelope(current), stale: true };
  }

  function getCached() {
    return current ? envelope(current) : null;
  }

  function stop() {
    if (timer) clearIntervalFn(timer);
  }

  if (autoStart) refresh();
  return { get, refresh, getCached, stop };
}

export function createWorkerCollector({
  workerUrl = new URL("./tide-runtime-worker.mjs", import.meta.url),
  timeoutMs = 45_000,
  workerData = {},
} = {}) {
  return function collectInWorker() {
    return new Promise((resolve, reject) => {
      let settled = false;
      const worker = new Worker(workerUrl, {
        workerData,
        // Avoid inheriting --input-type/--eval flags that would break a file-based worker.
        execArgv: process.execArgv.filter((arg, i, arr) => !arg.startsWith("--input-type") && arr[i - 1] !== "--input-type" && !arg.startsWith("--eval")),
      });
      const timer = setTimeout(() => finish(new Error(`runtime worker timeout after ${timeoutMs}ms`)), timeoutMs);
      timer.unref?.();
      function finish(err, value) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { worker.terminate(); } catch { /* ignore */ }
        if (err) reject(err);
        else resolve(value);
      }
      worker.once("message", (msg) => {
        if (msg?.ok && msg.snapshot) finish(null, msg.snapshot);
        else finish(new Error(msg?.error || "runtime worker returned no snapshot"));
      });
      worker.once("error", (err) => finish(err));
      worker.once("exit", (code) => {
        if (!settled) finish(new Error(`runtime worker exited ${code}`));
      });
    });
  };
}

/** 把完整快照裁成 summary envelope（?view=summary），减少巡检 agent 的 token 消耗。 */
export function compactRuntimeResponse(envelope) {
  const snap = envelope.snapshot ?? {};
  return {
    ok: Boolean(snap.ok),
    schema: snap.schema ?? RUNTIME_SCHEMA,
    observedAt: snap.observedAt ?? null,
    ageMs: envelope.ageMs,
    stale: Boolean(envelope.stale),
    degraded: Boolean(snap.degraded),
    refreshing: Boolean(envelope.refreshing),
    sections: snap.sections ?? [],
    summary: snap.summary ?? null,
  };
}

/** 把完整快照附上缓存新鲜度（HTTP 响应直接用）。 */
export function freshRuntimeResponse(envelope) {
  const snap = envelope.snapshot ?? {};
  return {
    ...snap,
    ageMs: envelope.ageMs,
    stale: Boolean(envelope.stale),
    refreshing: Boolean(envelope.refreshing),
  };
}