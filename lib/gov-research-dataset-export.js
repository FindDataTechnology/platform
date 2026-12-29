// ── 研究结论数据包导出（product-blueprints/gov-politics.yaml us-gov-export-dataset）──
//
// 把一次研究引用的信息流条目（fd-info）与政体指标值（fd-zhengxin-reference
// regime_timeseries，V-Dem v2x_* 国家×年）整批导出为带出处的数据包：
//
//   1. 逐条含出处三件套：来源（source）+ 条目 id（item_id）+ 取数时间（fetched_at）；
//      条目数与被引用数一致（total === referenced_count === citations.length），
//      任何一条缺出处就报 PROVENANCE_INCOMPLETE，不导出无出处的条目凑数；
//   2. 某条引用此刻已不可取时不静默剔除：该条标注「取数时有效，现不可达」（可附原因），
//      并原样保留取数时的快照（snapshot），其余条目照常导出；
//   3. 可达性由注入的 checkReference 判定（同步 / 异步 / 抛错均可）；缺省以出处三件套
//      齐全且上游未标不可达为基线（本仓不在导出时联网，探针注入判据模拟「此刻不可取」）；
//   4. 渲染格式：json（数据包本体）/ markdown（随结论交付的出处清单）。

export const SCHEMA = "gov-research-dataset/1";

export const REACHABLE_LABEL = "现可取";
export const UNREACHABLE_LABEL = "取数时有效，现不可达";

export const SUPPORTED_FORMATS = Object.freeze(["json", "markdown"]);
export const KINDS = Object.freeze(["stream_entry", "regime_indicator"]);

export class ResearchDatasetExportError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "ResearchDatasetExportError";
    this.code = code;
    Object.assign(this, extra);
  }
}

const isBlank = (value) => value === undefined || value === null || String(value).trim() === "";
const firstNonBlank = (...values) => values.find((value) => !isBlank(value));
const asText = (value) => (isBlank(value) ? null : String(value).trim());

const STREAM_ALIASES = new Set(["stream_entry", "stream-entry", "stream", "entry", "item", "info_stream", "info-stream"]);
const INDICATOR_ALIASES = new Set([
  "regime_indicator",
  "regime-indicator",
  "indicator",
  "regime",
  "regime_timeseries",
  "regime-timeseries",
]);

const cloneSnapshot = (value) => JSON.parse(JSON.stringify(value));

/**
 * 把一条引用的 kind 归一为 stream_entry | regime_indicator。
 * 缺省按快照形状推断：带 indicator（或 v2x_indicator）+ year 的视为政体指标，否则视为信息流条目。
 * 不认识的 kind 返回 null（调用方拒绝导出，不猜）。
 */
export function normalizeCitationKind(citation) {
  const raw = asText(citation?.kind ?? citation?.type)?.toLowerCase();
  if (raw) {
    if (STREAM_ALIASES.has(raw)) return "stream_entry";
    if (INDICATOR_ALIASES.has(raw)) return "regime_indicator";
    return null;
  }
  const snapshot = citation?.snapshot && typeof citation.snapshot === "object" ? citation.snapshot : {};
  const hasIndicator = !isBlank(snapshot.indicator ?? snapshot.v2x_indicator ?? snapshot.metric);
  const hasYear = !isBlank(snapshot.year ?? snapshot.survey_year);
  return hasIndicator && hasYear ? "regime_indicator" : "stream_entry";
}

/**
 * 取一条引用的出处三件套（来源 / 条目 id / 取数时间）。
 * 信息流条目没有现成 item_id 时不会编造；政体指标缺 item_id 时按「指标:国家:年」拼出确定性 id
 * （与 regime_timeseries 的行主键同形），因为指标行本身没有独立条目号。
 */
