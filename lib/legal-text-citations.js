// ── 法律文本引用可回链（product-blueprints/legal-text.yaml us-lt-cited-conclusion）──
//
// 每条结论（检索命中）附到语料原文的引用：
//   · 文档 + 段落定位（1-based 段落号，0-based 索引，稳定 anchor）
//   · 回链地址（文档内段落资源 + 带 #pN 的文档锚点 + 解析接口）
//   · 原文引文（quote，取自语料段落本身）
//
// 纪律：
//   1. 引用位置必须真实可达：段落取自语料原文，解析时重新核对文档/段落/引文，
//      不接受凭空拼出的文档或越界段落；
//   2. 语料来源缺失或不可读时，结论与引用都保留，显式标注「出处不可达」
//      （source_status + warnings + 顶层 label），绝不静默去掉引用冒充无出处结论；
//   3. 来源可达性可由调用方注入 checkSource 判定（同步），返回 false / 原因字符串 /
//      { reachable:false, reason } 或抛错都按不可达处理，不丢条；
//   4. 语法层面保持纯函数/纯查询：除读取 source_path/source_file 验证可读性外无副作用。

import fs from "node:fs";
import path from "node:path";

export const SCHEMA = "legal-text-citation/1";
export const REACHABLE_LABEL = "出处可达";
export const UNREACHABLE_LABEL = "出处不可达";

const isBlank = (value) => value === undefined || value === null || String(value).trim() === "";
const asText = (value) => (isBlank(value) ? null : String(value).trim());
const firstText = (...values) => values.map(asText).find(Boolean) ?? null;

function paragraphEntryText(entry) {
  if (typeof entry === "string") return asText(entry);
  if (entry && typeof entry === "object") return firstText(entry.text, entry.content, entry.quote);
  return null;
}

/**
 * 取出一篇语料的段落序列（1-based number + 0-based index + 稳定 anchor）。
 * 优先使用显式 paragraphs[]，否则按换行切段；单段文本即第 1 段。
 */
export function paragraphsOf(doc) {
  const declared = Array.isArray(doc?.paragraphs)
    ? doc.paragraphs.map(paragraphEntryText).filter(Boolean)
    : [];
  let texts = declared;
  if (!texts.length) {
    const raw = typeof doc?.text === "string" ? doc.text : "";
    texts = raw.split(/\r?\n+/).map((line) => line.trim()).filter(Boolean);
    if (!texts.length && raw.trim()) texts = [raw.trim()];
  }
  return texts.map((text, index) => ({
    index,
    number: index + 1,
    paragraph: index + 1,
    text,
    anchor: `p${index + 1}`,
    fragment: `#p${index + 1}`,
  }));
}

function sourceStatusObject(reachable, reason = null) {
  const cleanReason = reachable ? null : (asText(reason) ?? null);
  const label = reachable
    ? REACHABLE_LABEL
    : (cleanReason ? `${UNREACHABLE_LABEL}：${cleanReason}` : UNREACHABLE_LABEL);
  return {
    reachable,
    status: reachable ? "reachable" : "unreachable",
    label,
    reason: cleanReason,
  };
}

function isFileBackedSource(doc) {
  if (doc?.source_kind !== undefined || doc?.source_type !== undefined || doc?.source_storage !== undefined) {
    const kind = String(doc?.source_kind ?? doc?.source_type ?? doc?.source_storage ?? "").toLowerCase();
    return ["file", "filesystem", "local-file", "path"].includes(kind);
  }
  const source = asText(doc?.source);
  return Boolean(source && (/^(?:\.{1,2}\/|\/|file:\/\/)/i.test(source)));
}

