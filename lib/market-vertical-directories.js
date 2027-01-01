// Vertical directories & series for the marketing public face
// (us-mkt-vertical-directories: "用三个垂类名录与序列做选品与客户开发").
//
// Three verticals are actually exposed by the read-only `market-public` MCP
// face (market-annotations.json:17764-18059): restaurant / flower / hotel,
// each with a universe directory tool and a companion series tool.
// `market-catalog.json:475` says "四个垂类" — that label drifted from the
// annotation and the 14-tool surface; this module counts THREE and records the
// drift in the receipt analysis instead of inventing a fourth vertical.
//
// Two requirements from the blueprint drive the code:
//
//   1. A directory call returns listed-company rows with `code`, `name_zh`,
//      `name_en` and `entity_type = "stock"` — the same entity caliber as
//      `list_entities` — so the returned code can be used for later reads.
//      Live measurement (2026-12-28) shows the public face currently returns
//      empty universes (`count=0`, `unavailable: 宇宙为空`); that truth is
//      preserved: an empty directory is an explicit `empty`/`unavailable`,
//      never backfilled with unrelated stocks.
//
//   2. A vertical series request is gated by directory membership: a company
//      present in the vertical universe returns the companion series; an
//      entity outside the universe is explicitly rejected and told to use the
//      generic `read` / `read_series` tools — never an empty series pretending
//      "that entity has no data".
//
// The live companion series tools are industry/commodity series keyed by
// concept code (`restaurant_series`, `hotel_series`) or Dounan item
// (`flower_price_series`), not per-company tickers. That scope drift is
// recorded in the receipt analysis; the wrapper still enforces directory
// membership before calling them.

export const VERTICAL_CATALOG_SCHEMA = "market.vertical-catalog/v1";
export const VERTICAL_DIRECTORY_SCHEMA = "market.vertical-directory/v1";
export const VERTICAL_SERIES_SCHEMA = "market.vertical-series/v1";
export const VERTICAL_RECEIPT_SCHEMA = "market.vertical-directories-receipt/v1";
export const VERTICAL_ANALYSIS_SCHEMA = "market.vertical-directories-analysis/v1";

export const VERTICALS = Object.freeze(["restaurant", "flower", "hotel"]);

export const CATALOG_VERTICAL_CLAIM = 4;
export const ACTUAL_VERTICAL_COUNT = 3;

export const VERTICAL_SPECS = Object.freeze({
  restaurant: Object.freeze({
    id: "restaurant",
    label_zh: "餐饮",
    label_en: "Restaurant",
    universe_tool: "restaurant_universe",
    series_tool: "restaurant_series",
    companies_field: "entities",
    documented_company_count: 35,
  }),
  flower: Object.freeze({
    id: "flower",
    label_zh: "花卉",
    label_en: "Flower",
    universe_tool: "flower_universe",
    series_tool: "flower_price_series",
    companies_field: "companies",
    documented_company_count: 7,
  }),
  hotel: Object.freeze({
    id: "hotel",
    label_zh: "酒店",
    label_en: "Hotel",
    universe_tool: "hotel_universe",
    series_tool: "hotel_series",
    companies_field: "companies",
    documented_company_count: 33,
  }),
});

export const VERTICAL_UNIVERSE_TOOLS = Object.freeze(VERTICALS.map((v) => VERTICAL_SPECS[v].universe_tool));
export const VERTICAL_SERIES_TOOLS = Object.freeze(VERTICALS.map((v) => VERTICAL_SPECS[v].series_tool));
export const VERTICAL_TOOLS = Object.freeze([...VERTICAL_UNIVERSE_TOOLS, ...VERTICAL_SERIES_TOOLS]);
export const AUXILIARY_TOOLS = Object.freeze(["list_entities", "read", "read_series"]);

const asString = (v) => (v == null ? null : String(v));

