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
//   7. 按时间效力筛选（us-st-time-validity）：语料可含同一法条的多历史版本
//      （version_group / effective_from / effective_to）；「仅现行有效」只回
//      现行版本，默认隐藏同组被替代的历史版本；include_historical=true 显式
//      取回历史版本并标注版本生效区间；语料未标注效力状态时归一化为 unknown
//      （「效力未知」），绝不默认当作现行有效，也不被「仅现行有效」命中。
//   8. 大结果集分页（us-st-large-result-paging）：命中超过单页上限时分页取回，
//      total 恒为全部命中数（不随页变化）；超出末页的页码返回空页、不报错、
//      不改总量；每页条目数稳定于生效的单页上限（请求超过 MAX_PAGE_SIZE 时封顶）。
//   9. 边界声明（us-st-not-legal-advice）：每次检索返回的结果信封都带机器可读的
//      disclaimer + boundary 字段（非法律意见 / 引用前需人工复核），不只写在文档页。

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  UNREACHABLE_LABEL,
  checkSourceReachability,
  citationsForDocument,
} from "./legal-text-citations.js";
import { DISCLAIMER, boundaryDeclaration } from "./legal-text-boundary.js";

export const SCHEMA = "legal-text-caliber/1";

/** 单页默认上限与硬上限（us-st-large-result-paging）。 */
export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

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
  unknown: "效力未知",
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
  "未知": "unknown",
  "未标注": "unknown",
  "unknown": "unknown",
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

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const isDateString = (value) => typeof value === "string" && DATE_RE.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));

function firstBlankFree(...values) {
  for (const value of values) {
    if (!isBlank(value)) return String(value).trim();
  }
  return null;
}

function normalizeValidityField(doc, index) {
  const raw = doc.validity;
  // 未标注效力状态不等于现行有效：归一化为 unknown（「效力未知」）。
  if (isBlank(raw)) return "unknown";
  const key = String(raw).trim();
  if (Object.prototype.hasOwnProperty.call(VALIDITIES, key)) return key;
  if (Object.prototype.hasOwnProperty.call(VALIDITY_ALIASES, key)) return VALIDITY_ALIASES[key];
  throw new LegalTextCaliberError(
    "INVALID_CORPUS",
    `语料第 ${index + 1} 条 时效（validity）无效：${raw}；允许：${Object.keys(VALIDITIES).join(", ")}（缺省记为 unknown/效力未知）`,
  );
}

function normalizeDateField(value, field, index) {
  if (isBlank(value)) return null;
  const text = String(value).trim();
  if (!isDateString(text)) {
    throw new LegalTextCaliberError(
      "INVALID_CORPUS",
      `语料第 ${index + 1} 条 ${field} 不是 YYYY-MM-DD 日期：${value}`,
    );
  }
  return text;
}

function normalizeVersionGroup(doc) {
  const explicit = firstBlankFree(
    doc.version_group,
    doc.provision_id,
    doc.article_id,
    doc.version_key,
    doc.law_article_id,
  );
  if (explicit) return explicit;
  const stableId = typeof doc.stable_id === "string" ? doc.stable_id.trim() : "";
  const at = stableId.indexOf("@");
  if (at > 0) return stableId.slice(0, at);
  const withoutVersionSuffix = stableId.replace(/[:#_-]v\d+$/i, "");
  if (withoutVersionSuffix !== stableId) return withoutVersionSuffix;
  // 同一「法条」按归一化标题兜底归组（去掉尾部括号版次说明）。
  if (doc.doc_type === "statute" && typeof doc.title === "string" && doc.title.trim()) {
    const normalizedTitle = doc.title
      .trim()
      .replace(/[（(][^）)]*(?:版|修订|\d{4}年?)[^）)]*[）)]\s*$/, "")
      .trim();
    if (normalizedTitle) return `title:${normalizedTitle}`;
  }
  return stableId;
}

/** 归一化 include_historical 开关（布尔或 true/false 字符串；非法取值报 INVALID_FILTER）。 */
export function normalizeIncludeHistorical(params = {}) {
  const raw = params && typeof params === "object" ? params : {};
  const nested = raw.caliber && typeof raw.caliber === "object" && !Array.isArray(raw.caliber)
    ? raw.caliber
    : {};
  const value = raw.include_historical
    ?? raw.includeHistorical
    ?? raw.include_history
    ?? raw.includeHistory
    ?? nested.include_historical
    ?? nested.includeHistorical;
  if (isBlank(value)) return false;
  if (typeof value === "boolean") return value;
  const text = String(value).trim().toLowerCase();
  if (["true", "1", "yes", "y", "on"].includes(text)) return true;
  if (["false", "0", "no", "n", "off"].includes(text)) return false;
  throw new LegalTextCaliberError(
    "INVALID_FILTER",
    `历史版本开关（include_historical）取值无效：${value}；允许：true, false`,
    { field: "include_historical", value, allowed: ["true", "false"] },
  );
}

