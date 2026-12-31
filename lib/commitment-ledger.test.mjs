// lib/commitment-ledger.test.mjs —— career us-a-commitment-ledger 验收
//
// acc-a-ledger-1：承诺/裁决登记返回记录 id；同内容重复登记返回原记录，不改写既有结论。
// acc-a-ledger-2：判据升版或裁决到期 → 陈旧扫描标 stale 并在读面区分；扫描幂等。
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  SCHEMA,
  VERDICT_STATES,
  CommitmentLedgerError,
  countsOf,
  currentCriteriaVersionMap,
  emptyLedger,
  normalizeLedger,
  readView,
  registerCommitment,
  registerCriterion,
  registerVerdict,
  scanStale,
} from "./commitment-ledger.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "scripts", "commitment-ledger.mjs");
const NOW = "2026-12-27T12:00:00.000Z";

function tmpDir(t, prefix = "commitment-ledger-") {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runCli(args) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 30_000,
  });
}

const COMMITMENT_INPUT = Object.freeze({
  deliver: ["一份周报草稿"],
  refuse: ["不写生产", "不对外发布"],
  criteria: [{ criterion: "weekly-report", version: 1, kind: "report-landed" }],
  deadline: "2027-06-30T00:00:00Z",
  atRisk: 50,
  executorKind: "human-with-agents",
});

const VERDICT_INPUT = Object.freeze({
  state: "pass",
  verdictBy: "judge-alice",
  evidence: [{ rerun: "node scripts/commitment-ledger.mjs read" }],
  decidedAt: "2026-12-27T00:00:00.000Z",
  expiresAt: "2027-06-30T00:00:00Z",
});

function seedCommitment(extra = {}) {
  const res = registerCommitment(emptyLedger(), { ...COMMITMENT_INPUT, ...extra }, { now: NOW });
  assert.equal(res.added, true);
  return res;
}

test("schema/词表/空账本：三态闭集、ID 形态、账本外壳 fail-closed", () => {
  assert.equal(SCHEMA, "commitment-ledger/v1");
  assert.deepEqual([...VERDICT_STATES], ["pass", "fail", "undecidable"]);
  assert.deepEqual(emptyLedger(), {
    schema: "commitment-ledger/v1",
    commitments: [],
    criteria: [],
    verdicts: [],
  });
  assert.deepEqual(countsOf(emptyLedger()), { commitments: 0, criteria: 0, verdicts: 0 });
  assert.throws(() => normalizeLedger(null), /登记账必须是 JSON 对象/);
  assert.throws(() => normalizeLedger({ schema: "other", commitments: [], criteria: [], verdicts: [] }), /schema/);
  assert.throws(
    () => normalizeLedger({ schema: SCHEMA, commitments: [] }),
    (err) => err instanceof CommitmentLedgerError && err.code === "LEDGER_INVALID" && /缺少数组/.test(err.message),
  );
});

