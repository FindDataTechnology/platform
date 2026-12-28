// ── 类案检索：按事实要点找相似判决（product-blueprints/serious-text.yaml
//    us-st-similar-case）──
//
// 输入一段事实描述 → 只在裁判文书（doc_type === "case"）里找相似判决：
//   · 事实要点词：中文按二元组切分 + 英文/数字按词切分（无外部依赖，离线可跑）；
//   · 相似度 = 查询事实要点词被文书正文命中的比例（matched / query_terms）；
//   · 每条命中必须带「相似度依据」：命中的事实段（文书句子级片段 + 段落号 +
//     稳定锚点 + 命中词），以及出处三件套（source/stable_id/as_of）；
//   · 不相似的结果不混入凑数：相似度低于阈值，或命中事实要点词少于下限的文书
//     直接排除，只在计数里体现，不返回其标识/正文；
//   · 零命中明确返回空态（NO_SIMILAR_CASES），说明候选数、最高分与阈值，
//     不放宽标准硬凑；法条/政务文本再相似也不混进裁判文书结果；
//   · 空白事实描述如实报错（INVALID_QUERY），不静默返回全部文书。
//   · 边界声明（us-st-not-legal-advice）：结果信封带机器可读 disclaimer + boundary
//     （非法律意见 / 引用前需人工复核），零命中空态也不丢。

import {
  DOC_TYPES,
  LEVELS,
  VALIDITIES,
  validateCorpus,
} from "./legal-text-caliber.js";
import {
  UNREACHABLE_LABEL,
  checkSourceReachability,
  paragraphsOf,
  resolveCitation,
} from "./legal-text-citations.js";
import { DISCLAIMER, boundaryDeclaration } from "./legal-text-boundary.js";

export const SCHEMA = "legal-text-similar-case/1";

/** 相似度阈值：查询事实要点词被命中的比例下限。 */
export const DEFAULT_THRESHOLD = 0.25;
/** 命中事实要点词个数下限：防止单个泛词（「合同」）碰巧命中就被当成类案。 */
export const MIN_MATCHED_TERMS = 2;
/** 每条命中最多摘录的命中事实段条数（全量计数仍在 matched_segment_count）。 */
export const MAX_MATCHED_SEGMENTS = 5;

export const NO_SIMILAR_CASES = "NO_SIMILAR_CASES";
export const NO_CASE_DOCUMENTS = "NO_CASE_DOCUMENTS";

export class SimilarCaseError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "SimilarCaseError";
    this.code = code;
    Object.assign(this, extra);
  }
}

const isBlank = (value) => value === undefined || value === null || String(value).trim() === "";
const round4 = (n) => Math.round(n * 10000) / 10000;

/** 抽取用于匹配的要点词：中文连续串取二元组，英文/数字取长度 ≥2 的词。 */
export function extractTerms(text) {
  const raw = String(text ?? "").toLowerCase();
  const terms = [];
  const seen = new Set();
  const push = (term) => {
    if (!term || seen.has(term)) return;
    seen.add(term);
    terms.push(term);
  };
  for (const match of raw.matchAll(/[a-z0-9]+/g)) {
    if (match[0].length >= 2) push(match[0]);
  }
  for (const match of raw.matchAll(/[\u4e00-\u9fff]+/g)) {
    const run = match[0];
    for (let i = 0; i < run.length - 1; i += 1) push(run.slice(i, i + 2));
  }
  return terms;
}

const CLAUSE_DELIMITER = /[，。；;：:、？！?!\n\r]+/;

/** 把事实描述按标点切成「事实要点」（保持原文顺序）。 */
export function extractFactPoints(query) {
  const raw = String(query ?? "").trim();
  if (!raw) return [];
  const clauses = raw
    .split(CLAUSE_DELIMITER)
    .map((part) => part.trim())
    .filter(Boolean);
  const points = clauses.length ? clauses : [raw];
  return points.map((text, index) => ({ index: index + 1, text }));
}

function splitParagraphSegments(paragraphText) {
  const text = String(paragraphText ?? "").trim();
  if (!text) return [];
  const segments = [];
  const re = /[^。；;！？!?\n\r]+[。；;！？!?]?/g;
  for (let match = re.exec(text); match !== null; match = re.exec(text)) {
    const piece = match[0].trim();
    if (piece) segments.push(piece);
  }
  return segments.length ? segments : [text];
}

function buildSegments(doc) {
  const segments = [];
  for (const paragraph of paragraphsOf(doc)) {
    const pieces = splitParagraphSegments(paragraph.text);
    pieces.forEach((text, i) => {
      segments.push({
        paragraph: paragraph.number,
        segment: i + 1,
        anchor: `${doc.stable_id}#p${paragraph.number}`,
        text,
      });
    });
  }
  return segments;
}

function truncate(text, max) {
  const s = String(text ?? "");
  return s.length <= max ? s : `${s.slice(0, max)}…`;
}

