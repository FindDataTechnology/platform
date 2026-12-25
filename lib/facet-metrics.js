// ── Facet observability foundation (openspec: facet-observability-metrics) ──
//
// Facet owns the generic observation plane — collector registry, host
// collectors, daily snapshot store, history and baseline comparison. Tide (and
// any other component) owns only its domain metrics/exporter and plugs in as a
// collector; this module must not import tide-only modules.
//
// Node builtins only: this file is imported by the bundled Facet CLI and by
// node:test without a database or network.

import { existsSync, mkdirSync, readFileSync, renameSync, statfsSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { FACET_METRIC_LEVELS } from "./facet-metric-levels.js";
import { tideCollector } from "./facet-tide-collector.js";
import { facetPlatformCollector } from "./facet-platform-collector.js";
import { retroCollector } from "./facet-retro-collector.js";
import { blueprintProgressCollector } from "./facet-blueprint-collector.js";
import { capabilityLoopCollector } from "./facet-capability-collector.js";
import { commitmentCollector } from "./facet-commitment-collector.js";

export { FACET_METRIC_LEVELS };

export const FACET_METRICS_SCHEMA = "facet-metrics/v1";
export const FACET_METRICS_STORE_SCHEMA = "facet-metrics-store/v1";

const round = (n, digits = 2) => {
  if (!Number.isFinite(n)) return null;
  const f = 10 ** digits;
  return Math.round(n * f) / f;
};

// ── registry / collectors ───────────────────────────────────────────────────

export function createCollectorRegistry() {
  const collectors = new Map();
  return {
    register(def) {
      if (!def || typeof def !== "object") throw new Error("collector must be an object");
      if (!def.id || !/^[a-z0-9][a-z0-9._-]*$/i.test(String(def.id))) {
        throw new Error(`collector id is required (got ${JSON.stringify(def.id)})`);
      }
      if (typeof def.collect !== "function") throw new Error(`collector ${def.id}: collect() is required`);
      collectors.set(def.id, { id: String(def.id), layer: def.layer ?? "L1-platform", title: def.title ?? String(def.id), description: def.description ?? "", collect: def.collect });
      return this;
    },
    get(id) {
      return collectors.get(id) ?? null;
    },
    list() {
      return [...collectors.values()].map(({ id, layer, title, description }) => ({ id, layer, title, description }));
    },
    async collect({ now = Date.now(), context = {} } = {}) {
      const out = [];
      for (const def of collectors.values()) {
        const startedAt = Date.now();
        try {
          const result = (await def.collect({ now, ...context })) ?? {};
          out.push({
            id: def.id,
            layer: def.layer,
            title: def.title,
            status: "ok",
            durationMs: Math.max(0, Date.now() - startedAt),
            metrics: result.metrics && typeof result.metrics === "object" ? result.metrics : {},
          });
        } catch (e) {
          out.push({
            id: def.id,
            layer: def.layer,
            title: def.title,
            status: "error",
            durationMs: Math.max(0, Date.now() - startedAt),
            metrics: {},
            error: String(e?.message ?? e),
          });
        }
      }
      return out;
    },
  };
}

/** L0 host collector: disk / memory / load / process. Read-only, no shelling out. */
export function hostCollector({ osModule = os, statfs = statfsSync, root = "/" } = {}) {
  return {
    id: "host",
    layer: FACET_METRIC_LEVELS.L0,
    title: "宿主机资源与进程",
    description: "根卷/内存/负载/进程 RSS（只读；无子进程）",
    collect() {
      const totalMem = osModule.totalmem();
      const freeMem = osModule.freemem();
      const [load1, load5, load15] = osModule.loadavg();
      let disk = null;
      let diskError = null;
      try {
        const st = statfs(root);
        const bsize = Number(st.bsize) || 0;
        const totalBytes = (Number(st.blocks) || 0) * bsize;
        const freeBytes = (Number(st.bavail ?? st.bfree) || 0) * bsize;
        if (totalBytes > 0) {
          const freePct = (freeBytes / totalBytes) * 100;
          disk = {
            path: root,
            totalBytes,
            freeBytes,
            freePct: round(freePct, 2),
            usedPct: round(100 - freePct, 2),
          };
        }
      } catch (e) {
        diskError = String(e?.message ?? e);
      }
      const metrics = {
        "host.disk_free_pct": { value: disk?.freePct ?? null, unit: "%", direction: "up", label: `根卷 ${root} 可用空间占比` },
        "host.disk_used_pct": { value: disk?.usedPct ?? null, unit: "%", direction: "down", label: `根卷 ${root} 使用率` },
        "host.mem_free_pct": { value: totalMem > 0 ? round((freeMem / totalMem) * 100, 2) : null, unit: "%", direction: "up", label: "内存空闲占比" },
        "host.load1": { value: round(load1, 2), unit: "load", direction: "down", label: "1 分钟系统负载" },
        "host.load5": { value: round(load5, 2), unit: "load", direction: "down", label: "5 分钟系统负载" },
        "host.load15": { value: round(load15, 2), unit: "load", direction: "down", label: "15 分钟系统负载" },
        "host.rss_bytes": { value: process.memoryUsage().rss, unit: "bytes", direction: "info", label: "采集进程 RSS" },
        "host.uptime_sec": { value: Math.round(osModule.uptime()), unit: "s", direction: "info", label: "系统运行时长" },
      };
      return { metrics: diskError ? { ...metrics, "host.disk_error": { value: diskError, unit: "text", direction: "info", label: "根卷采集错误" } } : metrics };
    },
  };
}

export function builtinRegistry(opts = {}) {
  return createCollectorRegistry()
    .register(hostCollector(opts))
    .register(facetPlatformCollector(opts.platform))
    .register(tideCollector(opts.tide))
    .register(retroCollector(opts.retro))
    .register(commitmentCollector(opts.commitment))
    .register(blueprintProgressCollector(opts.blueprint))
    .register(capabilityLoopCollector(opts.capability));
}

// ── time / snapshot assembly ────────────────────────────────────────────────

const dateParts = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Daily bucket in Asia/Shanghai: YYYY-MM-DD. */
export function bucketOf(ts = Date.now()) {
  const parts = Object.fromEntries(dateParts.formatToParts(new Date(ts)).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function bucketDayNumber(bucket) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(bucket ?? ""));
  if (!m) return null;
  return Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86_400_000);
}

