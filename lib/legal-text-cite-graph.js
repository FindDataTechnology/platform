// ── 条文之间的引证关系（product-blueprints/serious-text.yaml us-st-cite-graph）──
//
// 从一条条文出发查询引证图：
//   · 正向 cites   —— 该条文引用了哪些条文，每条带被引条文的出处（provenance 三件套）
//   · 反向 cited_by —— 哪些条文引用了它，每条带引用方条文的出处
//   · 被引条文不在语料中 → 该引用标为「目标不在语料」（target_missing），保留在列表内，
//     并置 complete=false / warnings，绝不静默丢弃、不回退成「无引用」冒充完整图。
//
// 引证关系来源两路（合并去重，显式声明优先）：
//   1. 语料文档显式字段：citations / cites / references / cited_provisions
//      （字符串 stable_id，或对象 { stable_id|target|target_stable_id|ref|id, title?, raw?, source?, as_of? }）；
//   2. 正文里的《法规名》第X条 引用：按语料文档标题归一化匹配定位到语料条文；
//      匹配不到同样产出「目标不在语料」条目（stable_id 为 null，raw 保留原文引用）。
//
// 纪律：
//   1. 非条文声明不编造：只有显式声明或正文可定位的引用才成为边；
//   2. 不静默落空：目标不在语料的边必须保留并显式标注「目标不在语料」；
//   3. 纯函数/纯查询：只读语料对象，不触网、不写盘。

export const SCHEMA = "legal-text-cite-graph/1";

export const IN_CORPUS_LABEL = "在语料";
export const TARGET_MISSING_LABEL = "目标不在语料";

export const DIRECTIONS = Object.freeze(["both", "forward", "reverse"]);

const DIRECTION_ALIASES = Object.freeze({
  both: "both",
  all: "both",
  forward: "forward",
  cites: "forward",
  cite: "forward",
  out: "forward",
  outgoing: "forward",
  references: "forward",
  reverse: "reverse",
  cited_by: "reverse",
  citedby: "reverse",
  backward: "reverse",
  in: "reverse",
  incoming: "reverse",
  cited: "reverse",
});

export class CitationGraphError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "CitationGraphError";
    this.code = code;
    Object.assign(this, extra);
  }
}

const isBlank = (value) => value === undefined || value === null || String(value).trim() === "";
const asText = (value) => (isBlank(value) ? null : String(value).trim());
const firstText = (...values) => values.map(asText).find(Boolean) ?? null;

const CITATION_FIELDS = Object.freeze([
  "citations",
  "cites",
  "references",
  "cited_provisions",
  "citedProvisions",
]);

// 正文引用：《法规名》第X条（含「之一」，如 第五百七十七条之一）
const ARTICLE_REF_RE = /《([^《》\n]{1,80})》\s*(第[0-9零〇一二三四五六七八九十百千万两]+条(?:之[0-9零〇一二三四五六七八九十百千万两]+)?)/g;

function documentsOf(corpusInput) {
  if (Array.isArray(corpusInput)) return corpusInput;
  if (Array.isArray(corpusInput?.documents)) return corpusInput.documents;
  if (corpusInput && typeof corpusInput === "object" && corpusInput.stable_id) return [corpusInput];
  return [];
}

function normalizeTitle(value) {
  return String(value ?? "").replace(/[《》〈〉\s·・]/g, "");
}

function provenanceOf(doc) {
  return {
    source: firstText(doc?.source, doc?.provenance?.source),
    stable_id: firstText(doc?.stable_id, doc?.provenance?.stable_id),
    as_of: firstText(doc?.as_of, doc?.provenance?.as_of),
  };
}

function documentSummary(doc) {
  const p = provenanceOf(doc);
  const id = asText(doc?.stable_id);
  return {
    stable_id: id,
    title: asText(doc?.title),
    doc_type: doc?.doc_type ?? null,
    level: doc?.level ?? null,
    validity: doc?.validity ?? null,
    provenance: p,
    source: p.source,
    as_of: p.as_of,
    url: id ? `/api/legal-text/documents/${encodeURIComponent(id)}` : null,
  };
}

