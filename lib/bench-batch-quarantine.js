// ── 评测批次隔离（product-blueprints/bench.yaml: us-bench-batch-quarantine）──
//
// 一次明显离群（rubric 配错、样例集错版）的批次被标记隔离后：
//   • 领域汇总自动把它排除并注明（excluded_count / quarantined 明细 / note），
//     数字不再被这一次坏批次抬歪；
//   • 批次本身与隔离理由保持可查：隔离账本是 append-only 的事件记录，
//     quarantined 明细里保留完整的批次行 + 隔离理由 + 时间 + 操作者；
//   • 复核撤销隔离（revoke）必须附理由，并追加一条 revoke 事件（非静默）：
//     汇总数字恢复包含该批，reinstated 明细同时保留原隔离理由与撤销记录。
//
// 纯函数、零 IO、零时钟：批次行与隔离账本都由调用方传入（落盘见
// lib/bench-quarantine-store.js）。账本事件按顺序追加，某批次的当前状态由
// 它最后一条事件决定：quarantine → 隔离中；revoke → 已撤销（恢复计入）。
//
// 验收场景：
//   acc-bench-q-1  给定一次离群批次；标记隔离并附理由 → 该域汇总数字不再含它；
//                  批次本身与隔离理由保持可查
//   acc-bench-q-2  给定被隔离的批次；对原批次发起复核撤销隔离 → 撤销有记录，
//                  汇总数字恢复含该批；撤销非静默（缺理由拒绝、事件保留、汇总注明）

import {
  BENCH_DOMAINS,
  DOMAIN_LABELS,
  canonicalDomain,
  normalizeBatchRow,
  sortBatchesNewestFirst,
} from "./bench-batch-list.js";

export const BATCH_QUARANTINE_SCHEMA = "bench-batch-quarantine/v1";
export const DOMAIN_SUMMARY_SCHEMA = "bench-domain-summary/v1";

export const QUARANTINE_ACTIONS = Object.freeze(["quarantine", "revoke"]);

/** Reason is mandatory on both directions: quarantine must say why, a review
 *  revoke must say why it is safe again — revocation is never silent. */
export const QUARANTINE_REASON_REQUIRED = "reason is required (non-empty)";

function textOrNull(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "object") return null;
  const s = String(value).trim();
  return s || null;
}

function quarantineError(code, message) {
  const err = new RangeError(message);
  err.code = code;
  return err;
}

/** Canonical batch identity used to match rows against ledger events. */
export function canonicalBatchKey(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") {
    return Number.isFinite(value) && value > 0 ? String(value) : null;
  }
  if (typeof value === "object") return null;
  const s = String(value).trim();
  return s || null;
}

function requireBatchKey(value, what = "batch_id") {
  const key = canonicalBatchKey(value);
  if (!key) {
    throw quarantineError("BATCH_ID_REQUIRED", `${what} is required (non-empty)`);
  }
  return key;
}

function requireReason(value, message = QUARANTINE_REASON_REQUIRED) {
  const s = textOrNull(value);
  if (!s) throw quarantineError("REASON_REQUIRED", message);
  return s;
}

function optionalDomain(value) {
  if (value === null || value === undefined || value === "") return null;
  const canonical = canonicalDomain(value);
  if (!canonical) {
    throw quarantineError(
      "UNKNOWN_DOMAIN",
      `unknown bench domain ${JSON.stringify(String(value))} ` +
        `(expected one of ${BENCH_DOMAINS.join(" / ")})`,
    );
  }
  return canonical;
}

