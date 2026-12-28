#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// team-builder 故事场景判据：us-tb-self-iteration-usage（团队按实际使用情况定期自迭代：只出建议单，人批后生效）。
//
// 验收（product-blueprints/team-builder.yaml）：
//   A1 团队运行了 N 轮且台账可读；迭代周期到点 → 产出一份带证据（轮次 / 指标 / 证据引用）的
//      优化建议单进拍板队列；未批准前团队配置零变化（配置 diff 为空）。
//   A2 建议被批准并落地；下一周期复验 → 报告「改善 / 未见改善 / 证据不足」三态之一；
//      证据不足时不得宣称已改善。
//   A3 使用数据不足或台账缺失；迭代周期到点 → 如实报「证据不足，不提案」，不凑建议单。
//
// 用法：node scripts/test-team-usage-iteration-stories.mjs --story us-tb-self-iteration-usage --scenario A1
//      node scripts/test-team-usage-iteration-stories.mjs --story us-tb-self-iteration-usage --scenario A2
//      node scripts/test-team-usage-iteration-stories.mjs --story us-tb-self-iteration-usage --scenario A3
//      node scripts/test-team-usage-iteration-stories.mjs --all

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : null;
};
const story = arg("story");
const scenario = arg("scenario");
const all = process.argv.includes("--all");

if (!all && (!story || !scenario)) {
  console.error("usage: node scripts/test-team-usage-iteration-stories.mjs --story <id> --scenario <id> | --all");
  process.exit(0);
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "team-usage-iteration-stories-"));
// 独立探针（非 node --test）：显式声明 SQLite 测试夹具模式（platform-pg-url.js 的独立测试通道）。
process.env.PLATFORM_ALLOW_SQLITE_TESTS = "1";
process.env.CRON_STORAGE_PATH = tmpRoot;
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.PLATFORM_DATA_DIR = tmpRoot;
process.env.DSH_HOME = path.join(tmpRoot, "dsh");
fs.mkdirSync(process.env.DSH_HOME, { recursive: true });

const express = (await import("express")).default;
const cron = await import("../cron.js");
const chatHistory = await import("../chat-history.js");
const dbModule = await import("../db.js");
const engine = await import("../task-engine.js");
const { createFleetDatabase, setFleetDatabase } = await import("../server/routes/fleets-db.js");
const { createFleetRoutes } = await import("../server/routes/fleets.js");
const {
  attachUsageIterationSweep,
  isoWeekKey,
  readUsageLedger,
} = await import("../server/team-usage-iteration.js");
const {
  INSUFFICIENT_EVIDENCE_REPORT,
  INSUFFICIENT_EVIDENCE_VERIFY,
  configDiffForMembers,
} = await import("../lib/team-usage-iteration.js");

await dbModule.initDb();
await chatHistory.initChatHistory();
fs.writeFileSync(path.join(tmpRoot, "jobs.json"), "[]");
await engine.initTaskEngine({
  broadcast: () => {},
  runTurn: async () => ({ ok: true }),
  isBusy: () => false,
});

const OWNER_EMAIL = "owner@example.com";
const DAY = 86_400_000;

function newDb(label) {
  const dir = fs.mkdtempSync(path.join(tmpRoot, label));
  const db = createFleetDatabase({ file: path.join(dir, "fleets.db") });
  return { db, dir };
}

function seedFleet(db, { fleetId, memberId = "m1" }) {
  db.createFleet({ id: fleetId, name: "使用自迭代团队", ownerEmail: OWNER_EMAIL });
  db.createMember({
    id: memberId,
    fleetId,
    title: "运营岗",
    targetKind: "persona",
    targetId: "persona-ops",
    kpiSlots: [],
    memory: { guidance: "旧章程" },
    rbac: { version: 1, permissions: [{ action: "read", resource: "tool:memory_query" }] },
  });
  return { fleetId, memberId };
}

