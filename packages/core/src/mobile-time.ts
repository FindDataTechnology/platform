// One rule for timestamps coming off the wire (round 19).
//
// The instance is not consistent about how it spells a moment: `/api/goal/loops`
// sends `updatedAt` as epoch milliseconds (a number), `/api/abilities` sends
// `updatedAt` as an ISO string, and a YAML-sourced doc can arrive as a Date.
// The phone kernels used to read timestamps with the same "first non-empty
// string" helper they use for names — so the number was dropped on the floor:
// every goal normalized to `updatedAt: null`, the control plane showed no time
// at all, and "newest first" silently degraded to "whatever order the server
// sent". Nothing threw, nothing was red, and no fixture could see it because
// the fixtures were written with ISO strings too.
//
// So timestamps get their own reader here, and it accepts every spelling the
// instance actually uses. Garbage is still null: an unparseable value must not
// become "1970-01-01" or "Invalid Date" on a phone.

/**
 * First value that reads as a real moment, as an ISO string; else null.
 * Strings are kept verbatim (the caller may want to show what the server said);
 * numbers are epoch ms and are converted; Date instances are converted.
 */
export function readTimestamp(...values: unknown[]): string | null {
  for (const v of values) {
    if (typeof v === "string") {
      const s = v.trim();
      if (!s) continue;
      if (!Number.isNaN(Date.parse(s))) return s;
      continue;
    }
    if (typeof v === "number" && Number.isFinite(v) && v > 0) return new Date(v).toISOString();
    if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString();
  }
  return null;
}

/** Epoch milliseconds for a timestamp in any accepted spelling; null if none. */
export function timestampMs(...values: unknown[]): number | null {
  const iso = readTimestamp(...values);
  if (iso === null) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : t;
}
