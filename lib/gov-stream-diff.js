// ── Stream diff between two watermark points (gov-politics us-gov-stream-diff) ──
//
// Answers "what did this source add or update between two points?" from the two
// fd-info/stream_health watermarks plus the fd-info/list_since pages fetched for
// the interval:
//
//   · endpoints are two per-source watermark records (source,
//     watermark_published, watermark_item_id) — either single source rows or
//     whole stream_health snapshots ({sources:[...]}) from which the requested
//     source row is picked; a missing/null watermark or an unparseable time
//     fails closed instead of being treated as zero
//   · list_since pages (newest first by publish time) are traversed in order;
//     a final page that still advertises next_cursor / has_more without a
//     following page means the listing is incomplete and fails closed
//     (`list_incomplete`) — a partial page set is never presented as the diff
//   · an item is NEW when its publish time falls in (from, to] (a same-timestamp
//     watermark advance is disambiguated by watermark_item_id); it is UPDATED
//     when it was published at/before `from` but its updated_at falls in
//     (from, to]. Items published after `to`, items at/before `from` (including
//     the old watermark item itself) and items from other sources are excluded
//     and counted — never returned to pad the list
//   · when the two watermarks are identical the result is an explicit empty diff
//     (empty=true, reason="no_change") that still carries both endpoint
//     watermarks; stale listing rows are counted, not emitted
//   · when the watermarks differ the returned list must reconcile with the end
//     watermark: the start watermark item is never included and the end
//     watermark's item id must appear in the diff (and no returned item may be
//     published after it) — otherwise the diff fails closed with
//     diff_empty_despite_watermark_change / end_watermark_item_mismatch

export const STREAM_DIFF_SCHEMA = "gov-stream-diff/v1";

const ENDPOINT_MARKERS = Object.freeze([
  "sources",
  "source",
  "watermark_published",
  "watermarkPublished",
  "watermark_item_id",
  "watermarkItemId",
  "published_at",
  "publishedAt",
  "published",
]);

const LIST_MARKERS = Object.freeze([
  "items",
  "results",
  "rows",
  "records",
  "entries",
  "data",
  "pages",
  "next_cursor",
  "nextCursor",
  "has_more",
  "hasMore",
]);

const PAGE_ITEM_KEYS = Object.freeze(["items", "results", "rows", "records", "entries", "data"]);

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

/** Parse ISO strings, Date objects, epoch ms or epoch seconds → epoch ms. */
export function parseTimeMs(value) {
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
      // non-JSON text content is not the payload
    }
  }
  return null;
}

function hasMarker(obj, markers) {
  for (const key of markers) {
    if (obj[key] === undefined) continue;
    // `data`/`entries` count as a listing payload only when they are arrays;
    // an object under those keys is a transport wrapper to unwrap.
    if ((key === "data" || key === "entries") && !Array.isArray(obj[key])) continue;
    return true;
  }
  return false;
}

