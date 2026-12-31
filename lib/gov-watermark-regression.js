// ── Watermark regression guard (gov-politics us-gov-watermark-regression-guard) ──
//
// Compares one fd-info/stream_health round against the previous round (or the
// last preserved high watermark) per source so a regression is never silently
// overwritten as "the latest watermark":
//
//   · previous and current rounds are stream_health shaped snapshots
//     ({sources:[...]} / {rows:[...]}, arrays, single rows, and MCP transport
//     wrappers around them) located by each row's `source` id
//   · normal progress requires the current watermark_published to be strictly
//     later than the previous T1 (or the same value with the same item id);
//     when current watermark_published is earlier than T1, or the current
//     watermark_item_id does not point back to I1 (same/earlier timestamp with
//     a different id, or explicit chain fields such as previous_item_id /
//     parent_item_id / supersedes that do not reference I1), the source gets
//     regression=true with explicit reasons, and the result keeps the previous
//     reading (T1/I1) side by side with the current reading and carries
//     forward the last high watermark (T1/I1) instead of overwriting it
//   · a source whose current watermark_published is null (e.g. govcn in the
//     demo sample) is never treated as 0 or a normal watermark: compared with
//     a previous non-empty watermark it is an anomaly_candidate with
//     lag_p95_seconds and consecutive_failures attached, and the previous high
//     watermark is still preserved; a null watermark without a previous
//     watermark is also an anomaly candidate, never "ok"
//   · malformed timestamps (including 0 / epoch-0), missing item ids and
//     unreadable payloads fail closed with explicit gaps rather than being
//     coerced to 0 or reported as healthy
//   · high_watermark_snapshot can be fed back as the next round's `previous`
//     so repeated regressions keep comparing against the last high watermark

export const WATERMARK_REGRESSION_SCHEMA = "gov-watermark-regression-guard/v1";

/** Parse ISO strings, Date objects, epoch ms or epoch seconds → epoch ms. */
function parseTimeMs(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isFinite(t) ? t : null;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    return value < 1e12 ? Math.round(value * 1000) : Math.round(value);
  }
  const raw = String(value).trim();
  if (!raw) return null;
  if (/^\d+(\.\d+)?$/.test(raw)) return parseTimeMs(Number(raw));
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

const PAYLOAD_MARKERS = Object.freeze([
  "sources",
  "rows",
  "source",
  "source_id",
  "sourceId",
  "watermark_published",
  "watermarkPublished",
  "watermark_item_id",
  "watermarkItemId",
  "last_success_at",
  "lastSuccessAt",
  "status",
  "state",
]);

const CHAIN_REF_KEYS = Object.freeze([
  "previous_watermark_item_id",
  "previousWatermarkItemId",
  "watermark_previous_item_id",
  "watermarkPreviousItemId",
  "prev_watermark_item_id",
  "prevWatermarkItemId",
  "previous_item_id",
  "previousItemId",
  "prev_item_id",
  "prevItemId",
  "parent_item_id",
  "parentItemId",
  "previous_id",
  "previousId",
  "supersedes",
  "supersedes_item_id",
  "supersedesItemId",
  "continues_from",
  "continuesFrom",
  "points_to_item_id",
  "pointsToItemId",
]);

const CHAIN_LIST_KEYS = Object.freeze([
  "watermark_item_chain",
  "watermarkItemChain",
  "item_chain",
  "itemChain",
  "previous_item_ids",
  "previousItemIds",
]);

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function firstText(...values) {
  for (const value of values) {
    const out = text(value);
    if (out) return out;
  }
  return "";
}

function firstDefined(...values) {
  for (const value of values) {
    if (value !== undefined) return value;
  }
  return undefined;
}

function parseMcpContent(content) {
  if (!Array.isArray(content)) return null;
  for (const item of content) {
    if (!isObject(item)) continue;
    const rawText = item.text ?? item.data;
    if (typeof rawText !== "string") continue;
    try {
      const parsed = JSON.parse(rawText);
      if (parsed && typeof parsed === "object") return parsed;
    } catch {
      // non-JSON text content is not the stream_health payload
    }
  }
  return null;
}

function hasMarker(obj) {
  for (const key of PAYLOAD_MARKERS) {
    if (obj[key] !== undefined) return true;
  }
  return false;
}

