// ── 法律文本按文书口径检索（product-blueprints/legal-text.yaml us-lt-caliber-retrieval）
//     + 结论带出处、引用可回链（us-lt-cited-conclusion）──
//
// 三个口径维度：
//   · 文书类型 doc_type —— 法条 / 判例 / 政务文本
//   · 层级 level       —— 国家级 / 省级 / 市级 / 县级（跨文书类型统一的层级词表）
//   · 时效 validity    —— 现行有效 / 已修改 / 已废止 / 已失效
//
// 纪律：
//   1. 严格按口径过滤：给了哪个口径就只回该口径内的命中，绝不在零命中时
//      放宽口径把别的结果补进来；
//   2. 口径过滤后零命中 → 返回空态（empty_state），说明「该口径下无结果」，
//      并把实际生效的口径原样带回；
//   3. 每条命中显式携带三口径维度（caliber.doc_type / level / validity + label）
//      与 provenance（source / stable_id / as_of）；
//   4. 非法口径取值如实报错（INVALID_FILTER），不静默忽略；
//   5. 入参同时接受扁平的 doc_type/level/validity 与同构的嵌套 caliber 对象
//      （同名顶层字段优先），返回的 top-level/empty_state.caliber 同构；
//   6. 每条命中附 citations（文档+段落+原文+回链）与 conclusion；语料来源缺失
//      或不可读时结论与引用都保留，显式标注「出处不可达」，不静默丢引用。

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  UNREACHABLE_LABEL,
  checkSourceReachability,
  citationsForDocument,
} from "./legal-text-citations.js";

export const SCHEMA = "legal-text-caliber/1";

export const DOC_TYPES = Object.freeze({
  statute: "法条",
  case: "判例",
  govdoc: "政务文本",
});

export const LEVELS = Object.freeze({
  national: "国家级",
  provincial: "省级",
  municipal: "市级",
  county: "县级",
});

export const VALIDITIES = Object.freeze({
  effective: "现行有效",
  amended: "已修改",
  repealed: "已废止",
  expired: "已失效",
});

export const CALIBER_PRESETS = Object.freeze({
  "effective-only": Object.freeze({
    label: "仅现行有效",
    caliber: Object.freeze({ validity: "effective" }),
  }),
});

const DOC_TYPE_ALIASES = Object.freeze({
  ...Object.fromEntries(Object.entries(DOC_TYPES).map(([code, label]) => [label, code])),
  "法条": "statute",
  "法律法规": "statute",
  "裁判文书": "case",
  "案例": "case",
  "指导案例": "case",
  "政务文件": "govdoc",
  "公文": "govdoc",
});

const LEVEL_ALIASES = Object.freeze({
  ...Object.fromEntries(Object.entries(LEVELS).map(([code, label]) => [label, code])),
  "最高": "national",
  "省": "provincial",
  "市": "municipal",
  "县": "county",
});

const VALIDITY_ALIASES = Object.freeze({
  ...Object.fromEntries(Object.entries(VALIDITIES).map(([code, label]) => [label, code])),
  "有效": "effective",
  "现行": "effective",
  "current": "effective",
  "仅现行有效": "effective",
  "已废止": "repealed",
  "废止": "repealed",
  "失效": "expired",
  "不再参照": "expired",
});

export class LegalTextCaliberError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "LegalTextCaliberError";
    this.code = code;
    Object.assign(this, extra);
  }
}

const isBlank = (value) => value === undefined || value === null || String(value).trim() === "";
const VALIDATED_CORPORA = new WeakSet();

function pickFromVocabulary(rawValue, table, aliases, field, label) {
  if (isBlank(rawValue)) return null;
  const key = String(rawValue).trim();
  const mapped = Object.prototype.hasOwnProperty.call(aliases, key) ? aliases[key] : key;
  if (!Object.prototype.hasOwnProperty.call(table, mapped)) {
    throw new LegalTextCaliberError(
      "INVALID_FILTER",
      `${label}（${field}）取值无效：${rawValue}；允许：${Object.keys(table).join(", ")}`,
      { field, value: rawValue, allowed: Object.keys(table) },
    );
  }
  return mapped;
}