/** 校验并归一化一份语料；缺字段或口径取值非法抛 INVALID_CORPUS（缺 validity 记为效力未知）。 */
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
    ]) {
      if (!Object.prototype.hasOwnProperty.call(table, doc[field])) {
        throw new LegalTextCaliberError(
          "INVALID_CORPUS",
          `语料第 ${i + 1} 条 ${label}（${field}）无效：${doc[field]}；允许：${Object.keys(table).join(", ")}`,
        );
      }
    }
    const validity = normalizeValidityField(doc, i);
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
    const effectiveFrom = normalizeDateField(
      doc.effective_from
        ?? doc.valid_from
        ?? doc.effective_start
        ?? doc.effective_range?.from
        ?? doc.effective_range?.start,
      "effective_from",
      i,
    );
    const effectiveTo = normalizeDateField(
      doc.effective_to
        ?? doc.valid_to
        ?? doc.effective_end
        ?? doc.effective_range?.to
        ?? doc.effective_range?.end,
      "effective_to",
      i,
    );
    if (effectiveFrom && effectiveTo && effectiveFrom > effectiveTo) {
      throw new LegalTextCaliberError(
        "INVALID_CORPUS",
        `语料第 ${i + 1} 条生效区间颠倒：${effectiveFrom} > ${effectiveTo}`,
      );
    }
    return {
      ...doc,
      text,
      source,
      validity,
      version_group: normalizeVersionGroup(doc),
      version_label: firstBlankFree(doc.version_label, doc.version, doc.edition),
      effective_from: effectiveFrom,
      effective_to: effectiveTo,
      superseded_by: firstBlankFree(doc.superseded_by, doc.supersededBy, doc.replaced_by),
      version_of: firstBlankFree(doc.version_of, doc.versionOf),
      ...(declaredParagraphs.length ? { paragraphs: declaredParagraphs } : {}),
    };
  });
  // version_of 指向已有稳定标识时归入其版本组（无对应文档时自身作为组）。
  const byStableId = new Map(documents.map((doc) => [doc.stable_id.trim(), doc]));
  for (const doc of documents) {
    if (!doc.version_of) continue;
    const target = byStableId.get(doc.version_of);
    if (target) doc.version_group = target.version_group;
    else doc.version_group = doc.version_of;
  }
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

function intervalLabel(from, to) {
  if (from && to) return `${from} 至 ${to}`;
  if (from) return `${from} 起`;
  if (to) return `至 ${to}`;
  return "未标注";
}

function withinEffectiveInterval(doc, asOf) {
  if (!asOf) return true;
  if (doc.effective_from && asOf < doc.effective_from) return false;
  if (doc.effective_to && asOf > doc.effective_to) return false;
  return true;
}