function sourceFilePath(doc) {
  const configured = firstText(doc?.source_path, doc?.source_file);
  if (configured) return configured.replace(/^file:\/\//i, "");
  if (!isFileBackedSource(doc)) return null;
  const source = asText(doc?.source);
  return source ? source.replace(/^file:\/\//i, "") : null;
}

function defaultSourceCheck(doc) {
  if (!doc || typeof doc !== "object") {
    return sourceStatusObject(false, "语料文档不存在");
  }
  const statusField = doc.source_status && typeof doc.source_status === "object"
    ? doc.source_status
    : { status: doc.source_status };
  const statusText = String(statusField.status ?? statusField.code ?? "").toLowerCase();
  const declaredReason = firstText(
    statusField.reason,
    doc.source_unreachable_reason,
    doc.unreachable_reason,
    doc.source_error,
  );
  if (
    statusField.reachable === false
    || doc.source_reachable === false
    || doc.source_available === false
    || doc.source_missing === true
  ) {
    return sourceStatusObject(false, declaredReason ?? "语料来源缺失");
  }
  if (doc.source_readable === false || ["unreachable", "missing", "unreadable", "error", "denied"].includes(statusText)) {
    return sourceStatusObject(false, declaredReason ?? "语料来源不可读");
  }
  const source = asText(doc.source ?? doc.provenance?.source);
  if (!source) return sourceStatusObject(false, "语料来源缺失");

  const filePath = sourceFilePath(doc);
  if (filePath) {
    const resolved = path.resolve(filePath);
    try {
      fs.accessSync(resolved, fs.constants.R_OK);
      if (fs.statSync(resolved).isDirectory()) {
        return sourceStatusObject(false, `语料来源不可读：${resolved} 是目录`);
      }
    } catch (err) {
      return sourceStatusObject(false, `语料来源不可读：${resolved}（${err?.code ?? err?.message ?? err}）`);
    }
  }
  return sourceStatusObject(true);
}

function normalizeCheckOutcome(out) {
  if (out === false) return sourceStatusObject(false, "来源校验判定不可达");
  if (out === true || out === undefined || out === null) return sourceStatusObject(true);
  if (typeof out === "string") {
    return sourceStatusObject(false, asText(out) ?? "来源校验判定不可达");
  }
  if (typeof out === "object") {
    if (typeof out.then === "function") {
      return sourceStatusObject(false, "同步可达性校验不支持异步结果");
    }
    const reachable = out.reachable !== false && out.status !== "unreachable";
    if (reachable) return sourceStatusObject(true);
    return sourceStatusObject(false, firstText(out.reason, out.message, out.error) ?? "来源校验判定不可达");
  }
  return out ? sourceStatusObject(true) : sourceStatusObject(false, "来源校验判定不可达");
}

/**
 * 判定一篇语料的来源是否可达。默认要求 provenance.source 非空，且显式
 * source_path/source_file（或 file-backed source）真实存在且可读；
 * 可选 checkSource(doc, context) 补充外部判定，抛错按不可达处理。
 */
export function checkSourceReachability(doc, options = {}) {
  const baseline = defaultSourceCheck(doc);
  if (!baseline.reachable) return baseline;
  const checker = typeof options?.checkSource === "function"
    ? options.checkSource
    : (typeof options?.sourceChecker === "function" ? options.sourceChecker : null);
  if (!checker) return baseline;
  try {
    const context = {
      stable_id: asText(doc?.stable_id),
      source: asText(doc?.source ?? doc?.provenance?.source),
      provenance: buildProvenance(doc),
    };
    return normalizeCheckOutcome(checker(doc, context));
  } catch (err) {
    return sourceStatusObject(false, `可达性校验失败：${err?.message ?? String(err)}`);
  }
}

function buildProvenance(doc, provenance) {
  if (provenance && typeof provenance === "object") {
    return {
      source: asText(provenance.source) ?? asText(doc?.source) ?? asText(doc?.provenance?.source),
      stable_id: asText(provenance.stable_id) ?? asText(doc?.stable_id),
      as_of: asText(provenance.as_of) ?? asText(doc?.as_of) ?? asText(doc?.provenance?.as_of),
    };
  }
  return {
    source: asText(doc?.source) ?? asText(doc?.provenance?.source),
    stable_id: asText(doc?.stable_id),
    as_of: asText(doc?.as_of) ?? asText(doc?.provenance?.as_of),
  };
}

function buildCitation(doc, paragraphInfo, { provenance, sourceStatus } = {}) {
  const stableId = doc.stable_id;
  const encoded = encodeURIComponent(stableId);
  const number = paragraphInfo.number;
  const prov = buildProvenance(doc, provenance);
  const status = sourceStatus ?? checkSourceReachability(doc);
  const citation = {
    id: `${stableId}#p${number}`,
    stable_id: stableId,
    document_id: stableId,
    title: asText(doc.title),
    paragraph: number,
    paragraph_number: number,
    paragraph_index: paragraphInfo.index,
    quote: paragraphInfo.text,
    anchor: `${stableId}#p${number}`,
    fragment: `#p${number}`,
    url: `/api/legal-text/documents/${encoded}/paragraphs/${number}`,
    backlink: `/api/legal-text/documents/${encoded}#p${number}`,
    resolve_url: `/api/legal-text/citations/resolve?stable_id=${encodeURIComponent(stableId)}&paragraph=${number}`,
    document: {
      id: stableId,
      stable_id: stableId,
      title: asText(doc.title),
      source: prov.source,
      as_of: prov.as_of,
    },
    provenance: prov,
    source_status: status,
    reachable: status.reachable,
    status: status.status,
    label: status.label,
    reason: status.reason,
    warnings: status.reachable ? [] : [UNREACHABLE_LABEL],
  };
  return citation;
}

function normalizeTerms(terms) {
  if (!Array.isArray(terms)) return [];
  return terms.map((term) => String(term ?? "").trim().toLowerCase()).filter(Boolean);
}

function selectParagraphs(paragraphs, terms) {
  if (!paragraphs.length) return [];
  const lowerTerms = normalizeTerms(terms);
  if (!lowerTerms.length) return [paragraphs[0]];
  const matched = paragraphs.filter((p) => {
    const haystack = p.text.toLowerCase();
    return lowerTerms.some((term) => haystack.includes(term));
  });
  return matched.length ? matched : [paragraphs[0]];
}

/** 为一篇语料生成引用（匹配查询词的段落各一条；无匹配则引首段）。 */
export function citationsForDocument(doc, options = {}) {
  const paragraphs = paragraphsOf(doc);
  if (!paragraphs.length) return [];
  const selected = selectParagraphs(paragraphs, options?.terms);
  const sourceStatus = checkSourceReachability(doc, options);
  return selected.map((paragraph) => buildCitation(doc, paragraph, { sourceStatus }));
}

function documentsOf(corpusInput) {
  if (Array.isArray(corpusInput)) return corpusInput;
  if (Array.isArray(corpusInput?.documents)) return corpusInput.documents;
  if (corpusInput && typeof corpusInput === "object" && corpusInput.stable_id) return [corpusInput];
  return [];
}

/** 按 stable_id 查语料文档（支持语料对象 / documents 数组 / 单文档）。 */
export function findDocument(corpusInput, stableId) {
  const id = asText(stableId);
  if (!id) return null;
  return documentsOf(corpusInput).find((doc) => asText(doc?.stable_id) === id) ?? null;
}

function parseParagraphNumber(raw) {
  const direct = raw?.paragraph ?? raw?.paragraph_number ?? raw?.paragraphNumber;
  if (!isBlank(direct)) {
    const n = Number(direct);
    if (Number.isInteger(n) && n >= 1) return n;
    return null;
  }
  if (!isBlank(raw?.paragraph_index ?? raw?.paragraphIndex)) {
    const idx = Number(raw.paragraph_index ?? raw.paragraphIndex);
    if (Number.isInteger(idx) && idx >= 0) return idx + 1;
  }
  const fromAnchor = /#p(\d+)\b/.exec(String(raw?.anchor ?? raw?.backlink ?? raw?.url ?? raw?.id ?? ""));
  if (fromAnchor) {
    const n = Number(fromAnchor[1]);
    if (Number.isInteger(n) && n >= 1) return n;
  }
  return null;
}

function unreachableCitation(raw, reason, { stableId, number } = {}) {
  const status = sourceStatusObject(false, reason);
  const id = asText(stableId ?? raw?.stable_id ?? raw?.document_id ?? raw?.document?.id ?? raw?.document?.stable_id);
  const paragraph = number ?? parseParagraphNumber(raw);
  const encoded = id ? encodeURIComponent(id) : null;
  const existingProvenance = raw?.provenance && typeof raw.provenance === "object" ? raw.provenance : null;
  const provenance = buildProvenance(null, existingProvenance);
  const preserved = {
    id: asText(raw?.id) ?? (id && paragraph ? `${id}#p${paragraph}` : null),
    stable_id: id,
    document_id: id,
    title: firstText(raw?.title, raw?.document?.title),
    paragraph,
    paragraph_number: paragraph,
    paragraph_index: Number.isInteger(paragraph) ? paragraph - 1 : null,
    quote: firstText(raw?.quote, raw?.paragraph_text, raw?.text, raw?.excerpt),
    anchor: asText(raw?.anchor) ?? (id && paragraph ? `${id}#p${paragraph}` : null),
    fragment: paragraph ? `#p${paragraph}` : null,
    url: encoded && paragraph
      ? `/api/legal-text/documents/${encoded}/paragraphs/${paragraph}`
      : firstText(raw?.url),
    backlink: encoded && paragraph
      ? `/api/legal-text/documents/${encoded}#p${paragraph}`
      : firstText(raw?.backlink),
    resolve_url: encoded && paragraph
      ? `/api/legal-text/citations/resolve?stable_id=${encodeURIComponent(id)}&paragraph=${paragraph}`
      : firstText(raw?.resolve_url),
    document: raw?.document && typeof raw.document === "object"
      ? { ...raw.document }
      : (id ? { id, stable_id: id, title: firstText(raw?.title, raw?.document?.title), source: provenance.source, as_of: provenance.as_of } : null),
    provenance,
    source_status: status,
    reachable: false,
    status: status.status,
    label: status.label,
    reason: status.reason,
    warnings: [UNREACHABLE_LABEL],
  };
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const [key, value] of Object.entries(raw)) {
      if (!(key in preserved) && key !== "source_status" && key !== "reachable" && key !== "status" && key !== "label" && key !== "reason" && key !== "warnings") {
        preserved[key] = value;
      }
    }
  }
  return preserved;
}

