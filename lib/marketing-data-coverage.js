// Data coverage browse for the marketing public face
// (product-blueprints/marketing.yaml us-mkt-data-coverage-browse:
// "先看「你们有哪些数据」再决定问什么").
//
// The visitor question "你们有哪些数据" is answered in TWO ordered parts:
//
//   1. `concepts` — the VERIFIED, non-deprecated concept list from the live
//      `list_concepts` return: `concept_id`, `code`, `name` (name_zh /
//      name_en), `verified: true`, `frequency`, `unit`, `entity_type`.
//      Live 2026-12-29 measurement: `list_concepts` returned 32 rows but only
//      17 had `verified === true` (15 unverified, 0 deprecated), while the
//      annotation wording says "Lists verified, non-deprecated concepts". The
//      actual return is authoritative: this layer filters to
//      `verified === true && deprecated !== true` and records the annotation
//      vs actual difference as a discrepancy (`list_concepts_includes_unverified`).
//
//   2. `coverage` — per-concept coverage counts from `data_stats({concept_id})`.
//      The measured upstream envelope is `{concepts:[{concept_id, code, rows,
//      latest_date, last_fetch, sources, ...}], stores:[]}` — i.e. per-concept
//      `rows` / `latest_date` / `last_fetch`, NOT counts grouped by entity
//      type (the annotation wording "概念与实体的覆盖计数" is broader than the
//      actual tools; recorded as `data_stats_annotation_vs_actual`).
//      `data_stats({})` additionally returns the aggregate summary
//      (`total_concepts`, `covered_concepts`, `concepts_with_observations`,
//      `total_stored_rows`, `per_entity_type:{<type>:{stored_rows,concepts}}`).
//      A no-row verdict (`data_stats({concept_id}) -> {concepts:[], stores:[]}`)
//      is reported as rows=0 / latest_date=null / last_fetch=null, never
//      estimated.
//
// Cross-corroboration (acc-mkt-coverage-2):
//   - the concept catalog total is checked against `data_stats({})`
//     `total_concepts`;
//   - verified concept definitions are checked against the per-concept coverage
//     list (one entry per verified concept);
//   - entity directory counts are the ACTUAL `list_entities` rows returned per
//     entity type (`rows_count`); when `total_count` and the actual row count
//     disagree, the actual rows win and the mismatch is recorded as a
//     discrepancy (`entity_directory_count_mismatch`) instead of telling two
//     different numbers;
//   - every mismatch between the annotation/summary wording and actual returns
//     is recorded in `discrepancies` (never smoothed over).

import {
  DEFAULT_MARKET_PUBLIC_URL,
  createMarketPublicClient,
  fetchConceptCatalog,
  normalizeConcept,
  normalizeEntityRow,
} from "./market-concept-read.js";

export const COVERAGE_SCHEMA = "market.data-coverage/v1";
export const COVERAGE_RECEIPT_SCHEMA = "market.data-coverage-receipt/v1";
export const COVERAGE_TOOLS = Object.freeze(["list_concepts", "data_stats", "list_entities"]);
export const PER_CONCEPT_COVERAGE_FIELDS = Object.freeze(["rows", "latest_date", "last_fetch"]);
export const DEFAULT_DIRECTORY_PAGE_SIZE = 100;
export const DEFAULT_DIRECTORY_MAX_ROWS = 1000;

export class CoverageUpstreamError extends Error {
  constructor(code, message, status = null) {
    super(message);
    this.name = "CoverageUpstreamError";
    this.code = code;
    this.status = status;
  }
}