test("acc-a-ledger-1：承诺登记返回内容寻址 id；重复登记原样返回且不改写", () => {
  const { ledger, record } = seedCommitment();
  assert.match(record.id, /^cm-[0-9a-f]{12}$/);
  assert.deepEqual(record.deliver, ["一份周报草稿"]);
  assert.deepEqual(record.refuse, ["不写生产", "不对外发布"]);
  assert.equal(record.deadline, "2027-06-30T00:00:00.000Z");
  assert.equal(record.atRisk, 50);
  assert.deepEqual(record.criteriaVersion, { "weekly-report": 1 });
  assert.equal(ledger.commitments.length, 1);
  assert.equal(ledger.criteria.length, 1);
  assert.match(ledger.criteria[0].id, /^cr-[0-9a-f]{12}$/);
  assert.equal(ledger.criteria[0].version, 1);

  const before = JSON.stringify(ledger);
  const again = registerCommitment(ledger, { ...COMMITMENT_INPUT }, { now: "2028-01-01T00:00:00.000Z" });
  assert.equal(again.added, false);
  assert.equal(again.record.id, record.id);
  assert.deepEqual(again.record, record, "重复登记返回原记录（含原 createdAt）");
  assert.equal(JSON.stringify(again.ledger), before, "重复登记不改账本");
  assert.equal(again.ledger.criteria.length, 1, "初始判据不重复落账");

  // 同 id 不同内容：拒绝覆盖
  const custom = registerCommitment(emptyLedger(), { ...COMMITMENT_INPUT, id: "cm-seed20261227" }, { now: NOW });
  assert.equal(custom.record.id, "cm-seed20261227");
  assert.throws(
    () =>
      registerCommitment(custom.ledger, { ...COMMITMENT_INPUT, id: "cm-seed20261227", atRisk: 99 }, { now: NOW }),
    (err) => err instanceof CommitmentLedgerError && err.code === "COMMITMENT_ID_CONFLICT",
  );

  // 四件齐备：缺判据 / 缺期限 / 缺在险额 / 非数字在险额 均拒绝
  assert.throws(
    () => registerCommitment(emptyLedger(), { ...COMMITMENT_INPUT, criteria: [] }),
    (err) => err.code === "INVALID_FIELD",
  );
  assert.throws(
    () => registerCommitment(emptyLedger(), { ...COMMITMENT_INPUT, deadline: "not-a-date" }),
    (err) => err.code === "INVALID_FIELD",
  );
  assert.throws(
    () => registerCommitment(emptyLedger(), { ...COMMITMENT_INPUT, atRisk: -1 }),
    (err) => err.code === "INVALID_FIELD",
  );
  assert.throws(
    () => registerCommitment(emptyLedger(), { ...COMMITMENT_INPUT, refuse: [] }),
    (err) => err.code === "INVALID_FIELD",
  );
});

test("判据登记：同内容幂等、内容变化自动升版、同版本冲突拒绝覆盖", () => {
  const { ledger, record } = seedCommitment();
  const cid = record.id;

  // 与初始判据同内容重复登记 → 原记录
  const same = registerCriterion(ledger, { commitmentId: cid, criterion: "weekly-report", kind: "report-landed" }, { now: NOW });
  assert.equal(same.added, false);
  assert.equal(same.record.version, 1);
  assert.equal(same.ledger.criteria.length, 1);

  // 显式升版 v2（旧 v1 保留）
  const bumped = registerCriterion(
    ledger,
    { commitmentId: cid, criterion: "weekly-report", version: 2, kind: "report-landed" },
    { now: NOW },
  );
  assert.equal(bumped.added, true);
  assert.equal(bumped.record.version, 2);
  assert.notEqual(bumped.record.id, ledger.criteria[0].id);
  assert.equal(bumped.ledger.criteria.length, 2);
  assert.deepEqual(currentCriteriaVersionMap(bumped.ledger, cid), { "weekly-report": 2 });

  // 同版本同内容重复登记 → 幂等原记录；同版本不同内容 → 拒绝覆盖
  const bumpAgain = registerCriterion(
    bumped.ledger,
    { commitmentId: cid, criterion: "weekly-report", version: 2, kind: "report-landed" },
    { now: NOW },
  );
  assert.equal(bumpAgain.added, false);
  assert.equal(bumpAgain.record.id, bumped.record.id);
  assert.throws(
    () =>
      registerCriterion(
        bumped.ledger,
        { commitmentId: cid, criterion: "weekly-report", version: 2, kind: "different-kind" },
        { now: NOW },
      ),
    (err) => err instanceof CommitmentLedgerError && err.code === "CRITERION_VERSION_CONFLICT",
  );

  // 省略 version：内容变化自动升到 v3；重复该调用幂等返回 v3
  const auto = registerCriterion(
    bumped.ledger,
    { commitmentId: cid, criterion: "weekly-report", kind: "report-landed-v2" },
    { now: NOW },
  );
  assert.equal(auto.added, true);
  assert.equal(auto.record.version, 3);
  const autoAgain = registerCriterion(
    auto.ledger,
    { commitmentId: cid, criterion: "weekly-report", kind: "report-landed-v2" },
    { now: NOW },
  );
  assert.equal(autoAgain.added, false);
  assert.equal(autoAgain.record.id, auto.record.id);

  // 判据必须挂在已登记承诺上
  assert.throws(
    () => registerCriterion(emptyLedger(), { commitmentId: "cm-missing", criterion: "x", kind: "k" }),
    (err) => err.code === "COMMITMENT_NOT_FOUND",
  );
});

