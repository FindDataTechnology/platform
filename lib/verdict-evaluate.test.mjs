// lib/verdict-evaluate.test.mjs —— career us-a-verdict-evaluate 验收
//
// acc-a-verdict-1：承诺到期或候选方声明完成 → 逐条求值 pass/fail/undecidable 与证据引用；
//                  执行者自评不计入；无法判定带缺失清单。
// acc-a-verdict-2：所需数据读不到 → 该项 undecidable（不是 fail 不是 pass），
//                  缺失清单点名缺什么。
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { emptyLedger, registerCommitment, registerCriterion } from "./commitment-ledger.js";
import {
  VerdictEvaluateError,
  evaluateAndRegister,
  evaluateCommitment,
  isSelfAssessment,
  normalizeOutcome,
  normalizeTrigger,
} from "./verdict-evaluate.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LEDGER_CLI = path.join(ROOT, "scripts", "commitment-ledger.mjs");
const EVAL_CLI = path.join(ROOT, "scripts", "verdict-evaluate.mjs");
const DEADLINE = "2027-01-15T00:00:00.000Z";
const NOW_AFTER_DEADLINE = "2027-01-16T00:00:00.000Z";
const NOW_BEFORE_DEADLINE = "2027-01-01T00:00:00.000Z";

const CRITERIA = Object.freeze([
  { criterion: "deliverable-landed", version: 1, kind: "artifact-landed", statement: "交付物落盘", counterCase: "只有口头承诺" },
  { criterion: "rerun-passed", version: 1, kind: "rerun-pass" },
  { criterion: "self-reported", version: 1, kind: "self-report" },
  { criterion: "reference-checked", version: 1, kind: "reference" },
]);

const COMMITMENT = Object.freeze({
  id: "cm-verdict-eval",
  deliver: ["一份周报"],
  refuse: ["不写生产"],
  criteria: CRITERIA,
  criteriaVersion: { "deliverable-landed": 1, "rerun-passed": 1, "self-reported": 1, "reference-checked": 1 },
  deadline: DEADLINE,
  atRisk: 100,
});

function tmpDir(t, prefix = "verdict-evaluate-") {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runCli(cli, args) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 30_000,
  });
}

function runLedger(args) {
  const r = runCli(LEDGER_CLI, args);
  assert.equal(r.status, 0, `ledger CLI 失败: ${r.stderr}`);
  return JSON.parse(r.stdout);
}

test("normalizeTrigger / normalizeOutcome / isSelfAssessment 口径", () => {
  assert.equal(normalizeTrigger("deadline"), "deadline");
  assert.equal(normalizeTrigger("declared_done"), "declared-done");
  assert.equal(normalizeTrigger(""), undefined);
  assert.throws(() => normalizeTrigger("whenever"), (e) => e instanceof VerdictEvaluateError && e.code === "INVALID_TRIGGER");
  assert.equal(normalizeOutcome("met"), "pass");
  assert.equal(normalizeOutcome("not-met"), "fail");
  assert.equal(normalizeOutcome("unknown"), "undecidable");
  assert.equal(normalizeOutcome(undefined), "missing");
  assert.equal(normalizeOutcome("weird"), "invalid");
  assert.equal(isSelfAssessment({ by: "candidate-li" }, "candidate-li"), true);
  assert.equal(isSelfAssessment({ source: "self-assessment" }, "someone"), true);
  assert.equal(isSelfAssessment({ by: "independent-reviewer" }, "candidate-li"), false);
});

