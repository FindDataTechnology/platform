// lib/trial-approval.test.mjs —— career us-h-seeker-approve-trial 验收
//
// acc-h-trial-1：对方发起试作 → 试作开始前三件套必须齐备（交付物+停止点 / 付费与否显式 /
//                知情同意双方确认）且经求职者拍板才开工；缺任一不开工并回报缺项。
// acc-h-trial-2：对方追加范围 → 未经确认的追加一律拒绝；先重立三件套（含求职者再次拍板）
//                才允许继续（新边界取代旧边界）。
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  SCHEMA,
  gateTrialStart,
  reviewScopeExpansion,
  reviewTrialProposal,
} from "./trial-approval.js";
import { executeTrial } from "./trial-produce.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "scripts", "trial-approval.mjs");
const NOW = "2026-12-28T05:30:00.000Z";

function tmpDir(t, prefix = "trial-approval-") {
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
    /* 人读面 */
  }
  return { status: res.status, stdout: res.stdout, stderr: res.stderr, json };
}

const SEEKER = "求职者·李雷";
const COUNTERPARTY = "招聘方·星火科技";

const PROPOSAL = Object.freeze({
  commitmentId: "cm-trial-20261228",
  criteriaVersion: "v1",
  seeker: SEEKER,
  counterparty: COUNTERPARTY,
  deliverables: [
    { id: "d1", title: "竞品调研摘要（1 页）" },
    { id: "d2", title: "可复跑的数据清洗脚本" },
  ],
  stopPoint: "做到可评审草稿与复跑命令为止，不做部署与对外发布",
  paid: { paid: false, note: "双方确认本次试作为无偿能力展示" },
  consent: {
    ownership: "试作成果归候选方所有",
    usage: "仅用于本次招聘评估",
    confirmedBy: [SEEKER, COUNTERPARTY],
    confirmedAt: "2026-12-28T05:00:00.000Z",
  },
  seekerApproval: { approved: true, at: "2026-12-28T05:10:00.000Z" },
});

const cloneProposal = () => JSON.parse(JSON.stringify(PROPOSAL));

// ── acc-h-trial-1：三件套齐备 + 求职者拍板才开工 ────────────────────────────

test("reviewTrialProposal：三件套齐备且双方确认 + 求职者拍板 → approved/startAllowed", () => {
  const res = reviewTrialProposal(PROPOSAL, { now: NOW });
  assert.equal(res.ok, true);
  assert.equal(res.status, "approved");
  assert.equal(res.startAllowed, true);
  assert.equal(res.schema, SCHEMA);
  assert.deepEqual(res.missing, []);
  assert.match(res.boundary.id, /^tb-[0-9a-f]{12}$/);
  assert.match(res.approval.id, /^ta-[0-9a-f]{12}$/);
  assert.equal(res.approval.boundaryId, res.boundary.id);
  assert.equal(res.approval.seeker, SEEKER);
  assert.equal(res.approval.counterparty, COUNTERPARTY);
  assert.equal(res.approval.revision, 1);
  assert.equal(res.approval.supersedes, null);
  assert.deepEqual(res.approval.checks, { scope: true, paid: true, consent: true });
  assert.equal(res.boundary.stopPoint, PROPOSAL.stopPoint);
  assert.equal(res.boundary.paid.paid, false);

  // 同内容同 id（拍板记录内容寻址）
  const again = reviewTrialProposal(PROPOSAL, { now: NOW });
  assert.equal(again.approval.id, res.approval.id);
  assert.equal(again.boundary.id, res.boundary.id);
});

test("reviewTrialProposal：缺三件套任一或双方/求职者确认 → refused 并点名缺项，不开工", () => {
  const cases = [
    ["deliverables", (p) => { p.deliverables = []; }, "deliverables"],
    ["stopPoint", (p) => { p.stopPoint = "  "; }, "stopPoint"],
    ["paid", (p) => { delete p.paid; }, "paid"],
    ["consent.ownership", (p) => { delete p.consent.ownership; }, "consent.ownership"],
    ["consent.usage", (p) => { delete p.consent.usage; }, "consent.usage"],
    ["consent.confirmedAt", (p) => { delete p.consent.confirmedAt; }, "consent.confirmedAt"],
    ["one party", (p) => { p.consent.confirmedBy = [COUNTERPARTY]; }, "consent.confirmedBy"],
    ["seeker not in confirmedBy", (p) => { p.consent.confirmedBy = [COUNTERPARTY, "第三方"]; }, "consent.confirmedBy"],
    ["no seekerApproval", (p) => { delete p.seekerApproval; }, "seekerApproval"],
    ["seekerApproval not true", (p) => { p.seekerApproval = { approved: "yes", at: NOW }; }, "seekerApproval"],
    ["no counterparty", (p) => { delete p.counterparty; }, "counterparty"],
  ];
  for (const [label, mutate, expected] of cases) {
    const p = cloneProposal();
    mutate(p);
    const res = reviewTrialProposal(p, { now: NOW });
    assert.equal(res.ok, false, `${label} 应拒绝开工`);
    assert.equal(res.status, "refused", `${label} status`);
    assert.equal(res.code, "TRIAL_BOUNDARY_INCOMPLETE", `${label} code`);
    assert.equal(res.startAllowed, false, `${label} startAllowed`);
    assert.equal(res.boundary, null, `${label} 不得产出边界`);
    assert.ok(res.missing.includes(expected), `${label} missing 应点名 ${expected}：${JSON.stringify(res.missing)}`);
    assert.match(res.report, /不开工/);
  }
});