/** 归一化并校验口径入参；返回 { doc_type, level, validity, preset }。 */
export function normalizeCaliber(input = {}) {
  const raw = input && typeof input === "object" ? input : {};
  const nested = raw.caliber && typeof raw.caliber === "object" && !Array.isArray(raw.caliber)
    ? raw.caliber
    : {};
  let preset = raw.preset ?? raw.caliber_preset ?? nested.preset ?? nested.caliber_preset ?? null;
  if (!isBlank(preset)) {
    const key = String(preset).trim();
    const id = key === CALIBER_PRESETS["effective-only"].label ? "effective-only" : key;
    if (!Object.prototype.hasOwnProperty.call(CALIBER_PRESETS, id)) {
      throw new LegalTextCaliberError(
        "INVALID_FILTER",
        `口径预设（preset）取值无效：${preset}；允许：${Object.keys(CALIBER_PRESETS).join(", ")}`,
        { field: "preset", value: preset, allowed: Object.keys(CALIBER_PRESETS) },
      );
    }
    preset = id;
  } else {
    preset = null;
  }

  const docType = pickFromVocabulary(
    raw.doc_type ?? raw.docType ?? nested.doc_type ?? nested.docType,
    DOC_TYPES,
    DOC_TYPE_ALIASES,
    "doc_type",
    "文书类型",
  );
  const level = pickFromVocabulary(raw.level ?? nested.level, LEVELS, LEVEL_ALIASES, "level", "层级");
  let validity = pickFromVocabulary(
    raw.validity ?? raw.status ?? nested.validity ?? nested.status,
    VALIDITIES,
    VALIDITY_ALIASES,
    "validity",
    "时效",
  );
  if (preset) {
    const presetValidity = CALIBER_PRESETS[preset].caliber.validity;
    if (validity && validity !== presetValidity) {
      throw new LegalTextCaliberError(
        "INVALID_FILTER",
        `口径预设「${CALIBER_PRESETS[preset].label}」与显式时效「${VALIDITIES[validity]}」冲突`,
        { field: "preset", value: preset },
      );
    }
    validity = presetValidity;
  }
  return { doc_type: docType, level, validity, preset };
}

/** 中文口径描述（空维度写「全部」）。 */
export function describeCaliber(caliber = {}) {
  return [
    `文书类型：${caliber.doc_type ? DOC_TYPES[caliber.doc_type] : "全部"}`,
    `层级：${caliber.level ? LEVELS[caliber.level] : "全部"}`,
    `时效：${caliber.validity ? VALIDITIES[caliber.validity] : "全部"}`,
  ].join("；");
}

/** 校验并归一化一份语料；任何一条缺字段或口径取值非法都抛 INVALID_CORPUS。 */
export function validateCorpus(raw) {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.documents) || raw.documents.length === 0) {
    throw new LegalTextCaliberError("INVALID_CORPUS", "语料必须是含非空 documents[] 的对象");
  }
  const documents = raw.documents.map((doc, i) => {
    if (!doc || typeof doc !== "object") {
      throw new LegalTextCaliberError("INVALID_CORPUS", `语料第 ${i + 1} 条不是对象`);
    }
    for (const [field, table, label] of [
      ["doc_type", DOC_TYPES, "文书类型"],
      ["level", LEVELS, "层级"],
      ["validity", VALIDITIES, "时效"],
    ]) {
      if (!Object.prototype.hasOwnProperty.call(table, doc[field])) {
        throw new LegalTextCaliberError(
          "INVALID_CORPUS",
          `语料第 ${i + 1} 条 ${label}（${field}）无效：${doc[field]}；允许：${Object.keys(table).join(", ")}`,
        );
      }
    }
    for (const field of ["stable_id", "title", "as_of"]) {
      if (typeof doc[field] !== "string" || !doc[field].trim()) {
        throw new LegalTextCaliberError("INVALID_CORPUS", `语料第 ${i + 1} 条缺非空字段 ${field}`);
      }
    }
    const declaredParagraphs = Array.isArray(doc.paragraphs)
      ? doc.paragraphs
        .map((entry) => (
          typeof entry === "string"
            ? entry
            : (entry && typeof entry === "object" ? (entry.text ?? entry.content ?? entry.quote) : null)
        ))
        .filter((entry) => typeof entry === "string" && entry.trim())
        .map((entry) => entry.trim())
      : [];
    const text = typeof doc.text === "string" && doc.text.trim()
      ? doc.text
      : declaredParagraphs.join("\n");
    if (!text.trim()) {
      throw new LegalTextCaliberError("INVALID_CORPUS", `语料第 ${i + 1} 条缺非空字段 text（或 paragraphs）`);
    }
    if (doc.source !== undefined && doc.source !== null && typeof doc.source !== "string") {
      throw new LegalTextCaliberError("INVALID_CORPUS", `语料第 ${i + 1} 条 source 必须是字符串或留空`);
    }
    const source = typeof doc.source === "string" && doc.source.trim() ? doc.source.trim() : null;
    return {
      ...doc,
      text,
      source,
      ...(declaredParagraphs.length ? { paragraphs: declaredParagraphs } : {}),
    };
  });
  const seenIds = new Set();
  for (const doc of documents) {
    const id = doc.stable_id.trim();
    if (seenIds.has(id)) {
      throw new LegalTextCaliberError("INVALID_CORPUS", `语料存在重复 stable_id：${id}`);
    }
    seenIds.add(id);
  }
  const normalized = {
    schema: typeof raw.schema === "string" && raw.schema.trim() ? raw.schema : "legal-text-corpus/v1",
    name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : "unnamed",
    as_of: typeof raw.as_of === "string" && raw.as_of.trim() ? raw.as_of.trim() : null,
    documents,
  };
  VALIDATED_CORPORA.add(normalized);
  return normalized;
}

