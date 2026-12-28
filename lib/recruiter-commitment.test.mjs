// lib/recruiter-commitment.test.mjs —— career us-h-recruiter-write-commitment 验收
//
// acc-h-commit-1：招聘方审定承诺——deliver/refuse 正反两面逐条可编辑；
//                 每条判据带 counterCase（写不出的被拒）；期限与在险额必填。
// acc-h-commit-2：承诺发出后想改判据——拒绝并提示「想换判据 = 重新立一份承诺」；
//                 老承诺带原判据与裁决留存；换判据只能重新立一份新承诺。
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { emptyLedger, registerVerdict } from "./commitment-ledger.js";
import {
  DRAFT_SCHEMA,
  IMMUTABLE_PROMPT,
  RecruiterCommitmentError,
  SCHEMA,
  amendCommitment,
  editDraftItem,
  issueCommitment,
  restateCommitment,
  reviewDraft,
} from "./recruiter-commitment.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "scripts", "recruiter-commitment.mjs");
const NOW = "2026-12-28T06:00:00.000Z";
const LATER = "2026-12-28T07:00:00.000Z";

function tmpDir(t, prefix = "recruiter-commitment-") {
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
    /* 非 JSON 输出 */
  }
  let error = null;
  try {
    error = JSON.parse(res.stderr)?.error ?? null;
  } catch {
    /* 非 JSON 错误输出 */
  }
  return { status: res.status, stdout: res.stdout, stderr: res.stderr, json, error };
}

const DRAFT = Object.freeze({
  deliver: ["交付岗位说明书与上架清单", "提供一份评审摘要"],
  refuse: ["不代签劳动合同", "不做未列入范围的部署"],
  criteria: [
    {
      criterion: "deliverable-landed",
      kind: "artifact-landed",
      statement: "交付物落盘并可复跑",
      counterCase: "只有口头承诺没有落盘交付物",
    },
    {
      criterion: "rerun-passed",
      kind: "tests-pass",
      statement: "复跑命令 exit 0",
      counterCase: "复跑失败或命令缺失",
    },
  ],
  deadline: "2027-02-15T08:00:00+08:00",
  atRisk: 300,
  executorKind: "recruiter-with-agents",
});

const cloneDraft = () => JSON.parse(JSON.stringify(DRAFT));

// ── acc-h-commit-1：审定承诺（逐条可编辑 / counterCase / 期限与在险额必填） ──

test("reviewDraft：完整草案通过审定，归一期限并保留逐条正反面与 counterCase", () => {
  const res = reviewDraft(cloneDraft());
  assert.equal(res.ok, true);
  assert.equal(res.status, "approved");
  assert.equal(res.code, null);
  assert.equal(res.schema, SCHEMA);
  assert.deepEqual(res.missing, []);
  assert.deepEqual(res.rejectedCriteria, []);
  assert.deepEqual(res.checks, {
    deliver: true,
    refuse: true,
    criteria: true,
    counterCases: true,
    deadline: true,
    atRisk: true,
  });
  assert.equal(res.draft.schema, DRAFT_SCHEMA);
  assert.deepEqual(res.draft.deliver, DRAFT.deliver);
  assert.deepEqual(res.draft.refuse, DRAFT.refuse);
  assert.equal(res.draft.deadline, "2027-02-15T00:00:00.000Z");
  assert.equal(res.draft.atRisk, 300);
  assert.equal(res.draft.criteria.length, 2);
  assert.equal(res.draft.criteria[0].counterCase, "只有口头承诺没有落盘交付物");
  assert.equal(res.draft.criteria[1].counterCase, "复跑失败或命令缺失");
  assert.deepEqual(res.draft.criteria.map((c) => c.criterion), ["deliverable-landed", "rerun-passed"]);
});

