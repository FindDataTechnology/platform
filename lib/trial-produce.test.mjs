// lib/trial-produce.test.mjs —— career us-a-trial-produce 验收
//
// acc-a-trial-1：三件套已确认 → 执行试作 → 交付物与停止点严格按确认边界；
//                产出带可复跑证据（命令/路径）；越界请求拒绝并回报。
// acc-a-trial-2：试作结果产出 → 提交对方 → 结果同时进本地履约记录
//                （承诺 id+判据版本+证据+日期），陈旧可追溯。
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  SCHEMA,
  TrialProduceError,
  checkTrialRequest,
  confirmTrialBoundary,
  countsOf,
  emptyFulfillmentStore,
  executeTrial,
  readFulfillmentView,
  recordTrialSubmission,
  scanStaleFulfillments,
} from "./trial-produce.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "scripts", "trial-produce.mjs");
const NOW = "2026-12-28T02:00:00.000Z";

function tmpDir(t, prefix = "trial-produce-") {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runCli(args) {
  const res = spawnSync(process.execPath, [CLI, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 30_000,
  });
  let json = null;
  try {
    json = JSON.parse(res.stdout);
  } catch {
    /* 非 JSON 输出（人读面） */
  }
  return { status: res.status, stdout: res.stdout, stderr: res.stderr, json };
}

const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");

const BOUNDARY_INPUT = Object.freeze({
  commitmentId: "cm-trial-20261228",
  criteriaVersion: "v1",
  deliverables: [
    { id: "d1", title: "竞品调研摘要（1 页）" },
    { id: "d2", title: "可复跑的数据清洗脚本" },
  ],
  stopPoint: "做到可评审草稿与复跑命令为止，不做部署与对外发布",
  paid: { paid: false, note: "双方确认本次试作为无偿能力展示" },
  consent: {
    ownership: "试作成果归候选方所有",
    usage: "仅用于本次招聘评估",
    confirmedBy: ["seeker", "counterparty"],
    confirmedAt: "2026-12-28T01:30:00.000Z",
  },
});

const OUTPUTS = Object.freeze({
  d1: { content: "# 竞品调研摘要\n\n结论：……\n", path: "report/summary.md", command: 'node -e "process.exit(0)"' },
  d2: { content: "console.log('clean')\n", path: "scripts/clean.mjs", command: 'node -e "process.exit(0)"' },
});

function confirmedBoundary(input = BOUNDARY_INPUT) {
  const r = confirmTrialBoundary(input);
  assert.equal(r.confirmed, true, `三件套应确认通过：${JSON.stringify(r.missing)}`);
  return r.boundary;
}

function deliveredOutcome(input = BOUNDARY_INPUT) {
  const boundary = confirmedBoundary(input);
  const outcome = executeTrial({ boundary, outputs: OUTPUTS }, { now: NOW });
  assert.equal(outcome.status, "delivered");
  return { boundary, outcome };
}

// ── 三件套确认 ────────────────────────────────────────────────────────────

test("confirmTrialBoundary：三件套齐备 → confirmed，边界 id 内容寻址", () => {
  const a = confirmTrialBoundary(BOUNDARY_INPUT);
  assert.equal(a.ok, true);
  assert.equal(a.confirmed, true);
  assert.equal(a.missing.length, 0);
  assert.match(a.boundary.id, /^tb-[0-9a-f]{12}$/);
  assert.equal(a.boundary.schema, SCHEMA);
  assert.equal(a.boundary.commitmentId, "cm-trial-20261228");
  assert.equal(a.boundary.criteriaVersion, "v1");
  assert.deepEqual(
    a.boundary.deliverables.map((d) => d.id),
    ["d1", "d2"],
  );
  assert.equal(a.boundary.stopPoint, BOUNDARY_INPUT.stopPoint);
  assert.equal(a.boundary.paid.paid, false);
  assert.deepEqual(a.boundary.consent.confirmedBy, ["seeker", "counterparty"]);

  const b = confirmTrialBoundary({ ...BOUNDARY_INPUT });
  assert.equal(b.boundary.id, a.boundary.id, "同内容同 id（不因确认/校验时刻改变）");
  const changed = confirmTrialBoundary({ ...BOUNDARY_INPUT, paid: true });
  assert.notEqual(changed.boundary.id, a.boundary.id, "付费与否变化 → 新边界");
});

test("confirmTrialBoundary：缺任一三件套 → confirmed=false 且 missing 点名缺项", () => {
  const cases = [
    [{ ...BOUNDARY_INPUT, deliverables: undefined }, "deliverables"],
    [{ ...BOUNDARY_INPUT, stopPoint: "  " }, "stopPoint"],
    [{ ...BOUNDARY_INPUT, paid: undefined }, "paid"],
    [{ ...BOUNDARY_INPUT, consent: { ...BOUNDARY_INPUT.consent, ownership: "" } }, "consent.ownership"],
    [{ ...BOUNDARY_INPUT, consent: { ...BOUNDARY_INPUT.consent, usage: undefined } }, "consent.usage"],
    [{ ...BOUNDARY_INPUT, consent: { ...BOUNDARY_INPUT.consent, confirmedBy: ["seeker"] } }, "consent.confirmedBy"],
    [{ ...BOUNDARY_INPUT, consent: { ...BOUNDARY_INPUT.consent, confirmedAt: undefined } }, "consent.confirmedAt"],
    [{ ...BOUNDARY_INPUT, consent: undefined }, "consent.ownership"],
  ];
  for (const [input, field] of cases) {
    const r = confirmTrialBoundary(input);
    assert.equal(r.confirmed, false, `缺 ${field} 不应确认通过`);
    assert.equal(r.boundary, null);
    assert.ok(r.missing.includes(field), `missing 应点名 ${field}：${JSON.stringify(r.missing)}`);
    assert.match(r.message, /缺项/);
  }
  // paid=false 是显式写出（合法）；paid 对象缺布尔 paid 字段是非法形态
  assert.equal(confirmTrialBoundary({ ...BOUNDARY_INPUT, paid: false }).confirmed, true);
  assert.throws(
    () => confirmTrialBoundary({ ...BOUNDARY_INPUT, paid: { amount: 100 } }),
    (err) => err instanceof TrialProduceError && err.code === "INVALID_FIELD",
  );
});

// ── 越界检查 ──────────────────────────────────────────────────────────────

test("checkTrialRequest：边界内放行；越界逐项给原因", () => {
  const boundary = confirmedBoundary();
  assert.equal(checkTrialRequest(boundary, {}).ok, true);
  assert.deepEqual(checkTrialRequest(boundary, {}).inScope, ["d1", "d2"]);
  assert.equal(checkTrialRequest(boundary, { deliverables: ["d1"] }).ok, true);

  const unknown = checkTrialRequest(boundary, { deliverables: ["d1", "d9"] });
  assert.equal(unknown.ok, false);
  assert.deepEqual(unknown.outOfBoundary, [{ item: "d9", reason: "not_in_confirmed_deliverables" }]);

  const additions = checkTrialRequest(boundary, { additions: ["把整个系统都做了"] });
  assert.deepEqual(additions.outOfBoundary, [{ item: "把整个系统都做了", reason: "addition_requires_new_boundary" }]);

  const beyond = checkTrialRequest(boundary, { continueBeyondStopPoint: true });
  assert.deepEqual(beyond.outOfBoundary, [{ item: "stopPoint", reason: "beyond_confirmed_stop_point" }]);

  const moved = checkTrialRequest(boundary, { stopPoint: "最后顺手把生产部署也做了" });
  assert.deepEqual(moved.outOfBoundary, [{ item: "stopPoint", reason: "stop_point_mismatch" }]);
});

// ── 执行试作（acc-a-trial-1） ─────────────────────────────────────────────

test("executeTrial：三件套不齐 → refused，不开工并回报缺项", () => {
  const { paid: _paid, ...noPaid } = BOUNDARY_INPUT;
  const r = executeTrial({ boundary: noPaid, outputs: OUTPUTS }, { now: NOW });
  assert.equal(r.ok, false);
  assert.equal(r.status, "refused");
  assert.equal(r.code, "BOUNDARY_INCOMPLETE");
  assert.ok(r.missing.includes("paid"));
  assert.match(r.report, /缺 paid/);
  assert.equal(r.executed, 0);
  assert.deepEqual(r.deliverables, []);
});

test("executeTrial：越界请求 → rejected + outOfBoundary 回报，执行 0 项", () => {
  const boundary = confirmedBoundary();
  const r = executeTrial(
    {
      boundary,
      request: { deliverables: ["d1", "d9"], additions: ["加做生产部署"], continueBeyondStopPoint: true },
      outputs: OUTPUTS,
    },
    { now: NOW },
  );
  assert.equal(r.ok, false);
  assert.equal(r.status, "rejected");
  assert.equal(r.code, "OUT_OF_BOUNDARY");
  assert.equal(r.executed, 0);
  assert.deepEqual(r.deliverables, []);
  const reasons = r.outOfBoundary.map((x) => `${x.item}:${x.reason}`);
  assert.ok(reasons.includes("d9:not_in_confirmed_deliverables"));
  assert.ok(reasons.includes("加做生产部署:addition_requires_new_boundary"));
  assert.ok(reasons.includes("stopPoint:beyond_confirmed_stop_point"));
  assert.match(r.report, /越界请求已拒绝/);
  assert.match(r.report, /不自动开工/);

  const extra = executeTrial({ boundary, outputs: { ...OUTPUTS, d9: { content: "x", path: "x.md" } } }, { now: NOW });
  assert.equal(extra.status, "rejected");
  assert.equal(extra.code, "OUT_OF_BOUNDARY");
  assert.deepEqual(extra.outOfBoundary, [{ item: "d9", reason: "extra_output" }]);
});

test("executeTrial：确认边界内交付物未覆盖 → incomplete；缺证据 → evidence_missing", () => {
  const boundary = confirmedBoundary();
  const incomplete = executeTrial({ boundary, outputs: { d1: OUTPUTS.d1 } }, { now: NOW });
  assert.equal(incomplete.ok, false);
  assert.equal(incomplete.status, "incomplete");
  assert.equal(incomplete.code, "DELIVERABLE_MISSING");
  assert.deepEqual(incomplete.missingDeliverables, ["d2"]);

  const noEvidence = executeTrial(
    { boundary, outputs: { d1: { content: "只有内容，没有命令也没有路径" }, d2: OUTPUTS.d2 } },
    { now: NOW },
  );
  assert.equal(noEvidence.ok, false);
  assert.equal(noEvidence.status, "evidence_missing");
  assert.equal(noEvidence.code, "EVIDENCE_MISSING");
  assert.deepEqual(noEvidence.missingEvidence, ["d1"]);
  assert.match(noEvidence.report, /可复跑证据/);
});

test("executeTrial：边界内交付 → 交付物与停止点严格按边界，证据带路径/命令/sha256", () => {
  const { boundary, outcome } = deliveredOutcome();
  assert.equal(outcome.ok, true);
  assert.equal(outcome.status, "delivered");
  assert.equal(outcome.boundaryId, boundary.id);
  assert.equal(outcome.commitmentId, "cm-trial-20261228");
  assert.equal(outcome.criteriaVersion, "v1");
  assert.equal(outcome.stopPoint, boundary.stopPoint, "停止点必须等于确认边界");
  assert.equal(outcome.stoppedAt, boundary.stopPoint);
  assert.equal(outcome.executed, 2);

  // 交付物集合/顺序严格等于确认边界（不多不少）
  assert.deepEqual(
    outcome.deliverables.map((d) => d.id),
    boundary.deliverables.map((d) => d.id),
  );
  for (const d of outcome.deliverables) {
    assert.equal(d.stoppedAt, boundary.stopPoint);
    assert.equal(d.evidence.length, 1);
    const ev = d.evidence[0];
    assert.ok(ev.path && ev.command, "证据带 path 与 command");
    assert.equal(d.sha256, sha256(OUTPUTS[d.id].content), "sha256 由内容计算（可复跑核对）");
    assert.equal(d.bytes, Buffer.byteLength(OUTPUTS[d.id].content, "utf8"));
  }
});

test("executeTrial：evidence 数组形式与命令退出码原样保留", () => {
  const boundary = confirmedBoundary();
  const r = executeTrial(
    {
      boundary,
      outputs: {
        d1: { content: "a", evidence: [{ path: "out/a.md" }, { command: "node scripts/check-a.mjs", exitCode: 0 }] },
        d2: { content: "b", path: "out/b.md" },
      },
    },
    { now: NOW },
  );
  assert.equal(r.status, "delivered");
  assert.deepEqual(r.deliverables[0].evidence, [{ path: "out/a.md" }, { command: "node scripts/check-a.mjs", exitCode: 0 }]);
  assert.equal(r.deliverables[1].evidence[0].path, "out/b.md");
});

// ── 本地履约记录（acc-a-trial-2） ────────────────────────────────────────

test("recordTrialSubmission：提交对方同时进本地履约记录（承诺 id+判据版本+证据+日期）", () => {
  const { boundary, outcome } = deliveredOutcome();
  const store0 = emptyFulfillmentStore();
  const sub = recordTrialSubmission(
    store0,
    { outcome, submittedTo: "招聘方·试作评审", date: "2026-12-28" },
    { now: "2026-12-28T09:30:00.000Z" },
  );
  assert.equal(sub.added, true);
  assert.match(sub.record.id, /^fr-[0-9a-f]{12}$/);
  assert.equal(sub.record.commitmentId, "cm-trial-20261228");
  assert.equal(sub.record.criteriaVersion, "v1");
  assert.equal(sub.record.date, "2026-12-28");
  assert.equal(sub.record.submittedTo, "招聘方·试作评审");
  assert.equal(sub.record.boundaryId, boundary.id);
  assert.equal(sub.record.stopPoint, boundary.stopPoint);
  assert.equal(sub.record.stale, false);
  assert.deepEqual(sub.record.staleReasons, []);
  assert.ok(sub.record.evidence.length >= 2);
  for (const ev of sub.record.evidence) {
    assert.ok(ev.command || ev.path, "履约证据带命令或路径");
    assert.ok(ev.deliverable, "履约证据标明交付物");
  }
  assert.equal(countsOf(sub.store).records, 1);

  // 同内容重复提交 → 返回原记录、不改写既有结论、不改账本
  const again = recordTrialSubmission(
    sub.store,
    { outcome, submittedTo: "招聘方·试作评审", date: "2026-12-28" },
    { now: "2026-12-29T09:30:00.000Z" },
  );
  assert.equal(again.added, false);
  assert.deepEqual(again.record, sub.record);
  assert.deepEqual(again.store, sub.store);

  // 未交付结果不能入账
  assert.throws(
    () => recordTrialSubmission(store0, { outcome: { ok: false, status: "rejected" }, submittedTo: "x" }),
    (err) => err instanceof TrialProduceError && err.code === "NOT_DELIVERED",
  );
  // 缺提交对象 → 拒绝
  assert.throws(
    () => recordTrialSubmission(store0, { outcome, date: "2026-12-28" }),
    (err) => err instanceof TrialProduceError && err.code === "INVALID_FIELD",
  );
});

test("scanStaleFulfillments：判据升版/到期 → 标 stale 并带 staleReasons，重复扫描幂等", () => {
  const { outcome: outcomeA } = deliveredOutcome();
  const boundaryB = confirmedBoundary({
    ...BOUNDARY_INPUT,
    commitmentId: "cm-trial-other",
    deliverables: [{ id: "x1", title: "另一份试作" }],
  });
  const outcomeOther = executeTrial(
    { boundary: boundaryB, outputs: { x1: { content: "ok", path: "x1.md", command: "true" } } },
    { now: NOW },
  );
  assert.equal(outcomeOther.status, "delivered");

  let store = emptyFulfillmentStore();
  const s1 = recordTrialSubmission(store, { outcome: outcomeA, submittedTo: "招聘方A", date: "2026-12-28" }, { now: NOW });
  store = s1.store;
  const s2 = recordTrialSubmission(
    store,
    { outcome: outcomeOther, submittedTo: "招聘方B", date: "2026-12-28", expiresAt: "2027-01-01T00:00:00.000Z" },
    { now: NOW },
  );
  store = s2.store;
  assert.equal(store.records.length, 2);

  const scanned = scanStaleFulfillments(store, {
    now: "2027-02-01T00:00:00.000Z",
    criteriaVersions: { "cm-trial-20261228": "v2" },
  });
  assert.equal(scanned.report.scanned, 2);
  assert.equal(scanned.report.changed, 2, "升版 1 条 + 到期 1 条");
  const byId = Object.fromEntries(scanned.store.records.map((r) => [r.id, r]));
  const recA = byId[s1.record.id];
  const recB = byId[s2.record.id];
  assert.equal(recA.stale, true);
  assert.ok(recA.staleReasons.includes("criterion_bumped(v1->v2)"));
  assert.equal(recB.stale, true);
  assert.ok(recB.staleReasons.some((r) => r.startsWith("expired(")), JSON.stringify(recB.staleReasons));

  const view = readFulfillmentView(scanned.store);
  assert.equal(view.counts.stale, 2);
  assert.equal(view.counts.current, 0);
  assert.equal(view.records.find((r) => r.id === s1.record.id).standing, "stale");

  // 重复扫描幂等：changed=0，账本不变
  const snapshot = JSON.stringify(scanned.store);
  const again = scanStaleFulfillments(scanned.store, {
    now: "2027-02-01T00:00:00.000Z",
    criteriaVersions: { "cm-trial-20261228": "v2" },
  });
  assert.equal(again.report.changed, 0);
  assert.equal(again.report.newlyStale.length, 0);
  assert.equal(JSON.stringify(again.store), snapshot);

  // 未受影响的记录保持 current
  const clean = scanStaleFulfillments(store, { now: "2026-12-28T12:00:00.000Z", criteriaVersions: {} });
  assert.equal(clean.report.changed, 0);
  assert.equal(readFulfillmentView(clean.store).counts.current, 2);
});

// ── CLI 端到端 ────────────────────────────────────────────────────────────

test("CLI：confirm → produce（落盘+证据命令）→ 越界拒绝 → submit → stale-scan → read", (t) => {
  const dir = tmpDir(t);
  const boundaryFile = path.join(dir, "boundary.json");
  const outputsFile = path.join(dir, "outputs.json");
  const requestFile = path.join(dir, "request.json");
  const outcomeFile = path.join(dir, "outcome.json");
  const storeFile = path.join(dir, "fulfillment.json");
  const outDir = path.join(dir, "out");
  writeFileSync(boundaryFile, JSON.stringify(BOUNDARY_INPUT));
  writeFileSync(outputsFile, JSON.stringify(OUTPUTS));

  const confirmed = runCli(["confirm", "--input", boundaryFile, "--now", NOW, "--json"]);
  assert.equal(confirmed.status, 0, confirmed.stderr);
  assert.equal(confirmed.json.confirmed, true);
  assert.match(confirmed.json.boundary.id, /^tb-[0-9a-f]{12}$/);

  const produced = runCli([
    "produce",
    "--boundary",
    boundaryFile,
    "--outputs",
    outputsFile,
    "--out-dir",
    outDir,
    "--out",
    outcomeFile,
    "--now",
    NOW,
    "--json",
  ]);
  assert.equal(produced.status, 0, produced.stderr);
  assert.equal(produced.json.status, "delivered");
  assert.equal(produced.json.stopPoint, BOUNDARY_INPUT.stopPoint);
  assert.deepEqual(
    produced.json.deliverables.map((d) => d.id),
    ["d1", "d2"],
  );
  for (const d of produced.json.deliverables) {
    const abs = path.join(outDir, d.path);
    assert.ok(existsSync(abs), `交付物落盘：${abs}`);
    assert.equal(sha256(readFileSync(abs, "utf8")), d.sha256, "落盘内容 sha256 == 证据 sha256");
    assert.equal(d.evidence[0].exitCode, 0);
    assert.ok(d.evidence[0].command);
  }
  assert.ok(existsSync(outcomeFile), "outcome 留证文件写入");

  // 越界请求：拒绝并回报，且不落盘、不执行
  writeFileSync(requestFile, JSON.stringify({ additions: ["加做生产部署"], continueBeyondStopPoint: true }));
  const outDir2 = path.join(dir, "out-rejected");
  const rejected = runCli([
    "produce",
    "--boundary",
    boundaryFile,
    "--outputs",
    outputsFile,
    "--request",
    requestFile,
    "--out-dir",
    outDir2,
    "--now",
    NOW,
    "--json",
  ]);
  assert.equal(rejected.status, 1);
  assert.equal(rejected.json.status, "rejected");
  assert.equal(rejected.json.code, "OUT_OF_BOUNDARY");
  assert.equal(rejected.json.executed, 0);
  assert.ok(rejected.json.outOfBoundary.some((x) => x.reason === "addition_requires_new_boundary"));
  assert.ok(rejected.json.outOfBoundary.some((x) => x.reason === "beyond_confirmed_stop_point"));
  assert.equal(existsSync(outDir2), false, "越界请求不产出任何文件");

  // 三件套缺项：不开工 + 回报缺项
  const { paid: _dropPaid, ...noPaid } = BOUNDARY_INPUT;
  const noPaidFile = path.join(dir, "boundary-no-paid.json");
  writeFileSync(noPaidFile, JSON.stringify(noPaid));
  const refused = runCli([
    "produce",
    "--boundary",
    noPaidFile,
    "--outputs",
    outputsFile,
    "--out-dir",
    path.join(dir, "out-refused"),
    "--now",
    NOW,
    "--json",
  ]);
  assert.equal(refused.status, 1);
  assert.equal(refused.json.status, "refused");
  assert.equal(refused.json.code, "BOUNDARY_INCOMPLETE");
  assert.ok(refused.json.missing.includes("paid"));

  // 证据命令失败：不交付
  const badOutputsFile = path.join(dir, "outputs-bad.json");
  writeFileSync(
    badOutputsFile,
    JSON.stringify({
      ...OUTPUTS,
      d2: { content: "console.log('clean')\n", path: "scripts/clean.mjs", command: 'node -e "process.exit(3)"' },
    }),
  );
  const bad = runCli([
    "produce",
    "--boundary",
    boundaryFile,
    "--outputs",
    badOutputsFile,
    "--out-dir",
    path.join(dir, "out-bad"),
    "--now",
    NOW,
    "--json",
  ]);
  assert.equal(bad.status, 1);
  assert.equal(bad.json.status, "failed");
  assert.equal(bad.json.code, "EVIDENCE_COMMAND_FAILED");
  assert.equal(bad.json.failedCommands[0].exitCode, 3);

  // 提交入本地履约记录
  const submitted = runCli([
    "submit",
    "--outcome",
    outcomeFile,
    "--store",
    storeFile,
    "--to",
    "招聘方·试作评审",
    "--date",
    "2026-12-28",
    "--now",
    "2026-12-28T09:30:00.000Z",
    "--json",
  ]);
  assert.equal(submitted.status, 0, submitted.stderr);
  assert.equal(submitted.json.added, true);
  assert.equal(submitted.json.record.commitmentId, "cm-trial-20261228");
  assert.equal(submitted.json.record.criteriaVersion, "v1");
  assert.equal(submitted.json.record.date, "2026-12-28");
  assert.equal(submitted.json.record.submittedTo, "招聘方·试作评审");
  assert.ok(submitted.json.record.evidence.length >= 2);

  const read1 = runCli(["read", "--store", storeFile, "--json"]);
  assert.equal(read1.status, 0);
  assert.equal(read1.json.counts.records, 1);
  assert.equal(read1.json.counts.current, 1);
  assert.equal(read1.json.records[0].standing, "current");

  const scan1 = runCli([
    "stale-scan",
    "--store",
    storeFile,
    "--now",
    "2027-01-15T00:00:00.000Z",
    "--criteria",
    "cm-trial-20261228=v2",
    "--json",
  ]);
  assert.equal(scan1.status, 0, scan1.stderr);
  assert.equal(scan1.json.changed, 1);
  assert.ok(scan1.json.newlyStale[0].reasons.includes("criterion_bumped(v1->v2)"));

  const read2 = runCli(["read", "--store", storeFile, "--json"]);
  assert.equal(read2.json.counts.stale, 1);
  assert.equal(read2.json.records[0].standing, "stale");
  assert.ok(read2.json.records[0].staleReasons.includes("criterion_bumped(v1->v2)"));

  const scan2 = runCli([
    "stale-scan",
    "--store",
    storeFile,
    "--now",
    "2027-01-15T00:00:00.000Z",
    "--criteria",
    "cm-trial-20261228=v2",
    "--json",
  ]);
  assert.equal(scan2.json.changed, 0);
});

test("CLI：submit --expires-at → 到期 stale-scan 标 expired 并追加 staleReasons，重复扫描幂等", (t) => {
  const dir = tmpDir(t);
  const boundaryFile = path.join(dir, "boundary.json");
  const outputsFile = path.join(dir, "outputs.json");
  const outcomeFile = path.join(dir, "outcome.json");
  const storeFile = path.join(dir, "fulfillment.json");
  const outDir = path.join(dir, "out");
  writeFileSync(boundaryFile, JSON.stringify(BOUNDARY_INPUT));
  writeFileSync(outputsFile, JSON.stringify(OUTPUTS));

  const produced = runCli([
    "produce",
    "--boundary",
    boundaryFile,
    "--outputs",
    outputsFile,
    "--out-dir",
    outDir,
    "--out",
    outcomeFile,
    "--now",
    NOW,
    "--json",
  ]);
  assert.equal(produced.status, 0, produced.stderr);

  const submitted = runCli([
    "submit",
    "--outcome",
    outcomeFile,
    "--store",
    storeFile,
    "--to",
    "招聘方·到期复核",
    "--date",
    "2026-12-28",
    "--expires-at",
    "2027-01-10T00:00:00.000Z",
    "--now",
    "2026-12-28T09:30:00.000Z",
    "--json",
  ]);
  assert.equal(submitted.status, 0, submitted.stderr);
  assert.equal(submitted.json.record.expiresAt, "2027-01-10T00:00:00.000Z");

  // 未到期：保持 current，扫描 changed=0
  const before = runCli(["stale-scan", "--store", storeFile, "--now", "2027-01-05T00:00:00.000Z", "--json"]);
  assert.equal(before.status, 0, before.stderr);
  assert.equal(before.json.changed, 0);

  // 到期（now > expiresAt）：标 stale 并追加 expired(<iso>)
  const expired = runCli(["stale-scan", "--store", storeFile, "--now", "2027-01-15T00:00:00.000Z", "--json"]);
  assert.equal(expired.status, 0, expired.stderr);
  assert.equal(expired.json.changed, 1);
  assert.ok(expired.json.newlyStale[0].reasons.includes("expired(2027-01-10T00:00:00.000Z)"));

  const read = runCli(["read", "--store", storeFile, "--json"]);
  assert.equal(read.json.counts.stale, 1);
  assert.equal(read.json.records[0].standing, "stale");
  assert.ok(read.json.records[0].staleReasons.includes("expired(2027-01-10T00:00:00.000Z)"));

  const again = runCli(["stale-scan", "--store", storeFile, "--now", "2027-01-15T00:00:00.000Z", "--json"]);
  assert.equal(again.json.changed, 0, "重复扫描幂等");
});