/** Unwrap MCP transport wrappers ({content:[{text}], structuredContent, result/data/payload). */
function unwrapPayload(raw, markers) {
  let cur = raw;
  if (typeof cur === "string") {
    try {
      cur = JSON.parse(cur);
    } catch {
      return cur;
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
    if (!hasMarker(cur, markers)) {
      let unwrapped = false;
      for (const key of ["result", "data", "payload", "response", "list"]) {
        if (isObject(cur[key]) || Array.isArray(cur[key])) {
          cur = cur[key];
          unwrapped = true;
          break;
        }
      }
      if (unwrapped) continue;
    }
    break;
  }
  return cur;
}

function pickSourceFromRow(row) {
  if (!isObject(row)) return null;
  return firstText(row.source, row.source_id, row.sourceId, row.feed, row.name, row.id) || null;
}

function inferSource(fromRaw, toRaw) {
  for (const raw of [fromRaw, toRaw]) {
    if (raw === undefined || raw === null || raw === "") continue;
    const payload = unwrapPayload(raw, ENDPOINT_MARKERS);
    if (typeof payload === "string") continue;
    if (Array.isArray(payload)) {
      const names = [...new Set(payload.filter(isObject).map(pickSourceFromRow).filter(Boolean))];
      if (names.length === 1) return names[0];
      continue;
    }
    if (!isObject(payload)) continue;
    if (Array.isArray(payload.sources)) {
      const names = [...new Set(payload.sources.filter(isObject).map(pickSourceFromRow).filter(Boolean))];
      if (names.length === 1) return names[0];
    } else {
      const rowSource = pickSourceFromRow(payload);
      if (rowSource) return rowSource;
    }
  }
  return "";
}

function normalizeEndpointRow(row, { side, source, gaps }) {
  const rowSource = pickSourceFromRow(row);
  if (rowSource && source && rowSource !== source) {
    gaps.push({ stage: "endpoint", reason: "endpoint_source_mismatch", side, expected: source, actual: rowSource });
  }
  const publishedRaw = firstDefined(
    row.watermark_published,
    row.watermarkPublished,
    row.published_at,
    row.publishedAt,
    row.published,
  );
  const published = publishedRaw === null || publishedRaw === undefined ? null : String(publishedRaw).trim() || null;
  const publishedMs = published ? parseTimeMs(published) : null;
  const itemId = firstText(row.watermark_item_id, row.watermarkItemId, row.item_id, row.itemId) || null;
  if (!published) {
    gaps.push({ stage: "watermark", reason: "watermark_missing", side });
  } else if (publishedMs === null) {
    gaps.push({ stage: "watermark", reason: "watermark_time_invalid", side, value: published });
  } else if (!itemId) {
    gaps.push({ stage: "watermark", reason: "watermark_item_id_missing", side });
  }
  const lagRaw = firstDefined(row.lag_p95_seconds, row.lagP95Seconds);
  return {
    source: rowSource || source || null,
    status: firstText(row.status, row.state) || null,
    watermark_published: published,
    watermark_published_ms: publishedMs,
    watermark_item_id: itemId,
    last_success_at: firstText(row.last_success_at, row.lastSuccessAt) || null,
    lag_p95_seconds: typeof lagRaw === "number" && Number.isFinite(lagRaw) ? lagRaw : null,
  };
}

function readEndpoint(raw, { side, source, gaps }) {
  if (raw === undefined || raw === null || raw === "") {
    gaps.push({ stage: "endpoint", reason: `${side}_missing` });
    return null;
  }
  const payload = unwrapPayload(raw, ENDPOINT_MARKERS);
  if (typeof payload === "string") {
    const timeText = payload.trim();
    const ms = parseTimeMs(timeText);
    const endpoint = {
      source: source || null,
      status: null,
      watermark_published: timeText || null,
      watermark_published_ms: ms,
      watermark_item_id: null,
      last_success_at: null,
      lag_p95_seconds: null,
    };
    if (!timeText) gaps.push({ stage: "watermark", reason: "watermark_missing", side });
    else if (ms === null) gaps.push({ stage: "watermark", reason: "watermark_time_invalid", side, value: timeText });
    else gaps.push({ stage: "watermark", reason: "watermark_item_id_missing", side });
    return endpoint;
  }
  if (Array.isArray(payload)) {
    const row = payload.find((item) => isObject(item) && pickSourceFromRow(item) === source) ?? null;
    if (!row) {
      gaps.push({ stage: "endpoint", reason: "endpoint_source_missing", side, source: source || null });
      return null;
    }
    return normalizeEndpointRow(row, { side, source, gaps });
  }
  if (!isObject(payload)) {
    gaps.push({ stage: "endpoint", reason: `${side}_invalid` });
    return null;
  }
  if (Array.isArray(payload.sources) || Array.isArray(payload.rows)) {
    const rows = Array.isArray(payload.sources) ? payload.sources : payload.rows;
    const row = rows.find((item) => isObject(item) && pickSourceFromRow(item) === source) ?? null;
    if (!row) {
      gaps.push({ stage: "endpoint", reason: "endpoint_source_missing", side, source: source || null });
      return null;
    }
    return normalizeEndpointRow(row, { side, source, gaps });
  }
  return normalizeEndpointRow(payload, { side, source, gaps });
}

function isPageLike(value) {
  if (!isObject(value)) return false;
  if (PAGE_ITEM_KEYS.some((key) => Array.isArray(value[key]))) return true;
  return ["next_cursor", "nextCursor", "has_more", "hasMore"].some((key) => key in value);
}

function normalizePage(rawPage) {
  const page = isObject(rawPage) ? rawPage : {};
  let items = [];
  for (const key of PAGE_ITEM_KEYS) {
    if (Array.isArray(page[key])) {
      items = page[key];
      break;
    }
  }
  const nextCursorRaw = firstDefined(page.next_cursor, page.nextCursor);
  const nextCursor =
    nextCursorRaw === null || nextCursorRaw === undefined ? null : String(nextCursorRaw).trim() || null;
  const hasMoreRaw = firstDefined(page.has_more, page.hasMore);
  return { items, next_cursor: nextCursor, has_more: hasMoreRaw === true };
}

function normalizeListPages(rawPayload) {
  let payload = rawPayload;
  if (typeof payload === "string") {
    try {
      payload = JSON.parse(payload);
    } catch {
      return [];
    }
  }
  if (Array.isArray(payload)) {
    if (payload.length > 0 && payload.every(isPageLike)) {
      return payload.map((page) => normalizePage(unwrapPayload(page, LIST_MARKERS)));
    }
    return [normalizePage({ items: payload })];
  }
  const unwrapped = unwrapPayload(payload, LIST_MARKERS);
  if (Array.isArray(unwrapped)) return normalizeListPages(unwrapped);
  if (!isObject(unwrapped)) return [];
  if (Array.isArray(unwrapped.pages)) {
    const out = [];
    for (const page of unwrapped.pages) {
      if (Array.isArray(page)) out.push(normalizePage({ items: page }));
      else out.push(normalizePage(unwrapPayload(page, LIST_MARKERS)));
    }
    return out;
  }
  return [normalizePage(unwrapped)];
}

function publicWatermark(endpoint) {
  return {
    source: endpoint.source,
    status: endpoint.status,
    watermark_published: endpoint.watermark_published,
    watermark_item_id: endpoint.watermark_item_id,
    last_success_at: endpoint.last_success_at,
    lag_p95_seconds: endpoint.lag_p95_seconds,
  };
}

/**
 * Diff one source's stream between two watermark points.
 *
 * @param {{
 *   source?: string,
 *   from?: object|string,
 *   to?: object|string,
 *   list_since?: object|object[],
 *   watermarks?: {from?: object, to?: object},
 *   endpoints?: {from?: object, to?: object},
 * }} rawInput
 * @param {{source?: string, from?: object|string, to?: object|string, list_since?: object|object[]}} [options]
 */
export function diffSourceStream(rawInput, options = {}) {
  const input = isObject(rawInput) ? rawInput : {};
  const opts = isObject(options) ? options : {};
  const gaps = [];

  const fromRaw = firstDefined(
    input.from,
    input.from_watermark,
    input.fromWatermark,
    input.watermark_from,
    input.watermarkFrom,
    input.start,
    input.start_watermark,
    input.startWatermark,
    input.watermarks?.from,
    input.endpoints?.from,
    input.range?.from,
    input.interval?.from,
    opts.from,
  );
  const toRaw = firstDefined(
    input.to,
    input.to_watermark,
    input.toWatermark,
    input.watermark_to,
    input.watermarkTo,
    input.end,
    input.end_watermark,
    input.endWatermark,
    input.watermarks?.to,
    input.endpoints?.to,
    input.range?.to,
    input.interval?.to,
    opts.to,
  );

  let source = firstText(input.source, input.source_id, input.sourceId, opts.source) || "";
  if (!source) source = inferSource(fromRaw, toRaw);
  if (!source) gaps.push({ stage: "source", reason: "source_missing" });

  const from = source ? readEndpoint(fromRaw, { side: "from", source, gaps }) : null;
  const to = source ? readEndpoint(toRaw, { side: "to", source, gaps }) : null;
  const fromMs = from ? from.watermark_published_ms : null;
  const toMs = to ? to.watermark_published_ms : null;
  const fromItemId = from?.watermark_item_id ?? null;
  const toItemId = to?.watermark_item_id ?? null;

  if (fromMs !== null && toMs !== null && fromMs > toMs) {
    gaps.push({
      stage: "interval",
      reason: "watermark_regressed",
      from_ms: fromMs,
      to_ms: toMs,
      from: from?.watermark_published ?? null,
      to: to?.watermark_published ?? null,
    });
  }
  const intervalUsable = fromMs !== null && toMs !== null && fromMs <= toMs;

  const listingRaw = firstDefined(
    input.list_since,
    input.listSince,
    input.listing,
    input.pages,
    input.items,
    input.results,
    input.rows,
    input.list,
    opts.list_since,
    opts.listSince,
    opts.listing,
    opts.pages,
    opts.items,
  );
  const listingProvided = listingRaw !== undefined && listingRaw !== null && listingRaw !== "";
  let pages = [];
  let listingReason = null;
  if (!listingProvided) {
    gaps.push({ stage: "listing", reason: "listing_missing" });
  } else {
    const listingPayload = unwrapPayload(listingRaw, LIST_MARKERS);
    if (isObject(listingPayload)) {
      listingReason =
        firstText(listingPayload.reason, listingPayload.empty_reason, listingPayload.emptyReason) || null;
    }
    pages = normalizeListPages(listingPayload);
    if (pages.length === 0) gaps.push({ stage: "listing", reason: "listing_unreadable" });
  }
  const lastPage = pages.length > 0 ? pages[pages.length - 1] : null;
  const listingComplete = Boolean(lastPage) && !lastPage.next_cursor && lastPage.has_more !== true;
  if (lastPage && !listingComplete) {
    gaps.push({
      stage: "listing",
      reason: "list_incomplete",
      cursor: lastPage.next_cursor,
      has_more: lastPage.has_more === true,
      pages: pages.length,
    });
  }

  const rawItems = [];
  for (const page of pages) rawItems.push(...page.items);

  const timeChanged =
    fromMs !== null && toMs !== null
      ? fromMs !== toMs
      : Boolean(from && to && from.watermark_published !== to.watermark_published);
  const itemIdChanged = Boolean(fromItemId && toItemId && fromItemId !== toItemId);
  const changed = Boolean(from && to) && (timeChanged || itemIdChanged);
  const sameTimeAdvance = intervalUsable && fromMs === toMs && Boolean(fromItemId && toItemId && fromItemId !== toItemId);

  const items = [];
  const seen = new Map();
  let excludedStale = 0;
  let excludedAfter = 0;
  let excludedOutOfSource = 0;
  let excludedUnclassified = 0;
  let invalid = 0;
  let duplicates = 0;

  for (const [index, raw] of rawItems.entries()) {
    const obj = isObject(raw) ? raw : null;
    if (!obj) {
      invalid += 1;
      gaps.push({ stage: "item", reason: "item_invalid_shape", index });
      continue;
    }
    const id =
      firstText(obj.doc_id, obj.docId, obj.item_id, obj.itemId, obj.id, obj.stable_id, obj.stableId) || null;
    if (!id) {
      invalid += 1;
      gaps.push({ stage: "item", reason: "item_id_missing", index });
      continue;
    }
    const itemSource = firstText(obj.source, obj.source_id, obj.sourceId, obj.feed, obj.channel) || null;
    if (!itemSource) {
      invalid += 1;
      gaps.push({ stage: "item", reason: "item_source_missing", item: id, index });
      continue;
    }
    if (source && itemSource !== source) {
      excludedOutOfSource += 1;
      continue;
    }
    const publishedRaw = firstDefined(
      obj.published_at,
      obj.publishedAt,
      obj.published,
      obj.publish_time,
      obj.publishTime,
      obj.time,
      obj.date,
    );
    const publishedText =
      publishedRaw === null || publishedRaw === undefined ? null : String(publishedRaw).trim() || null;
    const publishedMs = publishedText ? parseTimeMs(publishedText) : null;
    if (!publishedText) {
      invalid += 1;
      gaps.push({ stage: "item", reason: "item_time_missing", item: id, index });
      continue;
    }
    if (publishedMs === null) {
      invalid += 1;
      gaps.push({ stage: "item", reason: "item_time_invalid", item: id, index, value: publishedText });
      continue;
    }
    const updatedRaw = firstDefined(obj.updated_at, obj.updatedAt, obj.updated, obj.modified_at, obj.modifiedAt);
    const updatedText = updatedRaw === null || updatedRaw === undefined ? null : String(updatedRaw).trim() || null;
    const updatedMs = updatedText ? parseTimeMs(updatedText) : null;
    if (updatedText && updatedMs === null) {
      gaps.push({ stage: "item", reason: "item_updated_at_invalid", item: id, index, value: updatedText });
    }
    if (seen.has(id)) {
      duplicates += 1;
      gaps.push({ stage: "item", reason: "duplicate_item", item: id, first_index: seen.get(id), index });
      continue;
    }
    seen.set(id, index);

    if (!intervalUsable) {
      excludedUnclassified += 1;
      continue;
    }
    if (fromItemId && id === fromItemId) {
      excludedStale += 1;
      continue;
    }
    if (publishedMs > toMs) {
      excludedAfter += 1;
      continue;
    }
    let change = null;
    if (publishedMs > fromMs) change = "new";
    else if (sameTimeAdvance && publishedMs === toMs) change = "new";
    else if (updatedMs !== null && updatedMs > fromMs && updatedMs <= toMs) change = "updated";
    if (!change) {
      excludedStale += 1;
      continue;
    }
    const title = firstText(obj.title, obj.headline) || null;
    const url = firstText(obj.url, obj.link, obj.source_url, obj.sourceUrl) || null;
    const timeText = change === "new" ? publishedText : updatedText;
    const timeMs = change === "new" ? publishedMs : updatedMs;
    items.push({
      id,
      source: itemSource,
      title,
      url,
      change,
      published_at: publishedText,
      published_ms: publishedMs,
      updated_at: updatedText,
      updated_ms: updatedMs,
      time: timeText,
      time_ms: timeMs,
    });
  }

  items.sort((a, b) => b.time_ms - a.time_ms || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  let newest = null;
  for (const item of items) {
    if (!newest) {
      newest = item;
      continue;
    }
    if (item.published_ms > newest.published_ms) newest = item;
    else if (item.published_ms === newest.published_ms && toItemId && item.id === toItemId) newest = item;
  }
  let endItemMatch = null;
  if (toItemId && items.length > 0) {
    const endpointItem = items.find((item) => item.id === toItemId) ?? null;
    endItemMatch = Boolean(endpointItem) && items.every((item) => item.published_ms <= endpointItem.published_ms);
  }
  if (changed) {
    if (items.length === 0) {
      gaps.push({
        stage: "diff",
        reason: "diff_empty_despite_watermark_change",
        from: from?.watermark_published ?? null,
        to: to?.watermark_published ?? null,
        listing_reason: listingReason,
      });
    } else if (toItemId && endItemMatch !== true) {
      gaps.push({
        stage: "diff",
        reason: "end_watermark_item_mismatch",
        expected: toItemId,
        actual: newest?.id ?? null,
      });
    }
  }

  const sameEndpoints =
    Boolean(from && to) &&
    intervalUsable &&
    !changed &&
    (fromItemId ?? null) === (toItemId ?? null) &&
    fromMs === toMs;
  let reason = null;
  if (sameEndpoints) reason = "no_change";
  else if (changed && items.length === 0) reason = "no_items_despite_change";

  const counts = {
    items: items.length,
    new: items.filter((item) => item.change === "new").length,
    updated: items.filter((item) => item.change === "updated").length,
    scanned: rawItems.length,
    pages: pages.length,
    excluded_stale: excludedStale,
    excluded_after_interval: excludedAfter,
    excluded_out_of_source: excludedOutOfSource,
    excluded_unclassified: excludedUnclassified,
    invalid,
    duplicates,
  };

  return {
    schema: STREAM_DIFF_SCHEMA,
    ok: gaps.length === 0,
    gaps,
    source: source || null,
    interval: {
      from: from?.watermark_published ?? null,
      to: to?.watermark_published ?? null,
      from_ms: fromMs,
      to_ms: toMs,
      duration_seconds: fromMs !== null && toMs !== null ? Math.round((toMs - fromMs) / 1000) : null,
    },
    watermarks: {
      from: from ? publicWatermark(from) : null,
      to: to ? publicWatermark(to) : null,
    },
    watermark_diff: {
      changed,
      time_changed: timeChanged,
      item_id_changed: itemIdChanged,
      from_published: from?.watermark_published ?? null,
      to_published: to?.watermark_published ?? null,
      from_item_id: fromItemId,
      to_item_id: toItemId,
      newest_published_item_id: newest?.id ?? null,
      end_item_match: endItemMatch,
    },
    listing: {
      pages: pages.length,
      complete: listingComplete,
      next_cursor: lastPage?.next_cursor ?? null,
      has_more: lastPage?.has_more === true,
      reason: listingReason,
    },
    items,
    counts,
    empty: items.length === 0,
    reason,
  };
}