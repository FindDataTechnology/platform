// ── Regime indicator time series (gov-politics us-gov-regime-indicators) ──
//
// Reads the virtual/zhengxin (or fd-zhengxin-reference) MCP response for
// "regime_timeseries" — V-Dem v2x_* aggregate indicators by country × year:
//
//   · rows are normalized to country × year × v2x_* indicator; every row must
//     resolve its 口径 (indicator_note / indicator_notes map) and provenance
//     (source + snapshot_version, with row-level fields overriding the
//     response-level provenance); anything missing becomes an explicit gap and
//     is never fabricated
//   · series are grouped by country × indicator and ordered by year ascending;
//     duplicate rows / count mismatches are flagged rather than silently merged
//   · empty results must carry a `reason`; empty without reason is fail-closed
//     (`empty_without_reason`), empty with reason is a valid result
//   · readSharedToolFaceSession checks that stream_health and regime_timeseries
//     were called in one session on the same gateway_mcp face, that the face is
//     registered in domains.json faces (gateway_mcp virtual/zhengxin), and that
//     the calls arrived in order (stream_health first)

export const REGIME_TIMESERIES_SCHEMA = "regime-timeseries/v1";
export const SHARED_TOOL_FACE_SCHEMA = "shared-tool-face-session/v1";
export const V2X_INDICATOR_RE = /^v2x_[a-z0-9_]+$/i;

const REGIME_MARKERS = Object.freeze([
  "rows",
  "series",
  "groups",
  "points",
  "values",
  "observations",
  "indicator_notes",
  "indicatorNotes",
  "provenance",
  "query",
  "indicator",
  "year",
]);

const ROW_KEYS = Object.freeze(["rows", "items", "observations", "values", "points"]);
const PROVENANCE_REQUIRED = Object.freeze(["source", "snapshot_version"]);

function text(value) {
  if (value === null || value === undefined) return "";
  return typeof value === "string" ? value.trim() : String(value).trim();
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function firstText(...values) {
  for (const value of values) {
    const out = text(value);
    if (out) return out;
  }
  return "";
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
      // non-JSON text content is not the regime payload
    }
  }
  return null;
}

function looksLikeRegimePayload(obj) {
  return isObject(obj) && REGIME_MARKERS.some((key) => obj[key] !== undefined);
}

