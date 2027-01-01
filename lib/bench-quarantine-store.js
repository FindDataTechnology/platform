// ── Bench quarantine ledger store ────────────────────────────────────────────
//
// The pure rules live in lib/bench-batch-quarantine.js; this module is the
// small persistence layer so a quarantine (and its review revocation) survives
// across MCP calls and remains queryable:
//
//   BENCH_QUARANTINE_LEDGER   explicit ledger file path (default
//                             ~/.facet/bench-batch-quarantine.json)
//
// The file is an append-only event ledger (never rewritten to erase history):
//   { schema: "bench-batch-quarantine/v1", events: [ ... ] }
//
// Honest failures: a corrupt ledger file throws instead of being reset to an
// empty one — silently dropping quarantine records would let a known-bad
// batch back into the domain summary. A missing file is a real empty ledger.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  batchQuarantineStatus,
  listQuarantineStates,
  normalizeQuarantineLedger,
  quarantineBatch,
  revokeBatchQuarantine,
  summarizeBenchDomains,
} from "./bench-batch-quarantine.js";

export const BENCH_QUARANTINE_LEDGER_ENV = "BENCH_QUARANTINE_LEDGER";
export const DEFAULT_LEDGER_RELATIVE_PATH = path.join(
  ".facet",
  "bench-batch-quarantine.json",
);

/**
 * Resolve the ledger file path. Accepts `opts` as a string path or an object
 * `{ path?, env? }`. Explicit path > env BENCH_QUARANTINE_LEDGER > home default.
 */
export function resolveQuarantineLedgerPath(opts = {}) {
  if (typeof opts === "string") {
    const p = opts.trim();
    if (p) return path.resolve(p);
  }
  const options = opts && typeof opts === "object" ? opts : {};
  const env = options.env ?? process.env;
  const explicit = String(
    options.path ?? env?.[BENCH_QUARANTINE_LEDGER_ENV] ?? "",
  ).trim();
  if (explicit) return path.resolve(explicit);
  const home = String(env?.HOME || os.homedir());
  return path.join(home, DEFAULT_LEDGER_RELATIVE_PATH);
}

/**
 * Read and normalise the ledger. Missing file → empty ledger; unreadable /
 * malformed file → throw (fail closed).
 */
export function readQuarantineLedger(opts = {}) {
  const file = resolveQuarantineLedgerPath(opts);
  if (!fs.existsSync(file)) return normalizeQuarantineLedger([]);
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    throw new Error(
      `bench quarantine ledger unreadable at ${file}: ${err?.message || err}`,
    );
  }
  if (!text.trim()) return normalizeQuarantineLedger([]);
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (err) {
    throw new Error(
      `bench quarantine ledger at ${file} is not valid JSON: ${err?.message || err}`,
    );
  }
  try {
    return normalizeQuarantineLedger(doc);
  } catch (err) {
    throw new Error(
      `bench quarantine ledger at ${file} is invalid: ${err?.message || err}`,
    );
  }
}

/** Atomic write: temp file in the same directory, then rename over the target. */
export function writeQuarantineLedger(ledgerInput, opts = {}) {
  const file = resolveQuarantineLedgerPath(opts);
  const ledger = normalizeQuarantineLedger(ledgerInput);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random()
    .toString(16)
    .slice(2)}.tmp`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(ledger, null, 2)}\n`, "utf8");
    fs.renameSync(tmp, file);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // best-effort cleanup only; surface the original write failure
    }
    throw err;
  }
  return { ledger, path: file };
}

function receiptFromStore(ledger, batchId, file) {
  const status = batchQuarantineStatus(ledger, batchId);
  return {
    ledger,
    event: ledger.events[ledger.events.length - 1] ?? null,
    status,
    path: file,
  };
}

/**
 * Mark a batch quarantined (acc-bench-q-1) and persist the event.
 * Returns `{ ledger, event, status, path }`.
 */
export function markBatchQuarantinedInStore(input = {}, opts = {}) {
  const file = resolveQuarantineLedgerPath(opts);
  const current = readQuarantineLedger({ path: file });
  const next = quarantineBatch(current, input);
  writeQuarantineLedger(next, { path: file });
  const batchId = input.batchId ?? input.batch_id ?? input.id;
  return receiptFromStore(next, batchId, file);
}

/**
 * Review and revoke a batch's quarantine (acc-bench-q-2) and persist the
 * revocation event. Returns `{ ledger, event, status, path }`.
 */
export function revokeBatchQuarantineInStore(input = {}, opts = {}) {
  const file = resolveQuarantineLedgerPath(opts);
  const current = readQuarantineLedger({ path: file });
  const next = revokeBatchQuarantine(current, input);
  writeQuarantineLedger(next, { path: file });
  const batchId = input.batchId ?? input.batch_id ?? input.id;
  return receiptFromStore(next, batchId, file);
}

export function getBatchQuarantineStatus(batchId, opts = {}) {
  return batchQuarantineStatus(readQuarantineLedger(opts), batchId);
}

export function listStoredQuarantineStates(opts = {}) {
  const ledger = readQuarantineLedger(opts);
  return {
    ledger,
    states: listQuarantineStates(ledger),
  };
}

/** Domain summary computed against the persisted quarantine ledger. */
export function summarizeDomainsFromStore(rawRows, opts = {}) {
  const ledger = readQuarantineLedger(opts);
  return summarizeBenchDomains(rawRows, ledger, {
    defaultDomain: opts.defaultDomain ?? null,
  });
}