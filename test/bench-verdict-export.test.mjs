// bench 批次判定导出（product-blueprints/bench.yaml: us-bench-verdict-export）测试
// Run: node --test test/bench-verdict-export.test.mjs
//
// 验收场景：
//   acc-bench-ve-1  已完成批次（含逐条判定）；导出 → 产物含逐条判定与总判定，
//                   总判定与逐条聚合规则一致
//   acc-bench-ve-2  含隔离条目的批次；导出 → 隔离条目单独成节并注明原因，
//                   不混入通过率分母

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  BATCH_VERDICT_EXPORT_SCHEMA,
  OVERALL_AGGREGATION_RULE,
  OVERALL_DENOMINATOR_RULE,
  buildVerdictExport,
  exportBatchVerdict,
  renderVerdictExportJson,
} from "../lib/bench-verdict-export.js";
import {
  readVerdictExportFile,
  writeVerdictExportFile,
} from "../lib/bench-verdict-export-store.js";
import {
  quarantineBatch,
  revokeBatchQuarantine,
} from "../lib/bench-batch-quarantine.js";
import { writeQuarantineLedger } from "../lib/bench-quarantine-store.js";
import { exportVerdictBatch } from "../lib/bench-ops-client.js";
import { toolVerdictExport } from "../server/bench-ops-mcp.js";

const DIGEST = "a".repeat(64);

function completedBatch(overrides = {}) {
  return {
    id: 41,
    domain: "legal",
    subject_kind: "pack",
    subject_key: "contract-sale",
    subject_version: "v4",
    rubric_name: "contract_sale_v2",
    ruler_kind: "checker-set",
    ruler_key: "data-checks:qa-pair",
    ruler_digest: DIGEST,
    ruling_domain_path: "legal",
    gate: "all-pass",
    outcome: "fail",
    provisional: false,
    model_version: "claude-sonnet-4-5-20250929",
    prompt_fingerprint: "1".repeat(64),
    completed_at: "2026-12-27T10:00:00Z",
    criteria_results: [
      {
        criterion_id: "legal/clause-a::body-nonempty",
        title: "body-nonempty",
        verdict: "PASS",
        reasoning: "正文存在",
        artifacts: ["artifact://a/1"],
      },
      {
        criterion_id: "legal/clause-a::party-present",
        title: "party-present",
        verdict: "PASS",
        reasoning: "主体齐全",
      },
      {
        criterion_id: "legal/clause-b::body-nonempty",
        title: "body-nonempty",
        verdict: "PASS",
        reasoning: "正文存在",
      },
      {
        criterion_id: "legal/clause-b::party-present",
        title: "party-present",
        verdict: "FAIL",
        reasoning: "缺签约主体",
      },
    ],
    ...overrides,
  };
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "bench-verdict-export-"));
}

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  };
}

const ENV = {
  BENCH_URL: "http://bench.test",
  BENCH_FLEET_TOKEN: "bench-consumer-token-value-0123456789",
  BENCH_PROPOSAL_DOMAIN: "legal",
};