/** Unwrap MCP transport wrappers ({content:[{text}], structuredContent, result/data/payload). */
function unwrapPayload(raw) {
  let cur = raw;
  if (typeof cur === "string") {
    try {
      cur = JSON.parse(cur);
    } catch {
      return { value: cur, unreadable: true };
    }
  }
  for (let depth = 0; depth < 6; depth += 1) {
    if (!isObject(cur)) break;
    if (isObject(cur.structuredContent)) {
      cur = cur.structuredContent;
      continue;
    }
    if (cur.content !== undefined) {
      const parsed = parseMcpContent(cur.content);
      if (parsed) {
        cur = parsed;
        continue;
      }
    }
    if (!hasMarker(cur)) {
      let unwrapped = false;
      for (const key of ["result", "data", "payload", "response", "body", "list"]) {
        if (isObject(cur[key]) || Array.isArray(cur[key]) || typeof cur[key] === "string") {
          cur = cur[key];
          unwrapped = true;
          break;
        }
      }
      if (unwrapped) continue;
    }
    break;
  }
  if (typeof cur === "string") {
    try {
      cur = JSON.parse(cur);
    } catch {
      return { value: cur, unreadable: true };
    }
  }
  return { value: cur, unreadable: false };
}

function looksLikeRow(obj) {
  if (!isObject(obj)) return false;
  if (isObject(obj.watermark)) return true;
  return [
    "watermark_published",
    "watermarkPublished",
    "watermark_item_id",
    "watermarkItemId",
    "last_success_at",
    "lastSuccessAt",
    "status",
    "state",
    "lag_p95_seconds",
    "lagP95Seconds",
    "consecutive_failures",
    "consecutiveFailures",
  ].some((key) => key in obj);
}

function pickSourceFromRow(row) {
  if (!isObject(row)) return null;
  return firstText(row.source, row.source_id, row.sourceId, row.feed, row.name, row.id) || null;
}

function pushChainRef(out, seen, value) {
  if (typeof value === "string" || typeof value === "number") {
    const t = String(value).trim();
    if (t && !seen.has(t)) {
      seen.add(t);
      out.push(t);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) pushChainRef(out, seen, item);
    return;
  }
  if (isObject(value)) {
    for (const key of ["watermark_item_id", "watermarkItemId", "item_id", "itemId", "id"]) {
      if (value[key] !== undefined) {
        pushChainRef(out, seen, value[key]);
        break;
      }
    }
  }
}

function extractChainRefs(row) {
  const out = [];
  const seen = new Set();
  for (const holder of [row, row.watermark]) {
    if (!isObject(holder)) continue;
    for (const key of CHAIN_REF_KEYS) {
      if (holder[key] !== undefined) pushChainRef(out, seen, holder[key]);
    }
    for (const key of CHAIN_LIST_KEYS) {
      if (holder[key] !== undefined) pushChainRef(out, seen, holder[key]);
    }
  }
  return out;
}

function numberOrNull(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function normalizeReading(row, source) {
  const publishedRaw = firstDefined(
    row.watermark_published,
    row.watermarkPublished,
    row.watermark?.published_at,
    row.watermark?.publishedAt,
  );
  const watermarkPublished =
    publishedRaw === null || publishedRaw === undefined ? null : String(publishedRaw).trim() || null;
  const watermarkPublishedMs = watermarkPublished === null ? null : parseTimeMs(watermarkPublished);
  const itemId =
    firstText(
      row.watermark_item_id,
      row.watermarkItemId,
      row.watermark?.item_id,
      row.watermark?.itemId,
      row.item_id,
      row.itemId,
    ) || null;
  const lastSuccessRaw = firstDefined(row.last_success_at, row.lastSuccessAt, row.watermark?.last_success_at);
  const lastSuccessAt =
    lastSuccessRaw === null || lastSuccessRaw === undefined ? null : String(lastSuccessRaw).trim() || null;
  return {
    source,
    status: firstText(row.status, row.state) || null,
    watermark_published: watermarkPublished,
    watermark_published_ms: watermarkPublishedMs,
    watermark_item_id: itemId,
    chain_refs: extractChainRefs(row),
    last_success_at: lastSuccessAt,
    lag_p95_seconds: numberOrNull(firstDefined(row.lag_p95_seconds, row.lagP95Seconds, row.watermark?.lag_p95_seconds)),
    consecutive_failures: numberOrNull(firstDefined(row.consecutive_failures, row.consecutiveFailures)),
  };
}

function normalizeSnapshot(raw) {
  const { value, unreadable } = unwrapPayload(raw);
  if (unreadable) return { unreadable: true, rows: [], bySource: new Map(), gaps: [] };
  let items;
  if (Array.isArray(value)) {
    items = value;
  } else if (isObject(value)) {
    const list = ["sources", "rows"].map((key) => value[key]).find(Array.isArray);
    if (list) items = list;
    else if (looksLikeRow(value)) items = [value];
    else return { invalid: true, rows: [], bySource: new Map(), gaps: [] };
  } else {
    return { invalid: true, rows: [], bySource: new Map(), gaps: [] };
  }
  const rows = [];
  const bySource = new Map();
  const gaps = [];
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (!isObject(item)) {
      gaps.push({ stage: "payload", reason: "source_row_invalid", index });
      continue;
    }
    const source = pickSourceFromRow(item);
    if (!source) {
      gaps.push({ stage: "payload", reason: "source_missing_in_row", index });
      continue;
    }
    if (bySource.has(source)) {
      gaps.push({ stage: "payload", reason: "duplicate_source", source, index });
      continue;
    }
    const reading = normalizeReading(item, source);
    rows.push(reading);
    bySource.set(source, reading);
  }
  return { rows, bySource, gaps };
}

