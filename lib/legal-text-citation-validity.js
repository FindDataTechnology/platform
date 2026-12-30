// ── 引证清单逐条回访验真（product-blueprints/serious-text.yaml us-st-citation-validity）──
//
// 一份导出的引证清单（exportCitationList 产出的 items，或 stable_id/authority/publish_date
// /content 形态的检索条目）逐条回访原文页：
//   · 每条保留 stable_id + 出处 provenance（source/stable_id/as_of）与可回访原文的 url；
//   · 回到原文页后核对正文与清单摘要（excerpt）是否一致 → verified / mismatch；
//   · 不可回访（找不到原文、源站不可达、回访校验抛错）→ unreachable，显式标注「不可回访」，
//     条目保留在清单内，不静默剔除；
//   · 源站已撤下的条文 → withdrawn，清单标注「已撤下」并保留撤下前采集时点
//     （清单 provenance.as_of，写入 collected_at），不静默丢失。
//
// 纪律：
//   1. 不静默丢条：输入声明 total 与 items 数量不符直接报 INCOMPLETE_CITATION_LIST；
//   2. 回访校验可异步、可抛错；抛错按「不可回访」保留条目；
//   3. 缺省回访源是 options.corpus（按 stable_id 回语料查原文）；也可注入
//      options.revisit(item, ctx) 模拟源站（{ text } / { withdrawn:true } /
//      { reachable:false, reason } / true|false 等），缺省不触网；
//   4. 渲染 markdown/text/csv/json 均随产物带 disclaimer + 可机读 boundary 与逐条回访状态。

import { DISCLAIMER, boundaryDeclaration } from "./legal-text-boundary.js";

export const SCHEMA = "legal-text-citation-revisit/1";

export const VERIFIED_LABEL = "回访一致";
export const MISMATCH_LABEL = "回访不一致";
export const UNREACHABLE_LABEL = "不可回访";
export const WITHDRAWN_LABEL = "已撤下";
export const UNVERIFIED_LABEL = "回访未取得正文";
export const SUPPORTED_FORMATS = Object.freeze(["markdown", "text", "csv", "json"]);

const WITHDRAWN_STATUSES = new Set([
  "withdrawn",
  "removed",
  "revoked",
  "taken_down",
  "taken-down",
  "takedown",
  "offline",
]);

export class CitationValidityError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "CitationValidityError";
    this.code = code;
    Object.assign(this, extra);
  }
}

const isBlank = (value) => value === undefined || value === null || String(value).trim() === "";
const asText = (value) => (isBlank(value) ? null : String(value).trim());
const firstNonBlank = (...values) => values.find((value) => !isBlank(value));

function documentsOf(corpus) {
  if (Array.isArray(corpus)) return corpus;
  if (Array.isArray(corpus?.documents)) return corpus.documents;
  if (corpus && typeof corpus === "object" && corpus.stable_id) return [corpus];
  return [];
}

function findDocument(corpus, stableId) {
  const id = asText(stableId);
  if (!id) return null;
  return documentsOf(corpus).find((doc) => asText(doc?.stable_id) === id) ?? null;
}

function paragraphTextOf(entry) {
  if (typeof entry === "string") return asText(entry);
  if (entry && typeof entry === "object") return asText(firstNonBlank(entry.text, entry.content, entry.quote));
  return null;
}

function documentText(doc) {
  const declared = Array.isArray(doc?.paragraphs)
    ? doc.paragraphs.map(paragraphTextOf).filter(Boolean)
    : [];
  const text = typeof doc?.text === "string" && doc.text.trim() ? doc.text.trim() : declared.join("\n");
  return text.trim();
}

function pageUrlOf(record, stableId) {
  const provenance = record?.provenance && typeof record.provenance === "object" ? record.provenance : {};
  const direct = asText(firstNonBlank(
    record?.url,
    record?.source_url,
    record?.page_url,
    record?.permalink,
    provenance.url,
    provenance.source_url,
    provenance.permalink,
  ));
  if (direct) return direct;
  const id = asText(stableId ?? record?.stable_id);
  return id ? `/api/legal-text/documents/${encodeURIComponent(id)}` : null;
}