test("acc-a-verdict-1：到期触发逐条三态、证据引用、执行者自评剔除、无法判定带缺失清单", () => {
  const res = evaluateCommitment({
    commitment: COMMITMENT,
    trigger: "deadline",
    verdictBy: "verdict-agent",
    executor: "candidate-li",
    now: NOW_AFTER_DEADLINE,
    observations: [
      {
        criterion: "deliverable-landed",
        outcome: "met",
        evidence: [{ ref: "path:deliverables/weekly.md", by: "independent-reviewer" }],
      },
      {
        criterion: "rerun-passed",
        outcome: "not-met",
        evidence: [{ ref: "command:node scripts/verify.mjs", by: "independent-reviewer" }],
      },
      {
        criterion: "self-reported",
        outcome: "met",
        evidence: [{ ref: "note:done", by: "candidate-li" }],
      },
      // reference-checked 没有 observation → 无法判定带缺失清单
    ],
  });
  assert.equal(res.state, "fail");
  assert.equal(res.trigger, "deadline");
  assert.equal(res.evaluatedAt, NOW_AFTER_DEADLINE);
  assert.deepEqual(res.criterionVersions, {
    "deliverable-landed": 1,
    "reference-checked": 1,
    "rerun-passed": 1,
    "self-reported": 1,
  });

  const byName = Object.fromEntries(res.criteria.map((c) => [c.criterion, c]));
  assert.equal(byName["deliverable-landed"].state, "pass");
  assert.equal(byName["deliverable-landed"].evidence[0].ref, "path:deliverables/weekly.md");
  assert.equal(byName["rerun-passed"].state, "fail");
  assert.equal(byName["rerun-passed"].evidence[0].ref, "command:node scripts/verify.mjs");
  assert.equal(byName["self-reported"].state, "undecidable");
  assert.equal(byName["self-reported"].evidence.length, 0);
  assert.equal(byName["self-reported"].excludedEvidence.length, 1);
  assert.equal(byName["self-reported"].excludedEvidence[0].reason, "executor-self-assessment");
  assert.ok(byName["self-reported"].missing.includes("criterion:self-reported:independent-evidence"));
  assert.equal(byName["reference-checked"].state, "undecidable");
  assert.ok(byName["reference-checked"].missing.includes("criterion:reference-checked:observation-missing"));

  // 执行者自评不计入整体证据；每条采纳证据带判据与引用
  assert.ok(!res.evidence.some((e) => e.by === "candidate-li" || e.ref === "note:done"));
  assert.ok(res.evidence.some((e) => e.criterion === "deliverable-landed" && e.ref === "path:deliverables/weekly.md"));
  assert.equal(res.excludedEvidence.length, 1);
  assert.equal(res.excludedEvidence[0].criterion, "self-reported");
  assert.ok(res.missing.includes("criterion:self-reported:independent-evidence"));
  assert.ok(res.missing.includes("criterion:reference-checked:observation-missing"));
});

test("acc-a-verdict-1：候选方声明完成可触发求值（未到期），全部 pass → 整体 pass", () => {
  const commitment = {
    ...COMMITMENT,
    criteria: [{ criterion: "only-check", version: 1, kind: "check" }],
    criteriaVersion: { "only-check": 1 },
  };
  const res = evaluateCommitment({
    commitment,
    trigger: "declared-done",
    declaredBy: "candidate-li",
    verdictBy: "verdict-agent",
    executor: "candidate-li",
    now: NOW_BEFORE_DEADLINE,
    observations: [{ criterion: "only-check", outcome: "met", evidence: ["path:out/only.txt"] }],
  });
  assert.equal(res.state, "pass");
  assert.equal(res.trigger, "declared-done");
  assert.equal(res.declaredBy, "candidate-li");
  assert.equal(res.criteria[0].state, "pass");

  // 未给 trigger 但候选方声明完成 → 自动按 declared-done
  const inferred = evaluateCommitment({
    commitment,
    declaredBy: "candidate-li",
    verdictBy: "verdict-agent",
    executor: "candidate-li",
    now: NOW_BEFORE_DEADLINE,
    observations: [{ criterion: "only-check", outcome: "met", evidence: [{ ref: "path:out/only.txt", by: "independent" }] }],
  });
  assert.equal(inferred.trigger, "declared-done");
  assert.equal(inferred.state, "pass");
});

