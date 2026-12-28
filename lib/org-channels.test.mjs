// lib/org-channels.test.mjs —— career us-h-org-choose-channels 验收
//
// acc-h-org-1：内部岗位制定招聘方案 → 输出通道组合建议（哪些走平台、哪些立承诺），
//              两者数据在全市统一口径下可比（同城同岗同币种同周期同基期）。
// acc-h-org-2：内部团队能力可对外供给 → 走承诺市场立契流程（counterCase/期限/在险额），
//              履约记录计入组织供给履历。
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  PLAN_SCHEMA,
  SUPPLY_SCHEMA,
  OrgChannelsError,
  caliberForOccupation,
  cityCaliberId,
  compareOccupation,
  composeOrgPlan,
  emptySupplyHistory,
  normalizeCityCaliber,
  normalizeCompensation,
  parseSalaryText,
  readSupplyHistory,
  recommendChannel,
  recordSupplyFulfillment,
  registerSupplyContract,
  validateSupplyContractInput,
} from "./org-channels.js";
import { emptyLedger, registerCriterion, scanStale } from "./commitment-ledger.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "scripts", "org-channels.mjs");
const NOW = "2026-12-28T04:00:00.000Z";

function tmpDir(t, prefix = "org-channels-") {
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

const CALIBER = Object.freeze({
  schema: "city-caliber/v1",
  city: "深圳",
  asOf: "2026-12-28",
  currency: "CNY",
  period: "month",
  basis: "gross",
  occupations: {
    后端工程师: { salary: { p50: 26000, p75: 32000 } },
    交付架构师: { salary: { p50: 35000, p75: 42000 } },
  },
});

const SEARCH_ROWS = Object.freeze([
  { jobName: "后端工程师", cityName: "深圳", jobSalary: "20-30K", brandName: "甲公司" },
  { jobName: "后端工程师", cityName: "深圳", jobSalary: "24-30K", brandName: "乙公司" },
  { jobName: "后端工程师", cityName: "上海", jobSalary: "40-50K", brandName: "丙公司" },
  { jobName: "交付架构师", cityName: "深圳", jobSalary: "30-40K", brandName: "甲公司" },
]);

const COMMITMENT_ROWS = Object.freeze([
  {
    id: "cm-obs-1",
    title: "后端工程师",
    city: "深圳",
    compensation: { min: 24000, max: 28000, currency: "CNY", period: "month" },
    verdict: "pass",
  },
  {
    id: "cm-obs-2",
    title: "交付架构师",
    city: "深圳",
    compensation: { min: 34000, max: 38000, currency: "CNY", period: "month" },
    verdict: "pass",
  },
  {
    id: "cm-obs-3",
    title: "交付架构师",
    city: "上海",
    compensation: { min: 50000, max: 60000, currency: "CNY", period: "month" },
    verdict: "pass",
  },
]);

const PLAN = Object.freeze({
  org: "寻数科技",
  city: "深圳",
  asOf: "2026-12-28",
  positions: [
    { id: "pos-backend", title: "后端工程师", nature: "standard", headcount: 2 },
    { id: "pos-architect", title: "交付架构师", nature: "verifiable-delivery", headcount: 1 },
  ],
});

const CONTRACT = Object.freeze({
  orgId: "org-xunshu",
  capability: "commitment-market-audit",
  title: "承诺市场判据审计",
  deliver: ["判据审计报告（含逐条反例与复跑命令）"],
  refuse: ["不代签承诺", "不修改判据"],
  criteria: [
    {
      criterion: "audit-report-landed",
      kind: "report-landed",
      statement: "报告落盘且含逐条 counterCase",
      counterCase: "只有结论没有反例清单",
    },
    {
      criterion: "rerun-passed",
      kind: "tests-pass",
      statement: "复跑命令 exit 0",
      counterCase: "复跑失败或命令缺失",
    },
  ],
  deadline: "2027-01-31T00:00:00Z",
  atRisk: 200,
});

const FULFILL = Object.freeze({
  state: "pass",
  verdictBy: "judge-li",
  evidence: [{ ref: "file:reports/audit.md", sha256: "a".repeat(64) }],
  decidedAt: "2026-12-28T10:00:00.000Z",
});

// ── 薪资/口径归一 ──────────────────────────────────────────────────────────

test("parseSalaryText：平台薪资文本归一到月薪 CNY/gross，14薪折月，未知不估算", () => {
  const plain = parseSalaryText("20-30K");
  assert.equal(plain.ok, true);
  assert.equal(plain.min, 20000);
  assert.equal(plain.max, 30000);
  assert.equal(plain.mid, 25000);
  assert.equal(plain.currency, "CNY");
  assert.equal(plain.period, "month");

  const with14 = parseSalaryText("20-30K·14薪");
  assert.equal(with14.ok, true);
  assert.equal(with14.months, 14);
  assert.equal(with14.min, 23333.33);
  assert.equal(with14.max, 35000);
  assert.equal(with14.mid, 29166.67);

  const wan = parseSalaryText("2-3万/月");
  assert.equal(wan.ok, true);
  assert.equal(wan.min, 20000);
  assert.equal(wan.max, 30000);

  assert.equal(parseSalaryText("面议").ok, false);
  assert.equal(parseSalaryText("面议").reason, "salary_missing");
  assert.equal(parseSalaryText("未标").reason, "salary_missing");
  assert.equal(parseSalaryText("看能力").reason, "salary_unparsed");
  assert.equal(parseSalaryText("").reason, "salary_missing");
});

test("normalizeCompensation：同币种/基期，年度按 /12 折月；异币种/周期拒绝", () => {
  const monthly = normalizeCompensation({ min: 20000, max: 30000, currency: "CNY", period: "month" }, CALIBER);
  assert.equal(monthly.ok, true);
  assert.equal(monthly.mid, 25000);
  const annual = normalizeCompensation({ min: 240000, max: 360000, currency: "CNY", period: "year" }, CALIBER);
  assert.equal(annual.ok, true);
  assert.equal(annual.min, 20000);
  assert.equal(annual.max, 30000);
  assert.equal(normalizeCompensation({ min: 1, max: 2, currency: "USD" }, CALIBER).reason, "currency_mismatch");
  assert.equal(normalizeCompensation({ min: 1, max: 2, period: "week" }, CALIBER).reason, "period_mismatch");
  assert.equal(normalizeCompensation({ min: 1, max: 2, basis: "net" }, CALIBER).reason, "basis_mismatch");
});

test("normalizeCityCaliber：校验口径，只支持 CNY/month/gross，口径 id 内容寻址", () => {
  const caliber = normalizeCityCaliber(CALIBER);
  assert.equal(caliber.city, "深圳");
  assert.equal(caliber.occupations["后端工程师"].salary.p50, 26000);
  assert.match(cityCaliberId(caliber), /^ct-[0-9a-f]{12}$/);
  const a = caliberForOccupation(caliber, "后端工程师");
  const b = caliberForOccupation(caliber, "交付架构师");
  assert.match(a.id, /^cc-[0-9a-f]{12}$/);
  assert.notEqual(a.id, b.id, "不同岗位口径 id 不同");
  assert.equal(a.city, "深圳");
  assert.equal(a.currency, "CNY");
  assert.equal(a.period, "month");
  assert.equal(a.basis, "gross");
  assert.throws(
    () => normalizeCityCaliber({ ...CALIBER, period: "year" }),
    (err) => err instanceof OrgChannelsError && err.code === "CALIBER_UNSUPPORTED",
  );
  assert.throws(
    () => normalizeCityCaliber({ ...CALIBER, currency: "USD" }),
    (err) => err instanceof OrgChannelsError && err.code === "CALIBER_UNSUPPORTED",
  );
  assert.throws(
    () => normalizeCityCaliber({ ...CALIBER, occupations: { 后端工程师: { salary: { p50: -1 } } } }),
    (err) => err instanceof OrgChannelsError && err.code === "CALIBER_INVALID",
  );
});

// ── acc-h-org-1：通道组合建议 + 全市统一口径可比 ───────────────────────────

test("compareOccupation：两通道同城同岗同口径可比，跨城记录排除，不混算", () => {
  const cmp = compareOccupation({
    caliber: CALIBER,
    occupation: "交付架构师",
    platformRecords: SEARCH_ROWS,
    commitmentRecords: COMMITMENT_ROWS,
  });
  assert.equal(cmp.sameCaliber, true);
  assert.equal(cmp.comparable, true);
  assert.equal(cmp.salaryComparable, true);
  assert.equal(cmp.platform.caliberId, cmp.commitment.caliberId);
  assert.equal(cmp.caliberId, cmp.platform.caliberId);
  assert.equal(cmp.caliber.city, "深圳");
  assert.equal(cmp.caliber.currency, "CNY");
  assert.equal(cmp.caliber.period, "month");
  assert.equal(cmp.caliber.basis, "gross");
  assert.equal(cmp.caliber.scope, "city-wide");

  assert.equal(cmp.platform.count, 1);
  assert.equal(cmp.platform.salary.mid, 35000);
  assert.equal(cmp.commitment.count, 1);
  assert.equal(cmp.commitment.salary.mid, 36000);
  assert.deepEqual(cmp.commitment.excluded, [{ reason: "city_mismatch", title: "交付架构师", city: "上海" }]);
  assert.deepEqual(cmp.delta, { salaryMid: 1000, salaryMidPct: 2.86 });
  assert.equal(cmp.platform.vsCityP50Pct, 0);
  assert.equal(cmp.commitment.vsCityP50Pct, 2.86);
  assert.equal(cmp.cityReference.salary.p50, 35000);
  assert.equal(cmp.cityReference.caliberId, cmp.caliberId);

  const backend = compareOccupation({
    caliber: CALIBER,
    occupation: "后端工程师",
    platformRecords: SEARCH_ROWS,
    commitmentRecords: COMMITMENT_ROWS,
  });
  assert.equal(backend.platform.count, 2, "上海岗位不计入深圳口径");
  assert.equal(backend.platform.salary.mid, 26000);
  assert.equal(backend.platform.excluded.length, 1);
  assert.equal(backend.platform.excluded[0].reason, "city_mismatch");
  assert.equal(backend.commitment.count, 1);
  assert.equal(backend.commitment.salary.mid, 26000);
  assert.deepEqual(backend.delta, { salaryMid: 0, salaryMidPct: 0 });
});

test("compareOccupation：币种不匹配排除，缺数据 comparable=false 不造数", () => {
  const cmp = compareOccupation({
    caliber: CALIBER,
    occupation: "后端工程师",
    platformRecords: SEARCH_ROWS,
    commitmentRecords: [
      { title: "后端工程师", city: "深圳", compensation: { min: 1, max: 2, currency: "USD" } },
    ],
  });
  assert.equal(cmp.commitment.count, 0);
  assert.equal(cmp.commitment.salary, null);
  assert.equal(cmp.commitment.excluded[0].reason, "currency_mismatch");
  assert.equal(cmp.comparable, false);
  assert.equal(cmp.salaryComparable, false);
  assert.equal(cmp.delta, null);
});

test("recommendChannel：按岗位性质分配（通用→平台，可验证交付→承诺，显式可覆盖）", () => {
  assert.equal(recommendChannel({ title: "后端工程师", nature: "standard" }).channel, "platform");
  assert.equal(recommendChannel({ title: "批量客服", nature: "volume" }).channel, "platform");
  assert.equal(recommendChannel({ title: "交付架构师", nature: "verifiable-delivery" }).channel, "commitment");
  assert.equal(recommendChannel({ title: "专家", nature: "senior" }).channel, "commitment");
  assert.equal(recommendChannel({ title: "有交付物", deliverables: ["方案"] }).channel, "commitment");
  assert.equal(recommendChannel({ title: "有判据", criteria: [{ criterion: "x" }] }).channel, "commitment");
  assert.equal(recommendChannel({ title: "未声明", nature: "unknown" }).channel, "platform");
  assert.equal(recommendChannel({ title: "后端工程师", nature: "standard", preferredChannel: "commitment" }).channel, "commitment");
  assert.equal(recommendChannel({ title: "专家", nature: "senior", preferredChannel: "platform" }).channel, "platform");
});

test("composeOrgPlan：输出通道组合建议，每个岗位两通道可比且口径 id 一致", () => {
  const report = composeOrgPlan({
    plan: PLAN,
    cityCaliber: CALIBER,
    platformRecords: SEARCH_ROWS,
    commitmentRecords: COMMITMENT_ROWS,
    now: NOW,
  });
  assert.equal(report.schema, PLAN_SCHEMA);
  assert.equal(report.ok, true);
  assert.equal(report.city, "深圳");
  assert.equal(report.generatedAt, NOW);
  assert.equal(report.cityCaliber.city, "深圳");
  assert.equal(report.cityCaliber.scope, "city-wide");
  assert.match(report.cityCaliber.id, /^ct-[0-9a-f]{12}$/);
  assert.deepEqual(report.combinations, {
    platform: ["pos-backend"],
    commitment: ["pos-architect"],
  });
  const byId = Object.fromEntries(report.recommendations.map((r) => [r.positionId, r]));
  assert.equal(byId["pos-backend"].channel, "platform");
  assert.equal(byId["pos-architect"].channel, "commitment");
  assert.equal(byId["pos-backend"].comparable, true);
  assert.equal(byId["pos-architect"].comparable, true);
  assert.ok(byId["pos-backend"].reasons.length > 0);
  for (const [id, cmp] of Object.entries(report.comparisons)) {
    assert.equal(cmp.comparable, true, `${id} 两通道应可比`);
    assert.equal(cmp.sameCaliber, true);
    assert.equal(cmp.platform.caliberId, cmp.commitment.caliberId);
    assert.equal(cmp.platform.caliber.city, cmp.commitment.caliber.city);
    assert.equal(cmp.platform.caliber.currency, "CNY");
    assert.equal(cmp.commitment.caliber.period, "month");
  }
});

test("composeOrgPlan：跨城方案/岗位城市不符 fail-closed，不硬比", () => {
  assert.throws(
    () => composeOrgPlan({ plan: { ...PLAN, city: "上海" }, cityCaliber: CALIBER, now: NOW }),
    (err) => err instanceof OrgChannelsError && err.code === "CITY_CALIBER_MISMATCH",
  );
  assert.throws(
    () =>
      composeOrgPlan({
        plan: { ...PLAN, positions: [{ id: "p1", title: "后端工程师", city: "上海" }] },
        cityCaliber: CALIBER,
        now: NOW,
      }),
    (err) => err instanceof OrgChannelsError && err.code === "POSITION_CITY_MISMATCH",
  );
  assert.throws(
    () =>
      composeOrgPlan({
        plan: { ...PLAN, positions: [{ id: "p1", title: "后端工程师" }, { id: "p1", title: "交付架构师" }] },
        cityCaliber: CALIBER,
        now: NOW,
      }),
    (err) => err instanceof OrgChannelsError && err.code === "PLAN_INVALID",
  );
});

// ── acc-h-org-2：组织供给立契 + 履约计入组织供给履历 ───────────────────────

test("validateSupplyContractInput：立契流程要求正反两面 + 每条判据带 counterCase + 期限/在险额", () => {
  const ok = validateSupplyContractInput(CONTRACT);
  assert.equal(ok.orgId, "org-xunshu");
  assert.equal(ok.capability, "commitment-market-audit");
  assert.equal(ok.commitmentInput.sourceId, "org-supply:org-xunshu:commitment-market-audit");
  assert.equal(ok.commitmentInput.executorKind, "org-internal-team");
  assert.equal(ok.commitmentInput.atRisk, 200);
  assert.equal(ok.commitmentInput.criteria[0].counterCase, "只有结论没有反例清单");

  const noCounterCase = {
    ...CONTRACT,
    criteria: [{ criterion: "x", kind: "check" }],
  };
  assert.throws(
    () => validateSupplyContractInput(noCounterCase),
    (err) => err instanceof OrgChannelsError && err.code === "COUNTERCASE_REQUIRED",
  );
  const { atRisk: _atRisk, ...noAtRisk } = CONTRACT;
  assert.throws(
    () => validateSupplyContractInput(noAtRisk),
    (err) => err instanceof OrgChannelsError && err.code === "INVALID_FIELD",
  );
  const { deadline: _deadline, ...noDeadline } = CONTRACT;
  assert.throws(
    () => validateSupplyContractInput(noDeadline),
    (err) => err instanceof OrgChannelsError && err.code === "INVALID_FIELD",
  );
  const { refuse: _refuse, ...noRefuse } = CONTRACT;
  assert.throws(
    () => validateSupplyContractInput(noRefuse),
    (err) => err instanceof OrgChannelsError && err.code === "INVALID_FIELD",
  );
});

test("registerSupplyContract：登记进承诺登记账（幂等）+ 挂进组织供给履历", () => {
  const history0 = emptySupplyHistory();
  const first = registerSupplyContract(emptyLedger(), history0, CONTRACT, { now: NOW });
  assert.match(first.commitment.id, /^cm-[0-9a-f]{12}$/);
  assert.equal(first.added, true);
  assert.equal(first.supplyAdded, true);
  assert.equal(first.commitment.sourceId, "org-supply:org-xunshu:commitment-market-audit");
  assert.equal(first.commitment.atRisk, 200);
  assert.deepEqual(first.commitment.criteriaVersion, { "audit-report-landed": 1, "rerun-passed": 1 });
  assert.equal(first.ledger.commitments.length, 1);
  assert.equal(first.history.supplies.length, 1);
  assert.equal(first.history.supplies[0].commitmentId, first.commitment.id);
  assert.equal(first.history.supplies[0].orgId, "org-xunshu");
  assert.equal(first.history.supplies[0].capability, "commitment-market-audit");
  assert.match(first.history.supplies[0].id, /^sp-[0-9a-f]{12}$/);

  const again = registerSupplyContract(first.ledger, first.history, CONTRACT, { now: "2026-12-28T05:00:00.000Z" });
  assert.equal(again.commitment.id, first.commitment.id);
  assert.equal(again.added, false);
  assert.equal(again.duplicate, true);
  assert.equal(again.supplyAdded, false);
  assert.equal(again.ledger.commitments.length, 1);
  assert.equal(again.history.supplies.length, 1);
});

test("recordSupplyFulfillment：登记裁决 + 履约记录计入组织供给履历（幂等，读面汇总）", () => {
  const contracted = registerSupplyContract(emptyLedger(), emptySupplyHistory(), CONTRACT, { now: NOW });
  const commitmentId = contracted.commitment.id;
  const first = recordSupplyFulfillment(
    contracted.ledger,
    contracted.history,
    { ...FULFILL, commitmentId },
    { now: NOW },
  );
  assert.match(first.verdict.id, /^v-[0-9a-f]{12}$/);
  assert.equal(first.verdictAdded, true);
  assert.equal(first.fulfillmentAdded, true);
  assert.match(first.fulfillment.id, /^sf-[0-9a-f]{12}$/);
  assert.equal(first.fulfillment.orgId, "org-xunshu");
  assert.equal(first.fulfillment.capability, "commitment-market-audit");
  assert.equal(first.fulfillment.commitmentId, commitmentId);
  assert.equal(first.fulfillment.state, "pass");
  assert.deepEqual(first.fulfillment.criterionVersions, { "audit-report-landed": 1, "rerun-passed": 1 });
  assert.equal(first.fulfillment.date, "2026-12-28");
  assert.equal(first.fulfillment.verdictBy, "judge-li");
  assert.deepEqual(first.fulfillment.evidence, FULFILL.evidence);
  assert.equal(first.ledger.verdicts.length, 1);
  assert.equal(first.history.fulfillments.length, 1);

  const again = recordSupplyFulfillment(first.ledger, first.history, { ...FULFILL, commitmentId }, { now: NOW });
  assert.equal(again.verdict.id, first.verdict.id);
  assert.equal(again.verdictAdded, false);
  assert.equal(again.fulfillmentAdded, false);
  assert.equal(again.ledger.verdicts.length, 1);
  assert.equal(again.history.fulfillments.length, 1);

  const view = readSupplyHistory(first.history, first.ledger, { orgId: "org-xunshu" });
  assert.equal(view.schema, SUPPLY_SCHEMA);
  assert.equal(view.counts.supplies, 1);
  assert.equal(view.counts.fulfillments, 1);
  assert.equal(view.counts.pass, 1);
  assert.equal(view.counts.fail, 0);
  assert.equal(view.counts.stale, 0);
  assert.equal(view.fulfillments[0].standing, "current");
  assert.equal(view.capabilities[0].capability, "commitment-market-audit");
  assert.equal(view.capabilities[0].fulfillmentCount, 1);
  assert.equal(view.capabilities[0].states.pass, 1);

  // 其他组织过滤不到
  const other = readSupplyHistory(first.history, first.ledger, { orgId: "org-other" });
  assert.equal(other.counts.supplies, 0);
  assert.equal(other.counts.fulfillments, 0);
});

test("recordSupplyFulfillment：非组织供给承诺拒绝；pass/fail 空证拒绝；undecidable 缺 missing 拒绝", () => {
  const contracted = registerSupplyContract(emptyLedger(), emptySupplyHistory(), CONTRACT, { now: NOW });
  const commitmentId = contracted.commitment.id;
  assert.throws(
    () => recordSupplyFulfillment(contracted.ledger, contracted.history, { ...FULFILL, commitmentId: "cm-not-supply" }, { now: NOW }),
    (err) => err instanceof OrgChannelsError && err.code === "SUPPLY_NOT_FOUND",
  );
  assert.throws(
    () => recordSupplyFulfillment(contracted.ledger, contracted.history, { ...FULFILL, commitmentId, evidence: [] }, { now: NOW }),
    (err) => err instanceof OrgChannelsError && err.code === "EVIDENCE_REQUIRED",
  );
  assert.throws(
    () =>
      recordSupplyFulfillment(
        contracted.ledger,
        contracted.history,
        { commitmentId, state: "undecidable", verdictBy: "judge-li", evidence: [], decidedAt: "2026-12-28T10:00:00.000Z" },
        { now: NOW },
      ),
    (err) => err.code === "MISSING_REQUIRED",
  );
});

test("readSupplyHistory：判据升版后按 ledger 标 stale，不抹掉原记录", () => {
  const contracted = registerSupplyContract(emptyLedger(), emptySupplyHistory(), CONTRACT, { now: NOW });
  const commitmentId = contracted.commitment.id;
  const fulfilled = recordSupplyFulfillment(
    contracted.ledger,
    contracted.history,
    { ...FULFILL, commitmentId },
    { now: NOW },
  );
  const bumped = registerCriterion(
    fulfilled.ledger,
    { commitmentId, criterion: "audit-report-landed", kind: "report-landed", statement: "升版", counterCase: "新反例" },
    { now: "2026-12-29T00:00:00.000Z" },
  );
  const scanned = scanStale(bumped.ledger, { now: "2026-12-29T00:00:00.000Z" });
  const view = readSupplyHistory(fulfilled.history, scanned.ledger);
  assert.equal(view.counts.stale, 1);
  assert.equal(view.counts.current, 0);
  assert.equal(view.fulfillments[0].standing, "stale");
  assert.ok(view.fulfillments[0].staleReasons.some((r) => r.includes("criterion_bumped")));
});

// ── CLI 端到端 ─────────────────────────────────────────────────────────────

test("CLI：plan 输出通道组合（--json 与 --out 一致），contract→fulfill→history 全链路", (t) => {
  const dir = tmpDir(t);
  const dataDir = path.join(dir, "data");
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(path.join(dataDir, "city-caliber.json"), JSON.stringify(CALIBER));
  writeFileSync(path.join(dataDir, "search.json"), JSON.stringify({ fetched_at: NOW, jobs: SEARCH_ROWS }));
  writeFileSync(path.join(dataDir, "commitments.json"), JSON.stringify({ commitments: COMMITMENT_ROWS }));
  const planFile = path.join(dir, "plan.json");
  writeFileSync(planFile, JSON.stringify(PLAN));
  const outFile = path.join(dir, "plan-report.json");
  const planRun = runCli(["plan", "--input", planFile, "--data-dir", dataDir, "--now", NOW, "--out", outFile, "--json"]);
  assert.equal(planRun.status, 0, planRun.stderr);
  assert.equal(planRun.json.schema, PLAN_SCHEMA);
  const written = JSON.parse(readFileSync(outFile, "utf8"));
  assert.deepEqual(written, planRun.json);
  assert.deepEqual(planRun.json.combinations, { platform: ["pos-backend"], commitment: ["pos-architect"] });
  assert.equal(planRun.json.comparisons["pos-architect"].comparable, true);
  assert.equal(
    planRun.json.comparisons["pos-architect"].platform.caliberId,
    planRun.json.comparisons["pos-architect"].commitment.caliberId,
  );

  const ledger = path.join(dir, "ledger.json");
  const history = path.join(dir, "history.json");
  const contractFile = path.join(dir, "contract.json");
  writeFileSync(contractFile, JSON.stringify(CONTRACT));
  const contractRun = runCli([
    "contract",
    "--input",
    contractFile,
    "--ledger",
    ledger,
    "--history",
    history,
    "--now",
    NOW,
    "--json",
  ]);
  assert.equal(contractRun.status, 0, contractRun.stderr);
  assert.match(contractRun.json.commitmentId, /^cm-[0-9a-f]{12}$/);
  assert.equal(contractRun.json.added, true);
  assert.equal(contractRun.json.supplyAdded, true);
  assert.equal(existsSync(ledger), true);
  assert.equal(existsSync(history), true);
  const ledgerBefore = readFileSync(ledger, "utf8");
  const historyBefore = readFileSync(history, "utf8");

  const contractAgain = runCli([
    "contract",
    "--input",
    contractFile,
    "--ledger",
    ledger,
    "--history",
    history,
    "--now",
    NOW,
    "--json",
  ]);
  assert.equal(contractAgain.json.commitmentId, contractRun.json.commitmentId);
  assert.equal(contractAgain.json.added, false);
  assert.equal(contractAgain.json.supplyAdded, false);
  assert.equal(readFileSync(ledger, "utf8"), ledgerBefore, "重复立契不重写账本");
  assert.equal(readFileSync(history, "utf8"), historyBefore, "重复立契不重写履历");

  const fulfillFile = path.join(dir, "fulfill.json");
  writeFileSync(fulfillFile, JSON.stringify({ ...FULFILL, commitmentId: contractRun.json.commitmentId }));
  const fulfillRun = runCli([
    "fulfill",
    "--input",
    fulfillFile,
    "--ledger",
    ledger,
    "--history",
    history,
    "--now",
    NOW,
    "--json",
  ]);
  assert.equal(fulfillRun.status, 0, fulfillRun.stderr);
  assert.equal(fulfillRun.json.fulfillment.commitmentId, contractRun.json.commitmentId);
  assert.equal(fulfillRun.json.fulfillment.state, "pass");
  assert.equal(fulfillRun.json.fulfillment.orgId, "org-xunshu");
  assert.equal(fulfillRun.json.fulfillment.capability, "commitment-market-audit");
  assert.equal(fulfillRun.json.fulfillment.date, "2026-12-28");

  const historyRun = runCli(["history", "--history", history, "--ledger", ledger, "--org", "org-xunshu", "--json"]);
  assert.equal(historyRun.status, 0, historyRun.stderr);
  assert.equal(historyRun.json.counts.supplies, 1);
  assert.equal(historyRun.json.counts.fulfillments, 1);
  assert.equal(historyRun.json.counts.pass, 1);
  assert.equal(historyRun.json.fulfillments[0].standing, "current");

  // 立契缺 counterCase：拒绝且不写账本/履历
  const badContract = path.join(dir, "bad-contract.json");
  writeFileSync(
    badContract,
    JSON.stringify({ ...CONTRACT, criteria: [{ criterion: "no-counter-case", kind: "check" }] }),
  );
  const badRun = runCli([
    "contract",
    "--input",
    badContract,
    "--ledger",
    path.join(dir, "bad-ledger.json"),
    "--history",
    path.join(dir, "bad-history.json"),
    "--json",
  ]);
  assert.equal(badRun.status, 1);
  assert.equal(badRun.error.code, "COUNTERCASE_REQUIRED");
  assert.equal(existsSync(path.join(dir, "bad-ledger.json")), false);
  assert.equal(existsSync(path.join(dir, "bad-history.json")), false);
});