function detectWithdrawn(record) {
  if (!record || typeof record !== "object") return null;
  const statusObj = record.source_status && typeof record.source_status === "object"
    ? record.source_status
    : {};
  const statusText = String(firstNonBlank(
    statusObj.status,
    statusObj.state,
    statusObj.code,
    record.source_state,
    record.current_status,
    record.status,
  ) ?? "").trim().toLowerCase();
  const reasonText = asText(firstNonBlank(
    statusObj.reason,
    statusObj.label,
    record.withdrawn_reason,
    record.removal_reason,
    record.reason,
    record.unreachable_reason,
  ));
  const withdrawnAt = asText(firstNonBlank(
    record.withdrawn_at,
    statusObj.withdrawn_at,
    record.removed_at,
    statusObj.removed_at,
  ));
  const flagged = record.withdrawn === true
    || record.removed === true
    || record.source_withdrawn === true
    || statusObj.withdrawn === true;
  if (flagged || WITHDRAWN_STATUSES.has(statusText)) {
    return { reason: reasonText ?? "源站已撤下该条文", withdrawn_at: withdrawnAt };
  }
  if (
    (record.source_reachable === false || statusObj.reachable === false)
    && /撤下|下架|withdrawn|removed|taken.?down/i.test(reasonText ?? "")
  ) {
    return { reason: reasonText, withdrawn_at: withdrawnAt };
  }
  return null;
}

function normalizeCitationItem(raw, index) {
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const p = source.provenance && typeof source.provenance === "object" ? source.provenance : {};
  const stableId = asText(firstNonBlank(p.stable_id, source.stable_id));
  const provenance = {
    source: asText(firstNonBlank(p.source, p.authority, source.source, source.authority)),
    stable_id: stableId,
    as_of: asText(firstNonBlank(p.as_of, p.publish_date, source.as_of, source.publish_date)),
  };
  const excerpt = asText(firstNonBlank(source.excerpt, source.content, source.snippet, source.text)) ?? "";
  return {
    raw: source,
    index,
    stable_id: stableId,
    title: asText(source.title),
    provenance,
    excerpt,
    url: pageUrlOf(source, stableId),
    collected_at: provenance.as_of,
  };
}

function readCitationList(input) {
  if (Array.isArray(input)) {
    return { items: input, declaredTotal: null, envelope: {} };
  }
  if (!input || typeof input !== "object") {
    throw new CitationValidityError("INVALID_CITATION_LIST", "引证清单必须是导出对象或条目数组");
  }
  for (const key of ["items", "hits", "results"]) {
    if (Array.isArray(input[key])) {
      const total = input.total ?? input.count ?? null;
      return { items: input[key], declaredTotal: total, envelope: input };
    }
  }
  throw new CitationValidityError("INVALID_CITATION_LIST", "引证清单缺少 items 数组");
}

function stripEllipsis(text) {
  return String(text ?? "").replace(/^…+/, "").replace(/…+$/, "").trim();
}

function normalizeComparable(text) {
  return stripEllipsis(String(text ?? "").replace(/\s+/g, " ").trim());
}

function excerptMatches(excerpt, sourceText) {
  const expected = normalizeComparable(excerpt);
  const actual = normalizeComparable(sourceText);
  if (!expected || !actual) return false;
  return actual.includes(expected);
}

function unreachableOutcome(item, reason, extra = {}) {
  const cleanReason = asText(reason) ?? "来源不可达";
  return {
    status: "unreachable",
    label: `${UNREACHABLE_LABEL}：${cleanReason}`,
    reachable: false,
    withdrawn: false,
    excerpt_matches: null,
    reason: cleanReason,
    source_excerpt: null,
    url: extra.url ?? item.url ?? null,
    collected_at: item.provenance.as_of ?? null,
  };
}

function unverifiedOutcome(item, reason, extra = {}) {
  const cleanReason = asText(reason) ?? "无法核对原文与摘要";
  return {
    status: "unverified",
    label: `${UNVERIFIED_LABEL}：${cleanReason}`,
    reachable: true,
    withdrawn: false,
    excerpt_matches: null,
    reason: cleanReason,
    source_excerpt: extra.source_excerpt ?? null,
    url: extra.url ?? item.url ?? null,
    collected_at: item.provenance.as_of ?? null,
  };
}

