// ── 评测批次口径（product-blueprints/bench.yaml: us-bench-batch-provenance）──
//
// 每个已完成的评测批次都带「模型版本 + 提示词指纹」两样口径记录：
//
//   model_version        跑这批时用的模型版本（如 claude-sonnet-4-5-20250929）
//   prompt_fingerprint   这批所用提示词内容的指纹（sha256 摘要或平台登记的
//                        提示词内容指纹）
//
// 两批口径相同（fingerprint 相同），说明尺子和答题人没换——结果差异只能来自
// 被测对象（us-bench-batch-compare 的上游）。口径不同则「口径已变」：对比结果
// 必须先提示且要求显式确认，不能把差异数静默摆出来让人误读成模型涨跌。
//
// 零 IO、零时钟：只做归一化与纯计算，可复算。
//
// Honest boundary: 2026-12-27 实读 pipeline_list 的 6 条批次没有这两字段，
// 这里不猜、不补假值——缺失就是 null 且 complete=false（fingerprint=null）。
// 「没记录」和「记录为同一个值」是两件事：前者不能宣称同口径（fail closed，
// 只有两边都完整且指纹相等才 same=true）。
//
// 字段别名兼容几类落盘形状：顶层 snake_case / camelCase、或嵌在
// `provenance`（batch_provenance / batchProvenance）对象里；提示词指纹只认
// fingerprint / digest / hash / sha256 语义的字段，不拿 prompt_version 或
// prompt_id 冒充指纹。

import { createHash } from "node:crypto";

export const BATCH_PROVENANCE_SCHEMA = "bench-batch-provenance/v1";

/** Story contract (acc-bench-pv-1): every batch metadata carries both. */
export const PROVENANCE_FIELDS = Object.freeze(["model_version", "prompt_fingerprint"]);

/** 固定提示语：两批口径不同，对比结果必须前置这句并要求显式确认。 */
export const PROVENANCE_CHANGED_WARNING = "口径已变";
/** 至少一侧缺口径记录，无法证明同口径（不是「一样」，也不是「变了」）。 */
export const PROVENANCE_INCOMPLETE_WARNING = "口径记录不完整，无法确认同口径";

const MODEL_VERSION_KEYS = Object.freeze([
  "model_version",
  "modelVersion",
  "model",
  "model_name",
  "modelName",
]);

const PROMPT_FINGERPRINT_KEYS = Object.freeze([
  "prompt_fingerprint",
  "promptFingerprint",
  "prompt_digest",
  "promptDigest",
  "prompt_hash",
  "promptHash",
  "prompt_sha256",
  "promptSha256",
]);

function textOrNull(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "object") return null;
  const s = String(value).trim();
  return s || null;
}

function normalizedPromptFingerprint(value) {
  const s = textOrNull(value);
  if (!s) return null;
  const stripped = s.replace(/^sha256:/i, "").trim();
  if (!stripped) return null;
  // 十六进制摘要大小写不敏感；非十六进制（平台自定义指纹）保持原样。
  return /^[0-9a-fA-F]+$/.test(stripped) ? stripped.toLowerCase() : stripped;
}

function provenanceSourceOf(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const nestedCandidates = [raw.provenance, raw.batch_provenance, raw.batchProvenance];
  const nested = nestedCandidates.find(
    (candidate) => candidate && typeof candidate === "object" && !Array.isArray(candidate),
  ) ?? {};
  const pick = (keys) => {
    for (const key of keys) {
      const v = textOrNull(raw[key]);
      if (v) return v;
    }
    for (const key of keys) {
      const v = textOrNull(nested[key]);
      if (v) return v;
    }
    return null;
  };
  return {
    model_version: pick(MODEL_VERSION_KEYS),
    prompt_fingerprint: pick(PROMPT_FINGERPRINT_KEYS),
  };
}

/**
 * Canonical combined provenance fingerprint (sha256 of model_version +
 * prompt_fingerprint). Null unless BOTH halves are recorded — an incomplete
 * record proves nothing and must never collide with a complete one.
 */