test("reviewDraft：deliver/refuse 缺失或为空、期限与在险额缺失均拒绝并点名缺项", () => {
  const empty = reviewDraft({});
  assert.equal(empty.ok, false);
  assert.equal(empty.status, "refused");
  assert.equal(empty.code, "COMMITMENT_DRAFT_INCOMPLETE");
  assert.equal(empty.draft, null);
  assert.deepEqual(empty.missing, ["deliver", "refuse", "criteria", "deadline", "atRisk"]);
  assert.equal(empty.checks.deliver, false);
  assert.equal(empty.checks.refuse, false);
  assert.equal(empty.checks.criteria, false);
  assert.equal(empty.checks.deadline, false);
  assert.equal(empty.checks.atRisk, false);

  const { atRisk: _atRisk, deadline: _deadline, ...rest } = DRAFT;
  const noMoney = reviewDraft(rest);
  assert.equal(noMoney.ok, false);
  assert.deepEqual(noMoney.missing, ["deadline", "atRisk"]);
  assert.equal(noMoney.checks.deadline, false);
  assert.equal(noMoney.checks.atRisk, false);

  const noSides = reviewDraft({ ...DRAFT, deliver: [], refuse: [] });
  assert.equal(noSides.ok, false);
  assert.deepEqual(noSides.missing, ["deliver", "refuse"]);

  assert.throws(
    () => reviewDraft({ ...DRAFT, deadline: "不是时间" }),
    (err) => err instanceof RecruiterCommitmentError && err.code === "INVALID_FIELD",
  );
  assert.throws(
    () => reviewDraft({ ...DRAFT, atRisk: -1 }),
    (err) => err instanceof RecruiterCommitmentError && err.code === "INVALID_FIELD",
  );
});

test("reviewDraft：判据写不出 counterCase 一律拒绝并逐条点名", () => {
  const bad = cloneDraft();
  bad.criteria[1].counterCase = "   ";
  const res = reviewDraft(bad);
  assert.equal(res.ok, false);
  assert.equal(res.status, "refused");
  assert.equal(res.code, "COUNTERCASE_REQUIRED");
  assert.deepEqual(res.missing, ["criteria[1].counterCase"]);
  assert.equal(res.rejectedCriteria.length, 1);
  assert.deepEqual(res.rejectedCriteria[0], {
    index: 1,
    criterion: "rerun-passed",
    code: "COUNTERCASE_REQUIRED",
    reason: "判据「rerun-passed」写不出 counterCase（反例），拒绝立契",
  });
  assert.equal(res.checks.criteria, true);
  assert.equal(res.checks.counterCases, false);
  assert.equal(res.draft, null);

  const missingOne = cloneDraft();
  delete missingOne.criteria[0].counterCase;
  delete missingOne.deadline;
  missingOne.atRisk = "";
  const combined = reviewDraft(missingOne);
  assert.equal(combined.ok, false);
  assert.equal(combined.code, "COMMITMENT_DRAFT_INCOMPLETE");
  assert.deepEqual(combined.missing, ["criteria[0].counterCase", "deadline", "atRisk"]);
  assert.equal(combined.rejectedCriteria[0].criterion, "deliverable-landed");

  const refused = issueCommitment(emptyLedger(), bad, { now: NOW });
  assert.equal(refused.ok, false);
  assert.equal(refused.status, "refused");
  assert.equal(refused.code, "COUNTERCASE_REQUIRED");
  assert.equal(refused.issued, false);
  assert.equal(refused.commitment, null);
  assert.equal(refused.ledger.commitments.length, 0);
  assert.equal(refused.ledgerChanged, false);
});

