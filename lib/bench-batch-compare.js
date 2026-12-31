// ── Bench batch comparison (us-bench-batch-compare) ─────────────────────────
//
// 评测负责人指定两批评测结果（verdict run / 批次），对照三件事：
//   1. rubric 版本 —— ruler 身份（rubric_name / ruler_key / ruler_digest；
//      或调用方显式给 rubric.version）；
//   2. 得分分布 —— 每单元得分率（0..1）的分桶计数 + 原始判定计数；
//   3. 逐单元变化 —— 每个单元的分数差与方向（仅当 rubric 版本相同）。
//
// 两条硬口径：
//   • rubric 版本不同 → `comparable: false`，`warning` 固定为
//     「跨版本，分数不可直接比」，`unit_changes` 为 null：两把尺子量出的
//     分数不是涨跌，不能静默给出「提升/下降」。
//   • rubric 版本相同 → 逐单元列出分数差与方向（up / down / same /
//     added / removed），不用单一总分掩盖结构差异——两批总分相同也可以
//     有涨有跌，这里必须逐单元可见。
//
// 口径门（us-bench-batch-provenance 上游）：
//   • 两批都记录了 model_version + prompt_fingerprint 且组合指纹相同 →
//     口径未变，差异来自被测对象，照常对照；
//   • 两批指纹不同（或口径记录不完整，无法证明同口径）→ 结果前置提示
//     「口径已变」并置 requires_confirmation=true；未显式确认前所有差异数
//     （逐单元 delta / 分桶 delta / 分布 delta）都置 null，不静默出数。
//     调用方显式传 `{ confirmProvenanceChange: true }` 后才出差异数，且提示
//     仍保留在结果里。
//
// 零 IO、零时钟：批次数据由调用方传入（`lib/bench-ops-client.js` 的
// verdict 读面，或测试/审计直接构造）。判定都是纯函数，可复算。
//
// 上游真实形状（law-bench-internal `src/bench/data_checks.py`）：
//   verdict detail 带 `criteria_results: [{criterion_id, title, verdict,
//   reasoning}]`，其中 data 通道的 criterion_id 是
//   `<namespace>/<external_key>::<checker>`（一个单元多个 checker），
//   verdict 为 `PASS` / `FAIL`（大写）；text 通道 verdict 为
//   `pass` / `fail` / `invalid`（小写）。两者都在这里归一化。

import {
  PROVENANCE_CHANGED_WARNING,
  normalizeBatchProvenance,
  provenanceComparison,
} from "./bench-batch-provenance.js";

export const BATCH_COMPARE_SCHEMA = "bench-batch-compare/v1";
/** 跨 rubric 版本的固定提示语——出现即不可直接比分数。 */
export const CROSS_VERSION_WARNING = "跨版本，分数不可直接比";
/** 跨领域调用（两批 domain 字段都有且不同）时的提示语。 */
export const CROSS_DOMAIN_WARNING = "跨领域，分数不可直接比";

const EPS = 1e-9;

/**
 * 得分率分桶。覆盖闭区间 [0, 1]：0 与 1 各占一桶，其余四段半开半闭，
 * 二元 PASS/FAIL 与 1/N 这类分数都能落到唯一桶里。
 */
const BUCKETS = Object.freeze([
  { key: "0", label: "0" },
  { key: "(0, 0.25]", label: "(0, 0.25]" },
  { key: "(0.25, 0.5]", label: "(0.25, 0.5]" },
  { key: "(0.5, 0.75]", label: "(0.5, 0.75]" },
  { key: "(0.75, 1)", label: "(0.75, 1)" },
  { key: "1", label: "1" },
]);

export function bucketLabels() {
  return BUCKETS.map((b) => b.label);
}

function bucketIndex(ratio) {
  const r = Math.min(1, Math.max(0, Number(ratio)));
  if (r <= EPS) return 0;
  if (r <= 0.25 + EPS) return 1;
  if (r <= 0.5 + EPS) return 2;
  if (r <= 0.75 + EPS) return 3;
  if (r < 1 - EPS) return 4;
  return 5;
}

function round(value, digits = 6) {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const factor = 10 ** digits;
  return Math.round(n * factor) / factor;
}

function numericOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function textOrNull(value) {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  return s || null;
}

function normalizedDigest(value) {
  const s = textOrNull(value);
  return s ? s.replace(/^sha256:/i, "").toLowerCase() : null;
}