test("acc-a-verdict-1：未到期且无声明不能触发求值；声明完成缺 declaredBy 被拒", () => {
  assert.throws(
    () =>
      evaluateCommitment({
        commitment: COMMITMENT,
        trigger: "deadline",
        verdictBy: "verdict-agent",
        executor: "candidate-li",
        now: NOW_BEFORE_DEADLINE,
        observations: [],
      }),
    (e) => e instanceof VerdictEvaluateError && e.code === "EVALUATE_NOT_TRIGGERED",
  );
  assert.throws(
    () =>
      evaluateCommitment({
        commitment: COMMITMENT,
        verdictBy: "verdict-agent",
        executor: "candidate-li",
        now: NOW_BEFORE_DEADLINE,
        observations: [],
      }),
    (e) => e instanceof VerdictEvaluateError && e.code === "EVALUATE_NOT_TRIGGERED",
  );
  assert.throws(
    () =>
      evaluateCommitment({
        commitment: COMMITMENT,
        trigger: "declared-done",
        verdictBy: "verdict-agent",
        executor: "candidate-li",
        now: NOW_BEFORE_DEADLINE,
        observations: [],
      }),
    (e) => e instanceof VerdictEvaluateError && e.code === "DECLARED_BY_REQUIRED",
  );
});

test("非执行者视角：裁决者不得是执行者本人", () => {
  assert.throws(
    () =>
      evaluateCommitment({
        commitment: COMMITMENT,
        trigger: "deadline",
        verdictBy: "candidate-li",
        executor: "candidate-li",
        now: NOW_AFTER_DEADLINE,
        observations: [],
      }),
    (e) => e instanceof VerdictEvaluateError && e.code === "EVALUATOR_IS_EXECUTOR",
  );
});

test("acc-a-verdict-2：所需数据读不到 → 该项 undecidable（不是 fail 不是 pass），缺失清单点名缺什么", () => {
  const unreadablePath = "/tmp/does-not-exist/verification-data.json";
  const res = evaluateCommitment({
    commitment: COMMITMENT,
    trigger: "deadline",
    verdictBy: "verdict-agent",
    executor: "candidate-li",
    now: NOW_AFTER_DEADLINE,
    observations: [
      {
        criterion: "deliverable-landed",
        outcome: "met", // 即使自述 met，数据读不到也不采信
        evidence: [{ ref: "note:trust-me", by: "independent-reviewer" }],
        dataUnreadable: true,
        dataPath: unreadablePath,
        error: "ENOENT: no such file or directory",
      },
      {
        criterion: "rerun-passed",
        outcome: "met",
        evidence: [{ ref: "path:reports/rerun.json", by: "independent-reviewer" }],
      },
    ],
  });
  const byName = Object.fromEntries(res.criteria.map((c) => [c.criterion, c]));
  const unreadable = byName["deliverable-landed"];
  assert.equal(unreadable.state, "undecidable");
  assert.notEqual(unreadable.state, "fail");
  assert.notEqual(unreadable.state, "pass");
  assert.equal(unreadable.evidence.length, 0);
  const detail = unreadable.missing.find((m) => m.startsWith("criterion:deliverable-landed:data-unreadable("));
  assert.ok(detail, `缺数据读不到的缺失清单项：${JSON.stringify(unreadable.missing)}`);
  assert.ok(detail.includes(unreadablePath), `缺失清单未点名路径：${detail}`);
  assert.ok(detail.includes("ENOENT"), `缺失清单未点名错误：${detail}`);

  // 其他判据仍可正常判；没有 fail → 整体 undecidable（不能当 pass）
  assert.equal(byName["rerun-passed"].state, "pass");
  assert.equal(res.state, "undecidable");
  assert.ok(res.missing.some((m) => m.includes("criterion:deliverable-landed:data-unreadable(")));
});