test("editDraftItem：deliver/refuse 正反两面逐条可编辑（set/add/remove，不改原草案）", () => {
  const base = { deliver: ["交付物 A", "交付物 B"], refuse: ["不做 X", "不做 Y"] };
  const e1 = editDraftItem(base, { side: "deliver", action: "set", index: 0, text: "  交付物 A（修订） " });
  assert.equal(e1.ok, true);
  assert.equal(e1.before, "交付物 A");
  assert.equal(e1.after, "交付物 A（修订）");
  assert.deepEqual(e1.draft.deliver, ["交付物 A（修订）", "交付物 B"]);
  assert.deepEqual(e1.draft.refuse, ["不做 X", "不做 Y"]);
  assert.deepEqual(base.deliver, ["交付物 A", "交付物 B"], "原草案不被修改");

  const e2 = editDraftItem(e1.draft, { side: "refuse", action: "set", index: 1, text: "不代签劳动合同" });
  assert.equal(e2.before, "不做 Y");
  assert.deepEqual(e2.draft.deliver, ["交付物 A（修订）", "交付物 B"]);
  assert.deepEqual(e2.draft.refuse, ["不做 X", "不代签劳动合同"]);

  const e3 = editDraftItem(e2.draft, { side: "refuse", action: "add", text: "不做未列入范围的部署" });
  assert.equal(e3.index, 2);
  assert.equal(e3.after, "不做未列入范围的部署");
  assert.equal(e3.draft.refuse.length, 3);

  const e4 = editDraftItem(e3.draft, { side: "refuse", action: "add", index: 1, text: "不承诺录用结果" });
  assert.equal(e4.index, 1);
  assert.deepEqual(e4.draft.refuse, ["不做 X", "不承诺录用结果", "不代签劳动合同", "不做未列入范围的部署"]);

  const e5 = editDraftItem(e4.draft, { side: "deliver", action: "remove", index: 1 });
  assert.equal(e5.before, "交付物 B");
  assert.equal(e5.after, null);
  assert.deepEqual(e5.draft.deliver, ["交付物 A（修订）"]);

  assert.throws(
    () => editDraftItem(base, { side: "other", action: "set", index: 0, text: "x" }),
    (err) => err instanceof RecruiterCommitmentError && err.code === "INVALID_FIELD",
  );
  assert.throws(
    () => editDraftItem(base, { side: "deliver", action: "move", index: 0 }),
    (err) => err instanceof RecruiterCommitmentError && err.code === "INVALID_FIELD",
  );
  assert.throws(
    () => editDraftItem(base, { side: "deliver", action: "set", index: 9, text: "x" }),
    (err) => err instanceof RecruiterCommitmentError && err.code === "INDEX_OUT_OF_RANGE",
  );
  assert.throws(
    () => editDraftItem(base, { side: "deliver", action: "set", index: 0, text: "   " }),
    (err) => err instanceof RecruiterCommitmentError && err.code === "INVALID_FIELD",
  );
  assert.throws(
    () => editDraftItem(base, { side: "refuse", action: "remove" }),
    (err) => err instanceof RecruiterCommitmentError && err.code === "INDEX_OUT_OF_RANGE",
  );
});

test("issueCommitment：审定通过后登记进承诺登记账（cm-* 幂等），拒绝时不落账", () => {
  const res = issueCommitment(emptyLedger(), cloneDraft(), { now: NOW });
  assert.equal(res.ok, true);
  assert.equal(res.status, "issued");
  assert.equal(res.issued, true);
  assert.equal(res.added, true);
  assert.equal(res.duplicate, false);
  assert.match(res.commitmentId, /^cm-[0-9a-f]{12}$/);
  assert.equal(res.commitment.id, res.commitmentId);
  assert.deepEqual(res.commitment.deliver, DRAFT.deliver);
  assert.deepEqual(res.commitment.refuse, DRAFT.refuse);
  assert.equal(res.commitment.deadline, "2027-02-15T00:00:00.000Z");
  assert.equal(res.commitment.atRisk, 300);
  assert.deepEqual(res.commitment.criteriaVersion, { "deliverable-landed": 1, "rerun-passed": 1 });
  assert.equal(res.commitment.criteria[0].counterCase, "只有口头承诺没有落盘交付物");
  assert.equal(res.commitment.criteria[1].counterCase, "复跑失败或命令缺失");
  assert.equal(res.criteria.length, 2);
  assert.equal(res.ledger.commitments.length, 1);
  assert.equal(res.ledger.criteria.length, 2);
  assert.equal(res.ledger.verdicts.length, 0);

  const before = JSON.stringify(res.ledger);
  const again = issueCommitment(res.ledger, cloneDraft(), { now: LATER });
  assert.equal(again.ok, true);
  assert.equal(again.added, false);
  assert.equal(again.duplicate, true);
  assert.equal(again.commitmentId, res.commitmentId);
  assert.equal(JSON.stringify(again.ledger), before, "同内容重复立契不重写账本");

  const bad = cloneDraft();
  delete bad.criteria[0].counterCase;
  const refused = issueCommitment(res.ledger, bad, { now: NOW });
  assert.equal(refused.ok, false);
  assert.equal(refused.issued, false);
  assert.equal(JSON.stringify(refused.ledger), before, "拒付不改变账本");
});