test("acc-a-ledger-1：裁决登记返回原记录，重复登记不改写既有结论与时间", () => {
  const { ledger, record: commitment } = seedCommitment();
  const input = { ...VERDICT_INPUT, commitmentId: commitment.id };
  const first = registerVerdict(ledger, input, { now: NOW });
  assert.equal(first.added, true);
  assert.match(first.record.id, /^v-[0-9a-f]{12}$/);
  assert.equal(first.record.state, "pass");
  assert.equal(first.record.stale, false);
  assert.deepEqual(first.record.staleReasons, []);
  assert.deepEqual(first.record.criterionVersions, { "weekly-report": 1 });
  assert.equal(first.record.expiresAt, "2027-06-30T00:00:00.000Z");

  const before = JSON.stringify(first.ledger);
  const again = registerVerdict(first.ledger, input, { now: "2028-01-01T00:00:00.000Z" });
  assert.equal(again.added, false);
  assert.equal(again.record.id, first.record.id);
  assert.deepEqual(again.record, first.record, "重复登记返回原裁决（含原 decidedAt）");
  assert.equal(JSON.stringify(again.ledger), before, "重复登记不改账本");

  // 显式 id 冲突：同 id 不同结论（pass→fail）拒绝覆盖
  const customInput = { ...input, id: "v-seed20261227", state: "fail", reason: "x" };
  const custom = registerVerdict(first.ledger, customInput, { now: NOW });
  assert.equal(custom.record.id, "v-seed20261227");
  assert.throws(
    () => registerVerdict(custom.ledger, { ...customInput, state: "pass" }, { now: NOW }),
    (err) => err instanceof CommitmentLedgerError && err.code === "VERDICT_ID_CONFLICT",
  );

  // 三态校验：非法 state / 不存在的承诺 / undecidable 缺缺失清单
  assert.throws(
    () => registerVerdict(ledger, { ...input, state: "maybe" }),
    (err) => err.code === "INVALID_STATE",
  );
  assert.throws(
    () => registerVerdict(ledger, { ...input, commitmentId: "cm-nope" }),
    (err) => err.code === "COMMITMENT_NOT_FOUND",
  );
  assert.throws(
    () => registerVerdict(ledger, { ...input, state: "undecidable", missing: [] }),
    (err) => err.code === "MISSING_REQUIRED",
  );
  const undecidable = registerVerdict(
    ledger,
    { ...input, state: "undecidable", missing: ["缺少周报提交记录"], evidence: [] },
    { now: NOW },
  );
  assert.equal(undecidable.record.state, "undecidable");
  assert.deepEqual(undecidable.record.missing, ["缺少周报提交记录"]);

  // criterionVersions 必须指向已在册的判据版本
  assert.throws(
    () => registerVerdict(ledger, { ...input, criterionVersions: { "weekly-report": 9 } }),
    (err) => err.code === "CRITERION_NOT_FOUND",
  );
});

