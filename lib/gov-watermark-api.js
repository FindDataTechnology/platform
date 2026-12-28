// ── Machine-readable per-source watermark (gov-politics us-gov-watermark-api) ──
//
// Answers "what is source X's current watermark, its item id and update time?"
// from an fd-info/stream_health payload (single row, {sources:[...]} /
// {rows:[...]} snapshot, or any MCP transport wrapper around them) so an
// incremental crawler never has to scrape the web page:
//
//   · the requested source is located by its `source` id; a missing source
//     query, unreadable payload, unknown source or mismatched single-row source
//     fails closed with explicit gaps and never fabricates a watermark
//   · a source with a usable watermark returns state="watermark",
//     has_watermark=true and a fully machine-readable watermark object:
//     published_at (watermark value) + published_ms, item_id and updated_at
//     (watermark_updated_at if supplied, otherwise last_success_at) + updated_ms;
//     the same canonical fields are mirrored flat on the result so consumers
//     do not need to know the upstream stream_health field aliases
//   · a source that never succeeded (no watermark and no last_success_at)
//     returns state="no_watermark", reason="never_succeeded", has_watermark=false
//     and watermark=null — never 0 and never an empty object; a source that
//     succeeded but still has no watermark (e.g. govcn) returns
//     state="no_watermark", reason="watermark_missing" with last_success_at kept
//   · partial/corrupt watermarks (watermark time without item id or update
//     time, unparseable timestamps, a zero/epoch-0 watermark) fail closed with
//     state="invalid" and watermark=null rather than returning a partial object

export const WATERMARK_API_SCHEMA = "gov-watermark-api/v1";

const PAYLOAD_MARKERS = Object.freeze([
  "sources",
  "rows",
  "watermark_published",
  "watermarkPublished",
  "watermark_item_id",
  "watermarkItemId",
  "last_success_at",
  "lastSuccessAt",
  "status",
]);

const LIST_KEYS = Object.freeze(["sources", "rows"]);

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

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
  ].some((key) => key in obj);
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

function pickSourceFromRow(row) {
  if (!isObject(row)) return null;
  return firstText(row.source, row.source_id, row.sourceId, row.feed, row.name, row.id) || null;
}

function pickRow(payload, source, gaps) {
  if (Array.isArray(payload)) {
    for (const item of payload) {
      if (isObject(item) && pickSourceFromRow(item) === source) return item;
    }
    gaps.push({ stage: "source", reason: "source_not_found", source });
    return null;
  }
  if (!isObject(payload)) {
    gaps.push({ stage: "payload", reason: "payload_invalid" });
    return null;
  }
  const list = LIST_KEYS.map((key) => payload[key]).find(Array.isArray);
  if (list) {
    for (const item of list) {
      if (isObject(item) && pickSourceFromRow(item) === source) return item;
    }
    gaps.push({ stage: "source", reason: "source_not_found", source });
    return null;
  }
  const rowSource = pickSourceFromRow(payload);
  if (rowSource && rowSource !== source) {
    gaps.push({ stage: "source", reason: "source_mismatch", expected: source, actual: rowSource });
    return null;
  }
  if (!looksLikeRow(payload)) {
    gaps.push({ stage: "payload", reason: "payload_invalid" });
    return null;
  }
  return payload;
}

function isValidWatermarkMs(ms) {
  // Epoch 0 (and negative values) are not real publication times: reject so a
  // zero watermark is never passed off as a valid watermark value.
  return typeof ms === "number" && Number.isFinite(ms) && ms > 0;
}

function invalid(source, reason, extra = {}, info = {}) {
  return {
    schema: WATERMARK_API_SCHEMA,
    ok: false,
    gaps: [{ stage: "watermark", reason, source, ...extra }],
    source,
    state: "invalid",
    has_watermark: false,
    reason,
    source_status: info.sourceStatus ?? null,
    watermark: null,
    watermark_published: null,
    watermark_item_id: null,
    last_success_at: info.lastSuccessText ?? null,
    updated_at: null,
    updated_ms: null,
    watermark_updated_at: null,
    lag_p95_seconds: info.lag ?? null,
  };
}

function noWatermark({ source, sourceStatus, lastSuccessText, reason, lag }) {
  return {
    schema: WATERMARK_API_SCHEMA,
    ok: true,
    gaps: [],
    source,
    state: "no_watermark",
    has_watermark: false,
    reason,
    source_status: sourceStatus,
    watermark_published: null,
    watermark_item_id: null,
    last_success_at: lastSuccessText,
    updated_at: null,
    updated_ms: null,
    watermark_updated_at: null,
    lag_p95_seconds: lag,
    watermark: null,
  };
}

/**
 * Read one source's current watermark from a stream_health payload.
 *
 * @param {object|string} rawInput payload/snapshot, or a query wrapper such as
 *   {source, stream_health} / {source, snapshot}
 * @param {{source?: string, source_id?: string, stream_health?: object|string, snapshot?: object|string}} [options]
 */