// ── acc-h-commit-2：发出后改判据被拒 + 老承诺带原判据与裁决留存 ────────────

function seededLedger() {
  const issued = issueCommitment(emptyLedger(), cloneDraft(), { now: NOW });
  assert.equal(issued.ok, true);
  const verdict = registerVerdict(
    issued.ledger,
    {
      commitmentId: issued.commitmentId,
      state: "pass",
      verdictBy: "judge-li",
      evidence: [{ ref: "file:reports/commitment-review.md" }],
      decidedAt: "2026-12-28T06:30:00.000Z",
    },
    { now: NOW },
  );
  assert.equal(verdict.added, true);
  return { issued, verdict, ledger: verdict.ledger };
}

test("amendCommitment：拒绝改判据并提示「想换判据 = 重新立一份承诺」，原判据与裁决留存", () => {
  const { issued, verdict, ledger } = seededLedger();
  const before = JSON.stringify(ledger);
  const res = amendCommitment(ledger, {
    commitmentId: issued.commitmentId,
    changes: {
      criteria: [
        {
          criterion: "deliverable-landed",
          kind: "artifact-landed",
          statement: "改判据",
          counterCase: "只交半成品",
        },
      ],
    },
  });
  assert.equal(res.ok, false);
  assert.equal(res.status, "rejected");
  assert.equal(res.code, "CRITERIA_FROZEN_AFTER_ISSUE");
  assert.equal(res.rejected, true);
  assert.equal(res.requiresNewCommitment, true);
  assert.equal(res.ledgerChanged, false);
  assert.ok(res.message.includes(IMMUTABLE_PROMPT));
  assert.ok(res.message.includes("想换判据 = 重新立一份承诺"));
  assert.equal(res.hint, "想换判据 = 重新立一份承诺");
  assert.equal(JSON.stringify(res.ledger), before, "拒绝不改账本");
  assert.equal(JSON.stringify(ledger), before, "原账本不被修改");
  assert.equal(res.original.id, issued.commitmentId);
  assert.equal(res.original.criteria.length, 2);
  const originalCriterion = res.original.criteria.find((c) => c.criterion === "deliverable-landed");
  assert.deepEqual(originalCriterion, {
    criterion: "deliverable-landed",
    version: 1,
    kind: "artifact-landed",
    statement: "交付物落盘并可复跑",
    counterCase: "只有口头承诺没有落盘交付物",
  });
  assert.deepEqual(res.original.criteriaVersion, { "deliverable-landed": 1, "rerun-passed": 1 });
  assert.equal(res.original.verdicts.length, 1);
  assert.equal(res.original.verdicts[0].id, verdict.record.id);
  assert.equal(res.original.verdicts[0].state, "pass");
  assert.deepEqual(res.original.verdicts[0].criterionVersions, {
    "deliverable-landed": 1,
    "rerun-passed": 1,
  });

  const otherChange = amendCommitment(ledger, {
    commitmentId: issued.commitmentId,
    changes: { deadline: "2027-03-01T00:00:00.000Z" },
  });
  assert.equal(otherChange.ok, false);
  assert.equal(otherChange.code, "COMMITMENT_FROZEN_AFTER_ISSUE");
  assert.ok(otherChange.message.includes("想换判据 = 重新立一份承诺"));
  assert.equal(JSON.stringify(otherChange.ledger), before);

  assert.throws(
    () => amendCommitment(ledger, { commitmentId: "cm-missing00000", changes: { criteria: [] } }),
    (err) => err instanceof RecruiterCommitmentError && err.code === "COMMITMENT_NOT_FOUND",
  );
  assert.throws(
    () => amendCommitment(ledger, { commitmentId: issued.commitmentId, changes: {} }),
    (err) => err instanceof RecruiterCommitmentError && err.code === "INVALID_FIELD",
  );
});