/**
 * 展开/核对一条引用：按 stable_id + paragraph 回到语料原文，返回真实段落与状态。
 * 文档不存在、段落越界、来源缺失/不可读、引文与段落不一致 -> 保留引用并标「出处不可达」。
 */
export function resolveCitation(corpusInput, rawCitation, options = {}) {
  const raw = rawCitation && typeof rawCitation === "object" ? rawCitation : {};
  const idFromRef = firstText(raw.id)?.split("#")[0] ?? firstText(raw.anchor)?.split("#")[0] ?? null;
  const stableId = asText(
    raw.stable_id
    ?? raw.document_id
    ?? raw.document?.id
    ?? raw.document?.stable_id
    ?? raw.doc_id
    ?? raw.documentId
    ?? idFromRef,
  );
  const number = parseParagraphNumber(raw);
  if (!stableId) return unreachableCitation(raw, "引用缺少文档标识");
  if (!number) return unreachableCitation(raw, "引用缺少段落定位", { stableId });

  const doc = findDocument(corpusInput, stableId);
  if (!doc) {
    return unreachableCitation(raw, `语料中找不到文档：${stableId}`, { stableId, number });
  }
  const paragraphs = paragraphsOf(doc);
  const paragraphInfo = paragraphs.find((p) => p.number === number);
  if (!paragraphInfo) {
    return unreachableCitation(raw, `语料文档中没有第 ${number} 段（共 ${paragraphs.length} 段）`, { stableId, number });
  }

  const sourceStatus = checkSourceReachability(doc, options);
  const expectedQuote = firstText(raw.quote, raw.paragraph_text, raw.snippet, raw.text, raw.excerpt);
  if (expectedQuote && !paragraphInfo.text.includes(expectedQuote)) {
    return unreachableCitation(raw, "引用原文与语料段落不一致", { stableId, number });
  }

  const built = buildCitation(doc, paragraphInfo, {
    provenance: raw.provenance,
    sourceStatus,
  });
  const merged = { ...raw, ...built };
  merged.source_status = sourceStatus;
  merged.reachable = sourceStatus.reachable;
  merged.status = sourceStatus.status;
  merged.label = sourceStatus.label;
  merged.reason = sourceStatus.reason;
  merged.warnings = sourceStatus.reachable ? [] : [UNREACHABLE_LABEL];
  return merged;
}

