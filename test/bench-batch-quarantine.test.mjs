// bench 批次隔离（product-blueprints/bench.yaml: us-bench-batch-quarantine）测试
// Run: node --test test/bench-batch-quarantine.test.mjs
//
// 验收场景：
//   acc-bench-q-1  给定一次离群批次；标记隔离并附理由 → 该域汇总数字不再含它；
//                  批次本身与隔离理由保持可查
//   acc-bench-q-2  给定被隔离的批次；对原批次发起复核撤销隔离 → 撤销有记录，
//                  汇总数字恢复含该批；撤销非静默

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  BATCH_QUARANTINE_SCHEMA,
  DOMAIN_SUMMARY_SCHEMA,
  batchQuarantineStatus,
  canonicalBatchKey,
  domainSummary,
  isBatchQuarantined,
  listQuarantineEvents,
  listQuarantineStates,
  listQuarantinedBatches,
  markBatchQuarantined,
  normalizeQuarantineLedger,
  quarantineBatch,
  quarantineStatusOf,
  revokeBatchQuarantine,
  summarizeBenchDomains,
  unquarantineBatch,
} from "../lib/bench-batch-quarantine.js";
import {
  BENCH_QUARANTINE_LEDGER_ENV,
  getBatchQuarantineStatus,
  listStoredQuarantineStates,
  markBatchQuarantinedInStore,
  readQuarantineLedger,
  resolveQuarantineLedgerPath,
  revokeBatchQuarantineInStore,
  summarizeDomainsFromStore,
  writeQuarantineLedger,
} from "../lib/bench-quarantine-store.js";
import {
  toolBatchQuarantine,
  toolBatchQuarantineList,
  toolBatchQuarantineRevoke,
  toolDomainSummary,
} from "../server/bench-ops-mcp.js";

function domainRows() {
  return [
    {
      id: 16,
      contract_type: "sale",
      rubric_name: "contract_sale_v2",
      score: 10,
      max_score: 10,
      n_passed: 10,
      n_criteria: 10,
      domain: "legal",
      created_at: "2026-12-23T08:00:00Z",
    },
    {
      id: 14,
      contract_type: "sale",
      rubric_name: "contract_sale_v2",
      score: 0,
      max_score: 2,
      n_passed: 0,
      n_criteria: 2,
      domain: "legal",
      created_at: "2026-12-22T08:00:00Z",
    },
    {
      id: 11,
      contract_type: "sale",
      rubric_name: "contract_sale_v2",
      score: 1,
      max_score: 2,
      n_passed: 1,
      n_criteria: 2,
      domain: "legal",
      created_at: "2026-12-20T08:00:00Z",
    },
    {
      id: 12,
      contract_type: "gov-doc",
      rubric_name: "gov_doc_v1",
      score: 4,
      max_score: 5,
      n_passed: 4,
      n_criteria: 5,
      domain: "gov",
      created_at: "2026-12-21T08:00:00Z",
    },
    {
      id: 13,
      contract_type: "ontology",
      rubric_name: "ontology_v1",
      score: 3,
      max_score: 3,
      n_passed: 3,
      n_criteria: 3,
      domain: "data-ontology",
      created_at: "2026-12-19T08:00:00Z",
    },
    {
      id: 15,
      contract_type: "ontology",
      rubric_name: "ontology_v2",
      score: 2,
      max_score: 2,
      n_passed: 2,
      n_criteria: 2,
      domain: "ontology",
      created_at: "2026-12-18T08:00:00Z",
    },
  ];
}

const REASON = "rubric 配错：contract_sale_v2 把主体判据配成满分项，批次 16 明显离群";
const REVIEW_REASON = "复核：样例集已换回正确版本，原批次可重新计入";

function numbersOf(domain) {
  return {
    batch_count: domain.batch_count,
    n_passed: domain.n_passed,
    n_criteria: domain.n_criteria,
    pass_rate: domain.pass_rate,
    score: domain.score,
    max_score: domain.max_score,
    score_rate: domain.score_rate,
    mean_score_ratio: domain.mean_score_ratio,
    excluded_count: domain.excluded_count,
  };
}