export function provenanceFingerprint(provenance) {
  const modelVersion = textOrNull(provenance?.model_version ?? provenance?.modelVersion);
  const promptPrint = normalizedPromptFingerprint(
    provenance?.prompt_fingerprint ?? provenance?.promptFingerprint,
  );
  if (!modelVersion || !promptPrint) return null;
  return createHash("sha256")
    .update(`bench-batch-provenance:v1\n${modelVersion}\n${promptPrint}`)
    .digest("hex");
}

/**
 * Normalise one batch's provenance metadata (acc-bench-pv-1).
 *
 * Returns `{ model_version, prompt_fingerprint, fingerprint, complete, missing }`.
 * Missing fields stay null (never guessed) and `fingerprint` is null unless both
 * halves are present.
 */
export function normalizeBatchProvenance(raw) {
  const src = provenanceSourceOf(raw);
  const modelVersion = textOrNull(src.model_version);
  const promptFingerprint = normalizedPromptFingerprint(src.prompt_fingerprint);
  const missing = [];
  if (!modelVersion) missing.push("model_version");
  if (!promptFingerprint) missing.push("prompt_fingerprint");
  const complete = missing.length === 0;
  return {
    model_version: modelVersion,
    prompt_fingerprint: promptFingerprint,
    fingerprint: complete
      ? provenanceFingerprint({ model_version: modelVersion, prompt_fingerprint: promptFingerprint })
      : null,
    complete,
    missing,
  };
}

/** Alias with the story's verb: read a batch's provenance metadata. */
export const readBatchProvenance = normalizeBatchProvenance;

/**
 * Compare two batches' provenance metadata.
 *
 * status:
 *   same       both complete and combined fingerprint equal → difference comes
 *              from the evaluated subject (`difference_source: "subject"`)
 *   changed    both complete and fingerprints differ → 「口径已变」, explicit
 *              confirmation required before any diff numbers may be shown
 *   incomplete at least one side recorded something but not both halves →
 *              cannot prove same; fail closed (confirmation required)
 *   unrecorded neither side carries any provenance field → legacy rows, no
 *              provenance gate (preserves prior batch-compare behaviour)
 */
export function provenanceComparison(leftRaw, rightRaw) {
  const left = normalizeBatchProvenance(leftRaw);
  const right = normalizeBatchProvenance(rightRaw);
  const leftAny = Boolean(left.model_version || left.prompt_fingerprint);
  const rightAny = Boolean(right.model_version || right.prompt_fingerprint);

  let status;
  if (left.complete && right.complete) {
    status = left.fingerprint === right.fingerprint ? "same" : "changed";
  } else if (leftAny || rightAny) {
    status = "incomplete";
  } else {
    status = "unrecorded";
  }

  const bothComplete = left.complete && right.complete;
  const fieldSame = (a, b) => (bothComplete ? a === b : null);
  const changedFields = [];
  if (status === "changed") {
    if (left.model_version !== right.model_version) changedFields.push("model_version");
    if (left.prompt_fingerprint !== right.prompt_fingerprint) {
      changedFields.push("prompt_fingerprint");
    }
  }

  const warning =
    status === "changed"
      ? PROVENANCE_CHANGED_WARNING
      : status === "incomplete"
        ? PROVENANCE_INCOMPLETE_WARNING
        : null;

  return {
    schema: BATCH_PROVENANCE_SCHEMA,
    status,
    same: status === "same",
    verifiable: status === "same" || status === "changed",
    changed: status === "changed",
    requires_confirmation: status === "changed" || status === "incomplete",
    warning,
    difference_source:
      status === "same" ? "subject" : status === "changed" ? "provenance" : null,
    changed_fields: changedFields,
    left,
    right,
    fingerprint: {
      left: left.fingerprint,
      right: right.fingerprint,
      same: bothComplete ? left.fingerprint === right.fingerprint : null,
    },
    model_version: {
      left: left.model_version,
      right: right.model_version,
      same: fieldSame(left.model_version, right.model_version),
    },
    prompt_fingerprint: {
      left: left.prompt_fingerprint,
      right: right.prompt_fingerprint,
      same: fieldSame(left.prompt_fingerprint, right.prompt_fingerprint),
    },
  };
}

/** True only when both batches are complete and share one combined fingerprint. */
export function sameBatchProvenance(leftRaw, rightRaw) {
  return provenanceComparison(leftRaw, rightRaw).same;
}