export async function collectSnapshot({ registry = builtinRegistry(), now = Date.now(), context = {} } = {}) {
  const collectors = await registry.collect({ now, context });
  return {
    schema: FACET_METRICS_SCHEMA,
    bucket: bucketOf(now),
    takenAt: now,
    collectors,
  };
}

/** Flatten per-collector metric maps into one `id -> metric` map. */
export function flattenMetrics(snapshot) {
  const out = {};
  for (const c of snapshot?.collectors ?? []) {
    for (const [id, metric] of Object.entries(c?.metrics ?? {})) {
      if (!metric || typeof metric !== "object") continue;
      out[id] = { ...metric, collector: c.id, layer: c.layer };
    }
  }
  return out;
}

// ── baseline comparison (pure) ──────────────────────────────────────────────

export function median(values) {
  const xs = values.filter((v) => Number.isFinite(Number(v))).map(Number).sort((a, b) => a - b);
  if (xs.length === 0) return null;
  const mid = Math.floor(xs.length / 2);
  return xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;
}

/**
 * Baseline of each metric = median over prior `days` daily buckets in history
 * (strictly before excludeBucket). Fewer than `minSamples` → insufficient.
 */
export function baselineOf(history, { excludeBucket = null, days = 7, minSamples = 3 } = {}) {
  const currentDay = bucketDayNumber(excludeBucket);
  const prior = (Array.isArray(history) ? history : []).filter((s) => {
    const b = s?.bucket;
    if (!b || (excludeBucket && b >= excludeBucket)) return false;
    if (currentDay == null) return true;
    const d = bucketDayNumber(b);
    return d != null && currentDay - d >= 1 && currentDay - d <= days;
  });
  const ids = new Set();
  for (const s of prior) for (const id of Object.keys(flattenMetrics(s))) ids.add(id);
  const out = {};
  for (const id of ids) {
    const values = prior
      .map((s) => flattenMetrics(s)[id]?.value)
      .filter((v) => v != null && Number.isFinite(Number(v)));
    const samples = values.length;
    const value = samples >= minSamples ? median(values) : null;
    out[id] = { value, samples, sufficient: samples >= minSamples };
  }
  return out;
}