/** 从 JSON 文件读一份语料；缺路径返回 null。 */
export function loadCorpusFile(filePath) {
  if (isBlank(filePath)) return null;
  const resolved = path.resolve(String(filePath));
  let raw;
  try {
    raw = JSON.parse(readFileSync(resolved, "utf8"));
  } catch (e) {
    throw new LegalTextCaliberError("INVALID_CORPUS", `语料文件不可读或不是合法 JSON：${resolved}（${e?.message ?? e}）`);
  }
  return validateCorpus(raw);
}

const DEFAULT_CORPUS_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "legal-text-corpus.json");

/** 内置样例句法文本语料（离线可跑；真实语料用 LEGAL_TEXT_CORPUS_FILE 覆盖）。 */
export function loadDefaultCorpus() {
  return loadCorpusFile(DEFAULT_CORPUS_FILE);
}

/** 口径词表（供 FilterBar / 调用方渲染选项）。 */
export function caliberVocabularies() {
  const options = (table) => Object.entries(table).map(([code, label]) => ({ code, label }));
  return {
    doc_types: options(DOC_TYPES),
    levels: options(LEVELS),
    validities: options(VALIDITIES),
    presets: Object.entries(CALIBER_PRESETS).map(([id, preset]) => ({
      id,
      label: preset.label,
      caliber: { ...preset.caliber },
    })),
  };
}

const EXCERPT_MAX = 200;
const EXCERPT_LEAD = 60;

/** 长文摘要围绕命中的词截取（不命中则取开头），保证摘要里能看到命中词。 */
function buildExcerpt(text, terms) {
  if (text.length <= EXCERPT_MAX) return text;
  const lower = text.toLowerCase();
  let matchAt = -1;
  for (const term of terms) {
    const idx = lower.indexOf(term);
    if (idx >= 0 && (matchAt < 0 || idx < matchAt)) matchAt = idx;
  }
  if (matchAt < 0) return `${text.slice(0, EXCERPT_MAX)}…`;
  const start = Math.max(0, matchAt - EXCERPT_LEAD);
  const end = Math.min(text.length, start + EXCERPT_MAX);
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}

function caliberView(caliber) {
  return {
    doc_type: caliber.doc_type,
    doc_type_label: caliber.doc_type ? DOC_TYPES[caliber.doc_type] : null,
    level: caliber.level,
    level_label: caliber.level ? LEVELS[caliber.level] : null,
    validity: caliber.validity,
    validity_label: caliber.validity ? VALIDITIES[caliber.validity] : null,
    preset: caliber.preset,
    preset_label: caliber.preset ? CALIBER_PRESETS[caliber.preset].label : null,
  };
}