function normalizeQuarantineEvent(raw, index) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new TypeError("quarantine ledger events must be objects");
  }
  const action = String(raw.action ?? "").trim().toLowerCase();
  if (!QUARANTINE_ACTIONS.includes(action)) {
    throw quarantineError(
      "INVALID_ACTION",
      `unknown quarantine action ${JSON.stringify(String(raw.action ?? ""))} ` +
        `(expected one of ${QUARANTINE_ACTIONS.join(" / ")})`,
    );
  }
  const rawId = raw.batch_id ?? raw.batchId ?? raw.batch_key ?? raw.batchKey ?? raw.id;
  const batchKey = requireBatchKey(rawId);
  const reasonValue =
    action === "quarantine"
      ? (raw.reason ?? raw.quarantine_reason ?? raw.quarantineReason ?? raw.note)
      : (raw.reason ??
        raw.review_reason ??
        raw.reviewReason ??
        raw.revoke_reason ??
        raw.revokeReason ??
        raw.note);
  const reason = requireReason(
    reasonValue,
    action === "quarantine"
      ? "quarantine requires a non-empty reason"
      : "revocation requires a non-empty review reason (撤销非静默)",
  );
  const domain = optionalDomain(raw.domain);
  const seqValue = Number(raw.seq);
  const seq =
    Number.isInteger(seqValue) && seqValue > 0 ? seqValue : index + 1;
  const reviewOfSeq = Number(raw.review_of_seq ?? raw.reviewOfSeq);
  return {
    seq,
    action,
    batch_id: rawId,
    batch_key: batchKey,
    domain,
    reason,
    at: textOrNull(raw.at ?? raw.created_at ?? raw.createdAt ?? raw.timestamp),
    actor: textOrNull(
      raw.actor ?? raw.by ?? raw.reviewed_by ?? raw.reviewedBy ?? raw.reviewer,
    ),
    review_of_seq:
      Number.isInteger(reviewOfSeq) && reviewOfSeq > 0 ? reviewOfSeq : null,
  };
}

/**
 * Normalise a quarantine ledger.
 *
 * Accepts `null` / an array of events / `{ schema, events }` and returns
 * `{ schema: BATCH_QUARANTINE_SCHEMA, events: [...] }` with contiguous `seq`
 * (array order is authoritative). Malformed events fail closed — silently
 * dropping a quarantine record would let a bad batch re-pollute the summary.
 */
export function normalizeQuarantineLedger(input) {
  let rawEvents;
  if (input === null || input === undefined) {
    rawEvents = [];
  } else if (Array.isArray(input)) {
    rawEvents = input;
  } else if (
    typeof input === "object" &&
    Array.isArray(input.events)
  ) {
    rawEvents = input.events;
  } else {
    throw new TypeError(
      "quarantine ledger must be an array of events or { events: [...] }",
    );
  }
  const events = rawEvents.map((raw, i) => normalizeQuarantineEvent(raw, i));
  // Re-index seq contiguously (append order is the audit order).
  const normalized = events.map((event, i) => ({ ...event, seq: i + 1 }));
  return {
    schema: BATCH_QUARANTINE_SCHEMA,
    events: normalized,
  };
}

function statusFromEvents(events, key) {
  const history = events.filter((event) => event.batch_key === key);
  if (history.length === 0) return null;
  const last = history[history.length - 1];
  const quarantined = last.action === "quarantine";
  let lastQuarantine = null;
  let lastRevoke = null;
  for (const event of history) {
    if (event.action === "quarantine") lastQuarantine = event;
    else lastRevoke = event;
  }
  return {
    batch_id: last.batch_id,
    batch_key: key,
    status: quarantined ? "quarantined" : "reinstated",
    quarantined,
    reinstated: !quarantined,
    ever_quarantined: true,
    // `reason` is the reason of the most recent event (what is currently in
    // force); the two directional reasons are also kept explicitly.
    reason: last.reason,
    quarantine_reason: lastQuarantine?.reason ?? null,
    quarantined_at: lastQuarantine?.at ?? null,
    quarantine_event: lastQuarantine,
    revoked: !quarantined,
    revocation_reason: lastRevoke?.reason ?? null,
    revoked_at: lastRevoke?.at ?? null,
    revocation_event: lastRevoke,
    domain: last.domain ?? lastQuarantine?.domain ?? null,
    events: history,
    last_event: last,
  };
}

function clearStatus(batchId, key) {
  return {
    batch_id: batchId,
    batch_key: key,
    status: "clear",
    quarantined: false,
    reinstated: false,
    ever_quarantined: false,
    reason: null,
    quarantine_reason: null,
    quarantined_at: null,
    quarantine_event: null,
    revoked: false,
    revocation_reason: null,
    revoked_at: null,
    revocation_event: null,
    domain: null,
    events: [],
    last_event: null,
  };
}

/**
 * The quarantine state of one batch (acc-bench-q-1 / q-2 query face).
 *
 * status:
 *   clear        never quarantined
 *   quarantined  active quarantine; excluded from domain summaries
 *   reinstated   quarantined then revoked by review; included again, and the
 *                history keeps both the original reason and the revocation
 */
export function quarantineStatusOf(ledgerInput, batchId) {
  const key = requireBatchKey(batchId);
  const ledger = normalizeQuarantineLedger(ledgerInput);
  return statusFromEvents(ledger.events, key) ?? clearStatus(batchId, key);
}