/** 抽取正文里的《法规名》第X条引用（去重，保留原文引用串）。 */
export function extractTextReferences(text) {
  const source = typeof text === "string" ? text : "";
  const refs = [];
  const seen = new Set();
  for (const match of source.matchAll(ARTICLE_REF_RE)) {
    const law = String(match[1] ?? "").trim();
    const article = String(match[2] ?? "").trim();
    if (!law || !article) continue;
    const raw = `《${law}》${article}`;
    if (seen.has(raw)) continue;
    seen.add(raw);
    refs.push({ law, article, raw });
  }
  return refs;
}

function matchDocumentByReference(docs, law, article, excludeId) {
  const key = normalizeTitle(`${law}${article}`);
  if (!key) return null;
  let endsMatch = null;
  let containsMatch = null;
  for (const doc of docs) {
    if (!doc || doc.stable_id === excludeId) continue;
    const title = normalizeTitle(doc.title);
    if (!title || !title.includes(key)) continue;
    if (title === key) return doc;
    if (title.endsWith(key) && !endsMatch) endsMatch = doc;
    else if (!containsMatch) containsMatch = doc;
  }
  return endsMatch ?? containsMatch ?? null;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function declaredTargetId(entry) {
  return firstText(
    entry.stable_id,
    entry.target_stable_id,
    entry.targetStableId,
    entry.cited_stable_id,
    entry.citedStableId,
    entry.target,
    entry.ref,
    entry.id,
    entry.document_id,
    entry.documentId,
    entry.document?.stable_id,
  );
}

function hasDeclaredTargetFields(entry) {
  return [
    "stable_id",
    "target_stable_id",
    "targetStableId",
    "cited_stable_id",
    "citedStableId",
    "target",
    "ref",
    "id",
    "document_id",
    "documentId",
    "document",
    "law",
    "article",
    "raw",
    "citation",
    "text",
  ].some((key) => Object.hasOwn(entry, key));
}

function declaredEntriesOf(doc) {
  const entries = [];
  for (const field of CITATION_FIELDS) {
    const value = doc?.[field];
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      entries.push(...value);
      continue;
    }
    if (isPlainObject(value) && !hasDeclaredTargetFields(value)) {
      for (const [key, meta] of Object.entries(value)) {
        entries.push({ stable_id: key, ...(isPlainObject(meta) ? meta : {}) });
      }
      continue;
    }
    entries.push(value);
  }
  return entries;
}

function normalizeDeclaredCitation(entry, docs, excludeId) {
  if (typeof entry === "string") {
    const text = entry.trim();
    if (!text) return null;
    if (docs.some((doc) => doc?.stable_id === text)) {
      return {
        target_id: text,
        raw: text,
        title: null,
        source: null,
        as_of: null,
        basis: "declared",
      };
    }
    if (text.includes("《")) {
      const ref = extractTextReferences(text)[0];
      if (ref) {
        const matched = matchDocumentByReference(docs, ref.law, ref.article, excludeId);
        return {
          target_id: matched?.stable_id ?? null,
          raw: ref.raw,
          title: matched?.title ?? ref.raw,
          source: null,
          as_of: null,
          basis: "declared",
          law: ref.law,
          article: ref.article,
        };
      }
    }
    return { target_id: text, raw: text, title: null, source: null, as_of: null, basis: "declared" };
  }
  if (!isPlainObject(entry)) return null;

  const law = firstText(entry.law, entry.law_name, entry.lawName);
  const article = firstText(entry.article, entry.article_no, entry.articleNo);
  let targetId = asText(declaredTargetId(entry));
  let raw = firstText(entry.raw, entry.citation, entry.text, entry.label);
  let title = firstText(entry.title, entry.name);
  if (!title && law && article) title = `《${law}》${article}`;
  if (!raw && law && article) raw = `《${law}》${article}`;

  if (!targetId && raw && raw.includes("《")) {
    const ref = extractTextReferences(raw)[0];
    if (ref) {
      const matched = matchDocumentByReference(docs, ref.law, ref.article, excludeId);
      targetId = matched?.stable_id ?? null;
      raw = ref.raw;
      title = title ?? matched?.title ?? ref.raw;
      return {
        target_id: targetId,
        raw,
        title,
        source: firstText(entry.source, entry.provenance?.source, entry.authority),
        as_of: firstText(entry.as_of, entry.provenance?.as_of, entry.publish_date),
        basis: "declared",
        law: ref.law,
        article: ref.article,
      };
    }
  }
  if (!targetId && law && article) {
    const matched = matchDocumentByReference(docs, law, article, excludeId);
    targetId = matched?.stable_id ?? null;
    title = title ?? matched?.title ?? `《${law}》${article}`;
    raw = raw ?? `《${law}》${article}`;
  }
  if (!targetId && !raw && !title) return null;
  return {
    target_id: targetId,
    raw: raw ?? targetId,
    title,
    source: firstText(entry.source, entry.provenance?.source, entry.authority),
    as_of: firstText(entry.as_of, entry.provenance?.as_of, entry.publish_date),
    basis: "declared",
  };
}