function withdrawnOutcome(item, reason, extra = {}) {
  const cleanReason = asText(reason) ?? "源站已撤下该条文";
  const collectedAt = asText(firstNonBlank(item.provenance.as_of, extra.collected_at)) ?? null;
  const outcome = {
    status: "withdrawn",
    label: cleanReason === WITHDRAWN_LABEL ? WITHDRAWN_LABEL : `${WITHDRAWN_LABEL}：${cleanReason}`,
    reachable: false,
    withdrawn: true,
    excerpt_matches: null,
    reason: cleanReason,
    source_excerpt: null,
    url: extra.url ?? item.url ?? null,
    collected_at: collectedAt,
  };
  if (extra.withdrawn_at) outcome.withdrawn_at = extra.withdrawn_at;
  return outcome;
}

function defaultRevisit(item, options = {}) {
  const corpus = options.corpus ?? options.documents ?? options.sourceCorpus;
  if (!corpus) {
    return { reachable: false, reason: "未提供回访源（corpus / revisit）" };
  }
  const doc = findDocument(corpus, item.stable_id);
  if (!doc) {
    return { reachable: false, reason: `原文页找不到文档：${item.stable_id ?? "(空)"}` };
  }
  const withdrawal = detectWithdrawn(doc);
  if (withdrawal) {
    return {
      withdrawn: true,
      reason: withdrawal.reason,
      withdrawn_at: withdrawal.withdrawn_at,
      url: pageUrlOf(doc, item.stable_id),
    };
  }
  const text = documentText(doc);
  if (!text) return { reachable: false, reason: "原文页无正文", url: pageUrlOf(doc, item.stable_id) };
  return { reachable: true, text, url: pageUrlOf(doc, item.stable_id) };
}

function normalizeRevisitOutcome(out, item) {
  const collectedAt = item.provenance.as_of ?? null;
  if (out === false) return unreachableOutcome(item, "来源标记为不可达");
  if (typeof out === "string") {
    return isBlank(out)
      ? unverifiedOutcome(item, "回访未返回原文正文，无法核对摘要")
      : unreachableOutcome(item, out.trim());
  }
  if (out === undefined || out === null || out === true) {
    return unverifiedOutcome(item, "回访未返回原文正文，无法核对摘要");
  }
  if (typeof out !== "object" || Array.isArray(out)) {
    return unverifiedOutcome(item, "回访未返回原文正文，无法核对摘要");
  }

  const url = asText(firstNonBlank(out.url, out.source_url, out.page_url, out.permalink)) ?? item.url;
  const withdrawal = detectWithdrawn(out);
  if (withdrawal) {
    return withdrawnOutcome(item, withdrawal.reason, {
      url,
      withdrawn_at: withdrawal.withdrawn_at,
      collected_at: out.collected_at,
    });
  }
  if (out.reachable === false || out.found === false) {
    const reason = asText(firstNonBlank(out.reason, out.message, out.error, out.note))
      ?? (out.found === false ? "原文页找不到文档" : "来源标记为不可达");
    return unreachableOutcome(item, reason, { url });
  }

  const paragraphs = Array.isArray(out.paragraphs)
    ? out.paragraphs.map(paragraphTextOf).filter(Boolean).join("\n")
    : null;
  const text = asText(firstNonBlank(
    out.text,
    out.content,
    out.body,
    out.excerpt,
    out.quote,
    out.paragraph_text,
    out.document?.text,
    paragraphs,
  ));
  if (!text) return unverifiedOutcome(item, "回访未返回原文正文，无法核对摘要", { url });
  const sourceExcerpt = text.length > 400 ? `${text.slice(0, 400)}…` : text;
  if (!item.excerpt) {
    return unverifiedOutcome(item, "清单缺少摘要，无法核对正文", { url, source_excerpt: sourceExcerpt });
  }
  if (excerptMatches(item.excerpt, text)) {
    return {
      status: "verified",
      label: VERIFIED_LABEL,
      reachable: true,
      withdrawn: false,
      excerpt_matches: true,
      reason: null,
      source_excerpt: sourceExcerpt,
      url,
      collected_at: collectedAt,
    };
  }
  return {
    status: "mismatch",
    label: `${MISMATCH_LABEL}：原文正文与清单摘要不一致`,
    reachable: true,
    withdrawn: false,
    excerpt_matches: false,
    reason: "原文正文与清单摘要不一致",
    source_excerpt: sourceExcerpt,
    url,
    collected_at: collectedAt,
  };
}