/** Unwrap MCP transport wrappers ({content:[{text}], structuredContent, result/data/payload}). */
function unwrapMcpPayload(raw) {
  let cur = raw;
  if (typeof cur === "string") {
    try {
      cur = JSON.parse(cur);
    } catch {
      return {};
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
    if (!looksLikeRegimePayload(cur)) {
      let unwrapped = false;
      for (const key of ["result", "data", "payload", "regime_timeseries", "regimeTimeseries", "timeseries"]) {
        if (isObject(cur[key])) {
          cur = cur[key];
          unwrapped = true;
          break;
        }
      }
      if (unwrapped) continue;
    }
    break;
  }
  return isObject(cur) ? cur : {};
}

/** Unwrap MCP wrappers for a regime_timeseries response payload. */
export function unwrapRegimePayload(raw) {
  return unwrapMcpPayload(raw);
}

function normalizeYear(raw) {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = typeof raw === "number" ? raw : Number(String(raw).trim());
  if (!Number.isInteger(n) || n < 1700 || n > 2200) return null;
  return n;
}

function normalizeValue(raw) {
  if (typeof raw === "number" && Number.isFinite(raw)) return { valid: true, value: raw };
  if (typeof raw === "string" && raw.trim() !== "") {
    const n = Number(raw.trim());
    if (Number.isFinite(n)) return { valid: true, value: n };
  }
  return { valid: false, value: null };
}

function normalizeCountry(raw) {
  if (isObject(raw)) {
    return {
      code: firstText(raw.country_text_id, raw.countryTextId, raw.country_code, raw.countryCode, raw.iso3, raw.code, raw.id) || null,
      label: firstText(raw.name, raw.label, raw.official_name, raw.title) || null,
    };
  }
  const s = text(raw);
  return { code: s || null, label: null };
}

function normalizeQuery(payload) {
  const query = isObject(payload.query)
    ? payload.query
    : isObject(payload.params)
      ? payload.params
      : isObject(payload.request)
        ? payload.request
        : {};
  const rawCountry =
    query.country ??
    query.country_text_id ??
    query.countryTextId ??
    payload.country ??
    payload.country_text_id ??
    payload.countryTextId;
  const c = normalizeCountry(rawCountry);
  const code =
    firstText(
      c.code,
      payload.country_text_id,
      payload.countryTextId,
      query.country_text_id,
      query.countryTextId,
      query.country_code,
    ) || null;
  const label =
    firstText(
      c.label,
      payload.country_label,
      payload.countryLabel,
      payload.country_name,
      payload.countryName,
      query.country_label,
      query.countryLabel,
      query.country_name,
      query.countryName,
    ) || null;
  const yearsRaw = payload.years ?? query.years ?? payload.survey_years ?? payload.surveyYears;
  const years = Array.isArray(yearsRaw) ? yearsRaw.map((y) => normalizeYear(y)).filter((y) => y !== null) : [];
  const indRaw = payload.indicators ?? query.indicators ?? payload.variables;
  const indicators = Array.isArray(indRaw) ? indRaw.map((x) => text(x)).filter(Boolean) : [];
  return { country: { code, label }, years, indicators };
}

function normalizeIndicatorNotes(payload) {
  const raw = payload.indicator_notes ?? payload.indicatorNotes ?? payload.notes ?? payload.calibers ?? {};
  const exact = new Map();
  const lower = new Map();
  if (isObject(raw)) {
    for (const [key, value] of Object.entries(raw)) {
      const note = isObject(value)
        ? firstText(value.note, value.definition, value.summary, value.text, value.description, value.zh, value.en)
        : text(value);
      if (!text(key) || !note) continue;
      exact.set(text(key), note);
      lower.set(text(key).toLowerCase(), note);
    }
  } else if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!isObject(item)) continue;
      const key = firstText(item.indicator, item.indicator_id, item.indicatorId, item.id, item.name);
      const note = firstText(item.note, item.definition, item.summary, item.description, item.text);
      if (!key || !note) continue;
      exact.set(key, note);
      lower.set(key.toLowerCase(), note);
    }
  }
  return { exact, lower };
}

function lookupNote(notes, indicator) {
  if (!indicator) return "";
  return notes.exact.get(indicator) ?? notes.lower.get(indicator.toLowerCase()) ?? "";
}

function normalizeProvenance(raw, fallback = null) {
  const p = isObject(raw) ? raw : {};
  const f = isObject(fallback) ? fallback : {};
  const source = firstText(p.source, p.provider, p.authority, p.source_name, f.source);
  const snapshotVersion = firstText(
    p.snapshot_version,
    p.snapshotVersion,
    p.snapshot,
    p.version,
    f.snapshot_version,
    f.snapshotVersion,
  );
  const asOf = firstText(
    p.as_of,
    p.asOf,
    p.retrieved_at,
    p.retrievedAt,
    p.fetched_at,
    p.fetchedAt,
    p.date,
    f.as_of,
  );
  const attribution = firstText(p.attribution, p.license, p.citation, f.attribution);
  const asOfPresent = Boolean(asOf);
  const asOfValid = asOfPresent && Number.isFinite(Date.parse(asOf));
  const missing = [];
  if (!source) missing.push("source");
  if (!snapshotVersion) missing.push("snapshot_version");
  if (asOfPresent && !asOfValid) missing.push("as_of_unparseable");
  const present =
    Object.keys(p).some((key) => p[key] !== undefined && p[key] !== null && text(p[key]) !== "") ||
    Boolean(f.source || f.snapshot_version || f.as_of);
  return {
    present,
    source: source || null,
    snapshot_version: snapshotVersion || null,
    as_of: asOf || null,
    as_of_valid: asOfValid,
    attribution: attribution || null,
    missing,
    complete: missing.length === 0,
  };
}

