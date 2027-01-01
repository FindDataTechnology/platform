// bench 批次对照（us-bench-batch-compare）纯函数测试
// Run: node --test test/bench-batch-compare.test.mjs
//
// 验收场景：
//   acc-bench-cmp-1 同一领域两个时间点的批次对照 → 返回 rubric 版本与得分分布
//                    对照；rubric 版本不同明确标注「跨版本，分数不可直接比」
//   acc-bench-cmp-2 rubric 版本相同 → 逐单元列出分数差与变化方向，不用单一总分
//                    掩盖结构差异
//
// 夹具形状取自知验台内核的真实落盘（law-bench-internal src/bench/data_checks.py:
// criterion_id = "<namespace>/<external_key>::<checker>"，verdict = PASS/FAIL）。

import assert from "node:assert/strict";
import test from "node:test";

import {
  BATCH_COMPARE_SCHEMA,
  CROSS_VERSION_WARNING,
  compareBatches,
  normalizeBatch,
  sameRubricVersion,
} from "../lib/bench-batch-compare.js";

const DIGEST_V1 = "a".repeat(64);
const DIGEST_V2 = "b".repeat(64);

function kernelBatch(overrides = {}) {
  return {
    id: 41,
    domain: "legal",
    scored_at: "2026-12-20T10:00:00Z",
    rubric_name: "data-checks:qa-pair",
    ruler_kind: "checker-set",
    ruler_key: "data-checks:qa-pair",
    ruler_digest: DIGEST_V1,
    criteria_results: [
      { criterion_id: "legal/clause-a::body-nonempty", title: "body-nonempty", verdict: "PASS" },
      { criterion_id: "legal/clause-a::party-present", title: "party-present", verdict: "PASS" },
      { criterion_id: "legal/clause-b::body-nonempty", title: "body-nonempty", verdict: "PASS" },
      { criterion_id: "legal/clause-b::party-present", title: "party-present", verdict: "FAIL" },
    ],
    ...overrides,
  };
}

test("acc-bench-cmp-1: cross-version batches return rubric versions + score distribution and the cross-version warning", () => {
  const left = kernelBatch();
  const right = kernelBatch({
    id: 42,
    scored_at: "2026-12-22T10:00:00Z",
    ruler_digest: DIGEST_V2,
    criteria_results: [
      { criterion_id: "legal/clause-a::body-nonempty", title: "body-nonempty", verdict: "PASS" },
      { criterion_id: "legal/clause-a::party-present", title: "party-present", verdict: "FAIL" },
      { criterion_id: "legal/clause-b::body-nonempty", title: "body-nonempty", verdict: "FAIL" },
      { criterion_id: "legal/clause-b::party-present", title: "party-present", verdict: "FAIL" },
    ],
  });

  const out = compareBatches(left, right);

  assert.equal(out.schema, BATCH_COMPARE_SCHEMA);
  assert.equal(out.comparable, false);
  assert.equal(out.warning, CROSS_VERSION_WARNING);
  assert.equal(out.warning, "跨版本，分数不可直接比");

  // rubric 版本对照：两批各自的 ruler 身份都在，且判为不同。
  assert.equal(out.rubric_versions.same, false);
  assert.equal(out.rubric_versions.left.name, "data-checks:qa-pair");
  assert.equal(out.rubric_versions.left.digest, DIGEST_V1);
  assert.equal(out.rubric_versions.right.digest, DIGEST_V2);
  assert.equal(out.rubric_versions.right.kind, "checker-set");

  // 得分分布对照：两批各自的分布与逐桶差值都返回。
  assert.equal(out.score_distribution.left.n_units, 2);
  assert.equal(out.score_distribution.right.n_units, 2);
  assert.equal(out.score_distribution.buckets.length, 6);
  const full = out.score_distribution.buckets.find((b) => b.label === "1");
  const half = out.score_distribution.buckets.find((b) => b.label === "(0.25, 0.5]");
  const zero = out.score_distribution.buckets.find((b) => b.label === "0");
  assert.deepEqual({ left: full.left, right: full.right, delta: full.delta }, { left: 1, right: 0, delta: -1 });
  assert.deepEqual({ left: half.left, right: half.right, delta: half.delta }, { left: 1, right: 1, delta: 0 });
  assert.deepEqual({ left: zero.left, right: zero.right, delta: zero.delta }, { left: 0, right: 1, delta: 1 });

  // 判定计数对照（PASS/FAIL）也在。
  assert.deepEqual(out.score_distribution.left.verdict_counts, { pass: 3, fail: 1, invalid: 0, other: 0 });
  assert.deepEqual(out.score_distribution.right.verdict_counts, { pass: 1, fail: 3, invalid: 0, other: 0 });
  assert.equal(out.score_distribution.delta.verdict_counts.pass.delta, -2);

  // 跨版本不给可比逐单元差值（不能把两把尺子的分数当涨跌）。
  assert.equal(out.unit_changes, null);
  assert.equal(out.unit_change_summary, null);
});

