// Shared consecutive-window trend runner used by HTTP and CLI faces.
// Computes aligned non-overlapping windows against real store data and lets
// `evaluateMetricTrend` apply the documented two-window north-star rule.
import {
  COLLAB_METRIC_API_SCHEMA,
  DEFAULT_FRESHNESS_SLO_SECONDS,
  DEFAULT_MIN_SAMPLES,
  buildMetricDimensions,
  buildMetricSnapshot,
  buildTrendWindowSpecs,
  evaluateMetricTrend,
} from "./collab-metrics.js";

export async function runMetricTrend({
  store,
  catalog,
  tenantId = "default",
  window: win = "24h",
  buckets = 3,
  dimensions = {},
  freshnessSloSeconds = DEFAULT_FRESHNESS_SLO_SECONDS,
  minSamples = DEFAULT_MIN_SAMPLES,
  now = Date.now(),
  allowSchemaMismatch = false,
} = {}) {
  if (!store || typeof store.loadMetricData !== "function") {
    throw new TypeError("runMetricTrend requires store.loadMetricData");
  }
  const specs = buildTrendWindowSpecs({ window: win, buckets, now });
  const snapshots = [];
  const bucketSummaries = [];
  const sourceErrors = [];
  for (const spec of specs) {
    const dims = buildMetricDimensions(
      {
        ...dimensions,
        tenantId,
        windowStart: spec.start,
        windowEnd: spec.end,
      },
      catalog,
    );
    const loaded = await store.loadMetricData({ tenantId, windowStart: spec.start, windowEnd: spec.end });
    const snapshot = buildMetricSnapshot({
      catalog,
      dims,
      data: loaded.data,
      freshnessSloSeconds,
      now,
      windowLabel: spec.label,
    });
    snapshots.push(snapshot);
    const northStarRow = snapshot.metrics.find((m) => m.id === catalog.northStar?.metricId) ?? null;
    const errors = Array.isArray(loaded.sourceErrors) ? loaded.sourceErrors : [];
    sourceErrors.push(...errors);
    bucketSummaries.push({
      index: spec.index,
      start: spec.start,
      end: spec.end,
      cohortKey: snapshot.cohortKey,
      complete: snapshot.complete,
      summary: snapshot.summary,
      northStar: northStarRow
        ? {
            id: northStarRow.id,
            value: northStarRow.value,
            denominatorValue: northStarRow.denominatorValue,
            dataQuality: northStarRow.dataQuality,
            sourceCounts: northStarRow.sourceCounts,
          }
        : null,
      sourceErrors: errors,
    });
  }
  const trend = evaluateMetricTrend({
    snapshots,
    catalog,
    mode: "generation",
    minSamples,
    freshnessSloSeconds,
    allowSchemaMismatch,
  });
  const first = specs[0];
  const last = specs[specs.length - 1];
  return {
    ok: true,
    schema: COLLAB_METRIC_API_SCHEMA,
    tenantId,
    window: {
      label: first.label,
      sizeMs: first.sizeMs,
      buckets: specs.length,
      start: first.start,
      end: last.end,
    },
    buckets: bucketSummaries,
    trend,
    sourceErrors,
    generatedAt: now,
  };
}