function rowProvenance(row, top) {
  const rowProv = isObject(row.provenance) ? row.provenance : {};
  return normalizeProvenance(
    {
      source: firstText(row.provider, row.source, rowProv.source, rowProv.provider, rowProv.authority),
      snapshot_version: firstText(
        row.snapshot_version,
        row.snapshotVersion,
        row.snapshot,
        rowProv.snapshot_version,
        rowProv.snapshotVersion,
      ),
      as_of: firstText(
        row.as_of,
        row.asOf,
        row.retrieved_at,
        row.fetched_at,
        rowProv.as_of,
        rowProv.asOf,
        rowProv.retrieved_at,
        rowProv.fetched_at,
      ),
      attribution: firstText(row.attribution, rowProv.attribution, rowProv.license),
    },
    top,
  );
}

function normalizeRowCountry(row, fallback) {
  const objCountry = normalizeCountry(row.country);
  const code = firstText(
    row.country_text_id,
    row.countryTextId,
    row.country_code,
    row.countryCode,
    row.iso3,
    row.iso3c,
    objCountry.code,
  );
  const label = firstText(
    row.country_label,
    row.countryLabel,
    row.country_name,
    row.countryName,
    objCountry.label,
    code && fallback?.code && code === fallback.code ? fallback.label : "",
  );
  if (code) return { country: code, country_label: label || null };
  if (label) return { country: label, country_label: label };
  if (fallback?.code) return { country: fallback.code, country_label: fallback.label || null };
  if (fallback?.label) return { country: fallback.label, country_label: fallback.label };
  return { country: null, country_label: null };
}

function collectRawRows(payload) {
  for (const key of ROW_KEYS) {
    if (Array.isArray(payload[key])) return { rows: payload[key], shape: key };
  }
  const groups = Array.isArray(payload.series)
    ? payload.series
    : Array.isArray(payload.groups)
      ? payload.groups
      : null;
  if (groups) {
    const flat = groups.every(
      (g) =>
        isObject(g) &&
        (g.year !== undefined || g.survey_year !== undefined || g.surveyYear !== undefined) &&
        !Array.isArray(g.points) &&
        !Array.isArray(g.values),
    );
    if (flat) return { rows: groups, shape: "series" };
    const rows = [];
    for (const group of groups) {
      if (!isObject(group)) continue;
      const points = Array.isArray(group.points)
        ? group.points
        : Array.isArray(group.values)
          ? group.values
          : Array.isArray(group.rows)
            ? group.rows
            : [];
      const inherited = {};
      for (const key of [
        "country",
        "country_text_id",
        "countryTextId",
        "country_code",
        "countryCode",
        "country_label",
        "country_name",
        "indicator",
        "indicator_id",
        "indicatorId",
        "indicator_note",
        "indicatorNote",
        "provenance",
        "source",
        "snapshot_version",
        "snapshotVersion",
        "as_of",
      ]) {
        if (group[key] !== undefined) inherited[key] = group[key];
      }
      for (const point of points) {
        if (isObject(point)) rows.push({ ...inherited, ...point });
        else if (point !== null && point !== undefined) rows.push({ ...inherited, value: point });
      }
    }
    return { rows, shape: "series_grouped" };
  }
  if (Array.isArray(payload.data)) return { rows: payload.data, shape: "data" };
  return { rows: [], shape: null };
}

