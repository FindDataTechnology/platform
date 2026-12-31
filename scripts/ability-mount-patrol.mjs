#!/usr/bin/env node
// ── ability-mount-patrol ─────────────────────────────────────────────────────
// Deterministic mount drift patrol: reads the ability registry, compares every
// mount snapshot against the current stable pointers, and optionally refreshes
// drifting mounts. No LLM calls, no network, no external credentials.
//
// Usage:
//   node scripts/ability-mount-patrol.mjs [--data-root <dir>] [--limit <n>]
//     [--apply] [--fail-on-anomaly] [--json]
//
// Default is dry-run: it reports which mounts are stale / would change and
// writes nothing. `--apply` refreshes mounts via the same store path exposed by
// POST /api/abilities/mounts/refresh. Exit 0 on a completed scan; exit 2 when
// `--fail-on-anomaly` is passed and stale/retained/failed results are present;
// exit 1 on execution errors.

import fs from "node:fs";
import path from "node:path";
import { isScriptEntry } from "./lib/entrypoint.mjs";
import { abilityDataRoot } from "../lib/ability-runtime.js";
import { openFacetDatabase } from "../lib/facet-pg-store.js";
import { createAbilityStore } from "../lib/ability-store.js";

const SCRIPT_NAME = "ability-mount-patrol.mjs";
export const PATROL_SCHEMA = "ability-mount-patrol/1";

export const USAGE = `Usage:
  node scripts/ability-mount-patrol.mjs [options]

Options:
  --data-root <dir>     directory holding packs.db (default: FACET_DATA_ROOT / DATA_ROOT / data)
  --limit <n>           max mounts refreshed per run (default: 500, max: 500)
  --apply               execute the refresh (default: dry-run preview, no writes)
  --fail-on-anomaly     exit 2 when stale mounts, retained snapshots, or failures remain
  --json                print structured JSON (default)
  --help                show this help
`;

function fail(message) {
  throw new Error(message);
}

export function parseArgs(argv = []) {
  const opts = { dataRoot: null, limit: 500, apply: false, failOnAnomaly: false, json: true, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const raw = argv[i];
    if (typeof raw !== "string" || !raw) continue;
    let flag = raw;
    let value = null;
    const eq = raw.indexOf("=");
    if (raw.startsWith("--") && eq > 0) {
      flag = raw.slice(0, eq);
      value = raw.slice(eq + 1);
    }
    if (flag === "--apply") { opts.apply = true; continue; }
    if (flag === "--fail-on-anomaly") { opts.failOnAnomaly = true; continue; }
    if (flag === "--json") { opts.json = true; continue; }
    if (flag === "--help") { opts.help = true; continue; }
    if (flag !== "--data-root" && flag !== "--limit") fail(`unknown argument '${raw}'`);
    if (value === null) {
      if (i + 1 >= argv.length) fail(`flag ${flag} requires a value`);
      value = argv[i + 1];
      i += 1;
    }
    if (flag === "--data-root") {
      if (!value.trim()) fail("--data-root requires a non-empty directory");
      opts.dataRoot = value.trim();
    } else {
      const n = Number(value);
      if (!Number.isFinite(n) || n < 1) fail("--limit requires a positive integer");
      opts.limit = Math.min(500, Math.floor(n));
    }
  }
  return opts;
}

export function runMountPatrol({ store, apply = false, limit = 500, now = null } = {}) {
  if (!store) throw new TypeError("runMountPatrol requires an ability store");
  const cap = Math.max(1, Math.min(500, Math.floor(Number(limit) || 500)));
  const before = store.getStats(now ? { now } : {});
  const refresh = store.refreshMounts({ dryRun: !apply, limit: cap });
  const after = apply ? store.getStats(now ? { now } : {}) : before;
  const retainedEvents = Number(after?.mountEvents?.byKind?.retained || 0);
  const failedCount = Array.isArray(refresh.failed) ? refresh.failed.length : 0;
  const anomaly = Number(before.mounts.stale || 0) > 0 || retainedEvents > 0 || failedCount > 0 || Number(refresh.retained || 0) > 0;
  return {
    schema: PATROL_SCHEMA,
    dryRun: !apply,
    checkedAt: now || new Date().toISOString(),
    limit: cap,
    mounts: {
      total: before.mounts.total,
      staleBefore: before.mounts.stale,
      staleAfter: after.mounts.stale,
    },
    refresh,
    retainedEvents,
    anomaly,
    ok: failedCount === 0,
  };
}

export function main(argv = process.argv.slice(2), io = {}) {
  const stdout = io.stdout || process.stdout;
  const stderr = io.stderr || process.stderr;
  const env = io.env || process.env;
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    stderr.write(`ability-mount-patrol: ${err.message}\n`);
    return 1;
  }
  if (opts.help) {
    stdout.write(USAGE);
    return 0;
  }
  let dbHandle = null;
  try {
    const dataRoot = opts.dataRoot ? path.resolve(opts.dataRoot) : abilityDataRoot(env);
    const file = path.join(dataRoot, "packs.db");
    if (!fs.existsSync(file)) fail(`packs.db not found under '${dataRoot}'`);
    const opened = openFacetDatabase({ file, label: "packs", env });
    dbHandle = opened;
    const store = createAbilityStore({ db: opened.db });
    const result = runMountPatrol({ store, apply: opts.apply, limit: opts.limit });
    stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (opts.failOnAnomaly && result.anomaly) return 2;
    return 0;
  } catch (err) {
    stderr.write(`ability-mount-patrol: ${err.message}\n`);
    return 1;
  } finally {
    try { dbHandle?.db?.close?.(); } catch { /* ignore */ }
  }
}

if (isScriptEntry(SCRIPT_NAME, import.meta.url, process.argv[1])) {
  process.exitCode = main();
}
