// ── 检索结果整批导出为引证清单（product-blueprints/serious-text.yaml us-st-citation-export）──
//
// 一次检索命中的结果集 → 可粘贴进文书的引证清单，逐条含：
//   · 出处 provenance（source / stable_id / as_of）
//   · 原文摘录 excerpt
//   · 检索口径（query + 文书类型/层级/时效/预设）
//
// 纪律：
//   1. 不静默丢条：清单条数必须与命中数一致；输入声明 total 与 hits 数量不符时
//      直接报 INCOMPLETE_RESULT_SET，不输出一份残缺却自称完整的清单；
//   2. 出处不可达的条目保留在清单内并显式标注「出处不可达」（含原因），
//      不剔除、不冒充完整；可达性由注入的 checkSource 判定（支持异步/抛错），
//      缺省以 provenance 三件套齐全为基线；
//   3. 边界声明随产物同行：导出信封与每种渲染格式都带 disclaimer + 可机读 boundary；
//   4. 渲染格式：markdown（默认，直接贴文书）/ text / csv / json。

import {
  DOC_TYPES,
  LEVELS,
  VALIDITIES,
} from "./legal-text-caliber.js";
import { DISCLAIMER, boundaryDeclaration } from "./legal-text-boundary.js";

export { DISCLAIMER };

export const SCHEMA = "legal-text-citation-export/1";

export const UNREACHABLE_LABEL = "出处不可达";
export const REACHABLE_LABEL = "出处可达";
export const SUPPORTED_FORMATS = Object.freeze(["markdown", "text", "csv", "json"]);

export class CitationExportError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "CitationExportError";
    this.code = code;
    Object.assign(this, extra);
  }
}

const isBlank = (value) => value === undefined || value === null || String(value).trim() === "";
const firstNonBlank = (...values) => values.find((value) => !isBlank(value));
const asText = (value) => (isBlank(value) ? null : String(value).trim());

function pickProvenance(hit) {
  const p = hit?.provenance && typeof hit.provenance === "object" ? hit.provenance : {};
  return {
    source: asText(firstNonBlank(p.source, p.authority, hit?.source, hit?.authority)),
    stable_id: asText(firstNonBlank(p.stable_id, hit?.stable_id)),
    as_of: asText(firstNonBlank(p.as_of, p.publish_date, hit?.as_of, hit?.publish_date)),
  };
}

function pickSourceUrl(hit, stableId) {
  const p = hit?.provenance && typeof hit.provenance === "object" ? hit.provenance : {};
  const direct = asText(firstNonBlank(
    hit?.url,
    hit?.source_url,
    hit?.page_url,
    hit?.permalink,
    p.url,
    p.source_url,
    p.permalink,
  ));
  if (direct) return direct;
  return stableId ? `/api/legal-text/documents/${encodeURIComponent(stableId)}` : null;
}

function pickExcerpt(hit) {
  const raw = firstNonBlank(hit?.excerpt, hit?.content, hit?.snippet, hit?.text);
  return isBlank(raw) ? "" : String(raw).trim();
}

function pickHitCaliber(hit) {
  if (!hit?.caliber || typeof hit.caliber !== "object") return null;
  return { ...hit.caliber };
}