function toDeclaredCount(payload) {
  for (const key of ["count", "row_count", "rowCount", "total", "returned", "n"]) {
    const raw = payload[key];
    if (raw === null || raw === undefined || raw === "") continue;
    const n = typeof raw === "number" ? raw : Number(String(raw).trim());
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function normalizeUpstreamGaps(payload) {
  const out = [];
  if (!Array.isArray(payload.gaps)) return out;
  for (const gap of payload.gaps) {
    if (isObject(gap)) {
      out.push({
        ...gap,
        stage: firstText(gap.stage) || "upstream",
        reason: firstText(gap.reason) || "unspecified",
      });
    } else if (text(gap)) {
      out.push({ stage: "upstream", reason: text(gap) });
    }
  }
  return out;
}

/**
 * Read a regime_timeseries payload (virtual/zhengxin / fd-zhengxin-reference
 * MCP response shape) into country × year v2x_* rows and grouped series.
 *
 * @param {unknown} rawInput raw payload or MCP transport wrapper
 */
export function readRegimeTimeseries(rawInput) {
  const payload = unwrapMcpPayload(rawInput);
  const gaps = [];
  const query = normalizeQuery(payload);
  const notes = normalizeIndicatorNotes(payload);

  const topRaw = isObject(payload.provenance) ? payload.provenance : {};
  const topFields = {
    source: firstText(payload.source, payload.provider, payload.authority),
    snapshot_version: firstText(payload.snapshot_version, payload.snapshotVersion, payload.snapshot),
    as_of: firstText(payload.as_of, payload.asOf, payload.retrieved_at, payload.retrievedAt),
    attribution: firstText(payload.attribution),
  };
  const provenance = normalizeProvenance(topRaw, topFields);

  const { rows: rawRows, shape } = collectRawRows(payload);
  const upstreamGaps = normalizeUpstreamGaps(payload);

  if (rawRows.length === 0) {
    const reason = firstText(payload.reason, payload.empty_reason, payload.emptyReason) || null;
    if (!reason) gaps.push({ stage: "empty", reason: "empty_without_reason" });
    gaps.push(...upstreamGaps);
    return {
      schema: REGIME_TIMESERIES_SCHEMA,
      ok: gaps.length === 0,
      gaps,
      query,
      shape,
      rows: [],
      series: [],
      counts: { rows: 0, countries: 0, indicators: 0, series: 0, years: 0 },
      declared_count: toDeclaredCount(payload),
      count_matches: true,
      provenance,
      empty: true,
      reason,
      reason_present: Boolean(reason),
    };
  }

  const seenKeys = new Map();
  const rows = rawRows.map((raw, index) => {
    const obj = isObject(raw) ? raw : {};
    const indicator = firstText(
      obj.indicator,
      obj.indicator_id,
      obj.indicatorId,
      obj.metric,
      obj.v2x_indicator,
      obj.variable,
    );
    const { country, country_label } = normalizeRowCountry(obj, query.country);
    const year = normalizeYear(obj.year ?? obj.survey_year ?? obj.surveyYear);
    const valueResult = normalizeValue(obj.value ?? obj.val ?? obj.score ?? obj.v2x_value);
    const note =
      firstText(
        obj.indicator_note,
        obj.indicatorNote,
        obj.caliber,
        obj.definition,
        obj.note,
        obj.description,
        lookupNote(notes, indicator),
      ) || null;
    const rowId =
      indicator && country && year !== null ? `${indicator}:${country}:${year}` : `row-${index + 1}`;

    let duplicate = false;
    if (indicator && country && year !== null) {
      const key = `${indicator}::${country}::${year}`;
      if (seenKeys.has(key)) {
        duplicate = true;
        gaps.push({ stage: "row", reason: "duplicate_row", item: rowId, first_index: seenKeys.get(key), index });
      } else {
        seenKeys.set(key, index);
      }
    }

    if (!indicator) {
      gaps.push({ stage: "row", reason: "indicator_missing", item: rowId, index });
    } else if (!V2X_INDICATOR_RE.test(indicator)) {
      gaps.push({ stage: "row", reason: "indicator_not_v2x", item: rowId, index, indicator });
    }
    if (!country) gaps.push({ stage: "row", reason: "country_missing", item: rowId, index });
    if (year === null) gaps.push({ stage: "row", reason: "year_invalid", item: rowId, index });
    if (!valueResult.valid) gaps.push({ stage: "row", reason: "value_missing", item: rowId, index });
    if (!note) gaps.push({ stage: "caliber", reason: "indicator_note_missing", item: rowId, index });

    const rowProv = rowProvenance(obj, provenance);
    for (const field of rowProv.missing) {
      gaps.push({ stage: "provenance", reason: `missing_${field}`, item: rowId, index });
    }

    const complete =
      Boolean(indicator) &&
      V2X_INDICATOR_RE.test(indicator) &&
      Boolean(country) &&
      year !== null &&
      valueResult.valid &&
      Boolean(note) &&
      rowProv.complete &&
      !duplicate;

    return {
      id: rowId,
      country,
      country_label,
      indicator,
      year,
      value: valueResult.value,
      indicator_note: note,
      caliber_complete: Boolean(note),
      provenance: rowProv,
      provenance_complete: rowProv.complete,
      duplicate,
      complete,
    };
  });

  gaps.push(...upstreamGaps);

  const declaredCount = toDeclaredCount(payload);
  const countMatches = declaredCount === null || declaredCount === rows.length;
  if (!countMatches) {
    gaps.push({ stage: "count", reason: "count_mismatch", declared: declaredCount, actual: rows.length });
  }

  const groups = new Map();
  for (const row of rows) {
    const key = `${row.country ?? "unknown"}::${row.indicator ?? "unknown"}`;
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        country: row.country,
        country_label: row.country_label,
        indicator: row.indicator,
        indicator_note: row.indicator_note,
        points: [],
        complete: true,
      });
    }
    const group = groups.get(key);
    group.points.push({ year: row.year, value: row.value, id: row.id, complete: row.complete });
    if (!group.indicator_note && row.indicator_note) group.indicator_note = row.indicator_note;
    if (!row.complete) group.complete = false;
  }
  const series = [];
  for (const group of groups.values()) {
    group.points.sort((a, b) => (a.year ?? Number.POSITIVE_INFINITY) - (b.year ?? Number.POSITIVE_INFINITY));
    group.years = group.points.map((point) => point.year);
    group.point_count = group.points.length;
    series.push(group);
  }

  const countries = new Set(rows.map((row) => row.country).filter(Boolean));
  const indicators = new Set(rows.map((row) => row.indicator).filter(Boolean));
  const years = new Set(rows.map((row) => row.year).filter((year) => year !== null));

  return {
    schema: REGIME_TIMESERIES_SCHEMA,
    ok: gaps.length === 0,
    gaps,
    query,
    shape,
    rows,
    series,
    counts: {
      rows: rows.length,
      countries: countries.size,
      indicators: indicators.size,
      series: series.length,
      years: years.size,
    },
    declared_count: declaredCount,
    count_matches: countMatches,
    provenance,
    empty: false,
    reason: null,
    reason_present: false,
  };
}