/** Alias named for read-batch-metadata callers. */
export const batchQuarantineStatus = quarantineStatusOf;

export function isBatchQuarantined(ledgerInput, batchId) {
  return quarantineStatusOf(ledgerInput, batchId).quarantined;
}

/** All batches touched by the ledger (active quarantines and reinstated ones). */
export function listQuarantineStates(ledgerInput) {
  const ledger = normalizeQuarantineLedger(ledgerInput);
  const keys = [];
  const seen = new Set();
  for (const event of ledger.events) {
    if (!seen.has(event.batch_key)) {
      seen.add(event.batch_key);
      keys.push(event.batch_key);
    }
  }
  return keys.map((key) => statusFromEvents(ledger.events, key)).filter(Boolean);
}

export function listQuarantinedBatches(ledgerInput) {
  return listQuarantineStates(ledgerInput).filter((state) => state.quarantined);
}

export function listQuarantineEvents(ledgerInput, batchId = null) {
  const ledger = normalizeQuarantineLedger(ledgerInput);
  if (batchId === null || batchId === undefined) return ledger.events;
  const key = requireBatchKey(batchId);
  return ledger.events.filter((event) => event.batch_key === key);
}

function appendEvent(ledgerInput, eventInput) {
  const ledger = normalizeQuarantineLedger(ledgerInput);
  const nextSeq = ledger.events.length + 1;
  const event = normalizeQuarantineEvent({ ...eventInput, seq: nextSeq }, nextSeq - 1);
  return {
    schema: BATCH_QUARANTINE_SCHEMA,
    events: [...ledger.events, event],
  };
}

/**
 * Mark one batch as quarantined with a mandatory reason (acc-bench-q-1).
 *
 * Append-only and non-mutating: returns the new ledger carrying a quarantine
 * event. Quarantining an already-quarantined batch is refused (revoke first)
 * so a second reason cannot silently overwrite the first.
 */
export function quarantineBatch(ledgerInput, input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("quarantineBatch expects an options object");
  }
  const batchId = input.batchId ?? input.batch_id ?? input.id;
  const key = requireBatchKey(batchId);
  const reason = requireReason(
    input.reason ?? input.note,
    "quarantine requires a non-empty reason",
  );
  const domain = optionalDomain(input.domain);
  const current = quarantineStatusOf(ledgerInput, batchId);
  if (current.quarantined) {
    throw quarantineError(
      "ALREADY_QUARANTINED",
      `batch ${key} is already quarantined — revoke the existing quarantine before re-marking it`,
    );
  }
  return appendEvent(ledgerInput, {
    action: "quarantine",
    batch_id: batchId,
    domain,
    reason,
    at: input.at ?? input.quarantined_at ?? input.quarantinedAt ?? null,
    actor: input.actor ?? input.by ?? null,
  });
}

export const markBatchQuarantined = quarantineBatch;

/**
 * Review and revoke a batch's quarantine (acc-bench-q-2).
 *
 * Requires the batch to be currently quarantined AND a non-empty review reason
 * ("撤销非静默"): the revoke event stays in the ledger forever, and the domain
 * summary annotates the reinstated batch with both reasons.
 */
export function revokeBatchQuarantine(ledgerInput, input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("revokeBatchQuarantine expects an options object");
  }
  const batchId = input.batchId ?? input.batch_id ?? input.id;
  const key = requireBatchKey(batchId);
  const reason = requireReason(
    input.reason ??
      input.review_reason ??
      input.reviewReason ??
      input.revoke_reason ??
      input.revokeReason ??
      input.note,
    "revocation requires a non-empty review reason (撤销非静默)",
  );
  const current = quarantineStatusOf(ledgerInput, batchId);
  if (!current.quarantined) {
    throw quarantineError(
      "NOT_QUARANTINED",
      `batch ${key} is not quarantined — nothing to revoke`,
    );
  }
  return appendEvent(ledgerInput, {
    action: "revoke",
    batch_id: current.batch_id ?? batchId,
    domain: optionalDomain(input.domain) ?? current.domain ?? null,
    reason,
    at: input.at ?? input.revoked_at ?? input.revokedAt ?? null,
    actor:
      input.actor ??
      input.reviewed_by ??
      input.reviewedBy ??
      input.reviewer ??
      input.by ??
      null,
    review_of_seq: current.quarantine_event?.seq ?? null,
  });
}