function buildBasis({
  score,
  threshold,
  matchedTerms,
  queryTerms,
  matchedSegmentCount,
  matchedSegments,
  matchedFactPoints,
  factPoints,
}) {
  const topTerms = matchedTerms.slice(0, 6).map((term) => `「${term}」`).join("、");
  const segSample = matchedSegments
    .slice(0, 2)
    .map((segment) => `第 ${segment.paragraph} 段「${truncate(segment.text, 30)}」`)
    .join("；");
  const pointCount = matchedFactPoints.length;
  return [
    `相似度 ${score.toFixed(2)}（≥ 阈值 ${threshold}）`,
    `命中事实要点词 ${matchedTerms.length}/${queryTerms.length}${topTerms ? `：${topTerms}` : ""}`,
    `命中事实段 ${matchedSegmentCount} 处${segSample ? `：${segSample}` : ""}`,
    factPoints.length ? `命中事实要点 ${pointCount}/${factPoints.length}` : null,
  ].filter(Boolean).join("；");
}

function caliberView(doc) {
  return {
    doc_type: doc.doc_type,
    doc_type_label: DOC_TYPES[doc.doc_type],
    level: doc.level,
    level_label: LEVELS[doc.level],
    validity: doc.validity,
    validity_label: VALIDITIES[doc.validity],
  };
}

function scoreCase(doc, queryTerms, factPoints, threshold) {
  const queryTermSet = new Set(queryTerms);
  const docTermSet = new Set(extractTerms(doc.text));
  const matchedTerms = queryTerms.filter((term) => docTermSet.has(term));
  const score = queryTerms.length ? matchedTerms.length / queryTerms.length : 0;

  const segments = buildSegments(doc);
  const matchedSegments = [];
  for (const segment of segments) {
    const segmentTerms = new Set(extractTerms(segment.text));
    const hits = matchedTerms.filter((term) => segmentTerms.has(term));
    if (!hits.length) continue;
    const pointIndexes = factPoints
      .filter((point) => {
        const pointTerms = extractTerms(point.text);
        return pointTerms.some((term) => segmentTerms.has(term) && queryTermSet.has(term));
      })
      .map((point) => point.index);
    matchedSegments.push({
      paragraph: segment.paragraph,
      segment: segment.segment,
      anchor: segment.anchor,
      text: segment.text,
      matched_terms: hits,
      matched_fact_points: pointIndexes,
      score: round4(hits.length / (queryTerms.length || 1)),
    });
  }
  matchedSegments.sort((a, b) => (
    b.matched_terms.length - a.matched_terms.length
    || a.paragraph - b.paragraph
    || a.segment - b.segment
  ));

  const matchedFactPoints = factPoints
    .map((point) => {
      const pointTerms = extractTerms(point.text);
      const hits = pointTerms.filter((term) => docTermSet.has(term));
      if (!hits.length) return null;
      return {
        index: point.index,
        text: point.text,
        coverage: round4(hits.length / (pointTerms.length || 1)),
        matched_terms: hits,
      };
    })
    .filter(Boolean);

  const qualified = matchedTerms.length >= MIN_MATCHED_TERMS
    && score >= threshold
    && matchedSegments.length >= 1;

  return {
    qualified,
    score: round4(score),
    matchedTerms,
    matchedSegments,
    matchedFactPoints,
  };
}

function sourceStatusOf(doc, checkSource) {
  const status = checkSourceReachability(doc, { checkSource });
  return {
    source_status: status,
    reachable: status.reachable,
    status: status.status,
    label: status.label,
    reason: status.reason,
    warnings: status.reachable ? [] : [UNREACHABLE_LABEL],
  };
}

function toHit(corpus, doc, scored, { threshold, queryTerms, factPoints, checkSource }) {
  const topSegments = scored.matchedSegments.slice(0, MAX_MATCHED_SEGMENTS);
  const citations = topSegments.map((segment) => resolveCitation(
    corpus,
    { stable_id: doc.stable_id, paragraph: segment.paragraph, quote: segment.text },
    { checkSource },
  ));
  const status = sourceStatusOf(doc, checkSource);
  const excerpt = topSegments[0]?.text ?? "";
  const basis = buildBasis({
    score: scored.score,
    threshold,
    matchedTerms: scored.matchedTerms,
    queryTerms,
    matchedSegmentCount: scored.matchedSegments.length,
    matchedSegments: topSegments,
    matchedFactPoints: scored.matchedFactPoints,
    factPoints,
  });
  const similarity = {
    score: scored.score,
    threshold,
    min_matched_terms: MIN_MATCHED_TERMS,
    matched_term_count: scored.matchedTerms.length,
    query_term_count: queryTerms.length,
    matched_terms: scored.matchedTerms,
    matched_segment_count: scored.matchedSegments.length,
    matched_segments: topSegments,
    matched_fact_points: scored.matchedFactPoints,
    basis,
  };
  return {
    stable_id: doc.stable_id,
    title: doc.title,
    score: scored.score,
    excerpt,
    similarity,
    matched_segments: topSegments,
    matched_fact_points: scored.matchedFactPoints,
    caliber: caliberView(doc),
    provenance: {
      source: doc.source,
      stable_id: doc.stable_id,
      as_of: doc.as_of,
    },
    citations,
    citation: citations[0] ?? null,
    ...status,
  };
}