// ── Shared tool-face session (acc-gov-8) ──────────────────────────────────

/** Canonicalize a face URL for comparison (lowercase host, no trailing slash). */
export function normalizeFaceUrl(url) {
  const raw = text(url);
  if (!raw) return "";
  try {
    const parsed = new URL(raw);
    const pathname = parsed.pathname.replace(/\/+$/, "");
    return `${parsed.protocol}//${parsed.host.toLowerCase()}${pathname}`;
  } catch {
    return raw.replace(/\/+$/, "").toLowerCase();
  }
}

/** Last segment of a tool name (`virtual__stream_health` → `stream_health`). */
export function toolBaseName(tool) {
  const raw = text(tool).toLowerCase();
  if (!raw) return "";
  const parts = raw.split(/[/:]+|__+/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : raw;
}

function normalizeStreamHealth(raw) {
  let payload;
  if (Array.isArray(raw)) payload = { sources: raw };
  else payload = unwrapMcpPayload(raw);
  let rawSources = [];
  for (const key of ["sources", "rows", "items", "data"]) {
    if (Array.isArray(payload[key])) {
      rawSources = payload[key];
      break;
    }
  }
  const reason = firstText(payload.reason, payload.empty_reason, payload.emptyReason) || null;
  const gaps = [];
  const sources = rawSources.filter(isObject).map((row) => ({
    source: firstText(row.source, row.id, row.name) || null,
    status: firstText(row.status, row.state) || null,
    watermark_published: row.watermark_published ?? row.watermarkPublished ?? null,
    last_success_at: firstText(row.last_success_at, row.lastSuccessAt) || null,
    consecutive_failures:
      typeof row.consecutive_failures === "number"
        ? row.consecutive_failures
        : typeof row.consecutiveFailures === "number"
          ? row.consecutiveFailures
          : null,
    lag_p95_seconds:
      typeof row.lag_p95_seconds === "number"
        ? row.lag_p95_seconds
        : typeof row.lagP95Seconds === "number"
          ? row.lagP95Seconds
          : null,
  }));
  if (sources.some((row) => !row.source)) gaps.push({ stage: "stream_health", reason: "source_missing" });
  if (sources.length === 0 && !reason) gaps.push({ stage: "stream_health", reason: "empty_without_reason" });
  return {
    ok: gaps.length === 0,
    empty: sources.length === 0,
    count: sources.length,
    sources,
    reason,
    gaps,
  };
}

function pickCallResult(obj) {
  for (const key of ["result", "output", "response", "payload"]) {
    if (obj[key] !== undefined) return obj[key];
  }
  if (Array.isArray(obj.content)) return { content: obj.content };
  return null;
}

function unwrapSessionPayload(rawInput) {
  let cur = rawInput;
  if (typeof cur === "string") {
    try {
      cur = JSON.parse(cur);
    } catch {
      return {};
    }
  }
  for (let depth = 0; depth < 4; depth += 1) {
    if (!isObject(cur)) return {};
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
    if (cur.calls === undefined && cur.tool_calls === undefined && cur.toolCalls === undefined) {
      let unwrapped = false;
      for (const key of ["result", "data", "payload", "session"]) {
        if (isObject(cur[key])) {
          cur = cur[key];
          unwrapped = true;
          break;
        }
      }
      if (unwrapped) continue;
    }
    break;
  }
  return isObject(cur) ? cur : {};
}

/**
 * Verify that stream_health and regime_timeseries were obtained in one session
 * from the same MCP gateway face (and that the face is registered in the domain
 * faces list, when `registeredFaces` is supplied).
 *
 * @param {unknown} rawInput session payload: { session_id, face, calls[] }
 * @param {{registeredFaces?: Array<{kind?: string, url?: string, verified_at?: string}>}} [options]
 */
export function readSharedToolFaceSession(rawInput, options = {}) {
  const payload = unwrapSessionPayload(rawInput);
  const gaps = [];
  const registeredFaces = Array.isArray(options.registeredFaces) ? options.registeredFaces : null;
  const rawCalls = Array.isArray(payload.calls)
    ? payload.calls
    : Array.isArray(payload.tool_calls)
      ? payload.tool_calls
      : Array.isArray(payload.toolCalls)
        ? payload.toolCalls
        : [];

  const sessionFace = isObject(payload.face) ? payload.face : null;
  const topKind = firstText(sessionFace?.kind) || null;
  const topUrl = firstText(sessionFace?.url, payload.face_url, payload.faceUrl) || null;

  const calls = rawCalls.map((item, index) => {
    const obj = isObject(item) ? item : {};
    const face = isObject(obj.face) ? obj.face : {};
    const tool = firstText(obj.tool, obj.name, obj.tool_name, obj.toolName) || null;
    const result = pickCallResult(obj);
    return {
      index,
      tool,
      base_tool: tool ? toolBaseName(tool) : null,
      face_kind: firstText(face.kind, obj.face_kind, obj.faceKind) || null,
      face_url: firstText(face.url, obj.face_url, obj.faceUrl, obj.endpoint) || null,
      at: firstText(obj.at, obj.timestamp, obj.time) || null,
      result,
    };
  });

  const firstWithFace = calls.find((call) => call.face_url || call.face_kind);
  const primaryKind = topKind || firstWithFace?.face_kind || null;
  const primaryUrl = topUrl || firstWithFace?.face_url || null;
  const primaryNorm = normalizeFaceUrl(primaryUrl);

  let sameFace = calls.length > 0 && Boolean(primaryNorm);
  for (const call of calls) {
    const kind = call.face_kind || primaryKind;
    const url = call.face_url || primaryUrl;
    const normalized = normalizeFaceUrl(url);
    call.face_kind = kind;
    call.face_url = url;
    call.face_url_normalized = normalized || null;
    if (!normalized || normalized !== primaryNorm || (kind || null) !== (primaryKind || null)) {
      sameFace = false;
      gaps.push({
        stage: "face",
        reason: "face_mismatch",
        call: call.index,
        tool: call.base_tool,
        expected: { kind: primaryKind, url: primaryNorm || null },
        actual: { kind: kind || null, url: normalized || null },
      });
    }
  }

  const faceKindOk = primaryKind === "gateway_mcp";
  if (!primaryUrl) gaps.push({ stage: "face", reason: "face_url_missing" });
  if (!primaryKind) gaps.push({ stage: "face", reason: "face_kind_missing" });
  else if (!faceKindOk) gaps.push({ stage: "face", reason: "face_kind_not_gateway_mcp", detail: primaryKind });

  let registered = null;
  let registeredFace = null;
  if (registeredFaces) {
    const match = registeredFaces.find(
      (face) =>
        isObject(face) &&
        firstText(face.kind) === primaryKind &&
        normalizeFaceUrl(face.url) === primaryNorm &&
        Boolean(primaryNorm),
    );
    if (!match) {
      registered = false;
      gaps.push({ stage: "face", reason: "face_not_registered", url: primaryUrl || null });
    } else {
      registered = true;
      registeredFace = {
        kind: firstText(match.kind),
        url: text(match.url),
        verified_at: firstText(match.verified_at, match.verifiedAt) || null,
      };
      if (!registeredFace.verified_at || !/^\d{4}-\d{2}-\d{2}$/.test(registeredFace.verified_at)) {
        gaps.push({ stage: "face", reason: "face_registration_unverified", url: registeredFace.url });
      }
    }
  }

  const streamCalls = calls.filter((call) => call.base_tool === "stream_health");
  const regimeCalls = calls.filter((call) => call.base_tool === "regime_timeseries");
  if (streamCalls.length === 0) gaps.push({ stage: "calls", reason: "stream_health_missing" });
  if (regimeCalls.length === 0) gaps.push({ stage: "calls", reason: "regime_timeseries_missing" });

  const firstStream = streamCalls[0];
  const firstRegime = regimeCalls[0];
  const orderOk = Boolean(firstStream && firstRegime && firstStream.index < firstRegime.index);
  if (firstStream && firstRegime && !orderOk) {
    gaps.push({
      stage: "calls",
      reason: "call_order_not_stream_first",
      stream_index: firstStream.index,
      regime_index: firstRegime.index,
    });
  }

  const streamHealth = firstStream ? normalizeStreamHealth(firstStream.result) : null;
  if (streamHealth && !streamHealth.ok) gaps.push(...streamHealth.gaps);

  const regime = firstRegime ? readRegimeTimeseries(firstRegime.result) : null;
  if (regime && !regime.ok) {
    for (const gap of regime.gaps) gaps.push({ ...gap, call: "regime_timeseries" });
  }

  const face = {
    kind: primaryKind,
    url: primaryUrl,
    url_normalized: primaryNorm || null,
    gateway_mcp: faceKindOk,
    registered,
    registered_url: registeredFace?.url ?? null,
    registered_verified_at: registeredFace?.verified_at ?? null,
  };

  const ok =
    gaps.length === 0 &&
    sameFace &&
    faceKindOk &&
    registered !== false &&
    orderOk &&
    Boolean(streamHealth?.ok) &&
    Boolean(regime?.ok);

  return {
    schema: SHARED_TOOL_FACE_SCHEMA,
    ok,
    gaps,
    session_id: firstText(payload.session_id, payload.sessionId, payload.id) || null,
    face,
    same_face: sameFace,
    face_kind_ok: faceKindOk,
    order_ok: orderOk,
    order: calls.map((call) => call.base_tool),
    calls: calls.map(({ result, ...rest }) => rest),
    stream_health: streamHealth,
    regime,
    counts: {
      calls: calls.length,
      stream_health_calls: streamCalls.length,
      regime_timeseries_calls: regimeCalls.length,
      stream_sources: streamHealth?.count ?? 0,
      regime_rows: regime?.counts?.rows ?? 0,
    },
  };
}

export { PROVENANCE_REQUIRED };