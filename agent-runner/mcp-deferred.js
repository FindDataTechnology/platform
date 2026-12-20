// ── Post-ready deferred MCP mount (openspec: deferred-mcp-mount-after-ready) ──
//
// The core tier's bargain: the first write carries only the core startup set so
// the child is ready fast, and the REST is written after ready — through the
// same `deferredTier` write the cell path has used since copilot-cold-boot D2.
// This module is the runner path's lifecycle half:
//
//   write full patch (deferred budgets) → deliver (hot-swap OR rebuild) →
//   re-read the child's tool registry (the ONLY roster evidence).
//
// Why the registry read is mandatory: on 2026-12-08 the cell wrote a 27-entry
// patch and logged `deferred 20 server(s) written and child restarted`, while
// the child published 11 servers — "written" and "mounted" were two different
// facts and only the registry knows the second one. So the deferred phase ends
// with a count: core mounted / core declared, deferred mounted / deferred
// declared, and every declared server that did not reach the roster is NAMED.
//
// Nothing here throws into the spawn: the core set is already serving, so a
// failed deferred write/rebuild degrades to "non-core stays absent, loudly",
// never to a dead child. The caller logs the returned outcome.

import { unregisteredServers } from "../lib/wake-metrics.js";
import { writeDeferredMcpPatch } from "./compose.js";

const DEFAULT_SETTLE_MS = 15_000;
const DEFAULT_POLL_MS = 1_000;
const WRITE_ATTEMPTS = 3;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Pure count split for the roster evidence. Accepts the registry read in both
 * shapes the child emits (server keys and raw `mcp__<server>__tool` names).
 * Returns per-set declared/mounted/missing plus the union, so the caller can
 * print "core + mounted deferred" without re-deriving it.
 */
export function rosterCounts({ coreNames = [], deferredNames = [], registered = [] } = {}) {
  const mountedNames = new Set((registered || []).map(String));
  const declared = [...new Set([...coreNames, ...deferredNames].map(String).filter(Boolean))];
  const missing = unregisteredServers(declared, [...mountedNames]);
  const missingSet = new Set(missing);
  const set = (names) => {
    const list = [...new Set((names || []).map(String).filter(Boolean))];
    return { declared: list.length, mounted: list.filter((n) => !missingSet.has(n)).length, missing: list.filter((n) => missingSet.has(n)) };
  };
  const core = set(coreNames);
  const deferred = set(deferredNames);
  return {
    core,
    deferred,
    total: { declared: declared.length, mounted: declared.length - missing.length, missing },
  };
}

/** One log line for the counts; null when nothing was declared (nothing to claim). */
export function formatRosterLine(counts) {
  if (!counts || counts.total.declared === 0) return null;
  const base = `deferred-mcp roster: core=${counts.core.mounted}/${counts.core.declared} deferred=${counts.deferred.mounted}/${counts.deferred.declared} total=${counts.total.mounted}/${counts.total.declared}`;
  if (counts.total.missing.length === 0) return base;
  return `${base} — not in registry: ${counts.total.missing.join(", ")}`;
}

// Connect-state detail for a declared-but-absent server: `failed`/`reconnecting`
// with a lastError is a CONNECT problem; no connectState at all means the child
// never instantiated the client (a patch problem). The distinction is the
// difference between "the endpoint is down" and "the entry never mounted".
export function describeMissingState(missing, connectState = {}) {
  return (missing || []).map((name) => {
    const s = connectState?.[name];
    if (!s) return `${name}=no-client`;
    return `${name}=${s.state ?? "unknown"}${s.lastError ? ` (${String(s.lastError).slice(0, 120)})` : ""}`;
  });
}

/**
 * Write the full patch, deliver it, then prove the roster from the child.
 *
 * `plan` is the materialization's `deferredMcp`:
 *   { patchPath, entries, coreNames, deferredNames, delivery: "restart" | "hotswap" }
 * `rebuild` is the in-place child restart (required for delivery "restart").
 * `toolRegistry` reads `{ byServer, connectState }` from the live child.
 *
 * Returns { ok, delivery, written, roster, error? }. Never throws: a caller
 * awaiting a spawn must get its child back even when the deferred half failed.
 */