const asNumberOrNull = (v) => {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

// ── Concept list (verified, non-deprecated only) ─────────────────────────────

/** Normalize one verified concept for the visitor-facing list. */
export function normalizeVerifiedConcept(raw = {}) {
  const c = normalizeConcept(raw);
  return {
    concept_id: c.id,
    code: c.code,
    name: c.name_zh ?? c.name_en ?? c.code ?? null,
    name_zh: c.name_zh,
    name_en: c.name_en,
    verified: true,
    deprecated: false,
    frequency: c.frequency,
    unit: c.unit,
    entity_type: c.entity_type,
  };
}

/**
 * Build the verified concept list from the raw `list_concepts` rows.
 * Only `verified === true && deprecated !== true` rows enter `concepts`;
 * the excluded unverified / deprecated counts are reported alongside, never
 * hidden. Returned order follows the actual upstream return.
 */
export function buildConceptList(rawConcepts = []) {
  const rows = (Array.isArray(rawConcepts) ? rawConcepts : []).map(normalizeConcept);
  const verified = [];
  let unverified = 0;
  let deprecated = 0;
  for (const c of rows) {
    if (c.deprecated === true) {
      deprecated += 1;
      continue;
    }
    if (c.verified !== true) {
      unverified += 1;
      continue;
    }
    verified.push(normalizeVerifiedConcept(c));
  }
  return {
    total_returned: rows.length,
    verified_count: verified.length,
    excluded: { unverified, deprecated },
    concepts: verified,
  };
}

// ── data_stats shapes ────────────────────────────────────────────────────────

/** Extract the no-arg `data_stats({})` aggregate summary (actual measured shape). */
export function extractStatsSummary(raw = {}) {
  const perEntityType = {};
  if (raw && typeof raw === "object" && raw.per_entity_type && typeof raw.per_entity_type === "object") {
    for (const [type, entry] of Object.entries(raw.per_entity_type)) {
      if (!entry || typeof entry !== "object") continue;
      perEntityType[type] = {
        stored_rows: asNumberOrNull(entry.stored_rows) ?? 0,
        concepts: asNumberOrNull(entry.concepts) ?? 0,
      };
    }
  }
  return {
    total_concepts: asNumberOrNull(raw?.total_concepts),
    covered_concepts: asNumberOrNull(raw?.covered_concepts),
    concepts_with_observations: asNumberOrNull(raw?.concepts_with_observations),
    total_stored_rows: asNumberOrNull(raw?.total_stored_rows),
    gap_concepts: asNumberOrNull(raw?.gap_concepts),
    stale_concepts: asNumberOrNull(raw?.stale_concepts),
    per_entity_type: perEntityType,
    stores: Array.isArray(raw?.stores) ? raw.stores : [],
  };
}

/** Extract the `data_stats({detail:true})` listing (actual measured shape). */
export function extractStatsDetail(raw = {}) {
  const rows = Array.isArray(raw?.concepts) ? raw.concepts : [];
  return {
    sampled_at: raw?.sampled_at ?? null,
    count: rows.length,
    concepts: rows.map((r) => ({
      concept_id: r?.concept_id ?? r?.id ?? null,
      code: r?.code ?? null,
      rows: asNumberOrNull(r?.rows),
      latest_date: r?.latest_date ?? null,
      last_fetch: r?.last_fetch ?? null,
      sources: asNumberOrNull(r?.sources),
    })),
    stores: Array.isArray(raw?.stores) ? raw.stores : [],
  };
}

/**
 * Extract one concept's coverage from a `data_stats({concept_id})` return.
 * Measured envelope: `{concepts:[{concept_id, code, rows, latest_date,
 * last_fetch, sources, ...}], stores:[]}`. No row for the concept -> rows 0
 * with null latest_date / last_fetch (the upstream answered, there is simply
 * no stored row; never estimated).
 */
export function extractPerConceptCoverage(raw, conceptId) {
  if (raw && typeof raw === "object" && raw.error) {
    return {
      concept_id: conceptId,
      code: null,
      rows: null,
      latest_date: null,
      last_fetch: null,
      sources: null,
      has_data: false,
      status: "error",
      error: String(raw.error).slice(0, 300),
      envelope_keys: [],
    };
  }
  const envelopeKeys = raw && typeof raw === "object" ? Object.keys(raw) : [];
  const rows = Array.isArray(raw?.concepts) ? raw.concepts : [];
  const match = rows.find((r) => Number(r?.concept_id ?? r?.id) === Number(conceptId)) ?? null;
  if (!match) {
    return {
      concept_id: conceptId,
      code: null,
      rows: 0,
      latest_date: null,
      last_fetch: null,
      sources: 0,
      has_data: false,
      status: "no_rows",
      envelope_keys: envelopeKeys,
    };
  }
  const rowCount = asNumberOrNull(match.rows) ?? 0;
  return {
    concept_id: conceptId,
    code: match.code ?? null,
    rows: rowCount,
    latest_date: match.latest_date ?? null,
    last_fetch: match.last_fetch ?? null,
    sources: asNumberOrNull(match.sources),
    has_data: rowCount > 0,
    status: rowCount > 0 ? "ok" : "no_rows",
    envelope_keys: envelopeKeys,
  };
}

// ── Entity directory (actual rows are authoritative) ─────────────────────────

export function normalizeDirectoryRow(row = {}) {
  // Keep the existing directory row shape (id/entity_type/code/name_en/name_zh).
  return normalizeEntityRow(row);
}

/** Build one `list_entities` section; `rows_count` is the actual returned rows. */
export function buildDirectorySection({
  entityType,
  totalCount = null,
  reportedCount = null,
  rows = [],
  truncated = null,
  notes = null,
  error = null,
} = {}) {
  const normalizedRows = (Array.isArray(rows) ? rows : []).map(normalizeDirectoryRow);
  const rowsCount = normalizedRows.length;
  const total = asNumberOrNull(totalCount);
  return {
    entity_type: entityType ?? null,
    total_count: total,
    reported_count: asNumberOrNull(reportedCount),
    rows_count: rowsCount,
    authoritative_count: rowsCount,
    total_matches_rows: total == null ? null : total === rowsCount,
    truncated: truncated ?? null,
    notes: notes ?? null,
    rows: normalizedRows,
    ...(error ? { error: String(error).slice(0, 300) } : {}),
  };
}

/**
 * Fetch the entity directory for each entity type by paging `list_entities`.
 * The section's `rows_count` is the count of rows actually returned; the
 * upstream `total_count` is kept for the corroboration check.
 */
export async function fetchDirectorySections(
  client,
  entityTypes = [],
  { pageSize = DEFAULT_DIRECTORY_PAGE_SIZE, maxRows = DEFAULT_DIRECTORY_MAX_ROWS } = {},
) {
  if (!client || typeof client.callTool !== "function") {
    throw new CoverageUpstreamError("CLIENT_REQUIRED", "fetchDirectorySections requires an MCP client");
  }
  const sections = [];
  for (const entityType of entityTypes) {
    const rows = [];
    let offset = 0;
    let total = null;
    let reportedCount = null;
    let truncated = null;
    let notes = null;
    let error = null;
    while (rows.length < maxRows) {
      try {
        const page = await client.callTool("list_entities", {
          entity_type: entityType,
          limit: pageSize,
          offset,
        });
        const pageRows = Array.isArray(page?.rows) ? page.rows : [];
        total = asNumberOrNull(page?.total_count) ?? total;
        reportedCount = asNumberOrNull(page?.count) ?? reportedCount;
        if (page?.truncated != null) truncated = page.truncated;
        if (page?.notes != null) notes = page.notes;
        rows.push(...pageRows);
        offset += pageRows.length;
        if (pageRows.length === 0 || pageRows.length < pageSize) break;
        if (total != null && offset >= total) break;
      } catch (err) {
        error = String(err?.message || err).slice(0, 300);
        break;
      }
    }
    sections.push(
      buildDirectorySection({ entityType, totalCount: total, reportedCount, rows: rows.slice(0, maxRows), truncated, notes, error }),
    );
  }
  return sections;
}

// ── View + corroboration ─────────────────────────────────────────────────────

/**
 * Compute the corroboration checks and discrepancies between the actual
 * upstream returns. Every mismatch is recorded, and where two sources disagree
 * the value derived from the actual rows / per-concept returns is the
 * authoritative one (stated explicitly in the discrepancy entry).
 */
export function corroborateCoverage({
  conceptList,
  statsSummary,
  statsDetail,
  byConcept,
  directorySections = [],
} = {}) {
  const checks = [];
  const discrepancies = [];
  const verified = conceptList?.concepts ?? [];
  const summary = statsSummary ?? extractStatsSummary({});
  const detail = statsDetail ?? extractStatsDetail({});
  const coverage = Array.isArray(byConcept) ? byConcept : [];

  // 1) Concept catalog count: list_concepts actual rows vs data_stats total_concepts.
  const listTotal = conceptList?.total_returned ?? verified.length;
  const statsTotal = summary.total_concepts;
  const catalogTotalOk = statsTotal == null ? null : statsTotal === listTotal;
  checks.push({
    id: "concept_catalog_total",
    ok: catalogTotalOk,
    list_concepts_returned: listTotal,
    data_stats_total_concepts: statsTotal,
  });
  if (catalogTotalOk === false) {
    discrepancies.push({
      id: "concept_catalog_total_mismatch",
      kind: "count_mismatch",
      list_concepts_returned: listTotal,
      data_stats_total_concepts: statsTotal,
      authoritative: "list_concepts 实际返回行数",
      note: `list_concepts 实际返回 ${listTotal} 条，而 data_stats({}) total_concepts=${statsTotal}；以 list_concepts 实际返回为准并标出差异。`,
    });
  }

  // 2) Annotation wording vs actual list_concepts return: annotation says
  //    "Lists verified, non-deprecated concepts", actual carries unverified rows.
  const excluded = conceptList?.excluded ?? { unverified: 0, deprecated: 0 };
  if (excluded.unverified > 0 || excluded.deprecated > 0) {
    discrepancies.push({
      id: "list_concepts_includes_unverified",
      kind: "annotation_vs_actual",
      annotation:
        "Lists verified, non-deprecated concepts (indicators) — the most direct answer to “what data do you have”.",
      list_concepts_returned: listTotal,
      verified: verified.length,
      unverified: excluded.unverified,
      deprecated: excluded.deprecated,
      authoritative: "list_concepts 实际返回的 verified/deprecated 字段（本清单只保留 verified===true 且 deprecated!==true）",
      note: `注解写「只列已核验且未废弃概念」，实际 list_concepts 返回 ${listTotal} 条中已核验 ${verified.length}、未核验 ${excluded.unverified}、已废弃 ${excluded.deprecated}；以实际返回的 verified 标记为准，清单只收已核验且未废弃的概念。`,
    });
  }

  // 3) Concept definitions: one coverage entry per verified concept, same ids.
  const verifiedIds = new Set(verified.map((c) => Number(c.concept_id)));
  const coverageIds = new Set(coverage.map((c) => Number(c.concept_id)));
  const missingInCoverage = [...verifiedIds].filter((id) => !coverageIds.has(id));
  const extraInCoverage = [...coverageIds].filter((id) => !verifiedIds.has(id));
  const definitionOk = missingInCoverage.length === 0 && extraInCoverage.length === 0;
  checks.push({
    id: "concept_definition_consistent",
    ok: definitionOk,
    verified_concepts: verified.length,
    coverage_entries: coverage.length,
    missing_in_coverage: missingInCoverage,
    extra_in_coverage: extraInCoverage,
  });
  if (!definitionOk) {
    discrepancies.push({
      id: "concept_coverage_mismatch",
      kind: "concept_mismatch",
      verified_concepts: verified.length,
      coverage_entries: coverage.length,
      missing_in_coverage: missingInCoverage,
      extra_in_coverage: extraInCoverage,
      note: "按概念分项的覆盖计数与已核验概念清单对不上；以 list_concepts 实际返回的已核验概念为准并标出差异。",
    });
  }

  // 4) Per-concept coverage: measured fields present, verified-only sums.
  const verifiedWithRows = coverage.filter((c) => c && c.has_data === true);
  const verifiedRowsSum = coverage.reduce((sum, c) => sum + (Number.isFinite(c?.rows) ? c.rows : 0), 0);
  const verifiedWithRowsByType = {};
  const verifiedRowsByType = {};
  for (const c of coverage) {
    const type = c?.entity_type ?? "unknown";
    if (!verifiedWithRowsByType[type]) {
      verifiedWithRowsByType[type] = 0;
      verifiedRowsByType[type] = 0;
    }
    if (c?.has_data) verifiedWithRowsByType[type] += 1;
    verifiedRowsByType[type] += Number.isFinite(c?.rows) ? c.rows : 0;
  }
  checks.push({
    id: "per_concept_coverage_shape",
    ok: coverage.every(
      (c) => c && "rows" in c && "latest_date" in c && "last_fetch" in c,
    ),
    fields: [...PER_CONCEPT_COVERAGE_FIELDS],
    verified_concepts: verified.length,
    verified_with_rows: verifiedWithRows.length,
    verified_rows_sum: verifiedRowsSum,
  });

  // 5) data_stats({}) summary vs verified-only per-concept totals.
  const obsTotal = summary.concepts_with_observations;
  if (obsTotal != null && obsTotal !== verifiedWithRows.length) {
    const unverifiedWithRows = obsTotal - verifiedWithRows.length;
    discrepancies.push({
      id: "concepts_with_observations_includes_unverified",
      kind: "count_mismatch",
      data_stats_concepts_with_observations: obsTotal,
      verified_concepts_with_rows: verifiedWithRows.length,
      difference: unverifiedWithRows,
      authoritative: "已核验概念逐条 data_stats({concept_id}) 实际返回 rows>0 的条数",
      note: `data_stats({}) concepts_with_observations=${obsTotal}，而已核验概念逐条实测有数据 ${verifiedWithRows.length} 个，差 ${unverifiedWithRows}（含未核验概念的存量行）；按已核验概念分项覆盖为准并标出差异。`,
    });
  }
  const totalStored = summary.total_stored_rows;
  if (totalStored != null && totalStored !== verifiedRowsSum) {
    discrepancies.push({
      id: "total_stored_rows_includes_unverified",
      kind: "count_mismatch",
      data_stats_total_stored_rows: totalStored,
      verified_rows_sum: verifiedRowsSum,
      difference: totalStored - verifiedRowsSum,
      authoritative: "已核验概念逐条 data_stats({concept_id}) rows 之和",
      note: `data_stats({}) total_stored_rows=${totalStored}，而已核验概念逐条 rows 合计 ${verifiedRowsSum}，差 ${totalStored - verifiedRowsSum}（未核验概念的存量行）；以逐条实测合计为准并标出差异。`,
    });
  }

  // 6) data_stats({detail:true}) listing vs verified concepts.
  const detailIds = detail.concepts.map((c) => Number(c.concept_id)).filter(Number.isFinite);
  const detailIdSet = new Set(detailIds);
  const detailCoversVerified = verifiedWithRows.length === 0
    ? true
    : verifiedWithRows.every((c) => detailIdSet.has(Number(c.concept_id)));
  checks.push({
    id: "data_stats_detail_covers_verified",
    ok: detailCoversVerified,
    detail_count: detail.concepts.length,
    detail_concept_ids: detailIds,
    verified_with_rows: verifiedWithRows.length,
  });
  if (!detailCoversVerified) {
    const detailUnverified = detail.concepts.filter((d) => !verifiedIds.has(Number(d.concept_id))).map((d) => Number(d.concept_id));
    discrepancies.push({
      id: "data_stats_detail_only_unverified",
      kind: "shape_mismatch",
      detail_count: detail.concepts.length,
      detail_concept_ids: detailIds,
      detail_unverified_concept_ids: detailUnverified,
      sampled_at: detail.sampled_at,
      verified_with_rows: verifiedWithRows.length,
      authoritative: "data_stats({concept_id}) 逐条实测（按概念分项的 rows / latest_date / last_fetch）",
      note: `data_stats({detail:true}) 只返回 ${detail.concepts.length} 条（${detailUnverified.length} 条不属于已核验概念，sampled_at=${detail.sampled_at ?? "null"}），覆盖不到已核验概念中有数据的 ${verifiedWithRows.length} 条；覆盖计数按概念分项以 data_stats({concept_id}) 实测形状 rows / latest_date / last_fetch 为准并标出差异。`,
    });
  }

  // 7) Summary per_entity_type vs verified-with-rows per entity type.
  const summaryTypes = Object.keys(summary.per_entity_type ?? {});
  const allTypes = [...new Set([...summaryTypes, ...Object.keys(verifiedWithRowsByType), ...Object.keys(verifiedRowsByType)])].sort();
  const perTypeChecks = allTypes.map((type) => {
    const stats = summary.per_entity_type?.[type] ?? null;
    const verifiedWithData = verifiedWithRowsByType[type] ?? 0;
    const verifiedRows = verifiedRowsByType[type] ?? 0;
    const conceptsOk = stats == null ? null : stats.concepts === verifiedWithData;
    const rowsOk = stats == null ? null : stats.stored_rows === verifiedRows;
    return {
      entity_type: type,
      summary_concepts: stats?.concepts ?? null,
      verified_concepts_with_rows: verifiedWithData,
      summary_stored_rows: stats?.stored_rows ?? null,
      verified_rows: verifiedRows,
      concepts_ok: conceptsOk,
      rows_ok: rowsOk,
    };
  });
  const perTypeMismatches = perTypeChecks.filter((t) => t.concepts_ok === false || t.rows_ok === false);
  checks.push({
    id: "per_entity_type_matches_verified",
    ok: perTypeMismatches.length === 0,
    entity_types: perTypeChecks,
  });
  if (perTypeMismatches.length > 0) {
    discrepancies.push({
      id: "per_entity_type_includes_unverified",
      kind: "count_mismatch",
      mismatches: perTypeMismatches,
      authoritative: "已核验概念逐条 data_stats({concept_id}) 实测按 entity_type 汇总",
      note: `data_stats({}) per_entity_type 与已核验概念逐条实测在 ${perTypeMismatches.map((m) => m.entity_type).join(", ")} 上对不上（含未核验概念的存量行）；按已核验概念实测为准并标出差异。`,
    });
  }

  // 8) Annotation wording vs actual data_stats shape (2026-09-27 probe +
  //    2026-12-29 live re-measurement).
  discrepancies.push({
    id: "data_stats_annotation_vs_actual",
    kind: "annotation_vs_actual",
    annotation: "Gives concept and entity coverage counts, answering “how much data is there”.",
    measured_shape: {
      per_concept: "data_stats({concept_id}) -> {concepts:[{concept_id, code, rows, latest_date, last_fetch, sources, ...}], stores:[]}",
      summary: "data_stats({}) -> {total_concepts, covered_concepts, concepts_with_observations, total_stored_rows, gap_concepts, stale_concepts, per_entity_type:{<type>:{stored_rows, concepts}}, stores:[]}",
      detail: "data_stats({detail:true}) -> {concepts:[...], sampled_at, stores:[]}",
    },
    authoritative: "实测返回形状（按概念分项的 rows / latest_date / last_fetch；无按实体类型的实体计数）",
    note: "注解口径写「概念与实体的覆盖计数」，实测 data_stats({concept_id}) 按概念返回 rows / latest_date / last_fetch；无参 data_stats({}) 给总览与 per_entity_type（stored_rows/concepts 是概念存量行数，不是实体名录计数）；实体名录计数以 list_entities 实际返回行数印证，不把两种口径混成一套。",
  });

  // 9) Entity directory: authoritaive count is actual rows; total_count
  //    mismatch is flagged, never smoothed over.
  const directoryChecks = [];
  for (const section of directorySections) {
    const rowsCount = Number.isFinite(section?.rows_count)
      ? section.rows_count
      : Array.isArray(section?.rows)
        ? section.rows.length
        : 0;
    const total = section?.total_count ?? null;
    const matches = total == null ? null : total === rowsCount;
    directoryChecks.push({
      entity_type: section?.entity_type ?? null,
      total_count: total,
      rows_count: rowsCount,
      authoritative_count: rowsCount,
      ok: matches !== false && !section?.error,
      ...(section?.error ? { error: section.error } : {}),
    });
    if (matches === false || section?.error) {
      discrepancies.push({
        id: "entity_directory_count_mismatch",
        kind: "count_mismatch",
        entity_type: section?.entity_type ?? null,
        total_count: total,
        rows_count: rowsCount,
        authoritative_count: rowsCount,
        authoritative: "list_entities 实际返回的 rows 行数",
        note: section?.error
          ? `list_entities(${section?.entity_type}) 调用失败（${section.error}）；该类型名录计数按实际已取回 ${rowsCount} 行记，不补造。`
          : `list_entities(${section?.entity_type}) total_count=${total} 但实际返回 ${rowsCount} 行；以实际返回行数 ${rowsCount} 为准并标出差异，不各说一套。`,
      });
    }
  }
  checks.push({
    id: "entity_directory_rows_consistent",
    ok: directoryChecks.every((c) => c.ok),
    sections: directoryChecks,
  });

  const verifiedTypes = [...new Set(verified.map((c) => c.entity_type).filter(Boolean))].sort();
  const directoryTypes = new Set(directoryChecks.map((c) => c.entity_type));
  const missingDirectoryTypes = verifiedTypes.filter((t) => !directoryTypes.has(t));
  if (missingDirectoryTypes.length > 0) {
    discrepancies.push({
      id: "entity_directory_missing_entity_type",
      kind: "missing_section",
      missing_entity_types: missingDirectoryTypes,
      note: `已核验概念涉及的类型 ${missingDirectoryTypes.join(", ")} 没有对应的 list_entities 名录结果；不补造名录行。`,
    });
  }

  return {
    checks,
    discrepancies,
    computed: {
      verified_concepts: verified.length,
      verified_with_rows: verifiedWithRows.length,
      verified_rows_sum: verifiedRowsSum,
    },
  };
}

/** Render the visitor-facing text answer: concept list FIRST, then coverage counts. */
export function renderCoverageAnswer(view) {
  const lines = [];
  const count = view.concepts?.length ?? 0;
  const excluded = view.concept_list?.excluded ?? { unverified: 0, deprecated: 0 };
  lines.push("你们有哪些数据：");
  lines.push("");
  lines.push(
    `一、已核验概念清单（${count} 个，均为已核验且未废弃；list_concepts 实际返回 ${view.concept_list?.total_returned ?? count} 条，已排除未核验 ${excluded.unverified} 条、已废弃 ${excluded.deprecated} 条）：`,
  );
  for (const c of view.concepts ?? []) {
    const meta = [c.entity_type, c.frequency, c.unit].filter(Boolean).join(" / ");
    lines.push(`- [concept ${c.concept_id}] ${c.name}（${c.code}${meta ? ` / ${meta}` : ""}）— 已核验`);
  }
  lines.push("");
  const summary = view.coverage?.summary ?? {};
  const computed = view.corroboration?.computed ?? {};
  lines.push(
    `二、覆盖计数（按概念分项；data_stats({concept_id}) 实测形状 rows / latest_date / last_fetch）：`,
  );
  for (const c of view.coverage?.by_concept ?? []) {
    if (c.rows == null) {
      lines.push(`- [concept ${c.concept_id}] ${c.name ?? c.code ?? ""}：查询失败（${c.error ?? "unknown"}），不伪造计数`);
      continue;
    }
    lines.push(
      `- [concept ${c.concept_id}] ${c.name ?? c.code ?? ""}（${c.entity_type ?? "?"}）：rows=${c.rows}，latest_date=${c.latest_date ?? "null"}，last_fetch=${c.last_fetch ?? "null"}`,
    );
  }
  lines.push(
    `汇总（data_stats({}) 原样）：total_concepts=${summary.total_concepts ?? "null"}，concepts_with_observations=${summary.concepts_with_observations ?? "null"}，total_stored_rows=${summary.total_stored_rows ?? "null"}；已核验概念中 rows>0 的 ${computed.verified_with_rows ?? "?"} 个、合计 ${computed.verified_rows_sum ?? "?"} 行。`,
  );
  lines.push("");
  lines.push("三、实体名录（list_entities 实际返回行数，以此为准）：");
  for (const s of view.entity_directory ?? []) {
    lines.push(
      `- ${s.entity_type}：实际返回 ${s.rows_count} 行（total_count=${s.total_count ?? "null"}${s.total_matches_rows === false ? "，与 total_count 对不上，以实际返回为准" : ""}）${s.error ? `；调用失败：${s.error}` : ""}`,
    );
  }
  lines.push("");
  lines.push("四、口径差异（以实际返回为准并标出，不各说一套）：");
  for (const d of view.discrepancies ?? []) {
    lines.push(`- ${d.id}：${d.note}`);
  }
  return lines.join("\n");
}

/**
 * Pure view builder over the captured upstream returns.
 * Key order matters: `concepts` (concept list) is placed BEFORE `coverage`.
 */
export function buildCoverageView({
  rawConcepts = [],
  statsSummaryRaw = null,
  statsDetailRaw = null,
  statsByConcept = {},
  directorySections = [],
  capturedAt = null,
} = {}) {
  const conceptList = buildConceptList(rawConcepts);
  const statsSummary = extractStatsSummary(statsSummaryRaw ?? {});
  const statsDetail = extractStatsDetail(statsDetailRaw ?? {});
  const byConcept = conceptList.concepts.map((c) => {
    const extracted = extractPerConceptCoverage(statsByConcept?.[c.concept_id], c.concept_id);
    return {
      concept_id: c.concept_id,
      code: c.code ?? extracted.code,
      name: c.name,
      entity_type: c.entity_type,
      frequency: c.frequency,
      unit: c.unit,
      rows: extracted.rows,
      latest_date: extracted.latest_date,
      last_fetch: extracted.last_fetch,
      sources: extracted.sources,
      has_data: extracted.has_data,
      status: extracted.status,
      ...(extracted.error ? { error: extracted.error } : {}),
    };
  });
  const corroboration = corroborateCoverage({
    conceptList,
    statsSummary,
    statsDetail,
    byConcept,
    directorySections,
  });
  const view = {
    schema: COVERAGE_SCHEMA,
    status: "ok",
    upstream_called: true,
    captured_at: capturedAt,
    concepts: conceptList.concepts,
    concept_list: {
      source: "list_concepts",
      total_returned: conceptList.total_returned,
      verified_count: conceptList.verified_count,
      excluded: conceptList.excluded,
      order: "list_concepts_returned_order",
    },
    coverage: {
      source: "data_stats",
      per_concept_shape: {
        envelope_keys: ["concepts", "stores"],
        fields: [...PER_CONCEPT_COVERAGE_FIELDS],
      },
      summary: statsSummary,
      detail_listing: {
        sampled_at: statsDetail.sampled_at,
        count: statsDetail.count,
        concept_ids: statsDetail.concepts.map((c) => c.concept_id),
      },
      by_concept: byConcept,
    },
    entity_directory: directorySections.map((s) => {
      const rows = Array.isArray(s.rows) ? s.rows : [];
      const rowsCount = rows.length;
      const total = s.total_count ?? null;
      return {
        entity_type: s.entity_type ?? null,
        total_count: total,
        rows_count: rowsCount,
        authoritative_count: rowsCount,
        total_matches_rows: total == null ? null : total === rowsCount,
        truncated: s.truncated ?? null,
        notes: s.notes ?? null,
        rows,
        ...(s.error ? { error: s.error } : {}),
      };
    }),
    corroboration,
    discrepancies: corroboration.discrepancies,
  };
  view.answer = renderCoverageAnswer(view);
  return view;
}

/**
 * Probe the read-only market-public tools needed for the data coverage view:
 * `list_concepts`, `data_stats({})`, `data_stats({detail:true})`,
 * `data_stats({concept_id})` for each verified concept, and `list_entities`
 * for each entity type the verified concepts belong to.
 * Returns `{ raw, view, calls }` so a receipt can record the actual returns.
 */
export async function probeMarketDataCoverage(client, { now = () => new Date(), directoryPageSize, directoryMaxRows } = {}) {
  if (!client || typeof client.callTool !== "function") {
    throw new CoverageUpstreamError("CLIENT_REQUIRED", "probeMarketDataCoverage requires an MCP client");
  }
  const calls = [];
  const callTool = async (tool, args) => {
    calls.push({ tool, args });
    return client.callTool(tool, args);
  };
  const rawClient = { callTool };

  let rawConcepts;
  try {
    rawConcepts = await fetchConceptCatalog(rawClient);
  } catch (err) {
    throw new CoverageUpstreamError(
      err?.code ?? "UPSTREAM_ERROR",
      `market-public list_concepts failed: ${String(err?.message || err).slice(0, 300)}`,
      err?.status ?? null,
    );
  }
  const conceptList = buildConceptList(rawConcepts);
  let statsSummaryRaw;
  try {
    statsSummaryRaw = await callTool("data_stats", {});
  } catch (err) {
    throw new CoverageUpstreamError(
      err?.code ?? "UPSTREAM_ERROR",
      `market-public data_stats summary failed: ${String(err?.message || err).slice(0, 300)}`,
      err?.status ?? null,
    );
  }
  let statsDetailRaw = null;
  try {
    statsDetailRaw = await callTool("data_stats", { detail: true });
  } catch (err) {
    statsDetailRaw = { error: String(err?.message || err).slice(0, 300) };
  }
  const statsByConcept = {};
  for (const c of conceptList.concepts) {
    try {
      statsByConcept[c.concept_id] = await callTool("data_stats", { concept_id: c.concept_id });
    } catch (err) {
      statsByConcept[c.concept_id] = { error: String(err?.message || err).slice(0, 300) };
    }
  }
  const entityTypes = [...new Set(conceptList.concepts.map((c) => c.entity_type).filter(Boolean))];
  const directorySections = await fetchDirectorySections(rawClient, entityTypes, {
    ...(directoryPageSize ? { pageSize: directoryPageSize } : {}),
    ...(directoryMaxRows ? { maxRows: directoryMaxRows } : {}),
  });
  const at = typeof now === "function" ? now() : now;
  const capturedAt = at instanceof Date ? at.toISOString() : new Date(at).toISOString();
  const view = buildCoverageView({
    rawConcepts,
    statsSummaryRaw,
    statsDetailRaw: statsDetailRaw && !statsDetailRaw.error ? statsDetailRaw : {},
    statsByConcept,
    directorySections,
    capturedAt,
  });
  return {
    raw: {
      list_concepts: rawConcepts,
      data_stats_summary: statsSummaryRaw,
      data_stats_detail: statsDetailRaw,
      data_stats_by_concept: statsByConcept,
      list_entities_sections: directorySections,
    },
    view,
    calls,
  };
}

/** Browse "你们有哪些数据": concept list first, then per-concept coverage counts. */
export async function browseMarketDataCoverage({ client, now } = {}) {
  const { view } = await probeMarketDataCoverage(client, { now });
  return view;
}

export { DEFAULT_MARKET_PUBLIC_URL, createMarketPublicClient };
