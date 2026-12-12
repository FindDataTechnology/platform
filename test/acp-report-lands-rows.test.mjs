// sh4-acp G2 — give-acp-members-fleet-attribution §3.1/§3.2 + give-acp-members-fleet-tools §4.1
// 离线可证半边：report_status 的服务端写路径（ACP 子进程 report_status → fleet 桥 →
// POST /api/fleets/report → resolveAttribution 按 selfIdentity 归属 → appendReport 落 member_reports）。
//
// 边界：本测试只证明服务端归属与落库代码路径在检出代码上成立；ACP harness 真机回合
// （两个真实 ACP 岗位并发跑一轮 / 节奏自回合 / 驾驶舱读数）仍属真机阻塞，不由本测试替代。
//
// Run: node --test test/acp-report-lands-rows.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { createFleetDatabase, setFleetDatabase } from "../server/routes/fleets-db.js";
import { createFleetRoutes } from "../server/routes/fleets.js";

const FLEET_ID = "flt_acp_sh4";

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "acp-report-sh4-"));
  const db = createFleetDatabase({ file: path.join(dir, "fleets.db") });
  db.createFleet({ id: FLEET_ID, name: "ACP 编队（离线用例）", ownerEmail: "owner@local" });
  const members = [
    { id: "m_ceo", title: "CEO 岗", targetId: "preset-ceo" },
    { id: "m_oss", title: "开源岗", targetId: "preset-oss" },
  ];
  for (const m of members) {
    db.createMember({
      id: m.id,
      fleetId: FLEET_ID,
      title: m.title,
      targetKind: "persona",
      targetId: m.targetId,
      kpiSlots: [{ key: "kpi:value", label: "KPI Value" }],
    });
  }
  // 空 ctx：无 fleetTurnLedger、无 currentPreset、无 cron 任务、无 turn token ——
  // §3.2 要证的就是干净 ctx 下 self-identity 仍是唯一可用归属通道。
  setFleetDatabase(db);
  const app = express();
  app.use(express.json());
  createFleetRoutes(app, {});
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (body) =>
    fetch(`${base}/api/fleets/report`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  return { db, post, close: () => new Promise((r) => server.close(r)) };
}

const reportBody = (member) => ({
  summary: `ACP ${member.id} 回合报数`,
  metrics: { "kpi:value": { value: 42 } },
  selfIdentity: {
    fleetId: FLEET_ID,
    memberId: member.id,
    persona: member.targetId,
  },
});

// §4.1（fleet-tools）：report_status 落库 —— 驾驶舱读的就是 member_reports 行。
test("§4.1 单岗报数落进 member_reports，source=self", async () => {
  const h = await setup();
  try {
    const ceo = { id: "m_ceo", targetId: "preset-ceo" };
    const res = await h.post(reportBody(ceo));
    assert.equal(res.status, 201, "self-identity 三关应通过并 201 落库");
    const body = await res.json();
    assert.equal(body.memberTitle, "CEO 岗", "返回岗位应为自报的 CEO 岗");

    const rows = h.db.listReports("m_ceo");
    assert.equal(rows.length, 1, "member_reports 应有一条 CEO 岗报数");
    const row = rows[0];
    assert.equal(row.memberId, "m_ceo");
    assert.equal(row.fleetId, FLEET_ID);
    assert.equal(row.summary, "ACP m_ceo 回合报数");
    assert.deepEqual(row.metrics, { "kpi:value": { value: 42 } });
    assert.equal(row.source, "self", "行来源必须是 self（bridge 自报身份通道）");
  } finally {
    await h.close();
  }
});

// §3.1（attribution）：两个岗位并发报数，服务端按 selfIdentity 各自归属，不串岗、不 409。
test("§3.1 并发两岗报数各落各 memberId（不串岗）", async () => {
  const h = await setup();
  try {
    const ceo = { id: "m_ceo", targetId: "preset-ceo" };
    const oss = { id: "m_oss", targetId: "preset-oss" };
    const [ra, rb] = await Promise.all([h.post(reportBody(ceo)), h.post(reportBody(oss))]);
    assert.equal(ra.status, 201, "CEO 岗 201");
    assert.equal(rb.status, 201, "开源岗 201");
    const [ba, bb] = await Promise.all([ra.json(), rb.json()]);
    assert.equal(ba.memberTitle, "CEO 岗");
    assert.equal(bb.memberTitle, "开源岗");

    const ceoRows = h.db.listReports("m_ceo");
    const ossRows = h.db.listReports("m_oss");
    assert.equal(ceoRows.length, 1, "CEO 岗只落自己的行");
    assert.equal(ossRows.length, 1, "开源岗只落自己的行");
    assert.equal(ceoRows[0].source, "self");
    assert.equal(ossRows[0].source, "self");
    assert.equal(ceoRows[0].summary, "ACP m_ceo 回合报数");
    assert.equal(ossRows[0].summary, "ACP m_oss 回合报数");
  } finally {
    await h.close();
  }
});

// §3.2（attribution）：ctx 无在飞回合、无 preset、无运行任务时，self-identity 通道独立成立，
// 归属不依赖「唯一在飞回合」猜解。
test("§3.2 干净 ctx（无在飞回合/preset/task）self-identity 仍归属本岗", async () => {
  const h = await setup();
  try {
    const oss = { id: "m_oss", targetId: "preset-oss" };
    const res = await h.post(reportBody(oss));
    assert.equal(res.status, 201, "无 open turns / preset / cron 也应凭 self-identity 归属");
    const rows = h.db.listReports("m_oss");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].memberId, "m_oss");
    assert.equal(rows[0].fleetId, FLEET_ID);
  } finally {
    await h.close();
  }
});

// 负例：自报坐标不在 roster（memberId 不存在）→ 三关校验拒为 null，不落库、不串岗。
test("负例：自报坐标不在 roster → 409 且 0 行", async () => {
  const h = await setup();
  try {
    const res = await h.post({
      summary: "越界报数",
      selfIdentity: { fleetId: FLEET_ID, memberId: "m_ghost", persona: "preset-ceo" },
    });
    assert.equal(res.status, 409, "不存在的 member 应被诚实拒收");
    assert.ok((await res.json()).error);
    assert.equal(h.db.listReports("m_ghost").length, 0);
  } finally {
    await h.close();
  }
});

// 负例：三头缺 persona（fleetId+memberId 齐、persona 空）→ normalizeSelfIdentity 三关拒为 null，
// 干净 ctx 下无其余优先级可命中 → 409 不落库。
test("负例：selfIdentity 缺 persona → 三关拒绝，409 不落库", async () => {
  const h = await setup();
  try {
    const res = await h.post({
      summary: "缺身份坐标",
      selfIdentity: { fleetId: FLEET_ID, memberId: "m_ceo" },
    });
    assert.equal(res.status, 409);
    assert.equal(h.db.listReports("m_ceo").length, 0);
  } finally {
    await h.close();
  }
});