function normalizeText(value) {
  return String(value ?? "")
    .normalize("NFKC")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

export function isVertical(vertical) {
  return VERTICALS.includes(String(vertical));
}

/** Catalog of the three verticals (never four — the catalog drift is explicit). */
export function buildVerticalCatalog() {
  return {
    schema: VERTICAL_CATALOG_SCHEMA,
    count: ACTUAL_VERTICAL_COUNT,
    verticals: VERTICALS.map((id) => {
      const spec = VERTICAL_SPECS[id];
      return {
        id,
        label_zh: spec.label_zh,
        label_en: spec.label_en,
        universe_tool: spec.universe_tool,
        series_tool: spec.series_tool,
        documented_company_count: spec.documented_company_count,
      };
    }),
    catalog_drift: {
      field: "market-catalog.json:475",
      claimed_verticals: CATALOG_VERTICAL_CLAIM,
      actual_verticals: ACTUAL_VERTICAL_COUNT,
      note:
        "market-catalog.json 写「读四个垂类的公开名录与序列」，但注解与 market-public 14 工具面只有三个垂类（餐饮/花卉/酒店各一对 universe+series，花卉序列为 flower_price_series）；本模块按三个垂类计。",
    },
  };
}

/**
 * Normalize one listed-company row to the `list_entities` entity caliber:
 * `{id, entity_type, code, name_zh, name_en, anchors}` plus the vertical's
 * per-company fields. Never invents missing names or codes — missing fields
 * stay null and are surfaced in `missing_required_fields`.
 */
export function normalizeVerticalCompanyRow(vertical, row = {}) {
  const id = row?.entity_id ?? row?.id ?? null;
  const code = asString(row?.code ?? row?.ticker);
  const ticker = asString(row?.ticker ?? row?.code);
  const out = {
    id,
    entity_id: id,
    entity_type: asString(row?.entity_type) ?? "stock",
    code,
    ticker,
    name_zh: asString(row?.name_zh),
    name_en: asString(row?.name_en),
    anchors: Array.isArray(row?.anchors) ? row.anchors : [],
  };
  for (const key of [
    "region",
    "segment",
    "tier",
    "lanes",
    "data_status",
    "flower_revenue_share",
    "share_unavailable_reason",
    "unavailable",
    "verified",
  ]) {
    if (row?.[key] !== undefined) out[key] = row[key];
  }
  // `vertical` is already implied by the directory envelope; keep the
  // signature symmetrical in case callers use this helper standalone.
  void vertical;
  return out;
}

function missingCompanyFields(company) {
  const missing = [];
  if (!company.code) missing.push("code");
  if (!company.name_zh) missing.push("name_zh");
  if (!company.name_en) missing.push("name_en");
  return missing;
}

/** Human-readable directory answer; empty universes stay explicit. */
export function renderVerticalDirectoryText(directory) {
  if (!directory) return "";
  const label = directory.label_zh || directory.vertical || "";
  if (directory.status === "invalid_vertical") return `未知垂类：${directory.vertical ?? ""}`;
  if (directory.status === "error" || directory.available === false) {
    return `${label}公司名录不可用：${directory.detail || directory.error || "上游读取失败"}`;
  }
  if (directory.status === "empty" || (directory.companies ?? []).length === 0) {
    const reasons = (directory.unavailable ?? [])
      .map((u) => u?.reason || u?.detail)
      .filter(Boolean);
    const why = reasons.length > 0 ? `；${reasons.join("；")}` : "";
    return `${label}公司名录（${directory.universe_tool}）为空（0 家）${why} —— 不编造公司行，也不拿其他股票顶替。`;
  }
  const lines = [
    `${label}公司名录（${directory.companies.length} 家上市公司 · ${directory.universe_tool} · as_of ${directory.as_of ?? "未知"}）：`,
  ];
  for (const c of directory.companies) {
    const names = [c.name_zh, c.name_en].filter(Boolean).join(" / ");
    const meta = [c.region, c.segment || c.tier].filter(Boolean).join(" · ");
    lines.push(`- ${c.entity_type} ${c.code}${names ? ` · ${names}` : ""}${meta ? ` · ${meta}` : ""}`);
  }
  return lines.join("\n");
}

/**
 * Normalize a `*_universe` tool payload into a directory on the same entity
 * caliber as `list_entities` (entity_type=stock, code, name_zh, name_en).
 * Pure and deterministic.
 */
export function normalizeVerticalDirectory(vertical, raw = {}, meta = {}) {
  const v = String(vertical ?? "");
  const spec = VERTICAL_SPECS[v];
  if (!spec) {
    return {
      schema: VERTICAL_DIRECTORY_SCHEMA,
      vertical: v,
      available: false,
      status: "invalid_vertical",
      error: "unknown_vertical",
      companies: [],
      count: 0,
      answer: `未知垂类：${v || "(空)"}（只有 ${VERTICALS.join(" / ")}）`,
    };
  }
  const rawObj = raw && typeof raw === "object" ? raw : {};
  const base = {
    schema: VERTICAL_DIRECTORY_SCHEMA,
    vertical: v,
    label_zh: spec.label_zh,
    universe_tool: spec.universe_tool,
    series_tool: spec.series_tool,
    queried_entity_type: "stock",
  };
  // Upstream session failure shape (also used when a probe call failed).
  if (rawObj.status === "error" || (rawObj.error && !Array.isArray(rawObj[spec.companies_field]))) {
    return {
      ...base,
      available: false,
      status: "error",
      error: "vertical_directory_unavailable",
      detail: asString(rawObj.detail ?? rawObj.error ?? null),
      note: asString(rawObj.note ?? null),
      companies: [],
      count: 0,
      missing_required_fields: [],
      unavailable: [],
      notes: [],
      answer: "",
    };
  }
  const rawRows = Array.isArray(rawObj[spec.companies_field]) ? rawObj[spec.companies_field] : [];
  const companies = rawRows
    .map((row) => normalizeVerticalCompanyRow(v, row))
    .sort((a, b) => String(a.code ?? "").localeCompare(String(b.code ?? "")));
  const missing = companies
    .map((c) => ({ code: c.code, missing: missingCompanyFields(c) }))
    .filter((entry) => entry.missing.length > 0);
  const unavailable = Array.isArray(rawObj.unavailable) ? rawObj.unavailable : [];
  const nonCompany =
    v === "flower"
      ? {
          commodities: Array.isArray(rawObj.commodities) ? rawObj.commodities.length : 0,
          countries: Array.isArray(rawObj.countries) ? rawObj.countries.length : 0,
          counts: rawObj.counts ?? null,
        }
      : null;
  const status = companies.length === 0 ? "empty" : "ok";
  const directory = {
    ...base,
    available: true,
    status,
    as_of: asString(rawObj.as_of),
    filters: rawObj.filters ?? meta.filters ?? null,
    regions: rawObj.regions ?? null,
    segments: rawObj.segments ?? null,
    companies,
    count: companies.length,
    missing_required_fields: missing,
    ...(nonCompany ? { non_company: nonCompany } : {}),
    unavailable,
    notes: Array.isArray(rawObj.notes) ? rawObj.notes : [],
  };
  directory.answer = renderVerticalDirectoryText(directory);
  return directory;
}

/** Extract `list_entities` stock rows from a receipt-shaped object. */
export function extractListEntitiesStockRows(receipt = {}) {
  const probe = receipt?.list_entities;
  const rows = Array.isArray(probe?.result?.rows)
    ? probe.result.rows
    : Array.isArray(probe?.rows)
      ? probe.rows
      : [];
  return rows
    .filter((r) => !r?.entity_type || String(r.entity_type) === "stock")
    .map((r) => ({
      id: r?.id ?? r?.entity_id ?? null,
      entity_type: asString(r?.entity_type) ?? "stock",
      code: asString(r?.code),
      name_zh: asString(r?.name_zh),
      name_en: asString(r?.name_en),
      anchors: Array.isArray(r?.anchors) ? r.anchors : [],
    }));
}

/**
 * Cross-check a vertical directory against `list_entities` stock rows: every
 * company code must exist in the entity directory with entity_type=stock.
 */
export function crossCheckDirectoryWithListEntities(directory, listEntitiesRows = []) {
  const stockRows = (Array.isArray(listEntitiesRows) ? listEntitiesRows : []).filter(
    (r) => !r?.entity_type || String(r.entity_type) === "stock",
  );
  const byCode = new Map();
  for (const row of stockRows) {
    const code = asString(row?.code);
    if (code) byCode.set(code, row);
  }
  const companies = Array.isArray(directory?.companies) ? directory.companies : [];
  const comparedCodes = [];
  const matchedCodes = [];
  const missingCodes = [];
  const typeMismatches = [];
  for (const c of companies) {
    if (!c?.code) continue;
    comparedCodes.push(c.code);
    if (c.entity_type !== "stock") typeMismatches.push({ code: c.code, entity_type: c.entity_type });
    if (byCode.has(c.code)) matchedCodes.push(c.code);
    else missingCodes.push(c.code);
  }
  return {
    ok: missingCodes.length === 0 && typeMismatches.length === 0,
    entity_type: "stock",
    list_entities_stock_count: byCode.size,
    compared_codes: comparedCodes,
    matched_codes: matchedCodes,
    missing_codes: missingCodes,
    type_mismatches: typeMismatches,
    note:
      companies.length === 0
        ? "垂类名录为空，无可比行（空名录不视为与 list_entities 一致，也不编造行）"
        : missingCodes.length === 0 && typeMismatches.length === 0
          ? `名录 ${companies.length} 家公司的 code 均在 list_entities({entity_type:"stock"}) 中，实体口径一致`
          : `名录中有 ${missingCodes.length} 个 code 不在 list_entities stock 名录、${typeMismatches.length} 行 entity_type 不是 stock`,
  };
}

/** Match a company inside a normalized directory (code / ticker / names / id). */
export function resolveDirectoryCompany(directory, entity) {
  const companies = Array.isArray(directory?.companies) ? directory.companies : [];
  const rawQuery = typeof entity === "object" && entity !== null ? entity : { value: entity };
  const q = normalizeText(
    typeof rawQuery === "string" ? rawQuery : (rawQuery.value ?? rawQuery.code ?? rawQuery.ticker ?? rawQuery.name ?? ""),
  );
  if (!q) {
    return { status: "invalid_query", company: null, candidates: [] };
  }
  const exact = [];
  const partial = [];
  for (const c of companies) {
    const code = normalizeText(c.code);
    const ticker = normalizeText(c.ticker);
    const bareCode = code.includes(".") ? code.split(".")[0] : code;
    const bareTicker = ticker.includes(".") ? ticker.split(".")[0] : ticker;
    const idText = c.id != null ? String(c.id) : "";
    const idHit = idText && idText === q;
    const codeHit = code && (code === q || (bareCode && !q.includes(".") && bareCode === q));
    const tickerHit = ticker && (ticker === q || (bareTicker && !q.includes(".") && bareTicker === q));
    const zhHit = c.name_zh && normalizeText(c.name_zh) === q;
    const enHit = c.name_en && normalizeText(c.name_en) === q;
    if (idHit || codeHit || tickerHit || zhHit || enHit) {
      exact.push({ company: c, basis: idHit ? "entity_id_exact" : codeHit ? "code_exact" : tickerHit ? "ticker_exact" : zhHit ? "name_zh_exact" : "name_en_exact" });
      continue;
    }
    if (q.length >= 2 && ((c.name_zh && normalizeText(c.name_zh).includes(q)) || (c.name_en && normalizeText(c.name_en).includes(q)))) {
      partial.push({ company: c, basis: "name_contains" });
    }
  }
  const hits = exact.length > 0 ? exact : partial;
  if (hits.length === 0) return { status: "not_found", company: null, basis: null, candidates: [] };
  if (hits.length === 1) return { status: "found", company: hits[0].company, basis: hits[0].basis, candidates: [] };
  return {
    status: "ambiguous",
    company: null,
    basis: null,
    candidates: hits.map((h) => ({ code: h.company.code, ticker: h.company.ticker, name_zh: h.company.name_zh, name_en: h.company.name_en, basis: h.basis })),
  };
}

function rejectedNotInDirectory(vertical, spec, entity) {
  const label = `${spec.label_zh}（${vertical}）`;
  const requested = typeof entity === "object" && entity !== null ? JSON.stringify(entity) : String(entity ?? "");
  const reason = `实体「${requested}」不在${label}垂类名录中，已拒绝取该垂类序列。`;
  const hint = `请改用通用 read / read_series 读取该实体；不返回空序列冒充「该实体无数据」。`;
  return {
    schema: VERTICAL_SERIES_SCHEMA,
    vertical,
    available: true,
    status: "rejected",
    error: "entity_not_in_vertical_directory",
    in_directory: false,
    requested: { entity: requested },
    entity: null,
    series: null,
    points: [],
    universe_tool: spec.universe_tool,
    series_tool: spec.series_tool,
    reason,
    hint,
    use_instead: ["read", "read_series"],
    answer: `已拒绝：${reason}${hint}`,
  };
}

function renderVerticalSeriesText(result) {
  if (!result) return "";
  const vert = result.vertical ?? "";
  const label = VERTICAL_SPECS[vert]?.label_zh ?? vert;
  if (result.status === "rejected") return result.answer;
  if (result.status === "invalid_request" || result.status === "invalid_vertical") {
    return `请求无效：${result.detail || result.error || result.status}`;
  }
  if (result.status === "ambiguous_entity") {
    return `实体匹配到 ${result.candidates?.length ?? 0} 个候选，请用 code 指定：${(result.candidates ?? []).map((c) => c.code).join(", ")}`;
  }
  if (result.status === "unavailable" || result.status === "error") {
    const reason = result.reason || result.detail || result.error || result.status;
    return `${label}垂类序列不可用：${reason}（不返回空序列冒充「该实体无数据」）`;
  }
  if (result.status === "upstream_rejected") {
    return `${label}垂类序列被上游拒绝：${result.detail || result.error}${result.hint ? `；${result.hint}` : ""}`;
  }
  const company = result.company ?? {};
  const names = [company.name_zh, company.name_en].filter(Boolean).join(" / ");
  const pts = result.points ?? [];
  const span = pts.length > 0 ? `${pts[0].date ?? "?"}..${pts[pts.length - 1].date ?? "?"}` : "无点";
  const reason = result.status === "empty" ? "（上游无观测，不是零值）" : "";
  return `${label}垂类序列 · ${company.code}${names ? ` ${names}` : ""} · ${result.series_tool} 返回 ${pts.length} 点（${span}）${reason}`;
}

function normalizeSeriesResponse(vertical, spec, rawResult, args, company, seriesValue) {
  const result = rawResult && typeof rawResult === "object" ? rawResult : {};
  const unavailable = Array.isArray(result.unavailable) ? result.unavailable : [];
  const upstreamError = result.error ? String(result.error) : null;
  let points = [];
  let calibers = null;
  if (vertical === "flower" && result.calibers && typeof result.calibers === "object") {
    calibers = result.calibers;
    for (const [caliber, rows] of Object.entries(result.calibers)) {
      if (!Array.isArray(rows)) continue;
      for (const p of rows) points.push({ ...p, caliber });
    }
  } else if (Array.isArray(result.points)) {
    points = result.points.map((p) => ({ ...p }));
  }
  let status;
  if (upstreamError) status = "upstream_rejected";
  else if (points.length > 0) status = "ok";
  else if (unavailable.length > 0) status = "unavailable";
  else status = "empty";
  const series = {
    code: asString(result.code ?? null),
    item: result.item ?? null,
    concept: result.concept ?? null,
    count: points.length,
    points,
    ...(calibers ? { calibers } : {}),
    sources: Array.isArray(result.sources) ? result.sources : [],
    start: asString(result.start ?? (points[0]?.date ?? null)),
    end: asString(result.end ?? (points[points.length - 1]?.date ?? null)),
    as_of: asString(result.as_of ?? null),
    caveats: Array.isArray(result.caveats) ? result.caveats : [],
    notes: Array.isArray(result.notes) ? result.notes : [],
    ...(Array.isArray(result.missing_dates) ? { missing_dates: result.missing_dates } : {}),
    ...(result.span ? { span: result.span } : {}),
  };
  const out = {
    schema: VERTICAL_SERIES_SCHEMA,
    vertical,
    available: true,
    status,
    in_directory: true,
    requested: { entity: company.code, series: seriesValue },
    company,
    universe_tool: spec.universe_tool,
    series_tool: spec.series_tool,
    series_args: args,
    series,
    points,
    unavailable,
    ...(upstreamError ? { error: upstreamError } : {}),
    ...(result.detail ? { detail: asString(result.detail) } : {}),
    ...(result.hint ? { hint: asString(result.hint) } : {}),
    ...(unavailable[0]?.reason ? { reason: asString(unavailable[0].reason) } : {}),
  };
  out.answer = renderVerticalSeriesText(out);
  return out;
}

/**
 * Call a vertical universe tool and normalize the result. Throws on MCP
 * transport/auth errors so the route can report an honest 503.
 */
export async function fetchVerticalDirectory({ client, vertical, filters = {} } = {}) {
  const v = String(vertical ?? "");
  const spec = VERTICAL_SPECS[v];
  if (!spec) return normalizeVerticalDirectory(v, {}, { filters });
  if (!client) throw new Error("fetchVerticalDirectory requires an MCP client");
  const cleanFilters = {};
  for (const [k, val] of Object.entries(filters ?? {})) {
    if (val !== undefined && val !== null && val !== "") cleanFilters[k] = String(val);
  }
  const raw = await client.callTool(spec.universe_tool, cleanFilters);
  return normalizeVerticalDirectory(v, raw, { filters: cleanFilters });
}

/**
 * Request a vertical series for an entity:
 *   - entity must belong to the vertical's listed-company directory;
 *   - outside the directory → explicit `rejected` with `use_instead:
 *     ["read","read_series"]`, `series: null`, `points: []` (never an empty
 *     series pretending "no data");
 *   - inside the directory → call the companion series tool with the
 *     measured schema (restaurant/hotel: concept `code`; flower: `item` or
 *     commodity `entity_id`) and return its points/unavailable block verbatim.
 */
export async function requestVerticalSeries({
  client,
  vertical,
  entity,
  series = null,
  item = null,
  calibers = null,
  source_used = null,
  start = null,
  end = null,
  limit = null,
  directory = null,
  filters = {},
} = {}) {
  const v = String(vertical ?? "");
  const spec = VERTICAL_SPECS[v];
  if (!spec) {
    return {
      schema: VERTICAL_SERIES_SCHEMA,
      vertical: v,
      available: false,
      status: "invalid_vertical",
      error: "unknown_vertical",
      detail: `未知垂类「${v || "(空)"}」，只有 ${VERTICALS.join(" / ")}`,
      points: [],
      series: null,
    };
  }
  const entityText = typeof entity === "string" ? entity.trim() : entity;
  if (entityText == null || entityText === "") {
    return {
      schema: VERTICAL_SERIES_SCHEMA,
      vertical: v,
      available: true,
      status: "invalid_request",
      error: "missing_entity",
      detail: "缺少 entity（垂类名录中的公司 code / ticker 或名称）",
      points: [],
      series: null,
    };
  }
  let dir = directory;
  if (!dir) {
    dir = await fetchVerticalDirectory({ client, vertical: v, filters });
  }
  if (dir.status === "error" || dir.available === false) {
    const out = {
      schema: VERTICAL_SERIES_SCHEMA,
      vertical: v,
      available: false,
      status: "unavailable",
      error: "vertical_directory_unavailable",
      detail: dir.detail || dir.error || "垂类名录读取失败",
      points: [],
      series: null,
    };
    out.answer = renderVerticalSeriesText(out);
    return out;
  }
  if (dir.status === "empty") {
    const why = (dir.unavailable ?? []).map((u) => u?.reason || u?.detail).filter(Boolean).join("；");
    const out = {
      schema: VERTICAL_SERIES_SCHEMA,
      vertical: v,
      available: true,
      status: "unavailable",
      error: "vertical_directory_empty",
      in_directory: null,
      reason: `垂类名录为空（0 家）${why ? `：${why}` : ""}；无法判定该实体是否在名录内`,
      hint: "上游名录尚未返回公司行，不要把它当成「实体不在名录」或「该实体无数据」",
      points: [],
      series: null,
    };
    out.answer = renderVerticalSeriesText(out);
    return out;
  }
  const resolved = resolveDirectoryCompany(dir, entityText);
  if (resolved.status === "not_found") return rejectedNotInDirectory(v, spec, entityText);
  if (resolved.status === "ambiguous") {
    const out = {
      schema: VERTICAL_SERIES_SCHEMA,
      vertical: v,
      available: true,
      status: "ambiguous_entity",
      error: "ambiguous_entity",
      in_directory: true,
      candidates: resolved.candidates,
      points: [],
      series: null,
    };
    out.answer = renderVerticalSeriesText(out);
    return out;
  }
  const company = resolved.company;
  const seriesValue = series ?? item ?? null;
  const args = {};
  if (v === "restaurant") {
    if (!seriesValue) {
      return {
        schema: VERTICAL_SERIES_SCHEMA,
        vertical: v,
        available: true,
        status: "invalid_request",
        error: "missing_series_code",
        detail: "restaurant_series 需要概念码 code（例如 retail.cn.catering.monthly）",
        points: [],
        series: null,
      };
    }
    args.code = String(seriesValue);
    if (source_used) args.source_used = String(source_used);
  } else if (v === "hotel") {
    if (!seriesValue) {
      return {
        schema: VERTICAL_SERIES_SCHEMA,
        vertical: v,
        available: true,
        status: "invalid_request",
        error: "missing_series_code",
        detail: "hotel_series 需要概念码 code（例如 hotel.cn.star_rated.occupancy.all.quarterly）",
        points: [],
        series: null,
      };
    }
    args.code = String(seriesValue);
    if (source_used) args.source_used = String(source_used);
    if (start) args.start = String(start);
    if (end) args.end = String(end);
    if (limit != null && limit !== "") {
      const n = Number(limit);
      if (Number.isFinite(n) && n > 0) args.limit = Math.floor(n);
    }
  } else if (v === "flower") {
    if (!seriesValue) {
      return {
        schema: VERTICAL_SERIES_SCHEMA,
        vertical: v,
        available: true,
        status: "invalid_request",
        error: "missing_series_item",
        detail: "flower_price_series 需要斗南品名 item（slug / 原名 / 中文名）或商品 entity_id",
        points: [],
        series: null,
      };
    }
    const text = String(seriesValue);
    if (/^\d+$/.test(text)) args.entity_id = Number(text);
    else args.item = text;
    if (Array.isArray(calibers) && calibers.length > 0) args.calibers = calibers.map(String);
    if (limit != null && limit !== "") {
      const n = Number(limit);
      if (Number.isFinite(n) && n > 0) args.limit = Math.floor(n);
    }
  }
  let rawResult;
  try {
    rawResult = await client.callTool(spec.series_tool, args);
  } catch (err) {
    const out = {
      schema: VERTICAL_SERIES_SCHEMA,
      vertical: v,
      available: false,
      status: "error",
      error: "series_upstream_error",
      code: err?.code ?? null,
      detail: String(err?.message || err).slice(0, 300),
      in_directory: true,
      company,
      series_args: args,
      points: [],
      series: null,
    };
    out.answer = renderVerticalSeriesText(out);
    return out;
  }
  return normalizeSeriesResponse(v, spec, rawResult, args, company, seriesValue);
}

async function probeCall(fn) {
  try {
    return { ok: true, result: await fn() };
  } catch (err) {
    return {
      ok: false,
      error: String(err?.message || err).slice(0, 400),
      ...(err?.code ? { code: String(err.code) } : {}),
    };
  }
}

export const DEFAULT_SERIES_PROBES = Object.freeze([
  Object.freeze({ label: "restaurant_nbs_catering", tool: "restaurant_series", args: Object.freeze({ code: "retail.cn.catering.monthly" }) }),
  Object.freeze({ label: "restaurant_cpi_food_away_from_home", tool: "restaurant_series", args: Object.freeze({ code: "price.cpi.us.food_away_from_home" }) }),
  Object.freeze({ label: "restaurant_unknown", tool: "restaurant_series", args: Object.freeze({ code: "vertical.does.not.exist" }), expect: "unavailable" }),
  Object.freeze({ label: "hotel_star_rated_occupancy", tool: "hotel_series", args: Object.freeze({ code: "hotel.cn.star_rated.occupancy.all.quarterly", limit: 5 }) }),
  Object.freeze({ label: "hotel_unknown", tool: "hotel_series", args: Object.freeze({ code: "vertical.does.not.exist" }), expect: "unavailable" }),
  Object.freeze({ label: "flower_dounan_red_rose", tool: "flower_price_series", args: Object.freeze({ item: "dounan-red-rose-single", limit: 5 }) }),
  Object.freeze({ label: "flower_unknown", tool: "flower_price_series", args: Object.freeze({ item: "vertical-does-not-exist" }), expect: "unavailable" }),
]);

/**
 * Call the live read-only market-public face for the vertical tools and
 * return a dated raw receipt. Only read tools are invoked.
 */
export async function captureVerticalReceipt({ client, now = Date.now } = {}) {
  if (!client) throw new Error("captureVerticalReceipt requires an MCP client");
  const descriptors = await client.listTools();
  const toolNames = descriptors.map((t) => t?.name).filter(Boolean).sort();
  const tools = {};
  for (const name of [...VERTICAL_TOOLS, ...AUXILIARY_TOOLS]) {
    const d = descriptors.find((t) => t?.name === name);
    if (d) {
      tools[name] = {
        name,
        description: d.description ?? null,
        input_schema: d.inputSchema ?? null,
      };
    }
  }
  const universes = {};
  for (const vertical of VERTICALS) {
    const spec = VERTICAL_SPECS[vertical];
    const args = {};
    const res = await probeCall(() => client.callTool(spec.universe_tool, args));
    universes[vertical] = { tool: spec.universe_tool, args, ...res };
  }
  const series_probes = [];
  for (const probe of DEFAULT_SERIES_PROBES) {
    const res = await probeCall(() => client.callTool(probe.tool, { ...probe.args }));
    series_probes.push({ label: probe.label, tool: probe.tool, args: { ...probe.args }, ...(probe.expect ? { expect: probe.expect } : {}), ...res });
  }
  const listEntitiesArgs = { entity_type: "stock", limit: 100 };
  const list_entities = {
    tool: "list_entities",
    args: listEntitiesArgs,
    ...(await probeCall(() => client.callTool("list_entities", listEntitiesArgs))),
  };
  return {
    schema: VERTICAL_RECEIPT_SCHEMA,
    captured_at: new Date(typeof now === "function" ? now() : now).toISOString(),
    tool_names: toolNames,
    tools,
    universes,
    series_probes,
    list_entities,
  };
}

export function buildDirectoryFromReceipt(receipt = {}, vertical) {
  const probe = receipt?.universes?.[vertical];
  if (!probe) return normalizeVerticalDirectory(vertical, { status: "error", error: "missing_probe" });
  if (probe.ok === false) {
    return normalizeVerticalDirectory(vertical, {
      status: "error",
      error: probe.code || "probe_failed",
      detail: probe.error || "probe failed",
    });
  }
  return normalizeVerticalDirectory(vertical, probe.result);
}

export function buildVerticalDirectoriesFromReceipt(receipt = {}) {
  const out = {};
  for (const v of VERTICALS) out[v] = buildDirectoryFromReceipt(receipt, v);
  return out;
}

function summarizeSeriesProbe(probe) {
  const base = { label: probe?.label ?? null, tool: probe?.tool ?? null, args: probe?.args ?? null, expect: probe?.expect ?? null, ok: probe?.ok === true };
  if (!probe?.ok) {
    return { ...base, status: "error", error: probe?.error ?? null, ...(probe?.code ? { code: probe.code } : {}) };
  }
  const res = probe.result && typeof probe.result === "object" ? probe.result : {};
  const points =
    Array.isArray(res.points) && res.points.length > 0
      ? res.points.length
      : res.calibers && typeof res.calibers === "object"
        ? Object.values(res.calibers).reduce((acc, rows) => acc + (Array.isArray(rows) ? rows.length : 0), 0)
        : 0;
  const unavailable = Array.isArray(res.unavailable) ? res.unavailable : [];
  let status = "empty";
  if (res.error) status = "upstream_rejected";
  else if (points > 0) status = "ok";
  else if (unavailable.length > 0) status = "unavailable";
  return {
    ...base,
    status,
    points,
    error: res.error ?? null,
    detail: res.detail ?? null,
    hint: res.hint ?? null,
    reasons: unavailable.map((u) => u?.reason).filter(Boolean),
  };
}

/** Pure analysis of a dated vertical receipt; drift/gaps are surfaced, not hidden. */
export function analyzeVerticalReceipt(receipt = {}) {
  const toolNames = Array.isArray(receipt?.tool_names) ? receipt.tool_names : [];
  const missingTools = VERTICAL_TOOLS.filter((name) => !toolNames.includes(name) || !receipt?.tools?.[name]?.input_schema);
  const tools = {
    registered: missingTools.length === 0,
    expected: [...VERTICAL_TOOLS],
    missing: missingTools,
    schema_keys: Object.fromEntries(
      [...VERTICAL_TOOLS, ...AUXILIARY_TOOLS].map((name) => {
        const props = receipt?.tools?.[name]?.input_schema?.properties;
        return [name, props && typeof props === "object" ? Object.keys(props).sort() : null];
      }),
    ),
  };

  const stockRows = extractListEntitiesStockRows(receipt);
  const verticals = {};
  for (const v of VERTICALS) {
    const spec = VERTICAL_SPECS[v];
    const probe = receipt?.universes?.[v];
    const dir = buildDirectoryFromReceipt(receipt, v);
    const cross = crossCheckDirectoryWithListEntities(dir, stockRows);
    verticals[v] = {
      tool: spec.universe_tool,
      series_tool: spec.series_tool,
      probe_ok: probe?.ok === true,
      status: dir.status,
      count: dir.count,
      documented_company_count: spec.documented_company_count,
      companies: dir.companies,
      missing_required_fields: dir.missing_required_fields ?? [],
      unavailable: dir.unavailable ?? [],
      cross_check: cross,
    };
  }

  const seriesProbes = Array.isArray(receipt?.series_probes) ? receipt.series_probes.map(summarizeSeriesProbe) : [];
  const listEntitiesRes = receipt?.list_entities?.ok ? receipt.list_entities.result : null;
  const listEntities = {
    ok: receipt?.list_entities?.ok === true,
    total_count: listEntitiesRes?.total_count ?? null,
    rows_count: stockRows.length,
    stock_codes: stockRows.map((r) => r.code).filter(Boolean),
  };

  const discrepancies = [];
  discrepancies.push({
    id: "catalog_vertical_count_drift",
    severity: "annotation-drift",
    field: "market-catalog.json:475",
    annotation: `market-catalog.json 写「读四个垂类的公开名录与序列」（蓝图注记作 :395）`,
    actual: `market-annotations 与 14 工具面只有三个垂类：${VERTICALS.join(" / ")}（餐饮/花卉/酒店各一对 universe+series，花卉序列为 flower_price_series）`,
    resolution: "按三个垂类计（VERTICALS.length=3），不补造第四垂类；漂移如实保留在回执与差异列表。",
  });

  const emptyVerticals = VERTICALS.filter((v) => verticals[v].status === "empty");
  if (emptyVerticals.length > 0) {
    const detail = emptyVerticals
      .map((v) => {
        const why = (verticals[v].unavailable ?? []).map((u) => u?.reason || u?.detail).filter(Boolean).join("；");
        return `${v} 0/${verticals[v].documented_company_count} 家${why ? `（${why}）` : ""}`;
      })
      .join("；");
    discrepancies.push({
      id: "public_face_vertical_universe_empty",
      severity: "gap",
      field: "universes",
      annotation: "三个 universe 工具的说明/notes 写明餐饮 35 家、花卉 7 家上市 + 23 品名 + 8 国别、酒店 33 家",
      actual: `2026-12-28 实测公共面名录为空：${detail}；同期 list_entities({entity_type:"stock"}) 仅 ${listEntities.rows_count} 只股票`,
      resolution:
        "以实际返回为准：名录为空时返回 status=empty + 显式 unavailable/原因，不编造公司行，也不拿 list_entities 里其他股票顶替；不把空名录当「实体不在名录」。",
    });
  }

  const failingSeries = seriesProbes.filter((p) => p.expect !== "unavailable" && p.status !== "ok" && p.status !== "empty");
  if (failingSeries.length > 0) {
    discrepancies.push({
      id: "vertical_series_live_unavailable",
      severity: "gap",
      field: "series_probes",
      annotation: "注解把垂类序列描述为垂类指标时间序列（餐饮序列/酒店序列/花卉价格序列）",
      actual: `实测 ${failingSeries.length}/${seriesProbes.length} 个探针不可用：${failingSeries
        .map((p) => `${p.label}[${p.status}${p.error ? `:${p.error}` : p.reasons?.[0] ? `:${p.reasons[0]}` : ""}]`)
        .join("；")}`,
      resolution: "以实际返回为准：上游 unavailable / unknown_item 原样保留，绝不改成空序列或伪造点。",
    });
  }

  const seriesSchemaKeys = Object.fromEntries(
    VERTICAL_SERIES_TOOLS.map((tool) => [tool, tools.schema_keys[tool]]),
  );
  const companyScoped = VERTICAL_SERIES_TOOLS.some((tool) =>
    (tools.schema_keys[tool] ?? []).some((k) => /company|ticker|stock_code/.test(k)),
  );
  if (!companyScoped) {
    discrepancies.push({
      id: "vertical_series_not_company_scoped",
      severity: "annotation-drift",
      field: "series_tools",
      annotation: "故事与注解语境把配套序列理解为「对名录内某公司取该垂类序列」",
      actual: `实测 schema 无公司/ticker 参数：${JSON.stringify(seriesSchemaKeys)}（restaurant/hotel 取概念码 code，flower_price_series 取斗南品名 item 或商品 entity_id）`,
      resolution:
        "本模块的序列请求先校验实体在垂类名录内（名录外明确拒绝并提示改走通用 read / read_series），再按实测 schema 调垂类序列工具；序列是垂类/品名级指标，不冒充公司级序列。",
    });
  }

  const flowerProbe = receipt?.universes?.flower;
  if (flowerProbe?.ok && flowerProbe.result && typeof flowerProbe.result === "object" && Array.isArray(flowerProbe.result.commodities)) {
    discrepancies.push({
      id: "flower_universe_three_groups",
      severity: "annotation-drift",
      field: "flower_universe",
      annotation: "flower_universe 注解写「花卉垂类的上市公司名录」",
      actual: `实测返回三组：companies / commodities / countries（${JSON.stringify(flowerProbe.result.counts ?? null)}）`,
      resolution: "只有 companies 归入上市公司名录（entity_type=stock）；commodities / countries 单列在 non_company，不混入公司行。",
    });
  }

  return {
    schema: VERTICAL_ANALYSIS_SCHEMA,
    captured_at: receipt?.captured_at ?? null,
    tools,
    verticals,
    series_probes: seriesProbes,
    list_entities: listEntities,
    discrepancies,
  };
}