async function resolveRevisit(item, context, options) {
  const checker = typeof options?.revisit === "function"
    ? options.revisit
    : (typeof options?.resolveSource === "function" ? options.resolveSource : null);
  try {
    if (checker) {
      const target = {
        ...item.raw,
        index: item.index,
        stable_id: item.stable_id,
        title: item.title,
        provenance: item.provenance,
        excerpt: item.excerpt,
        url: item.url,
        collected_at: item.collected_at,
      };
      const out = await checker(target, context);
      return normalizeRevisitOutcome(out, item);
    }
    return normalizeRevisitOutcome(defaultRevisit(item, options), item);
  } catch (err) {
    return unreachableOutcome(item, `回访失败：${err?.message ?? String(err)}`);
  }
}

/**
 * 把一份导出的引证清单逐条回访到原文页并核对正文与摘要。
 *
 * @param {object|Array} input 导出清单（{items,total,query}）或引证条目数组
 * @param {object} [options]
 * @param {object|Array} [options.corpus] 默认回访源：按 stable_id 查语料原文
 * @param {(item: object, ctx: object) => any} [options.revisit] 自定义回访校验（可异步/抛错）
 * @returns {Promise<object>} 回访核验信封（逐条状态 + 计数，不丢条）
 */
export async function revisitCitationList(input, options = {}) {
  const { items: rawItems, declaredTotal, envelope } = readCitationList(input);
  if (declaredTotal !== null && declaredTotal !== undefined) {
    const declared = Number(declaredTotal);
    if (!Number.isFinite(declared)) {
      throw new CitationValidityError("INVALID_CITATION_LIST", `引证清单 total 不是数字：${declaredTotal}`);
    }
    if (declared !== rawItems.length) {
      throw new CitationValidityError(
        "INCOMPLETE_CITATION_LIST",
        `引证清单不完整：声明 ${declared} 条，实际传入 ${rawItems.length} 条；拒绝在残缺清单上出具回访结论`,
        { declared_total: declared, actual: rawItems.length },
      );
    }
  }

  const items = [];
  for (let i = 0; i < rawItems.length; i += 1) {
    const raw = rawItems[i];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new CitationValidityError("INVALID_CITATION_LIST", `第 ${i + 1} 条引证不是对象`);
    }
    const item = normalizeCitationItem(raw, i + 1);
    const context = {
      index: i + 1,
      stable_id: item.stable_id,
      provenance: item.provenance,
      excerpt: item.excerpt,
      url: item.url,
      collected_at: item.collected_at,
    };
    const revisit = await resolveRevisit(item, context, options);
    const warnings = [];
    if (revisit.status === "unreachable") warnings.push(UNREACHABLE_LABEL);
    if (revisit.status === "withdrawn") warnings.push(WITHDRAWN_LABEL);
    if (revisit.status === "mismatch") warnings.push(MISMATCH_LABEL);
    if (revisit.status === "unverified") warnings.push(UNVERIFIED_LABEL);
    items.push({
      ...item.raw,
      index: item.index,
      stable_id: item.stable_id,
      title: item.title,
      provenance: item.provenance,
      excerpt: item.excerpt,
      url: revisit.url ?? item.url,
      collected_at: item.provenance.as_of ?? null,
      revisit,
      revisit_status: revisit.status,
      revisit_label: revisit.label,
      warnings,
    });
  }

  const countOf = (status) => items.filter((item) => item.revisit.status === status).length;
  const counts = {
    total: items.length,
    verified: countOf("verified"),
    mismatch: countOf("mismatch"),
    unreachable: countOf("unreachable"),
    withdrawn: countOf("withdrawn"),
    unverified: countOf("unverified"),
  };
  return {
    schema: SCHEMA,
    query: asText(envelope.query) ?? "",
    total: items.length,
    complete: true,
    counts,
    verified_count: counts.verified,
    mismatch_count: counts.mismatch,
    unreachable_count: counts.unreachable,
    withdrawn_count: counts.withdrawn,
    unverified_count: counts.unverified,
    disclaimer: DISCLAIMER,
    boundary: boundaryDeclaration(),
    items,
  };
}