function isValidMs(ms) {
  // Epoch 0 (and negative values) are not real publication times: reject so a
  // zero watermark is never passed off as a valid watermark value.
  return typeof ms === "number" && Number.isFinite(ms) && ms > 0;
}

function hasWatermarkValue(reading) {
  return Boolean(reading) && (reading.watermark_published !== null || reading.watermark_item_id !== null);
}

function validWatermarkOf(reading) {
  if (!reading) return null;
  if (!isValidMs(reading.watermark_published_ms) || !reading.watermark_item_id) return null;
  return {
    source: reading.source,
    watermark_published: reading.watermark_published,
    watermark_published_ms: reading.watermark_published_ms,
    watermark_item_id: reading.watermark_item_id,
  };
}

function publicReading(reading) {
  if (!reading) return null;
  return {
    source: reading.source,
    status: reading.status,
    watermark_published: reading.watermark_published,
    watermark_published_ms: reading.watermark_published_ms,
    watermark_item_id: reading.watermark_item_id,
    last_success_at: reading.last_success_at,
    lag_p95_seconds: reading.lag_p95_seconds,
    consecutive_failures: reading.consecutive_failures,
  };
}

function compareSource(source, prev, cur) {
  const gaps = [];
  const reasons = [];
  let classification = "ok";
  let regression = false;
  let anomalyCandidate = false;

  if (!cur) {
    anomalyCandidate = true;
    classification = "anomaly_candidate";
    reasons.push("source_missing_in_current");
  } else if (cur.watermark_published === null && cur.watermark_item_id === null) {
    anomalyCandidate = true;
    classification = "anomaly_candidate";
    reasons.push(hasWatermarkValue(prev) ? "watermark_missing_after_watermark" : "watermark_missing");
  } else if (cur.watermark_published === null) {
    gaps.push({ stage: "watermark", reason: "current_watermark_published_missing", side: "current", source });
    anomalyCandidate = true;
    classification = "invalid";
  } else if (!isValidMs(cur.watermark_published_ms)) {
    gaps.push({
      stage: "watermark",
      reason: "current_watermark_time_invalid",
      side: "current",
      source,
      value: cur.watermark_published,
    });
    anomalyCandidate = true;
    classification = "invalid";
  } else if (!cur.watermark_item_id) {
    gaps.push({ stage: "watermark", reason: "current_watermark_item_id_missing", side: "current", source });
    anomalyCandidate = true;
    classification = "invalid";
  } else if (!hasWatermarkValue(prev)) {
    classification = "ok";
  } else if (prev.watermark_published === null) {
    gaps.push({ stage: "watermark", reason: "previous_watermark_published_missing", side: "previous", source });
    classification = "invalid";
  } else if (!isValidMs(prev.watermark_published_ms)) {
    gaps.push({
      stage: "watermark",
      reason: "previous_watermark_time_invalid",
      side: "previous",
      source,
      value: prev.watermark_published,
    });
    classification = "invalid";
  } else if (!prev.watermark_item_id) {
    gaps.push({ stage: "watermark", reason: "previous_watermark_item_id_missing", side: "previous", source });
    classification = "invalid";
  } else {
    const prevMs = prev.watermark_published_ms;
    const curMs = cur.watermark_published_ms;
    const timeRegressed = curMs < prevMs;
    const chainRefs = cur.chain_refs;
    let itemUnlinked;
    if (chainRefs.length > 0) {
      // Explicit chain metadata must reference the previous watermark item;
      // otherwise the new item does not point back to I1.
      itemUnlinked = !chainRefs.includes(prev.watermark_item_id);
    } else {
      // A later publish time is a normal advance (new item id expected); at or
      // before the previous time a different item id cannot point back to I1.
      itemUnlinked = cur.watermark_item_id !== prev.watermark_item_id && curMs <= prevMs;
    }
    if (timeRegressed) reasons.push("watermark_time_regressed");
    if (itemUnlinked) reasons.push("watermark_item_unlinked");
    if (timeRegressed || itemUnlinked) {
      regression = true;
      classification = "regression";
    } else {
      classification = "ok";
    }
  }

  const prevValid = validWatermarkOf(prev);
  const curValid = validWatermarkOf(cur);
  let highWatermark = null;
  if (regression) {
    highWatermark = prevValid ? { ...prevValid, preserved: true } : null;
  } else if (classification === "ok") {
    if (curValid) highWatermark = { ...curValid, preserved: false };
    else if (prevValid) highWatermark = { ...prevValid, preserved: true };
  } else if (prevValid) {
    highWatermark = { ...prevValid, preserved: true };
  } else if (curValid) {
    highWatermark = { ...curValid, preserved: false };
  }

  const flagged = regression || anomalyCandidate || classification === "invalid";
  return {
    source,
    ok: gaps.length === 0,
    gaps,
    classification,
    regression,
    anomaly_candidate: anomalyCandidate,
    flagged,
    reasons,
    previous: publicReading(prev),
    current: publicReading(cur),
    high_watermark: highWatermark,
    preserved_previous: Boolean(highWatermark?.preserved),
    lag_p95_seconds: cur ? cur.lag_p95_seconds : null,
    consecutive_failures: cur ? cur.consecutive_failures : null,
  };
}

