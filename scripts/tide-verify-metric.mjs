#!/usr/bin/env node
// Record a metric-assertion evidence file from FACET's metric layer.
//
//   node scripts/tide-verify-metric.mjs \
//     --change <change-id> --workspace <dir> \
//     --metric tide.done_cards --op gte --threshold 1 \
//     [--max-age-sec 86400] [--snapshot <file|store>] [--store <facet-metrics-store>] [--json]
//
// Default source is a fresh deterministic collector snapshot (no LLM calls).
// `--snapshot <file>` / `--store <file>` reuse an existing facet-metrics snapshot
// (single snapshot JSON, or a store `{snapshots:[...]}` — latest is used).
// The command writes:
//   openspec/changes/<change>/notes/verify-evidence/metrics/<metric>.json
//   openspec/changes/<change>/notes/verify-evidence/metrics/<metric>.snapshot.json
// and exits 0 when the assertion holds against the recorded snapshot, 1 when it
// does not (evidence is still written so the gate can explain the failure),
// 2 on usage/IO errors.

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { collectSnapshot, builtinRegistry, loadSnapshotStore } from "../lib/facet-metrics.js";
import {
  METRIC_ASSERTION_KIND,
  recordMetricEvidence,
} from "../lib/verify-metric-evidence.js";

function parse(argv) {
  const has = (name) => argv.includes(`--${name}`);
  const value = (name, fallback = null) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 && argv[i + 1] != null && !argv[i + 1].startsWith("--") ? argv[i + 1] : fallback;
  };
  const positionals = argv.filter((a, i) => !a.startsWith("--") && !(argv[i - 1] ?? "").startsWith("--"));
  return { has, value, positionals };
}

function latestSnapshotOf(filePath) {
  const parsed = JSON.parse(readFileSync(filePath, "utf8"));
  if (Array.isArray(parsed?.snapshots)) {
    if (parsed.snapshots.length === 0) throw new Error(`metrics store has no snapshots: ${filePath}`);
    return parsed.snapshots.at(-1);
  }
  return parsed;
}

function fail(message, code = 2, json = false) {
  if (json) console.log(JSON.stringify({ ok: false, code, error: message }));
  else console.error(`tide-verify-metric: ${message}`);
  return code;
}

async function main(argv = process.argv.slice(2)) {
  const { has, value, positionals } = parse(argv);
  const json = has("json");
  const sub = positionals[0] && !["record", "capture", "check"].includes(positionals[0]) ? positionals[0] : "record";
  if (has("help") || sub === "help" || (positionals[0] && !["record", "capture", "check"].includes(positionals[0]))) {
    if (has("help") || positionals[0] === "help") {
      console.log("usage: node scripts/tide-verify-metric.mjs --change <id> --workspace <dir> --metric <id> --op <gt|gte|lt|lte|eq|neq> --threshold <n> [--max-age-sec N] [--snapshot FILE] [--store FILE] [--json]");
      return 0;
    }
  }
  const changeId = value("change");
  const workspace = path.resolve(value("workspace", process.cwd()));
  const metric = value("metric");
  const op = value("op");
  const thresholdRaw = value("threshold");
  if (!changeId) return fail("--change <change-id> is required", 2, json);
  if (!metric) return fail("--metric <metric-id> is required", 2, json);
  if (!op) return fail("--op <gt|gte|lt|lte|eq|neq> is required", 2, json);
  if (thresholdRaw === null) return fail("--threshold <number> is required", 2, json);
  if (!existsSync(workspace)) return fail(`workspace does not exist: ${workspace}`, 2, json);

  let now = Date.now();
  const nowRaw = value("now");
  if (nowRaw) {
    const ms = /^\d+$/.test(nowRaw) ? Number(nowRaw) : Date.parse(nowRaw);
    if (!Number.isFinite(ms)) return fail(`--now is not a timestamp or epoch ms: ${nowRaw}`, 2, json);
    now = ms;
  }

  let snapshot;
  let snapshotSource;
  try {
    const snapshotFile = value("snapshot");
    const storeFile = value("store");
    if (snapshotFile) {
      if (!existsSync(snapshotFile)) return fail(`snapshot file missing: ${snapshotFile}`, 2, json);
      snapshot = latestSnapshotOf(snapshotFile);
      snapshotSource = `snapshot:${path.basename(snapshotFile)}`;
    } else if (storeFile) {
      if (!existsSync(storeFile)) return fail(`metrics store missing: ${storeFile}`, 2, json);
      const store = loadSnapshotStore(storeFile);
      if (store.snapshots.length === 0) return fail(`metrics store has no snapshots: ${storeFile}`, 2, json);
      snapshot = store.snapshots.at(-1);
      snapshotSource = `store:${path.basename(storeFile)}`;
    } else {
      snapshot = await collectSnapshot({ registry: builtinRegistry(), now });
      snapshotSource = "live-collectors";
    }
  } catch (err) {
    return fail(`failed to load metric snapshot: ${err?.message ?? err}`, 2, json);
  }

  let evidence = value("evidence");
  if (evidence && path.isAbsolute(evidence)) {
    const rel = path.relative(workspace, evidence);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return fail("--evidence must be a path inside --workspace", 2, json);
    evidence = rel;
  }
  const maxAgeRaw = value("max-age-sec");
  const assertion = {
    id: value("id"),
    kind: METRIC_ASSERTION_KIND,
    metric,
    op,
    threshold: Number(thresholdRaw),
    ...(maxAgeRaw !== null ? { maxAgeSec: Number(maxAgeRaw) } : {}),
    ...(evidence ? { evidence } : {}),
  };
  const recorded = recordMetricEvidence({ workspace, changeId, assertion, snapshot, now });
  if (!recorded.evidence || recorded.code === "ASSERTION_INVALID" || recorded.code === "EVIDENCE_PATH_UNSAFE" || recorded.code === "METRIC_MISSING" || recorded.code === "METRIC_VALUE_UNAVAILABLE" || recorded.code === "SNAPSHOT_INVALID") {
    return fail((recorded.errors ?? ["failed to record metric evidence"]).join("; "), 2, json);
  }
  const payload = {
    ok: recorded.ok === true,
    changeId,
    metric,
    op,
    threshold: assertion.threshold,
    snapshotSource,
    evidence: recorded.evidence,
    evidencePath: recorded.absPath,
    snapshotPath: path.resolve(workspace, recorded.snapshotFile),
    gate: recorded.gate,
  };
  if (json) console.log(JSON.stringify(payload, null, 2));
  else {
    const status = payload.ok ? "PASS" : "FAIL";
    console.log(`metric-assertion ${status}: ${recorded.gate?.detail ?? payload.evidence?.metric}`);
    console.log(`  evidence: ${recorded.absPath}`);
    console.log(`  snapshot: ${path.resolve(workspace, recorded.snapshotFile)} (${snapshotSource})`);
  }
  return payload.ok ? 0 : 1;
}

main().then((code) => { process.exitCode = code; }).catch((err) => {
  console.error(`tide-verify-metric: ${err?.stack ?? err}`);
  process.exitCode = 2;
});