const csvCell = (value) => {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

function renderCsv(revisited) {
  const header = ["序号", "标题", "stable_id", "出处source", "出处as_of", "原文链接", "原文摘录", "回访状态", "采集时点", "边界声明"];
  const disclaimer = revisited.disclaimer ?? DISCLAIMER;
  const lines = [header.map(csvCell).join(",")];
  for (const item of revisited.items) {
    lines.push([
      item.index,
      item.title ?? "",
      item.provenance?.stable_id ?? "",
      item.provenance?.source ?? "",
      item.provenance?.as_of ?? "",
      item.url ?? "",
      item.excerpt ?? "",
      item.revisit?.label ?? "",
      item.collected_at ?? "",
      disclaimer,
    ].map(csvCell).join(","));
  }
  return lines.join("\r\n");
}

function renderMarkdown(revisited) {
  const counts = revisited.counts ?? {};
  const lines = [
    "# 引证回访核验清单",
    "",
    `> 声明：${revisited.disclaimer ?? DISCLAIMER}`,
    "",
    `共 ${revisited.total} 条（${VERIFIED_LABEL} ${counts.verified ?? 0} 条，${MISMATCH_LABEL} ${counts.mismatch ?? 0} 条，${UNREACHABLE_LABEL} ${counts.unreachable ?? 0} 条，${WITHDRAWN_LABEL} ${counts.withdrawn ?? 0} 条）`,
    "",
  ];
  for (const item of revisited.items) {
    const title = item.title ? `《${item.title}》` : "";
    const prov = item.provenance ?? {};
    lines.push(`${item.index}. ${title}${title ? " " : ""}(${prov.stable_id ?? "无 stable_id"})`);
    lines.push(`   - 出处：${[prov.source, prov.stable_id, prov.as_of].filter(Boolean).join(" · ") || "（缺）"}`);
    lines.push(`   - 原文链接：${item.url ?? "（无）"}`);
    lines.push(`   - 原文摘录：${item.excerpt || "（无原文摘录）"}`);
    lines.push(`   - 回访状态：${item.revisit?.label ?? "（未知）"}`);
    lines.push(`   - 采集时点：${item.collected_at ?? "（缺）"}`);
    lines.push("");
  }
  return lines.join("\n").trimEnd();
}

function renderText(revisited) {
  const lines = [
    `引证回访核验清单（${revisited.total} 条）`,
    `声明：${revisited.disclaimer ?? DISCLAIMER}`,
  ];
  for (const item of revisited.items) {
    const prov = item.provenance ?? {};
    lines.push(`${item.index}. ${item.title ?? ""}`);
    lines.push(`   出处：${[prov.source, prov.stable_id, prov.as_of].filter(Boolean).join(" · ") || "（缺）"}`);
    lines.push(`   原文链接：${item.url ?? "（无）"}`);
    lines.push(`   原文摘录：${item.excerpt || "（无原文摘录）"}`);
    lines.push(`   回访状态：${item.revisit?.label ?? ""}`);
    lines.push(`   采集时点：${item.collected_at ?? "（缺）"}`);
  }
  return lines.join("\n");
}

/** 渲染回访核验清单为可直接查看/下载的格式（markdown 默认）。 */
export function renderRevisitList(revisited, format = "markdown") {
  if (!revisited || typeof revisited !== "object" || !Array.isArray(revisited.items)) {
    throw new CitationValidityError("INVALID_CITATION_LIST", "renderRevisitList 需要 revisitCitationList 的返回体");
  }
  const fmt = String(format ?? "markdown").trim().toLowerCase() || "markdown";
  if (!SUPPORTED_FORMATS.includes(fmt)) {
    throw new CitationValidityError(
      "UNSUPPORTED_FORMAT",
      `不支持的回访清单格式：${format}；允许：${SUPPORTED_FORMATS.join(", ")}`,
      { allowed: [...SUPPORTED_FORMATS] },
    );
  }
  if (fmt === "json") return JSON.stringify(revisited, null, 2);
  if (fmt === "csv") return renderCsv(revisited);
  if (fmt === "text") return renderText(revisited);
  return renderMarkdown(revisited);
}

export default {
  SCHEMA,
  VERIFIED_LABEL,
  MISMATCH_LABEL,
  UNREACHABLE_LABEL,
  WITHDRAWN_LABEL,
  UNVERIFIED_LABEL,
  SUPPORTED_FORMATS,
  CitationValidityError,
  revisitCitationList,
  renderRevisitList,
};