function pickQuery(params) {
  const raw = params && typeof params === "object" ? params : {};
  const query = raw.query ?? raw.q ?? raw.facts ?? raw.fact_description ?? raw.factDescription ?? raw.description;
  if (isBlank(query)) {
    throw new SimilarCaseError("INVALID_QUERY", "事实描述不能为空（query/facts）");
  }
  const trimmed = String(query).trim();
  if (!extractTerms(trimmed).length) {
    throw new SimilarCaseError("INVALID_QUERY", "事实描述没有可匹配的事实要点词");
  }
  return trimmed;
}

/**
 * 按事实描述检索相似裁判文书。
 *
 * params: { query | q | facts | fact_description }
 * 返回：{ schema, query, threshold, min_matched_terms, total, hits,
 *         excluded_count, empty_state, corpus }
 *   - 只检索 doc_type === "case" 的裁判文书；
 *   - hits 每条带 similarity（含 matched_segments 命中事实段与 basis）与 provenance；
 *   - 零命中：hits=[] + empty_state（NO_SIMILAR_CASES / NO_CASE_DOCUMENTS），
 *     说明候选数/最高分/阈值，不放宽标准回填，不泄露被排除文书的标识。
 */
export function searchSimilarCases(corpusInput, params = {}, options = {}) {
  const query = pickQuery(params);
  const corpus = validateCorpus(corpusInput);
  const threshold = DEFAULT_THRESHOLD;
  const checkSource = options?.checkSource
    ?? options?.sourceChecker
    ?? params?.checkSource
    ?? params?.sourceChecker;

  const queryTerms = extractTerms(query);
  const factPoints = extractFactPoints(query);
  const caseDocs = corpus.documents.filter((doc) => doc.doc_type === "case");

  const scoredList = caseDocs.map((doc) => ({
    doc,
    scored: scoreCase(doc, queryTerms, factPoints, threshold),
  }));
  const hits = scoredList
    .filter(({ scored }) => scored.qualified)
    .sort((a, b) => (
      b.scored.score - a.scored.score
      || b.scored.matchedTerms.length - a.scored.matchedTerms.length
      || a.doc.stable_id.localeCompare(b.doc.stable_id)
    ))
    .map(({ doc, scored }) => toHit(corpus, doc, scored, {
      threshold,
      queryTerms,
      factPoints,
      checkSource,
    }));

  const excludedCount = scoredList.length - hits.length;

  let emptyState = null;
  if (hits.length === 0) {
    if (caseDocs.length === 0) {
      emptyState = {
        code: NO_CASE_DOCUMENTS,
        message: "语料中没有裁判文书（doc_type=case），无法做类案检索；不放宽到法条/政务文本凑数。",
        threshold,
        min_matched_terms: MIN_MATCHED_TERMS,
        candidate_count: 0,
        best_score: 0,
        best_matched_terms: 0,
        basis: `检索事实描述「${truncate(query, 60)}」；语料含 ${corpus.documents.length} 篇文书，其中裁判文书 0 篇`,
      };
    } else {
      const best = scoredList.reduce((acc, item) => (
        item.scored.score > acc.score
        || (item.scored.score === acc.score && item.scored.matchedTerms.length > acc.matched)
          ? { score: item.scored.score, matched: item.scored.matchedTerms.length }
          : acc
      ), { score: 0, matched: 0 });
      const tooFewTerms = best.matched < MIN_MATCHED_TERMS;
      const reason = tooFewTerms
        ? `最高命中事实要点词 ${best.matched} 个，少于下限 ${MIN_MATCHED_TERMS} 个`
        : `最高相似度 ${best.score.toFixed(2)} 低于阈值 ${threshold}`;
      emptyState = {
        code: NO_SIMILAR_CASES,
        message: `未找到达到相似度标准的裁判文书：语料共 ${caseDocs.length} 篇裁判文书，${reason}（阈值：相似度 ≥ ${threshold} 且命中事实要点词 ≥ ${MIN_MATCHED_TERMS} 个）；未放宽标准硬凑。`,
        threshold,
        min_matched_terms: MIN_MATCHED_TERMS,
        candidate_count: caseDocs.length,
        best_score: best.score,
        best_matched_terms: best.matched,
        basis: `检索事实描述「${truncate(query, 60)}」；候选裁判文书 ${caseDocs.length} 篇；${reason}；未放宽标准回填`,
      };
    }
  }

  return {
    schema: SCHEMA,
    query,
    threshold,
    min_matched_terms: MIN_MATCHED_TERMS,
    total: hits.length,
    hits,
    excluded_count: excludedCount,
    empty_state: emptyState,
    disclaimer: DISCLAIMER,
    boundary: boundaryDeclaration(),
    corpus: {
      name: corpus.name,
      as_of: corpus.as_of,
    },
  };
}

export default {
  SCHEMA,
  DEFAULT_THRESHOLD,
  MIN_MATCHED_TERMS,
  SimilarCaseError,
  extractTerms,
  extractFactPoints,
  searchSimilarCases,
};