function aggregateStatus(citations) {
  if (!citations.length) return sourceStatusObject(false, "结论未附引用");
  const broken = citations.find((c) => !c?.reachable);
  if (broken) {
    return sourceStatusObject(
      false,
      broken.reason ?? broken.source_status?.reason ?? "引用出处不可达",
    );
  }
  return sourceStatusObject(true);
}

/**
 * 展开一条结论的全部引用；逐条重新回链核对，不可达引用原样保留并显式标注。
 * 传入检索 hit、{ conclusion:{...} } 或单条 citation 均可。
 */
export function expandConclusionCitations(corpusInput, conclusionInput, options = {}) {
  const input = conclusionInput && typeof conclusionInput === "object" ? conclusionInput : {};
  let citationList;
  if (Array.isArray(input.citations)) citationList = input.citations;
  else if (input.citation && typeof input.citation === "object") citationList = [input.citation];
  else if (input.conclusion && Array.isArray(input.conclusion.citations)) citationList = input.conclusion.citations;
  else if (input.conclusion?.citation && typeof input.conclusion.citation === "object") citationList = [input.conclusion.citation];
  else citationList = [input];

  const citations = citationList.map((citation) => resolveCitation(corpusInput, citation, options));
  const sourceStatus = aggregateStatus(citations);
  const warnings = sourceStatus.reachable ? [] : [UNREACHABLE_LABEL];
  const expanded = {
    ...input,
    citations,
    citation: citations[0] ?? null,
    source_status: sourceStatus,
    reachable: sourceStatus.reachable,
    status: sourceStatus.status,
    label: sourceStatus.label,
    reason: sourceStatus.reason,
    warnings,
  };
  if (input.conclusion && typeof input.conclusion === "object" && !Array.isArray(input.conclusion)) {
    expanded.conclusion = {
      ...input.conclusion,
      citations,
      source_status: sourceStatus,
      reachable: sourceStatus.reachable,
      status: sourceStatus.status,
      label: sourceStatus.label,
      reason: sourceStatus.reason,
      warnings,
    };
  }
  return expanded;
}