export function verdictKind(value) {
  const s = String(value ?? "").trim().toLowerCase();
  if (s === "pass" || s === "passed" || s === "true" || s === "1") return "pass";
  if (s === "fail" || s === "failed" || s === "false" || s === "0") return "fail";
  if (s === "invalid") return "invalid";
  return "other";
}

function rubricIdentityOf(raw) {
  const nested = raw?.rubric && typeof raw.rubric === "object" ? raw.rubric : {};
  return {
    name: textOrNull(nested.name ?? raw?.rubric_name),
    version: textOrNull(nested.version ?? raw?.rubric_version),
    kind: textOrNull(nested.kind ?? raw?.ruler_kind),
    key: textOrNull(nested.key ?? raw?.ruler_key),
    digest: textOrNull(nested.digest ?? raw?.ruler_digest),
  };
}

function rubricLabel(identity) {
  const base = identity.name ?? identity.key ?? null;
  if (!base) return null;
  if (identity.version) return `${base}@${identity.version}`;
  return base;
}

function rubricView(identity) {
  return {
    name: identity.name,
    version: identity.version,
    kind: identity.kind,
    key: identity.key,
    digest: identity.digest,
    label: rubricLabel(identity),
  };
}

/**
 * 两把 rubric 是不是同一版本。
 *
 * 优先比 digest（ruler digest = rubric 内容的规范摘要；rubric 改一个判据
 * 就会变），两边都有 digest 时其余字段（name/key/version）也必须一致。
 * 没有 digest 时退回显式 `rubric_version`，再退回同名/同 key。任一侧有
 * digest/version 而另一侧没有 → 无法证明同版本，按不可比处理（fail closed）。
 */
export function sameRubricVersion(a, b) {
  const left = a ?? {};
  const right = b ?? {};
  const leftDigest = normalizedDigest(left.digest);
  const rightDigest = normalizedDigest(right.digest);
  const leftVersion = textOrNull(left.version);
  const rightVersion = textOrNull(right.version);
  const leftName = textOrNull(left.name);
  const rightName = textOrNull(right.name);
  const leftKey = textOrNull(left.key);
  const rightKey = textOrNull(right.key);

  const bothPresent = (x, y) => Boolean(x) && Boolean(y);
  const namesConflict = bothPresent(leftName, rightName) && leftName !== rightName;
  const keysConflict = bothPresent(leftKey, rightKey) && leftKey !== rightKey;
  const versionsConflict = bothPresent(leftVersion, rightVersion) && leftVersion !== rightVersion;

  if (leftDigest && rightDigest) {
    return leftDigest === rightDigest && !namesConflict && !keysConflict && !versionsConflict;
  }
  if (leftVersion && rightVersion) {
    return leftVersion === rightVersion && !namesConflict && !keysConflict;
  }
  // 只有一侧给出 digest/version：证据不足，不能宣称同版本。
  if (leftDigest || rightDigest || leftVersion || rightVersion) return false;

  const leftId = leftKey ?? leftName;
  const rightId = rightKey ?? rightName;
  return Boolean(leftId) && leftId === rightId;
}

function unitKeyOfRow(row, index) {
  const rawId = textOrNull(row?.unit ?? row?.unit_key ?? row?.criterion_id ?? row?.id);
  if (!rawId) return `unit-${index + 1}`;
  const sep = rawId.indexOf("::");
  return sep > 0 ? rawId.slice(0, sep) : rawId;
}

function normalizeExplicitUnit(raw, index) {
  const unit = textOrNull(raw?.unit ?? raw?.unit_key ?? raw?.id ?? raw?.key) ?? `unit-${index + 1}`;
  const score = numericOrNull(raw?.score ?? raw?.passed ?? raw?.n_passed);
  const maxScore = numericOrNull(raw?.max_score ?? raw?.max ?? raw?.total ?? raw?.n_criteria);
  let ratio = numericOrNull(raw?.ratio);
  if (ratio === null && score !== null && maxScore !== null && maxScore > 0) {
    ratio = score / maxScore;
  }
  return {
    unit,
    label: textOrNull(raw?.label ?? raw?.title) ?? unit,
    score,
    max_score: maxScore,
    ratio: ratio === null ? null : round(ratio),
    verdicts: null,
  };
}