export function pickCitationProvenance(citation) {
  const p = citation?.provenance && typeof citation.provenance === "object" ? citation.provenance : {};
  const snapshot = citation?.snapshot && typeof citation.snapshot === "object" ? citation.snapshot : {};
  let itemId = asText(
    firstNonBlank(
      p.item_id,
      p.itemId,
      p.stable_id,
      p.stableId,
      citation?.item_id,
      citation?.itemId,
      citation?.stable_id,
      citation?.stableId,
      citation?.doc_id,
      citation?.docId,
    ),
  );
  if (!itemId) {
    const indicator = asText(firstNonBlank(p.indicator, citation?.indicator, snapshot.indicator, snapshot.v2x_indicator));
    const country = asText(
      firstNonBlank(p.country, citation?.country, snapshot.country, snapshot.country_text_id, snapshot.countryTextId),
    );
    const year = asText(firstNonBlank(p.year, citation?.year, snapshot.year, snapshot.survey_year));
    if (indicator && country && year) itemId = `${indicator}:${country}:${year}`;
  }
  return {
    source: asText(
      firstNonBlank(p.source, p.authority, citation?.source, citation?.authority),
    ),
    item_id: itemId,
    fetched_at: asText(
      firstNonBlank(
        p.fetched_at,
        p.fetchedAt,
        p.retrieved_at,
        p.retrievedAt,
        p.as_of,
        p.asOf,
        citation?.fetched_at,
        citation?.fetchedAt,
        citation?.retrieved_at,
        citation?.retrievedAt,
        citation?.as_of,
      ),
    ),
  };
}

function isEmptySnapshot(snapshot) {
  if (snapshot === null || snapshot === undefined) return true;
  if (typeof snapshot === "string") return snapshot.trim() === "";
  if (Array.isArray(snapshot)) return snapshot.length === 0;
  if (typeof snapshot === "object") return Object.keys(snapshot).length === 0;
  return false;
}

function pickSnapshot(citation, index) {
  const snapshot = citation?.snapshot;
  if (isEmptySnapshot(snapshot)) {
    throw new ResearchDatasetExportError(
      "SNAPSHOT_MISSING",
      `第 ${index} 条引用缺取数时快照（snapshot）；不可达时无从保留快照，拒绝导出`,
      { index },
    );
  }
  return snapshot;
}

/** 缺省可达性判据：上游未把该条标为不可达，且出处三件套齐全。 */
export function defaultCheckReference(citation, { provenance = pickCitationProvenance(citation) } = {}) {
  const knownStatus =
    citation?.source_status && typeof citation.source_status === "object" ? citation.source_status : null;
  if (knownStatus?.reachable === false) {
    return {
      reachable: false,
      reason: asText(firstNonBlank(knownStatus.reason, knownStatus.label)) ?? "上游标记为不可达",
    };
  }
  if (citation?.reachable === false || citation?.unreachable === true) {
    return {
      reachable: false,
      reason: asText(firstNonBlank(citation?.unreachable_reason, citation?.reason)) ?? "上游标记为不可达",
    };
  }
  const missing = ["source", "item_id", "fetched_at"].filter((key) => isBlank(provenance[key]));
  if (missing.length) {
    return { reachable: false, reason: `缺少出处字段 ${missing.join("/")}` };
  }
  return { reachable: true, reason: "" };
}

function normalizeCheckResult(out) {
  if (out === false) return { reachable: false, reason: "" };
  if (out === true || out === undefined || out === null) return { reachable: true, reason: "" };
  if (typeof out === "string") {
    return isBlank(out) ? { reachable: true, reason: "" } : { reachable: false, reason: out.trim() };
  }
  if (typeof out === "object") {
    const reachable = out.reachable !== false;
    return {
      reachable,
      reason: reachable ? "" : (asText(firstNonBlank(out.reason, out.message, out.error)) ?? ""),
    };
  }
  return { reachable: true, reason: "" };
}

async function resolveReachability(citation, context, checkReference) {
  const checker = typeof checkReference === "function" ? checkReference : defaultCheckReference;
  try {
    const out = await checker(citation, context);
    return normalizeCheckResult(out);
  } catch (err) {
    // 可达性校验本身失败也算「此刻不可取」——该条保留并标注，不静默剔除。
    return { reachable: false, reason: `可达性校验失败：${err?.message ?? String(err)}` };
  }
}