test("acc-a-ledger-2：判据升版 → 陈旧扫描标 stale 并带原因；未受影响裁决保持 current", () => {
  const { ledger, record: commitment } = seedCommitment();
  const v1 = registerVerdict(
    ledger,
    { ...VERDICT_INPUT, commitmentId: commitment.id },
    { now: NOW },
  );
  const bumped = registerCriterion(
    v1.ledger,
    { commitmentId: commitment.id, criterion: "weekly-report", version: 2, kind: "report-landed" },
    { now: NOW },
  );
  // 升版后按 v2 新登记的裁决（显式钉 v2）
  const v2 = registerVerdict(
    bumped.ledger,
    {
      ...VERDICT_INPUT,
      commitmentId: commitment.id,
      criterionVersions: { "weekly-report": 2 },
      evidence: [{ rerun: "node --test lib/commitment-ledger.test.mjs" }],
    },
    { now: NOW },
  );

  const scan = scanStale(v2.ledger, { now: NOW });
  assert.equal(scan.report.scanned, 2);
  assert.equal(scan.report.changed, 1);
  assert.deepEqual(scan.report.stale, [v1.record.id]);
  assert.deepEqual(scan.report.current, [v2.record.id]);
  assert.deepEqual(scan.report.newlyStale, [
    {
      id: v1.record.id,
      commitmentId: commitment.id,
      reasons: ["criterion_bumped(weekly-report:1->2)"],
    },
  ]);
  const staleVerdict = scan.ledger.verdicts.find((v) => v.id === v1.record.id);
  assert.equal(staleVerdict.stale, true);
  assert.deepEqual(staleVerdict.staleReasons, ["criterion_bumped(weekly-report:1->2)"]);
  assert.equal(staleVerdict.state, "pass", "结论 pass 不改写，只标陈旧");
  const currentVerdict = scan.ledger.verdicts.find((v) => v.id === v2.record.id);
  assert.equal(currentVerdict.stale, false);

  // 读面区分 current / stale
  const view = readView(scan.ledger);
  assert.deepEqual(view.counts, {
    commitments: 1,
    criteria: 2,
    verdicts: 2,
    staleVerdicts: 1,
    currentVerdicts: 1,
  });
  const byId = Object.fromEntries(view.verdicts.map((v) => [v.id, v]));
  assert.equal(byId[v1.record.id].standing, "stale");
  assert.equal(byId[v1.record.id].stale, true);
  assert.deepEqual(byId[v1.record.id].staleReasons, ["criterion_bumped(weekly-report:1->2)"]);
  assert.equal(byId[v2.record.id].standing, "current");
  assert.equal(byId[v2.record.id].stale, false);
  assert.equal(view.commitments[0].criteriaVersion["weekly-report"], 2);

  // 读面过滤：--commitment 只返回该承诺
  const filtered = readView(scan.ledger, { commitmentId: commitment.id });
  assert.equal(filtered.commitments.length, 1);
  assert.equal(filtered.verdicts.length, 2);
});

test("acc-a-ledger-2：裁决到期标 stale；扫描幂等且单调（重复扫描不改账本）", () => {
  const { ledger, record: commitment } = seedCommitment();
  const expiring = registerVerdict(
    ledger,
    { ...VERDICT_INPUT, commitmentId: commitment.id, expiresAt: "2027-01-01T00:00:00Z" },
    { now: NOW },
  );
  const fresh = registerVerdict(
    expiring.ledger,
    {
      ...VERDICT_INPUT,
      commitmentId: commitment.id,
      expiresAt: "2027-06-30T00:00:00Z",
      evidence: [{ rerun: "node scripts/commitment-ledger.mjs read" }, "second-evidence"],
    },
    { now: NOW },
  );

  const scan1 = scanStale(fresh.ledger, { now: "2027-02-01T00:00:00.000Z" });
  assert.equal(scan1.report.changed, 1);
  assert.deepEqual(scan1.report.stale, [expiring.record.id]);
  const stale = scan1.ledger.verdicts.find((v) => v.id === expiring.record.id);
  assert.equal(stale.stale, true);
  assert.deepEqual(stale.staleReasons, ["expired(2027-01-01T00:00:00.000Z)"]);

  const snapshot = JSON.stringify(scan1.ledger);
  const scan2 = scanStale(scan1.ledger, { now: "2027-02-01T00:00:00.000Z" });
  assert.equal(scan2.report.changed, 0);
  assert.deepEqual(scan2.report.newlyStale, []);
  assert.equal(JSON.stringify(scan2.ledger), snapshot, "重复扫描账本逐字节一致（幂等）");
  assert.deepEqual(scan2.ledger, scan1.ledger);

  // 单调：之后用更早的时间扫描也不清除既有 stale
  const back = scanStale(scan2.ledger, { now: "2026-12-27T00:00:00.000Z" });
  assert.equal(back.report.changed, 0);
  assert.equal(back.ledger.verdicts.find((v) => v.id === expiring.record.id).stale, true);
  assert.deepEqual(
    back.ledger.verdicts.find((v) => v.id === expiring.record.id).staleReasons,
    ["expired(2027-01-01T00:00:00.000Z)"],
  );
  assert.equal(back.ledger.verdicts.find((v) => v.id === fresh.record.id).stale, false);

  // 已标 stale 的裁决被同内容重复登记：原样返回原记录（stale 不被清掉、不改写结论）
  const reregister = registerVerdict(
    scan1.ledger,
    { ...VERDICT_INPUT, commitmentId: commitment.id, expiresAt: "2027-01-01T00:00:00Z" },
    { now: "2028-01-01T00:00:00.000Z" },
  );
  assert.equal(reregister.added, false);
  assert.equal(reregister.record.id, expiring.record.id);
  assert.equal(reregister.record.stale, true, "重复登记不得把已陈旧裁决改回现行");
  assert.deepEqual(reregister.record.staleReasons, ["expired(2027-01-01T00:00:00.000Z)"]);
  assert.equal(JSON.stringify(reregister.ledger), snapshot);
});