export function readSourceWatermark(rawInput, options = {}) {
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
  if (!source) {
    return {
      schema: WATERMARK_API_SCHEMA,
      ok: false,
      gaps: [{ stage: "source", reason: "source_missing" }],
      source: null,
      state: "error",
      has_watermark: false,
      reason: "source_missing",
      watermark: null,
      watermark_published: null,
      watermark_item_id: null,
      last_success_at: null,
      updated_at: null,
      updated_ms: null,
      watermark_updated_at: null,
      lag_p95_seconds: null,
    };
  }

  let payloadRaw = firstDefined(
    input.stream_health,
    input.streamHealth,
    input.stream,
    input.health,
    input.snapshot,
    opts.stream_health,
    opts.streamHealth,
    opts.snapshot,
  );
  if (payloadRaw === undefined) {
    if (typeof rawInput === "string" || Array.isArray(rawInput) || Array.isArray(input.sources) || Array.isArray(input.rows)) {
      payloadRaw = rawInput;
    } else if (hasMarker(input)) {
      payloadRaw = input;
    } else if (isObject(input.payload) || isObject(input.data) || isObject(input.result) || isObject(input.body)) {
      payloadRaw = firstDefined(input.payload, input.data, input.result, input.body);
    } else if (input.content !== undefined || input.structuredContent !== undefined) {
      payloadRaw = rawInput;
    }
  }
  if (payloadRaw === undefined || payloadRaw === null || payloadRaw === "") {
    return {
      schema: WATERMARK_API_SCHEMA,
      ok: false,
      gaps: [{ stage: "payload", reason: "payload_missing" }],
      source,
      state: "error",
      has_watermark: false,
      reason: "payload_missing",
      watermark: null,
      watermark_published: null,
      watermark_item_id: null,
      last_success_at: null,
      updated_at: null,
      updated_ms: null,
      watermark_updated_at: null,
      lag_p95_seconds: null,
    };
  }

  const { value: unwrapped, unreadable } = unwrapPayload(payloadRaw);
  if (unreadable) {
    return {
      schema: WATERMARK_API_SCHEMA,
      ok: false,
      gaps: [{ stage: "payload", reason: "payload_unreadable" }],
      source,
      state: "error",
      has_watermark: false,
      reason: "payload_unreadable",
      watermark: null,
      watermark_published: null,
      watermark_item_id: null,
      last_success_at: null,
      updated_at: null,
      updated_ms: null,
      watermark_updated_at: null,
      lag_p95_seconds: null,
    };
  }

  const gaps = [];
  const row = pickRow(unwrapped, source, gaps);
  if (!row) {
    return {
      schema: WATERMARK_API_SCHEMA,
      ok: false,
      gaps,
      source,
      state: "error",
      has_watermark: false,
      reason: gaps[0]?.reason ?? "source_not_found",
      watermark: null,
      watermark_published: null,
      watermark_item_id: null,
      last_success_at: null,
      updated_at: null,
      updated_ms: null,
      watermark_updated_at: null,
      lag_p95_seconds: null,
    };
  }

  const sourceStatus = firstText(row.status, row.state) || null;
  const publishedRaw = firstDefined(
    row.watermark_published,
    row.watermarkPublished,
    row.watermark?.published_at,
    row.watermark?.publishedAt,
  );
  const publishedText =
    publishedRaw === null || publishedRaw === undefined ? "" : String(publishedRaw).trim();
  const itemId = firstText(
    row.watermark_item_id,
    row.watermarkItemId,
    row.watermark?.item_id,
    row.watermark?.itemId,
    row.item_id,
    row.itemId,
  );
  const lastSuccessRaw = firstDefined(row.last_success_at, row.lastSuccessAt, row.watermark?.last_success_at);
  const lastSuccessText =
    lastSuccessRaw === null || lastSuccessRaw === undefined ? "" : String(lastSuccessRaw).trim();
  const updatedRaw = firstDefined(
    row.watermark_updated_at,
    row.watermarkUpdatedAt,
    row.watermark?.updated_at,
    row.watermark?.updatedAt,
    row.last_success_at,
    row.lastSuccessAt,
    row.updated_at,
    row.updatedAt,
  );
  const updatedText = updatedRaw === null || updatedRaw === undefined ? "" : String(updatedRaw).trim();
  const lagRaw = firstDefined(row.lag_p95_seconds, row.lagP95Seconds, row.watermark?.lag_p95_seconds);
  const lag = typeof lagRaw === "number" && Number.isFinite(lagRaw) ? lagRaw : null;

  // No watermark value at all: explicit "no watermark" state, never 0 / {}.
  if (!publishedText && !itemId) {
    return noWatermark({
      source,
      sourceStatus,
      lastSuccessText: lastSuccessText || null,
      reason: lastSuccessText ? "watermark_missing" : "never_succeeded",
      lag,
    });
  }

  const info = { sourceStatus, lastSuccessText: lastSuccessText || null, lag };

  if (!publishedText) {
    return invalid(source, "watermark_missing", { item_id: itemId }, info);
  }
  const publishedMs = parseTimeMs(publishedText);
  if (!isValidWatermarkMs(publishedMs)) {
    return invalid(source, "watermark_time_invalid", { value: publishedText }, info);
  }
  if (!itemId) {
    return invalid(source, "watermark_item_id_missing", { published_at: publishedText }, info);
  }
  if (!updatedText) {
    return invalid(source, "updated_at_missing", { item_id: itemId }, info);
  }
  const updatedMs = parseTimeMs(updatedText);
  if (!isValidWatermarkMs(updatedMs)) {
    return invalid(source, "updated_at_invalid", { value: updatedText }, info);
  }

  const watermark = {
    published_at: publishedText,
    published_ms: publishedMs,
    item_id: itemId,
    updated_at: updatedText,
    updated_ms: updatedMs,
    last_success_at: lastSuccessText || null,
    lag_p95_seconds: lag,
  };

  return {
    schema: WATERMARK_API_SCHEMA,
    ok: true,
    gaps: [],
    source,
    state: "watermark",
    has_watermark: true,
    reason: null,
    source_status: sourceStatus,
    watermark_published: watermark.published_at,
    watermark_item_id: watermark.item_id,
    last_success_at: watermark.last_success_at,
    updated_at: watermark.updated_at,
    updated_ms: watermark.updated_ms,
    watermark_updated_at: watermark.updated_at,
    lag_p95_seconds: lag,
    watermark,
  };
}