function normalizeCriteriaUnits(criteriaResults) {
  const groups = new Map();
  for (let i = 0; i < criteriaResults.length; i += 1) {
    const row = criteriaResults[i];
    if (!row || typeof row !== "object") continue;
    const key = unitKeyOfRow(row, i);
    let group = groups.get(key);
    if (!group) {
      group = {
        unit: key,
        label: textOrNull(row.unit_label ?? row.label) ?? key,
        verdicts: { pass: 0, fail: 0, invalid: 0, other: 0 },
      };
      groups.set(key, group);
    }
    group.verdicts[verdictKind(row.verdict)] += 1;
  }
  const units = [];
  for (const group of groups.values()) {
    const { pass, fail, other } = group.verdicts;
    // invalid 与 kernel 的 n_criteria 口径一致：不计入分母（宁无效不假绿）。
    const judged = pass + fail + other;
    units.push({
      unit: group.unit,
      label: group.label,
      score: pass,
      max_score: judged,
      ratio: judged > 0 ? round(pass / judged) : null,
      verdicts: group.verdicts,
    });
  }
  return units;
}

/**
 * 把任意批次形状归一成 `{ id, domain, at, rubric, units }`。
 *
 * 接受两种单元来源：
 *   • `units: [{ unit|id, label?, score, max_score, ratio? }]` —— 显式批次；
 *   • `criteria_results: [{ criterion_id, title, verdict }]` —— 知验台 verdict
 *     detail 的真实落盘形状（按 `::` 前的单元键聚合，多 checker 合并成一个
 *     单元得分率）。
 */
export function normalizeBatch(raw) {
  if (!raw || typeof raw !== "object") {
    throw new TypeError("normalizeBatch expects a batch object");
  }
  const rubric = rubricIdentityOf(raw);
  let units;
  if (Array.isArray(raw.units)) {
    units = raw.units.map((u, i) => normalizeExplicitUnit(u, i));
  } else {
    const criteria = Array.isArray(raw.criteria_results)
      ? raw.criteria_results
      : Array.isArray(raw.criteriaResults)
        ? raw.criteriaResults
        : [];
    units = normalizeCriteriaUnits(criteria);
  }
  return {
    id: raw.id ?? raw.run_id ?? raw.batch_id ?? null,
    domain: textOrNull(raw.domain),
    at: textOrNull(raw.scored_at ?? raw.created_at ?? raw.completed_at ?? raw.at ?? raw.timestamp),
    rubric,
    provenance: normalizeBatchProvenance(raw),
    units,
  };
}

function distributionOf(units) {
  const buckets = BUCKETS.map((bucket) => ({ key: bucket.key, label: bucket.label, count: 0 }));
  let scored = 0;
  let ratioSum = 0;
  let hasVerdicts = false;
  const verdictCounts = { pass: 0, fail: 0, invalid: 0, other: 0 };
  for (const unit of units) {
    if (unit.verdicts) {
      hasVerdicts = true;
      for (const kind of Object.keys(verdictCounts)) verdictCounts[kind] += unit.verdicts[kind] ?? 0;
    }
    if (unit.ratio === null || unit.ratio === undefined) continue;
    buckets[bucketIndex(unit.ratio)].count += 1;
    scored += 1;
    ratioSum += Math.min(1, Math.max(0, unit.ratio));
  }
  return {
    n_units: units.length,
    n_scored_units: scored,
    n_unscored_units: units.length - scored,
    buckets,
    mean_ratio: scored > 0 ? round(ratioSum / scored) : null,
    verdict_counts: hasVerdicts ? verdictCounts : null,
  };
}

function deltaOf(left, right) {
  if (left === null || left === undefined || right === null || right === undefined) return null;
  return round(right - left);
}

function unitChangesOf(left, right) {
  const leftMap = new Map(left.units.map((u) => [u.unit, u]));
  const rightMap = new Map(right.units.map((u) => [u.unit, u]));
  const keys = [...new Set([...leftMap.keys(), ...rightMap.keys()])].sort();
  const summary = { up: 0, down: 0, same: 0, added: 0, removed: 0, total: keys.length };
  const changes = keys.map((key) => {
    const l = leftMap.get(key) ?? null;
    const r = rightMap.get(key) ?? null;
    const deltaScore = l && r ? deltaOf(l.score, r.score) : null;
    const deltaRatio = l && r ? deltaOf(l.ratio, r.ratio) : null;
    let direction;
    if (!l) direction = "added";
    else if (!r) direction = "removed";
    else if (deltaRatio !== null) direction = deltaRatio > EPS ? "up" : deltaRatio < -EPS ? "down" : "same";
    else if (deltaScore !== null) direction = deltaScore > EPS ? "up" : deltaScore < -EPS ? "down" : "same";
    else direction = "same";
    summary[direction] += 1;
    return {
      unit: key,
      label: (r ?? l).label ?? key,
      left: l ? { score: l.score, max_score: l.max_score, ratio: l.ratio } : null,
      right: r ? { score: r.score, max_score: r.max_score, ratio: r.ratio } : null,
      delta_score: deltaScore,
      delta_ratio: deltaRatio,
      direction,
    };
  });
  return { changes, summary };
}