test("reviewTrialProposal：求职者明确拒绝 → declined，不开工", () => {
  const p = cloneProposal();
  p.seekerApproval = { approved: false, at: NOW };
  const res = reviewTrialProposal(p, { now: NOW });
  assert.equal(res.ok, false);
  assert.equal(res.status, "declined");
  assert.equal(res.code, "SEEKER_DECLINED");
  assert.equal(res.startAllowed, false);
  assert.equal(res.boundary, null);
  assert.match(res.report, /拒绝/);
});

test("reviewTrialProposal：seekerApproval.by 不是求职者本人 → INVALID_FIELD", () => {
  const p = cloneProposal();
  p.seekerApproval = { approved: true, at: NOW, by: COUNTERPARTY };
  assert.throws(() => reviewTrialProposal(p, { now: NOW }), (err) => err.code === "INVALID_FIELD");
});

test("gateTrialStart：只有三件套齐备且附一致的求职者拍板记录才 allowed", () => {
  const approved = reviewTrialProposal(PROPOSAL, { now: NOW });
  const ok = gateTrialStart(approved);
  assert.equal(ok.ok, true);
  assert.equal(ok.startAllowed, true);
  assert.equal(ok.boundary.id, approved.boundary.id);

  // 未拍板的原始边界（缺少 approval 记录）→ 不开工
  const raw = gateTrialStart(approved.boundary);
  assert.equal(raw.ok, false);
  assert.equal(raw.code, "SEEKER_APPROVAL_REQUIRED");
  assert.equal(raw.startAllowed, false);
  assert.ok(raw.missing.includes("seekerApproval"));

  // 拒绝结果 → 原样不给开工
  const p = cloneProposal();
  delete p.paid;
  const refused = reviewTrialProposal(p, { now: NOW });
  const gated = gateTrialStart(refused);
  assert.equal(gated.ok, false);
  assert.equal(gated.startAllowed, false);
  assert.ok(gated.missing.includes("paid"));

  // 拍板记录与边界不匹配 → 不开工
  const mismatch = gateTrialStart({
    ...approved,
    approval: { ...approved.approval, boundaryId: "tb-000000000000" },
  });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.code, "APPROVAL_BOUNDARY_MISMATCH");
  assert.equal(mismatch.startAllowed, false);
});

test("批准边界可直接交给 trial-produce 内核在边界内执行", () => {
  const approved = reviewTrialProposal(PROPOSAL, { now: NOW });
  const outcome = executeTrial(
    {
      boundary: approved.boundary,
      outputs: {
        d1: { content: "报告\n", path: "report.md", command: 'node -e "process.exit(0)"' },
        d2: { content: "console.log(1)\n", path: "clean.mjs", command: 'node -e "process.exit(0)"' },
      },
    },
    { now: NOW },
  );
  assert.equal(outcome.ok, true);
  assert.equal(outcome.status, "delivered");
  assert.equal(outcome.boundaryId, approved.boundary.id);
  assert.equal(outcome.stopPoint, PROPOSAL.stopPoint);
});

// ── acc-h-trial-2：追加范围必须重立三件套，否则一律拒绝 ────────────────────

test("reviewScopeExpansion：未重立三件套的追加一律拒绝，旧边界不被扩大", () => {
  const approved = reviewTrialProposal(PROPOSAL, { now: NOW });
  const res = reviewScopeExpansion(approved, {
    additions: ["加做后台管理系统", "顺便把生产部署上线"],
    request: { continueBeyondStopPoint: true, deliverables: ["d1", "d9"] },
  });
  assert.equal(res.ok, false);
  assert.equal(res.status, "rejected");
  assert.equal(res.code, "SCOPE_EXPANSION_REQUIRES_NEW_BOUNDARY");
  assert.equal(res.allowed, false);
  assert.equal(res.continueAllowed, false);
  assert.equal(res.startAllowed, false);
  assert.equal(res.boundary, null);
  assert.equal(res.previousBoundaryId, approved.boundary.id);
  const reasons = res.rejectedAdditions.map((x) => `${x.item}:${x.reason}`);
  assert.ok(reasons.includes("加做后台管理系统:addition_requires_new_boundary"));
  assert.ok(reasons.includes("顺便把生产部署上线:addition_requires_new_boundary"));
  assert.ok(reasons.includes("stopPoint:beyond_confirmed_stop_point"));
  assert.ok(reasons.includes("d9:not_in_confirmed_deliverables"));
  assert.match(res.report, /重立三件套/);
});