test("acc-bench-cmp-2: same-version per-unit deltas show structural change even when the total is identical", () => {
  const rubric = {
    rubric_name: "contract_sale_v1",
    ruler_kind: "rubric",
    ruler_key: "contract_sale_v1",
    ruler_digest: DIGEST_V1,
  };
  const left = {
    id: 51,
    domain: "legal",
    scored_at: "2026-12-20T10:00:00Z",
    ...rubric,
    units: [
      { unit: "u1", score: 1, max_score: 1 },
      { unit: "u2", score: 0, max_score: 1 },
      { unit: "u3", score: 1, max_score: 1 },
      { unit: "u4", score: 0, max_score: 1 },
    ],
  };
  const right = {
    id: 52,
    domain: "legal",
    scored_at: "2026-12-23T10:00:00Z",
    ...rubric,
    units: [
      { unit: "u1", score: 1, max_score: 1 },
      { unit: "u2", score: 1, max_score: 1 },
      { unit: "u3", score: 0, max_score: 1 },
      { unit: "u4", score: 0, max_score: 1 },
    ],
  };
  // 两批总分相同（2/4），分布也相同——只有逐单元对照能看出 u2 涨、u3 跌。
  assert.equal(left.units.reduce((s, u) => s + u.score, 0), right.units.reduce((s, u) => s + u.score, 0));

  const out = compareBatches(left, right);

  assert.equal(out.comparable, true);
  assert.equal(out.warning, null);
  assert.equal(out.rubric_versions.same, true);
  assert.equal(out.unit_changes.length, 4);

  const byUnit = new Map(out.unit_changes.map((c) => [c.unit, c]));
  assert.equal(byUnit.get("u1").direction, "same");
  assert.equal(byUnit.get("u1").delta_ratio, 0);
  assert.equal(byUnit.get("u2").direction, "up");
  assert.equal(byUnit.get("u2").delta_ratio, 1);
  assert.equal(byUnit.get("u2").delta_score, 1);
  assert.equal(byUnit.get("u3").direction, "down");
  assert.equal(byUnit.get("u3").delta_ratio, -1);
  assert.equal(byUnit.get("u3").delta_score, -1);
  assert.equal(byUnit.get("u4").direction, "same");

  assert.deepEqual(out.unit_change_summary, { up: 1, down: 1, same: 2, added: 0, removed: 0, total: 4 });
  // 总分/分布差值确实为 0，证明差异不是从单一总分看出来的。
  assert.equal(out.score_distribution.delta.mean_ratio, 0);
  assert.ok(out.score_distribution.buckets.every((b) => b.delta === 0));
});

test("acc-bench-cmp-2: kernel criteria_results (data channel) are grouped per unit with multi-checker ratios", () => {
  const left = kernelBatch();
  const right = kernelBatch({
    id: 43,
    scored_at: "2026-12-21T10:00:00Z",
    criteria_results: [
      { criterion_id: "legal/clause-a::body-nonempty", title: "body-nonempty", verdict: "PASS" },
      { criterion_id: "legal/clause-a::party-present", title: "party-present", verdict: "FAIL" },
      { criterion_id: "legal/clause-b::body-nonempty", title: "body-nonempty", verdict: "PASS" },
      { criterion_id: "legal/clause-b::party-present", title: "party-present", verdict: "PASS" },
    ],
  });

  const normalized = normalizeBatch(left);
  assert.equal(normalized.units.length, 2);
  assert.deepEqual(
    normalized.units.map((u) => ({ unit: u.unit, score: u.score, max_score: u.max_score, ratio: u.ratio })),
    [
      { unit: "legal/clause-a", score: 2, max_score: 2, ratio: 1 },
      { unit: "legal/clause-b", score: 1, max_score: 2, ratio: 0.5 },
    ],
  );

  const out = compareBatches(left, right);
  assert.equal(out.comparable, true);
  const byUnit = new Map(out.unit_changes.map((c) => [c.unit, c]));
  assert.equal(byUnit.get("legal/clause-a").direction, "down");
  assert.equal(byUnit.get("legal/clause-a").delta_ratio, -0.5);
  assert.equal(byUnit.get("legal/clause-b").direction, "up");
  assert.equal(byUnit.get("legal/clause-b").delta_ratio, 0.5);
  assert.deepEqual(out.unit_change_summary, { up: 1, down: 1, same: 0, added: 0, removed: 0, total: 2 });
});