function readResearch(research) {
  if (Array.isArray(research)) return { envelope: {}, citations: research };
  if (!research || typeof research !== "object") {
    throw new ResearchDatasetExportError("INVALID_RESEARCH", "研究对象必须是 { citations: [...] } 或引用数组");
  }
  const citations = Array.isArray(research.citations)
    ? research.citations
    : Array.isArray(research.references)
      ? research.references
      : null;
  if (!citations) {
    throw new ResearchDatasetExportError("INVALID_RESEARCH", "研究对象缺少 citations（被引用条目）数组");
  }
  return { envelope: research, citations };
}

function readDeclaredCount(envelope) {
  const raw = firstNonBlank(
    envelope?.citation_count,
    envelope?.citationCount,
    envelope?.referenced_count,
    envelope?.referencedCount,
  );
  if (isBlank(raw)) return null;
  const declared = Number(raw);
  if (!Number.isFinite(declared)) {
    throw new ResearchDatasetExportError("INVALID_RESEARCH", `被引用数声明不是数字：${raw}`);
  }
  return declared;
}

function assertReferencedCount(citations, declared) {
  if (declared === null) return citations.length;
  if (declared !== citations.length) {
    throw new ResearchDatasetExportError(
      "COUNT_MISMATCH",
      `引用计数不一致：声明被引用 ${declared} 条，实际传入 ${citations.length} 条；拒绝导出与引用数不符的数据包`,
      { declared_referenced: declared, actual: citations.length },
    );
  }
  return declared;
}

/**
 * 把一次研究的被引用条目整批导出为带出处的数据包（异步：可达性判定可异步）。
 *
 * @param {object|Array} research 研究对象：{ research_id, title, citation_count?, citations: [...] } 或引用数组
 * @param {object} [options]
 * @param {(citation: object, ctx: { index: number, provenance: object, source: string|null, kind: string }) => boolean|object|Promise<boolean|object>} [options.checkReference]
 *        引用此刻是否可取；返回 false 或 { reachable:false, reason } 即标「取数时有效，现不可达」并保留快照；
 *        抛错同样按不可取处理（不剔除）。
 * @param {string|number|Date} [options.now] 导出时间（缺省当前时间）；测试可注入固定时刻
 * @returns {Promise<object>} 数据包信封
 */
export async function exportResearchDataset(research, options = {}) {
  const opts = options && typeof options === "object" ? options : {};
  const { envelope, citations } = readResearch(research);
  if (citations.length === 0) {
    throw new ResearchDatasetExportError("INVALID_RESEARCH", "没有被引用条目可导出（citations 为空）");
  }
  const declared = readDeclaredCount(envelope);
  const referencedCount = assertReferencedCount(citations, declared);
  const checkReference = opts.checkReference;
  const exportedAt = opts.now === undefined ? new Date() : new Date(opts.now);
  if (Number.isNaN(exportedAt.getTime())) {
    throw new ResearchDatasetExportError("INVALID_OPTIONS", `导出时间不可解析：${opts.now}`);
  }

  const items = [];
  for (let i = 0; i < citations.length; i += 1) {
    const citation = citations[i];
    if (!citation || typeof citation !== "object" || Array.isArray(citation)) {
      throw new ResearchDatasetExportError("INVALID_RESEARCH", `第 ${i + 1} 条引用不是对象`);
    }
    const kind = normalizeCitationKind(citation);
    if (!kind) {
      throw new ResearchDatasetExportError(
        "INVALID_RESEARCH",
        `第 ${i + 1} 条引用 kind 不支持：${JSON.stringify(citation.kind ?? citation.type)}（可选 ${KINDS.join("|")}）`,
        { index: i + 1 },
      );
    }
    const provenance = pickCitationProvenance(citation);
    const missing = ["source", "item_id", "fetched_at"].filter((key) => isBlank(provenance[key]));
    if (missing.length) {
      throw new ResearchDatasetExportError(
        "PROVENANCE_INCOMPLETE",
        `第 ${i + 1} 条引用缺出处字段：${missing.join("/")}（需 来源+条目 id+取数时间）；拒绝导出无出处条目`,
        { index: i + 1, missing },
      );
    }
    const snapshot = pickSnapshot(citation, i + 1);
    const reach = await resolveReachability(
      citation,
      { index: i + 1, provenance, source: provenance.source, kind },
      checkReference,
    );
    const unreachableLabel = reach.reason ? `${UNREACHABLE_LABEL}：${reach.reason}` : UNREACHABLE_LABEL;
    const statusLabel = reach.reachable ? REACHABLE_LABEL : unreachableLabel;
    const citationId = asText(firstNonBlank(citation.citation_id, citation.citationId, citation.cid)) ?? `c${i + 1}`;
    const snapshotRecord = snapshot && typeof snapshot === "object" && !Array.isArray(snapshot) ? snapshot : {};
    items.push({
      index: i + 1,
      citation_id: citationId,
      kind,
      title: asText(firstNonBlank(citation.title, snapshotRecord.title, snapshotRecord.headline)) ?? null,
      provenance,
      snapshot: cloneSnapshot(snapshot),
      snapshot_retained: true,
      source_status: {
        reachable: reach.reachable,
        status: reach.reachable ? "reachable" : "unreachable",
        label: statusLabel,
        reason: reach.reachable ? null : (reach.reason || null),
      },
      warnings: reach.reachable ? [] : [UNREACHABLE_LABEL],
    });
  }

  const unreachableCount = items.filter((item) => !item.source_status.reachable).length;
  const streamEntries = items.filter((item) => item.kind === "stream_entry").length;
  return {
    schema: SCHEMA,
    research_id: asText(envelope?.research_id ?? envelope?.researchId ?? envelope?.id) ?? null,
    title: asText(envelope?.title) ?? null,
    exported_at: exportedAt.toISOString(),
    total: items.length,
    referenced_count: referencedCount,
    count_matches: items.length === referencedCount,
    counts: {
      total: items.length,
      reachable: items.length - unreachableCount,
      unreachable: unreachableCount,
      stream_entries: streamEntries,
      regime_indicators: items.length - streamEntries,
    },
    unreachable_count: unreachableCount,
    sources: [...new Set(items.map((item) => item.provenance.source))],
    items,
  };
}