function toHit(doc, terms = [], citationOptions = {}) {
  const excerpt = buildExcerpt(doc.text, terms);
  const citations = citationsForDocument(doc, { terms, ...citationOptions });
  const citation = citations[0] ?? null;
  const sourceStatus = citation?.source_status
    ?? checkSourceReachability(doc, citationOptions);
  const warnings = sourceStatus.reachable ? [] : [UNREACHABLE_LABEL];
  const conclusion = {
    id: doc.stable_id,
    title: doc.title,
    text: excerpt,
    citations,
    source_status: sourceStatus,
    reachable: sourceStatus.reachable,
    status: sourceStatus.status,
    label: sourceStatus.label,
    reason: sourceStatus.reason,
    warnings,
  };
  return {
    stable_id: doc.stable_id,
    title: doc.title,
    excerpt,
    caliber: {
      doc_type: doc.doc_type,
      doc_type_label: DOC_TYPES[doc.doc_type],
      level: doc.level,
      level_label: LEVELS[doc.level],
      validity: doc.validity,
      validity_label: VALIDITIES[doc.validity],
    },
    provenance: {
      source: doc.source,
      stable_id: doc.stable_id,
      as_of: doc.as_of,
    },
    conclusion,
    citations,
    citation,
    source_status: sourceStatus,
    reachable: sourceStatus.reachable,
    status: sourceStatus.status,
    label: sourceStatus.label,
    reason: sourceStatus.reason,
    warnings,
  };
}

/**
 * 按口径检索法律文本。
 *
 * params: { query|q?, doc_type?, level?, validity?|status?, preset? }
 * 返回：{ schema, query, caliber, total, hits, excluded_by_caliber, empty_state, corpus }
 *   - hits 每条含 caliber 三维度（code + label）与 provenance；
 *   - 口径过滤后零命中：hits=[] 且 empty_state.code="NO_RESULTS_UNDER_CALIBER"，
 *     excluded_by_caliber 只给数字，不放宽口径的结果内容。
 */
export function searchLegalText(corpusInput, params = {}, options = {}) {
  const corpus = VALIDATED_CORPORA.has(corpusInput) ? corpusInput : validateCorpus(corpusInput);
  const query = String(params?.query ?? params?.q ?? "").trim();
  const caliber = normalizeCaliber(params ?? {});
  const checkSource = options?.checkSource
    ?? options?.sourceChecker
    ?? params?.checkSource
    ?? params?.sourceChecker;
  const citationOptions = { checkSource };
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matchesQuery = (doc) => {
    if (!terms.length) return true;
    const haystack = `${doc.title}\n${doc.text}`.toLowerCase();
    return terms.every((term) => haystack.includes(term));
  };
  const queryHits = corpus.documents.filter(matchesQuery);
  const filtered = queryHits.filter((doc) => (
    (!caliber.doc_type || doc.doc_type === caliber.doc_type)
    && (!caliber.level || doc.level === caliber.level)
    && (!caliber.validity || doc.validity === caliber.validity)
  ));
  const hits = filtered.map((doc) => toHit(doc, terms, citationOptions));
  const activeCaliber = Boolean(caliber.doc_type || caliber.level || caliber.validity);
  const excludedByCaliber = queryHits.length - filtered.length;
  const caliberEcho = caliberView(caliber);

  let emptyState = null;
  if (hits.length === 0) {
    if (activeCaliber) {
      const note = excludedByCaliber > 0
        ? `（放宽口径本会命中 ${excludedByCaliber} 条，已按口径严格过滤，未混入）`
        : "";
      emptyState = {
        code: "NO_RESULTS_UNDER_CALIBER",
        message: `当前口径下无结果：${describeCaliber(caliber)}。${note}`,
        caliber: caliberEcho,
      };
    } else {
      emptyState = {
        code: "NO_RESULTS",
        message: query ? `没有命中：${query}` : "语料中没有可用文书",
        caliber: null,
      };
    }
  }

  return {
    schema: SCHEMA,
    query,
    caliber: caliberEcho,
    total: hits.length,
    hits,
    conclusions: hits,
    excluded_by_caliber: excludedByCaliber,
    empty_state: emptyState,
    corpus: {
      name: corpus.name,
      as_of: corpus.as_of,
    },
  };
}

export {
  SCHEMA as CITATION_SCHEMA,
  REACHABLE_LABEL,
  UNREACHABLE_LABEL,
  paragraphsOf,
  checkSourceReachability as checkCitationSource,
  citationsForDocument,
  resolveCitation,
  expandConclusionCitations,
  getDocumentBacklinkView,
} from "./legal-text-citations.js";

export default {
  SCHEMA,
  DOC_TYPES,
  LEVELS,
  VALIDITIES,
  CALIBER_PRESETS,
  LegalTextCaliberError,
  normalizeCaliber,
  describeCaliber,
  validateCorpus,
  loadCorpusFile,
  loadDefaultCorpus,
  caliberVocabularies,
  searchLegalText,
};