test("restateCommitment：换判据只能重新立一份新承诺，老承诺带原判据与裁决留存", () => {
  const { issued, verdict, ledger } = seededLedger();
  const before = JSON.stringify(ledger);
  const newDraft = cloneDraft();
  newDraft.criteria = [
    { ...newDraft.criteria[0], counterCase: "只交半成品" },
    { ...newDraft.criteria[1], counterCase: "复跑失败" },
    {
      criterion: "reference-checked",
      kind: "reference-checked",
      statement: "至少一位推荐人可联系",
      counterCase: "推荐人无法联系",
    },
  ];
  const res = restateCommitment(ledger, { supersedes: issued.commitmentId, draft: newDraft }, { now: LATER });
  assert.equal(res.ok, true);
  assert.equal(res.status, "restated");
  assert.equal(res.restated, true);
  assert.equal(res.added, true);
  assert.equal(res.supersedes, issued.commitmentId);
  assert.equal(res.oldCommitmentId, issued.commitmentId);
  assert.match(res.newCommitmentId, /^cm-[0-9a-f]{12}$/);
  assert.notEqual(res.newCommitmentId, issued.commitmentId);
  assert.equal(res.oldCommitment.id, issued.commitmentId);
  assert.equal(res.oldCommitment.criteria.length, 2);
  assert.equal(
    res.oldCommitment.criteria.find((c) => c.criterion === "deliverable-landed").counterCase,
    "只有口头承诺没有落盘交付物",
  );
  assert.equal(res.oldCommitment.verdicts.length, 1);
  assert.equal(res.oldCommitment.verdicts[0].id, verdict.record.id);
  assert.equal(res.retainedOldCommitment.id, issued.commitmentId);
  assert.equal(res.retainedOldCommitment.verdicts.length, 1);
  assert.equal(res.ledger.commitments.length, 2);
  assert.equal(res.ledger.criteria.length, 5);
  assert.equal(res.ledger.verdicts.length, 1);
  assert.equal(res.ledger.verdicts[0].commitmentId, issued.commitmentId);
  const newRecord = res.ledger.commitments.find((c) => c.id === res.newCommitmentId);
  assert.deepEqual(newRecord.criteriaVersion, {
    "deliverable-landed": 1,
    "reference-checked": 1,
    "rerun-passed": 1,
  });
  const oldRecord = res.ledger.commitments.find((c) => c.id === issued.commitmentId);
  assert.deepEqual(oldRecord.criteriaVersion, { "deliverable-landed": 1, "rerun-passed": 1 });
  assert.equal(oldRecord.criteria[0].counterCase, "只有口头承诺没有落盘交付物");

  assert.throws(
    () => restateCommitment(ledger, { supersedes: issued.commitmentId, draft: cloneDraft() }),
    (err) => err instanceof RecruiterCommitmentError && err.code === "RESTATE_NOT_CHANGED",
  );
  assert.throws(
    () => restateCommitment(ledger, { supersedes: "cm-missing00000", draft: newDraft }),
    (err) => err instanceof RecruiterCommitmentError && err.code === "COMMITMENT_NOT_FOUND",
  );

  const badDraft = cloneDraft();
  delete badDraft.criteria[0].counterCase;
  const refused = restateCommitment(ledger, { supersedes: issued.commitmentId, draft: badDraft });
  assert.equal(refused.ok, false);
  assert.equal(refused.status, "refused");
  assert.equal(refused.code, "COUNTERCASE_REQUIRED");
  assert.equal(refused.restated, false);
  assert.equal(refused.oldCommitment.id, issued.commitmentId);
  assert.equal(refused.oldCommitment.verdicts.length, 1);
  assert.equal(JSON.stringify(refused.ledger), before);
});

// ── CLI 端到端 ───────────────────────────────────────────────────────────

