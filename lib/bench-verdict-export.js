// ── 评测批次判定导出（product-blueprints/bench.yaml: us-bench-verdict-export）──
//
// 评测团队要把一个已完成批次的逐条判定与总判定导出成机读 JSON 文件，供 CI 门与
// 报告直接消费（不靠截图）。输入是知验台 verdict detail 的真实落盘形状
// （lib/bench-ops-client.js 的 getVerdict / distribution verdicts/{id}）：
//   { id, subject_*, ruler_*, gate, outcome, provisional,
//     model_version, prompt_fingerprint,
//     criteria_results: [{ criterion_id, title, verdict, reasoning, artifacts? }] }
//
// 验收场景：
//   acc-bench-ve-1  已完成批次（含逐条判定）→ 导出产物含逐条判定与总判定，
//                   总判定由逐条聚合规则计算，不是另抄一个数
//   acc-bench-ve-2  含隔离条目的批次（us-bench-batch-quarantine 上游）→
//                   隔离条目进 `quarantined` 单独一节并注明原因，不进 `items`，
//                   也不进通过率分母
//
// 聚合规则（写进产物 overall.denominator_rule / aggregation_rule，可复算）：
//   • 分母 n_criteria = pass + fail + other（invalid 不计入分母，与
//     lib/bench-batch-compare.js 的 kernel 口径一致：宁无效不假绿）；
//   • 隔离条目整条排除，既不在 items，也不进任何计数与分母；
//   • 总判定 verdict：
//       fail         任一非隔离条目 FAIL（或无法识别的 other）
//       inconclusive 存在 INVALID，或分母为 0（无有效判定）
//       pass         其余（所有有效判定均 PASS）
//   • 若 verdict detail 自带 outcome（对端报告的总判定），保留在
//     overall.reported_outcome；与逐条聚合不一致时 matches_reported=false
//     并写入 warnings，但 overall.verdict 始终以逐条聚合为准。
//
// 隔离条目识别：
//   • 逐条标记：row.quarantined === true / row.status === "quarantined" /
//     row.quarantine_status === "quarantined" / row.quarantine 对象带状态；
//     原因必填（quarantine_reason / quarantineReason / quarantine.reason /
//     reason / note），缺原因 fail closed 抛 QUARANTINE_REASON_REQUIRED，
//     不静默导出无理由的隔离。
//   • 批次级隔离：options.quarantineLedger（us-bench-batch-quarantine 账本）
//     中该批处于隔离中 → 整批条目进 quarantined（quarantine_scope="batch"），
//     原因取账本隔离事件原因；账本撤销隔离后恢复计入 items。
//
// 零 IO、零时钟：纯函数；落盘见 lib/bench-verdict-export-store.js。

import { verdictKind } from "./bench-batch-compare.js";
import { normalizeBatchProvenance } from "./bench-batch-provenance.js";
import {
  canonicalBatchKey,
  quarantineStatusOf,
} from "./bench-batch-quarantine.js";

export const BATCH_VERDICT_EXPORT_SCHEMA = "bench-verdict-export/v1";

/** Denominator rule shared with the kernel / batch-compare convention. */
export const OVERALL_DENOMINATOR_RULE =
  "n_criteria = pass + fail + other (invalid and quarantined entries excluded)";

/** Overall verdict aggregation rule, written into the artifact for CI consumers. */
export const OVERALL_AGGREGATION_RULE =
  "fail if any non-quarantined item is FAIL/other; inconclusive if any INVALID or no judged items; pass only when all judged items PASS";

function textOrNull(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "object") return null;
  const s = String(value).trim();
  return s || null;
}

function flagIsTrue(value) {
  if (value === true || value === 1) return true;
  const s = textOrNull(value);
  return s ? s.toLowerCase() === "true" : false;
}

function round(value, digits = 6) {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const factor = 10 ** digits;
  return Math.round(n * factor) / factor;
}