export const unquarantineBatch = revokeBatchQuarantine;

function round(value, digits = 6) {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const factor = 10 ** digits;
  return Math.round(n * factor) / factor;
}

function aggregateBatches(batches) {
  let nPassed = 0;
  let nCriteria = 0;
  let score = 0;
  let maxScore = 0;
  let ratioSum = 0;
  let ratioCount = 0;
  for (const batch of batches) {
    if (batch.n_passed !== null) nPassed += batch.n_passed;
    if (batch.n_criteria !== null) nCriteria += batch.n_criteria;
    if (batch.score !== null) score += batch.score;
    if (batch.max_score !== null) maxScore += batch.max_score;
    if (
      batch.score !== null &&
      batch.max_score !== null &&
      batch.max_score > 0
    ) {
      ratioSum += batch.score / batch.max_score;
      ratioCount += 1;
    }
  }
  return {
    batch_count: batches.length,
    n_passed: nPassed,
    n_criteria: nCriteria,
    pass_rate: nCriteria > 0 ? round(nPassed / nCriteria) : null,
    score,
    max_score: maxScore,
    score_rate: maxScore > 0 ? round(score / maxScore) : null,
    mean_score_ratio: ratioCount > 0 ? round(ratioSum / ratioCount) : null,
  };
}

function quarantinedDetail(batch, state) {
  return {
    batch: { ...batch },
    batch_id: batch.id,
    reason: state.quarantine_reason,
    quarantined_at: state.quarantined_at,
    actor: state.quarantine_event?.actor ?? null,
    event_seq: state.quarantine_event?.seq ?? null,
    status: "quarantined",
  };
}

function reinstatedDetail(batch, state) {
  return {
    batch: { ...batch },
    batch_id: batch.id,
    quarantine_reason: state.quarantine_reason,
    quarantined_at: state.quarantined_at,
    revocation_reason: state.revocation_reason,
    revoked_at: state.revoked_at,
    actor: state.revocation_event?.actor ?? null,
    event_seq: state.revocation_event?.seq ?? null,
    status: "reinstated",
    history: state.events,
  };
}

function annotationsFor(quarantined, reinstated, scopeLabel) {
  const out = [];
  for (const item of quarantined) {
    out.push(
      `${scopeLabel}已排除隔离批次 #${item.batch_id}：${item.reason}`,
    );
  }
  for (const item of reinstated) {
    out.push(
      `${scopeLabel}已恢复经复核撤销隔离的批次 #${item.batch_id}：` +
        `${item.revocation_reason}（原隔离理由：${item.quarantine_reason}）`,
    );
  }
  return out;
}

function buildDomainBucket(key, rows, statusByKey) {
  const allRows = rows.filter((row) => row.domain === key);
  const included = [];
  const quarantined = [];
  const reinstated = [];
  for (const row of allRows) {
    const rowKey = canonicalBatchKey(row.id);
    const state = rowKey ? statusByKey.get(rowKey) : null;
    if (state?.quarantined) {
      quarantined.push(quarantinedDetail(row, state));
    } else {
      included.push(row);
      if (state?.reinstated) reinstated.push(reinstatedDetail(row, state));
    }
  }
  const metrics = aggregateBatches(included);
  const annotations = annotationsFor(
    quarantined,
    reinstated,
    `${DOMAIN_LABELS[key]}域汇总`,
  );
  return {
    domain: key,
    label: DOMAIN_LABELS[key],
    ...metrics,
    excluded_count: quarantined.length,
    reinstated_count: reinstated.length,
    total_count: allRows.length,
    included_batch_ids: included.map((batch) => batch.id),
    excluded_batch_ids: quarantined.map((item) => item.batch_id),
    included: included.map((batch) => ({ ...batch })),
    quarantined,
    reinstated,
    annotations,
    note: annotations.length ? annotations.join("；") : null,
    latest_at: included[0]?.created_at ?? null,
    latest_id: included[0]?.id ?? null,
  };
}