/**
 * 渲染数据包：json（默认，数据包本体）/ markdown（随结论交付的出处清单）。
 * 不可达条目在两种格式里都保留，并带「取数时有效，现不可达」标注。
 */
export function renderResearchDataset(exported, format = "json") {
  const fmt = String(format).toLowerCase();
  if (!SUPPORTED_FORMATS.includes(fmt)) {
    throw new ResearchDatasetExportError(
      "UNSUPPORTED_FORMAT",
      `不支持的导出格式：${format}（可选 ${SUPPORTED_FORMATS.join("|")}）`,
    );
  }
  if (!exported || typeof exported !== "object" || !Array.isArray(exported.items)) {
    throw new ResearchDatasetExportError("INVALID_PACKAGE", "数据包缺 items，无法渲染");
  }
  if (fmt === "json") return JSON.stringify(exported, null, 2);

  const lines = [];
  lines.push(`# 研究数据包：${exported.title ?? exported.research_id ?? "未命名研究"}`);
  lines.push("");
  lines.push(
    `共 ${exported.total} 条（信息流条目 ${exported.counts?.stream_entries ?? 0} 条 / 政体指标 ${exported.counts?.regime_indicators ?? 0} 条；` +
      `${REACHABLE_LABEL} ${exported.counts?.reachable ?? 0} 条，${UNREACHABLE_LABEL} ${exported.unreachable_count ?? 0} 条）`,
  );
  if (exported.research_id) lines.push(`研究 id：${exported.research_id}`);
  if (exported.exported_at) lines.push(`导出时间：${exported.exported_at}`);
  lines.push("");
  for (const item of exported.items) {
    const label = item.source_status?.label ?? (item.source_status?.reachable ? REACHABLE_LABEL : UNREACHABLE_LABEL);
    lines.push(`${item.index}. ${item.title ?? item.provenance.item_id}（${item.kind}）`);
    lines.push(
      `   - 出处：来源 ${item.provenance.source}；条目 id：${item.provenance.item_id}；取数时间：${item.provenance.fetched_at}`,
    );
    lines.push(`   - 状态：${label}`);
    if (!item.source_status?.reachable) lines.push("   - 快照：已保留（取数时快照）");
  }
  return lines.join("\n");
}

export default { exportResearchDataset, renderResearchDataset };