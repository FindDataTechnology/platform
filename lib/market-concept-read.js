// Verified-concept value reads for the marketing public face
// (us-mkt-verified-value-read: "读到的数值必须来自已核验概念").
//
// Two read paths over the read-only market-public MCP face, both gated by the
// verified-concept check BEFORE anything reaches upstream:
//
//   1. `readMarketValue` — reads the real value for one entity (resolved from
//      its directory code) and one verified concept on one or more dates. The
//      measured upstream `read` shape (2026-09-27 probe, re-measured
//      2026-12-28) is a BARE ARRAY of rows:
//        value row  : {date, value, unit, source_used, from_cache}
//        gap row    : {date, value:null, error:"no eligible source",
//                      series_state:"gap_in_series", detail:"..."}
//      The date IS the point's as-of; there is no independent `as_of` field.
//      Value rows are returned with exactly those five fields; dates with no
//      value are kept out of `rows` and listed in `missing` / `missing_dates`
//      with value null — never estimated.
//
//   2. `readMarketSeries` — reads the highest-ranked source series for one
//      entity and one verified concept over a date window, cache only
//      (`read_series`, `fill_gaps:false`, never dispatching or interpolating).
//      The measured upstream shape is:
//        {concept_id, entity_type, entity_id, start, end, count,
//         points:[{date, value, unit, source_used}], ...}
//      The live 2026-12-28 response additionally carries `coverage`
//      (`requested/covered/missing/complete`), `degraded` and `note` — recorded
//      as an upstream addition in the dated receipt, not claimed to have
//      existed in the 2026-09-27 shape. Per-point source switches are still
//      NOT an upstream field: `source_switches` and the expanded
//      `gaps.missing_dates` / `gaps.missing_slots` are derived by this layer
//      and explicitly marked `derived: true`.
//
// Concept gate (both paths):
//   - resolve the concept reference against `list_concepts` (numeric id, or
//     exact code when unambiguous — `price.close` exists for fund / index /
//     stock);
//   - an unknown, unverified (`verified !== true`) or deprecated
//     (`deprecated === true`) concept is REJECTED with an explicit reason and
//     `upstream_called:false` — no estimate, no silent swap to another
//     concept, not even a sibling concept sharing the same code;
//   - an ambiguous code returns its candidates for the caller to choose;
//   - entity codes resolve through the `list_entities` directory (using the
//     concept's entity_type when the caller did not pin one, so a stock
//     concept never silently reads an index sharing the same code);
//   - concept.entity_type vs entity.entity_type mismatch is rejected.

export const READ_SCHEMA = "market.concept-read/v1";
export const SERIES_SCHEMA = "market.concept-series/v1";
export const RECEIPT_SCHEMA = "market.concept-read-receipt/v1";

export const READ_TOOLS = Object.freeze(["read", "read_series"]);
export const VALUE_ROW_FIELDS = Object.freeze(["date", "value", "unit", "source_used", "from_cache"]);
export const SERIES_POINT_FIELDS = Object.freeze(["date", "value", "unit", "source_used"]);
export const DEFAULT_MARKET_PUBLIC_URL = "https://mcp.finddatatech.cloud/market-public/mcp";

const DAY_MS = 86_400_000;
const MAX_WINDOW_DAYS = 40_000;

export class MarketUpstreamError extends Error {
  constructor(code, message, status = null) {
    super(message);
    this.name = "MarketUpstreamError";
    this.code = code;
    this.status = status;
  }
}

const asString = (v) => (v == null ? null : String(v));

function isValidYmd(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s))) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function parseDateBoundary(value, edge) {
  const s = String(value ?? "").trim();
  if (/^\d{4}$/.test(s)) return edge === "start" ? `${s}-01-01` : `${s}-12-31`;
  if (isValidYmd(s)) return s;
  return null;
}

function ymdToUtc(s) {
  return Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)));
}