test("reviewScopeExpansion：重立的三件套不齐或未拍板 → rejected 并点名缺项", () => {
  const approved = reviewTrialProposal(PROPOSAL, { now: NOW });
  const partial = cloneProposal();
  partial.deliverables = [...partial.deliverables, { id: "d3", title: "后台管理系统" }];
  delete partial.paid;
  delete partial.seekerApproval;
  partial.consent.confirmedBy = [COUNTERPARTY];
  const res = reviewScopeExpansion(approved, {
    additions: ["加做后台管理系统"],
    reestablished: partial,
  });
  assert.equal(res.ok, false);
  assert.equal(res.status, "rejected");
  assert.equal(res.code, "SCOPE_EXPANSION_REQUIRES_NEW_BOUNDARY");
  assert.equal(res.continueAllowed, false);
  assert.equal(res.boundary, null);
  for (const field of ["paid", "seekerApproval", "consent.confirmedBy"]) {
    assert.ok(res.missing.includes(field), `missing 应点名 ${field}：${JSON.stringify(res.missing)}`);
  }
});

test("reviewScopeExpansion：重立完整三件套并再次拍板 → 新边界取代旧边界，允许继续", () => {
  const approved = reviewTrialProposal(PROPOSAL, { now: NOW });
  const next = cloneProposal();
  next.deliverables = [
    ...next.deliverables,
    { id: "d3", title: "后台管理系统可评审原型" },
  ];
  next.stopPoint = "做到后台管理系统可评审原型与复跑命令为止，不做生产部署";
  next.paid = { paid: true, amount: 800, currency: "CNY", note: "追加范围按有偿试作确认" };
  next.consent = {
    ownership: "试作成果归候选方所有",
    usage: ["仅用于本次招聘评估", "试作验收"],
    confirmedBy: [SEEKER, COUNTERPARTY],
    confirmedAt: "2026-12-28T05:20:00.000Z",
  };
  next.seekerApproval = { approved: true, at: "2026-12-28T05:25:00.000Z" };

  const res = reviewScopeExpansion(approved, {
    additions: ["加做后台管理系统"],
    reestablished: next,
  });
  assert.equal(res.ok, true);
  assert.equal(res.status, "approved");
  assert.equal(res.reapproved, true);
  assert.equal(res.allowed, true);
  assert.equal(res.continueAllowed, true);
  assert.equal(res.startAllowed, true);
  assert.notEqual(res.boundary.id, approved.boundary.id);
  assert.deepEqual(
    res.boundary.deliverables.map((d) => d.id),
    ["d1", "d2", "d3"],
  );
  assert.equal(res.boundary.stopPoint, next.stopPoint);
  assert.equal(res.boundary.paid.paid, true);
  assert.equal(res.boundary.paid.amount, 800);
  assert.equal(res.previousBoundaryId, approved.boundary.id);
  assert.equal(res.approval.revision, 2);
  assert.equal(res.approval.supersedes, approved.boundary.id);
  assert.equal(res.approval.boundaryId, res.boundary.id);
  assert.equal(gateTrialStart(res).startAllowed, true);

  // 旧边界保持不变（未被悄悄扩大）
  assert.equal(approved.boundary.deliverables.length, 2);
  assert.equal(approved.boundary.id, res.previousBoundaryId);
});

test("reviewScopeExpansion：重立内容与旧边界相同或丢弃已确认交付物 → 仍拒绝", () => {
  const approved = reviewTrialProposal(PROPOSAL, { now: NOW });
  const same = reviewScopeExpansion(approved, {
    additions: ["加做后台管理系统"],
    reestablished: PROPOSAL,
  });
  assert.equal(same.ok, false);
  assert.equal(same.code, "SCOPE_EXPANSION_REQUIRES_NEW_BOUNDARY");
  assert.ok(same.missing.includes("reestablished"));

  const dropped = cloneProposal();
  dropped.deliverables = [{ id: "d1", title: "竞品调研摘要（1 页）" }, { id: "d3", title: "后台" }];
  dropped.seekerApproval = { approved: true, at: "2026-12-28T05:40:00.000Z" };
  const res = reviewScopeExpansion(approved, { additions: ["加做后台"], reestablished: dropped });
  assert.equal(res.ok, false);
  assert.equal(res.code, "SCOPE_EXPANSION_REQUIRES_NEW_BOUNDARY");
  assert.deepEqual(res.droppedDeliverables, ["d2"]);
  assert.equal(res.continueAllowed, false);
});