function errorResult(gaps, source = null) {
  return {
    schema: WATERMARK_REGRESSION_SCHEMA,
    ok: false,
    gaps,
    source,
    sources: [],
    by_source: {},
    regressions: [],
    anomaly_candidates: [],
    flagged: [],
    counts: { sources: 0, regressions: 0, anomaly_candidates: 0, flagged: 0, ok: 0 },
    high_watermarks: {},
    high_watermark_snapshot: { sources: [] },
  };
}

/**
 * Guard one stream_health round against the previous round's watermarks.
 *
 * @param {object|string|Array} rawInput {source?, previous, current|stream_health|snapshot}
 *   (or a single row / snapshot when `options.previous` is supplied)
 * @param {{source?: string, previous?: object|string, current?: object|string, stream_health?: object|string, snapshot?: object|string}} [options]
 */
export function guardWatermarkRegression(rawInput, options = {}) {
  const input = isObject(rawInput) ? rawInput : {};
  const opts = isObject(options) ? options : {};
  const source = firstText(
    opts.source,
    opts.source_id,
    opts.sourceId,
    input.source,
    input.source_id,
    input.sourceId,
  );

  const previousRaw = firstDefined(
    input.previous,
    input.previous_round,
    input.previousRound,
    input.previous_snapshot,
    input.previousSnapshot,
    input.baseline,
    input.high_watermark,
    input.highWatermark,
    input.watermarks?.previous,
    opts.previous,
    opts.previous_round,
    opts.previousRound,
    opts.previous_snapshot,
    opts.baseline,
    opts.high_watermark,
  );
  let currentRaw = firstDefined(
    input.current,
    input.current_round,
    input.currentRound,
    input.current_snapshot,
    input.currentSnapshot,
    input.next,
    input.stream_health,
    input.streamHealth,
    input.snapshot,
    input.watermarks?.current,
    opts.current,
    opts.current_round,
    opts.currentRound,
    opts.current_snapshot,
    opts.stream_health,
    opts.snapshot,
  );
  if (currentRaw === undefined) {
    if (
      typeof rawInput === "string" ||
      Array.isArray(rawInput) ||
      Array.isArray(input.sources) ||
      Array.isArray(input.rows)
    ) {
      currentRaw = rawInput;
    } else if (looksLikeRow(input)) {
      currentRaw = rawInput;
    } else if (isObject(input.payload) || isObject(input.data) || isObject(input.result) || isObject(input.body)) {
      currentRaw = firstDefined(input.payload, input.data, input.result, input.body);
    } else if (input.content !== undefined || input.structuredContent !== undefined) {
      currentRaw = rawInput;
    }
  }

  if (previousRaw === undefined || previousRaw === null || previousRaw === "") {
    return errorResult([{ stage: "input", reason: "previous_missing" }], source || null);
  }
  if (currentRaw === undefined || currentRaw === null || currentRaw === "") {
    return errorResult([{ stage: "input", reason: "current_missing" }], source || null);
  }

  const previous = normalizeSnapshot(previousRaw);
  if (previous.unreadable) return errorResult([{ stage: "payload", reason: "previous_unreadable" }], source || null);
  if (previous.invalid) return errorResult([{ stage: "payload", reason: "previous_invalid" }], source || null);
  const current = normalizeSnapshot(currentRaw);
  if (current.unreadable) return errorResult([{ stage: "payload", reason: "current_unreadable" }], source || null);
  if (current.invalid) return errorResult([{ stage: "payload", reason: "current_invalid" }], source || null);

  const gaps = [...previous.gaps, ...current.gaps];
  const results = [];
  if (source) {
    if (!current.bySource.has(source) && !previous.bySource.has(source)) {
      gaps.push({ stage: "source", reason: "source_not_found", source });
    } else {
      results.push(
        compareSource(source, previous.bySource.get(source) ?? null, current.bySource.get(source) ?? null),
      );
    }
  } else {
    const seen = new Set();
    for (const reading of current.rows) {
      seen.add(reading.source);
      results.push(compareSource(reading.source, previous.bySource.get(reading.source) ?? null, reading));
    }
    for (const reading of previous.rows) {
      if (seen.has(reading.source)) continue;
      seen.add(reading.source);
      results.push(compareSource(reading.source, reading, null));
    }
  }
  for (const entry of results) gaps.push(...entry.gaps);

  const highWatermarks = {};
  for (const entry of results) {
    if (entry.high_watermark) highWatermarks[entry.source] = entry.high_watermark;
  }
  const highWatermarkSnapshot = {
    sources: results.map((entry) => ({
      source: entry.source,
      status: entry.current?.status ?? entry.previous?.status ?? null,
      watermark_published: entry.high_watermark?.watermark_published ?? null,
      watermark_item_id: entry.high_watermark?.watermark_item_id ?? null,
      last_success_at: entry.current?.last_success_at ?? entry.previous?.last_success_at ?? null,
      consecutive_failures: entry.current?.consecutive_failures ?? entry.previous?.consecutive_failures ?? null,
      lag_p95_seconds: entry.current?.lag_p95_seconds ?? entry.previous?.lag_p95_seconds ?? null,
    })),
  };

  const regressions = results.filter((entry) => entry.regression);
  const anomalyCandidates = results.filter((entry) => entry.anomaly_candidate);
  const flagged = results.filter((entry) => entry.flagged);
  const result = {
    schema: WATERMARK_REGRESSION_SCHEMA,
    ok: gaps.length === 0,
    gaps,
    source: source || (results.length === 1 ? results[0].source : null),
    sources: results,
    by_source: Object.fromEntries(results.map((entry) => [entry.source, entry])),
    regressions,
    anomaly_candidates: anomalyCandidates,
    flagged,
    counts: {
      sources: results.length,
      regressions: regressions.length,
      anomaly_candidates: anomalyCandidates.length,
      flagged: flagged.length,
      ok: results.filter((entry) => entry.classification === "ok").length,
    },
    high_watermarks: highWatermarks,
    high_watermark_snapshot: highWatermarkSnapshot,
  };
  if (results.length === 1) {
    const only = results[0];
    result.regression = only.regression;
    result.anomaly_candidate = only.anomaly_candidate;
    result.flagged = only.flagged;
    result.classification = only.classification;
    result.reasons = only.reasons;
    result.previous = only.previous;
    result.current = only.current;
    result.high_watermark = only.high_watermark;
    result.preserved_previous = only.preserved_previous;
    result.lag_p95_seconds = only.lag_p95_seconds;
    result.consecutive_failures = only.consecutive_failures;
  }
  return result;
}