// ── acc-bench-ve-1：逐条判定与总判定，总判定与聚合规则一致 ──────────────────
test("acc-bench-ve-1: export carries per-item verdicts and an aggregate overall verdict", () => {
  const doc = buildVerdictExport(completedBatch(), {
    exportedAt: "2026-12-28T00:00:00Z",
  });

  assert.equal(doc.schema, BATCH_VERDICT_EXPORT_SCHEMA);
  assert.equal(doc.exported_at, "2026-12-28T00:00:00Z");
  assert.equal(doc.batch.id, 41);
  assert.equal(doc.batch.domain, "legal");
  assert.equal(doc.batch.subject.key, "contract-sale");
  assert.equal(doc.batch.rubric.key, "data-checks:qa-pair");
  assert.equal(doc.batch.rubric.digest, DIGEST);
  assert.equal(doc.batch.rubric.ruling_domain_path, "legal");
  assert.equal(doc.batch.model_version, "claude-sonnet-4-5-20250929");
  assert.equal(doc.batch.prompt_fingerprint, "1".repeat(64));

  // 逐条判定：每条都在产物里，原始判定与归一化判定都可读
  assert.equal(doc.items.length, 4);
  assert.deepEqual(
    doc.items.map((item) => [item.criterion_id, item.verdict, item.verdict_raw]),
    [
      ["legal/clause-a::body-nonempty", "pass", "PASS"],
      ["legal/clause-a::party-present", "pass", "PASS"],
      ["legal/clause-b::body-nonempty", "pass", "PASS"],
      ["legal/clause-b::party-present", "fail", "FAIL"],
    ],
  );
  assert.equal(doc.items[0].unit, "legal/clause-a");
  assert.equal(doc.items[0].title, "body-nonempty");
  assert.equal(doc.items[0].reasoning, "正文存在");
  assert.deepEqual(doc.items[0].artifacts, ["artifact://a/1"]);
  assert.equal(doc.items[3].reasoning, "缺签约主体");

  // 总判定与逐条聚合规则一致：3 pass / 1 fail → fail，pass_rate = 3/4
  assert.equal(doc.overall.verdict, "fail");
  assert.equal(doc.overall.verdict_source, "aggregated_from_items");
  assert.deepEqual(doc.overall.counts, { pass: 3, fail: 1, invalid: 0, other: 0 });
  assert.equal(doc.overall.n_passed, 3);
  assert.equal(doc.overall.n_criteria, 4);
  assert.equal(doc.overall.pass_rate, 0.75);
  assert.equal(doc.overall.reported_outcome, "fail");
  assert.equal(doc.overall.matches_reported, true);
  assert.equal(doc.overall.denominator_rule, OVERALL_DENOMINATOR_RULE);
  assert.equal(doc.overall.aggregation_rule, OVERALL_AGGREGATION_RULE);
  assert.equal(doc.overall.n_quarantined, 0);
  assert.deepEqual(doc.quarantined.items, []);
  assert.deepEqual(doc.warnings, []);
});

test("acc-bench-ve-1: overall verdict is computed from items, with invalid excluded from the denominator", () => {
  const allPass = buildVerdictExport(
    completedBatch({
      outcome: "pass",
      criteria_results: [
        { criterion_id: "c1", verdict: "PASS" },
        { criterion_id: "c2", verdict: "pass" },
      ],
    }),
  );
  assert.equal(allPass.overall.verdict, "pass");
  assert.equal(allPass.overall.pass_rate, 1);
  assert.equal(allPass.overall.matches_reported, true);

  const withInvalid = buildVerdictExport(
    completedBatch({
      outcome: "inconclusive",
      criteria_results: [
        { criterion_id: "c1", verdict: "PASS" },
        { criterion_id: "c2", verdict: "PASS" },
        { criterion_id: "c3", verdict: "INVALID" },
      ],
    }),
  );
  assert.equal(withInvalid.overall.verdict, "inconclusive");
  assert.deepEqual(withInvalid.overall.counts, {
    pass: 2,
    fail: 0,
    invalid: 1,
    other: 0,
  });
  assert.equal(withInvalid.overall.n_criteria, 2, "invalid is not in the denominator");
  assert.equal(withInvalid.overall.pass_rate, 1);

  const empty = buildVerdictExport(
    completedBatch({ outcome: "pass", criteria_results: [] }),
  );
  assert.equal(empty.overall.verdict, "inconclusive", "no judged items cannot be pass");
  assert.equal(empty.overall.n_criteria, 0);
  assert.equal(empty.overall.pass_rate, null);
});

test("acc-bench-ve-1: peer-reported outcome mismatch is surfaced, aggregate stays authoritative", () => {
  const doc = buildVerdictExport(completedBatch({ outcome: "pass" }));
  assert.equal(doc.overall.verdict, "fail", "aggregate overrides the reported pass");
  assert.equal(doc.overall.reported_outcome, "pass");
  assert.equal(doc.overall.matches_reported, false);
  assert.equal(doc.warnings.length, 1);
  assert.match(doc.warnings[0], /总判定与逐条聚合不一致/);
});

