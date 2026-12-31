// lib/verdict-rerun.test.mjs —— career us-h-arbiter-rerun-verdict 验收
//
// acc-h-arbiter-1：带判据版本与证据的历史裁决 → 按当时判据版本复跑 → 新裁决入账
//   并与旧裁决关联（rerunOf / reruns）；复跑证据自包含、第三方可独立执行。
// acc-h-arbiter-2：判据在派发后被改动（违规）→ 核对指出判据版本不一致并拒绝以
//   新判据裁决老承诺；按冻结版本复跑仍只钉历史版本。
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  emptyLedger,
  readView,
  registerCommitment,
  registerCriterion,
  registerVerdict,
} from "./commitment-ledger.js";
import {
  CHECK_SCHEMA,
  CRITERIA_SOURCES,
  EVIDENCE_SCHEMA,
  SCHEMA,
  VerdictRerunError,
  checkCriteriaIntegrity,
  rerunAndRegister,
  rerunVerdict,
  resolveFrozenCriteria,
} from "./verdict-rerun.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RERUN_CLI = path.join(ROOT, "scripts", "verdict-rerun.mjs");
const LEDGER_CLI = path.join(ROOT, "scripts", "commitment-ledger.mjs");
const NOW = "2026-12-28T00:00:00.000Z";
const OLD_DECIDED = "2026-12-27T00:00:00.000Z";
const DEADLINE = "2027-06-30T00:00:00Z";