function textCitationsOf(doc, docs) {
  const citations = [];
  const seen = new Set();
  for (const ref of extractTextReferences(doc?.text)) {
    const matched = matchDocumentByReference(docs, ref.law, ref.article, doc.stable_id);
    const key = matched ? matched.stable_id : ref.raw;
    if (seen.has(key)) continue;
    seen.add(key);
    citations.push({
      target_id: matched?.stable_id ?? null,
      raw: ref.raw,
      title: matched?.title ?? ref.raw,
      source: null,
      as_of: null,
      basis: "text_reference",
      law: ref.law,
      article: ref.article,
    });
  }
  return citations;
}

function citationsOfDocument(doc, docs) {
  const citations = [];
  const seen = new Set();
  const push = (citation) => {
    if (!citation) return;
    const key = citation.target_id ?? citation.raw ?? citation.title;
    if (!key || seen.has(key)) return;
    seen.add(key);
    citations.push(citation);
  };
  for (const entry of declaredEntriesOf(doc)) {
    push(normalizeDeclaredCitation(entry, docs, doc.stable_id));
  }
  for (const citation of textCitationsOf(doc, docs)) push(citation);
  return citations;
}

function buildCitationEntry(citation, targetDoc, citingDoc) {
  const citingSummary = documentSummary(citingDoc);
  if (targetDoc) {
    const summary = documentSummary(targetDoc);
    return {
      stable_id: summary.stable_id,
      target_stable_id: summary.stable_id,
      title: summary.title,
      doc_type: summary.doc_type,
      level: summary.level,
      validity: summary.validity,
      found_in_corpus: true,
      in_corpus: true,
      status: "in_corpus",
      label: IN_CORPUS_LABEL,
      target_missing: false,
      basis: citation.basis,
      raw: citation.raw ?? summary.stable_id,
      provenance: summary.provenance,
      source: summary.source,
      as_of: summary.as_of,
      url: summary.url,
      cited_by_provenance: citingSummary.provenance,
    };
  }
  const targetId = asText(citation.target_id);
  const declaredTitle = asText(citation.title);
  const raw = asText(citation.raw) ?? targetId;
  return {
    stable_id: targetId,
    target_stable_id: targetId,
    title: declaredTitle ?? targetId ?? raw,
    doc_type: null,
    level: null,
    validity: null,
    found_in_corpus: false,
    in_corpus: false,
    status: "target_missing",
    label: TARGET_MISSING_LABEL,
    target_missing: true,
    basis: citation.basis,
    raw,
    provenance: {
      source: asText(citation.source),
      stable_id: targetId,
      as_of: asText(citation.as_of),
    },
    source: asText(citation.source),
    as_of: asText(citation.as_of),
    url: null,
    reason: targetId ? `语料中找不到条文：${targetId}` : `语料中找不到条文：${raw ?? "(未知引用)"}`,
    cited_by_provenance: citingSummary.provenance,
  };
}

function normalizeDirection(rawDirection) {
  if (isBlank(rawDirection)) return "both";
  const key = String(rawDirection).trim().toLowerCase();
  const mapped = Object.prototype.hasOwnProperty.call(DIRECTION_ALIASES, key)
    ? DIRECTION_ALIASES[key]
    : null;
  if (!mapped) {
    throw new CitationGraphError(
      "INVALID_QUERY",
      `引证方向（direction）取值无效：${rawDirection}；允许：${DIRECTIONS.join(", ")}`,
      { field: "direction", value: rawDirection, allowed: [...DIRECTIONS] },
    );
  }
  return mapped;
}