function describeSearchCaliber(resultSet, options) {
  const raw = (resultSet?.caliber && typeof resultSet.caliber === "object" && resultSet.caliber)
    || (options?.caliber && typeof options.caliber === "object" && options.caliber)
    || {};
  const code = (key) => asText(raw[key]);
  const labelOf = (key, labelKey, table) => {
    const label = asText(raw[labelKey]);
    if (label) return label;
    const value = code(key);
    return value ? (table[value] ?? value) : null;
  };
  const query = asText(resultSet?.query ?? options?.query) ?? "";
  const docType = code("doc_type");
  const level = code("level");
  const validity = code("validity");
  const preset = code("preset");
  const docTypeLabel = labelOf("doc_type", "doc_type_label", DOC_TYPES);
  const levelLabel = labelOf("level", "level_label", LEVELS);
  const validityLabel = labelOf("validity", "validity_label", VALIDITIES);
  const presetLabel = asText(raw.preset_label) ?? preset;
  const base = [
    `文书类型：${docTypeLabel ?? "全部"}`,
    `层级：${levelLabel ?? "全部"}`,
    `时效：${validityLabel ?? "全部"}`,
  ].join("；");
  const description = [
    `查询「${query}」`,
    base,
    preset ? `预设：${presetLabel}` : null,
  ].filter(Boolean).join("；");
  return {
    query,
    doc_type: docType,
    doc_type_label: docTypeLabel,
    level,
    level_label: levelLabel,
    validity,
    validity_label: validityLabel,
    preset,
    preset_label: presetLabel,
    description,
  };
}