function normalizeReportedOutcome(value) {
  const s = textOrNull(value)?.toLowerCase() ?? null;
  if (!s) return null;
  if (s === "pass" || s === "passed") return "pass";
  if (s === "fail" || s === "failed") return "fail";
  if (s === "inconclusive") return "inconclusive";
  return null;
}

function rawItemsOf(batch) {
  for (const key of [
    "criteria_results",
    "criteriaResults",
    "items",
    "criteria",
  ]) {
    if (Array.isArray(batch[key])) return batch[key];
  }
  return null;
}

function unitOfItem(id, raw) {
  const explicit = textOrNull(raw.unit ?? raw.unit_key ?? raw.unitKey);
  if (explicit) return explicit;
  const sep = id.indexOf("::");
  return sep > 0 ? id.slice(0, sep) : id;
}

function itemQuarantineOf(raw) {
  const nested =
    raw.quarantine &&
    typeof raw.quarantine === "object" &&
    !Array.isArray(raw.quarantine)
      ? raw.quarantine
      : null;
  const statusText = String(
    raw.status ??
      raw.quarantine_status ??
      raw.quarantineStatus ??
      nested?.status ??
      "",
  )
    .trim()
    .toLowerCase();
  const flagged =
    flagIsTrue(raw.quarantined) ||
    flagIsTrue(raw.is_quarantined) ||
    flagIsTrue(raw.isQuarantined) ||
    flagIsTrue(nested?.quarantined) ||
    statusText === "quarantined" ||
    statusText === "quarantine";
  if (!flagged) return null;
  const reason = textOrNull(
    raw.quarantine_reason ??
      raw.quarantineReason ??
      raw.quarantined_reason ??
      raw.quarantinedReason ??
      nested?.reason ??
      raw.reason ??
      raw.note,
  );
  if (!reason) {
    const err = new RangeError(
      `quarantined item ${JSON.stringify(raw.criterion_id ?? raw.id ?? null)} ` +
        "requires a non-empty quarantine reason",
    );
    err.code = "QUARANTINE_REASON_REQUIRED";
    throw err;
  }
  return {
    reason,
    quarantined_at: textOrNull(
      raw.quarantined_at ??
        raw.quarantine_at ??
        raw.quarantinedAt ??
        nested?.at,
    ),
    actor: textOrNull(
      raw.quarantined_by ?? raw.actor ?? nested?.actor ?? nested?.by,
    ),
  };
}

function normalizeItem(raw, index) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new TypeError(`criteria_results[${index}] must be an object`);
  }
  const id =
    textOrNull(
      raw.criterion_id ??
        raw.criterionId ??
        raw.id ??
        raw.key ??
        raw.unit ??
        raw.unit_key ??
        raw.unitKey,
    ) ?? `item-${index + 1}`;
  const verdictRaw = textOrNull(raw.verdict ?? raw.result ?? raw.outcome);
  const artifacts = raw.artifacts ?? raw.artifact_refs ?? raw.artifactRefs ?? null;
  return {
    index: index + 1,
    criterion_id: id,
    title: textOrNull(raw.title ?? raw.label ?? raw.name) ?? id,
    unit: unitOfItem(id, raw),
    verdict: verdictKind(verdictRaw),
    verdict_raw: verdictRaw,
    reasoning: textOrNull(
      raw.reasoning ?? raw.detail ?? raw.explanation ?? raw.message,
    ),
    artifacts: Array.isArray(artifacts)
      ? [...artifacts]
      : artifacts && typeof artifacts === "object"
        ? artifacts
        : null,
  };
}

function splitItems(batch, batchQuarantine) {
  const rawItems = rawItemsOf(batch);
  if (rawItems === null) {
    const err = new RangeError(
      "batch verdict has no criteria_results/items array — per-item verdicts are required for export",
    );
    err.code = "ITEMS_REQUIRED";
    throw err;
  }
  const items = [];
  const quarantined = [];
  rawItems.forEach((raw, index) => {
    const base = normalizeItem(raw, index);
    if (batchQuarantine) {
      quarantined.push({
        ...base,
        reason: batchQuarantine.reason,
        quarantined_at: batchQuarantine.quarantined_at,
        actor: batchQuarantine.actor,
        event_seq: batchQuarantine.event_seq,
        quarantine_scope: "batch",
      });
      return;
    }
    const itemQ = itemQuarantineOf(raw);
    if (itemQ) {
      quarantined.push({
        ...base,
        reason: itemQ.reason,
        quarantined_at: itemQ.quarantined_at,
        actor: itemQ.actor,
        quarantine_scope: "item",
      });
    } else {
      items.push(base);
    }
  });
  return { items, quarantined };
}