/** 全量引证边（供调试/审计）：逐条带引用方、目标与目标是否在语料。 */
export function buildCitationGraph(corpusInput) {
  const docs = documentsOf(corpusInput);
  const byId = new Map(docs.map((doc) => [doc.stable_id, doc]));
  const edges = [];
  for (const doc of docs) {
    for (const citation of citationsOfDocument(doc, docs)) {
      const targetDoc = citation.target_id ? (byId.get(citation.target_id) ?? null) : null;
      const entry = buildCitationEntry(citation, targetDoc, doc);
      edges.push({
        from: doc.stable_id,
        to: entry.stable_id,
        raw: entry.raw,
        basis: entry.basis,
        target_in_corpus: entry.found_in_corpus,
        target_missing: entry.target_missing,
        label: entry.label,
        citing: documentSummary(doc),
        target: entry,
      });
    }
  }
  const missing = edges.filter((edge) => edge.target_missing);
  return {
    schema: SCHEMA,
    documents: docs.map(documentSummary),
    edges,
    missing_targets: missing,
    counts: {
      documents: docs.length,
      edges: edges.length,
      missing_targets: missing.length,
    },
  };
}

/**
 * 查询一条条文的引证关系（正向 cites / 反向 cited_by）。
 * 查询条文不在语料中时 found=false + label「目标不在语料」；被引目标不在语料
 * 仍保留在 cites 内并标「目标不在语料」，complete=false 且 warnings 非空。
 */
export function queryCitationGraph(corpusInput, stableId, options = {}) {
  const id = asText(stableId);
  if (!id) {
    throw new CitationGraphError("INVALID_QUERY", "缺少条文标识（stable_id）", { field: "stable_id" });
  }
  const direction = normalizeDirection(options?.direction ?? options?.dir);
  const docs = documentsOf(corpusInput);
  const byId = new Map(docs.map((doc) => [doc.stable_id, doc]));
  const doc = byId.get(id) ?? null;

  const allCites = [];
  if (doc) {
    for (const citation of citationsOfDocument(doc, docs)) {
      const targetDoc = citation.target_id ? (byId.get(citation.target_id) ?? null) : null;
      allCites.push(buildCitationEntry(citation, targetDoc, doc));
    }
  }

  const allCitedBy = [];
  for (const candidate of docs) {
    if (!candidate) continue;
    for (const citation of citationsOfDocument(candidate, docs)) {
      const targetId = asText(citation.target_id);
      if (targetId !== id) continue;
      const targetDoc = byId.get(id) ?? null;
      const entry = buildCitationEntry(citation, targetDoc, candidate);
      const summary = documentSummary(candidate);
      allCitedBy.push({
        stable_id: summary.stable_id,
        title: summary.title,
        doc_type: summary.doc_type,
        level: summary.level,
        validity: summary.validity,
        provenance: summary.provenance,
        source: summary.source,
        as_of: summary.as_of,
        url: summary.url,
        basis: citation.basis,
        raw: citation.raw ?? id,
        target_status: entry.status,
        target_label: entry.label,
        target_in_corpus: entry.found_in_corpus,
        target_missing: entry.target_missing,
      });
      break;
    }
  }

  const cites = direction === "reverse" ? [] : allCites;
  const cited_by = direction === "forward" ? [] : allCitedBy;
  const missingTargets = cites.filter((entry) => entry.target_missing);
  const found = Boolean(doc);
  const warnings = [];
  if (!found) warnings.push(TARGET_MISSING_LABEL);
  if (missingTargets.length) warnings.push(TARGET_MISSING_LABEL);
  const complete = found && missingTargets.length === 0;
  const status = found ? "in_corpus" : "target_missing";
  const label = found ? IN_CORPUS_LABEL : TARGET_MISSING_LABEL;

  return {
    schema: SCHEMA,
    stable_id: id,
    direction,
    found,
    status,
    label,
    provision: doc ? documentSummary(doc) : null,
    cites,
    cited_by,
    missing_targets: missingTargets,
    counts: {
      cites: cites.length,
      cited_by: cited_by.length,
      missing_targets: missingTargets.length,
    },
    complete,
    warnings: [...new Set(warnings)],
  };
}

export default {
  SCHEMA,
  IN_CORPUS_LABEL,
  TARGET_MISSING_LABEL,
  DIRECTIONS,
  CitationGraphError,
  extractTextReferences,
  buildCitationGraph,
  queryCitationGraph,
};