// bench 批次口径（us-bench-batch-provenance）纯函数测试
// Run: node --test test/bench-batch-provenance.test.mjs
//
// 验收场景：
//   acc-bench-pv-1  已完成的评测批次，读取批次元信息 → 含模型版本与提示词指纹；
//                   两批指纹相同时，结果差异必来自被测对象（difference_source=subject）
//   acc-bench-pv-2  两个指纹不同的批次，请求直接对比 → 结果前置提示「口径已变」并
//                   要求显式确认，不静默出差异数；显式确认后才出差异数且提示仍在
//
// 夹具形状：批次列表按 pipeline_list 行（id/contract_type/rubric_name/score/...），
// 对照批次按 verdict detail（ruler_* + criteria_results / units）加口径字段。

import assert from "node:assert/strict";
import test from "node:test";

import { compareBatches, normalizeBatch } from "../lib/bench-batch-compare.js";
import { BATCH_FIELDS, listBatchGroups, normalizeBatchRow } from "../lib/bench-batch-list.js";
import {
  BATCH_PROVENANCE_SCHEMA,
  PROVENANCE_CHANGED_WARNING,
  PROVENANCE_FIELDS,
  PROVENANCE_INCOMPLETE_WARNING,
  normalizeBatchProvenance,
  provenanceComparison,
  provenanceFingerprint,
  readBatchProvenance,
  sameBatchProvenance,
} from "../lib/bench-batch-provenance.js";

const MODEL_V1 = "claude-sonnet-4-5-20250929";
const MODEL_V2 = "claude-opus-4-6-20260101";
const PROMPT_A = "a".repeat(64);
const PROMPT_B = "b".repeat(64);
const RUBRIC = {
  rubric_name: "data-checks:qa-pair",
  ruler_kind: "checker-set",
  ruler_key: "data-checks:qa-pair",
  ruler_digest: "c".repeat(64),
};

function kernelBatch(overrides = {}) {
  return {
    id: 41,
    domain: "legal",
    scored_at: "2026-12-20T10:00:00Z",
    ...RUBRIC,
    model_version: MODEL_V1,
    prompt_fingerprint: PROMPT_A,
    criteria_results: [
      { criterion_id: "legal/clause-a::body-nonempty", title: "body-nonempty", verdict: "PASS" },
      { criterion_id: "legal/clause-a::party-present", title: "party-present", verdict: "PASS" },
      { criterion_id: "legal/clause-b::body-nonempty", title: "body-nonempty", verdict: "PASS" },
      { criterion_id: "legal/clause-b::party-present", title: "party-present", verdict: "FAIL" },
    ],
    ...overrides,
  };
}

// ── acc-bench-pv-1: 批次元信息带模型版本与提示词指纹 ─────────────────────────

test("acc-bench-pv-1: batch metadata carries model_version and prompt_fingerprint", () => {
  const rows = [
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
      model_version: MODEL_V1,
      prompt_fingerprint: `sha256:${PROMPT_A.toUpperCase()}`,
    },
  ];

  assert.deepEqual([...PROVENANCE_FIELDS], ["model_version", "prompt_fingerprint"]);
  assert.ok(BATCH_FIELDS.includes("model_version"));
  assert.ok(BATCH_FIELDS.includes("prompt_fingerprint"));

  const row = normalizeBatchRow(rows[0]);
  assert.equal(row.model_version, MODEL_V1);
  assert.equal(row.prompt_fingerprint, PROMPT_A, "sha256: prefix stripped, hex lowercased");

  const listed = listBatchGroups(rows);
  assert.equal(listed.batches.length, 1);
  assert.equal(listed.batches[0].model_version, MODEL_V1);
  assert.equal(listed.batches[0].prompt_fingerprint, PROMPT_A);
  assert.deepEqual(listed.batches[0].model_version, rows[0].model_version);
});

test("acc-bench-pv-1: missing provenance stays null and is never guessed (fail closed)", () => {
  const liveShapedRow = {
    id: 6,
    contract_type: "sale",
    rubric_name: "contract_sale_v2",
    score: 0,
    max_score: 1,
    n_passed: 0,
    n_criteria: 0,
    domain: "legal",
    created_at: "2026-11-11T04:57:25Z",
  };
  const row = normalizeBatchRow(liveShapedRow);
  assert.equal(row.model_version, null);
  assert.equal(row.prompt_fingerprint, null);

  const read = readBatchProvenance(liveShapedRow);
  assert.equal(read.complete, false);
  assert.equal(read.fingerprint, null);
  assert.deepEqual(read.missing, ["model_version", "prompt_fingerprint"]);

  // 缺失不能当作同口径。
  const partial = kernelBatch({ prompt_fingerprint: undefined });
  assert.equal(sameBatchProvenance(kernelBatch(), partial), false);
  assert.equal(normalizeBatch(partial).provenance.complete, false);
  assert.equal(normalizeBatch(partial).provenance.fingerprint, null);
});