/**
 * 文档回链视图：返回语料文档的段落锚点与来源可达状态（供回链落地页渲染）。
 * 文档不在语料中 -> found:false；文档存在但来源不可达 -> found:true + reachable:false。
 */
export function getDocumentBacklinkView(corpusInput, stableId, options = {}) {
  const id = asText(stableId);
  const doc = findDocument(corpusInput, id);
  if (!doc) {
    const status = sourceStatusObject(false, `语料中找不到文档：${id ?? "(空)"}`);
    return {
      found: false,
      reachable: false,
      status: status.status,
      label: status.label,
      reason: status.reason,
      source_status: status,
      warnings: [UNREACHABLE_LABEL],
      document: null,
      paragraphs: [],
    };
  }
  const status = checkSourceReachability(doc, options);
  const paragraphs = paragraphsOf(doc).map((p) => ({
    number: p.number,
    paragraph: p.number,
    paragraph_index: p.index,
    anchor: p.anchor,
    fragment: p.fragment,
    text: p.text,
    quote: p.text,
  }));
  return {
    found: true,
    reachable: status.reachable,
    status: status.status,
    label: status.label,
    reason: status.reason,
    source_status: status,
    warnings: status.reachable ? [] : [UNREACHABLE_LABEL],
    document: {
      stable_id: doc.stable_id,
      document_id: doc.stable_id,
      title: asText(doc.title),
      doc_type: doc.doc_type ?? null,
      level: doc.level ?? null,
      validity: doc.validity ?? null,
      source: asText(doc.source),
      as_of: asText(doc.as_of),
      provenance: buildProvenance(doc),
    },
    paragraphs,
  };
}

export default {
  SCHEMA,
  REACHABLE_LABEL,
  UNREACHABLE_LABEL,
  paragraphsOf,
  checkSourceReachability,
  citationsForDocument,
  findDocument,
  resolveCitation,
  expandConclusionCitations,
  getDocumentBacklinkView,
};