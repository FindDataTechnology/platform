// Shared five-layer metric level vocabulary (leaf module: no imports).
// Lives outside facet-metrics.js so the ontology and domain collectors can
// import it without creating a facet-metrics ↔ collector cycle.

export const FACET_METRIC_LEVELS = Object.freeze({
  L0: "L0-resource",
  L1: "L1-platform",
  L2: "L2-tide-execution",
  L3: "L3-tide-flow-quality",
  L4: "L4-outcome",
});