test("acc-bench-pv-1: field aliases and nested provenance normalize to one canonical value", () => {
  const nested = {
    provenance: { modelVersion: MODEL_V1, promptDigest: `sha256:${PROMPT_A}` },
  };
  const flat = {
    model: MODEL_V1,
    promptHash: PROMPT_A.toUpperCase(),
  };
  assert.deepEqual(normalizeBatchProvenance(nested), normalizeBatchProvenance(flat));
  assert.deepEqual(normalizeBatchProvenance(nested), normalizeBatchProvenance(kernelBatch()));
  assert.equal(
    provenanceFingerprint(normalizeBatchProvenance(kernelBatch())),
    normalizeBatchProvenance(kernelBatch()).fingerprint,
  );
  assert.equal(
    normalizeBatchProvenance({ model_version: MODEL_V1 }).fingerprint,
    null,
    "model version alone is not a complete provenance fingerprint",
  );
});

test("acc-bench-pv-1: identical provenance fingerprints → differences come from the evaluated subject", () => {
  const left = kernelBatch();
  const right = kernelBatch({
    id: 42,
    scored_at: "2026-12-22T10:00:00Z",
    criteria_results: [
      { criterion_id: "legal/clause-a::body-nonempty", title: "body-nonempty", verdict: "PASS" },
      { criterion_id: "legal/clause-a::party-present", title: "party-present", verdict: "FAIL" },
      { criterion_id: "legal/clause-b::body-nonempty", title: "body-nonempty", verdict: "FAIL" },
      { criterion_id: "legal/clause-b::party-present", title: "party-present", verdict: "FAIL" },
    ],
  });

  const prov = provenanceComparison(left, right);
  assert.equal(prov.schema, BATCH_PROVENANCE_SCHEMA);
  assert.equal(prov.status, "same");
  assert.equal(prov.same, true);
  assert.equal(prov.changed, false);
  assert.equal(prov.requires_confirmation, false);
  assert.equal(prov.warning, null);
  assert.equal(prov.difference_source, "subject");
  assert.equal(prov.fingerprint.same, true);

  const out = compareBatches(left, right);
  assert.equal(out.warning, null);
  assert.equal(out.comparable, true);
  assert.equal(out.requires_confirmation, false);
  assert.equal(out.provenance.same, true);
  assert.equal(out.provenance.difference_source, "subject");
  assert.equal(out.provenance.fingerprint.left, out.provenance.fingerprint.right);
  assert.equal(out.batches.left.provenance.model_version, MODEL_V1);
  assert.equal(out.batches.left.provenance.prompt_fingerprint, PROMPT_A);
  assert.equal(out.batches.right.provenance.model_version, MODEL_V1);
  assert.equal(out.batches.right.provenance.prompt_fingerprint, PROMPT_A);
  // 口径一致时照常给逐单元差异，差异只能归因于被测对象。
  assert.equal(out.unit_changes.length, 2);
  const byUnit = new Map(out.unit_changes.map((c) => [c.unit, c]));
  assert.equal(byUnit.get("legal/clause-a").direction, "down");
  assert.equal(byUnit.get("legal/clause-b").direction, "down");
  assert.equal(out.score_distribution.delta.verdict_counts.pass.delta, -2);
});

// ── acc-bench-pv-2: 指纹不同 → 前置「口径已变」并要显式确认 ──────────────────

test("acc-bench-pv-2: different prompt fingerprints gate the diff behind 「口径已变」 + explicit confirmation", () => {
  const left = kernelBatch();
  const right = kernelBatch({ id: 42, prompt_fingerprint: PROMPT_B });

  const out = compareBatches(left, right);
  assert.match(out.warning, /^口径已变/);
  assert.equal(out.warning, PROVENANCE_CHANGED_WARNING);
  assert.equal(out.requires_confirmation, true);
  assert.equal(out.provenance_confirmed, false);
  assert.equal(out.comparable, false);
  assert.equal(out.provenance.status, "changed");
  assert.equal(out.provenance.same, false);
  assert.equal(out.provenance.changed, true);
  assert.equal(out.provenance.difference_source, "provenance");
  assert.deepEqual(out.provenance.changed_fields, ["prompt_fingerprint"]);
  assert.equal(out.provenance.fingerprint.left, normalizeBatchProvenance(left).fingerprint);
  assert.equal(out.provenance.fingerprint.right, normalizeBatchProvenance(right).fingerprint);
  assert.notEqual(out.provenance.fingerprint.left, out.provenance.fingerprint.right);

  // 不静默出差异数：逐单元 / 分桶 / 分布 delta 全部 withhold。
  assert.equal(out.unit_changes, null);
  assert.equal(out.unit_change_summary, null);
  assert.equal(out.score_distribution.delta, null);
  assert.ok(out.score_distribution.buckets.every((b) => b.delta === null));
  assert.ok(out.withheld.fields.includes("unit_changes"));
  assert.equal(out.withheld.confirm_with, "confirm_provenance_change");

  // 两侧原始分布仍是可见事实（不是差异数）。
  assert.equal(out.score_distribution.left.n_units, 2);
  assert.equal(out.score_distribution.right.n_units, 2);
  assert.equal(out.batches.left.provenance.prompt_fingerprint, PROMPT_A);
  assert.equal(out.batches.right.provenance.prompt_fingerprint, PROMPT_B);
});

