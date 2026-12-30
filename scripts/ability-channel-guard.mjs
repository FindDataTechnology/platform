#!/usr/bin/env node
// ── ability-channel-guard ────────────────────────────────────────────────────
// Deterministic channel health guard: evaluates the current pointer version of
// each channel against promotion thresholds (contract samples/blocked rate and
// observed outcome samples/failure rate). Default is dry-run; `--apply` rolls a
// degraded channel back to its last known-good predecessor via
// store.autoRollbackChannel. No LLM, no network, no credentials.
//
// Usage:
//   node scripts/ability-channel-guard.mjs [--data-root <dir>] [--ability-id <id>]
//     [--channel <name>] [--window-days <n>] [--min-contract-samples <n>]
//     [--max-blocked-rate <0..1>] [--min-outcome-samples <n>]
//     [--max-failure-rate <0..1>] [--apply] [--fail-on-degraded] [--now <iso>]

import path from "node:path";
import { isScriptEntry } from "./lib/entrypoint.mjs";
import { abilityDataRoot } from "../lib/ability-runtime.js";
import { openFacetDatabase } from "../lib/facet-pg-store.js";
import { createAbilityStore } from "../lib/ability-store.js";

export const GUARD_SCHEMA = "ability-channel-guard-run/1";

export const USAGE = `Usage:
  node scripts/ability-channel-guard.mjs [options]

Options:
  --data-root <dir>             directory holding packs.db (default: FACET_DATA_ROOT / DATA_ROOT / data)
  --ability-id <id>             evaluate one ability (default: all abilities)
  --channel <name>              channel to guard (default: stable)
  --window-days <n>             health window in days (default: 30)
  --min-contract-samples <n>    require at least N windowed contract events (default: 0)
  --max-blocked-rate <0..1>     fail when windowed contract blocked rate exceeds threshold
  --min-outcome-samples <n>     require at least N observed execution outcomes (default: 0)
  --max-failure-rate <0..1>     fail when observed outcome failure rate exceeds threshold
  --apply                       auto-rollback degraded channels to last known-good version
  --fail-on-degraded            exit 2 when any channel remains degraded
  --now <iso>                   inject evaluation time (deterministic runs)
  --help                        show this help
`;

function usageError(message) {
  const err = new Error(message);
  err.code = "USAGE";
  return err;
}

export function parseArgs(argv = []) {
  const opts = {
    dataRoot: null, abilityId: null, channel: "stable", windowDays: null,
    minContractSamples: null, maxBlockedRate: null, minOutcomeSamples: null, maxFailureRate: null,
    apply: false, failOnDegraded: false, now: null, help: false,
  };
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
    if (flag === "--fail-on-degraded") { opts.failOnDegraded = true; continue; }
    if (flag === "--help") { opts.help = true; continue; }
    if (!["--data-root", "--ability-id", "--channel", "--window-days", "--min-contract-samples", "--max-blocked-rate", "--min-outcome-samples", "--max-failure-rate", "--now"].includes(flag)) {
      throw usageError(`unknown argument '${raw}'`);
    }
    if (value === null) {
      if (i + 1 >= argv.length) throw usageError(`flag ${flag} requires a value`);
      value = argv[i + 1];
      i += 1;
    }
    if (flag === "--data-root") opts.dataRoot = value.trim() || null;
    else if (flag === "--ability-id") opts.abilityId = value.trim() || null;
    else if (flag === "--channel") opts.channel = value.trim().toLowerCase() || "stable";
    else if (flag === "--now") opts.now = value.trim() || null;
    else {
      const n = Number(value);
      if (!Number.isFinite(n)) throw usageError(`${flag} requires a number`);
      if (flag === "--window-days") opts.windowDays = n;
      else if (flag === "--min-contract-samples") opts.minContractSamples = n;
      else if (flag === "--max-blocked-rate") opts.maxBlockedRate = n;
      else if (flag === "--min-outcome-samples") opts.minOutcomeSamples = n;
      else if (flag === "--max-failure-rate") opts.maxFailureRate = n;
    }
  }
  return opts;
}

