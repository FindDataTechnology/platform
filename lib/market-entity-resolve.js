// Name → entity resolution for the marketing public face
// (us-mkt-name-to-entity: "把访客说的名字解析成实体（不必先知道实体代码）").
//
// Two visitor paths, kept honest about what the live `market-public` MCP face
// actually does (measured 2026-12-29, see
// openspec/changes/marketing-name-to-entity/receipts/2026-12-29-market-entity-resolve.json):
//
//   1. Directory name resolution (`resolveEntityName`): the visitor only gives
//      a name ("茅台"/"深圳") and no code. We match that name against the
//      `list_entities` directory rows by code / name_zh / name_en / anchor
//      identifiers (exact first, then substring). Every hit carries its
//      resolution basis. A single hit resolves to an entity with code,
//      name_en, name_zh and entity_type; two or more hits return candidates
//      and ask the visitor to choose — never guess one as the only answer.
//
//   2. Natural-language fuzzy find (`semanticSearchEntities`): calls the
//      public face's only fuzzy-find entry `semantic_search_entities` with a
//      phrase like "卖白酒的上市公司". Each returned candidate gets a match
//      reason. Zero hits answer explicitly "没有匹配实体" — no fabricated
//      entity rows, no near-entity substitution.
//
// The live `resolve_entity` tool is (in reality) an entity <-> per-source
// identifier mapper (`entity_type/entity_id/source` or `source/identifier`),
// NOT a name resolver — its schema has no `name` field and rejects a
// name-only call. The annotation describes it as the name→entity entry; that
// drift is recorded in the receipt (`discrepancies`) rather than hidden.
// `resolveMarketEntity` therefore does name resolution over the directory
// first and falls back to `semantic_search_entities`; `resolve_entity` is
// still exercised as the anchor-identifier resolution path.

export const RESOLVE_SCHEMA = "market.entity-resolve/v1";
export const SEARCH_SCHEMA = "market.entity-search/v1";
export const RECEIPT_SCHEMA = "market.entity-resolve-receipt/v1";
export const RESOLVE_ANALYSIS_SCHEMA = "market.entity-resolve-analysis/v1";

export const ENTITY_RESOLVE_TOOLS = Object.freeze(["resolve_entity", "semantic_search_entities"]);

const DEFAULT_ENTITY_TYPES = Object.freeze([
  "bond",
  "city",
  "company",
  "country",
  "crypto",
  "currency_pair",
  "etf",
  "fund",
  "future",
  "index",
  "province",
  "region",
  "stock",
]);

const asString = (v) => (v == null ? null : String(v));