test("冻结判据：判据升版到 v2 后老承诺仍按 v1 求值，裁决入账为 v-* 且幂等", () => {
  const cm = registerCommitment(emptyLedger(), {
    deliver: ["一份周报"],
    refuse: ["不写生产"],
    criteria: [{ criterion: "weekly-report", version: 1, kind: "report-landed" }],
    deadline: DEADLINE,
    atRisk: 50,
  });
  let ledger = cm.ledger;
  const bumped = registerCriterion(ledger, {
    commitmentId: cm.record.id,
    criterion: "weekly-report",
    version: 2,
    kind: "report-landed",
  });
  ledger = bumped.ledger;
  assert.equal(bumped.record.version, 2);

  const input = {
    commitmentId: cm.record.id,
    trigger: "deadline",
    verdictBy: "verdict-agent",
    executor: "candidate-li",
    now: NOW_AFTER_DEADLINE,
    observations: [
      {
        criterion: "weekly-report",
        outcome: "met",
        evidence: [{ ref: "path:reports/weekly.md", by: "independent-reviewer" }],
      },
    ],
  };
  const out = evaluateAndRegister(ledger, input);
  assert.equal(out.added, true);
  assert.match(out.record.id, /^v-[0-9a-f]{12}$/);
  assert.equal(out.record.state, "pass");
  assert.equal(out.evaluation.criterionVersions["weekly-report"], 1);
  assert.equal(out.evaluation.criteria[0].version, 1);
  assert.deepEqual(out.record.criterionVersions, { "weekly-report": 1 });
  assert.equal(out.record.evidence[0].ref, "path:reports/weekly.md");
  assert.equal(out.record.verdictBy, "verdict-agent");

  const again = evaluateAndRegister(out.ledger, input);
  assert.equal(again.added, false);
  assert.equal(again.record.id, out.record.id);
});

test("CLI 端到端：dataFile 读不到 → undecidable + 缺失清单点名缺什么；--register 入账 v-*", (t) => {
  const dir = tmpDir(t);
  const ledgerFile = path.join(dir, "ledger.json");
  const cm = runLedger([
    "register-commitment",
    "--ledger",
    ledgerFile,
    "--data",
    JSON.stringify({
      deliver: ["一份带证据的交付"],
      refuse: ["不写生产"],
      criteria: [
        { criterion: "deliverable-landed", version: 1, kind: "artifact-landed" },
        { criterion: "rerun-passed", version: 1, kind: "rerun-pass" },
      ],
      deadline: DEADLINE,
      atRisk: 100,
    }),
    "--json",
  ]);

  const goodData = path.join(dir, "deliverable-data.json");
  writeFileSync(
    goodData,
    JSON.stringify({
      outcome: "met",
      evidence: [{ ref: "path:deliverables/weekly.md", by: "independent-reviewer" }],
    }),
  );
  const missingData = path.join(dir, "rerun-data-does-not-exist.json");

  const inputFile = path.join(dir, "input.json");
  writeFileSync(
    inputFile,
    JSON.stringify({
      trigger: "deadline",
      verdictBy: "verdict-agent",
      executor: "candidate-li",
      observations: [
        { criterion: "deliverable-landed", dataFile: goodData },
        {
          criterion: "rerun-passed",
          dataFile: missingData,
          outcome: "met",
          evidence: [{ ref: "note:它说跑通了", by: "candidate-li" }],
        },
      ],
    }),
  );

  const r = runCli(EVAL_CLI, [
    "evaluate",
    "--ledger",
    ledgerFile,
    "--commitment",
    cm.id,
    "--input",
    inputFile,
    "--now",
    NOW_AFTER_DEADLINE,
    "--json",
  ]);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.command, "evaluate");
  const byName = Object.fromEntries(out.criteria.map((c) => [c.criterion, c]));
  assert.equal(byName["deliverable-landed"].state, "pass");
  assert.equal(byName["deliverable-landed"].evidence[0].ref, "path:deliverables/weekly.md");
  // 数据读不到 → undecidable（不是 fail 不是 pass），缺失清单点名缺什么
  assert.equal(byName["rerun-passed"].state, "undecidable");
  assert.equal(byName["rerun-passed"].evidence.length, 0);
  const miss = byName["rerun-passed"].missing.find((m) => m.startsWith("criterion:rerun-passed:data-unreadable("));
  assert.ok(miss, `missing 未点名 data-unreadable：${JSON.stringify(byName["rerun-passed"].missing)}`);
  assert.ok(miss.includes(missingData), `missing 未点名缺的文件：${miss}`);
  assert.ok(miss.includes("ENOENT"), `missing 未点名错误：${miss}`);
  assert.equal(out.state, "undecidable");
  assert.equal(out.registered, undefined, "未加 --register 不应写账本");

  // --register：裁决入账 v-*，读面可见 state=undecidable 与缺失清单
  const r2 = runCli(EVAL_CLI, [
    "evaluate",
    "--ledger",
    ledgerFile,
    "--commitment",
    cm.id,
    "--input",
    inputFile,
    "--now",
    NOW_AFTER_DEADLINE,
    "--register",
    "--json",
  ]);
  assert.equal(r2.status, 0, r2.stderr);
  const out2 = JSON.parse(r2.stdout);
  assert.match(out2.registered.id, /^v-[0-9a-f]{12}$/);
  assert.equal(out2.registered.added, true);
  const view = runLedger(["read", "--ledger", ledgerFile, "--json"]);
  const v = view.verdicts.find((x) => x.id === out2.registered.id);
  assert.equal(v.state, "undecidable");
  assert.deepEqual(v.criterionVersions, { "deliverable-landed": 1, "rerun-passed": 1 });
  assert.ok(v.missing.some((m) => m.includes("criterion:rerun-passed:data-unreadable(")));
  assert.equal(v.verdictBy, "verdict-agent");

  // 同内容重复 --register 幂等（同 id，added=false）
  const r3 = runCli(EVAL_CLI, [
    "evaluate",
    "--ledger",
    ledgerFile,
    "--commitment",
    cm.id,
    "--input",
    inputFile,
    "--now",
    NOW_AFTER_DEADLINE,
    "--register",
    "--json",
  ]);
  assert.equal(r3.status, 0, r3.stderr);
  const out3 = JSON.parse(r3.stdout);
  assert.equal(out3.registered.id, out2.registered.id);
  assert.equal(out3.registered.added, false);
});