// ── acc-bench-q-1：隔离并附理由 → 汇总排除、批次与理由可查 ──────────────────

test("acc-bench-q-1: 标记隔离并附理由后，该域汇总数字不再含离群批次", () => {
  const rows = domainRows();
  const before = summarizeBenchDomains(rows, []);
  assert.equal(before.schema, DOMAIN_SUMMARY_SCHEMA);
  assert.equal(before.domains.legal.batch_count, 3);
  assert.equal(before.domains.legal.n_passed, 11);
  assert.equal(before.domains.legal.n_criteria, 14);
  assert.equal(before.domains.legal.pass_rate, 0.785714);
  assert.equal(before.domains.legal.mean_score_ratio, 0.5);
  assert.equal(before.domains.legal.excluded_count, 0);
  assert.equal(before.domains.legal.note, null);

  const ledger = quarantineBatch([], {
    batchId: 16,
    domain: "legal",
    reason: REASON,
    at: "2026-12-28T08:00:00Z",
    actor: "eval-lead",
  });
  assert.equal(ledger.schema, BATCH_QUARANTINE_SCHEMA);
  assert.equal(ledger.events.length, 1);
  assert.equal(ledger.events[0].action, "quarantine");
  assert.equal(ledger.events[0].batch_id, 16);
  assert.equal(ledger.events[0].reason, REASON);

  // Non-mutating: the input ledger (empty) is untouched.
  assert.equal(isBatchQuarantined([], 16), false);

  const status = quarantineStatusOf(ledger, 16);
  assert.equal(status.status, "quarantined");
  assert.equal(status.quarantined, true);
  assert.equal(status.reinstated, false);
  assert.equal(status.quarantine_reason, REASON);
  assert.equal(status.quarantined_at, "2026-12-28T08:00:00Z");
  assert.equal(status.quarantine_event.actor, "eval-lead");
  assert.equal(status.events.length, 1);

  const after = summarizeBenchDomains(rows, ledger);
  // The legal domain numbers no longer contain batch 16 (10/10, pass 10/10).
  assert.equal(after.domains.legal.batch_count, 2);
  assert.equal(after.domains.legal.n_passed, 1);
  assert.equal(after.domains.legal.n_criteria, 4);
  assert.equal(after.domains.legal.pass_rate, 0.25);
  assert.equal(after.domains.legal.score, 1);
  assert.equal(after.domains.legal.max_score, 4);
  assert.equal(after.domains.legal.mean_score_ratio, 0.25);
  assert.deepEqual(after.domains.legal.included_batch_ids, [14, 11]);
  assert.deepEqual(after.domains.legal.excluded_batch_ids, [16]);
  assert.equal(after.domains.legal.excluded_count, 1);
  assert.notDeepEqual(
    numbersOf(after.domains.legal),
    numbersOf(before.domains.legal),
    "domain numbers must actually change once the outlier is excluded",
  );

  // Marked in the summary, with the reason visible.
  assert.equal(after.domains.legal.quarantined.length, 1);
  const excluded = after.domains.legal.quarantined[0];
  assert.equal(excluded.batch.id, 16);
  assert.equal(excluded.batch.contract_type, "sale");
  assert.equal(excluded.batch.rubric_name, "contract_sale_v2");
  assert.equal(excluded.batch.score, 10);
  assert.equal(excluded.batch.max_score, 10);
  assert.equal(excluded.batch.n_passed, 10);
  assert.equal(excluded.batch.n_criteria, 10);
  assert.equal(excluded.batch.domain, "legal");
  assert.equal(excluded.reason, REASON);
  assert.equal(excluded.quarantined_at, "2026-12-28T08:00:00Z");
  assert.equal(excluded.actor, "eval-lead");
  assert.equal(excluded.event_seq, 1);
  assert.match(after.domains.legal.note, /已排除隔离批次 #16/);
  assert.match(after.domains.legal.note, /rubric 配错/);
  assert.ok(after.notes.some((n) => /#16/.test(n) && n.includes(REASON)));

  // Other domains are untouched; totals drop exactly the excluded batch.
  assert.deepEqual(after.domains.gov, before.domains.gov);
  assert.deepEqual(after.domains.ontology, before.domains.ontology);
  assert.equal(after.totals.batch_count, before.totals.batch_count - 1);
  assert.equal(after.totals.excluded_count, 1);
  assert.equal(after.totals.n_passed, 20 - 10);
  assert.equal(after.totals.n_criteria, 24 - 10);

  // The ledger + summary keep the batch and reason queryable.
  assert.equal(after.quarantine.active_count, 1);
  assert.equal(after.quarantine.event_count, 1);
  assert.equal(after.quarantine.events[0].reason, REASON);
  assert.deepEqual(
    listQuarantinedBatches(ledger).map((s) => s.batch_id),
    [16],
  );
  assert.deepEqual(
    listQuarantineEvents(ledger, 16).map((e) => e.action),
    ["quarantine"],
  );
  assert.equal(domainSummary(rows, ledger).domains.legal.excluded_count, 1);
});

test("acc-bench-q-1: 隔离必须附理由，重复隔离被拒（不静默覆盖原因）", () => {
  const ledger = quarantineBatch([], { batchId: 16, reason: REASON });
  assert.throws(
    () => quarantineBatch([], { batchId: 16, reason: "   " }),
    (err) => err.code === "REASON_REQUIRED" && /non-empty reason/.test(err.message),
  );
  assert.throws(
    () => quarantineBatch([], { batchId: 16 }),
    (err) => err.code === "REASON_REQUIRED",
  );
  assert.throws(
    () => quarantineBatch([], { reason: "no batch id" }),
    (err) => err.code === "BATCH_ID_REQUIRED",
  );
  assert.throws(
    () => quarantineBatch(ledger, { batchId: 16, reason: "second reason" }),
    (err) => err.code === "ALREADY_QUARANTINED",
  );
  assert.throws(
    () => quarantineBatch([], { batchId: 16, reason: "ok", domain: "finance" }),
    (err) => err.code === "UNKNOWN_DOMAIN",
  );
  // Batch id matching is canonical across number/string ids.
  assert.equal(canonicalBatchKey(16), canonicalBatchKey("16"));
  const stringId = markBatchQuarantined([], { batchId: "14", reason: "rubric 错版" });
  assert.equal(isBatchQuarantined(stringId, 14), true);
  const summary = summarizeBenchDomains(domainRows(), stringId);
  assert.deepEqual(summary.domains.legal.excluded_batch_ids, [14]);
});

// ── acc-bench-q-2：复核撤销隔离 → 撤销有记录、汇总恢复、非静默 ───────────────

test("acc-bench-q-2: 复核撤销隔离有记录，汇总数字恢复含该批且注明撤销", () => {
  const rows = domainRows();
  const baseline = summarizeBenchDomains(rows, []);
  const quarantinedLedger = quarantineBatch([], {
    batchId: 16,
    domain: "legal",
    reason: REASON,
    at: "2026-12-28T08:00:00Z",
    actor: "eval-lead",
  });
  const whileQuarantined = summarizeBenchDomains(rows, quarantinedLedger);
  assert.equal(whileQuarantined.domains.legal.excluded_count, 1);

  const revokedLedger = revokeBatchQuarantine(quarantinedLedger, {
    batchId: 16,
    reason: REVIEW_REASON,
    actor: "reviewer",
    at: "2026-12-28T09:00:00Z",
  });
  // Append-only: the original quarantine record is kept, plus the revoke record.
  assert.equal(revokedLedger.events.length, 2);
  assert.equal(revokedLedger.events[0].action, "quarantine");
  assert.equal(revokedLedger.events[0].reason, REASON);
  assert.equal(revokedLedger.events[1].action, "revoke");
  assert.equal(revokedLedger.events[1].reason, REVIEW_REASON);
  assert.equal(revokedLedger.events[1].actor, "reviewer");
  assert.equal(revokedLedger.events[1].at, "2026-12-28T09:00:00Z");
  assert.equal(revokedLedger.events[1].review_of_seq, 1);

  const status = quarantineStatusOf(revokedLedger, 16);
  assert.equal(status.status, "reinstated");
  assert.equal(status.quarantined, false);
  assert.equal(status.reinstated, true);
  assert.equal(status.quarantine_reason, REASON);
  assert.equal(status.revocation_reason, REVIEW_REASON);
  assert.equal(status.revoked_at, "2026-12-28T09:00:00Z");
  assert.equal(status.revocation_event.actor, "reviewer");
  assert.deepEqual(
    status.events.map((e) => e.action),
    ["quarantine", "revoke"],
  );
  assert.equal(isBatchQuarantined(revokedLedger, 16), false);

  const restored = summarizeBenchDomains(rows, revokedLedger);
  // Summary numbers include batch 16 again, matching the pre-quarantine baseline.
  assert.deepEqual(
    numbersOf(restored.domains.legal),
    numbersOf(baseline.domains.legal),
  );
  assert.equal(restored.domains.legal.batch_count, 3);
  assert.equal(restored.domains.legal.n_passed, 11);
  assert.equal(restored.domains.legal.pass_rate, 0.785714);
  assert.equal(restored.domains.legal.excluded_count, 0);
  assert.deepEqual(restored.domains.legal.included_batch_ids, [16, 14, 11]);
  assert.equal(restored.totals.batch_count, baseline.totals.batch_count);
  assert.equal(restored.totals.n_passed, baseline.totals.n_passed);

  // Revocation is NOT silent: it stays in the summary and annotations.
  assert.equal(restored.quarantine.reinstated_count, 1);
  assert.equal(restored.quarantine.active_count, 0);
  assert.equal(restored.quarantine.event_count, 2);
  assert.deepEqual(
    restored.quarantine.events.map((e) => e.action),
    ["quarantine", "revoke"],
  );
  assert.equal(restored.domains.legal.reinstated.length, 1);
  const reinstated = restored.domains.legal.reinstated[0];
  assert.equal(reinstated.batch.id, 16);
  assert.equal(reinstated.quarantine_reason, REASON);
  assert.equal(reinstated.revocation_reason, REVIEW_REASON);
  assert.equal(reinstated.revoked_at, "2026-12-28T09:00:00Z");
  assert.equal(reinstated.actor, "reviewer");
  assert.equal(reinstated.history.length, 2);
  assert.match(restored.domains.legal.note, /已恢复经复核撤销隔离的批次 #16/);
  assert.match(restored.domains.legal.note, /复核：样例集已换回正确版本/);
  assert.match(restored.domains.legal.note, /原隔离理由/);
  assert.equal(restored.domains.legal.quarantined.length, 0);
});

test("acc-bench-q-2: 撤销非静默——缺理由/非隔离批次/重复撤销都拒绝", () => {
  const quarantined = quarantineBatch([], {
    batchId: 16,
    domain: "legal",
    reason: REASON,
  });

  assert.throws(
    () => revokeBatchQuarantine(quarantined, { batchId: 16, reason: "  " }),
    (err) => err.code === "REASON_REQUIRED" && /review reason/.test(err.message),
  );
  assert.throws(
    () => revokeBatchQuarantine(quarantined, { batchId: 16 }),
    (err) => err.code === "REASON_REQUIRED",
  );
  assert.throws(
    () => revokeBatchQuarantine([], { batchId: 16, reason: REVIEW_REASON }),
    (err) => err.code === "NOT_QUARANTINED",
  );

  const revoked = revokeBatchQuarantine(quarantined, {
    batchId: 16,
    review_reason: REVIEW_REASON,
    reviewed_by: "reviewer",
  });
  assert.equal(revoked.events[1].reason, REVIEW_REASON);
  assert.equal(revoked.events[1].actor, "reviewer");
  // Second revoke must not silently append another revocation.
  assert.throws(
    () => revokeBatchQuarantine(revoked, { batchId: 16, reason: "again" }),
    (err) => err.code === "NOT_QUARANTINED",
  );
  // Alias exports stay wired.
  assert.equal(unquarantineBatch, revokeBatchQuarantine);
  assert.equal(batchQuarantineStatus, quarantineStatusOf);

  // Re-quarantining after revocation is a new, fully recorded cycle.
  const again = quarantineBatch(revoked, {
    batchId: 16,
    reason: "复查发现同类错版仍在",
  });
  assert.equal(again.events.length, 3);
  const state = quarantineStatusOf(again, 16);
  assert.equal(state.status, "quarantined");
  assert.equal(state.quarantine_reason, "复查发现同类错版仍在");
  assert.deepEqual(
    again.events.map((e) => e.action),
    ["quarantine", "revoke", "quarantine"],
  );
});

// ── 域隔离/未归属/未匹配/账本规范化 ──────────────────────────────────────────

test("隔离只影响该域；未归属行与未匹配账本不混入域汇总但保持可见", () => {
  const rows = [
    ...domainRows(),
    {
      id: 99,
      contract_type: "sale",
      rubric_name: "contract_sale_v2",
      score: 3,
      max_score: 3,
      n_passed: 3,
      n_criteria: 3,
      created_at: "2026-12-24T08:00:00Z",
    },
  ];
  const baseline = summarizeBenchDomains(rows, []);

  // Quarantine an unassigned row + an id absent from the feed.
  let ledger = quarantineBatch([], {
    batchId: 99,
    reason: "无 domain 的样例集错版",
  });
  ledger = quarantineBatch(ledger, {
    batchId: 404,
    domain: "legal",
    reason: "批次已滚出本次 pipeline_list，但隔离记录必须保留",
  });
  const summary = summarizeBenchDomains(rows, ledger);

  // Domain numbers unchanged: neither row belongs to a domain bucket.
  assert.deepEqual(
    numbersOf(summary.domains.legal),
    numbersOf(baseline.domains.legal),
  );
  assert.deepEqual(
    numbersOf(summary.domains.gov),
    numbersOf(baseline.domains.gov),
  );
  assert.deepEqual(
    numbersOf(summary.domains.ontology),
    numbersOf(baseline.domains.ontology),
  );
  assert.equal(summary.unassigned.total_count, 1);
  assert.equal(summary.unassigned.excluded_count, 1);
  assert.equal(summary.unassigned.quarantined[0].batch.id, 99);
  assert.equal(summary.unassigned.quarantined[0].reason, "无 domain 的样例集错版");
  assert.match(summary.unassigned.note, /#99/);

  // The unmatched quarantine is surfaced, never silently dropped.
  assert.equal(summary.quarantine.active_count, 2);
  assert.deepEqual(
    summary.quarantine.unmatched.map((s) => s.batch_id),
    [404],
  );
  assert.equal(
    summary.quarantine.unmatched[0].quarantine_reason,
    "批次已滚出本次 pipeline_list，但隔离记录必须保留",
  );
  assert.equal(summary.notes.length, 1);
  assert.match(summary.notes[0], /#99/);

  // Whole states list stays queryable for both.
  assert.deepEqual(
    listQuarantineStates(ledger).map((s) => s.batch_id),
    [99, 404],
  );
});

test("隔离账本规范化 fail-closed（坏输入不静默丢隔离记录）", () => {
  assert.deepEqual(normalizeQuarantineLedger(null), {
    schema: BATCH_QUARANTINE_SCHEMA,
    events: [],
  });
  assert.deepEqual(normalizeQuarantineLedger([]), {
    schema: BATCH_QUARANTINE_SCHEMA,
    events: [],
  });
  const ledger = quarantineBatch([], { batchId: 16, reason: REASON });
  assert.deepEqual(normalizeQuarantineLedger(ledger.events), ledger);

  // Re-indexes contiguous seq in array order.
  const reindexed = normalizeQuarantineLedger({
    events: [
      { action: "quarantine", batch_id: 7, reason: "a", seq: 10 },
      { action: "revoke", batch_id: 7, reason: "b", seq: 20 },
    ],
  });
  assert.deepEqual(reindexed.events.map((e) => e.seq), [1, 2]);

  assert.throws(() => normalizeQuarantineLedger({ nope: true }), TypeError);
  assert.throws(() => normalizeQuarantineLedger("bad"), TypeError);
  assert.throws(
    () => normalizeQuarantineLedger([{ action: "delete", batch_id: 1, reason: "x" }]),
    (err) => err.code === "INVALID_ACTION",
  );
  assert.throws(
    () => normalizeQuarantineLedger([{ action: "quarantine", batch_id: 1 }]),
    (err) => err.code === "REASON_REQUIRED",
  );
  assert.throws(
    () => normalizeQuarantineLedger([{ action: "quarantine", reason: "x" }]),
    (err) => err.code === "BATCH_ID_REQUIRED",
  );
  assert.throws(() => summarizeBenchDomains("bad", ledger), TypeError);
});

// ── 落盘账本：隔离/撤销可跨调用查询，损坏账本 fail-closed ────────────────────

test("store: 隔离与撤销落盘为 append-only 账本，批次与理由跨调用可查", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bench-quarantine-"));
  try {
    const ledgerPath = path.join(dir, "state", "bench-batch-quarantine.json");
    const opts = { path: ledgerPath };

    // Missing file = real empty ledger.
    const empty = readQuarantineLedger(opts);
    assert.equal(empty.schema, BATCH_QUARANTINE_SCHEMA);
    assert.equal(empty.events.length, 0);
    assert.equal(getBatchQuarantineStatus(16, opts).status, "clear");

    const marked = markBatchQuarantinedInStore(
      { batchId: 16, domain: "legal", reason: REASON, actor: "eval-lead", at: "2026-12-28T08:00:00Z" },
      opts,
    );
    assert.equal(marked.event.action, "quarantine");
    assert.equal(marked.status.status, "quarantined");
    assert.equal(marked.path, path.resolve(ledgerPath));
    assert.equal(fs.existsSync(ledgerPath), true);
    const onDisk = JSON.parse(fs.readFileSync(ledgerPath, "utf8"));
    assert.equal(onDisk.schema, BATCH_QUARANTINE_SCHEMA);
    assert.equal(onDisk.events.length, 1);
    assert.equal(onDisk.events[0].reason, REASON);

    // Re-read from disk in a fresh call: the batch + reason are still queryable.
    const stored = getBatchQuarantineStatus(16, opts);
    assert.equal(stored.quarantined, true);
    assert.equal(stored.quarantine_reason, REASON);
    const storedList = listStoredQuarantineStates(opts);
    assert.equal(storedList.states.length, 1);
    assert.equal(storedList.states[0].batch_id, 16);

    // Summary from store automatically excludes it and notes the reason.
    const rows = domainRows();
    const excluded = summarizeDomainsFromStore(rows, opts);
    assert.equal(excluded.domains.legal.batch_count, 2);
    assert.equal(excluded.domains.legal.excluded_count, 1);
    assert.match(excluded.domains.legal.note, /#16/);

    // Review revocation appends; history is never erased.
    const revoked = revokeBatchQuarantineInStore(
      { batchId: 16, reason: REVIEW_REASON, actor: "reviewer", at: "2026-12-28T09:00:00Z" },
      opts,
    );
    assert.equal(revoked.event.action, "revoke");
    assert.equal(revoked.status.status, "reinstated");
    assert.equal(revoked.ledger.events.length, 2);
    assert.equal(getBatchQuarantineStatus(16, opts).revocation_reason, REVIEW_REASON);

    const restored = summarizeDomainsFromStore(rows, opts);
    assert.equal(restored.domains.legal.batch_count, 3);
    assert.equal(restored.domains.legal.reinstated[0].revocation_reason, REVIEW_REASON);
    assert.match(restored.domains.legal.note, /已恢复/);

    // Explicit env path resolves the same ledger; explicit path wins.
    const envOpts = { env: { [BENCH_QUARANTINE_LEDGER_ENV]: ledgerPath } };
    assert.equal(
      resolveQuarantineLedgerPath(envOpts),
      path.resolve(ledgerPath),
    );
    assert.equal(getBatchQuarantineStatus(16, envOpts).status, "reinstated");
    assert.equal(
      resolveQuarantineLedgerPath({ path: path.join(dir, "a.json"), env: { [BENCH_QUARANTINE_LEDGER_ENV]: ledgerPath } }),
      path.resolve(path.join(dir, "a.json")),
    );

    // Write helper persists normalized ledger atomically.
    writeQuarantineLedger(revoked.ledger, opts);
    assert.equal(readQuarantineLedger(opts).events.length, 2);

    // Corrupt file fails closed - never silently reset to empty.
    fs.writeFileSync(ledgerPath, "{not-json", "utf8");
    assert.throws(() => readQuarantineLedger(opts), /not valid JSON/);
    assert.throws(
      () => markBatchQuarantinedInStore({ batchId: 14, reason: "x" }, opts),
      /not valid JSON/,
    );
    // A structurally invalid ledger also fails closed.
    fs.writeFileSync(ledgerPath, JSON.stringify({ events: [{ action: "quarantine", batch_id: 14 }] }), "utf8");
    assert.throws(() => readQuarantineLedger(opts), /invalid/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── MCP 工具面：隔离 → 汇总排除并注明 → 复核撤销恢复（持久化） ──────────────

function response(status, body, { headers = {}, contentType = "application/json" } = {}) {
  const map = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  if (contentType) map.set("content-type", contentType);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => map.get(String(name).toLowerCase()) ?? null },
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
  };
}

function mcpTransport(rows) {
  return async (req) => {
    const method = req.body?.method;
    if (method === "initialize") {
      return response(
        200,
        { jsonrpc: "2.0", id: req.body.id, result: { protocolVersion: "2025-03-26", capabilities: {}, serverInfo: { name: "zhiyantai", version: "1" } } },
        { headers: { "mcp-session-id": "sess-1" } },
      );
    }
    if (method === "notifications/initialized") {
      return response(202, "", { contentType: null });
    }
    if (method === "tools/call") {
      return response(200, {
        jsonrpc: "2.0",
        id: req.body.id,
        result: { content: [{ type: "text", text: JSON.stringify(rows) }] },
      });
    }
    throw new Error(`unexpected method ${method}`);
  };
}

test("MCP 工具：隔离须附理由并持久化，domain summary 自动排除并注明，撤销后恢复", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bench-quarantine-mcp-"));
  try {
    const ledgerPath = path.join(dir, "bench-batch-quarantine.json");
    const env = {
      BENCH_MCP_URL: "https://mcp.test/zhiyantai/mcp",
      BENCH_MCP_TOKEN: "test-token-0123456789",
      FACET_CREDENTIALS_PATH: "/nonexistent/credentials.json",
      HOME: "/nonexistent-home",
      [BENCH_QUARANTINE_LEDGER_ENV]: ledgerPath,
    };
    const rows = domainRows();
    const transport = mcpTransport(rows);
    const toolOpts = { env, transport };

    // Baseline summary via pipeline_list + empty ledger.
    const baselineOut = await toolDomainSummary({}, toolOpts);
    assert.equal(baselineOut.isError, undefined);
    const baseline = JSON.parse(baselineOut.content[0].text);
    assert.equal(baseline.domains.legal.batch_count, 3);
    assert.equal(baseline.domains.legal.pass_rate, 0.785714);

    // Missing reason refused; nothing written.
    const badMark = await toolBatchQuarantine({ batch_id: 16 }, toolOpts);
    assert.equal(badMark.isError, true);
    assert.match(badMark.content[0].text, /non-empty reason/);
    assert.equal(fs.existsSync(ledgerPath), false);

    // Mark quarantine with reason.
    const markedOut = await toolBatchQuarantine(
      { batch_id: 16, reason: REASON, domain: "legal", actor: "eval-lead", at: "2026-12-28T08:00:00Z" },
      toolOpts,
    );
    assert.equal(markedOut.isError, undefined);
    const marked = JSON.parse(markedOut.content[0].text);
    assert.equal(marked.result, "已隔离");
    assert.equal(marked.status, "quarantined");
    assert.equal(marked.reason, REASON);
    assert.equal(marked.event.action, "quarantine");

    // Batch + reason still queryable via list tool.
    const listOut = await toolBatchQuarantineList({ batch_id: 16 }, toolOpts);
    assert.equal(listOut.isError, undefined);
    const listed = JSON.parse(listOut.content[0].text);
    assert.equal(listed.status.quarantined, true);
    assert.equal(listed.status.quarantine_reason, REASON);
    assert.equal(listed.events.length, 1);

    // Domain summary excludes the batch and annotates it.
    const excludedOut = await toolDomainSummary({}, toolOpts);
    const excluded = JSON.parse(excludedOut.content[0].text);
    assert.equal(excluded.domains.legal.batch_count, 2);
    assert.equal(excluded.domains.legal.pass_rate, 0.25);
    assert.equal(excluded.domains.legal.excluded_count, 1);
    assert.equal(excluded.domains.legal.quarantined[0].batch.id, 16);
    assert.equal(excluded.domains.legal.quarantined[0].reason, REASON);
    assert.match(excluded.domains.legal.note, /已排除隔离批次 #16/);
    assert.equal(excluded.quarantine.active_count, 1);

    // Revoke without review reason is refused (non-silent).
    const badRevoke = await toolBatchQuarantineRevoke({ batch_id: 16 }, toolOpts);
    assert.equal(badRevoke.isError, true);
    assert.match(badRevoke.content[0].text, /review reason/);
    assert.equal(
      JSON.parse((await toolBatchQuarantineList({ batch_id: 16 }, toolOpts)).content[0].text).status.status,
      "quarantined",
    );

    // Review revoke appends a recorded event and restores the summary numbers.
    const revokedOut = await toolBatchQuarantineRevoke(
      { batch_id: 16, reason: REVIEW_REASON, actor: "reviewer", at: "2026-12-28T09:00:00Z" },
      toolOpts,
    );
    assert.equal(revokedOut.isError, undefined);
    const revoked = JSON.parse(revokedOut.content[0].text);
    assert.equal(revoked.result, "已复核撤销隔离");
    assert.equal(revoked.status, "reinstated");
    assert.equal(revoked.restored_to_summary, true);
    assert.equal(revoked.revocation_reason, REVIEW_REASON);
    assert.equal(revoked.history.length, 2);

    const listAllOut = await toolBatchQuarantineList({}, toolOpts);
    const listAll = JSON.parse(listAllOut.content[0].text);
    assert.equal(listAll.count, 1);
    assert.equal(listAll.quarantined_count, 0);
    assert.equal(listAll.reinstated_count, 1);
    assert.deepEqual(
      listAll.events.map((e) => e.action),
      ["quarantine", "revoke"],
    );

    const restoredOut = await toolDomainSummary({}, toolOpts);
    const restored = JSON.parse(restoredOut.content[0].text);
    assert.equal(restored.domains.legal.batch_count, baseline.domains.legal.batch_count);
    assert.equal(restored.domains.legal.pass_rate, baseline.domains.legal.pass_rate);
    assert.equal(restored.domains.legal.excluded_count, 0);
    assert.equal(restored.domains.legal.reinstated[0].batch.id, 16);
    assert.equal(restored.domains.legal.reinstated[0].revocation_reason, REVIEW_REASON);
    assert.match(restored.domains.legal.note, /已恢复经复核撤销隔离的批次 #16/);
    assert.equal(restored.quarantine.active_count, 0);
    assert.equal(restored.quarantine.reinstated_count, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});