// ── CLI 端到端 ─────────────────────────────────────────────────────────────

test("CLI 端到端：review 批准/缺项 → expand 拒绝/重立 → start 门禁", (t) => {
  const dir = tmpDir(t, "trial-approval-cli-");
  const proposalFile = path.join(dir, "proposal.json");
  writeFileSync(proposalFile, JSON.stringify(PROPOSAL));
  const approvedFile = path.join(dir, "approved.json");

  const approved = runCli([
    "review",
    "--input",
    proposalFile,
    "--now",
    NOW,
    "--out",
    approvedFile,
    "--json",
  ]);
  assert.equal(approved.status, 0, approved.stderr || approved.stdout);
  assert.equal(approved.json?.status, "approved");
  assert.equal(approved.json?.startAllowed, true);
  assert.match(approved.json?.boundary?.id ?? "", /^tb-[0-9a-f]{12}$/);

  const started = runCli(["start", "--record", approvedFile, "--json"]);
  assert.equal(started.status, 0, started.stderr || started.stdout);
  assert.equal(started.json?.startAllowed, true);

  // 缺 paid → refused，exit 1，输出可读缺项；start 读该记录仍拒绝
  const noPaid = cloneProposal();
  delete noPaid.paid;
  const noPaidFile = path.join(dir, "no-paid.json");
  writeFileSync(noPaidFile, JSON.stringify(noPaid));
  const refusedFile = path.join(dir, "refused.json");
  const refused = runCli(["review", "--input", noPaidFile, "--now", NOW, "--out", refusedFile, "--json"]);
  assert.equal(refused.status, 1);
  assert.equal(refused.json?.status, "refused");
  assert.equal(refused.json?.code, "TRIAL_BOUNDARY_INCOMPLETE");
  assert.ok(refused.json?.missing?.includes("paid"));
  const startRefused = runCli(["start", "--record", refusedFile, "--json"]);
  assert.equal(startRefused.status, 1);
  assert.equal(startRefused.json?.startAllowed, false);

  // 追加范围、未重立三件套 → rejected，exit 1
  const expandFile = path.join(dir, "expand.json");
  writeFileSync(expandFile, JSON.stringify({ additions: ["先做整个系统我看看"] }));
  const rejected = runCli(["expand", "--boundary", approvedFile, "--input", expandFile, "--json"]);
  assert.equal(rejected.status, 1);
  assert.equal(rejected.json?.status, "rejected");
  assert.equal(rejected.json?.code, "SCOPE_EXPANSION_REQUIRES_NEW_BOUNDARY");
  assert.equal(rejected.json?.continueAllowed, false);

  // 重立完整三件套并拍板 → approved，exit 0，新边界可 start
  const next = cloneProposal();
  next.deliverables = [...next.deliverables, { id: "d3", title: "整个系统原型" }];
  next.seekerApproval = { approved: true, at: "2026-12-28T06:00:00.000Z" };
  const reestablishFile = path.join(dir, "reestablish.json");
  writeFileSync(
    reestablishFile,
    JSON.stringify({ additions: ["先做整个系统原型"], reestablished: next }),
  );
  const reapprovedFile = path.join(dir, "reapproved.json");
  const reapproved = runCli([
    "expand",
    "--boundary",
    approvedFile,
    "--input",
    reestablishFile,
    "--now",
    NOW,
    "--out",
    reapprovedFile,
    "--json",
  ]);
  assert.equal(reapproved.status, 0, reapproved.stderr || reapproved.stdout);
  assert.equal(reapproved.json?.status, "approved");
  assert.equal(reapproved.json?.reapproved, true);
  assert.equal(reapproved.json?.approval?.revision, 2);
  assert.equal(reapproved.json?.approval?.supersedes, approved.json.boundary.id);
  assert.notEqual(reapproved.json?.boundary?.id, approved.json.boundary.id);

  const startNew = runCli(["start", "--record", reapprovedFile, "--json"]);
  assert.equal(startNew.status, 0, startNew.stderr || startNew.stdout);
  assert.equal(startNew.json?.startAllowed, true);
  assert.equal(startNew.json?.boundary?.id, reapproved.json.boundary.id);

  // 旧批准记录文件未被篡改（旧边界仍是 2 件交付物）
  const oldAgain = JSON.parse(readFileSync(approvedFile, "utf8"));
  assert.equal(oldAgain.boundary.id, approved.json.boundary.id);
  assert.equal(oldAgain.boundary.deliverables.length, 2);
});