// ── acc-bench-ve-2：隔离条目单独成节并注明原因，不混入通过率分母 ─────────────
test("acc-bench-ve-2: quarantined items get their own section with reasons and stay out of the denominator", () => {
  const batch = completedBatch({
    outcome: "pass",
    criteria_results: [
      { criterion_id: "c1", title: "正文字段", verdict: "PASS" },
      { criterion_id: "c2", title: "主体字段", verdict: "PASS" },
      {
        criterion_id: "c3",
        title: "错版判据",
        verdict: "FAIL",
        reasoning: "样例集错版导致的误判",
        quarantined: true,
        quarantine_reason: "样例集错版：该判据不在本次评测口径内",
        quarantined_at: "2026-12-27T12:00:00Z",
        actor: "eval-lead",
      },
    ],
  });

  const doc = buildVerdictExport(batch);

  // 隔离条目单独成节，带原因与判定原值
  assert.equal(doc.quarantined.count, 1);
  assert.equal(doc.quarantined.excluded_from_denominator, true);
  assert.equal(doc.quarantined.items.length, 1);
  const q = doc.quarantined.items[0];
  assert.equal(q.criterion_id, "c3");
  assert.equal(q.verdict_raw, "FAIL");
  assert.equal(q.reason, "样例集错版：该判据不在本次评测口径内");
  assert.equal(q.quarantined_at, "2026-12-27T12:00:00Z");
  assert.equal(q.actor, "eval-lead");
  assert.equal(q.quarantine_scope, "item");

  // 不混入 items，也不混入通过率分母：2 PASS → pass，分母是 2 不是 3
  assert.deepEqual(doc.items.map((item) => item.criterion_id), ["c1", "c2"]);
  assert.deepEqual(doc.overall.counts, { pass: 2, fail: 0, invalid: 0, other: 0 });
  assert.equal(doc.overall.n_passed, 2);
  assert.equal(doc.overall.n_criteria, 2);
  assert.equal(doc.overall.pass_rate, 1);
  assert.equal(doc.overall.n_quarantined, 1);
  assert.equal(doc.overall.n_items_total, 3);
  assert.equal(doc.overall.n_items_included, 2);
  assert.equal(doc.overall.verdict, "pass");

  // 也接受 status / quarantine 对象形式的隔离标记
  const statusForm = buildVerdictExport(
    completedBatch({
      outcome: "pass",
      criteria_results: [
        { criterion_id: "c1", verdict: "PASS" },
        {
          criterion_id: "c2",
          verdict: "FAIL",
          status: "quarantined",
          quarantine: { reason: "rubric 配错" },
        },
      ],
    }),
  );
  assert.equal(statusForm.quarantined.items[0].reason, "rubric 配错");
  assert.equal(statusForm.overall.n_criteria, 1);
  assert.equal(statusForm.overall.verdict, "pass");
});

test("acc-bench-ve-2: a quarantined item without a reason is refused (fail closed)", () => {
  const batch = completedBatch({
    criteria_results: [
      { criterion_id: "c1", verdict: "PASS" },
      { criterion_id: "c2", verdict: "FAIL", quarantined: true },
    ],
  });
  assert.throws(
    () => buildVerdictExport(batch),
    (err) => err?.code === "QUARANTINE_REASON_REQUIRED" && /c2/.test(err.message),
  );
});