function confirmationRequested(options) {
  if (!options || typeof options !== "object") return false;
  return (
    options.confirmProvenanceChange === true ||
    options.confirm_provenance_change === true
  );
}

/**
 * 对照两个批次。返回结构见文件头；`comparable=false` 时 `warning` 非空且
 * `unit_changes=null`，调用方不得把两把尺子的分数当涨跌。
 *
 * 口径门（acc-bench-pv-2）：provenance 指纹不同（或记录不完整）时，未显式
 * 传 `confirmProvenanceChange: true` 前结果 `requires_confirmation=true`、
 * `warning` 前置「口径已变」，且所有差异数（unit_changes / delta / 分桶
 * delta）为 null——不静默出差异数。显式确认后才出差异数，提示仍在。
 */
export function compareBatches(leftRaw, rightRaw, options = {}) {
  const left = normalizeBatch(leftRaw);
  const right = normalizeBatch(rightRaw);
  const provenance = provenanceComparison(leftRaw, rightRaw);
  const confirmed = confirmationRequested(options);
  const needsConfirmation = provenance.requires_confirmation;
  const gated = needsConfirmation && !confirmed;

  const sameRubric = sameRubricVersion(left.rubric, right.rubric);
  const sameDomain =
    left.domain && right.domain ? left.domain === right.domain : null;
  const comparable = gated ? false : sameRubric && sameDomain !== false;

  const warnings = [];
  if (provenance.warning) warnings.push(provenance.warning);
  if (!sameRubric) warnings.push(CROSS_VERSION_WARNING);
  else if (sameDomain === false) warnings.push(CROSS_DOMAIN_WARNING);
  const warning = warnings.length ? warnings.join("；") : null;

  const leftDist = distributionOf(left.units);
  const rightDist = distributionOf(right.units);
  const bucketComparison = BUCKETS.map((bucket, i) => ({
    label: bucket.label,
    left: leftDist.buckets[i].count,
    right: rightDist.buckets[i].count,
    // 口径门未确认前不出分桶差值（不静默出差异数）。
    delta: gated ? null : rightDist.buckets[i].count - leftDist.buckets[i].count,
  }));

  let verdictComparison = null;
  if (!gated && (leftDist.verdict_counts || rightDist.verdict_counts)) {
    verdictComparison = {};
    for (const kind of ["pass", "fail", "invalid", "other"]) {
      const l = leftDist.verdict_counts?.[kind] ?? 0;
      const r = rightDist.verdict_counts?.[kind] ?? 0;
      verdictComparison[kind] = { left: l, right: r, delta: r - l };
    }
  }

  const unitDiff = comparable ? unitChangesOf(left, right) : null;
  const scoreDelta = gated
    ? null
    : {
        n_units: rightDist.n_units - leftDist.n_units,
        mean_ratio: deltaOf(leftDist.mean_ratio, rightDist.mean_ratio),
        verdict_counts: verdictComparison,
      };

  return {
    schema: BATCH_COMPARE_SCHEMA,
    comparable,
    warning,
    provenance: {
      ...provenance,
      confirmed: needsConfirmation ? confirmed : null,
    },
    requires_confirmation: gated,
    provenance_confirmed: needsConfirmation ? confirmed : null,
    withheld: gated
      ? {
          reason: provenance.warning ?? PROVENANCE_CHANGED_WARNING,
          fields: [
            "score_distribution.delta",
            "score_distribution.buckets[].delta",
            "unit_changes",
            "unit_change_summary",
          ],
          confirm_with: "confirm_provenance_change",
        }
      : null,
    domain: { left: left.domain, right: right.domain, same: sameDomain },
    batches: {
      left: {
        id: left.id,
        at: left.at,
        domain: left.domain,
        rubric: rubricView(left.rubric),
        provenance: left.provenance,
      },
      right: {
        id: right.id,
        at: right.at,
        domain: right.domain,
        rubric: rubricView(right.rubric),
        provenance: right.provenance,
      },
    },
    rubric_versions: {
      same: sameRubric,
      left: rubricView(left.rubric),
      right: rubricView(right.rubric),
    },
    score_distribution: {
      left: leftDist,
      right: rightDist,
      buckets: bucketComparison,
      delta: scoreDelta,
    },
    unit_changes: unitDiff ? unitDiff.changes : null,
    unit_change_summary: unitDiff ? unitDiff.summary : null,
  };
}