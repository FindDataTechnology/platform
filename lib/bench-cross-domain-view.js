// ── 三域评测进度一表对比（product-blueprints/bench.yaml: us-bench-cross-domain-view）──
//
// 评测与研究者要在同一个视图里对比法律 / 政务 / 数据本体三域的最新评测进度：
// 每域取最近一批（按 created_at 倒序、id 倒序），按 domain 分组展示 score、
// n_passed、n_criteria，并派生 pass_rate / score_rate。三域行永远存在且字段
// 完全同构（同一套 PROGRESS_FIELDS），可以直接并排成一张表。
//
// 验收场景：
//   acc-bench-cross-1  pipeline_list 批次含 domain 标识；取三域最近各一批，
//                      按 domain 分组展示 score / n_passed / n_criteria，
//                      三域最新进度同屏可比，字段口径一致
//   acc-bench-cross-2  三域中某域暂无批次（如 gov 还没跑过）→ 渲染对比视图时
//                      该域显示「暂无批次」（status=no_batch / status_text），
//                      不报错、不空白、不阻塞其余两域的展示
//
// 诚实边界：
//   • 无 domain（或不认识的 domain）的批次行绝不猜进任何域，原样留在
//     `unassigned`（仍然可见）；
//   • 域内缺少的数值保持 null，不补 0（n_criteria=0 时 pass_rate 为 null 而非 NaN）；
//   • 隔离批次（us-bench-batch-quarantine）默认不参与「最新进度」：传入隔离
//     账本后，已被隔离的批次跳过并在该域行注明（excluded_quarantined / note），
//     复核撤销隔离的批次恢复参与最新一批的选择。

import {
  BENCH_DOMAINS,
  DOMAIN_LABELS,
  normalizeBatchRow,
  sortBatchesNewestFirst,
} from "./bench-batch-list.js";
import {
  canonicalBatchKey,
  listQuarantineStates,
  normalizeQuarantineLedger,
} from "./bench-batch-quarantine.js";

export const CROSS_DOMAIN_VIEW_SCHEMA = "bench-cross-domain-view/v1";

/** Exact display text for a domain that has no batch yet (acc-bench-cross-2). */
export const NO_BATCH_TEXT = "暂无批次";

/** Flat table columns every domain row carries — identical across all three. */
export const PROGRESS_FIELDS = Object.freeze([
  "domain",
  "label",
  "has_batch",
  "status",
  "status_text",
  "batch_id",
  "contract_type",
  "rubric_name",
  "score",
  "max_score",
  "n_passed",
  "n_criteria",
  "pass_rate",
  "score_rate",
  "created_at",
  "model_version",
  "prompt_fingerprint",
]);

function ratio(numerator, denominator) {
  if (numerator === null || denominator === null) return null;
  const n = Number(numerator);
  const d = Number(denominator);
  if (!Number.isFinite(n) || !Number.isFinite(d) || d <= 0) return null;
  const value = n / d;
  if (!Number.isFinite(value)) return null;
  return Math.round(value * 1e6) / 1e6;
}

function buildDomainRow(key, allRows, statusByKey) {
  const excluded = [];
  const included = [];
  for (const batch of allRows) {
    const batchKey = canonicalBatchKey(batch.id);
    const state = batchKey ? statusByKey.get(batchKey) : null;
    if (state?.quarantined) {
      excluded.push({
        batch_id: batch.id,
        reason: state.quarantine_reason,
        quarantined_at: state.quarantined_at,
      });
    } else {
      included.push(batch);
    }
  }
  const latest = included[0] ?? null;
  const hasBatch = latest !== null;
  const notes = [];
  if (excluded.length) {
    const ids = excluded.map((item) => `#${item.batch_id}`).join("、");
    const reasons = excluded.map((item) => item.reason).join("；");
    notes.push(`${DOMAIN_LABELS[key]}域最新进度已排除隔离批次 ${ids}：${reasons}`);
  }
  return {
    domain: key,
    label: DOMAIN_LABELS[key],
    has_batch: hasBatch,
    status: hasBatch ? "ready" : "no_batch",
    status_text: hasBatch ? null : NO_BATCH_TEXT,
    batch_id: hasBatch ? latest.id : null,
    contract_type: hasBatch ? latest.contract_type : null,
    rubric_name: hasBatch ? latest.rubric_name : null,
    score: hasBatch ? latest.score : null,
    max_score: hasBatch ? latest.max_score : null,
    n_passed: hasBatch ? latest.n_passed : null,
    n_criteria: hasBatch ? latest.n_criteria : null,
    pass_rate: hasBatch ? ratio(latest.n_passed, latest.n_criteria) : null,
    score_rate: hasBatch ? ratio(latest.score, latest.max_score) : null,
    created_at: hasBatch ? latest.created_at : null,
    model_version: hasBatch ? latest.model_version : null,
    prompt_fingerprint: hasBatch ? latest.prompt_fingerprint : null,
    latest_batch: hasBatch ? { ...latest } : null,
    excluded_quarantined: excluded,
    note: notes.length ? notes.join("；") : null,
  };
}