test("acc-bench-ve-2: active batch-level quarantine from the ledger moves every item into the quarantined section", () => {
  const ledger = quarantineBatch([], {
    batchId: 41,
    domain: "legal",
    reason: "rubric 配错：contract_sale_v2 满分项错配",
    at: "2026-12-27T13:00:00Z",
    actor: "steward",
  });
  const doc = buildVerdictExport(completedBatch({ outcome: "fail" }), {
    quarantineLedger: ledger,
  });

  assert.equal(doc.items.length, 0);
  assert.equal(doc.quarantined.count, 4);
  assert.ok(
    doc.quarantined.items.every(
      (item) =>
        item.reason === "rubric 配错：contract_sale_v2 满分项错配" &&
        item.quarantine_scope === "batch",
    ),
  );
  assert.equal(doc.overall.n_quarantined, 4);
  assert.equal(doc.overall.n_items_included, 0);
  assert.equal(doc.overall.n_criteria, 0);
  assert.equal(doc.overall.pass_rate, null);
  assert.equal(doc.overall.verdict, "inconclusive");
  assert.equal(doc.batch_quarantine.status, "quarantined");
  assert.equal(doc.batch_quarantine.excluded_from_pass_rate, true);
  assert.equal(doc.batch_quarantine.reason, "rubric 配错：contract_sale_v2 满分项错配");

  // 复核撤销隔离后，账本状态标明 reinstated，条目恢复计入分母
  const revoked = revokeBatchQuarantine(ledger, {
    batchId: 41,
    reason: "复核：样例集与 rubric 已修正，恢复计入",
    at: "2026-12-27T14:00:00Z",
    actor: "steward",
  });
  const restored = buildVerdictExport(completedBatch(), {
    quarantineLedger: revoked,
  });
  assert.equal(restored.items.length, 4);
  assert.equal(restored.quarantined.count, 0);
  assert.equal(restored.overall.n_criteria, 4);
  assert.equal(restored.overall.verdict, "fail");
  assert.equal(restored.batch_quarantine.status, "reinstated");
  assert.equal(restored.batch_quarantine.excluded_from_pass_rate, false);
  assert.equal(restored.batch_quarantine.revocation_reason, "复核：样例集与 rubric 已修正，恢复计入");
});

test("missing per-item verdicts fail closed instead of exporting an empty pass", () => {
  assert.throws(
    () => buildVerdictExport({ id: 41, outcome: "pass" }),
    (err) => err?.code === "ITEMS_REQUIRED",
  );
});