function tmpDir(t, prefix = "verdict-rerun-") {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runCli(args) {
  return spawnSync(process.execPath, [RERUN_CLI, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 30_000,
  });
}

function runLedger(args) {
  return spawnSync(process.execPath, [LEDGER_CLI, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 30_000,
  });
}

function seed({ bump = false, extraCriteria = [] } = {}) {
  const cmRes = registerCommitment(
    emptyLedger(),
    {
      deliver: ["一份周报草稿"],
      refuse: ["不写生产"],
      criteria: [
        { criterion: "weekly-report", version: 1, kind: "report-landed", statement: "周报已落盘并可读" },
        { criterion: "tests-green", version: 1, kind: "tests-pass" },
        ...extraCriteria,
      ],
      deadline: DEADLINE,
      atRisk: 50,
      executorKind: "human-with-agents",
    },
    { now: NOW },
  );
  const commitment = cmRes.record;
  const verdictRes = registerVerdict(
    cmRes.ledger,
    {
      commitmentId: commitment.id,
      state: "pass",
      verdictBy: "arbiter-alice",
      criterionVersions: { "tests-green": 1, "weekly-report": 1 },
      evidence: [
        { criterion: "weekly-report", version: 1, ref: "file:reports/weekly.md#weekly" },
        { criterion: "tests-green", version: 1, ref: "cmd: npm test -- weekly-report" },
      ],
      decidedAt: OLD_DECIDED,
      expiresAt: DEADLINE,
    },
    { now: NOW },
  );
  let ledger = verdictRes.ledger;
  const oldVerdict = verdictRes.record;
  if (bump) {
    const bumped = registerCriterion(
      ledger,
      {
        commitmentId: commitment.id,
        criterion: "weekly-report",
        version: 2,
        kind: "report-landed",
        statement: "周报落盘且通过新规评审",
      },
      { now: NOW },
    );
    assert.equal(bumped.added, true);
    ledger = bumped.ledger;
  }
  return { ledger, commitment, oldVerdict };
}

const OBSERVATIONS = Object.freeze({
  "weekly-report": { state: "pass", evidence: ["file:reports/weekly.md#weekly"] },
  "tests-green": { state: "pass", evidence: [{ ref: "cmd: npm test -- weekly-report", exitCode: 0 }] },
});

test("词表/入口：schema、判据来源闭集、非法输入 fail-closed", () => {
  assert.equal(SCHEMA, "verdict-rerun/v1");
  assert.equal(CHECK_SCHEMA, "verdict-rerun-check/v1");
  assert.equal(EVIDENCE_SCHEMA, "verdict-rerun-evidence/v1");
  assert.deepEqual([...CRITERIA_SOURCES], ["frozen", "current"]);
  const { ledger, oldVerdict } = seed();
  assert.throws(
    () => checkCriteriaIntegrity(ledger, "v-missing"),
    (err) => err instanceof VerdictRerunError && err.code === "VERDICT_NOT_FOUND",
  );
  assert.throws(
    () => rerunVerdict(ledger, { verdictId: oldVerdict.id, verdictBy: "" }),
    (err) => err instanceof VerdictRerunError && err.code === "INVALID_FIELD",
  );
  assert.throws(
    () => rerunVerdict(ledger, { verdictId: oldVerdict.id, verdictBy: "arbiter-bob", criteriaSource: "newest" }),
    (err) => err instanceof VerdictRerunError && err.code === "INVALID_FIELD",
  );
  assert.throws(
    () => rerunVerdict(ledger, { verdictId: oldVerdict.id, verdictBy: "arbiter-bob", observations: [] }),
    (err) => err instanceof VerdictRerunError && err.code === "INVALID_FIELD",
  );
  assert.throws(
    () => resolveFrozenCriteria(ledger, "v-missing"),
    (err) => err instanceof VerdictRerunError && err.code === "VERDICT_NOT_FOUND",
  );
  assert.throws(
    () =>
      rerunVerdict(ledger, {
        verdictId: oldVerdict.id,
        verdictBy: "arbiter-bob",
        executor: "arbiter-bob",
        observations: OBSERVATIONS,
      }),
    (err) => err instanceof VerdictRerunError && err.code === "SELF_VERDICT_FORBIDDEN",
  );
});

test("checkCriteriaIntegrity：未改一致；升版/新增指出不一致并明说拒绝新判据裁老承诺", () => {
  const { ledger, commitment, oldVerdict } = seed();
  const ok = checkCriteriaIntegrity(ledger, oldVerdict.id);
  assert.equal(ok.consistent, true);
  assert.equal(ok.refused, false);
  assert.equal(ok.code, null);
  assert.deepEqual(ok.frozenCriterionVersions, { "tests-green": 1, "weekly-report": 1 });
  assert.deepEqual(ok.currentCriterionVersions, { "tests-green": 1, "weekly-report": 1 });
  assert.deepEqual(ok.mismatches, []);

  const bumped = registerCriterion(
    ledger,
    { commitmentId: commitment.id, criterion: "weekly-report", version: 2, kind: "report-landed", statement: "改过的判据" },
    { now: NOW },
  );
  const withAdded = registerCriterion(
    bumped.ledger,
    { commitmentId: commitment.id, criterion: "extra-check", version: 1, kind: "note-landed" },
    { now: NOW },
  );
  const bad = checkCriteriaIntegrity(withAdded.ledger, oldVerdict.id);
  assert.equal(bad.consistent, false);
  assert.equal(bad.refused, true);
  assert.equal(bad.code, "CRITERIA_VERSION_MISMATCH");
  assert.match(bad.message, /判据版本不一致/);
  assert.match(bad.message, /拒绝以新判据裁决老承诺/);
  const byName = Object.fromEntries(bad.mismatches.map((m) => [m.criterion, m]));
  assert.deepEqual(byName["weekly-report"], {
    criterion: "weekly-report",
    frozen: 1,
    current: 2,
    kind: "bumped",
  });
  assert.deepEqual(byName["extra-check"], {
    criterion: "extra-check",
    frozen: null,
    current: 1,
    kind: "added",
  });
  assert.deepEqual(bad.frozenCriterionVersions, { "tests-green": 1, "weekly-report": 1 });
  assert.deepEqual(bad.currentCriterionVersions, { "extra-check": 1, "tests-green": 1, "weekly-report": 2 });
});

test("acc-h-arbiter-1：按历史判据版本复跑 → 新裁决入账并关联旧裁决；证据自包含", () => {
  const { ledger, oldVerdict } = seed();
  const report = rerunVerdict(
    ledger,
    { verdictId: oldVerdict.id, verdictBy: "arbiter-bob", observations: OBSERVATIONS },
    { now: "2026-12-28T01:00:00.000Z" },
  );
  assert.equal(report.schema, SCHEMA);
  assert.equal(report.ok, true);
  assert.equal(report.command, "rerun");
  assert.equal(report.verdictId, oldVerdict.id);
  assert.equal(report.rerunOf, oldVerdict.id);
  assert.equal(report.state, "pass");
  assert.equal(report.criteriaSource, "frozen");
  assert.equal(report.criteriaCheck.consistent, true);
  assert.deepEqual(report.criterionVersions, { "tests-green": 1, "weekly-report": 1 });
  assert.deepEqual(report.frozenCriteria.map((c) => `${c.criterion}@${c.version}`), [
    "tests-green@1",
    "weekly-report@1",
  ]);
  assert.equal(report.verdictPayload.rerunOf, oldVerdict.id);
  assert.equal(report.verdictPayload.verdictBy, "arbiter-bob");
  assert.equal(report.verdictPayload.state, "pass");
  assert.deepEqual(report.verdictPayload.criterionVersions, { "tests-green": 1, "weekly-report": 1 });
  assert.equal(report.verdictPayload.decidedAt, "2026-12-28T01:00:00.000Z");
  assert.equal(report.verdictPayload.expiresAt, new Date(DEADLINE).toISOString());
  assert.equal(report.evidence.length, 2);
  assert.equal(report.evidence[0].criterion, "tests-green");
  assert.equal(report.evidence[0].ref, "cmd: npm test -- weekly-report");
  assert.equal(report.evidence[1].criterion, "weekly-report");
  assert.equal(report.evidence[1].ref, "file:reports/weekly.md#weekly");
  assert.equal(report.rerunEvidence.schema, EVIDENCE_SCHEMA);
  assert.equal(report.rerunEvidence.verdictId, oldVerdict.id);
  assert.equal(report.rerunEvidence.commitmentId, oldVerdict.commitmentId);
  assert.deepEqual(report.rerunEvidence.criterionVersions, { "tests-green": 1, "weekly-report": 1 });
  assert.deepEqual(report.rerunEvidence.criteria, [
    { criterion: "tests-green", version: 1, kind: "tests-pass" },
    { criterion: "weekly-report", version: 1, kind: "report-landed", statement: "周报已落盘并可读" },
  ]);
  assert.deepEqual(report.rerunEvidence.observations, OBSERVATIONS);
});

test("acc-h-arbiter-1：复跑入账（rerunOf/reruns 关联）、同内容幂等、第三方换身份独立复跑", () => {
  const { ledger, oldVerdict } = seed();
  const first = rerunAndRegister(
    ledger,
    { verdictId: oldVerdict.id, verdictBy: "arbiter-bob", observations: OBSERVATIONS },
    { now: "2026-12-28T01:00:00.000Z" },
  );
  assert.equal(first.added, true);
  assert.notEqual(first.record.id, oldVerdict.id);
  assert.match(first.record.id, /^v-[0-9a-f]{12}$/);
  assert.equal(first.record.rerunOf, oldVerdict.id);
  assert.equal(first.record.verdictBy, "arbiter-bob");
  assert.equal(first.record.state, "pass");
  assert.deepEqual(first.record.criterionVersions, { "tests-green": 1, "weekly-report": 1 });

  const view1 = readView(first.ledger);
  assert.equal(view1.counts.verdicts, 2);
  const byId = Object.fromEntries(view1.verdicts.map((v) => [v.id, v]));
  assert.equal(byId[oldVerdict.id].rerunOf, undefined);
  assert.deepEqual(byId[oldVerdict.id].reruns, [first.record.id]);
  assert.equal(byId[first.record.id].rerunOf, oldVerdict.id);
  assert.deepEqual(byId[first.record.id].reruns, []);
  assert.deepEqual(byId[oldVerdict.id].criterionVersions, { "tests-green": 1, "weekly-report": 1 });
  assert.equal(byId[first.record.id].evidence.length, 2);

  // 同内容重复复跑：返回原复核裁决（added:false），不改写账本
  const before = JSON.stringify(first.ledger);
  const again = rerunAndRegister(
    first.ledger,
    { verdictId: oldVerdict.id, verdictBy: "arbiter-bob", observations: OBSERVATIONS },
    { now: "2026-12-29T00:00:00.000Z" },
  );
  assert.equal(again.added, false);
  assert.equal(again.record.id, first.record.id);
  assert.equal(again.record.decidedAt, first.record.decidedAt);
  assert.equal(JSON.stringify(again.ledger), before);

  // 第三方（另一位仲裁者）复跑：新裁决入账，仍关联同一旧裁决
  const third = rerunAndRegister(
    again.ledger,
    { verdictId: oldVerdict.id, verdictBy: "arbiter-carol", observations: OBSERVATIONS },
    { now: "2026-12-28T02:00:00.000Z" },
  );
  assert.equal(third.added, true);
  assert.notEqual(third.record.id, first.record.id);
  assert.equal(third.record.rerunOf, oldVerdict.id);
  assert.equal(third.record.verdictBy, "arbiter-carol");
  const view2 = readView(third.ledger);
  const old = view2.verdicts.find((v) => v.id === oldVerdict.id);
  assert.deepEqual(old.reruns, [first.record.id, third.record.id]);
});

test("acc-h-arbiter-2：判据派发后被改动 → 拒绝以新判据裁决老承诺；冻结版本复跑仍钉旧判据", () => {
  const { ledger, oldVerdict } = seed({ bump: true });
  const check = checkCriteriaIntegrity(ledger, oldVerdict.id);
  assert.equal(check.consistent, false);

  // 明确要求用当前（新）判据裁决老承诺 → 拒绝，账本不被改写
  assert.throws(
    () =>
      rerunAndRegister(
        ledger,
        { verdictId: oldVerdict.id, verdictBy: "arbiter-bob", criteriaSource: "current", observations: OBSERVATIONS },
        { now: "2026-12-28T01:00:00.000Z" },
      ),
    (err) =>
      err instanceof VerdictRerunError &&
      err.code === "CRITERIA_VERSION_MISMATCH" &&
      /拒绝以新判据裁决老承诺/.test(err.message) &&
      err.mismatches.some((m) => m.criterion === "weekly-report" && m.frozen === 1 && m.current === 2),
  );

  // 显式传入新版本号也不允许（与裁决钉住快照不一致即拒绝）
  assert.throws(
    () =>
      rerunVerdict(ledger, {
        verdictId: oldVerdict.id,
        verdictBy: "arbiter-bob",
        criterionVersions: { "weekly-report": 2, "tests-green": 1 },
        observations: OBSERVATIONS,
      }),
    (err) => err instanceof VerdictRerunError && err.code === "CRITERIA_VERSION_MISMATCH",
  );

  // 按判决钉住的冻结版本（v1）复跑成立：求值用 v1 判据定义，报告如实指出当前版本已不一致
  const report = rerunVerdict(
    ledger,
    { verdictId: oldVerdict.id, verdictBy: "arbiter-bob", observations: OBSERVATIONS },
    { now: "2026-12-28T01:00:00.000Z" },
  );
  assert.equal(report.state, "pass");
  assert.equal(report.criteriaCheck.consistent, false);
  assert.equal(report.criteriaCheck.code, "CRITERIA_VERSION_MISMATCH");
  assert.equal(report.criteriaCheck.mismatches[0].criterion, "weekly-report");
  assert.deepEqual(report.criterionVersions, { "tests-green": 1, "weekly-report": 1 });
  const weekly = report.frozenCriteria.find((c) => c.criterion === "weekly-report");
  assert.equal(weekly.version, 1);
  assert.equal(weekly.statement, "周报已落盘并可读", "必须用 v1 判据定义而非 v2 新文案");
  assert.equal(report.criteria.find((c) => c.criterion === "weekly-report").version, 1);

  const reg = rerunAndRegister(
    ledger,
    { verdictId: oldVerdict.id, verdictBy: "arbiter-bob", observations: OBSERVATIONS },
    { now: "2026-12-28T01:00:00.000Z" },
  );
  assert.equal(reg.added, true);
  assert.deepEqual(reg.record.criterionVersions, { "tests-green": 1, "weekly-report": 1 });
  assert.equal(reg.record.rerunOf, oldVerdict.id);
  assert.equal(readView(reg.ledger).counts.verdicts, 2);
  assert.deepEqual(readView(reg.ledger).commitments[0].criteriaVersion, {
    "tests-green": 1,
    "weekly-report": 2,
  });
});

test("未改动判据时 criteriaSource=current 与 frozen 等效（不误拒）", () => {
  const { ledger, oldVerdict } = seed();
  const report = rerunVerdict(
    ledger,
    { verdictId: oldVerdict.id, verdictBy: "arbiter-bob", criteriaSource: "current", observations: OBSERVATIONS },
    { now: "2026-12-28T01:00:00.000Z" },
  );
  assert.equal(report.state, "pass");
  assert.equal(report.criteriaSource, "current");
  assert.equal(report.criteriaCheck.consistent, true);
});

test("观测缺失/仅自评/数据不可读 → undecidable 与缺失清单，不折算 pass/fail", () => {
  const { ledger, oldVerdict } = seed();
  const missing = rerunVerdict(
    ledger,
    { verdictId: oldVerdict.id, verdictBy: "arbiter-bob" },
    { now: "2026-12-28T01:00:00.000Z" },
  );
  assert.equal(missing.state, "undecidable");
  assert.equal(missing.missing.length, 2);
  assert.ok(missing.missing.includes("criterion:tests-green:observation-missing"));
  assert.ok(missing.missing.includes("criterion:weekly-report:observation-missing"));

  const selfOnly = rerunVerdict(
    ledger,
    {
      verdictId: oldVerdict.id,
      verdictBy: "arbiter-bob",
      executor: "candidate-alice",
      observations: {
        "weekly-report": {
          state: "pass",
          evidence: [{ ref: "候选人自述：已写完周报", selfAssessment: true, by: "candidate-alice" }],
        },
        "tests-green": { state: "pass", evidence: ["cmd: npm test"] },
      },
    },
    { now: "2026-12-28T01:00:00.000Z" },
  );
  assert.equal(selfOnly.state, "undecidable");
  const weekly = selfOnly.criteria.find((c) => c.criterion === "weekly-report");
  assert.equal(weekly.state, "undecidable");
  assert.deepEqual(weekly.evidence, []);
  assert.ok(weekly.missing.includes("criterion:weekly-report:independent-evidence"));
  assert.equal(selfOnly.excludedSelfAssessments.length, 1);
  assert.equal(selfOnly.excludedSelfAssessments[0].criterion, "weekly-report");
  const tests = selfOnly.criteria.find((c) => c.criterion === "tests-green");
  assert.equal(tests.state, "pass");
  assert.equal(tests.evidence[0].ref, "cmd: npm test");

  // 数据不可读：与 verdict-evaluate 同口径 → undecidable + data-unreadable 点名来源
  const unreadable = rerunVerdict(
    ledger,
    {
      verdictId: oldVerdict.id,
      verdictBy: "arbiter-bob",
      observations: {
        "weekly-report": { unavailable: true, source: "reports/weekly.md", reason: "ENOENT" },
        "tests-green": { state: "pass", evidence: ["cmd: npm test"] },
      },
    },
    { now: "2026-12-28T01:00:00.000Z" },
  );
  assert.equal(unreadable.state, "undecidable");
  const weeklyU = unreadable.criteria.find((c) => c.criterion === "weekly-report");
  assert.equal(weeklyU.state, "undecidable");
  assert.ok(weeklyU.missing.some((m) => m.startsWith("criterion:weekly-report:data-unreadable(")));
  assert.ok(weeklyU.missing.some((m) => m.includes("reports/weekly.md") && m.includes("ENOENT")));
  assert.equal(unreadable.criteria.find((c) => c.criterion === "tests-green").state, "pass");
});

test("ledger 复跑关联校验：rerunOf 必须指向同承诺已存在裁决", () => {
  const { ledger, commitment, oldVerdict } = seed();
  assert.throws(
    () =>
      registerVerdict(
        ledger,
        {
          commitmentId: commitment.id,
          state: "pass",
          verdictBy: "arbiter-bob",
          evidence: ["cmd: rerun"],
          rerunOf: "v-doesnotexist",
        },
        { now: NOW },
      ),
    (err) => err.code === "VERDICT_NOT_FOUND" && /被复跑的裁决不存在/.test(err.message),
  );
  const other = registerCommitment(
    ledger,
    {
      deliver: ["另一份交付"],
      refuse: ["不发布"],
      criteria: [{ criterion: "other-check", version: 1, kind: "check" }],
      deadline: DEADLINE,
      atRisk: 10,
    },
    { now: NOW },
  );
  assert.throws(
    () =>
      registerVerdict(
        other.ledger,
        {
          commitmentId: other.record.id,
          state: "pass",
          verdictBy: "arbiter-bob",
          evidence: ["cmd: rerun"],
          rerunOf: oldVerdict.id,
        },
        { now: NOW },
      ),
    (err) => err.code === "RERUN_COMMITMENT_MISMATCH",
  );
});

test("CLI：复跑入账+证据包自包含（删观测后第三方 --from-receipt 独立执行）", (t) => {
  const dir = tmpDir(t, "verdict-rerun-cli-");
  const ledger = path.join(dir, "ledger.json");
  const cm = JSON.parse(
    runLedger([
      "register-commitment",
      "--ledger",
      ledger,
      "--data",
      JSON.stringify({
        deliver: ["一份周报草稿"],
        refuse: ["不写生产"],
        criteria: [
          { criterion: "weekly-report", version: 1, kind: "report-landed", statement: "周报已落盘并可读" },
          { criterion: "tests-green", version: 1, kind: "tests-pass" },
        ],
        deadline: DEADLINE,
        atRisk: 50,
      }),
      "--json",
    ]).stdout,
  );
  const old = JSON.parse(
    runLedger([
      "register-verdict",
      "--ledger",
      ledger,
      "--data",
      JSON.stringify({
        commitmentId: cm.id,
        state: "pass",
        verdictBy: "arbiter-alice",
        criterionVersions: { "weekly-report": 1, "tests-green": 1 },
        evidence: [{ criterion: "weekly-report", version: 1, ref: "file:reports/weekly.md" }],
        decidedAt: OLD_DECIDED,
        expiresAt: DEADLINE,
      }),
      "--json",
    ]).stdout,
  );
  const obsFile = path.join(dir, "obs.json");
  writeFileSync(obsFile, JSON.stringify(OBSERVATIONS), "utf8");
  const receipt = path.join(dir, "rerun-evidence.json");
  const firstRes = runCli([
    "rerun",
    "--ledger",
    ledger,
    "--verdict",
    old.id,
    "--verdict-by",
    "arbiter-bob",
    "--observations",
    obsFile,
    "--receipt",
    receipt,
    "--now",
    "2026-12-28T01:00:00.000Z",
    "--json",
  ]);
  assert.equal(firstRes.status, 0, firstRes.stderr);
  const first = JSON.parse(firstRes.stdout);
  assert.equal(first.ok, true);
  assert.equal(first.id !== old.id, true);
  assert.match(first.id, /^v-[0-9a-f]{12}$/);
  assert.equal(first.added, true);
  assert.equal(first.state, "pass");
  assert.equal(first.record.rerunOf, old.id);
  assert.deepEqual(first.record.criterionVersions, { "tests-green": 1, "weekly-report": 1 });
  assert.equal(first.rerunEvidence.schema, EVIDENCE_SCHEMA);
  assert.equal(first.rerunEvidence.receipt, receipt);
  assert.ok(existsSync(receipt));
  const receiptDoc = JSON.parse(readFileSync(receipt, "utf8"));
  assert.equal(receiptDoc.schema, EVIDENCE_SCHEMA);
  assert.equal(receiptDoc.verdictId, old.id);
  assert.deepEqual(receiptDoc.observations, OBSERVATIONS);
  assert.deepEqual(receiptDoc.criteria, [
    { criterion: "tests-green", version: 1, kind: "tests-pass" },
    { criterion: "weekly-report", version: 1, kind: "report-landed", statement: "周报已落盘并可读" },
  ]);
  const reproduceArgs = first.rerunEvidence.reproduce.args;
  assert.ok(Array.isArray(reproduceArgs) && reproduceArgs.includes("--from-receipt"));
  assert.match(first.rerunEvidence.reproduce.command, /verdict-rerun\.mjs rerun/);

  // 读面：新裁决关联旧裁决、旧裁决列出复跑者
  const view1 = JSON.parse(runLedger(["read", "--ledger", ledger, "--json"]).stdout);
  assert.equal(view1.counts.verdicts, 2);
  const oldView = view1.verdicts.find((v) => v.id === old.id);
  const newView = view1.verdicts.find((v) => v.id === first.id);
  assert.deepEqual(oldView.reruns, [first.id]);
  assert.equal(newView.rerunOf, old.id);

  // 删除原观测文件：证据包仍自包含，第三方按 reproduce.args 独立执行得到同态
  rmSync(obsFile);
  const againRes = runCli(reproduceArgs);
  assert.equal(againRes.status, 0, againRes.stderr);
  const again = JSON.parse(againRes.stdout);
  assert.equal(again.state, "pass");
  assert.equal(again.id, first.id);
  assert.equal(again.added, false);
  assert.equal(again.record.rerunOf, old.id);

  // 第三方换自己的身份执行：产出独立复核裁决并入账关联同一旧裁决
  const thirdArgs = reproduceArgs.map((arg) => (arg === "arbiter-bob" ? "arbiter-carol" : arg));
  const thirdRes = runCli(thirdArgs);
  assert.equal(thirdRes.status, 0, thirdRes.stderr);
  const third = JSON.parse(thirdRes.stdout);
  assert.equal(third.state, "pass");
  assert.equal(third.added, true);
  assert.notEqual(third.id, first.id);
  assert.equal(third.record.verdictBy, "arbiter-carol");
  assert.equal(third.record.rerunOf, old.id);
  const view2 = JSON.parse(runLedger(["read", "--ledger", ledger, "--json"]).stdout);
  assert.equal(view2.counts.verdicts, 3);
  assert.deepEqual(view2.verdicts.find((v) => v.id === old.id).reruns, [first.id, third.id]);
});

test("CLI：判据派发后升版 → check 退 1 指出不一致；--criteria current 拒绝；冻结复跑仍可", (t) => {
  const dir = tmpDir(t, "verdict-rerun-check-");
  const ledger = path.join(dir, "ledger.json");
  const cm = JSON.parse(
    runLedger([
      "register-commitment",
      "--ledger",
      ledger,
      "--data",
      JSON.stringify({
        deliver: ["一份周报草稿"],
        refuse: ["不写生产"],
        criteria: [{ criterion: "weekly-report", version: 1, kind: "report-landed", statement: "周报已落盘并可读" }],
        deadline: DEADLINE,
        atRisk: 50,
      }),
      "--json",
    ]).stdout,
  );
  const old = JSON.parse(
    runLedger([
      "register-verdict",
      "--ledger",
      ledger,
      "--data",
      JSON.stringify({
        commitmentId: cm.id,
        state: "pass",
        verdictBy: "arbiter-alice",
        criterionVersions: { "weekly-report": 1 },
        evidence: [{ criterion: "weekly-report", version: 1, ref: "file:reports/weekly.md" }],
        decidedAt: OLD_DECIDED,
        expiresAt: DEADLINE,
      }),
      "--json",
    ]).stdout,
  );
  const obsFile = path.join(dir, "obs.json");
  writeFileSync(
    obsFile,
    JSON.stringify({ "weekly-report": { state: "pass", evidence: ["file:reports/weekly.md"] } }),
    "utf8",
  );

  const checkOk = runCli(["check", "--ledger", ledger, "--verdict", old.id, "--json"]);
  assert.equal(checkOk.status, 0);
  assert.equal(JSON.parse(checkOk.stdout).consistent, true);

  // 违规改动：判据在派发后升版到 v2
  const bump = runLedger([
    "register-criterion",
    "--ledger",
    ledger,
    "--data",
    JSON.stringify({
      commitmentId: cm.id,
      criterion: "weekly-report",
      version: 2,
      kind: "report-landed",
      statement: "周报落盘且通过新规评审",
    }),
    "--json",
  ]);
  assert.equal(bump.status, 0, bump.stderr);
  const ledgerAfterBump = readFileSync(ledger, "utf8");

  const checkBad = runCli(["check", "--ledger", ledger, "--verdict", old.id, "--json"]);
  assert.equal(checkBad.status, 1);
  const bad = JSON.parse(checkBad.stdout);
  assert.equal(bad.consistent, false);
  assert.equal(bad.refused, true);
  assert.equal(bad.code, "CRITERIA_VERSION_MISMATCH");
  assert.match(bad.message, /判据版本不一致/);
  assert.match(bad.message, /拒绝以新判据裁决老承诺/);
  assert.deepEqual(bad.mismatches, [{ criterion: "weekly-report", frozen: 1, current: 2, kind: "bumped" }]);

  // 拒绝以新判据裁决老承诺：--criteria current → exit 1，账本不变
  const currentRes = runCli([
    "rerun",
    "--ledger",
    ledger,
    "--verdict",
    old.id,
    "--verdict-by",
    "arbiter-bob",
    "--criteria",
    "current",
    "--observations",
    obsFile,
    "--now",
    "2026-12-28T01:00:00.000Z",
    "--json",
  ]);
  assert.equal(currentRes.status, 1);
  const err = JSON.parse(currentRes.stderr);
  assert.equal(err.ok, false);
  assert.equal(err.error.code, "CRITERIA_VERSION_MISMATCH");
  assert.match(err.error.message, /拒绝以新判据裁决老承诺/);
  assert.equal(readFileSync(ledger, "utf8"), ledgerAfterBump, "拒绝时不得改写账本");
  const viewAfterRefuse = JSON.parse(runLedger(["read", "--ledger", ledger, "--json"]).stdout);
  assert.equal(viewAfterRefuse.counts.verdicts, 1);

  // 按冻结 v1 复跑仍成立：报告如实指出当前版本不一致，新裁决钉住 v1
  const frozenRes = runCli([
    "rerun",
    "--ledger",
    ledger,
    "--verdict",
    old.id,
    "--verdict-by",
    "arbiter-bob",
    "--observations",
    obsFile,
    "--now",
    "2026-12-28T02:00:00.000Z",
    "--json",
  ]);
  assert.equal(frozenRes.status, 0, frozenRes.stderr);
  const frozen = JSON.parse(frozenRes.stdout);
  assert.equal(frozen.state, "pass");
  assert.equal(frozen.criteriaSource, "frozen");
  assert.equal(frozen.criteriaCheck.consistent, false);
  assert.equal(frozen.criteriaCheck.code, "CRITERIA_VERSION_MISMATCH");
  assert.deepEqual(frozen.record.criterionVersions, { "weekly-report": 1 });
  assert.equal(frozen.record.rerunOf, old.id);
  const viewFinal = JSON.parse(runLedger(["read", "--ledger", ledger, "--json"]).stdout);
  assert.equal(viewFinal.counts.verdicts, 2);
  assert.deepEqual(viewFinal.verdicts.find((v) => v.id === old.id).reruns, [frozen.id]);
  const finalFrozen = viewFinal.verdicts.find((v) => v.id === frozen.id);
  assert.deepEqual(finalFrozen.criterionVersions, { "weekly-report": 1 });
  assert.equal(finalFrozen.rerunOf, old.id);
});

test("CLI：--probes 模块复跑与用法错误退出码", (t) => {
  const dir = tmpDir(t, "verdict-rerun-probes-");
  const ledger = path.join(dir, "ledger.json");
  const cm = JSON.parse(
    runLedger([
      "register-commitment",
      "--ledger",
      ledger,
      "--data",
      JSON.stringify({
        deliver: ["一份周报草稿"],
        refuse: ["不写生产"],
        criteria: [{ criterion: "weekly-report", version: 1, kind: "report-landed" }],
        deadline: DEADLINE,
        atRisk: 50,
      }),
      "--json",
    ]).stdout,
  );
  const old = JSON.parse(
    runLedger([
      "register-verdict",
      "--ledger",
      ledger,
      "--data",
      JSON.stringify({
        commitmentId: cm.id,
        state: "pass",
        verdictBy: "arbiter-alice",
        criterionVersions: { "weekly-report": 1 },
        evidence: ["file:reports/weekly.md"],
        decidedAt: OLD_DECIDED,
        expiresAt: DEADLINE,
      }),
      "--json",
    ]).stdout,
  );
  const probes = path.join(dir, "probes.mjs");
  writeFileSync(
    probes,
    'export async function probe(criterion) { return { state: "fail", evidence: ["cmd: check-" + criterion.criterion + "-v" + criterion.version] }; }\n',
    "utf8",
  );
  const res = runCli([
    "rerun",
    "--ledger",
    ledger,
    "--verdict",
    old.id,
    "--verdict-by",
    "arbiter-bob",
    "--probes",
    probes,
    "--now",
    "2026-12-28T01:00:00.000Z",
    "--no-register",
    "--json",
  ]);
  assert.equal(res.status, 0, res.stderr);
  const out = JSON.parse(res.stdout);
  assert.equal(out.state, "fail");
  assert.equal(out.id, undefined, "--no-register 不入账");
  assert.ok(out.rerunEvidence.probes);
  const view = JSON.parse(runLedger(["read", "--ledger", ledger, "--json"]).stdout);
  assert.equal(view.counts.verdicts, 1);

  const usage = runCli(["rerun", "--ledger", ledger, "--verdict", old.id, "--json"]);
  assert.equal(usage.status, 2);
  assert.equal(JSON.parse(usage.stderr).error.code, "USAGE");
  const noCmd = runCli(["--json"]);
  assert.equal(noCmd.status, 2);
});