test("acc-bench-pv-2: explicit confirmation returns deltas but keeps the 「口径已变」 warning", () => {
  const left = kernelBatch();
  const right = kernelBatch({ id: 42, prompt_fingerprint: PROMPT_B });

  const out = compareBatches(left, right, { confirmProvenanceChange: true });
  assert.match(out.warning, /^口径已变/);
  assert.equal(out.requires_confirmation, false);
  assert.equal(out.provenance_confirmed, true);
  assert.equal(out.provenance.confirmed, true);
  assert.equal(out.provenance.changed, true);
  assert.equal(out.comparable, true);
  assert.equal(out.withheld, null);
  assert.equal(out.unit_changes.length, 2);
  assert.ok(out.unit_change_summary);
  assert.ok(out.score_distribution.delta);
  assert.ok(out.score_distribution.buckets.some((b) => b.delta !== null));

  // snake_case 别名同样接受显式确认。
  const aliased = compareBatches(left, right, { confirm_provenance_change: true });
  assert.equal(aliased.provenance_confirmed, true);
  assert.equal(aliased.unit_changes.length, 2);
});

test("acc-bench-pv-2: a model_version change alone also changes the 口径 and gates the diff", () => {
  const left = kernelBatch();
  const right = kernelBatch({ id: 42, model_version: MODEL_V2 });

  const prov = provenanceComparison(left, right);
  assert.equal(prov.status, "changed");
  assert.deepEqual(prov.changed_fields, ["model_version"]);

  const out = compareBatches(left, right);
  assert.equal(out.warning, PROVENANCE_CHANGED_WARNING);
  assert.equal(out.requires_confirmation, true);
  assert.equal(out.unit_changes, null);
  assert.equal(out.score_distribution.delta, null);
});

test("incomplete provenance cannot claim same 口径 and is gated fail-closed", () => {
  const left = kernelBatch();
  const right = kernelBatch({ id: 42, prompt_fingerprint: null });

  const prov = provenanceComparison(left, right);
  assert.equal(prov.status, "incomplete");
  assert.equal(prov.same, false);
  assert.equal(prov.requires_confirmation, true);
  assert.equal(prov.warning, PROVENANCE_INCOMPLETE_WARNING);

  const out = compareBatches(left, right);
  assert.equal(out.requires_confirmation, true);
  assert.match(out.warning, /口径记录不完整/);
  assert.equal(out.unit_changes, null);
  assert.equal(out.score_distribution.delta, null);

  const confirmed = compareBatches(left, right, { confirmProvenanceChange: true });
  assert.equal(confirmed.provenance_confirmed, true);
  assert.equal(confirmed.provenance.same, false, "still not proven same provenance");
  assert.match(confirmed.warning, /口径记录不完整/);
  assert.equal(confirmed.unit_changes.length, 2);
});

test("legacy batches with no provenance fields keep prior compare behaviour", () => {
  const left = kernelBatch({ model_version: undefined, prompt_fingerprint: undefined });
  const right = kernelBatch({ id: 42, model_version: undefined, prompt_fingerprint: undefined });

  const prov = provenanceComparison(left, right);
  assert.equal(prov.status, "unrecorded");
  assert.equal(prov.requires_confirmation, false);
  assert.equal(prov.warning, null);
  assert.equal(prov.difference_source, null);

  const out = compareBatches(left, right);
  assert.equal(out.warning, null);
  assert.equal(out.comparable, true);
  assert.equal(out.requires_confirmation, false);
  assert.equal(out.unit_changes.length, 2);
  // 但元信息仍如实报告缺失，不伪造。
  assert.equal(out.batches.left.provenance.model_version, null);
  assert.equal(out.batches.left.provenance.complete, false);
});