/** 缺省可达性判据：provenance 三件套齐全、且上游未把它标为不可达。 */
export function defaultCheckSource(hit, { provenance = pickProvenance(hit) } = {}) {
  const knownStatus = hit?.source_status && typeof hit.source_status === "object"
    ? hit.source_status
    : (hit?.citation && typeof hit.citation === "object" ? hit.citation : null);
  if (knownStatus?.reachable === false) {
    return {
      reachable: false,
      reason: asText(firstNonBlank(knownStatus.reason, knownStatus.label)) ?? "来源标记为不可达",
    };
  }
  if (hit?.source_reachable === false || hit?.provenance?.reachable === false) {
    return {
      reachable: false,
      reason: asText(firstNonBlank(
        hit?.source_unreachable_reason,
        hit?.provenance?.unreachable_reason,
        hit?.provenance?.reason,
      )) ?? "来源标记为不可达",
    };
  }
  const missing = ["source", "stable_id", "as_of"].filter((key) => isBlank(provenance[key]));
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

async function resolveReachability(hit, context, checkSource) {
  const checker = typeof checkSource === "function" ? checkSource : defaultCheckSource;
  try {
    const out = await checker(hit, context);
    return normalizeCheckResult(out);
  } catch (err) {
    // 可达性校验本身失败也算「出处不可达」——条目保留，不静默剔除。
    return { reachable: false, reason: `可达性校验失败：${err?.message ?? String(err)}` };
  }
}

function readResultSet(input, options) {
  if (Array.isArray(input)) {
    return { hits: input, declaredTotal: options?.total ?? input.length, envelope: {} };
  }
  if (!input || typeof input !== "object") {
    throw new CitationExportError("INVALID_RESULT_SET", "结果集必须是检索返回对象或命中数组");
  }
  if (Array.isArray(input.results)) {
    const total = input.total ?? input.count;
    return {
      hits: input.results,
      declaredTotal: total ?? input.results.length,
      envelope: input,
    };
  }
  if (Array.isArray(input.hits)) {
    return {
      hits: input.hits,
      declaredTotal: input.total ?? input.hits.length,
      envelope: input,
    };
  }
  throw new CitationExportError("INVALID_RESULT_SET", "结果集缺少 hits/results 数组");
}

function assertComplete(hits, declaredTotal) {
  if (declaredTotal === undefined || declaredTotal === null) return hits.length;
  const declared = Number(declaredTotal);
  if (!Number.isFinite(declared)) {
    throw new CitationExportError("INVALID_RESULT_SET", `结果集 total 不是数字：${declaredTotal}`);
  }
  if (declared !== hits.length) {
    throw new CitationExportError(
      "INCOMPLETE_RESULT_SET",
      `结果集不完整：声明命中 ${declared} 条，实际传入 ${hits.length} 条；拒绝导出残缺清单冒充完整`,
      { declared_total: declared, actual: hits.length },
    );
  }
  return declared;
}

/**
 * 把一次检索命中的结果集整批导出为引证清单（异步：可达性校验可异步）。
 *
 * @param {object|Array} resultSet 检索返回对象（{ hits|results, total|count, query, caliber }）或命中数组
 * @param {object} [options]
 * @param {(hit: object, ctx: { index: number, provenance: object, source: string|null }) => boolean|object|Promise<boolean|object>} [options.checkSource]
 *        出处可达性判据；返回 false 或 { reachable:false, reason } 即标「出处不可达」并保留条目；
 *        抛错同样按不可达处理（不丢条）。
 * @param {string} [options.query] 数组输入时补检索查询词
 * @param {object} [options.caliber] 数组输入时补检索口径
 * @param {number} [options.total] 数组输入时补声明命中数（与数组长度不符时报 INCOMPLETE_RESULT_SET）
 * @returns {Promise<object>} 引证清单信封
 */
export async function exportCitationList(resultSet, options = {}) {
  const { hits, declaredTotal, envelope } = readResultSet(resultSet, options);
  const hitTotal = assertComplete(hits, declaredTotal);
  const searchCaliber = describeSearchCaliber(envelope, options);
  const checkSource = options.checkSource;

  const items = [];
  for (let i = 0; i < hits.length; i += 1) {
    const hit = hits[i];
    if (!hit || typeof hit !== "object" || Array.isArray(hit)) {
      throw new CitationExportError("INVALID_RESULT_SET", `第 ${i + 1} 条命中不是对象`);
    }
    const provenance = pickProvenance(hit);
    const reach = await resolveReachability(
      hit,
      { index: i + 1, provenance, source: provenance.source },
      checkSource,
    );
    const unreachableLabel = reach.reason
      ? `${UNREACHABLE_LABEL}：${reach.reason}`
      : UNREACHABLE_LABEL;
    const statusLabel = reach.reachable ? REACHABLE_LABEL : unreachableLabel;
    const title = asText(hit.title);
    const sourceUrl = pickSourceUrl(hit, provenance.stable_id);
    const citationParts = [
      title ? `《${title}》` : null,
      provenance.source ? `出处：${provenance.source}` : null,
      provenance.stable_id ? `stable_id：${provenance.stable_id}` : null,
      provenance.as_of ? `as_of：${provenance.as_of}` : null,
    ].filter(Boolean);
    items.push({
      index: i + 1,
      stable_id: provenance.stable_id ?? asText(hit.stable_id),
      title,
      provenance,
      url: sourceUrl,
      excerpt: pickExcerpt(hit),
      caliber: pickHitCaliber(hit),
      search_caliber: searchCaliber,
      source_status: {
        reachable: reach.reachable,
        status: reach.reachable ? "reachable" : "unreachable",
        label: statusLabel,
        reason: reach.reachable ? null : (reach.reason || null),
      },
      warnings: reach.reachable ? [] : [UNREACHABLE_LABEL],
      citation: citationParts.join("；"),
    });
  }

  const unreachableCount = items.filter((item) => !item.source_status.reachable).length;
  return {
    schema: SCHEMA,
    query: searchCaliber.query,
    caliber: searchCaliber,
    total: items.length,
    hit_total: hitTotal,
    complete: items.length === hitTotal,
    counts: {
      total: items.length,
      reachable: items.length - unreachableCount,
      unreachable: unreachableCount,
    },
    unreachable_count: unreachableCount,
    disclaimer: DISCLAIMER,
    boundary: boundaryDeclaration(),
    items,
  };
}

const csvCell = (value) => {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

function renderCsv(exported) {
  const header = ["序号", "标题", "stable_id", "出处source", "出处as_of", "原文链接", "原文摘录", "检索口径", "出处状态", "边界声明"];
  const disclaimer = exported.disclaimer ?? DISCLAIMER;
  const lines = [header.map(csvCell).join(",")];
  for (const item of exported.items) {
    lines.push([
      item.index,
      item.title ?? "",
      item.provenance?.stable_id ?? "",
      item.provenance?.source ?? "",
      item.provenance?.as_of ?? "",
      item.url ?? "",
      item.excerpt ?? "",
      item.search_caliber?.description ?? "",
      item.source_status?.label ?? "",
      disclaimer,
    ].map(csvCell).join(","));
  }
  return lines.join("\r\n");
}

function renderMarkdown(exported) {
  const lines = [
    "# 引证清单",
    "",
    `> 声明：${exported.disclaimer ?? DISCLAIMER}`,
    "",
    `检索口径：${exported.caliber?.description ?? ""}`,
    `共 ${exported.total} 条（出处可达 ${exported.counts?.reachable ?? 0} 条，${UNREACHABLE_LABEL} ${exported.unreachable_count ?? 0} 条）`,
    "",
  ];
  for (const item of exported.items) {
    const title = item.title ? `《${item.title}》` : "";
    const prov = item.provenance ?? {};
    lines.push(`${item.index}. ${title}${title ? " " : ""}(${prov.stable_id ?? "无 stable_id"})`);
    lines.push(`   - 出处：${[prov.source, prov.stable_id, prov.as_of].filter(Boolean).join(" · ") || "（缺）"}`);
    lines.push(`   - 原文链接：${item.url ?? "（无）"}`);
    lines.push(`   - 原文摘录：${item.excerpt || "（无原文摘录）"}`);
    lines.push(`   - 检索口径：${item.search_caliber?.description ?? ""}`);
    lines.push(`   - 出处状态：${item.source_status?.label ?? (item.source_status?.reachable ? REACHABLE_LABEL : UNREACHABLE_LABEL)}`);
    lines.push("");
  }
  return lines.join("\n").trimEnd();
}

function renderText(exported) {
  const lines = [
    `引证清单（${exported.total} 条）`,
    `声明：${exported.disclaimer ?? DISCLAIMER}`,
    `检索口径：${exported.caliber?.description ?? ""}`,
  ];
  for (const item of exported.items) {
    const prov = item.provenance ?? {};
    lines.push(`${item.index}. ${item.title ?? ""}`);
    lines.push(`   出处：${[prov.source, prov.stable_id, prov.as_of].filter(Boolean).join(" · ") || "（缺）"}`);
    lines.push(`   原文链接：${item.url ?? "（无）"}`);
    lines.push(`   原文摘录：${item.excerpt || "（无原文摘录）"}`);
    lines.push(`   检索口径：${item.search_caliber?.description ?? ""}`);
    lines.push(`   出处状态：${item.source_status?.label ?? ""}`);
  }
  return lines.join("\n");
}

/** 渲染引证清单为可直接粘贴/下载的格式（markdown 默认）。 */
export function renderCitationList(exported, format = "markdown") {
  if (!exported || typeof exported !== "object" || !Array.isArray(exported.items)) {
    throw new CitationExportError("INVALID_RESULT_SET", "renderCitationList 需要 exportCitationList 的返回体");
  }
  const fmt = String(format ?? "markdown").trim().toLowerCase() || "markdown";
  if (!SUPPORTED_FORMATS.includes(fmt)) {
    throw new CitationExportError(
      "UNSUPPORTED_FORMAT",
      `不支持的导出格式：${format}；允许：${SUPPORTED_FORMATS.join(", ")}`,
      { allowed: [...SUPPORTED_FORMATS] },
    );
  }
  if (fmt === "json") return JSON.stringify(exported, null, 2);
  if (fmt === "csv") return renderCsv(exported);
  if (fmt === "text") return renderText(exported);
  return renderMarkdown(exported);
}

export default {
  SCHEMA,
  DISCLAIMER,
  UNREACHABLE_LABEL,
  REACHABLE_LABEL,
  SUPPORTED_FORMATS,
  CitationExportError,
  defaultCheckSource,
  exportCitationList,
  renderCitationList,
};