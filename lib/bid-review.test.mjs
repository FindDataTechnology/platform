// lib/bid-review.test.mjs —— career us-h-recruiter-decide-bid 验收
//
// acc-h-bid-1：候选方提交竞价（含试作结果）→ 招聘方审批 → 卡片展示 承诺 id + 判据版本 +
//              可复跑证据 + 在险额与期限；以三形（接受/拒绝/需补充）作答；口头「行吧」不算数。
// acc-h-bid-2：候选方引用历史履约记录 → 招聘方审阅 → 过期裁决标陈旧且不可作为接受依据。
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  CARD_SCHEMA,
  DECISION_FORMS,
  DECISION_LABELS,
  STORE_SCHEMA,
  BidReviewError,
  buildReviewCard,
  emptyDecisionStore,
  normalizeDecisionForm,
  readDecisionView,
  recordBidDecision,
} from "./bid-review.js";
import {
  emptyLedger,
  registerCommitment,
  registerCriterion,
  registerVerdict,
} from "./commitment-ledger.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "scripts", "bid-review.mjs");
const NOW = "2026-12-28T06:00:00.000Z";
const COMMITMENT_ID = "cm-bid-20261228";

function tmpDir(t, prefix = "bid-review-") {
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

function baseLedger() {
  return registerCommitment(
    emptyLedger(),
    {
      id: COMMITMENT_ID,
      deliver: ["交付一份可复跑审计报告", "复跑命令 exit 0"],
      refuse: ["不代签承诺", "不修改判据"],
      criteria: [
        {
          criterion: "report-landed",
          version: 1,
          kind: "report-landed",
          statement: "审计报告落盘且可读",
          counterCase: "只有口头结论没有报告",
        },
        {
          criterion: "tests-pass",
          version: 1,
          kind: "tests-pass",
          statement: "复跑命令 exit 0",
          counterCase: "命令缺失或复跑失败",
        },
      ],
      deadline: "2027-01-31T00:00:00.000Z",
      atRisk: 200,
    },
    { now: "2026-12-20T00:00:00.000Z" },
  ).ledger;
}

function baseBid(overrides = {}) {
  return {
    id: "bid-wang-001",
    commitmentId: COMMITMENT_ID,
    bidder: "candidate-wang",
    criteriaVersion: "v1",
    criterionVersions: { "report-landed": 1, "tests-pass": 1 },
    amount: 28000,
    currency: "CNY",
    note: "两周内交付并接受第三方复跑",
    submittedAt: "2026-12-27T10:00:00.000Z",
    evidence: [
      {
        criterion: "tests-pass",
        command: "node --test scripts/audit.test.mjs",
        path: "out/audit.log",
        exitCode: 0,
      },
    ],
    trial: {
      ok: true,
      status: "delivered",
      commitmentId: COMMITMENT_ID,
      criteriaVersion: "v1",
      boundaryId: "tb-aaaa1111bbbb",
      stopPoint: "做到可评审草稿与复跑命令为止，不做部署",
      deliverables: [
        {
          id: "d1",
          title: "审计报告",
          evidence: [{ command: "node scripts/audit.mjs --check", path: "out/report.md", exitCode: 0 }],
        },
        {
          id: "d2",
          title: "复跑脚本",
          evidence: [{ command: "node --test scripts/audit.test.mjs", path: "scripts/audit.mjs", exitCode: 0 }],
        },
      ],
      producedAt: "2026-12-27T09:00:00.000Z",
    },
    ...overrides,
  };
}

function staleVerdictLedger({ expiresAt = "2026-12-25T00:00:00.000Z" } = {}) {
  const ledger = baseLedger();
  const registered = registerVerdict(
    ledger,
    {
      commitmentId: COMMITMENT_ID,
      state: "pass",
      verdictBy: "arbiter-li",
      criterionVersions: { "report-landed": 1, "tests-pass": 1 },
      evidence: [{ criterion: "tests-pass", ref: "cmd: node --test scripts/audit.test.mjs" }],
      decidedAt: "2026-12-21T00:00:00.000Z",
      expiresAt,
    },
    { now: "2026-12-21T00:00:00.000Z" },
  );
  return { ledger: registered.ledger, verdict: registered.record };
}

test("acc-h-bid-1: 审阅卡展示 承诺 id + 判据版本 + 可复跑证据 + 在险额与期限 + 三形作答", () => {
  const ledger = baseLedger();
  const card = buildReviewCard({ bid: baseBid(), ledger }, { now: NOW });

  assert.equal(card.schema, CARD_SCHEMA);
  assert.match(card.id, /^brc-[0-9a-f]{12}$/);
  assert.equal(card.commitmentId, COMMITMENT_ID);
  assert.deepEqual(card.criteriaVersion, { "report-landed": 1, "tests-pass": 1 });
  assert.deepEqual(card.criterionVersions, { "report-landed": 1, "tests-pass": 1 });
  assert.match(card.criteriaVersionLabel, /report-landed@v1/);
  assert.match(card.criteriaVersionLabel, /tests-pass@v1/);
  assert.equal(card.atRisk, 200);
  assert.equal(card.deadline, "2027-01-31T00:00:00.000Z");
  assert.equal(card.candidate, "candidate-wang");
  assert.equal(card.bid.amount, 28000);
  assert.equal(card.bid.currency, "CNY");

  // 试作结果 + 可复跑证据（命令/路径）
  assert.equal(card.trial.present, true);
  assert.equal(card.trial.delivered, true);
  assert.equal(card.trial.status, "delivered");
  assert.deepEqual(
    card.trial.deliverables.map((d) => d.id),
    ["d1", "d2"],
  );
  assert.equal(card.trial.boundaryId, "tb-aaaa1111bbbb");
  assert.equal(card.trial.stopPoint, "做到可评审草稿与复跑命令为止，不做部署");
  assert.equal(card.evidence.length, 3);
  assert.equal(card.usableEvidenceCount, 3);
  for (const ev of card.evidence) {
    assert.ok(ev.command || ev.path, `证据条目应带可复跑命令/路径：${JSON.stringify(ev)}`);
    assert.equal(ev.reproducible, true);
    assert.equal(ev.usableForAcceptance, true);
    assert.equal(ev.standing, "current");
  }
  assert.ok(card.evidence.some((e) => e.source === "trial" && e.deliverable === "d1"));
  assert.ok(card.evidence.some((e) => e.source === "bid" && e.criterion === "tests-pass"));

  // 三形作答
  assert.deepEqual(card.answers, [...DECISION_FORMS]);
  assert.deepEqual(card.answers, ["accept", "reject", "need_more_info"]);
  assert.deepEqual(card.answerLabels, DECISION_LABELS);
  assert.equal(card.answerLabels.accept, "接受");
  assert.equal(card.answerLabels.reject, "拒绝");
  assert.equal(card.answerLabels.need_more_info, "需补充");

  assert.deepEqual(card.staleCitations, []);
  assert.deepEqual(card.blockers, []);
  assert.equal(card.canAccept, true);

  // 可复跑：同输入同 now → 同卡片 id；同 now 重复生成逐字段一致
  const again = buildReviewCard({ bid: baseBid(), ledger }, { now: NOW });
  assert.equal(again.id, card.id);
  assert.deepEqual(again, card);
  const later = buildReviewCard({ bid: baseBid(), ledger }, { now: "2026-12-29T00:00:00.000Z" });
  assert.equal(later.id, card.id, "卡片内容未变时 id 应可复跑");
});

test("acc-h-bid-1: 结构化三形拍板留痕；口头「行吧」不算数；同内容幂等", () => {
  const ledger = baseLedger();
  const card = buildReviewCard({ bid: baseBid(), ledger }, { now: NOW });

  // 三形归一
  assert.equal(normalizeDecisionForm("accept"), "accept");
  assert.equal(normalizeDecisionForm("接受"), "accept");
  assert.equal(normalizeDecisionForm("reject"), "reject");
  assert.equal(normalizeDecisionForm("拒绝"), "reject");
  assert.equal(normalizeDecisionForm("need_more_info"), "need_more_info");
  assert.equal(normalizeDecisionForm("need-more-info"), "need_more_info");
  assert.equal(normalizeDecisionForm("需补充"), "need_more_info");
  for (const bad of ["行吧", "ok", "approve", "可以", ""]) {
    assert.throws(
      () => normalizeDecisionForm(bad),
      (err) => err instanceof BidReviewError && err.code === "INVALID_DECISION",
    );
  }

  const first = recordBidDecision(
    emptyDecisionStore(),
    card,
    { decision: "accept", by: "hr-alice", note: "试作与证据齐备，接受" },
    { now: NOW },
  );
  assert.equal(first.added, true);
  assert.equal(first.store.schema, STORE_SCHEMA);
  assert.match(first.record.id, /^bd-[0-9a-f]{12}$/);
  assert.equal(first.record.cardId, card.id);
  assert.equal(first.record.commitmentId, COMMITMENT_ID);
  assert.equal(first.record.decision, "accept");
  assert.equal(first.record.answerLabel, "接受");
  assert.equal(first.record.by, "hr-alice");
  assert.equal(first.record.note, "试作与证据齐备，接受");
  assert.equal(first.record.decidedAt, NOW);
  assert.deepEqual(first.record.criteriaVersion, { "report-landed": 1, "tests-pass": 1 });
  assert.equal(first.record.atRisk, 200);
  assert.equal(first.record.deadline, "2027-01-31T00:00:00.000Z");
  assert.equal(first.record.evidence.length, 3);
  assert.deepEqual(first.record.staleCitations, []);

  // 同内容重复提交 → 幂等返回原记录（保留原 decidedAt）
  const dup = recordBidDecision(
    first.store,
    card,
    { decision: "accept", by: "hr-alice", note: "试作与证据齐备，接受" },
    { now: "2026-12-29T00:00:00.000Z" },
  );
  assert.equal(dup.added, false);
  assert.equal(dup.record.id, first.record.id);
  assert.equal(dup.record.decidedAt, NOW);
  assert.equal(dup.store.decisions.length, 1);

  // 拒绝 / 需补充都是合法三形，追加留痕不改写既有记录
  const rejected = recordBidDecision(
    first.store,
    card,
    { decision: "reject", by: "hr-bob", note: "竞价超预算" },
    { now: "2026-12-28T07:00:00.000Z" },
  );
  assert.equal(rejected.added, true);
  assert.equal(rejected.record.decision, "reject");
  assert.equal(rejected.record.answerLabel, "拒绝");
  const needMore = recordBidDecision(
    rejected.store,
    card,
    { decision: "需补充", by: "hr-bob", note: "补充第三方复跑记录" },
    { now: "2026-12-28T08:00:00.000Z" },
  );
  assert.equal(needMore.added, true);
  assert.equal(needMore.record.decision, "need_more_info");
  assert.equal(needMore.record.answerLabel, "需补充");
  assert.equal(needMore.store.decisions.length, 3);

  const view = readDecisionView(needMore.store, { commitmentId: COMMITMENT_ID });
  assert.deepEqual(view.counts, { decisions: 3, accept: 1, reject: 1, need_more_info: 1 });
  assert.deepEqual(
    view.decisions.map((d) => d.decision),
    ["accept", "reject", "need_more_info"],
  );

  // 口头「行吧」/自由文本一律拒收，不落账、不改账
  const before = JSON.stringify(needMore.store);
  assert.throws(
    () =>
      recordBidDecision(
        needMore.store,
        card,
        { decision: "行吧", by: "hr-alice" },
        { now: NOW },
      ),
    (err) =>
      err instanceof BidReviewError &&
      err.code === "INVALID_DECISION" &&
      /三形/.test(err.message) &&
      /行吧/.test(err.message),
  );
  assert.throws(
    () => recordBidDecision(needMore.store, card, { decision: "accept" }, { now: NOW }),
    (err) => err instanceof BidReviewError && err.code === "INVALID_FIELD" && /by/.test(err.message),
  );
  assert.equal(JSON.stringify(needMore.store), before);
});

test("acc-h-bid-1: 缺试作/未交付/判据版本不一致/无可复跑证据 → 卡片记阻断项，不能接受", () => {
  const ledger = baseLedger();

  const noTrial = buildReviewCard({ bid: baseBid({ trial: undefined }), ledger }, { now: NOW });
  assert.equal(noTrial.trial.present, false);
  assert.equal(noTrial.canAccept, false);
  assert.ok(noTrial.blockers.some((b) => b.code === "NO_TRIAL_RESULT"));
  assert.throws(
    () => recordBidDecision(emptyDecisionStore(), noTrial, { decision: "accept", by: "hr-alice" }, { now: NOW }),
    (err) => err instanceof BidReviewError && err.code === "ACCEPT_BLOCKED",
  );
  const need = recordBidDecision(
    emptyDecisionStore(),
    noTrial,
    { decision: "need_more_info", by: "hr-alice", note: "补试作结果" },
    { now: NOW },
  );
  assert.equal(need.added, true);

  const refusedTrial = buildReviewCard(
    { bid: baseBid({ trial: { ok: false, status: "refused", code: "BOUNDARY_INCOMPLETE" } }), ledger },
    { now: NOW },
  );
  assert.equal(refusedTrial.trial.delivered, false);
  assert.ok(refusedTrial.blockers.some((b) => b.code === "TRIAL_NOT_DELIVERED"));
  assert.equal(refusedTrial.canAccept, false);

  const mismatch = buildReviewCard(
    { bid: baseBid({ criterionVersions: { "report-landed": 1, "tests-pass": 2 } }), ledger },
    { now: NOW },
  );
  assert.ok(mismatch.blockers.some((b) => b.code === "CRITERIA_VERSION_MISMATCH"));
  assert.equal(mismatch.canAccept, false);

  const selfReportOnly = buildReviewCard(
    {
      bid: baseBid({
        evidence: [{ criterion: "tests-pass", note: "我保证能做好" }],
        trial: {
          ok: true,
          status: "delivered",
          commitmentId: COMMITMENT_ID,
          criteriaVersion: "v1",
          deliverables: [{ id: "d1", title: "口述结果", evidence: [{ note: "自述" }] }],
        },
      }),
      ledger,
    },
    { now: NOW },
  );
  assert.ok(selfReportOnly.blockers.some((b) => b.code === "NO_REPRODUCIBLE_EVIDENCE"));
  assert.equal(selfReportOnly.usableEvidenceCount, 0);
  assert.equal(selfReportOnly.canAccept, false);
});

test("acc-h-bid-2: 引用的过期裁决标陈旧且不可作为接受依据（接受被拒，需补充可落账）", () => {
  const { ledger, verdict } = staleVerdictLedger();
  const bid = baseBid({
    evidence: [
      { criterion: "tests-pass", command: "node --test scripts/audit.test.mjs", path: "out/audit.log", exitCode: 0 },
      { criterion: "report-landed", verdictId: verdict.id },
    ],
    history: [{ verdictId: verdict.id }],
  });
  const card = buildReviewCard({ bid, ledger }, { now: NOW });

  assert.equal(card.history.length, 1);
  const h = card.history[0];
  assert.equal(h.kind, "verdict");
  assert.equal(h.id, verdict.id);
  assert.equal(h.stale, true);
  assert.equal(h.standing, "stale");
  assert.equal(h.requiresReevidence, true);
  assert.equal(h.usableForAcceptance, false);
  assert.ok(h.staleReasons.some((r) => r.startsWith("expired(")), `应标到期原因：${JSON.stringify(h.staleReasons)}`);

  const ev = card.evidence.find((e) => e.verdictId === verdict.id);
  assert.ok(ev, "裁决证据条目应保留在卡片上");
  assert.equal(ev.stale, true);
  assert.equal(ev.standing, "stale");
  assert.equal(ev.usableForAcceptance, false);
  assert.equal(ev.requiresReevidence, true);
  assert.equal(card.usableEvidenceCount, 3, "陈旧裁决证据不计入可复跑证据（仅 1 条竞价命令/路径 + 2 条试作证据可用）");

  assert.equal(card.staleCitations.length, 2);
  assert.ok(card.staleCitations.some((s) => s.source === "history" && s.kind === "verdict" && s.id === verdict.id));
  assert.ok(card.staleCitations.some((s) => s.source === "evidence" && s.kind === "verdict" && s.id === verdict.id));
  assert.equal(card.canAccept, false);
  assert.ok(card.blockers.some((b) => b.code === "STALE_HISTORY_CITED"));
  assert.ok(card.blockers.some((b) => b.code === "STALE_EVIDENCE_CITED"));

  // 接受被拒：退出错误 STALE_ACCEPTANCE_BLOCKED，且不落账
  assert.throws(
    () => recordBidDecision(emptyDecisionStore(), card, { decision: "accept", by: "hr-alice" }, { now: NOW }),
    (err) =>
      err instanceof BidReviewError &&
      err.code === "STALE_ACCEPTANCE_BLOCKED" &&
      Array.isArray(err.staleCitations) &&
      err.staleCitations.length === 2 &&
      /过期裁决不可作为接受依据/.test(err.message),
  );

  // 需补充可作答并留痕（陈旧引用随记录保留）
  const res = recordBidDecision(
    emptyDecisionStore(),
    card,
    { decision: "need_more_info", by: "hr-alice", note: "请重新举证：旧裁决已过期" },
    { now: NOW },
  );
  assert.equal(res.added, true);
  assert.equal(res.record.decision, "need_more_info");
  assert.equal(res.record.staleCitations.length, 2);
});

test("acc-h-bid-2: 判据升版让引用裁决变陈旧（criterion_bumped），同样不可接受", () => {
  const ledger = baseLedger();
  const v = registerVerdict(
    ledger,
    {
      commitmentId: COMMITMENT_ID,
      state: "pass",
      verdictBy: "arbiter-li",
      criterionVersions: { "report-landed": 1, "tests-pass": 1 },
      evidence: [{ criterion: "tests-pass", ref: "cmd: node --test scripts/audit.test.mjs" }],
      decidedAt: "2026-12-21T00:00:00.000Z",
      expiresAt: "2027-01-31T00:00:00.000Z",
    },
    { now: "2026-12-21T00:00:00.000Z" },
  );
  // 判据升版（新陈述 → report-landed v2）：账本里旧裁决未手工标 stale，审阅时必须标陈旧
  const bumped = registerCriterion(
    v.ledger,
    {
      commitmentId: COMMITMENT_ID,
      criterion: "report-landed",
      kind: "report-landed",
      statement: "审计报告落盘且含逐条 counterCase",
      counterCase: "只有结论没有反例清单",
    },
    { now: "2026-12-26T00:00:00.000Z" },
  );
  assert.equal(bumped.record.version, 2);

  const card = buildReviewCard(
    { bid: baseBid({ history: [{ verdictId: v.record.id }] }), ledger: bumped.ledger },
    { now: NOW },
  );
  // 判据已升到 v2：竞价仍钉 report-landed v1 → 版本不一致阻断
  assert.deepEqual(card.criteriaVersion, { "report-landed": 2, "tests-pass": 1 });
  assert.ok(card.blockers.some((b) => b.code === "CRITERIA_VERSION_MISMATCH"));
  const h = card.history[0];
  assert.equal(h.stale, true);
  assert.equal(h.standing, "stale");
  assert.ok(
    h.staleReasons.includes("criterion_bumped(report-landed:1->2)"),
    `应标判据升版原因：${JSON.stringify(h.staleReasons)}`,
  );
  assert.equal(h.usableForAcceptance, false);
  assert.equal(card.canAccept, false);
  assert.throws(
    () => recordBidDecision(emptyDecisionStore(), card, { decision: "accept", by: "hr-alice" }, { now: NOW }),
    (err) => err instanceof BidReviewError && err.code === "STALE_ACCEPTANCE_BLOCKED",
  );
});

test("acc-h-bid-2: 引用的历史履约记录（fr-*）过期也标陈旧并阻断接受", () => {
  const ledger = baseLedger();
  const fulfillments = {
    schema: "trial-produce/v1",
    records: [
      {
        id: "fr-0123456789ab",
        commitmentId: COMMITMENT_ID,
        criteriaVersion: "v1",
        evidence: [{ deliverable: "d1", command: "node scripts/audit.mjs --check", path: "out/report.md" }],
        date: "2026-12-18",
        submittedTo: "招聘方",
        submittedAt: "2026-12-18T08:00:00.000Z",
        expiresAt: "2026-12-24T00:00:00.000Z",
        stale: false,
        staleReasons: [],
      },
    ],
  };
  const card = buildReviewCard(
    { bid: baseBid({ history: ["fr-0123456789ab"] }), ledger, fulfillments },
    { now: NOW },
  );
  const h = card.history[0];
  assert.equal(h.kind, "fulfillment");
  assert.equal(h.id, "fr-0123456789ab");
  assert.equal(h.stale, true);
  assert.equal(h.standing, "stale");
  assert.equal(h.requiresReevidence, true);
  assert.equal(h.usableForAcceptance, false);
  assert.ok(h.staleReasons.includes("expired(2026-12-24T00:00:00.000Z)"));
  assert.equal(card.canAccept, false);
  assert.ok(card.blockers.some((b) => b.code === "STALE_HISTORY_CITED"));
  assert.throws(
    () => recordBidDecision(emptyDecisionStore(), card, { decision: "accept", by: "hr-alice" }, { now: NOW }),
    (err) => err instanceof BidReviewError && err.code === "STALE_ACCEPTANCE_BLOCKED",
  );

  // 同一条记录未过期且未 stale → current，可接受（对照）
  const fresh = buildReviewCard(
    {
      bid: baseBid({ history: ["fr-0123456789ab"] }),
      ledger,
      fulfillments: {
        schema: "trial-produce/v1",
        records: [{ ...fulfillments.records[0], expiresAt: "2027-01-31T00:00:00.000Z" }],
      },
    },
    { now: NOW },
  );
  assert.equal(fresh.history[0].stale, false);
  assert.equal(fresh.history[0].standing, "current");
  assert.equal(fresh.canAccept, true);
});

test("acc-h-bid-2: 引用不存在的裁决/履约记录 → 未知不可用并阻断接受", () => {
  const ledger = baseLedger();
  const card = buildReviewCard(
    { bid: baseBid({ history: [{ verdictId: "v-deadbeef0000" }, "fr-ffffffffffff"] }), ledger },
    { now: NOW },
  );
  assert.equal(card.history.length, 2);
  for (const h of card.history) {
    assert.equal(h.resolved, false);
    assert.equal(h.standing, "unknown");
    assert.equal(h.usableForAcceptance, false);
  }
  assert.ok(card.blockers.some((b) => b.code === "HISTORY_RECORD_NOT_FOUND"));
  assert.equal(card.canAccept, false);
});

test("CLI 端到端：card → decide → read；陈旧引用接受退 1 且不落账", (t) => {
  const dir = tmpDir(t);
  const ledgerFile = path.join(dir, "ledger.json");
  writeFileSync(ledgerFile, JSON.stringify(baseLedger()));
  const bidFile = path.join(dir, "bid.json");
  writeFileSync(bidFile, JSON.stringify(baseBid()));

  // card 输出 + --out 落盘一致
  const cardOut = path.join(dir, "card.json");
  const cardRun = runCli(["card", "--bid", bidFile, "--ledger", ledgerFile, "--now", NOW, "--out", cardOut, "--json"]);
  assert.equal(cardRun.status, 0, cardRun.stderr || cardRun.stdout);
  assert.equal(cardRun.json.schema, CARD_SCHEMA);
  assert.equal(cardRun.json.commitmentId, COMMITMENT_ID);
  assert.equal(cardRun.json.atRisk, 200);
  assert.equal(cardRun.json.deadline, "2027-01-31T00:00:00.000Z");
  assert.deepEqual(cardRun.json.criteriaVersion, { "report-landed": 1, "tests-pass": 1 });
  assert.equal(cardRun.json.canAccept, true);
  assert.deepEqual(cardRun.json.answers, ["accept", "reject", "need_more_info"]);
  assert.deepEqual(JSON.parse(readFileSync(cardOut, "utf8")), cardRun.json);

  // 用落盘卡片拍板 accept → 留痕
  const storeFile = path.join(dir, "decisions.json");
  const acceptRun = runCli([
    "decide",
    "--card",
    cardOut,
    "--decision",
    "accept",
    "--by",
    "hr-alice",
    "--note",
    "证据齐备，接受",
    "--store",
    storeFile,
    "--now",
    NOW,
    "--json",
  ]);
  assert.equal(acceptRun.status, 0, acceptRun.stderr || acceptRun.stdout);
  assert.equal(acceptRun.json.added, true);
  assert.equal(acceptRun.json.record.decision, "accept");
  assert.equal(acceptRun.json.record.cardId, cardRun.json.id);
  assert.ok(existsSync(storeFile));

  // 重复同内容 → 幂等
  const storeText = readFileSync(storeFile, "utf8");
  const dupRun = runCli([
    "decide",
    "--card",
    cardOut,
    "--decision",
    "accept",
    "--by",
    "hr-alice",
    "--note",
    "证据齐备，接受",
    "--store",
    storeFile,
    "--now",
    "2026-12-29T00:00:00.000Z",
    "--json",
  ]);
  assert.equal(dupRun.status, 0);
  assert.equal(dupRun.json.added, false);
  assert.equal(dupRun.json.id, acceptRun.json.id);
  assert.equal(readFileSync(storeFile, "utf8"), storeText);

  // 口头「行吧」→ INVALID_DECISION（退 1），账本不变
  const oralRun = runCli([
    "decide",
    "--card",
    cardOut,
    "--decision",
    "行吧",
    "--by",
    "hr-alice",
    "--store",
    storeFile,
    "--now",
    NOW,
    "--json",
  ]);
  assert.equal(oralRun.status, 1);
  assert.equal(oralRun.error?.code, "INVALID_DECISION");
  assert.match(oralRun.error?.message ?? "", /三形/);
  assert.equal(readFileSync(storeFile, "utf8"), storeText);

  // read 留痕账
  const readRun = runCli(["read", "--store", storeFile, "--commitment", COMMITMENT_ID, "--json"]);
  assert.equal(readRun.status, 0);
  assert.deepEqual(readRun.json.counts, { decisions: 1, accept: 1, reject: 0, need_more_info: 0 });
  assert.equal(readRun.json.decisions[0].by, "hr-alice");

  // 陈旧引用：card 标 stale；accept 退 1 STALE_ACCEPTANCE_BLOCKED 且不落账；need_more_info 可落账
  const stale = staleVerdictLedger();
  const staleLedger = path.join(dir, "stale-ledger.json");
  writeFileSync(staleLedger, JSON.stringify(stale.ledger));
  const staleBid = path.join(dir, "stale-bid.json");
  writeFileSync(
    staleBid,
    JSON.stringify(
      baseBid({
        history: [{ verdictId: stale.verdict.id }],
        evidence: [{ criterion: "report-landed", verdictId: stale.verdict.id }],
      }),
    ),
  );
  const staleCardRun = runCli(["card", "--bid", staleBid, "--ledger", staleLedger, "--now", NOW, "--json"]);
  assert.equal(staleCardRun.status, 0, staleCardRun.stderr || staleCardRun.stdout);
  assert.equal(staleCardRun.json.canAccept, false);
  assert.equal(staleCardRun.json.history[0].standing, "stale");
  assert.equal(staleCardRun.json.history[0].stale, true);
  assert.ok(staleCardRun.json.staleCitations.length >= 1);

  const staleStore = path.join(dir, "stale-decisions.json");
  const blockedRun = runCli([
    "decide",
    "--bid",
    staleBid,
    "--ledger",
    staleLedger,
    "--decision",
    "accept",
    "--by",
    "hr-alice",
    "--store",
    staleStore,
    "--now",
    NOW,
    "--json",
  ]);
  assert.equal(blockedRun.status, 1);
  assert.equal(blockedRun.error?.code, "STALE_ACCEPTANCE_BLOCKED");
  assert.ok((blockedRun.error?.staleCitations ?? []).length >= 1);
  assert.equal(existsSync(staleStore), false, "接受被阻断不得写拍板留痕账");

  const needRun = runCli([
    "decide",
    "--bid",
    staleBid,
    "--ledger",
    staleLedger,
    "--decision",
    "need_more_info",
    "--by",
    "hr-alice",
    "--note",
    "请重新举证",
    "--store",
    staleStore,
    "--now",
    NOW,
    "--json",
  ]);
  assert.equal(needRun.status, 0, needRun.stderr || needRun.stdout);
  assert.equal(needRun.json.record.decision, "need_more_info");
  assert.ok(needRun.json.record.staleCitations.length >= 1);

  // 用法/IO 错误 → 退 2
  const missingRun = runCli(["card", "--bid", path.join(dir, "nope.json"), "--ledger", ledgerFile, "--json"]);
  assert.equal(missingRun.status, 2);
  assert.equal(missingRun.error?.code, "INPUT_IO");
});