function batchQuarantineOf(options, batchId) {
  const ledger = options.quarantineLedger;
  if (ledger === undefined || ledger === null) return { active: null, summary: null };
  const key = canonicalBatchKey(options.batchId ?? options.batch_id ?? batchId);
  if (!key) return { active: null, summary: null };
  const state = quarantineStatusOf(ledger, key);
  if (state.quarantined) {
    const reason = state.quarantine_reason ?? state.reason;
    const summary = {
      status: "quarantined",
      batch_id: state.batch_id,
      reason,
      quarantined_at: state.quarantined_at,
      actor: state.quarantine_event?.actor ?? null,
      event_seq: state.quarantine_event?.seq ?? null,
      excluded_from_pass_rate: true,
    };
    return { active: summary, summary };
  }
  if (state.reinstated) {
    return {
      active: null,
      summary: {
        status: "reinstated",
        batch_id: state.batch_id,
        quarantine_reason: state.quarantine_reason,
        quarantined_at: state.quarantined_at,
        revocation_reason: state.revocation_reason,
        revoked_at: state.revoked_at,
        event_seq: state.revocation_event?.seq ?? null,
        excluded_from_pass_rate: false,
      },
    };
  }
  return { active: null, summary: null };
}

function aggregateItems(items) {
  const counts = { pass: 0, fail: 0, invalid: 0, other: 0 };
  for (const item of items) counts[item.verdict] += 1;
  const nPassed = counts.pass;
  const nCriteria = counts.pass + counts.fail + counts.other;
  const passRate = nCriteria > 0 ? round(nPassed / nCriteria) : null;
  let verdict;
  if (counts.fail > 0 || counts.other > 0) verdict = "fail";
  else if (counts.invalid > 0 || nCriteria === 0) verdict = "inconclusive";
  else verdict = "pass";
  return {
    verdict,
    counts,
    n_passed: nPassed,
    n_criteria: nCriteria,
    pass_rate: passRate,
  };
}

/**
 * Build the machine-readable export document for one completed batch.
 *
 * Returns a JSON-serialisable object:
 *   {
 *     schema, exported_at,
 *     batch: { id, domain, subject, rubric, gate, provisional,
 *              model_version, prompt_fingerprint, completed_at },
 *     overall: { verdict, verdict_source, reported_outcome, reported_verdict,
 *                matches_reported, counts, n_passed, n_criteria, pass_rate,
 *                n_items_total, n_items_included, n_quarantined,
 *                denominator_rule, aggregation_rule },
 *     items: [ { index, criterion_id, title, unit, verdict, verdict_raw,
 *                reasoning, artifacts } ],
 *     quarantined: { count, excluded_from_denominator, items: [...] },
 *     batch_quarantine, warnings
 *   }
 *
 * `overall.verdict` is always computed from the included per-item verdicts;
 * the peer-reported `outcome` is kept as `reported_outcome` and any mismatch is
 * surfaced in `warnings` (never silently copied over the aggregate).
 */