/** 解析同一法条的多历史版本的现行/历史状态（按 version_group 分组，语料 as_of 判区间）。 */
function resolveVersionStates(corpus) {
  const states = new Map();
  const groups = new Map();
  for (const doc of corpus.documents) {
    const key = doc.version_group || doc.stable_id;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(doc);
  }
  const corpusAsOf = isDateString(corpus.as_of) ? corpus.as_of : null;
  for (const [groupKey, docs] of groups.entries()) {
    const groupAsOf = corpusAsOf;
    const candidates = docs.filter((doc) => {
      if (doc.validity !== "effective" || doc.superseded_by) return false;
      const asOf = groupAsOf || (isDateString(doc.as_of) ? doc.as_of : null);
      return withinEffectiveInterval(doc, asOf);
    });
    // 同组多条现行有效候选：取生效起始日最新者（并列取较晚 as_of / 较晚条目）。
    let current = null;
    for (const doc of candidates) {
      if (!current) {
        current = doc;
        continue;
      }
      const docFrom = doc.effective_from ?? "";
      const curFrom = current.effective_from ?? "";
      if (docFrom > curFrom) current = doc;
      else if (docFrom === curFrom && (doc.as_of ?? "") >= (current.as_of ?? "")) current = doc;
    }
    for (const doc of docs) {
      const validKnown = doc.validity !== "unknown";
      const asOf = groupAsOf || (isDateString(doc.as_of) ? doc.as_of : null);
      const isCurrent = validKnown
        && doc.validity === "effective"
        && withinEffectiveInterval(doc, asOf)
        && !doc.superseded_by
        && doc === current;
      const supersededVersion = Boolean(doc.superseded_by) || (docs.length > 1 && validKnown && !isCurrent);
      const versionStatus = !validKnown ? "unknown" : (isCurrent ? "current" : "historical");
      states.set(doc.stable_id, {
        group: groupKey,
        is_current: isCurrent,
        is_historical: validKnown && !isCurrent,
        superseded_version: supersededVersion,
        version_status: versionStatus,
        current_stable_id: current ? current.stable_id : null,
        superseded_by: doc.superseded_by ?? (docs.length > 1 && !isCurrent && current ? current.stable_id : null),
      });
    }
  }
  return states;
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

function toHit(doc, terms = [], citationOptions = {}, versionState = {}) {
  const excerpt = buildExcerpt(doc.text, terms);
  const citations = citationsForDocument(doc, { terms, ...citationOptions });
  const citation = citations[0] ?? null;
  const sourceStatus = citation?.source_status
    ?? checkSourceReachability(doc, citationOptions);
  const warnings = sourceStatus.reachable ? [] : [UNREACHABLE_LABEL];
  const validityStatus = doc.validity ?? "unknown";
  const validityLabel = VALIDITIES[validityStatus] ?? VALIDITIES.unknown;
  const isCurrent = Boolean(versionState.is_current);
  const versionStatus = versionState.version_status
    ?? (validityStatus === "unknown" ? "unknown" : (isCurrent ? "current" : "historical"));
  const isHistorical = versionState.is_historical ?? (validityStatus !== "unknown" && !isCurrent);
  const effectiveFrom = doc.effective_from ?? null;
  const effectiveTo = doc.effective_to ?? null;
  const effectiveInterval = {
    from: effectiveFrom,
    to: effectiveTo,
    label: intervalLabel(effectiveFrom, effectiveTo),
  };
  const supersededBy = versionState.superseded_by ?? doc.superseded_by ?? null;
  const version = {
    group: doc.version_group ?? null,
    label: doc.version_label ?? null,
    status: versionStatus,
    is_current: isCurrent,
    is_historical: isHistorical,
    effective_from: effectiveFrom,
    effective_to: effectiveTo,
    effective_interval: effectiveInterval,
    superseded_by: supersededBy,
  };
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
      validity: validityStatus,
      validity_label: validityLabel,
      validity_status: validityStatus,
      validity_known: validityStatus !== "unknown",
    },
    validity_status: validityStatus,
    validity_label: validityLabel,
    validity: validityStatus,
    validity_known: validityStatus !== "unknown",
    is_current: isCurrent,
    current: isCurrent,
    version_status: versionStatus,
    is_historical: isHistorical,
    historical: isHistorical,
    effective_from: effectiveFrom,
    effective_to: effectiveTo,
    effective_interval: effectiveInterval,
    effective_range: effectiveInterval,
    version_group: doc.version_group ?? null,
    version_label: doc.version_label ?? null,
    superseded_by: supersededBy,
    version,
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

function parsePositiveInteger(value, field, label) {
  const text = String(value).trim();
  if (!/^\d+$/.test(text)) {
    throw new LegalTextCaliberError(
      "INVALID_PAGINATION",
      `${label}（${field}）必须是 >=1 的整数：${JSON.stringify(value)}`,
      { field, value },
    );
  }
  const n = Number(text);
  if (!Number.isSafeInteger(n) || n < 1) {
    throw new LegalTextCaliberError(
      "INVALID_PAGINATION",
      `${label}（${field}）必须是 >=1 的整数：${JSON.stringify(value)}`,
      { field, value },
    );
  }
  return n;
}

/** 归一化分页入参：page 从 1 起；page_size 默认 DEFAULT_PAGE_SIZE，超过 MAX_PAGE_SIZE 时封顶。 */
export function normalizePagination(params = {}) {
  const raw = params && typeof params === "object" ? params : {};
  const rawPage = raw.page ?? raw.page_no ?? raw.pageNo;
  const rawPageSize = raw.page_size ?? raw.pageSize ?? raw.limit ?? raw.per_page ?? raw.perPage;
  const page = isBlank(rawPage) ? 1 : parsePositiveInteger(rawPage, "page", "页码");
  const requestedPageSize = isBlank(rawPageSize)
    ? DEFAULT_PAGE_SIZE
    : parsePositiveInteger(rawPageSize, "page_size", "单页上限");
  const pageSize = Math.min(requestedPageSize, MAX_PAGE_SIZE);
  return {
    page,
    page_size: pageSize,
    requested_page_size: requestedPageSize,
    capped: requestedPageSize > MAX_PAGE_SIZE,
  };
}

/**
 * 按口径检索法律文本。
 *
 * params: { query|q?, doc_type?, level?, validity?|status?, preset?, page?, page_size?|pageSize?|limit? }
 * 返回：{ schema, query, caliber, total, page, page_size, total_pages, has_more, hits,
 *         conclusions, excluded_by_caliber, empty_state, corpus }
 *   - hits 每条含 caliber 三维度（code + label）与 provenance；
 *   - total 是口径过滤后的全部命中数，分页时保持不变（全量复核靠总页数+逐页取回）；
 *   - 每页条目数稳定于生效的单页上限（page_size，超过 MAX_PAGE_SIZE 时封顶）；
 *   - 超出末页的页码：hits=[]、has_more=false、不报错、total 不变、empty_state 不伪装成无结果；
 *   - 口径过滤后零命中：hits=[] 且 empty_state.code="NO_RESULTS_UNDER_CALIBER"，
 *     excluded_by_caliber 只给数字，不放宽口径的结果内容。
 */
export function searchLegalText(corpusInput, params = {}, options = {}) {
  const corpus = VALIDATED_CORPORA.has(corpusInput) ? corpusInput : validateCorpus(corpusInput);
  const query = String(params?.query ?? params?.q ?? "").trim();
  const caliber = normalizeCaliber(params ?? {});
  const includeHistorical = normalizeIncludeHistorical(params ?? {});
  const pagination = normalizePagination(params ?? {});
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
  const versionStates = resolveVersionStates(corpus);
  const stateOf = (doc) => versionStates.get(doc.stable_id) ?? {
    is_current: false,
    is_historical: doc.validity !== "unknown",
    superseded_version: false,
    version_status: doc.validity === "unknown" ? "unknown" : "historical",
    superseded_by: doc.superseded_by ?? null,
  };
  const matchesValidity = (doc) => {
    const state = stateOf(doc);
    if (!caliber.validity) {
      // 默认隐藏同组被替代的历史版本；显式 include_historical=true 才一并取回。
      if (state.superseded_version && !includeHistorical) return false;
      return true;
    }
    if (caliber.validity === "unknown") {
      return doc.validity === "unknown";
    }
    if (caliber.validity === "effective") {
      if (doc.validity === "effective" && state.is_current) return true;
      // 显式 include_historical：除现行版本外一并取回历史版本（效力未知不算现行，不混入）。
      if (includeHistorical && state.is_historical && doc.validity !== "unknown") return true;
      return false;
    }
    if (doc.validity === caliber.validity) return true;
    if (includeHistorical && state.is_historical && doc.validity !== "unknown") return true;
    return false;
  };
  const filtered = queryHits.filter((doc) => (
    (!caliber.doc_type || doc.doc_type === caliber.doc_type)
    && (!caliber.level || doc.level === caliber.level)
    && matchesValidity(doc)
  ));
  const total = filtered.length;
  const totalPages = Math.ceil(total / pagination.page_size);
  const start = (pagination.page - 1) * pagination.page_size;
  const pageDocs = filtered.slice(start, start + pagination.page_size);
  const hits = pageDocs.map((doc) => toHit(doc, terms, citationOptions, stateOf(doc)));
  const hasMore = start + hits.length < total;
  const activeCaliber = Boolean(caliber.doc_type || caliber.level || caliber.validity);
  const excludedByCaliber = queryHits.length - total;
  const caliberEcho = caliberView(caliber);

  let emptyState = null;
  if (total === 0) {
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
    include_historical: includeHistorical,
    total,
    page: pagination.page,
    page_size: pagination.page_size,
    total_pages: totalPages,
    has_more: hasMore,
    hits,
    conclusions: hits,
    excluded_by_caliber: excludedByCaliber,
    empty_state: emptyState,
    disclaimer: DISCLAIMER,
    boundary: boundaryDeclaration(),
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
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  LegalTextCaliberError,
  normalizeCaliber,
  normalizePagination,
  normalizeIncludeHistorical,
  describeCaliber,
  validateCorpus,
  loadCorpusFile,
  loadDefaultCorpus,
  caliberVocabularies,
  searchLegalText,
};