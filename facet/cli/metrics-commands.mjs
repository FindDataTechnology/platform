// ── facet metrics: generic observation command family ───────────────────────
//
// openspec: facet-observability-metrics. Facet owns the generic store / runner;
// component domain collectors register into the same registry (Tide's exporter
// is one such collector, never a second monitoring stack).

import {
  builtinRegistry,
  collectSnapshot,
  compareSnapshotToBaseline,
  defaultStorePath,
  flattenMetrics,
  listSnapshots,
  upsertSnapshot,
} from "../../lib/facet-metrics.js";

function parse(argv) {
  const has = (name) => argv.includes(`--${name}`);
  const value = (name, fallback = null) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 && argv[i + 1] != null ? argv[i + 1] : fallback;
  };
  const positionals = argv.filter((a, i) => !a.startsWith("--") && !(argv[i - 1] ?? "").startsWith("--"));
  return { has, value, positionals };
}

function storePathOf(value) {
  return value || process.env.FACET_METRICS_STORE || defaultStorePath();
}

export async function metricsCollectors({ json = false, registry = builtinRegistry() } = {}) {
  const collectors = registry.list();
  if (json) {
    console.log(JSON.stringify({ ok: true, collectors }));
    return 0;
  }
  console.log("facet metrics collectors");
  for (const c of collectors) console.log(`  ${c.id}  [${c.layer}]  ${c.title}`);
  return 0;
}

export async function metricsSnapshot({
  json = false,
  storePath = null,
  registry = builtinRegistry(),
  now = Date.now(),
  retention = 400,
} = {}) {
  const store = storePathOf(storePath);
  const snapshot = await collectSnapshot({ registry, now });
  const result = upsertSnapshot(store, snapshot, { maxSnapshots: Number(retention) || 400 });
  if (json) {
    console.log(JSON.stringify({ ok: true, bucket: snapshot.bucket, takenAt: snapshot.takenAt, store, total: result.total, collectors: snapshot.collectors }, null, 2));
    return 0;
  }
  console.log(`facet metrics snapshot · bucket=${snapshot.bucket} · store=${store}`);
  for (const c of snapshot.collectors) {
    console.log(`  ${c.status === "ok" ? "✓" : "✗"} ${c.id} [${c.layer}] ${c.status}${c.error ? ` — ${c.error}` : ""}`);
    for (const [id, m] of Object.entries(c.metrics ?? {})) {
      console.log(`    ${id} = ${m.value}${m.unit ? ` ${m.unit}` : ""}`);
    }
  }
  return 0;
}

export function metricsHistory({ json = false, storePath = null, days = 14, now = Date.now() } = {}) {
  const store = storePathOf(storePath);
  const snapshots = listSnapshots(store, { days: Number(days), now });
  if (json) {
    console.log(JSON.stringify({ ok: true, store, days: Number(days), snapshots }, null, 2));
    return 0;
  }
  console.log(`facet metrics history · last ${days}d · ${snapshots.length} snapshot(s) · store=${store}`);
  for (const s of snapshots) {
    const flat = flattenMetrics(s);
    const ok = (s.collectors ?? []).filter((c) => c.status === "ok").length;
    const total = (s.collectors ?? []).length;
    console.log(`  ${s.bucket}  takenAt=${new Date(s.takenAt).toISOString()}  collectors=${ok}/${total}  metrics=${Object.keys(flat).length}`);
  }
  return 0;
}

export function metricsShow({ json = false, storePath = null, now = Date.now(), days = 7, minSamples = 3, regressionPct = 30 } = {}) {
  const store = storePathOf(storePath);
  const snapshots = listSnapshots(store, { now });
  if (snapshots.length === 0) {
    const payload = { ok: false, code: "NO_SNAPSHOT", message: `无快照：${store} 里还没有快照——先跑 facet metrics snapshot`, store };
    if (json) console.log(JSON.stringify(payload));
    else console.log(payload.message);
    return 1;
  }
  const latest = snapshots.at(-1);
  const report = compareSnapshotToBaseline(latest, snapshots, {
    days: Number(days) || 7,
    minSamples: Number(minSamples) || 3,
    regressionPct: Number(regressionPct) || 30,
  });
  const payload = {
    ok: true,
    store,
    bucket: latest.bucket,
    takenAt: latest.takenAt,
    baseline: { excludeBucket: latest.bucket, days: Number(days) || 7, minSamples: Number(minSamples) || 3 },
    rows: report.rows,
    alarms: report.alarms,
  };
  if (json) {
    console.log(JSON.stringify(payload, null, 2));
    return 0;
  }
  console.log(`facet metrics show · bucket=${latest.bucket} · baseline=${payload.baseline.days}d median (minSamples=${payload.baseline.minSamples})`);
  console.log("  metric                          current      baseline     Δ%      verdict");
  for (const r of report.rows) {
    const cur = r.current == null ? "—" : String(r.current);
    const base = r.baseline == null ? "—" : String(r.baseline);
    const delta = r.deltaPct == null ? "—" : `${r.deltaPct > 0 ? "+" : ""}${r.deltaPct}%`;
    console.log(`  ${r.id.padEnd(30)}  ${cur.padEnd(11)}  ${base.padEnd(11)}  ${delta.padEnd(6)}  ${r.verdict}`);
  }
  if (report.alarms.length > 0) console.log(`  ⚠ regression alarms: ${report.alarms.map((r) => r.id).join(", ")}`);
  return 0;
}

export async function metricsMain(argv = [], deps = {}) {
  const { has, value, positionals } = parse(argv);
  const sub = positionals[0] ?? "help";
  const json = has("json");
  const storePath = storePathOf(value("store", null));
  if (sub === "collectors") return metricsCollectors({ json, registry: deps.registry ?? builtinRegistry() });
  if (sub === "snapshot") {
    return metricsSnapshot({
      json,
      storePath,
      registry: deps.registry ?? builtinRegistry(),
      now: deps.now ?? Date.now(),
      retention: value("retention", 400),
    });
  }
  if (sub === "history") return metricsHistory({ json, storePath, days: value("days", 14), now: deps.now ?? Date.now() });
  if (sub === "show") {
    return metricsShow({
      json,
      storePath,
      now: deps.now ?? Date.now(),
      days: value("days", 7),
      minSamples: value("min-samples", 3),
      regressionPct: value("regression-pct", 30),
    });
  }
  console.error("usage: facet metrics <collectors|snapshot|show|history> [--json] [--store <path>] [--days N]");
  return 2;
}