// ── 文件产物与 MCP / client 导出面 ──────────────────────────────────────────
test("export document serialises and writes to a real machine-readable JSON file", () => {
  const dir = tempDir();
  try {
    const doc = buildVerdictExport(completedBatch());
    assert.deepEqual(JSON.parse(renderVerdictExportJson(doc)), doc);

    const target = path.join(dir, "nested", "batch-41-verdict.json");
    const receipt = writeVerdictExportFile(doc, target);
    assert.equal(receipt.path, path.resolve(target));
    assert.equal(receipt.schema, BATCH_VERDICT_EXPORT_SCHEMA);
    assert.ok(receipt.bytes > 0);
    assert.ok(fs.existsSync(target));

    const text = fs.readFileSync(target, "utf8");
    assert.ok(text.endsWith("\n"));
    const parsed = readVerdictExportFile(target);
    assert.equal(parsed.schema, BATCH_VERDICT_EXPORT_SCHEMA);
    assert.equal(parsed.items.length, 4);
    assert.equal(parsed.overall.verdict, "fail");

    assert.throws(() => writeVerdictExportFile({ schema: "other" }, target), /unexpected schema/);
    assert.throws(() => writeVerdictExportFile(doc, "   "), /outputPath is required/);
    assert.equal(exportBatchVerdict, buildVerdictExport);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("bench_verdict_export MCP tool exports a verdict and writes the JSON file", async () => {
  const dir = tempDir();
  try {
    const detail = completedBatch();
    const sent = [];
    const transport = async (req) => {
      sent.push(req);
      if (req.url.endsWith("/verdicts/41")) return jsonResponse(200, { verdict: detail });
      throw new Error(`unexpected url ${req.url}`);
    };
    const target = path.join(dir, "verdict-41.json");

    const res = await toolVerdictExport(
      { run_id: 41, output_path: target, exported_at: "2026-12-28T00:00:00Z" },
      { env: ENV, transport, quarantineLedger: [] },
    );
    assert.equal(res.isError, undefined);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].method, "GET");
    assert.equal(sent[0].url, "http://bench.test/api/v1/distribution/legal/verdicts/41");
    assert.equal(sent[0].headers["x-consumer-token"], ENV.BENCH_FLEET_TOKEN);

    const body = JSON.parse(res.content[0].text);
    assert.equal(body.schema, BATCH_VERDICT_EXPORT_SCHEMA);
    assert.equal(body.batch.id, 41);
    assert.equal(body.batch.domain, "legal");
    assert.equal(body.items.length, 4);
    assert.equal(body.overall.verdict, "fail");
    assert.equal(body.export_file.path, path.resolve(target));
    assert.equal(body.overall.verdict, "fail");

    // 落盘文件本身也是完整机读产物（不含仅响应层的 export_file）
    const onDisk = readVerdictExportFile(target);
    assert.equal(onDisk.schema, BATCH_VERDICT_EXPORT_SCHEMA);
    assert.equal(onDisk.items.length, 4);
    assert.equal(onDisk.overall.pass_rate, 0.75);
    assert.equal(onDisk.items[3].verdict, "fail");
    assert.equal("export_file" in onDisk, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("bench_verdict_export MCP tool honors a temp quarantine ledger and refuses bad ids before network", async () => {
  const dir = tempDir();
  try {
    const ledgerPath = path.join(dir, "quarantine.json");
    writeQuarantineLedger(
      quarantineBatch([], {
        batchId: 41,
        reason: "离群批次",
        at: "2026-12-27T13:00:00Z",
      }),
      { path: ledgerPath },
    );
    const detail = completedBatch({
      criteria_results: [
        { criterion_id: "c1", verdict: "PASS" },
        {
          criterion_id: "c2",
          verdict: "FAIL",
          quarantined: true,
          quarantine_reason: "错版判据",
        },
      ],
    });
    const transport = async (req) => {
      if (req.url.endsWith("/verdicts/41")) return jsonResponse(200, { verdict: detail });
      throw new Error(`unexpected url ${req.url}`);
    };

    // 批次级隔离账本（从 ledgerPath 读）优先整批隔离
    const res = await toolVerdictExport(
      { run_id: 41 },
      { env: ENV, transport, ledgerPath },
    );
    assert.equal(res.isError, undefined);
    const body = JSON.parse(res.content[0].text);
    assert.equal(body.overall.n_quarantined, 2);
    assert.equal(body.overall.n_criteria, 0);
    assert.equal(body.overall.pass_rate, null);
    assert.equal(body.overall.verdict, "inconclusive");
    assert.equal(body.quarantined.items[0].reason, "离群批次");
    assert.equal(body.export_file, undefined);

    // 非法 run_id 在发请求前拒绝
    let called = false;
    const badTransport = async () => {
      called = true;
      return jsonResponse(500, {});
    };
    const bad = await toolVerdictExport(
      { run_id: "nope" },
      { env: ENV, transport: badTransport, quarantineLedger: [] },
    );
    assert.equal(bad.isError, true);
    assert.match(bad.content[0].text, /runId must be a positive integer/);
    assert.equal(called, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("exportVerdictBatch client exports quarantined items from a real verdict read", async () => {
  const detail = completedBatch({
    outcome: "pass",
    criteria_results: [
      { criterion_id: "c1", verdict: "PASS" },
      {
        criterion_id: "c2",
        verdict: "FAIL",
        quarantined: true,
        quarantine_reason: "样例集错版",
      },
    ],
  });
  const transport = async (req) => {
    if (req.url.endsWith("/verdicts/41")) return jsonResponse(200, { verdict: detail });
    throw new Error(`unexpected url ${req.url}`);
  };
  const doc = await exportVerdictBatch(
    41,
    { quarantineLedger: [] },
    { env: ENV, transport },
  );
  assert.equal(doc.schema, BATCH_VERDICT_EXPORT_SCHEMA);
  assert.equal(doc.items.length, 1);
  assert.equal(doc.quarantined.items[0].reason, "样例集错版");
  assert.equal(doc.overall.verdict, "pass");
  assert.equal(doc.overall.n_criteria, 1);
});