function addTurn(db, { fleetId, memberId, index, status, at, costUsd = 0.1 }) {
  return db.appendTurnEvent({
    fleetId,
    memberId,
    source: "test",
    status,
    startedAt: at,
    endedAt: at + 1000,
    turnId: `turn-${fleetId}-${index}`,
    usage: { input: 100, output: 50 },
    pricing: { inputUsd: costUsd, outputUsd: 0, cacheWriteUsd: 0, cacheReadUsd: 0, pricingAt: at },
    metering: { provider: "test-provider", carrier: "local", model: "test-model" },
  });
}

function addTrace(db, { fleetId, memberId, index, at, toolCalls = 1, verdict = "ok" }) {
  return db.appendInteractionTrace({
    fleetId,
    turnId: `trace-turn-${fleetId}-${index}`,
    record: {
      session: `sess-${fleetId}`,
      member: memberId,
      tool_calls: Array.from({ length: toolCalls }, (_, i) => ({
        id: `${fleetId}-call-${index}-${i}`,
        name: "memory_query",
        args: {},
        at: new Date(at).toISOString(),
      })),
      results: [],
      verdict,
      timestamps: {
        startedAtMs: at,
        endedAtMs: at + 1000,
        createdAtMs: at + 1000,
      },
      source: "cron",
    },
  });
}

function addResolvedDecision(db, { fleetId, memberId, id, state, at }) {
  db.appendDecision({
    id,
    fleetId,
    memberId,
    question: `拍板 ${id}`,
    options: [
      { value: "approve", label: "采纳" },
      { value: "reject", label: "驳回" },
    ],
    submittedAt: at,
  });
  db.transitionDecision(id, "open", {
    state,
    resolution: {
      kind: state === "rejected" ? "reject" : "approve",
      choice: state === "rejected" ? null : "approve",
      by: OWNER_EMAIL,
      at: at + 10,
    },
    resolvedAt: at + 10,
    resolvedBy: "owner",
  });
}