function utcToYmd(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function enumerateDates(startDay, endDay) {
  const start = ymdToUtc(startDay);
  const end = ymdToUtc(endDay);
  if (end < start) return null;
  const count = Math.round((end - start) / DAY_MS) + 1;
  if (count > MAX_WINDOW_DAYS) return null;
  const out = [];
  for (let i = 0; i < count; i += 1) out.push(utcToYmd(start + i * DAY_MS));
  return out;
}

function enumerateMonths(startDay, endDay) {
  let y = Number(startDay.slice(0, 4));
  let m = Number(startDay.slice(5, 7));
  const ey = Number(endDay.slice(0, 4));
  const em = Number(endDay.slice(5, 7));
  const out = [];
  while (y < ey || (y === ey && m <= em)) {
    out.push(`${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
    if (out.length > MAX_WINDOW_DAYS) return null;
  }
  return out;
}

function enumerateYears(startDay, endDay) {
  const sy = Number(startDay.slice(0, 4));
  const ey = Number(endDay.slice(0, 4));
  if (ey < sy) return null;
  const out = [];
  for (let y = sy; y <= ey; y += 1) out.push(String(y).padStart(4, "0"));
  return out;
}

function expandRanges(ranges) {
  if (!Array.isArray(ranges)) return null;
  const out = [];
  for (const range of ranges) {
    if (!Array.isArray(range) || range.length !== 2) continue;
    const a = parseDateBoundary(range[0], "start");
    const b = parseDateBoundary(range[1], "end");
    if (!a || !b) continue;
    const days = enumerateDates(a, b);
    if (!days) return null;
    out.push(...days);
  }
  return [...new Set(out)].sort();
}

// ── Normalization helpers ────────────────────────────────────────────────────

export function normalizeConcept(c = {}) {
  return {
    id: c.id ?? c.concept_id ?? null,
    code: c.code ?? c.concept_code ?? null,
    name: c.name ?? c.name_en ?? c.name_zh ?? null,
    name_en: c.name_en ?? null,
    name_zh: c.name_zh ?? null,
    verified: c.verified === true,
    deprecated: c.deprecated === true,
    frequency: c.frequency ?? null,
    unit: c.unit ?? null,
    entity_type: c.entity_type ?? null,
  };
}

export function normalizeEntityRow(row = {}) {
  return {
    id: row.id ?? row.entity_id ?? null,
    entity_type: row.entity_type ?? null,
    code: row.code ?? row.entity_code ?? null,
    name_en: row.name_en ?? null,
    name_zh: row.name_zh ?? row.name ?? null,
  };
}

// ── Concept gate ────────────────────────────────────────────────────────────

export function conceptState(concept) {
  if (!concept) return { ok: false, reason: "concept_unknown", label: "未知概念" };
  if (concept.deprecated === true) return { ok: false, reason: "concept_deprecated", label: "已废弃概念" };
  if (concept.verified !== true) return { ok: false, reason: "concept_unverified", label: "未核验概念" };
  return { ok: true, reason: null, label: "已核验概念" };
}

function conceptSummary(c) {
  return {
    id: c.id,
    code: c.code,
    name: c.name,
    name_en: c.name_en,
    name_zh: c.name_zh,
    verified: c.verified,
    deprecated: c.deprecated,
    frequency: c.frequency,
    unit: c.unit,
    entity_type: c.entity_type,
  };
}

/**
 * Resolve a concept reference against the `list_concepts` catalog.
 * Numeric id -> direct lookup; string code -> exact (case-insensitive) code
 * match, narrowed by `entityType` when given. Never silently substitutes a
 * concept: unknown / unverified / deprecated are rejected, multiple code
 * matches are ambiguous and return candidates.
 */
export function resolveConceptRef({ conceptRef, entityType = null, concepts = [] } = {}) {
  const ref = conceptRef;
  const normalized = (Array.isArray(concepts) ? concepts : []).map(normalizeConcept);
  if (ref == null || String(ref).trim() === "") {
    return {
      status: "invalid_request",
      reason: "concept_required",
      concept: null,
      candidates: [],
      answer: "缺少概念参数（concept_id 或概念 code）。",
    };
  }
  const raw = String(ref).trim();
  const isNumeric = typeof ref === "number" ? Number.isFinite(ref) : /^-?\d+$/.test(raw);
  if (isNumeric) {
    const id = Number(ref);
    const concept = normalized.find((c) => Number(c.id) === id) ?? null;
    if (!concept) {
      return {
        status: "rejected",
        reason: "concept_unknown",
        concept: null,
        candidates: [],
        answer: `拒绝读取：概念 ${id} 不在已核验概念清单中（list_concepts 无此概念），只接受已核验且未废弃的概念；不返回估算值，也不静默换一个概念。`,
      };
    }
    const state = conceptState(concept);
    if (!state.ok) {
      return {
        status: "rejected",
        reason: state.reason,
        concept: conceptSummary(concept),
        candidates: [],
        answer: `拒绝读取：概念 ${concept.id}（${concept.code}）是${state.label}（verified=${concept.verified}，deprecated=${concept.deprecated}），只接受已核验且未废弃的概念；不返回估算值，也不静默改用其他概念给出近似值。`,
      };
    }
    if (entityType && concept.entity_type && concept.entity_type !== String(entityType)) {
      return {
        status: "rejected",
        reason: "concept_entity_type_mismatch",
        concept: conceptSummary(concept),
        candidates: [],
        answer: `拒绝读取：概念 ${concept.id}（${concept.code}）属于 ${concept.entity_type}，与请求的实体类型 ${entityType} 不匹配；不静默换一个概念给结果。`,
      };
    }
    return { status: "resolved", reason: null, concept: conceptSummary(concept), candidates: [], answer: null };
  }

  const q = raw.toLowerCase();
  const allCodeMatches = normalized.filter((c) => String(c.code ?? "").toLowerCase() === q);
  const scoped = entityType
    ? allCodeMatches.filter((c) => c.entity_type === String(entityType))
    : allCodeMatches;
  if (scoped.length === 0) {
    const elsewhere = allCodeMatches.length
      ? `（同名代码存在于其他实体类型：${allCodeMatches.map((c) => `${c.entity_type}:${c.id}`).join(", ")}，不静默切换）`
      : "";
    return {
      status: "rejected",
      reason: "concept_unknown",
      concept: null,
      candidates: allCodeMatches.map((c) => ({ ...conceptSummary(c), state: conceptState(c).reason ?? "verified" })),
      answer: `拒绝读取：概念「${raw}」不在已核验概念清单${entityType ? `的 ${entityType} 类型` : ""}中${elsewhere}，只接受已核验且未废弃的概念；不返回估算值，也不静默换一个概念。`,
    };
  }
  if (scoped.length > 1) {
    const candidates = scoped.map((c) => ({
      ...conceptSummary(c),
      state: conceptState(c).ok ? "verified" : conceptState(c).reason,
    }));
    return {
      status: "ambiguous",
      reason: "concept_ambiguous",
      concept: null,
      candidates,
      answer: `拒绝读取：概念代码「${raw}」匹配 ${scoped.length} 个概念（${candidates
        .map((c) => `${c.entity_type ?? "?"}:${c.id}${c.state === "verified" ? "" : `[${c.state}]`}`)
        .join(", ")}），请指定 concept_id 或 entity_type，不静默选一个当答案。`,
    };
  }
  const concept = scoped[0];
  const state = conceptState(concept);
  if (!state.ok) {
    return {
      status: "rejected",
      reason: state.reason,
      concept: conceptSummary(concept),
      candidates: [],
      answer: `拒绝读取：概念 ${concept.id}（${concept.code}）是${state.label}（verified=${concept.verified}，deprecated=${concept.deprecated}），只接受已核验且未废弃的概念；不返回估算值，也不静默改用其他概念给出近似值。`,
    };
  }
  return { status: "resolved", reason: null, concept: conceptSummary(concept), candidates: [], answer: null };
}

// ── Entity resolution ───────────────────────────────────────────────────────

/** Flatten rows from a directory array, single section, `{entities}`, `{by_type}`, or receipt `list_entities` sections. */
export function flattenEntityRows(input) {
  if (!input) return [];
  if (Array.isArray(input)) {
    if (input.some((x) => x && Array.isArray(x.rows))) {
      return input.flatMap((section) => (Array.isArray(section.rows) ? section.rows : [])).map(normalizeEntityRow);
    }
    return input.map(normalizeEntityRow);
  }
  if (input && typeof input === "object" && Array.isArray(input.rows)) return input.rows.map(normalizeEntityRow);
  if (Array.isArray(input.entities)) return input.entities.map(normalizeEntityRow);
  if (input.by_type && typeof input.by_type === "object") {
    return Object.values(input.by_type)
      .flatMap((rows) => (Array.isArray(rows) ? rows : []))
      .map(normalizeEntityRow);
  }
  return [];
}

export function resolveEntityByCode({ entityCode, entityType = null, directory = [] } = {}) {
  const raw = String(entityCode ?? "").trim();
  if (!raw) {
    return { status: "invalid_request", reason: "entity_required", entity: null, candidates: [], answer: "缺少实体参数（entity_code 或 entity_id）。" };
  }
  const rows = flattenEntityRows(directory);
  const q = raw.toLowerCase();
  const matches = rows.filter((e) => {
    if (String(e.code ?? "").toLowerCase() !== q) return false;
    if (entityType && e.entity_type !== String(entityType)) return false;
    return true;
  });
  if (matches.length === 0) {
    return {
      status: "rejected",
      reason: "entity_not_found",
      entity: null,
      candidates: [],
      answer: `拒绝读取：实体 code「${raw}」不在名录${entityType ? `（${entityType}）` : ""}中，无法定位 entity_id；不编造实体行。`,
    };
  }
  if (matches.length > 1) {
    return {
      status: "ambiguous",
      reason: "entity_ambiguous",
      entity: null,
      candidates: matches.map((e) => ({ id: e.id, entity_type: e.entity_type, code: e.code, name_en: e.name_en, name_zh: e.name_zh })),
      answer: `实体 code「${raw}」匹配 ${matches.length} 个实体（${matches
        .map((e) => `${e.entity_type}:${e.id}`)
        .join(", ")}），请指定 entity_type，不猜一个。`,
    };
  }
  const e = matches[0];
  if (e.id == null) {
    return { status: "rejected", reason: "entity_not_found", entity: null, candidates: [], answer: `实体 code「${raw}」缺少 entity_id，无法读取。` };
  }
  return {
    status: "resolved",
    reason: null,
    entity: { id: e.id, entity_type: e.entity_type, code: e.code, name_en: e.name_en, name_zh: e.name_zh },
    candidates: [],
    answer: null,
  };
}

function resolveEntityOption({ entityCode, entityId, entityType, resolvedConcept, directory }) {
  if (entityCode != null && String(entityCode).trim() !== "") {
    const effectiveType = entityType ?? resolvedConcept?.entity_type ?? null;
    const res = resolveEntityByCode({ entityCode, entityType: effectiveType, directory });
    if (res.status === "invalid_request") {
      return { status: "invalid_request", reason: res.reason, entity: null, candidates: [], answer: res.answer };
    }
    return res;
  }
  if (entityId != null && /^-?\d+$/.test(String(entityId).trim())) {
    const id = Number(entityId);
    const rows = flattenEntityRows(directory);
    const byId = rows.find((e) => Number(e.id) === id && (!entityType || e.entity_type === String(entityType)));
    if (byId) {
      return {
        status: "resolved",
        reason: null,
        entity: { id: byId.id, entity_type: byId.entity_type, code: byId.code, name_en: byId.name_en, name_zh: byId.name_zh },
        candidates: [],
        answer: null,
      };
    }
    if (entityType) {
      return {
        status: "resolved",
        reason: null,
        entity: { id, entity_type: String(entityType), code: null, name_en: null, name_zh: null },
        candidates: [],
        answer: null,
      };
    }
    return { status: "invalid_request", reason: "entity_type_required", entity: null, candidates: [], answer: "缺少 entity_type（无法仅凭 entity_id 定位实体类型）。" };
  }
  return {
    status: "invalid_request",
    reason: "entity_required",
    entity: null,
    candidates: [],
    answer: "缺少实体参数（entity_code 或 entity_id + entity_type）。",
  };
}

function conceptMismatchRejection(concept, entity) {
  if (concept?.entity_type && entity?.entity_type && concept.entity_type !== entity.entity_type) {
    return {
      status: "rejected",
      reason: "concept_entity_type_mismatch",
      concept,
      entity,
      candidates: [],
      answer: `拒绝读取：概念 ${concept.id}（${concept.code}）属于 ${concept.entity_type}，与实体 ${entity.entity_type}${entity.code ? ` ${entity.code}` : ""} 不匹配；不静默换一个概念给结果。`,
    };
  }
  return null;
}

// ── View builders (pure) ────────────────────────────────────────────────────

function extractReadArray(raw) {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === "object" && Array.isArray(raw.result)) return raw.result;
  return null;
}

export function buildReadView({ concept, entity, dates, raw, upstreamCalled = true, upstreamShapeError = null } = {}) {
  const requestedDates = Array.isArray(dates) ? dates.map(String) : [];
  if (upstreamShapeError) {
    return {
      schema: READ_SCHEMA,
      status: "failed",
      reason: "upstream_shape_unexpected",
      concept: concept ?? null,
      entity: entity ?? null,
      requested_dates: requestedDates,
      rows: [],
      missing: [],
      missing_dates: [],
      counts: { requested: requestedDates.length, values: 0, missing: 0 },
      upstream_called: upstreamCalled,
      answer: `读取失败：上游 read 返回形状不是数组（${upstreamShapeError}），不返回任何估算值。`,
    };
  }
  const rawRows = extractReadArray(raw) ?? [];
  const byDate = new Map();
  for (const row of rawRows) {
    if (row && row.date != null) byDate.set(String(row.date), row);
  }
  const rows = [];
  const missing = [];
  const uniqueDates = [...new Set(requestedDates)].sort();
  for (const date of uniqueDates) {
    const r = byDate.get(date);
    if (!r) {
      missing.push({ date, value: null, reason: "not_returned", detail: "上游未返回该日期", series_state: null });
      continue;
    }
    if (r.value != null && !Number.isNaN(Number(r.value))) {
      // Measured value row: bare {date, value, unit, source_used, from_cache}.
      // The date IS the point as-of; never add an `as_of` field.
      rows.push({
        date: String(r.date ?? date),
        value: r.value,
        unit: r.unit ?? null,
        source_used: r.source_used ?? null,
        from_cache: r.from_cache === true,
      });
    } else {
      // Gap row: upstream says value=null. Keep it out of `rows`; never estimate.
      missing.push({
        date: String(r.date ?? date),
        value: null,
        reason: r.error ?? "no value",
        detail: r.detail ?? null,
        series_state: r.series_state ?? null,
      });
    }
  }
  rows.sort((a, b) => a.date.localeCompare(b.date));
  missing.sort((a, b) => a.date.localeCompare(b.date));
  const status = rows.length > 0 ? "ok" : missing.length > 0 ? "no_value" : "empty";
  const answerParts = [];
  for (const r of rows) {
    answerParts.push(`${r.date}：${r.value}${r.unit ? ` ${r.unit}` : ""}（来源 ${r.source_used ?? "?"}，${r.from_cache ? "缓存" : "实时读取"}）`);
  }
  for (const m of missing) {
    answerParts.push(`${m.date}：无数据（value=null，不估算、不插值）`);
  }
  const answer = `概念 ${concept?.id ?? "?"}${concept?.code ? `（${concept.code}）` : ""} · 实体 ${entity?.entity_type ?? "?"} ${entity?.code ?? entity?.id ?? "?"}：${
    answerParts.length ? answerParts.join("；") : "无请求日期"
  }。`;
  return {
    schema: READ_SCHEMA,
    status,
    reason: null,
    concept: concept ?? null,
    entity: entity ?? null,
    requested_dates: requestedDates,
    rows,
    missing,
    missing_dates: missing.map((m) => m.date),
    counts: { requested: requestedDates.length, values: rows.length, missing: missing.length },
    upstream_called: upstreamCalled,
    answer,
  };
}

export function buildSeriesView({ concept, entity, start, end, raw, upstreamCalled = true, upstreamShapeError = null } = {}) {
  const startDay = parseDateBoundary(start, "start");
  const endDay = parseDateBoundary(end, "end");
  const base = {
    schema: SERIES_SCHEMA,
    concept: concept ?? null,
    entity: entity ?? null,
    start: asString(start),
    end: asString(end),
  };
  if (upstreamShapeError) {
    return {
      ...base,
      status: "failed",
      reason: "upstream_shape_unexpected",
      count: 0,
      points: [],
      sources: [],
      source_switches: [],
      source_switches_derived: true,
      source_switch_upstream_field: false,
      upstream_called: upstreamCalled,
      answer: `读取失败：上游 read_series 返回形状异常（${upstreamShapeError}），不返回估算值、不插值。`,
    };
  }
  const rawPoints = Array.isArray(raw?.points) ? raw.points : [];
  const points = [];
  const nullValuePoints = [];
  for (const p of rawPoints) {
    if (!p || p.date == null) continue;
    if (p.value != null && !Number.isNaN(Number(p.value))) {
      points.push({
        date: String(p.date),
        value: p.value,
        unit: p.unit ?? null,
        source_used: p.source_used ?? null,
      });
    } else {
      nullValuePoints.push({ date: String(p.date), value: null, source_used: p.source_used ?? null });
    }
  }
  points.sort((a, b) => a.date.localeCompare(b.date));

  const sources = [];
  for (const p of points) {
    const s = p.source_used == null ? "（缺 source_used）" : String(p.source_used);
    if (!sources.includes(s)) sources.push(s);
  }
  const source_switches = [];
  for (let i = 1; i < points.length; i += 1) {
    const prev = points[i - 1];
    const cur = points[i];
    if (String(prev.source_used ?? "") !== String(cur.source_used ?? "")) {
      source_switches.push({
        date: cur.date,
        previous_date: prev.date,
        from: prev.source_used ?? null,
        to: cur.source_used ?? null,
      });
    }
  }

  const freq = String(concept?.frequency ?? "").toLowerCase();
  let slots = null;
  let slotKind = "day";
  if (freq === "yearly" || freq === "annual") {
    slotKind = "year";
    slots = startDay && endDay ? enumerateYears(startDay, endDay) : null;
  } else if (freq === "monthly") {
    slotKind = "month";
    slots = startDay && endDay ? enumerateMonths(startDay, endDay) : null;
  } else {
    slots = startDay && endDay ? enumerateDates(startDay, endDay) : null;
  }
  const slotKey = (date) => (slotKind === "year" ? String(date).slice(0, 4) : slotKind === "month" ? String(date).slice(0, 7) : String(date).slice(0, 10));
  const pointKeys = new Set(points.map((p) => slotKey(p.date)));
  const missingSlots = slots ? slots.filter((s) => !pointKeys.has(s)) : null;
  const windowSlots = slots ? slots.length : null;
  const countWindowDifference = windowSlots == null ? null : windowSlots - points.length;
  const upstreamCount = raw && typeof raw.count === "number" ? raw.count : null;
  const upstreamCoverage = raw?.coverage && typeof raw.coverage === "object" ? raw.coverage : null;
  const upstreamMissingRanges = Array.isArray(upstreamCoverage?.missing) ? upstreamCoverage.missing : null;
  const upstreamReportedMissingDates = upstreamMissingRanges ? expandRanges(upstreamMissingRanges) : null;
  const missingDates = slotKind === "day" && missingSlots ? missingSlots : null;
  const units = [...new Set(points.map((p) => (p.unit == null ? "（缺 unit）" : String(p.unit))))];
  const pointsWithoutSource = points.filter((p) => p.source_used == null || String(p.source_used).trim() === "").length;

  const gaps = {
    derived: true,
    added_by: "facet/market-concept-read",
    frequency: concept?.frequency ?? null,
    slot_kind: slotKind,
    window_slots: windowSlots,
    point_count: points.length,
    upstream_count: upstreamCount,
    count_matches_points: upstreamCount == null ? null : upstreamCount === rawPoints.length,
    count_window_difference: countWindowDifference,
    window_days: slotKind === "day" ? windowSlots : null,
    missing_dates: missingDates,
    missing_slots: missingSlots,
    missing_months: slotKind === "month" ? missingSlots : null,
    missing_years: slotKind === "year" ? missingSlots : null,
    upstream_has_coverage_missing_ranges: upstreamMissingRanges !== null,
    upstream_missing_ranges: upstreamMissingRanges,
    upstream_reported_missing_dates: upstreamReportedMissingDates,
    upstream_complete: upstreamCoverage?.complete ?? null,
    degraded: raw?.degraded ?? null,
    upstream_note: raw?.note ?? null,
    null_value_points: nullValuePoints,
    interpolated: false,
    interpolation_note: "points are copied verbatim from read_series (cache only, fill_gaps=false); missing slots are left blank, never filled",
  };

  const status = points.length > 0 ? "ok" : "empty";
  const parts = [
    `序列 concept ${concept?.id ?? "?"}${concept?.code ? `（${concept.code}）` : ""} · 实体 ${entity?.entity_type ?? "?"} ${entity?.code ?? entity?.id ?? "?"} · ${start ?? "?"}..${end ?? "?"}`,
    `返回 ${points.length} 点${upstreamCount != null ? `（上游 count=${upstreamCount}${upstreamCount === rawPoints.length ? "" : "，与 points 不一致"}）` : ""}`,
  ];
  if (windowSlots != null) parts.push(`${slotKind === "day" ? "窗口" : slotKind === "year" ? "年份槽" : "月份槽"} ${windowSlots} 个，差 ${windowSlots - points.length} 个无数据${slotKind === "day" ? "日" : ""}`);
  if (upstreamMissingRanges !== null) parts.push(`上游 coverage.missing=${JSON.stringify(upstreamMissingRanges)}`);
  parts.push(`来源：${sources.length ? sources.join("、") : "无"}${source_switches.length ? `；来源切换点 ${source_switches.map((s) => `${s.date} ${s.from}→${s.to}`).join("，")}` : "；无来源切换"}`);
  parts.push("缺数留空、未插值");
  if (upstreamCoverage?.complete === false) parts.push("窗口不完整（上游 complete=false）");
  if (raw?.degraded?.degraded === true) parts.push(`上游降级：${raw?.degraded?.reason ?? "未知原因"}`);
  const answer = `${parts.join("；")}。`;

  return {
    ...base,
    status,
    reason: null,
    count: points.length,
    upstream_count: upstreamCount,
    points,
    sources,
    source_switches,
    source_switches_derived: true,
    source_switch_upstream_field: false,
    provenance: {
      points_without_source_used: pointsWithoutSource,
      provenance_complete: pointsWithoutSource === 0,
      units,
      unit_consistent: units.length <= 1,
      source_policy: "read_series cache-only, highest-ranked source per point, fill_gaps=false",
      fill_gaps: false,
      mixed_lower_rank_sources: false,
    },
    gaps,
    upstream_called: upstreamCalled,
    answer,
  };
}

// ── Read entry points (concept-gated, network via client.callTool only) ─────

function readRejectionBase({ status, reason, concept = null, entity = null, candidates = [], requestedDates = [], answer }) {
  return {
    schema: READ_SCHEMA,
    status,
    reason,
    concept,
    entity,
    candidates,
    requested_dates: requestedDates,
    rows: [],
    missing: [],
    missing_dates: [],
    counts: { requested: requestedDates.length, values: 0, missing: 0 },
    upstream_called: false,
    answer,
  };
}

function seriesRejectionBase({ status, reason, concept = null, entity = null, candidates = [], start = null, end = null, answer }) {
  return {
    schema: SERIES_SCHEMA,
    status,
    reason,
    concept,
    entity,
    candidates,
    start: asString(start),
    end: asString(end),
    count: 0,
    points: [],
    sources: [],
    source_switches: [],
    source_switches_derived: true,
    source_switch_upstream_field: false,
    upstream_called: false,
    answer,
  };
}

function inferEntityType({ entityCode, entityType, directory }) {
  if (entityType) return String(entityType);
  if (entityCode == null || String(entityCode).trim() === "") return null;
  const res = resolveEntityByCode({ entityCode, entityType: null, directory });
  return res.status === "resolved" ? res.entity.entity_type : null;
}

export async function readMarketValue({
  client,
  concepts = [],
  directory = [],
  conceptRef,
  conceptId,
  concept,
  entityCode,
  entityType = null,
  entityId = null,
  dates = [],
} = {}) {
  const ref = conceptRef ?? conceptId ?? concept;
  // Entity code -> unique entity type narrows a concept CODE lookup (e.g.
  // "price.close" + stock code 600000 -> stock concept 12), while an explicit
  // entity_type mismatch or an ambiguous (unscoped) code is still rejected.
  const effectiveEntityType = inferEntityType({ entityCode, entityType, directory });
  const conceptRes = resolveConceptRef({ conceptRef: ref, entityType: effectiveEntityType, concepts });
  if (conceptRes.status === "invalid_request") {
    return readRejectionBase({ status: "invalid_request", reason: conceptRes.reason, requestedDates: [], answer: conceptRes.answer });
  }
  if (conceptRes.status === "rejected" || conceptRes.status === "ambiguous") {
    return readRejectionBase({
      status: conceptRes.status,
      reason: conceptRes.reason,
      concept: conceptRes.concept,
      candidates: conceptRes.candidates,
      requestedDates: Array.isArray(dates) ? dates.map(String) : [],
      answer: conceptRes.answer,
    });
  }

  const entityRes = resolveEntityOption({
    entityCode,
    entityId,
    entityType,
    resolvedConcept: conceptRes.concept,
    directory,
  });
  if (entityRes.status === "invalid_request") {
    return readRejectionBase({
      status: "invalid_request",
      reason: entityRes.reason,
      concept: conceptRes.concept,
      requestedDates: Array.isArray(dates) ? dates.map(String) : [],
      answer: entityRes.answer,
    });
  }
  if (entityRes.status === "rejected" || entityRes.status === "ambiguous") {
    return readRejectionBase({
      status: entityRes.status,
      reason: entityRes.reason,
      concept: conceptRes.concept,
      candidates: entityRes.candidates,
      requestedDates: Array.isArray(dates) ? dates.map(String) : [],
      answer: entityRes.answer,
    });
  }

  const mismatch = conceptMismatchRejection(conceptRes.concept, entityRes.entity);
  if (mismatch) {
    return readRejectionBase({
      status: mismatch.status,
      reason: mismatch.reason,
      concept: mismatch.concept,
      entity: mismatch.entity,
      requestedDates: Array.isArray(dates) ? dates.map(String) : [],
      answer: mismatch.answer,
    });
  }

  const dateList = Array.isArray(dates) ? dates.map(String) : typeof dates === "string" && dates.trim() ? dates.split(",").map((s) => s.trim()) : [];
  if (dateList.length === 0 || dateList.some((d) => !isValidYmd(d))) {
    return readRejectionBase({
      status: "invalid_request",
      reason: "dates_required",
      concept: conceptRes.concept,
      entity: entityRes.entity,
      requestedDates: dateList,
      answer: "缺少或非法的 dates（需 YYYY-MM-DD 日期列表）。",
    });
  }
  if (!client || typeof client.callTool !== "function") {
    return {
      ...readRejectionBase({
        status: "failed",
        reason: "client_required",
        concept: conceptRes.concept,
        entity: entityRes.entity,
        requestedDates: dateList,
        answer: "读取失败：缺少 MCP client。",
      }),
    };
  }

  let raw;
  try {
    raw = await client.callTool("read", {
      concept_id: conceptRes.concept.id,
      entity_type: entityRes.entity.entity_type,
      entity_id: entityRes.entity.id,
      dates: dateList,
    });
  } catch (err) {
    return {
      ...readRejectionBase({
        status: "failed",
        reason: "upstream_error",
        concept: conceptRes.concept,
        entity: entityRes.entity,
        requestedDates: dateList,
        answer: `读取失败：上游 read 报错（${String(err?.message || err).slice(0, 200)}），不返回任何估算值。`,
      }),
      upstream_called: true,
      error: { code: err?.code ?? null, message: String(err?.message || err).slice(0, 400) },
    };
  }
  if (extractReadArray(raw) === null) {
    return buildReadView({
      concept: conceptRes.concept,
      entity: entityRes.entity,
      dates: dateList,
      raw,
      upstreamCalled: true,
      upstreamShapeError: `got ${typeof raw}`,
    });
  }
  return buildReadView({
    concept: conceptRes.concept,
    entity: entityRes.entity,
    dates: dateList,
    raw,
    upstreamCalled: true,
  });
}

export async function readMarketSeries({
  client,
  concepts = [],
  directory = [],
  conceptRef,
  conceptId,
  concept,
  entityCode,
  entityType = null,
  entityId = null,
  start,
  end,
} = {}) {
  const ref = conceptRef ?? conceptId ?? concept;
  const effectiveEntityType = inferEntityType({ entityCode, entityType, directory });
  const conceptRes = resolveConceptRef({ conceptRef: ref, entityType: effectiveEntityType, concepts });
  if (conceptRes.status === "invalid_request") {
    return seriesRejectionBase({ status: "invalid_request", reason: conceptRes.reason, start, end, answer: conceptRes.answer });
  }
  if (conceptRes.status === "rejected" || conceptRes.status === "ambiguous") {
    return seriesRejectionBase({
      status: conceptRes.status,
      reason: conceptRes.reason,
      concept: conceptRes.concept,
      candidates: conceptRes.candidates,
      start,
      end,
      answer: conceptRes.answer,
    });
  }
  const entityRes = resolveEntityOption({
    entityCode,
    entityId,
    entityType,
    resolvedConcept: conceptRes.concept,
    directory,
  });
  if (entityRes.status === "invalid_request") {
    return seriesRejectionBase({ status: "invalid_request", reason: entityRes.reason, concept: conceptRes.concept, start, end, answer: entityRes.answer });
  }
  if (entityRes.status === "rejected" || entityRes.status === "ambiguous") {
    return seriesRejectionBase({
      status: entityRes.status,
      reason: entityRes.reason,
      concept: conceptRes.concept,
      candidates: entityRes.candidates,
      start,
      end,
      answer: entityRes.answer,
    });
  }
  const mismatch = conceptMismatchRejection(conceptRes.concept, entityRes.entity);
  if (mismatch) {
    return seriesRejectionBase({
      status: mismatch.status,
      reason: mismatch.reason,
      concept: mismatch.concept,
      entity: mismatch.entity,
      start,
      end,
      answer: mismatch.answer,
    });
  }

  const startDay = parseDateBoundary(start, "start");
  const endDay = parseDateBoundary(end, "end");
  if (!startDay || !endDay || endDay < startDay) {
    return seriesRejectionBase({
      status: "invalid_request",
      reason: "window_invalid",
      concept: conceptRes.concept,
      entity: entityRes.entity,
      start,
      end,
      answer: "缺少或非法的日期窗口（start/end 需 YYYY-MM-DD 或 YYYY，且 start <= end）。",
    });
  }
  if (!client || typeof client.callTool !== "function") {
    return {
      ...seriesRejectionBase({
        status: "failed",
        reason: "client_required",
        concept: conceptRes.concept,
        entity: entityRes.entity,
        start,
        end,
        answer: "读取失败：缺少 MCP client。",
      }),
    };
  }

  let raw;
  try {
    raw = await client.callTool("read_series", {
      concept_id: conceptRes.concept.id,
      entity_type: entityRes.entity.entity_type,
      entity_id: entityRes.entity.id,
      start: asString(start),
      end: asString(end),
      fill_gaps: false,
    });
  } catch (err) {
    return {
      ...seriesRejectionBase({
        status: "failed",
        reason: "upstream_error",
        concept: conceptRes.concept,
        entity: entityRes.entity,
        start,
        end,
        answer: `读取失败：上游 read_series 报错（${String(err?.message || err).slice(0, 200)}），不返回任何估算值、不插值。`,
      }),
      upstream_called: true,
      error: { code: err?.code ?? null, message: String(err?.message || err).slice(0, 400) },
    };
  }
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.points)) {
    return buildSeriesView({
      concept: conceptRes.concept,
      entity: entityRes.entity,
      start,
      end,
      raw,
      upstreamCalled: true,
      upstreamShapeError: "missing points[]",
    });
  }
  return buildSeriesView({
    concept: conceptRes.concept,
    entity: entityRes.entity,
    start,
    end,
    raw,
    upstreamCalled: true,
  });
}

// ── Catalog fetch (route / probe helpers) ───────────────────────────────────

export async function fetchConceptCatalog(client, { maxConcepts = 1000, pageSize = 1000 } = {}) {
  if (!client || typeof client.callTool !== "function") throw new Error("fetchConceptCatalog requires an MCP client");
  const out = [];
  let offset = 0;
  while (out.length < maxConcepts) {
    const page = await client.callTool("list_concepts", { limit: pageSize, offset });
    const rows = Array.isArray(page) ? page : Array.isArray(page?.concepts) ? page.concepts : Array.isArray(page?.result) ? page.result : [];
    out.push(...rows);
    if (rows.length < pageSize) break;
    offset += rows.length;
  }
  return out.slice(0, maxConcepts);
}

export async function fetchEntityDirectory(client, { entityTypes = [], pageSize = 100, maxRows = 500 } = {}) {
  if (!client || typeof client.callTool !== "function") throw new Error("fetchEntityDirectory requires an MCP client");
  const rows = [];
  for (const entityType of entityTypes) {
    let offset = 0;
    while (rows.length < maxRows) {
      const page = await client.callTool("list_entities", { entity_type: entityType, limit: pageSize, offset });
      const sectionRows = Array.isArray(page?.rows) ? page.rows : Array.isArray(page) ? page : [];
      rows.push(...sectionRows.map(normalizeEntityRow));
      const total = Number(page?.total_count);
      offset += sectionRows.length;
      if (!sectionRows.length || sectionRows.length < pageSize) break;
      if (Number.isFinite(total) && offset >= total) break;
    }
  }
  return rows.slice(0, maxRows);
}

// ── Streamable-HTTP MCP client (read-only tools; JSON or SSE responses) ─────

function parseRpcPayload(text, contentType, id) {
  if ((contentType || "").includes("text/event-stream")) {
    const messages = text
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => {
        try {
          return JSON.parse(line.slice(5).trim());
        } catch {
          return null;
        }
      })
      .filter(Boolean);
    return messages.find((m) => m && m.id === id) ?? messages[messages.length - 1] ?? null;
  }
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function unwrapToolCall(result, name) {
  if (!result || typeof result !== "object") {
    throw new MarketUpstreamError("MCP_TOOL_ERROR", `market-public ${name} returned no result`);
  }
  const textBlock = Array.isArray(result.content)
    ? result.content.find((b) => b?.type === "text" && typeof b.text === "string")
    : null;
  if (result.isError) {
    throw new MarketUpstreamError(
      "MCP_TOOL_ERROR",
      `tool ${name} returned an error: ${textBlock?.text?.slice(0, 400) || "unknown"}`,
    );
  }
  let value;
  if (result.structuredContent && typeof result.structuredContent === "object") {
    value = result.structuredContent;
  } else if (textBlock) {
    try {
      value = JSON.parse(textBlock.text);
    } catch {
      throw new MarketUpstreamError("MCP_TOOL_ERROR", `tool ${name} result was not JSON`);
    }
  } else {
    throw new MarketUpstreamError("MCP_TOOL_ERROR", `market-public ${name} carried no content`);
  }
  // Gateway wrap convention: `structuredContent: { result: <payload> }`
  // (observed live on list_concepts and read).
  if (value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 1 && "result" in value) {
    return value.result;
  }
  return value;
}

export function createMarketPublicClient({
  url = DEFAULT_MARKET_PUBLIC_URL,
  token = null,
  fetchImpl = globalThis.fetch,
  timeoutMs = 20_000,
  clientInfo = { name: "paas-market-concept-read", version: "1.0.0" },
} = {}) {
  if (typeof fetchImpl !== "function") throw new Error("createMarketPublicClient requires fetch");
  const endpoint = String(url || "").trim();
  if (!endpoint) throw new Error("createMarketPublicClient requires url");
  const baseHeaders = { "content-type": "application/json", accept: "application/json, text/event-stream" };
  if (token) baseHeaders.Authorization = `Bearer ${token}`;
  let nextId = 1;
  let sessionId = null;
  let initialized = null;

  async function post(body) {
    const headers = { ...baseHeaders, ...(sessionId ? { "mcp-session-id": sessionId } : {}) };
    const res = await fetchImpl(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    const sid = res.headers.get("mcp-session-id");
    if (sid) sessionId = sid;
    if (!res.ok) {
      const code = res.status === 401 || res.status === 403 ? "MCP_UNAUTHORIZED" : "MCP_UNREACHABLE";
      throw new MarketUpstreamError(code, `market-public MCP returned ${res.status}: ${text.slice(0, 200)}`, res.status);
    }
    return { text, contentType: res.headers.get("content-type") || "" };
  }

  async function request(method, params) {
    const id = nextId++;
    const { text, contentType } = await post({ jsonrpc: "2.0", id, method, params: params ?? {} });
    const payload = parseRpcPayload(text, contentType, id);
    if (!payload) throw new MarketUpstreamError("MCP_PROTOCOL_ERROR", `market-public ${method} returned unparseable body`);
    if (payload.error) {
      throw new MarketUpstreamError("MCP_TOOL_ERROR", `${method} error: ${payload.error.message || JSON.stringify(payload.error)}`);
    }
    return payload.result;
  }

  async function ensureInit() {
    if (!initialized) {
      initialized = (async () => {
        await request("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo });
        await post({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }).catch(() => {});
      })().catch((err) => {
        initialized = null;
        throw err;
      });
    }
    return initialized;
  }

  async function callTool(name, args = {}) {
    await ensureInit();
    let result;
    try {
      result = await request("tools/call", { name, arguments: args });
    } catch (err) {
      const retryable =
        err?.name === "TimeoutError" ||
        err?.name === "AbortError" ||
        err?.name === "TypeError" ||
        err?.code === "MCP_UNREACHABLE";
      if (!retryable) throw err;
      initialized = null;
      sessionId = null;
      await ensureInit();
      result = await request("tools/call", { name, arguments: args });
    }
    return unwrapToolCall(result, name);
  }

  return {
    url: endpoint,
    async listTools() {
      await ensureInit();
      const result = await request("tools/list", {});
      return Array.isArray(result?.tools) ? result.tools : [];
    },
    callTool,
  };
}