test("CLI 拒绝：未到期触发 / 裁决者即执行者 exit 1 并带结构化错误码", (t) => {
  const dir = tmpDir(t);
  const ledgerFile = path.join(dir, "ledger.json");
  const cm = runLedger([
    "register-commitment",
    "--ledger",
    ledgerFile,
    "--data",
    JSON.stringify({
      deliver: ["x"],
      refuse: ["y"],
      criteria: [{ criterion: "c1", version: 1, kind: "k" }],
      deadline: DEADLINE,
      atRisk: 1,
    }),
    "--json",
  ]);
  const inputFile = path.join(dir, "input.json");
  writeFileSync(
    inputFile,
    JSON.stringify({
      trigger: "deadline",
      verdictBy: "verdict-agent",
      executor: "candidate-li",
      observations: [{ criterion: "c1", outcome: "met", evidence: ["path:a"] }],
    }),
  );

  const notDue = runCli(EVAL_CLI, [
    "evaluate",
    "--ledger",
    ledgerFile,
    "--commitment",
    cm.id,
    "--input",
    inputFile,
    "--now",
    NOW_BEFORE_DEADLINE,
    "--json",
  ]);
  assert.equal(notDue.status, 1);
  assert.equal(JSON.parse(notDue.stderr).error.code, "EVALUATE_NOT_TRIGGERED");

  const selfJudge = runCli(EVAL_CLI, [
    "evaluate",
    "--ledger",
    ledgerFile,
    "--commitment",
    cm.id,
    "--input",
    inputFile,
    "--now",
    NOW_AFTER_DEADLINE,
    "--verdict-by",
    "candidate-li",
    "--json",
  ]);
  assert.equal(selfJudge.status, 1);
  assert.equal(JSON.parse(selfJudge.stderr).error.code, "EVALUATOR_IS_EXECUTOR");
  // 拒绝后账本未被写入裁决
  const ledgerAfter = JSON.parse(readFileSync(ledgerFile, "utf8"));
  assert.equal(ledgerAfter.verdicts.length, 0);
});