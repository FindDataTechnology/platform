// ── Facet → Capability loop collector (L4-outcome) ──────────────────────────
//
// Emits the verification-driven growth loop as facet metrics: snapshots /
// executions / acceptance pass rate / cost misalignment / permission exclusions
// / pending revision drafts. Reads through lib/capability-loop.js (same work
// book + catalog resolution as `facet capability attribute|propose`); when the
// work book or catalog cannot be read `collect()` throws so the registry marks
// the collector status="error" — never fake zeros. The six metric ids are
// declared in lib/facet-metric-ontology.js (entity `capability_loop`, layer L4).

import { getOntologyMetric } from "./facet-metric-ontology.js";
import { readCapabilityLoop } from "./capability-loop.js";

export const CAPABILITY_COLLECTOR_ID = "capability-loop";
export const CAPABILITY_LOOP_WINDOW_MS = 7 * 24 * 3600 * 1000;

export const CAPABILITY_METRIC_IDS = Object.freeze([
  "capability.snapshots",
  "capability.executions",
  "capability.acceptance_pass_rate",
  "capability.cost_misaligned",
  "capability.permission_excluded",
  "capability.proposals_draft",
]);

function metricOf(id, value) {
  const ont = getOntologyMetric(id);
  return {
    value,
    unit: ont?.unit ?? "n",
    direction: ont?.direction ?? "info",
    label: ont?.label ?? id,
  };
}

function countOf(raw) {
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
}

/** Map a capability-loop/1 reading into the six `capability.*` metrics. */
export function mapCapabilityLoop(loop) {
  const att = loop && typeof loop === "object" ? loop.attribution : null;
  if (!att || typeof att !== "object" || !att.totals || typeof att.totals !== "object") {
    throw new Error("capability loop reading has no attribution totals");
  }
  const totals = att.totals;
  const executions = countOf(totals.executions);
  const pass = countOf(totals.pass);
  const costDeviation = att.costDeviation ?? {};
  const excluded = att.excludedReasons ?? {};
  const acceptancePassRate = executions > 0 ? Math.round((pass / executions) * 10000) / 10000 : null;
  return {
    "capability.snapshots": metricOf("capability.snapshots", countOf(totals.snapshots)),
    "capability.executions": metricOf("capability.executions", executions),
    "capability.acceptance_pass_rate": metricOf("capability.acceptance_pass_rate", acceptancePassRate),
    "capability.cost_misaligned": metricOf(
      "capability.cost_misaligned",
      countOf(costDeviation.overestimated) + countOf(costDeviation.underestimated),
    ),
    "capability.permission_excluded": metricOf("capability.permission_excluded", countOf(excluded.permission)),
    // 待批草稿 = effective status "draft"; approved/applied/rejected ledger
    // decisions no longer count as drafts (stub loops without the array fall
    // back to proposals.count).
    "capability.proposals_draft": metricOf(
      "capability.proposals_draft",
      Array.isArray(loop?.proposals?.proposals)
        ? countOf(loop.proposals.proposals.filter((p) => (p?.status ?? "draft") === "draft").length)
        : countOf(loop?.proposals?.count),
    ),
  };
}

/**
 * @param {{read?: Function, env?: NodeJS.ProcessEnv, windowMs?: number}} [opts]
 *   `read({since, until})` is injectable in tests; default reads the real work
 *   book + repo catalog through lib/capability-loop.js.
 */
export function capabilityLoopCollector({ read = null, env = process.env, windowMs = CAPABILITY_LOOP_WINDOW_MS } = {}) {
  return {
    id: CAPABILITY_COLLECTOR_ID,
    layer: "L4-outcome",
    title: "能力装配自迭代闭环",
    description: "近 7 天 work book 的 capabilitySet 快照 ↔ evidence/ledger 归因与修订草稿；读不到时 status=error，不写 0",
    collect({ now = Date.now() } = {}) {
      const until = now;
      const since = now - windowMs;
      const reader = read ?? (({ since: s, until: u }) => readCapabilityLoop({ since: s, until: u, env }));
      const loop = reader({ since, until });
      return { metrics: mapCapabilityLoop(loop) };
    },
  };
}