/** NFKC + trim + collapse whitespace + lowercase; used for all comparisons. */
export function normalizeEntityText(value) {
  return String(value ?? "")
    .normalize("NFKC")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

/** Keep only measured fields, never invent a missing name. */
export function normalizeEntityRow(row = {}) {
  const anchors = Array.isArray(row?.anchors)
    ? row.anchors
        .filter((a) => a && a.source != null && a.identifier != null)
        .map((a) => ({ source: String(a.source), identifier: String(a.identifier) }))
    : [];
  return {
    id: row?.id ?? null,
    entity_type: asString(row?.entity_type),
    code: asString(row?.code),
    name_en: asString(row?.name_en),
    name_zh: asString(row?.name_zh),
    anchors,
  };
}

function looksLikeCodeName(name, code) {
  const n = normalizeEntityText(name);
  return !n || (code != null && n === normalizeEntityText(code));
}

/**
 * Match one query against one entity row. Returns the highest-priority basis
 * or null. Exact tier (0) beats substring tier (1); callers only use tier 1
 * when no exact hit exists anywhere in the directory.
 */
export function matchEntityRow(query, row) {
  const q = normalizeEntityText(query);
  if (!q) return null;
  const e = normalizeEntityRow(row);
  const code = normalizeEntityText(e.code);
  if (code && code === q) {
    return {
      basis: { kind: "code_exact", field: "code", value: e.code, reason: `code 精确匹配「${e.code}」` },
      tier: 0,
    };
  }
  if (e.name_zh && !looksLikeCodeName(e.name_zh, e.code) && normalizeEntityText(e.name_zh) === q) {
    return {
      basis: { kind: "name_zh_exact", field: "name_zh", value: e.name_zh, reason: `name_zh 精确匹配「${e.name_zh}」` },
      tier: 0,
    };
  }
  if (e.name_en && normalizeEntityText(e.name_en) === q) {
    return {
      basis: { kind: "name_en_exact", field: "name_en", value: e.name_en, reason: `name_en 精确匹配「${e.name_en}」` },
      tier: 0,
    };
  }
  for (const anchor of e.anchors) {
    if (normalizeEntityText(anchor.identifier) === q) {
      return {
        basis: {
          kind: "anchor_exact",
          field: `anchors.${anchor.source}`,
          value: anchor.identifier,
          reason: `外部标识 ${anchor.source}=${anchor.identifier} 精确匹配`,
        },
        tier: 0,
      };
    }
  }
  if (q.length < 2) return null;
  if (e.name_zh && !looksLikeCodeName(e.name_zh, e.code) && normalizeEntityText(e.name_zh).includes(q)) {
    return {
      basis: {
        kind: "name_zh_contains",
        field: "name_zh",
        value: e.name_zh,
        query: String(query).trim(),
        reason: `name_zh「${e.name_zh}」包含「${String(query).trim()}」`,
      },
      tier: 1,
    };
  }
  if (e.name_en && normalizeEntityText(e.name_en).includes(q)) {
    return {
      basis: {
        kind: "name_en_contains",
        field: "name_en",
        value: e.name_en,
        query: String(query).trim(),
        reason: `name_en「${e.name_en}」包含「${String(query).trim()}」`,
      },
      tier: 1,
    };
  }
  return null;
}

function candidateOf(entity, basis) {
  return {
    id: entity.id,
    entity_type: entity.entity_type,
    code: entity.code,
    name_en: entity.name_en,
    name_zh: entity.name_zh,
    anchors: entity.anchors,
    basis: basis.basis ?? basis,
    match_reason: (basis.basis ?? basis).reason,
  };
}

function renderResolvedAnswer(query, entity, basis) {
  const name = entity.name_zh && entity.name_zh !== entity.code ? entity.name_zh : entity.name_en || entity.code;
  const en = entity.name_en && entity.name_en !== name ? ` / ${entity.name_en}` : "";
  return `已解析「${String(query).trim()}」→ ${entity.entity_type} ${entity.code}（${name}${en}）；解析依据：${basis.reason}`;
}

function renderAmbiguousAnswer(query, candidates) {
  const lines = [`「${String(query).trim()}」匹配到 ${candidates.length} 个候选实体，请选择（不猜一个当唯一答案）：`];
  for (const c of candidates) {
    const name = c.name_zh && c.name_zh !== c.code ? c.name_zh : c.name_en || c.code;
    const en = c.name_en && c.name_en !== name ? ` / ${c.name_en}` : "";
    lines.push(`- ${c.entity_type} ${c.code}（${name}${en}）· 依据：${c.match_reason}`);
  }
  return lines.join("\n");
}

function notFoundAnswer(query, extra = "") {
  return `没有匹配实体：没有找到与「${String(query).trim()}」匹配的实体，不编造实体行、也不拿相近实体顶替。${extra}`;
}

/**
 * Resolve a visitor-given name against an entity directory (rows from
 * `list_entities`). Pure and deterministic.
 *
 * Status:
 *   - "resolved": exactly one candidate; `entity` carries id / entity_type /
 *     code / name_en / name_zh and `basis` states why it matched.
 *   - "ambiguous": two or more candidates; `entity` is null, `candidates`
 *     lists each with its basis, `needs_user_choice` is true.
 *   - "not_found": no candidate; `candidates` is empty, answer states
 *     "没有匹配实体".
 *   - "invalid_query": empty query.
 */
export function resolveEntityName(query, { entities = [], entityType = null } = {}) {
  const rawQuery = String(query ?? "").trim();
  if (!rawQuery) {
    return {
      schema: RESOLVE_SCHEMA,
      query: rawQuery,
      status: "invalid_query",
      entity: null,
      basis: null,
      candidates: [],
      needs_user_choice: false,
      answer: "缺少实体名称，无法解析。",
    };
  }
  const rows = (Array.isArray(entities) ? entities : [])
    .map(normalizeEntityRow)
    .filter((e) => (entityType ? e.entity_type === String(entityType) : true));

  const exact = [];
  const partial = [];
  for (const row of rows) {
    const m = matchEntityRow(rawQuery, row);
    if (!m) continue;
    const entry = { entity: row, basis: m.basis, tier: m.tier };
    (m.tier === 0 ? exact : partial).push(entry);
  }
  const hits = exact.length > 0 ? exact : partial;

  if (hits.length === 0) {
    return {
      schema: RESOLVE_SCHEMA,
      query: rawQuery,
      status: "not_found",
      entity: null,
      basis: null,
      candidates: [],
      needs_user_choice: false,
      searched_entities: rows.length,
      answer: notFoundAnswer(rawQuery),
    };
  }
  if (hits.length === 1) {
    const only = hits[0];
    const entity = {
      id: only.entity.id,
      entity_type: only.entity.entity_type,
      code: only.entity.code,
      name_en: only.entity.name_en,
      name_zh: only.entity.name_zh,
      anchors: only.entity.anchors,
    };
    return {
      schema: RESOLVE_SCHEMA,
      query: rawQuery,
      status: "resolved",
      entity,
      basis: only.basis,
      candidates: [],
      needs_user_choice: false,
      searched_entities: rows.length,
      answer: renderResolvedAnswer(rawQuery, entity, only.basis),
    };
  }
  const candidates = hits
    .map((h) => candidateOf(h.entity, h.basis))
    .sort((a, b) =>
      `${a.entity_type}:${a.code}`.localeCompare(`${b.entity_type}:${b.code}`),
    );
  return {
    schema: RESOLVE_SCHEMA,
    query: rawQuery,
    status: "ambiguous",
    entity: null,
    basis: null,
    candidates,
    needs_user_choice: true,
    searched_entities: rows.length,
    answer: renderAmbiguousAnswer(rawQuery, candidates),
  };
}

/** Flatten `list_entities` rows out of a captured receipt. */
export function buildEntityDirectoryFromReceipt(receipt = {}) {
  const entities = [];
  const by_type = {};
  const dirs = Array.isArray(receipt?.list_entities) ? receipt.list_entities : [];
  for (const dir of dirs) {
    const type = String(dir?.entity_type ?? "").trim();
    const rows = Array.isArray(dir?.rows) ? dir.rows.map(normalizeEntityRow) : [];
    if (type) by_type[type] = rows;
    entities.push(...rows);
  }
  return { entities, by_type };
}

// ── Live MCP helpers ────────────────────────────────────────────────────────

async function listEntityType(client, entityType, { pageSize = 100, maxRows = 500 } = {}) {
  const rows = [];
  let totalCount = null;
  let offset = 0;
  let pages = 0;
  while (offset < maxRows) {
    const page = await client.callTool("list_entities", { entity_type: entityType, limit: pageSize, offset });
    pages += 1;
    const pageRows = Array.isArray(page?.rows) ? page.rows : [];
    if (totalCount == null) totalCount = Number.isFinite(Number(page?.total_count)) ? Number(page.total_count) : null;
    rows.push(...pageRows.map(normalizeEntityRow));
    if (pageRows.length === 0) break;
    offset += pageRows.length;
    if (pageRows.length < pageSize || (totalCount != null && offset >= totalCount)) break;
  }
  return {
    entity_type: entityType,
    total_count: totalCount ?? rows.length,
    rows_count: rows.length,
    pages,
    rows,
  };
}

/**
 * Read the public entity directory through `list_entities` and flatten it for
 * name resolution. One failing entity type is kept in `errors`; if every
 * queried type fails (e.g. 401) the first error is thrown so callers can
 * answer with an honest failure instead of "没有匹配实体".
 */
export async function fetchEntityDirectory(client, { entityTypes = DEFAULT_ENTITY_TYPES, pageSize = 100, maxRows = 500 } = {}) {
  if (!client) throw new Error("fetchEntityDirectory requires an MCP client");
  const types = [...new Set((Array.isArray(entityTypes) ? entityTypes : DEFAULT_ENTITY_TYPES).map(String))];
  const dirs = [];
  const errors = [];
  for (const type of types) {
    try {
      dirs.push(await listEntityType(client, type, { pageSize, maxRows }));
    } catch (err) {
      errors.push({
        entity_type: type,
        error: String(err?.message || err).slice(0, 200),
        ...(err?.code ? { code: String(err.code) } : {}),
      });
    }
  }
  if (dirs.length === 0 && errors.length > 0) {
    const err = new Error(`list_entities failed for all ${types.length} entity types: ${errors[0].error}`);
    err.code = errors.find((e) => e.code)?.code ?? "ENTITY_DIRECTORY_UNAVAILABLE";
    throw err;
  }
  const entities = dirs.flatMap((d) => d.rows);
  return {
    entities,
    by_type: Object.fromEntries(dirs.map((d) => [d.entity_type, d.rows])),
    directories: dirs,
    errors,
    queried_types: types,
  };
}

function normalizeSemanticRows(raw) {
  if (Array.isArray(raw)) return raw;
  if (Array.isArray(raw?.results)) return raw.results;
  if (Array.isArray(raw?.rows)) return raw.rows;
  return [];
}

function semanticMatchReason(row, entity, query, rank) {
  for (const field of ["match_reason", "reason", "explanation"]) {
    if (typeof row?.[field] === "string" && row[field].trim()) return row[field].trim();
  }
  const score = row?.score ?? row?.similarity ?? row?.distance ?? null;
  const scoreText = score == null ? "" : `，score=${score}`;
  const q = normalizeEntityText(query);
  const hits = [];
  if (entity.name_zh && normalizeEntityText(entity.name_zh).includes(q)) hits.push(`name_zh「${entity.name_zh}」含查询词`);
  if (entity.name_en && normalizeEntityText(entity.name_en).includes(q)) hits.push(`name_en「${entity.name_en}」含查询词`);
  if (entity.code && normalizeEntityText(entity.code) === q) hits.push(`code 命中「${entity.code}」`);
  if (hits.length > 0) return `语义检索候选（${hits.join("；")}${scoreText}）`;
  return `语义向量检索命中（上游按相似度排序第 ${rank} 条${scoreText}）`;
}

/**
 * Call the public face's only fuzzy-find entry `semantic_search_entities`.
 * Each returned candidate carries `match_reason`. Zero hits answer explicitly
 * "没有匹配实体" with an empty candidate list — no fabricated rows, no
 * near-entity substitution.
 */
export async function semanticSearchEntities({ client, query, entityType = null, limit = 10 } = {}) {
  const rawQuery = String(query ?? "").trim();
  if (!rawQuery) {
    const err = new Error("query is required");
    err.code = "QUERY_REQUIRED";
    throw err;
  }
  if (!client) {
    const err = new Error("semanticSearchEntities requires an MCP client");
    err.code = "CLIENT_REQUIRED";
    throw err;
  }
  const args = { query: rawQuery, limit };
  if (entityType) args.entity_type = String(entityType);
  const raw = await client.callTool("semantic_search_entities", args);
  const rows = normalizeSemanticRows(raw);
  const upstreamCount = raw && typeof raw === "object" && raw.count != null ? Number(raw.count) : rows.length;
  const candidates = rows.map((row, index) => {
    const entity = normalizeEntityRow(row);
    const reason = semanticMatchReason(row ?? {}, entity, rawQuery, index + 1);
    return {
      id: entity.id,
      entity_type: entity.entity_type,
      code: entity.code,
      name_en: entity.name_en,
      name_zh: entity.name_zh,
      anchors: entity.anchors,
      match_reason: reason,
      basis: {
        kind: "semantic_search",
        field: "semantic_search_entities",
        query: rawQuery,
        score: row?.score ?? row?.similarity ?? null,
        reason,
      },
    };
  });
  if (candidates.length === 0) {
    return {
      schema: SEARCH_SCHEMA,
      query: rawQuery,
      status: "not_found",
      candidates: [],
      upstream_count: Number.isFinite(upstreamCount) ? upstreamCount : 0,
      answer: notFoundAnswer(rawQuery, "（semantic_search_entities 返回 0 条）"),
    };
  }
  const lines = [`「${rawQuery}」返回 ${candidates.length} 个候选实体：`];
  for (const c of candidates) {
    const name = c.name_zh && c.name_zh !== c.code ? c.name_zh : c.name_en || c.code;
    const en = c.name_en && c.name_en !== name ? ` / ${c.name_en}` : "";
    lines.push(`- ${c.entity_type} ${c.code}（${name}${en}）· 命中理由：${c.match_reason}`);
  }
  return {
    schema: SEARCH_SCHEMA,
    query: rawQuery,
    status: "candidates",
    candidates,
    upstream_count: Number.isFinite(upstreamCount) ? upstreamCount : candidates.length,
    answer: lines.join("\n"),
  };
}

/**
 * Visitor-facing name resolution: match the directory first (exact/partial
 * name, code or anchor); when the name has no directory hit, fall back to the
 * public face's fuzzy find `semantic_search_entities`. Ambiguous directory
 * hits return candidates for the visitor to choose — never a guessed single
 * answer; zero hits on both paths returns "没有匹配实体".
 */
export async function resolveMarketEntity({
  name,
  client = null,
  directory = null,
  entityType = null,
  limit = 10,
  allowSemantic = true,
} = {}) {
  const rawName = String(name ?? "").trim();
  if (!rawName) {
    return {
      schema: RESOLVE_SCHEMA,
      query: rawName,
      status: "invalid_query",
      method: null,
      entity: null,
      basis: null,
      candidates: [],
      needs_user_choice: false,
      semantic_checked: false,
      answer: "缺少实体名称，无法解析。",
    };
  }
  let entities;
  if (Array.isArray(directory)) entities = directory;
  else if (Array.isArray(directory?.entities)) entities = directory.entities;
  else if (client) {
    const fetched = await fetchEntityDirectory(client, entityType ? { entityTypes: [entityType] } : {});
    entities = fetched.entities;
  } else entities = [];

  const local = resolveEntityName(rawName, { entities, entityType });
  if (local.status === "resolved" || local.status === "ambiguous") {
    return { ...local, method: "directory_name_match", semantic_checked: false };
  }
  if (!allowSemantic || !client) {
    return { ...local, method: "directory_name_match", semantic_checked: false };
  }
  const semantic = await semanticSearchEntities({ client, query: rawName, entityType, limit });
  if (semantic.status === "not_found") {
    return {
      schema: RESOLVE_SCHEMA,
      query: rawName,
      status: "not_found",
      method: "semantic_search",
      entity: null,
      basis: null,
      candidates: [],
      needs_user_choice: false,
      semantic_checked: true,
      directory_matches: 0,
      answer: notFoundAnswer(rawName, "（名录与语义检索均无命中）"),
    };
  }
  return {
    schema: RESOLVE_SCHEMA,
    query: rawName,
    status: "candidates",
    method: "semantic_search",
    entity: null,
    basis: null,
    candidates: semantic.candidates,
    needs_user_choice: true,
    semantic_checked: true,
    directory_matches: 0,
    answer: semantic.answer,
  };
}

// ── Receipt analysis (honest drift, no hidden contradictions) ───────────────

/**
 * Summarize a captured receipt: what the live tools actually accept / return
 * versus what the annotation claims, and what the live directory resolves for
 * the story's sample names. Pure; used by the probe and story checks.
 */
export function analyzeEntityResolveReceipt(receipt = {}) {
  const tools = receipt?.tools && typeof receipt.tools === "object" ? receipt.tools : {};
  const resolveTool = tools.resolve_entity ?? {};
  const semanticTool = tools.semantic_search_entities ?? {};
  const resolveProps = Object.keys(resolveTool.input_schema?.properties ?? resolveTool.inputSchema?.properties ?? {});
  const semanticProps = Object.keys(semanticTool.input_schema?.properties ?? semanticTool.inputSchema?.properties ?? {});
  const toolNames = Array.isArray(receipt?.tool_names) ? receipt.tool_names.map(String) : [];
  const registered = ENTITY_RESOLVE_TOOLS.every((t) => toolNames.includes(t));

  const resolveNameProbes = (Array.isArray(receipt?.resolve_entity_probes) ? receipt.resolve_entity_probes : []).filter(
    (p) => p?.args && Object.hasOwn(p.args, "name"),
  );
  const resolveRejectsName =
    resolveNameProbes.length > 0 && resolveNameProbes.every((p) => p.ok === false && /unexpected|name|validation/i.test(String(p.error ?? "")));

  const semanticProbes = Array.isArray(receipt?.semantic_search_probes) ? receipt.semantic_search_probes : [];
  const semanticZeroProbes = semanticProbes.filter((p) => p?.ok === true && Number(p?.result?.count ?? 0) === 0 && (p?.result?.results ?? []).length === 0);

  const directory = buildEntityDirectoryFromReceipt(receipt);
  const sampleResolutions = {};
  for (const sample of ["茅台", "深圳"]) {
    sampleResolutions[sample] = resolveEntityName(sample, { entities: directory.entities });
  }

  const discrepancies = [];
  if (registered && resolveProps.length > 0 && !resolveProps.includes("name")) {
    discrepancies.push({
      id: "resolve_entity_annotation_name_drift",
      severity: "annotation-drift",
      field: "resolve_entity",
      annotation: "把访客说的名字（「茅台」「深圳」）解析成实体，是后续读数的必要入口（market-annotations.json:17980-18005）",
      actual: `实测 inputSchema 参数仅 ${resolveProps.join("/")}，无 name/query 字段；只给 name 调用被拒绝：${resolveNameProbes.find((p) => p.ok === false)?.error?.split("\n")[0] ?? "无探针"}`,
      resolution:
        "以实测为准：resolve_entity 实际是实体↔外部标识（anchors）映射（entity_type/entity_id/source 或 source/identifier）。名字→实体由本仓 resolveEntityName 对 list_entities 名录做 code/name_zh/name_en/anchor 匹配，再由 semantic_search_entities 兜底模糊查找。",
    });
  }
  if (registered && resolveNameProbes.some((p) => p.ok === true)) {
    discrepancies.push({
      id: "resolve_entity_accepts_name",
      severity: "note",
      field: "resolve_entity",
      actual: "实测 resolve_entity 接受 name 参数并返回实体",
      resolution: "若上游新增名字解析，以实测返回为准。",
    });
  }
  if (semanticProbes.length > 0 && semanticZeroProbes.length === semanticProbes.length) {
    discrepancies.push({
      id: "semantic_search_live_zero_hits",
      severity: "gap",
      field: "semantic_search_entities",
      actual: `实测 ${semanticProbes.length} 个查询（含「卖白酒的上市公司」「茅台」「深圳」）全部返回 count=0、results=[]（向量检索面当前无命中）`,
      resolution:
        "以实测为准：语义检索零命中时明确回答「没有匹配实体」，不编造实体行、不拿相近实体顶替；候选说明（match_reason）路径由回执结构 + 单测覆盖。",
    });
  }
  for (const [sample, res] of Object.entries(sampleResolutions)) {
    if (res.status === "not_found") {
      discrepancies.push({
        id: `sample_name_absent_${sample === "茅台" ? "moutai" : sample === "深圳" ? "shenzhen" : "other"}`,
        severity: "gap",
        field: "list_entities",
        actual: `当前公开名录（${directory.entities.length} 个实体）里没有与「${sample}」匹配的实体（stock 行 name_zh 为代码、无中文名；city total_count=0），解析结果如实为 not_found`,
        resolution: "不伪造实体：返回「没有匹配实体」并说明名录覆盖；待公开名录补齐名称/城市实体后同一解析器可直接命中。",
      });
    }
  }

  return {
    schema: RESOLVE_ANALYSIS_SCHEMA,
    captured_at: receipt?.captured_at ?? null,
    tools: {
      registered,
      resolve_entity: {
        props: resolveProps,
        accepts_name: resolveProps.includes("name") || resolveProps.includes("query"),
        description: resolveTool.description ?? null,
      },
      semantic_search_entities: {
        props: semanticProps,
        query_param: semanticProps.includes("query"),
        description: semanticTool.description ?? null,
      },
    },
    probes: {
      resolve_name_rejected: resolveRejectsName,
      semantic_total: semanticProbes.length,
      semantic_zero_hits: semanticZeroProbes.length,
    },
    directory: {
      entity_count: directory.entities.length,
      types_with_entities: Object.entries(directory.by_type)
        .filter(([, rows]) => rows.length > 0)
        .map(([type, rows]) => `${type}:${rows.length}`)
        .sort(),
    },
    sample_resolutions: Object.fromEntries(
      Object.entries(sampleResolutions).map(([k, r]) => [k, { status: r.status, entity: r.entity, answer: r.answer }]),
    ),
    discrepancies,
  };
}