test("陈旧扫描：新增判据与上游版本变化也标陈旧；非法 now 拒绝", () => {
  const { ledger, record: commitment } = seedCommitment();
  const verdict = registerVerdict(
    ledger,
    {
      ...VERDICT_INPUT,
      commitmentId: commitment.id,
      upstreamVersions: { "fd-info": "2026-12-06" },
    },
    { now: NOW },
  );
  // 新增一条判据（不同 name）→ 旧裁决缺该判据版本
  const added = registerCriterion(
    verdict.ledger,
    { commitmentId: commitment.id, criterion: "delivery-proof", version: 1, kind: "artifact" },
    { now: NOW },
  );
  // 上游版本变更 + 新增判据一起扫
  const scan = scanStale(added.ledger, {
    now: NOW,
    upstream: { "fd-info": "2026-12-07" },
  });
  const stale = scan.ledger.verdicts.find((v) => v.id === verdict.record.id);
  assert.equal(stale.stale, true);
  assert.deepEqual(stale.staleReasons.sort(), [
    "criterion_added(delivery-proof:1)",
    "upstream_changed(fd-info:2026-12-06->2026-12-07)",
  ]);
  assert.throws(
    () => scanStale(added.ledger, { now: "not-a-time" }),
    (err) => err instanceof CommitmentLedgerError && err.code === "INVALID_NOW",
  );
});

