// Knowledge operations metrics (openspec: knowledge-authoring-ops).
//
// All counts derive from the bundle read model + the two append-only ledgers;
// no LLM and no new source of truth. Shared pages are read from the configured
// shared directory, so "own vs shared" reflects what the workspace can see.

import * as knowledge from "./knowledge-store.js";

function tally(items, keyOf) {
  const out = {};
  for (const item of items) {
    const key = keyOf(item) || "unknown";
    out[key] = (out[key] || 0) + 1;
  }
  return out;
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

function reviewLatency(pages) {
  const hours = [];
  for (const page of pages) {
    const from = Date.parse(page.generatedAt || "");
    const to = Date.parse(page.verifiedAt || "");
    if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) continue;
    hours.push((to - from) / 3600000);
  }
  if (!hours.length) return { samples: 0, averageHours: null, medianHours: null };
  const sorted = [...hours].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return {
    samples: hours.length,
    averageHours: round1(hours.reduce((a, b) => a + b, 0) / hours.length),
    medianHours: round1(median),
  };
}

export function knowledgeMetrics() {
  const port = knowledge.getStoragePort();
  const own = knowledge.listConcepts({ includeBody: false });
  const shared = knowledge.listSharedConcepts({ includeBody: false });
  const all = [...own, ...shared];
  const reviewed = own.filter((p) => p.trust !== "unverified" || p.verifiedAt).length;
  return {
    pages: {
      total: all.length,
      own: own.length,
      shared: shared.length,
      byTrust: tally(all, (p) => p.trust),
      byStatus: tally(all, (p) => p.status),
    },
    review: {
      reviewed,
      unreviewed: own.length - reviewed,
      latency: reviewLatency(own),
    },
    search: port.knowledgeSearchStats(),
    attestations: port.knowledgeAttestationStats(),
  };
}