export function policyFromOpts(opts) {
  const policy = {};
  if (opts.windowDays != null) policy.windowDays = opts.windowDays;
  if (opts.minContractSamples != null) policy.minContractSamples = opts.minContractSamples;
  if (opts.maxBlockedRate != null) policy.maxBlockedRate = opts.maxBlockedRate;
  if (opts.minOutcomeSamples != null) policy.minOutcomeSamples = opts.minOutcomeSamples;
  if (opts.maxFailureRate != null) policy.maxFailureRate = opts.maxFailureRate;
  return Object.keys(policy).length ? policy : null;
}

export function runChannelGuard({ store, abilityId = null, channel = "stable", policy = null, apply = false, now = null } = {}) {
  if (!store) throw new TypeError("runChannelGuard requires an ability store");
  const ids = abilityId ? [abilityId] : store.listAbilities().map((a) => a.id);
  const results = [];
  for (const id of ids) {
    try {
      const guard = store.evaluateChannelGuard({ abilityId: id, channel, policy, now });
      if (!guard.degraded) {
        results.push({ abilityId: id, channel, version: guard.version, healthy: true, degraded: false, rolledBack: false, guard });
        continue;
      }
      if (!apply) {
        results.push({ abilityId: id, channel, version: guard.version, healthy: false, degraded: true, rolledBack: false, guard });
        continue;
      }
      const rollback = store.autoRollbackChannel({ abilityId: id, channel, policy, now, actor: "ability-channel-guard" });
      results.push({
        abilityId: id,
        channel,
        version: guard.version,
        healthy: false,
        degraded: true,
        rolledBack: Boolean(rollback.rolledBack),
        rollbackReason: rollback.reason,
        rollback: rollback.rollback ?? null,
        guard,
      });
    } catch (err) {
      if (err?.code === "ABILITY_CHANNEL_NOT_SET" || err?.code === "ABILITY_NOT_FOUND") continue;
      results.push({ abilityId: id, channel, healthy: false, degraded: true, rolledBack: false, error: err?.message || String(err), code: err?.code || null });
    }
  }
  const degraded = results.filter((r) => r.degraded);
  const unresolved = degraded.filter((r) => r.degraded && !r.rolledBack);
  return {
    schema: GUARD_SCHEMA,
    channel,
    apply: Boolean(apply),
    total: results.length,
    healthy: results.filter((r) => r.healthy).length,
    degraded: degraded.length,
    rolledBack: results.filter((r) => r.rolledBack).length,
    unresolved: unresolved.length,
    ok: unresolved.length === 0,
    results,
  };
}

export async function main(argv = [], { log = (line) => console.log(line), logError = (line) => console.error(line) } = {}) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    logError(JSON.stringify({ ok: false, error: { code: "usage", message: err.message } }));
    return 2;
  }
  if (opts.help) {
    log(USAGE);
    return 0;
  }
  let db;
  try {
    const file = path.join(opts.dataRoot || abilityDataRoot(process.env), "packs.db");
    const opened = openFacetDatabase({ file, label: "packs" });
    db = opened.db;
    const store = createAbilityStore({ db });
    const summary = runChannelGuard({
      store,
      abilityId: opts.abilityId,
      channel: opts.channel,
      policy: policyFromOpts(opts),
      apply: opts.apply,
      now: opts.now,
    });
    log(JSON.stringify(summary));
    return opts.failOnDegraded && summary.unresolved > 0 ? 2 : 0;
  } catch (err) {
    logError(JSON.stringify({ ok: false, error: { code: String(err?.code || "guard_error").toLowerCase(), message: err?.message || String(err) } }));
    return 1;
  } finally {
    if (db && typeof db.close === "function") {
      try { db.close(); } catch { /* best-effort close */ }
    }
  }
}

if (isScriptEntry(import.meta.url)) {
  const code = await main(process.argv.slice(2));
  process.exit(code);
}