export async function deliverDeferredMcp({
  plan,
  rebuild = null,
  toolRegistry = null,
  write = writeDeferredMcpPatch,
  log = console,
  label = "deferred-mcp",
  settleMs = DEFAULT_SETTLE_MS,
  pollMs = DEFAULT_POLL_MS,
  writeAttempts = WRITE_ATTEMPTS,
  retryDelayMs = (attempt) => 250 * attempt,
} = {}) {
  if (!plan || !plan.patchPath) return { ok: true, skipped: "no deferred plan", roster: null };
  let written = null;
  let lastErr = null;
  for (let attempt = 1; attempt <= writeAttempts; attempt += 1) {
    try {
      written = await write({ patchPath: plan.patchPath, entries: plan.entries });
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
      if (attempt < writeAttempts) await sleep(retryDelayMs(attempt));
    }
  }
  if (!written) {
    // The deferred servers stay absent; say so with their names, never a
    // generic failure that reads like a transient. `phase` lets the caller
    // decide whether the live child is still usable (it is: nothing was
    // delivered, the core-only generation is untouched).
    log.error?.(
      `[agent-runner] ${label}: deferred write failed after ${writeAttempts} attempt(s); ` +
      `non-core MCP server(s) stay absent: ${plan.deferredNames.join(", ")} — ${lastErr?.message || lastErr}`,
    );
    return { ok: false, phase: "write", delivery: null, written: null, roster: null, error: String(lastErr?.message || lastErr) };
  }
  log.log?.(
    `[agent-runner] ${label}: wrote ${plan.deferredNames.length} deferred server(s) ` +
    `(${written.count} total) → ${plan.patchPath}`,
  );

  const delivery = plan.delivery === "hotswap" ? "hotswap" : "restart";
  if (delivery === "restart") {
    if (typeof rebuild !== "function") {
      log.error?.(`[agent-runner] ${label}: plan requires a rebuild but no rebuild seam is wired; the deferred write cannot be delivered to the live child`);
      return { ok: false, phase: "rebuild", delivery, written, roster: null, error: "no rebuild seam" };
    }
    try {
      await rebuild();
      log.log?.(`[agent-runner] ${label}: child rebuilt with the full patch (hot-swap off)`);
    } catch (err) {
      // The old process is gone and the replacement did not come up: the
      // caller MUST NOT keep serving this child (see phase handling).
      log.error?.(`[agent-runner] ${label}: deferred rebuild failed; the replacement process did not come up — ${err?.message || err}`);
      return { ok: false, phase: "rebuild", delivery, written, roster: null, error: String(err?.message || err) };
    }
  } else {
    log.log?.(`[agent-runner] ${label}: wrote the full patch for hot-swap`);
  }

  // Roster evidence: re-read the child's registry, bounded. A read failure is
  // NOT "verified" — it is "unknown", and the log says which.
  if (typeof toolRegistry !== "function") {
    log.warn?.(`[agent-runner] ${label}: no tool-registry channel on this runtime; deferred mount delivered but NOT verified`);
    return { ok: true, delivery, written, roster: null, verified: false };
  }
  const deadline = Date.now() + Math.max(0, settleMs);
  let read = null;
  let counts = null;
  for (;;) {
    try {
      const res = await toolRegistry({});
      read = res && typeof res === "object" ? res : {};
    } catch (err) {
      log.warn?.(`[agent-runner] ${label}: registry read failed — ${err?.message || err}`);
      return { ok: true, delivery, written, roster: null, verified: false, error: String(err?.message || err) };
    }
    const registered = Object.keys(read.byServer && typeof read.byServer === "object" ? read.byServer : {});
    // Wake-metrics' own reader: the child may report either server keys or
    // raw `mcp__<server>__<tool>` names; one definition, both shapes.
    counts = rosterCounts({ coreNames: plan.coreNames, deferredNames: plan.deferredNames, registered });
    const line = formatRosterLine(counts);
    if (counts.total.missing.length === 0) {
      log.log?.(`[agent-runner] ${label}: ${line}`);
      break;
    }
    if (Date.now() >= deadline) {
      const why = describeMissingState(counts.total.missing, read.connectState);
      // Names + per-server state, once: a missing server is never "mounted".
      log.warn?.(`[agent-runner] ${label}: ${line} :: ${why.join(", ")}`);
      break;
    }
    await sleep(pollMs);
  }
  return {
    ok: counts.total.missing.length === 0,
    delivery,
    written,
    roster: counts,
    verified: counts.total.missing.length === 0,
  };
}