test("CLI：逐条编辑 → 审定 → 立契 → 改判据被拒（账本原样）→ 重新立契（老承诺留存）", (t) => {
  const dir = tmpDir(t);
  const draftFile = path.join(dir, "draft.json");
  writeFileSync(draftFile, JSON.stringify(DRAFT, null, 2));

  const e1 = runCli([
    "edit",
    "--draft",
    draftFile,
    "--side",
    "deliver",
    "--action",
    "set",
    "--index",
    "0",
    "--text",
    "交付岗位说明书、上架清单与评审摘要",
    "--json",
  ]);
  assert.equal(e1.status, 0, e1.stderr);
  assert.equal(e1.json.ok, true);
  assert.equal(e1.json.side, "deliver");
  assert.equal(e1.json.before, "交付岗位说明书与上架清单");
  assert.equal(e1.json.after, "交付岗位说明书、上架清单与评审摘要");
  assert.equal(e1.json.draft.deliver[1], "提供一份评审摘要");
  assert.deepEqual(e1.json.draft.refuse, DRAFT.refuse);

  const e2 = runCli([
    "edit",
    "--draft",
    draftFile,
    "--side",
    "refuse",
    "--action",
    "add",
    "--text",
    "不承诺录用结果",
    "--json",
  ]);
  assert.equal(e2.status, 0, e2.stderr);
  assert.equal(e2.json.draft.refuse.length, 3);
  assert.equal(e2.json.draft.refuse[2], "不承诺录用结果");
  const editedOnDisk = JSON.parse(readFileSync(draftFile, "utf8"));
  assert.equal(editedOnDisk.deliver[0], "交付岗位说明书、上架清单与评审摘要");
  assert.equal(editedOnDisk.deliver[1], "提供一份评审摘要");
  assert.deepEqual(editedOnDisk.refuse, ["不代签劳动合同", "不做未列入范围的部署", "不承诺录用结果"]);

  const reviewOut = path.join(dir, "review.json");
  const reviewed = runCli(["review", "--input", draftFile, "--out", reviewOut, "--json"]);
  assert.equal(reviewed.status, 0, reviewed.stderr);
  assert.equal(reviewed.json.ok, true);
  assert.equal(reviewed.json.status, "approved");
  assert.equal(reviewed.json.checks.counterCases, true);
  assert.equal(reviewed.json.draft.deliver[0], "交付岗位说明书、上架清单与评审摘要");
  assert.deepEqual(JSON.parse(readFileSync(reviewOut, "utf8")), reviewed.json);

  const badFile = path.join(dir, "bad-draft.json");
  const bad = cloneDraft();
  delete bad.criteria[1].counterCase;
  writeFileSync(badFile, JSON.stringify(bad));
  const badReview = runCli(["review", "--input", badFile, "--json"]);
  assert.equal(badReview.status, 1);
  assert.equal(badReview.json.ok, false);
  assert.equal(badReview.json.status, "refused");
  assert.equal(badReview.json.code, "COUNTERCASE_REQUIRED");
  assert.deepEqual(badReview.json.missing, ["criteria[1].counterCase"]);
  assert.equal(badReview.json.rejectedCriteria[0].criterion, "rerun-passed");

  const ledger = path.join(dir, "ledger.json");
  const badIssue = runCli(["issue", "--draft", badFile, "--ledger", ledger, "--now", NOW, "--json"]);
  assert.equal(badIssue.status, 1);
  assert.equal(badIssue.json.issued, false);
  assert.equal(existsSync(ledger), false, "审定不通过不得写账本");

  const issueOut = path.join(dir, "issued.json");
  const issued = runCli([
    "issue",
    "--draft",
    draftFile,
    "--ledger",
    ledger,
    "--now",
    NOW,
    "--out",
    issueOut,
    "--json",
  ]);
  assert.equal(issued.status, 0, issued.stderr);
  assert.equal(issued.json.ok, true);
  assert.equal(issued.json.status, "issued");
  assert.equal(issued.json.added, true);
  assert.match(issued.json.commitmentId, /^cm-[0-9a-f]{12}$/);
  assert.equal(issued.json.commitment.deliver[0], "交付岗位说明书、上架清单与评审摘要");
  assert.equal(issued.json.commitment.refuse[2], "不承诺录用结果");
  assert.equal(issued.json.commitment.deadline, "2027-02-15T00:00:00.000Z");
  assert.equal(issued.json.commitment.atRisk, 300);
  assert.equal(issued.json.commitment.criteria[1].counterCase, "复跑失败或命令缺失");
  assert.deepEqual(JSON.parse(readFileSync(issueOut, "utf8")), issued.json);
  const ledgerText = readFileSync(ledger, "utf8");
  assert.equal(JSON.parse(ledgerText).commitments.length, 1);

  const issuedAgain = runCli([
    "issue",
    "--draft",
    draftFile,
    "--ledger",
    ledger,
    "--now",
    LATER,
    "--json",
  ]);
  assert.equal(issuedAgain.status, 0, issuedAgain.stderr);
  assert.equal(issuedAgain.json.added, false);
  assert.equal(issuedAgain.json.commitmentId, issued.json.commitmentId);
  assert.equal(readFileSync(ledger, "utf8"), ledgerText, "重复立契不重写账本");

  const oldId = issued.json.commitmentId;
  const ledgerDoc = JSON.parse(readFileSync(ledger, "utf8"));
  const verdict = registerVerdict(
    ledgerDoc,
    {
      commitmentId: oldId,
      state: "pass",
      verdictBy: "judge-li",
      evidence: [{ ref: "file:reports/commitment-review.md" }],
      decidedAt: "2026-12-28T06:30:00.000Z",
    },
    { now: NOW },
  );
  writeFileSync(ledger, `${JSON.stringify(verdict.ledger, null, 2)}\n`);
  const ledgerWithVerdict = readFileSync(ledger, "utf8");

  const changesFile = path.join(dir, "changes.json");
  writeFileSync(
    changesFile,
    JSON.stringify({
      changes: {
        criteria: [
          {
            criterion: "deliverable-landed",
            kind: "artifact-landed",
            statement: "改判据",
            counterCase: "只交半成品",
          },
        ],
      },
    }),
  );
  const amended = runCli([
    "amend",
    "--ledger",
    ledger,
    "--commitment",
    oldId,
    "--input",
    changesFile,
    "--json",
  ]);
  assert.equal(amended.status, 1, amended.stderr);
  assert.equal(amended.json.ok, false);
  assert.equal(amended.json.status, "rejected");
  assert.equal(amended.json.code, "CRITERIA_FROZEN_AFTER_ISSUE");
  assert.ok(amended.json.message.includes("想换判据 = 重新立一份承诺"));
  assert.equal(amended.json.original.id, oldId);
  assert.equal(amended.json.original.criteria.length, 2);
  assert.equal(amended.json.original.verdicts.length, 1);
  assert.equal(amended.json.original.verdicts[0].id, verdict.record.id);
  assert.equal(readFileSync(ledger, "utf8"), ledgerWithVerdict, "拒绝修改不改账本");

  const newDraftFile = path.join(dir, "new-draft.json");
  const newDraft = cloneDraft();
  newDraft.criteria[0].counterCase = "只交半成品";
  newDraft.criteria.push({
    criterion: "reference-checked",
    kind: "reference-checked",
    statement: "至少一位推荐人可联系",
    counterCase: "推荐人无法联系",
  });
  writeFileSync(newDraftFile, JSON.stringify(newDraft));
  const restated = runCli([
    "restate",
    "--ledger",
    ledger,
    "--supersedes",
    oldId,
    "--draft",
    newDraftFile,
    "--now",
    LATER,
    "--json",
  ]);
  assert.equal(restated.status, 0, restated.stderr);
  assert.equal(restated.json.ok, true);
  assert.equal(restated.json.status, "restated");
  assert.equal(restated.json.supersedes, oldId);
  assert.notEqual(restated.json.newCommitmentId, oldId);
  assert.equal(restated.json.oldCommitment.id, oldId);
  assert.equal(restated.json.oldCommitment.verdicts.length, 1);
  const finalLedger = JSON.parse(readFileSync(ledger, "utf8"));
  assert.equal(finalLedger.commitments.length, 2);
  assert.equal(finalLedger.verdicts.length, 1);
  assert.equal(finalLedger.verdicts[0].commitmentId, oldId);
  const oldRecord = finalLedger.commitments.find((c) => c.id === oldId);
  assert.deepEqual(oldRecord.criteriaVersion, { "deliverable-landed": 1, "rerun-passed": 1 });
  assert.equal(oldRecord.criteria[0].counterCase, "只有口头承诺没有落盘交付物");
});