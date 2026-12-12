// Pure helpers for the E2 before/after measurement
// (cut-cold-wake-latency 4.3). Kept out of the harness so the decision rule —
// "is this delta real?" — is testable without timing anything.

export function median(samples) {
  if (!Array.isArray(samples) || samples.length === 0) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const spread = (samples) => Math.max(...samples) - Math.min(...samples);

// Conservative: a delta counts only when the medians differ by more than
// `floorMs` AND more than the combined run-to-run spread of both samples.
// Otherwise 4.3 reports "no significant" instead of promoting scheduler noise
// to a saving.
export function summarizeProfileDelta(beforeMs, afterMs, { floorMs = 5 } = {}) {
  const before = median(beforeMs);
  const after = median(afterMs);
  if (before === null || after === null) {
    return { beforeMs: before, afterMs: after, deltaMs: null, noiseMs: null, significant: false, reason: "missing-samples" };
  }
  const deltaMs = before - after; // positive = E2 saved time
  const noiseMs = spread(beforeMs) + spread(afterMs);
  const significant = deltaMs > floorMs && deltaMs > noiseMs;
  return {
    beforeMs: before,
    afterMs: after,
    deltaMs,
    noiseMs,
    significant,
    reason: significant ? "delta-exceeds-noise" : "within-noise",
  };
}

// Deterministic half of the E2 claim: the pre-E2 boot wrote the patch once
// before the satellite host and once after it existed; E2 writes once.
export function countPatchWriteLines(lines) {
  if (!Array.isArray(lines)) return 0;
  return lines.filter((line) =>
    typeof line === "string" && /\[dsh-profile\].*MCP server\(s\):.*mcp\.patch\.yml/.test(line),
  ).length;
}

export const E2_WRITE_COUNTS = Object.freeze({ before: 2, after: 1 });