/**
 * Build the one-table three-domain progress comparison from pipeline_list rows.
 *
 * Always returns exactly three rows in BENCH_DOMAINS order (legal / gov /
 * ontology). Each row exposes the same PROGRESS_FIELDS; the latest batch per
 * domain supplies batch_id / score / max_score / n_passed / n_criteria and the
 * derived pass_rate / score_rate. A domain without any (non-quarantined) batch
 * gets status="no_batch", status_text="暂无批次", null metrics and
 * latest_batch=null — never an error or a missing row.
 *
 * Options:
 *   defaultDomain      explicit domain attribution for rows lacking one
 *                      (never overrides a row's own domain)
 *   quarantineLedger   quarantine ledger/events; actively quarantined batches
 *                      are skipped when picking the latest batch and annotated
 */
export function buildCrossDomainView(rawRows, options = {}) {
  if (!Array.isArray(rawRows)) {
    throw new TypeError("buildCrossDomainView expects an array of batch rows");
  }
  const defaultDomain = options?.defaultDomain ?? null;
  const ledger = normalizeQuarantineLedger(options?.quarantineLedger ?? []);
  const rows = sortBatchesNewestFirst(
    rawRows.map((raw) => normalizeBatchRow(raw, { defaultDomain })),
  );

  const statusByKey = new Map();
  for (const state of listQuarantineStates(ledger)) {
    statusByKey.set(state.batch_key, state);
  }

  const domainRows = BENCH_DOMAINS.map((key) =>
    buildDomainRow(
      key,
      rows.filter((row) => row.domain === key),
      statusByKey,
    ),
  );
  const domains = Object.fromEntries(
    domainRows.map((row) => [row.domain, row]),
  );
  const coveredDomains = domainRows
    .filter((row) => row.has_batch)
    .map((row) => row.domain);
  const missingDomains = domainRows
    .filter((row) => !row.has_batch)
    .map((row) => row.domain);
  const unassigned = rows.filter((row) => row.domain === null);
  const excludedQuarantinedCount = domainRows.reduce(
    (sum, row) => sum + row.excluded_quarantined.length,
    0,
  );

  return {
    schema: CROSS_DOMAIN_VIEW_SCHEMA,
    fields: [...PROGRESS_FIELDS],
    rows: domainRows,
    domains,
    total_domains: BENCH_DOMAINS.length,
    covered_count: coveredDomains.length,
    missing_count: missingDomains.length,
    covered_domains: coveredDomains,
    missing_domains: missingDomains,
    unassigned_count: unassigned.length,
    unassigned,
    total_rows: rows.length,
    excluded_quarantined_count: excludedQuarantinedCount,
  };
}

function formatNumber(value) {
  return value === null || value === undefined ? "-" : String(value);
}

function formatRate(value) {
  if (value === null || value === undefined) return "-";
  const pct = Math.round(Number(value) * 10000) / 100;
  return `${pct}%`;
}

function formatLatest(row) {
  if (!row.has_batch) return NO_BATCH_TEXT;
  const detail = [row.contract_type, row.rubric_name].filter(Boolean).join(" / ");
  return detail ? `#${row.batch_id} ${detail}` : `#${row.batch_id}`;
}

/**
 * Plain-text Markdown table for humans / notifications. A missing domain cell
 * shows the exact NO_BATCH_TEXT string (「暂无批次」).
 */
export function renderCrossDomainTable(view) {
  if (!view || !Array.isArray(view.rows)) {
    throw new TypeError("renderCrossDomainTable expects a cross-domain view");
  }
  const header =
    "| 领域 | 最新批次 | score | n_passed | n_criteria | 通过率 | 得分率 | 评测时间 |";
  const divider = "|---|---|---|---|---|---|---|---|";
  const lines = view.rows.map((row) => {
    const score = row.has_batch
      ? `${formatNumber(row.score)}/${formatNumber(row.max_score)}`
      : "-";
    return (
      `| ${row.label} | ${formatLatest(row)} | ${score} | ` +
      `${formatNumber(row.n_passed)} | ${formatNumber(row.n_criteria)} | ` +
      `${formatRate(row.pass_rate)} | ${formatRate(row.score_rate)} | ` +
      `${row.created_at ?? "-"} |`
    );
  });
  return [header, divider, ...lines].join("\n");
}