/**
 * Domain summary that automatically excludes quarantined batches and notes why
 * (acc-bench-q-1), and restores a batch once its quarantine is revoked while
 * keeping the revocation visible (acc-bench-q-2).
 *
 * `rawRows` is the pipeline_list row shape (or any batch feed). Numbers
 * (`batch_count`, `n_passed`, `n_criteria`, `pass_rate`, `score`, `max_score`,
 * `score_rate`, `mean_score_ratio`) are computed ONLY over the included
 * (non-quarantined) batches of each domain. Every excluded batch stays
 * queryable in `domains[domain].quarantined` with its full row and reason;
 * every reinstated batch appears in `domains[domain].reinstated` with the
 * original quarantine reason and the review revocation record.
 *
 * All three domains are always present (legal / gov / ontology); rows without
 * a (known) domain stay visible under `unassigned` and are not mixed into any
 * domain's numbers. `quarantine.unmatched` surfaces active quarantines whose
 * batch id is not present in the supplied rows (the ledger still remembers
 * them). `quarantine.events` is the full append-only audit trail.
 */
export function summarizeBenchDomains(rawRows, ledgerInput = [], options = {}) {
  if (!Array.isArray(rawRows)) {
    throw new TypeError("summarizeBenchDomains expects an array of batch rows");
  }
  const defaultDomain = options.defaultDomain ?? null;
  const ledger = normalizeQuarantineLedger(ledgerInput);
  const rows = sortBatchesNewestFirst(
    rawRows.map((raw) => normalizeBatchRow(raw, { defaultDomain })),
  );

  const statusByKey = new Map();
  for (const state of listQuarantineStates(ledger)) {
    statusByKey.set(state.batch_key, state);
  }

  const domainBuckets = BENCH_DOMAINS.map((key) =>
    buildDomainBucket(key, rows, statusByKey),
  );
  const domains = Object.fromEntries(
    domainBuckets.map((bucket) => [bucket.domain, bucket]),
  );
  const groups = domainBuckets;

  // Totals over included rows of the three domains (not unassigned rows).
  const includedAssigned = domainBuckets.flatMap((bucket) => bucket.included);
  const totals = {
    ...aggregateBatches(includedAssigned),
    excluded_count: domainBuckets.reduce(
      (n, bucket) => n + bucket.excluded_count,
      0,
    ),
    reinstated_count: domainBuckets.reduce(
      (n, bucket) => n + bucket.reinstated_count,
      0,
    ),
  };

  // Rows with no (known) domain stay separate and are never guessed into one.
  const unassignedRows = rows.filter((row) => row.domain === null);
  const unassignedIncluded = [];
  const unassignedQuarantined = [];
  const unassignedReinstated = [];
  for (const row of unassignedRows) {
    const rowKey = canonicalBatchKey(row.id);
    const state = rowKey ? statusByKey.get(rowKey) : null;
    if (state?.quarantined) {
      unassignedQuarantined.push(quarantinedDetail(row, state));
    } else {
      unassignedIncluded.push(row);
      if (state?.reinstated) {
        unassignedReinstated.push(reinstatedDetail(row, state));
      }
    }
  }
  const unassignedAnnotations = annotationsFor(
    unassignedQuarantined,
    unassignedReinstated,
    "未归属批次汇总",
  );
  const unassigned = {
    batch_count: unassignedIncluded.length,
    excluded_count: unassignedQuarantined.length,
    reinstated_count: unassignedReinstated.length,
    total_count: unassignedRows.length,
    quarantined: unassignedQuarantined,
    reinstated: unassignedReinstated,
    annotations: unassignedAnnotations,
    note: unassignedAnnotations.length
      ? unassignedAnnotations.join("；")
      : null,
  };

  const states = listQuarantineStates(ledger);
  const rowKeys = new Set(
    rows.map((row) => canonicalBatchKey(row.id)).filter(Boolean),
  );
  const active = states.filter((state) => state.quarantined);
  const reinstatedStates = states.filter((state) => state.reinstated);
  const unmatched = active.filter((state) => !rowKeys.has(state.batch_key));

  const notes = [
    ...domainBuckets.flatMap((bucket) => bucket.annotations),
    ...unassignedAnnotations,
  ];

  return {
    schema: DOMAIN_SUMMARY_SCHEMA,
    domains,
    groups,
    totals,
    unassigned,
    quarantine: {
      active_count: active.length,
      reinstated_count: reinstatedStates.length,
      event_count: ledger.events.length,
      active: active.map((state) => ({ ...state })),
      reinstated: reinstatedStates.map((state) => ({ ...state })),
      unmatched: unmatched.map((state) => ({ ...state })),
      events: ledger.events.map((event) => ({ ...event })),
    },
    notes,
  };
}

/** Alias for callers that read "domain summary" directly. */
export const domainSummary = summarizeBenchDomains;