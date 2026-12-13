// Dev-only diagnostic: surface "N inputs produced 0 outputs" so a silently
// empty aggregation is caught instead of being read as "there was nothing".
//
// The bug family this guards (zero-output diagnostics): an operation completes
// successfully but returns empty/wrong results and never errors — a false
// supersede, a 0-candidate extraction, a missing bootstrap. Errors get fixed;
// empty results get believed ("it's just empty"). `warnIfZero` is the one line
// that says otherwise at the aggregate layer where the output is consumed.
//
// Call it ONLY at the aggregation boundary (post-fold/filter over a non-empty
// input collection) — not per-item, not on `list*` of empty tables (a new cell
// returning 0 fleets is a legitimate empty, so pass `expectedEmpty`).

/**
 * @param {object} args
 * @param {number} args.inCount        size of the input collection
 * @param {number} args.outCount       size of the aggregated output collection
 * @param {string} args.label          what was aggregated (for the message)
 * @param {boolean} [args.expectedEmpty] true when this empty is legitimate
 *   (empty DB, new cell, first run, a filter that genuinely matched nothing) —
 *   suppresses the warn; do NOT use it to silence a real signal.
 * @param {(msg: string) => void} [args.log] warn sink (default console.warn)
 */
export function warnIfZero({ inCount, outCount, label, expectedEmpty = false, log = console.warn } = {}) {
  if (inCount > 0 && outCount === 0 && !expectedEmpty) {
    log(`[zero-output] ${label}: ${inCount} in → 0 out`);
  }
}