test("CLI：登记/幂等不重写文件/陈旧扫描/读面区分/退出码", (t) => {
  const dir = tmpDir(t);
  const ledger = path.join(dir, "ledger.json");

  const c1 = runCli([
    "register-commitment",
    "--ledger",
    ledger,
    "--data",
    JSON.stringify(COMMITMENT_INPUT),
    "--json",
  ]);
  assert.equal(c1.status, 0, c1.stderr);
  const cm = JSON.parse(c1.stdout);
  assert.equal(cm.ok, true);
  assert.equal(cm.added, true);
  assert.match(cm.id, /^cm-[0-9a-f]{12}$/);
  const firstBytes = readFileSync(ledger, "utf8");

  // 同内容重复登记：added:false，文件不被重写
  const c2 = runCli([
    "register-commitment",
    "--ledger",
    ledger,
    "--data",
    JSON.stringify(COMMITMENT_INPUT),
    "--json",
  ]);
  assert.equal(c2.status, 0, c2.stderr);
  const dup = JSON.parse(c2.stdout);
  assert.equal(dup.id, cm.id);
  assert.equal(dup.added, false);
  assert.equal(dup.duplicate, true);
  assert.deepEqual(dup.record, cm.record);
  assert.equal(readFileSync(ledger, "utf8"), firstBytes, "重复登记不改写账本文件");

  const verdictPayload = { ...VERDICT_INPUT, commitmentId: cm.id, expiresAt: "2027-01-01T00:00:00Z" };
  const v1 = runCli([
    "register-verdict",
    "--ledger",
    ledger,
    "--data",
    JSON.stringify(verdictPayload),
    "--json",
  ]);
  assert.equal(v1.status, 0, v1.stderr);
  const verdict = JSON.parse(v1.stdout);
  assert.equal(verdict.added, true);
  assert.match(verdict.id, /^v-[0-9a-f]{12}$/);

  // 判据升版
  const bump = runCli([
    "register-criterion",
    "--ledger",
    ledger,
    "--data",
    JSON.stringify({ commitmentId: cm.id, criterion: "weekly-report", version: 2, kind: "report-landed" }),
    "--json",
  ]);
  assert.equal(bump.status, 0, bump.stderr);
  assert.equal(JSON.parse(bump.stdout).record.version, 2);

  // 陈旧扫描：到期 + 判据升版
  const scan1 = runCli(["stale-scan", "--ledger", ledger, "--now", "2027-02-01T00:00:00Z", "--json"]);
  assert.equal(scan1.status, 0, scan1.stderr);
  const scanJson = JSON.parse(scan1.stdout);
  assert.equal(scanJson.changed, 1);
  assert.deepEqual(scanJson.newlyStale, [
    {
      id: verdict.id,
      commitmentId: cm.id,
      reasons: ["criterion_bumped(weekly-report:1->2)", "expired(2027-01-01T00:00:00.000Z)"],
    },
  ]);
  const staleBytes = readFileSync(ledger, "utf8");

  // 读面 JSON 与文本都区分 stale/current
  const readJson = runCli(["read", "--ledger", ledger, "--json"]);
  assert.equal(readJson.status, 0, readJson.stderr);
  const view = JSON.parse(readJson.stdout);
  assert.equal(view.verdicts[0].stale, true);
  assert.equal(view.verdicts[0].standing, "stale");
  assert.equal(view.counts.staleVerdicts, 1);
  assert.equal(view.counts.currentVerdicts, 0);
  const readText = runCli(["read", "--ledger", ledger]);
  assert.equal(readText.status, 0, readText.stderr);
  assert.match(readText.stdout, /\[stale\]/);
  assert.match(readText.stdout, /criterion_bumped\(weekly-report:1->2\)/);

  // 幂等：再扫一次 changed=0 且文件字节不变
  const scan2 = runCli(["stale-scan", "--ledger", ledger, "--now", "2027-02-01T00:00:00Z", "--json"]);
  assert.equal(scan2.status, 0, scan2.stderr);
  const scan2Json = JSON.parse(scan2.stdout);
  assert.equal(scan2Json.changed, 0);
  assert.deepEqual(scan2Json.newlyStale, []);
  assert.equal(readFileSync(ledger, "utf8"), staleBytes, "幂等扫描不改写账本文件");

  // 校验失败 exit 1；用法/坏账本 exit 2
  const rejected = runCli([
    "register-verdict",
    "--ledger",
    ledger,
    "--data",
    JSON.stringify({ ...verdictPayload, commitmentId: "cm-missing" }),
    "--json",
  ]);
  assert.equal(rejected.status, 1);
  assert.equal(JSON.parse(rejected.stderr).error.code, "COMMITMENT_NOT_FOUND");

  const badUsage = runCli(["register-verdict", "--ledger", ledger, "--json"]);
  assert.equal(badUsage.status, 2);
  assert.equal(JSON.parse(badUsage.stderr).error.code, "USAGE");

  writeFileSync(ledger, "{not-json");
  const badLedger = runCli(["read", "--ledger", ledger, "--json"]);
  assert.equal(badLedger.status, 2);
  assert.equal(JSON.parse(badLedger.stderr).error.code, "LEDGER_PARSE");
});