async function startHarness(db) {
  setFleetDatabase(db);
  const app = express();
  app.use(express.json());
  createFleetRoutes(app, {
    authEnabled: false,
    cellUserEmail: OWNER_EMAIL,
    fleetTargetResolver: (m) => ({ alive: true, label: m?.targetId ?? "persona" }),
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, body) => {
    const res = await fetch(`${base}${p}`, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* non-JSON body */
    }
    return { status: res.status, text, json };
  };
  return { server, call };
}

async function selfIterationAcc1() {
  const { db, dir } = newDb("a1-");
  let server = null;
  try {
    const { fleetId, memberId } = seedFleet(db, { fleetId: "fleet-self-iter-a1" });
    const base = Date.now();
    // 窗口内真实台账：4 轮（1 成功 / 3 失败，均有计价），2 条带工具调用的轨迹，
    // 2 条已裁决拍板（1 采纳 / 1 驳回）。
    addTurn(db, { fleetId, memberId, index: 0, status: "ok", at: base - 2 * DAY, costUsd: 0.1 });
    addTurn(db, { fleetId, memberId, index: 1, status: "failed", at: base - 2 * DAY + 1000, costUsd: 0.1 });
    addTurn(db, { fleetId, memberId, index: 2, status: "failed", at: base - DAY, costUsd: 0.1 });
    addTurn(db, { fleetId, memberId, index: 3, status: "failed", at: base - DAY + 1000, costUsd: 0.1 });
    addTrace(db, { fleetId, memberId, index: 0, at: base - 2 * DAY, toolCalls: 2 });
    addTrace(db, { fleetId, memberId, index: 1, at: base - DAY, toolCalls: 1, verdict: "failed" });
    addResolvedDecision(db, { fleetId, memberId, id: `${fleetId}-dec-ok`, state: "approved", at: base - 2 * DAY });
    addResolvedDecision(db, { fleetId, memberId, id: `${fleetId}-dec-no`, state: "rejected", at: base - DAY });

    const memberBefore = db.getMember(memberId);

    // 迭代周期到点：按 ISO 周节流的周期扫描（真实 attachUsageIterationSweep）触发本周期。
    const sweep = attachUsageIterationSweep({ fleetsDb: db, intervalMs: 60_000, now: () => base });
    clearInterval(sweep.timer);
    assert.equal(sweep.first.length, 1, `A1: 周期到点应跑 1 个团队，得 ${sweep.first.length}`);
    const out = sweep.first[0];
    assert.equal(out.status, "proposed", `A1: 应产出建议单，得 ${out.status} / ${out.message}`);
    assert.equal(out.proposed, true, "A1: proposed 应为 true");
    assert.deepEqual(out.configDiff, [], "A1: 队列化建议单时配置 diff 必须为空");
    assert.equal(out.iteration.cycleKey, isoWeekKey(new Date(base)), "A1: 周期记录应带 ISO 周键");

    // 带证据（轮次 / 指标 / 证据引用）。
    const ev = out.evidence;
    assert.equal(ev.schema, "team-usage-iteration/v1", `A1: 证据 schema 应为 team-usage-iteration/v1，得 ${ev.schema}`);
    assert.equal(ev.rounds, 4, `A1: 证据轮次应为 4，得 ${ev.rounds}`);
    assert.equal(ev.metrics.ok, 1, `A1: 成功轮次应为 1，得 ${ev.metrics.ok}`);
    assert.equal(ev.metrics.failed, 3, `A1: 失败轮次应为 3，得 ${ev.metrics.failed}`);
    assert.equal(ev.metrics.failRate, 0.75, `A1: 失败率应为 0.75，得 ${ev.metrics.failRate}`);
    assert.equal(ev.metrics.toolCalls, 3, `A1: 工具调用应为 3，得 ${ev.metrics.toolCalls}`);
    assert.equal(ev.metrics.adopted, 1, `A1: 采纳数应为 1，得 ${ev.metrics.adopted}`);
    assert.equal(ev.metrics.rejected, 1, `A1: 驳回数应为 1，得 ${ev.metrics.rejected}`);
    assert.ok(Math.abs(ev.metrics.costUsd - 0.4) < 1e-6, `A1: 成本应约 0.4，得 ${ev.metrics.costUsd}`);
    assert.equal(ev.evidenceRefs.turns.length, 4, `A1: 轮次证据引用应为 4，得 ${ev.evidenceRefs.turns.length}`);
    assert.equal(ev.evidenceRefs.traces.length, 2, `A1: 轨迹证据引用应为 2，得 ${ev.evidenceRefs.traces.length}`);
    assert.equal(ev.evidenceRefs.decisions.length, 2, `A1: 拍板证据引用应为 2，得 ${ev.evidenceRefs.decisions.length}`);
    assert.ok(ev.evidenceRefs.turns.every((ref) => typeof ref === "string" && ref.length > 0), "A1: 证据引用应为非空 id");
    assert.equal(out.proposal.kind, "memory", `A1: 本样本应产出 memory 建议，得 ${out.proposal.kind}`);
    assert.equal(out.proposal.memberId, memberId, `A1: 建议应指向成员 ${memberId}`);
    assert.equal(out.proposal.changes.field, "memory", "A1: 建议单只描述 memory 字段改动");

    // 真实 HTTP 拍板队列 + 周期记录可读。
    const started = await startHarness(db);
    server = started.server;
    const { call } = started;
    const queue = await call("GET", `/api/fleets/${fleetId}/decisions`);
    assert.equal(queue.status, 200, `A1: GET decisions 状态 ${queue.status}: ${queue.text}`);
    const item = queue.json.decisions.find((d) => d.id === out.decision.id);
    assert.ok(item, "A1: 建议单应进入拍板队列（GET /decisions 可见）");
    assert.equal(item.itemType, "usage-iteration", `A1: 拍板项类型应为 usage-iteration，得 ${item.itemType}`);
    assert.equal(item.route, "owner", `A1: 拍板项应路由给 owner，得 ${item.route}`);
    assert.equal(item.state, "open", `A1: 拍板项应处于 open，得 ${item.state}`);
    assert.equal(item.detail.evidence.rounds, 4, "A1: 拍板项携带轮次证据");
    assert.equal(item.detail.evidence.metrics.failed, 3, "A1: 拍板项携带失败指标");
    assert.equal(item.detail.evidence.metrics.toolCalls, 3, "A1: 拍板项携带工具调用指标");
    assert.equal(item.detail.evidence.evidenceRefs.turns.length, 4, "A1: 拍板项携带轮次证据引用");
    assert.equal(item.detail.evidence.evidenceRefs.decisions.length, 2, "A1: 拍板项携带拍板证据引用");
    assert.equal(item.detail.changes.field, "memory", "A1: 拍板项携带待批改动（批准前不生效）");

    const list = await call("GET", `/api/fleets/${fleetId}/usage-iterations`);
    assert.equal(list.status, 200, `A1: GET usage-iterations 状态 ${list.status}: ${list.text}`);
    assert.equal(list.json.schema, "team-usage-iteration/v1", "A1: 周期列表 schema 正确");
    assert.equal(list.json.iterations.length, 1, `A1: 应记录 1 个周期，得 ${list.json.iterations.length}`);
    assert.equal(list.json.iterations[0].state, "proposed", `A1: 周期状态应为 proposed，得 ${list.json.iterations[0].state}`);
    assert.equal(list.json.iterations[0].evidence.rounds, 4, "A1: 周期记录携带轮次证据");

    // 未批准前团队配置零变化（配置 diff 为空）。
    const memberAfter = db.getMember(memberId);
    const diff = configDiffForMembers([memberBefore], [memberAfter]);
    assert.deepEqual(diff, [], `A1: 未批准前配置 diff 必须为空，得 ${JSON.stringify(diff)}`);
    assert.deepEqual(memberAfter.memory, { guidance: "旧章程" }, "A1: 未批准前成员 memory 不得变化");
    assert.deepEqual(
      memberAfter.rbac.permissions,
      [{ action: "read", resource: "tool:memory_query" }],
      "A1: 未批准前成员 rbac 不得变化",
    );

    return `周期到点产出带证据建议单（轮次 4 / 失败 3 / 失败率 0.75 / 工具调用 3 / 采纳 1 / 驳回 1 / 成本 0.4；证据引用 4 轮+2 轨迹+2 拍板）进 owner 拍板队列；未批准前配置 diff 为空`;
  } finally {
    if (server) await new Promise((r) => server.close(r));
    try {
      db.close();
    } catch {
      /* already closed */
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function selfIterationAcc2() {
  const { db, dir } = newDb("a2-");
  let server = null;
  try {
    const started = await startHarness(db);
    server = started.server;
    const { call } = started;

    const runCase = async ({ fleetId, label, expectedVerdict, expectedLabel, claimImproved, postStatuses, check }) => {
      const memberId = `${fleetId}-member`;
      seedFleet(db, { fleetId, memberId });
      const base = Date.now();
      // 基线窗口：4 轮（1 成功 / 3 失败 → failRate 0.75）。
      for (let i = 0; i < 4; i += 1) {
        addTurn(db, {
          fleetId,
          memberId,
          index: i,
          status: i === 0 ? "ok" : "failed",
          at: base - 2 * DAY + i * 1000,
        });
      }

      const run = await call("POST", `/api/fleets/${fleetId}/usage-iterations/run`, { now: base });
      assert.equal(run.status, 200, `${label}: 周期 run 状态 ${run.status}: ${run.text}`);
      assert.equal(run.json.status, "proposed", `${label}: 基线周期应产出建议单，得 ${run.json.status}`);
      const decisionId = run.json.decision.id;
      const iterationId = run.json.iteration.id;

      // 批准并落地：拍板批准是唯一改配置的路径。
      const approve = await call("POST", `/api/fleets/${fleetId}/decisions/${decisionId}/approve`, {
        choice: "approve",
      });
      assert.equal(approve.status, 200, `${label}: 批准状态 ${approve.status}: ${approve.text}`);
      assert.equal(approve.json.decision.state, "approved", `${label}: 拍板项应 approved`);
      assert.equal(approve.json.usageIteration.ok, true, `${label}: 批准回调应成功`);
      assert.equal(approve.json.usageIteration.alreadyApplied, false, `${label}: 首次批准应真实落地`);
      assert.equal(approve.json.usageIteration.configDiff.length, 1, `${label}: 落地应有 1 项配置 diff`);
      assert.equal(approve.json.usageIteration.configDiff[0].field, "memory", `${label}: 落地字段应为 memory`);
      const appliedAt = approve.json.usageIteration.iteration.appliedAt;
      assert.ok(Number.isFinite(appliedAt), `${label}: 落地记录应带 appliedAt`);
      assert.match(
        db.getMember(memberId).memory.guidance,
        /近 4 轮中失败 3 轮/,
        `${label}: 批准后成员 memory 应写入优化指引`,
      );

      // 下一周期：投后窗口数据（从 appliedAt 起算）。
      postStatuses.forEach((status, i) => {
        addTurn(db, {
          fleetId,
          memberId,
          index: 100 + i,
          status,
          at: appliedAt + 1000 + i * 10,
        });
      });
      const next = await call("POST", `/api/fleets/${fleetId}/usage-iterations/run`, {
        now: appliedAt + 60_000,
      });
      assert.equal(next.status, 200, `${label}: 下一周期 run 状态 ${next.status}: ${next.text}`);
      const verifications = next.json.verifications ?? [];
      assert.equal(verifications.length, 1, `${label}: 下一周期应复验 1 条已落地建议，得 ${verifications.length}`);
      const v = verifications[0];
      assert.equal(v.iterationId, iterationId, `${label}: 复验应指向已落地建议`);
      assert.equal(v.verdict, expectedVerdict, `${label}: verdict 应为 ${expectedVerdict}，得 ${v.verdict}`);
      assert.equal(v.label, expectedLabel, `${label}: 报告文案应为「${expectedLabel}」，得 ${v.label}`);
      assert.equal(v.claimImproved, claimImproved, `${label}: claimImproved 应为 ${claimImproved}`);
      assert.equal(v.evidence.rounds, postStatuses.length, `${label}: 复验证据轮次应为 ${postStatuses.length}`);

      const list = await call("GET", `/api/fleets/${fleetId}/usage-iterations`);
      assert.equal(list.status, 200, `${label}: GET usage-iterations 状态 ${list.status}: ${list.text}`);
      const stored = (list.json.iterations ?? []).find((it) => it.id === iterationId);
      assert.ok(stored, `${label}: 周期记录应可回查`);
      assert.equal(stored.state, "verified", `${label}: 复验后周期状态应为 verified，得 ${stored.state}`);
      assert.equal(stored.verification.verdict, expectedVerdict, `${label}: 存储的复验结论应一致`);
      if (check) check({ v, stored });
      return `${label}=${v.label}`;
    };

    const improved = await runCase({
      fleetId: "fleet-self-iter-a2-improved",
      label: "改善分支",
      expectedVerdict: "improved",
      expectedLabel: "改善",
      claimImproved: true,
      // 投后 4 轮仅 1 失败 → failRate 0.25，较基线 0.75 改善。
      postStatuses: ["ok", "ok", "ok", "failed"],
      check: ({ v }) => {
        assert.equal(v.baselineValue, 0.75, "改善分支: 基线应为 0.75");
        assert.equal(v.postValue, 0.25, `改善分支: 投后失败率应为 0.25，得 ${v.postValue}`);
      },
    });

    const noImprovement = await runCase({
      fleetId: "fleet-self-iter-a2-no-improvement",
      label: "未见改善分支",
      expectedVerdict: "no_improvement",
      expectedLabel: "未见改善",
      claimImproved: false,
      // 投后 4 轮仍 3 失败 → failRate 0.75，未见改善。
      postStatuses: ["ok", "failed", "failed", "failed"],
      check: ({ v }) => {
        assert.equal(v.baselineValue, 0.75, "未见改善分支: 基线应为 0.75");
        assert.equal(v.postValue, 0.75, `未见改善分支: 投后失败率应为 0.75，得 ${v.postValue}`);
      },
    });

    const insufficient = await runCase({
      fleetId: "fleet-self-iter-a2-insufficient",
      label: "证据不足分支",
      expectedVerdict: "insufficient_evidence",
      expectedLabel: "证据不足",
      claimImproved: false,
      // 投后只有 1 轮 < minPostApplyTurns(2) → 证据不足，绝不能宣称改善。
      postStatuses: ["ok"],
      check: ({ v }) => {
        assert.equal(v.message, INSUFFICIENT_EVIDENCE_VERIFY, `证据不足分支: message 应为 ${INSUFFICIENT_EVIDENCE_VERIFY}，得 ${v.message}`);
        assert.notEqual(v.verdict, "improved", "证据不足分支: 不得宣称已改善");
        assert.equal(v.postValue, null, "证据不足分支: 不得给出投后指标断言");
      },
    });

    return `批准落地后下一周期三态复验：${improved}；${noImprovement}；${insufficient}（证据不足时 claimImproved=false 且不宣称改善）`;
  } finally {
    if (server) await new Promise((r) => server.close(r));
    try {
      db.close();
    } catch {
      /* already closed */
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function selfIterationAcc3() {
  const { db, dir } = newDb("a3-");
  let server = null;
  try {
    const base = Date.now();

    // (1) 使用数据不足：窗口内仅 1 轮 < minTurns(4)。
    const thin = seedFleet(db, { fleetId: "fleet-self-iter-a3-thin", memberId: "m-a3-thin" });
    addTurn(db, { fleetId: thin.fleetId, memberId: thin.memberId, index: 0, status: "ok", at: base - DAY });
    const thinBefore = db.getMember(thin.memberId);

    const sweep = attachUsageIterationSweep({ fleetsDb: db, intervalMs: 60_000, now: () => base });
    clearInterval(sweep.timer);
    assert.equal(sweep.first.length, 1, `A3: 周期到点应跑 1 个团队，得 ${sweep.first.length}`);
    const out = sweep.first[0];
    assert.equal(out.status, "insufficient_evidence", `A3: 数据不足应报 insufficient_evidence，得 ${out.status}`);
    assert.equal(out.proposed, false, "A3: 数据不足不得提案");
    assert.equal(out.message, INSUFFICIENT_EVIDENCE_REPORT, `A3: 应如实报「${INSUFFICIENT_EVIDENCE_REPORT}」，得 ${out.message}`);
    assert.equal(out.proposal, null, "A3: 不得凑出建议单");
    assert.equal(out.decision, null, "A3: 不得产生拍板项");
    assert.equal(out.evidence.rounds, 1, `A3: 证据应如实记录 1 轮，得 ${out.evidence.rounds}`);
    assert.deepEqual(out.configDiff, [], "A3: 配置 diff 应为空");

    const started = await startHarness(db);
    server = started.server;
    const { call } = started;
    const queueThin = await call("GET", `/api/fleets/${thin.fleetId}/decisions`);
    assert.equal(queueThin.status, 200, `A3: GET decisions 状态 ${queueThin.status}: ${queueThin.text}`);
    assert.equal(queueThin.json.decisions.length, 0, "A3: 数据不足时拍板队列不得出现建议单");
    const listThin = await call("GET", `/api/fleets/${thin.fleetId}/usage-iterations`);
    assert.equal(listThin.status, 200, `A3: GET usage-iterations 状态 ${listThin.status}: ${listThin.text}`);
    assert.equal(listThin.json.iterations.length, 1, `A3: 应记录 1 条证据不足周期，得 ${listThin.json.iterations.length}`);
    assert.equal(listThin.json.iterations[0].state, "insufficient_evidence", "A3: 周期记录状态应为 insufficient_evidence");
    assert.equal(listThin.json.iterations[0].summary, INSUFFICIENT_EVIDENCE_REPORT, "A3: 周期记录摘要应为「证据不足，不提案」");
    assert.equal(listThin.json.iterations[0].evidence.rounds, 1, "A3: 周期记录如实保留轮次 1");
    assert.equal(listThin.json.iterations[0].proposal, null, "A3: 周期记录不得携带提案");
    assert.deepEqual(
      configDiffForMembers([thinBefore], [db.getMember(thin.memberId)]),
      [],
      "A3: 数据不足时成员配置零变化",
    );

    // (2) 台账缺失：member_turn_events 表不存在 → 诚实报证据不足，不虚构数据。
    const missing = seedFleet(db, { fleetId: "fleet-self-iter-a3-missing", memberId: "m-a3-missing" });
    db.db.exec("DROP TABLE member_turn_events");
    const ledger = readUsageLedger(db, {
      fleetId: missing.fleetId,
      from: base - 7 * DAY,
      to: base + 100,
    });
    assert.equal(ledger.ledgerMissing, true, "A3: 缺表应标 ledgerMissing");
    assert.equal(ledger.missingLedger, "member_turn_events", `A3: 应点名缺失台账 member_turn_events，得 ${ledger.missingLedger}`);

    const run = await call("POST", `/api/fleets/${missing.fleetId}/usage-iterations/run`, { now: base + 100 });
    assert.equal(run.status, 200, `A3: 台账缺失 run 状态 ${run.status}: ${run.text}`);
    assert.equal(run.json.status, "insufficient_evidence", `A3: 台账缺失应报 insufficient_evidence，得 ${run.json.status}`);
    assert.equal(run.json.proposed, false, "A3: 台账缺失不得提案");
    assert.equal(run.json.reason, "ledger_missing", `A3: reason 应为 ledger_missing，得 ${run.json.reason}`);
    assert.equal(run.json.message, INSUFFICIENT_EVIDENCE_REPORT, "A3: 应报「证据不足，不提案」");
    assert.equal(run.json.proposal, null, "A3: 不得凑出建议单");
    assert.equal(run.json.decision, null, "A3: 不得产生拍板项");
    assert.deepEqual(run.json.configDiff, [], "A3: 配置 diff 应为空");
    const queueMissing = await call("GET", `/api/fleets/${missing.fleetId}/decisions`);
    assert.equal(queueMissing.status, 200, `A3: GET decisions 状态 ${queueMissing.status}: ${queueMissing.text}`);
    assert.equal(queueMissing.json.decisions.length, 0, "A3: 台账缺失时拍板队列不得出现建议单");
    const listMissing = await call("GET", `/api/fleets/${missing.fleetId}/usage-iterations`);
    assert.equal(listMissing.status, 200, `A3: GET usage-iterations 状态 ${listMissing.status}: ${listMissing.text}`);
    assert.equal(listMissing.json.iterations.length, 1, "A3: 台账缺失也应留下 1 条周期记录");
    assert.equal(listMissing.json.iterations[0].state, "insufficient_evidence", "A3: 台账缺失周期状态应为 insufficient_evidence");
    assert.equal(listMissing.json.iterations[0].summary, INSUFFICIENT_EVIDENCE_REPORT, "A3: 台账缺失周期摘要应为「证据不足，不提案」");

    return `数据不足（1 轮）报「${INSUFFICIENT_EVIDENCE_REPORT}」且拍板队列零新增；台账缺失（member_turn_events 缺表）同样如实报证据不足、不凑建议单`;
  } finally {
    if (server) await new Promise((r) => server.close(r));
    try {
      db.close();
    } catch {
      /* already closed */
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const CHECKS = {
  "us-tb-self-iteration-usage.A1": selfIterationAcc1,
  "us-tb-self-iteration-usage.A2": selfIterationAcc2,
  "us-tb-self-iteration-usage.A3": selfIterationAcc3,
};

let exitCode = 0;
async function cleanup() {
  cron.shutdown?.();
  await engine.idle();
  await new Promise((r) => setTimeout(r, 50));
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

if (all) {
  let failed = false;
  for (const [key, check] of Object.entries(CHECKS)) {
    const [s, sc] = key.split(".");
    try {
      const detail = await check();
      console.log(`pass ${s}.${sc}: ${detail}`);
    } catch (err) {
      failed = true;
      console.error(err?.message || String(err));
    }
  }
  exitCode = failed ? 1 : 0;
} else {
  const check = CHECKS[`${story}.${scenario}`];
  if (!check) {
    console.error(`fail: unknown scenario ${story}.${scenario}`);
    await cleanup();
    process.exit(2);
  }
  try {
    const detail = await check();
    console.log(`pass ${story}.${scenario}: ${detail}`);
  } catch (err) {
    console.error(err?.message || String(err));
    exitCode = 1;
  }
}

await cleanup();
process.exit(exitCode);