export function buildVerdictExport(rawBatch, options = {}) {
  if (!rawBatch || typeof rawBatch !== "object" || Array.isArray(rawBatch)) {
    throw new TypeError("buildVerdictExport expects a batch verdict object");
  }
  const opts = options && typeof options === "object" ? options : {};
  const batchId = rawBatch.id ?? rawBatch.run_id ?? rawBatch.batch_id ?? null;
  const batchQ = batchQuarantineOf(opts, batchId);
  const { items, quarantined } = splitItems(rawBatch, batchQ.active);
  const agg = aggregateItems(items);
  const reportedRaw = textOrNull(
    rawBatch.outcome ??
      rawBatch.overall_verdict ??
      rawBatch.overallVerdict,
  );
  const reported = normalizeReportedOutcome(reportedRaw);
  const matchesReported = reported ? reported === agg.verdict : null;
  const warnings = [];
  if (reportedRaw && !reported) {
    warnings.push(`无法识别的报告总判定：${reportedRaw}`);
  } else if (reported && reported !== agg.verdict) {
    warnings.push(
      `总判定与逐条聚合不一致：报告为 ${reported}，逐条聚合为 ${agg.verdict}`,
    );
  }
  const provenance = normalizeBatchProvenance(rawBatch);
  const nestedRubric =
    rawBatch.rubric && typeof rawBatch.rubric === "object" && !Array.isArray(rawBatch.rubric)
      ? rawBatch.rubric
      : {};

  return {
    schema: BATCH_VERDICT_EXPORT_SCHEMA,
    exported_at: textOrNull(opts.exportedAt ?? opts.exported_at),
    batch: {
      id: batchId,
      domain: textOrNull(rawBatch.domain),
      subject: {
        kind: textOrNull(rawBatch.subject_kind ?? rawBatch.subjectKind),
        key: textOrNull(rawBatch.subject_key ?? rawBatch.subjectKey),
        version: textOrNull(rawBatch.subject_version ?? rawBatch.subjectVersion),
      },
      rubric: {
        kind: textOrNull(
          rawBatch.ruler_kind ?? rawBatch.rubric_kind ?? nestedRubric.kind,
        ),
        key: textOrNull(
          rawBatch.ruler_key ?? rawBatch.rubric_key ?? nestedRubric.key,
        ),
        digest: textOrNull(
          rawBatch.ruler_digest ?? rawBatch.rubric_digest ?? nestedRubric.digest,
        ),
        name: textOrNull(
          rawBatch.rubric_name ?? nestedRubric.name,
        ),
        version: textOrNull(
          rawBatch.rubric_version ?? nestedRubric.version,
        ),
        ruling_domain_path: textOrNull(
          rawBatch.ruling_domain_path ?? rawBatch.rulingDomainPath,
        ),
      },
      gate: textOrNull(rawBatch.gate),
      provisional:
        typeof rawBatch.provisional === "boolean" ? rawBatch.provisional : null,
      model_version: provenance.model_version,
      prompt_fingerprint: provenance.prompt_fingerprint,
      completed_at: textOrNull(
        rawBatch.completed_at ??
          rawBatch.scored_at ??
          rawBatch.created_at ??
          rawBatch.at,
      ),
    },
    overall: {
      verdict: agg.verdict,
      verdict_source: "aggregated_from_items",
      reported_outcome: reportedRaw,
      reported_verdict: reported,
      matches_reported: matchesReported,
      counts: agg.counts,
      n_passed: agg.n_passed,
      n_criteria: agg.n_criteria,
      pass_rate: agg.pass_rate,
      n_items_total: items.length + quarantined.length,
      n_items_included: items.length,
      n_quarantined: quarantined.length,
      denominator_rule: OVERALL_DENOMINATOR_RULE,
      aggregation_rule: OVERALL_AGGREGATION_RULE,
    },
    items,
    quarantined: {
      count: quarantined.length,
      excluded_from_denominator: true,
      items: quarantined,
    },
    batch_quarantine: batchQ.summary,
    warnings,
  };
}

/** Alias matching the story verb. */
export const exportBatchVerdict = buildVerdictExport;

/** Serialise the export document to newline-terminated JSON. */
export function renderVerdictExportJson(document, { pretty = true } = {}) {
  if (!document || typeof document !== "object" || Array.isArray(document)) {
    throw new TypeError("renderVerdictExportJson expects an export document");
  }
  return `${JSON.stringify(document, null, pretty ? 2 : 0)}\n`;
}