export function verdictOf({ current, baseline, direction, regressionPct = 30 }) {
  if (direction === "info") return "info";
  if (baseline == null || !Number.isFinite(Number(baseline)) || Number(baseline) === 0) return "no-baseline";
  if (!Number.isFinite(Number(current))) return "insufficient-samples";
  const deltaPct = ((Number(current) - Number(baseline)) / Math.abs(Number(baseline))) * 100;
  const worse = direction === "up" ? deltaPct <= -regressionPct : deltaPct >= regressionPct;
  const better = direction === "up" ? deltaPct >= regressionPct : deltaPct <= -regressionPct;
  return worse ? "worse" : better ? "better" : "ok";
}

export function compareSnapshotToBaseline(snapshot, history, { days = 7, minSamples = 3, regressionPct = 30 } = {}) {
  const current = flattenMetrics(snapshot);
  const baseline = baselineOf(history, { excludeBucket: snapshot?.bucket ?? null, days, minSamples });
  const rows = [];
  for (const [id, m] of Object.entries(current)) {
    const b = baseline[id];
    const baseValue = b?.sufficient ? b.value : null;
    let verdict;
    if (m.direction === "info") verdict = "info";
    else if (m.value == null) verdict = "insufficient-samples";
    else if (!b || !b.sufficient) verdict = "insufficient-samples";
    else verdict = verdictOf({ current: m.value, baseline: baseValue, direction: m.direction ?? "info", regressionPct });
    const deltaPct = baseValue && Number.isFinite(Number(m.value))
      ? round(((Number(m.value) - Number(baseValue)) / Math.abs(Number(baseValue))) * 100, 1)
      : null;
    rows.push({
      id,
      label: m.label ?? id,
      unit: m.unit ?? "",
      direction: m.direction ?? "info",
      current: m.value,
      baseline: baseValue,
      samples: b?.samples ?? 0,
      deltaPct,
      verdict,
    });
  }
  rows.sort((a, b) => a.id.localeCompare(b.id));
  return { rows, alarms: rows.filter((r) => r.verdict === "worse") };
}

// ── local snapshot store (daily bucket keyed; atomic replace; retention) ────

export function defaultStorePath({ facetHome = process.env.FACET_HOME, home = os.homedir() } = {}) {
  return path.join(String(facetHome || home), ".facet", "metrics", "snapshots.json");
}

export function loadSnapshotStore(storePath) {
  if (!storePath || !existsSync(storePath)) {
    return { schema: FACET_METRICS_STORE_SCHEMA, snapshots: [] };
  }
  try {
    const parsed = JSON.parse(readFileSync(storePath, "utf8"));
    const snapshots = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.snapshots) ? parsed.snapshots : [];
    return { schema: FACET_METRICS_STORE_SCHEMA, snapshots };
  } catch (e) {
    throw new Error(`metrics store unreadable: ${storePath} (${String(e?.message ?? e)})`);
  }
}

export function saveSnapshotStore(storePath, store) {
  const dir = path.dirname(storePath);
  mkdirSync(dir, { recursive: true });
  const tmp = `${storePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify({ schema: FACET_METRICS_STORE_SCHEMA, snapshots: store.snapshots ?? [] }), "utf8");
  renameSync(tmp, storePath);
}

export function upsertSnapshot(storePath, snapshot, { maxSnapshots = 400 } = {}) {
  const store = loadSnapshotStore(storePath);
  const byBucket = new Map(store.snapshots.map((s) => [s.bucket, s]));
  byBucket.set(snapshot.bucket, snapshot);
  const snapshots = [...byBucket.values()].sort((a, b) => String(a.bucket).localeCompare(String(b.bucket))).slice(-Math.max(1, maxSnapshots));
  saveSnapshotStore(storePath, { schema: FACET_METRICS_STORE_SCHEMA, snapshots });
  return { ok: true, bucket: snapshot.bucket, total: snapshots.length, storePath };
}

export function listSnapshots(storePath, { days = null, now = Date.now() } = {}) {
  const store = loadSnapshotStore(storePath);
  let snapshots = store.snapshots.slice();
  if (days != null && Number.isFinite(Number(days))) {
    const today = bucketDayNumber(bucketOf(now));
    const n = Math.max(0, Number(days));
    snapshots = snapshots.filter((s) => {
      const d = bucketDayNumber(s.bucket);
      return d != null && today - d <= n;
    });
  }
  return snapshots.sort((a, b) => String(a.bucket).localeCompare(String(b.bucket)));
}