test("added and removed units are listed with their direction instead of being dropped", () => {
  const meta = {
    rubric_name: "r",
    ruler_digest: DIGEST_V1,
    domain: "legal",
  };
  const left = { ...meta, units: [{ unit: "u1", score: 1, max_score: 1 }, { unit: "u2", score: 0, max_score: 1 }] };
  const right = { ...meta, units: [{ unit: "u1", score: 1, max_score: 1 }, { unit: "u3", score: 1, max_score: 1 }] };
  const out = compareBatches(left, right);
  const byUnit = new Map(out.unit_changes.map((c) => [c.unit, c]));

  assert.equal(byUnit.get("u2").direction, "removed");
  assert.equal(byUnit.get("u2").right, null);
  assert.equal(byUnit.get("u2").delta_ratio, null);
  assert.equal(byUnit.get("u3").direction, "added");
  assert.equal(byUnit.get("u3").left, null);
  assert.deepEqual(out.unit_change_summary, { up: 0, down: 0, same: 1, added: 1, removed: 1, total: 3 });
});

test("invalid verdicts are excluded from the unit denominator and unscored units stay out of buckets", () => {
  const batch = kernelBatch({
    criteria_results: [
      { criterion_id: "legal/u1::a", title: "a", verdict: "PASS" },
      { criterion_id: "legal/u1::b", title: "b", verdict: "INVALID" },
      { criterion_id: "legal/u2::a", title: "a", verdict: "invalid" },
    ],
  });
  const norm = normalizeBatch(batch);
  const u1 = norm.units.find((u) => u.unit === "legal/u1");
  const u2 = norm.units.find((u) => u.unit === "legal/u2");
  assert.equal(u1.score, 1);
  assert.equal(u1.max_score, 1, "invalid row is not in the denominator");
  assert.equal(u1.ratio, 1);
  assert.equal(u2.max_score, 0);
  assert.equal(u2.ratio, null);

  const out = compareBatches(batch, batch);
  assert.equal(out.score_distribution.left.n_units, 2);
  assert.equal(out.score_distribution.left.n_scored_units, 1);
  assert.equal(out.score_distribution.left.n_unscored_units, 1);
  assert.equal(out.score_distribution.left.mean_ratio, 1);
  assert.equal(out.score_distribution.left.verdict_counts.invalid, 2);
});

test("missing rubric version evidence is not treated as the same version (fail closed)", () => {
  assert.equal(
    sameRubricVersion(
      { name: "r", digest: DIGEST_V1 },
      { name: "r", digest: null },
    ),
    false,
  );
  assert.equal(
    sameRubricVersion({ name: "r" }, { name: "r" }),
    true,
    "same explicit rubric name with no conflicting version is one named rubric",
  );
  const out = compareBatches(kernelBatch(), kernelBatch({ ruler_digest: null, ruler_key: null, rubric_name: "r" }));
  assert.equal(out.rubric_versions.same, false);
  assert.equal(out.warning, CROSS_VERSION_WARNING);
  assert.equal(out.comparable, false);
  assert.equal(out.unit_changes, null);
});

test("explicit rubric versions compare by version; different domains are never comparable", () => {
  const base = { rubric_name: "contract_sale", rubric_version: "v1", units: [{ unit: "u1", score: 1, max_score: 1 }] };
  assert.equal(compareBatches(base, { ...base }).comparable, true);
  assert.equal(compareBatches(base, { ...base, rubric_version: "v2" }).comparable, false);
  assert.equal(compareBatches(base, { ...base, rubric_version: "v2" }).warning, CROSS_VERSION_WARNING);

  const diffDomain = compareBatches(
    { ...base, domain: "legal" },
    { ...base, domain: "gov" },
  );
  assert.equal(diffDomain.comparable, false);
  assert.equal(diffDomain.rubric_versions.same, true);
  assert.equal(diffDomain.domain.same, false);
  assert.equal(diffDomain.unit_changes, null);
});