// us-yz-workspace-lifecycle — 归档不丢数据、成员访问明确提示、恢复完整回来。
// A1: archive → default list hides it; member reads answer "已归档" (never a bare 404).
// A2: restore → team, roster and historical run records (runs/turns/usage/reports)
//     come back exactly as before; nothing was deleted by archive.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { createFleetDatabase, setFleetDatabase } from "../server/routes/fleets-db.js";
import { createFleetRoutes } from "../server/routes/fleets.js";

const OWNER = "owner@local";

function makeWorkspace(db) {
  db.createFleet({ id: "fl_life", name: "生命周期队", ownerEmail: OWNER, state: "active" });
  db.createMember({ id: "m_ceo", fleetId: "fl_life", title: "主理人", targetKind: "persona", targetId: "persona-ceo" });
  db.createMember({ id: "m_ops", fleetId: "fl_life", title: "运营", targetKind: "persona", targetId: "persona-ops" });
  db.appendReport({
    id: "rep_1",
    fleetId: "fl_life",
    memberId: "m_ceo",
    summary: "第一份周报",
    body: "团队运转正常",
    createdAt: Date.now() - 60_000,
  });
  db.insertRun({
    runId: "run_1",
    fleetId: "fl_life",
    rootSource: "cron",
    rootMemberId: "m_ceo",
    startedAt: Date.now() - 50_000,
  });
  db.appendTurnEvent({
    fleetId: "fl_life",
    memberId: "m_ceo",
    source: "cron",
    status: "ok",
    model: "m-1",
    startedAt: Date.now() - 50_000,
    endedAt: Date.now() - 49_000,
    turnId: "turn_1",
    runId: "run_1",
    usage: { input: 120, output: 40 },
  });
  db.appendTurnEvent({
    fleetId: "fl_life",
    memberId: "m_ops",
    source: "cron",
    status: "ok",
    model: "m-1",
    startedAt: Date.now() - 48_000,
    endedAt: Date.now() - 47_000,
    turnId: "turn_2",
    runId: "run_1",
    parentTurnId: "turn_1",
    edgeKind: "handoff",
    usage: { input: 80, output: 20 },
  });
  db.finalizeRun("run_1");
}

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "workspace-lifecycle-"));
  const db = createFleetDatabase({ file: path.join(dir, "fleets.db") });
  makeWorkspace(db);
  setFleetDatabase(db);
  const app = express();
  app.use(express.json());
  createFleetRoutes(app, { cellUserEmail: OWNER });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (method, p, body, extraHeaders = {}) =>
    fetch(`${base}${p}`, {
      method,
      headers: { "content-type": "application/json", ...extraHeaders },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
  return { db, base, call, close: () => new Promise((r) => server.close(r)) };
}

test("A1: archive hides workspace from default list; member reads answer 已归档 not 404", async () => {
  const h = await setup();
  try {
    const archived = await h.call("PATCH", "/api/fleets/fl_life", { state: "archived" });
    assert.equal(archived.status, 200);
    assert.equal(archived.body.fleet.state, "archived");

    const list = await h.call("GET", "/api/fleets");
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.fleets.map((f) => f.id), [], "archived leaves the default list");

    const withArchived = await h.call("GET", "/api/fleets?includeArchived=1");
    assert.deepEqual(withArchived.body.fleets.map((f) => [f.id, f.state]), [["fl_life", "archived"]]);
    const onlyArchived = await h.call("GET", "/api/fleets?state=archived");
    assert.deepEqual(onlyArchived.body.fleets.map((f) => f.id), ["fl_life"]);

    // Member-facing reads: explicit archived notice, never 404.
    for (const p of [
      "/api/fleets/fl_life",
      "/api/fleets/fl_life/cockpit",
      "/api/fleets/fl_life/runs",
      "/api/fleets/fl_life/runs/run_1",
      "/api/fleets/fl_life/turns",
      "/api/fleets/fl_life/members/m_ceo/turns",
      "/api/fleets/fl_life/members/m_ceo/reports",
    ]) {
      const r = await h.call("GET", p);
      assert.equal(r.status, 200, `${p} must not 404 while archived`);
      assert.equal(r.body.archived, true, `${p} marks archived`);
      assert.equal(r.body.code, "workspace_archived", `${p} carries stable code`);
      assert.match(r.body.notice, /已归档/, `${p} carries explicit 已归档 notice`);
      assert.equal(r.body.restore?.method, "POST");
      assert.equal(r.body.restore?.path, "/api/fleets/fl_life/restore");
    }

    // Existing terminal contract stays: PATCH cannot un-archive.
    const patchOut = await h.call("PATCH", "/api/fleets/fl_life", { state: "active" });
    assert.equal(patchOut.status, 409);
  } finally {
    await h.close();
  }
});

test("A2: restore brings team, roster, runs, turns, usage and reports back complete", async () => {
  const h = await setup();
  try {
    const beforeDetail = (await h.call("GET", "/api/fleets/fl_life")).body;
    const beforeRuns = (await h.call("GET", "/api/fleets/fl_life/runs")).body;
    const beforeRun = (await h.call("GET", "/api/fleets/fl_life/runs/run_1")).body;
    const beforeTurns = (await h.call("GET", "/api/fleets/fl_life/turns")).body;
    const beforeMemberTurns = (await h.call("GET", "/api/fleets/fl_life/members/m_ceo/turns")).body;
    const beforeReports = (await h.call("GET", "/api/fleets/fl_life/members/m_ceo/reports")).body;
    assert.equal(beforeDetail.members.length, 2);
    assert.equal(beforeRuns.total, 1);
    assert.equal(beforeRun.turns.length, 2);
    assert.equal(beforeTurns.turns.length, 2);
    assert.equal(beforeMemberTurns.turns.length, 1);
    assert.equal(beforeReports.reports.length, 1);

    await h.call("PATCH", "/api/fleets/fl_life", { state: "archived" });

    const restored = await h.call("POST", "/api/fleets/fl_life/restore", {});
    assert.equal(restored.status, 200);
    assert.equal(restored.body.ok, true);
    assert.equal(restored.body.restored, true);
    assert.equal(restored.body.fleet.state, "paused", "restore defaults to paused (no silent cadence resume)");
    assert.equal(restored.body.memberCount, 2);

    // Back in the default list.
    const list = await h.call("GET", "/api/fleets");
    assert.deepEqual(list.body.fleets.map((f) => [f.id, f.state]), [["fl_life", "paused"]]);
    // No archived notice after restore.
    const afterDetail = (await h.call("GET", "/api/fleets/fl_life")).body;
    assert.equal(afterDetail.archived, undefined);
    assert.equal(afterDetail.code, undefined);

    assert.deepEqual(
      afterDetail.members.map((m) => ({ id: m.id, title: m.title, targetKind: m.targetKind, targetId: m.targetId })),
      beforeDetail.members.map((m) => ({ id: m.id, title: m.title, targetKind: m.targetKind, targetId: m.targetId })),
      "roster complete",
    );
    assert.deepEqual((await h.call("GET", "/api/fleets/fl_life/runs")).body, beforeRuns, "run list + usage complete");
    assert.deepEqual((await h.call("GET", "/api/fleets/fl_life/runs/run_1")).body, beforeRun, "run detail turns complete");
    assert.deepEqual((await h.call("GET", "/api/fleets/fl_life/turns")).body, beforeTurns, "fleet turn history complete");
    assert.deepEqual(
      (await h.call("GET", "/api/fleets/fl_life/members/m_ceo/turns")).body,
      beforeMemberTurns,
      "member turn history complete",
    );
    assert.deepEqual(
      (await h.call("GET", "/api/fleets/fl_life/members/m_ceo/reports")).body,
      beforeReports,
      "report history complete",
    );

    // Restore is idempotent-safe: a live workspace answers 409, not another flip.
    const again = await h.call("POST", "/api/fleets/fl_life/restore", {});
    assert.equal(again.status, 409);
    assert.equal(again.body.code, "workspace_not_archived");
  } finally {
    await h.close();
  }
});

test("A2: restore can target active explicitly", async () => {
  const h = await setup();
  try {
    await h.call("PATCH", "/api/fleets/fl_life", { state: "archived" });
    const restored = await h.call("POST", "/api/fleets/fl_life/restore", { state: "active" });
    assert.equal(restored.status, 200);
    assert.equal(restored.body.fleet.state, "active");
    const detail = await h.call("GET", "/api/fleets/fl_life");
    assert.equal(detail.body.members.length, 2);
  } finally {
    await h.close();
  }
});

test("A1: run-readout answers an archived view (not 404) for a linked template fleet", async () => {
  const h = await setup();
  const prevToken = process.env.FACET_INTERNAL_TOKEN;
  try {
    h.db.createFleet({
      id: "fl_tpl",
      name: "模板队",
      ownerEmail: OWNER,
      state: "archived",
      sourceTemplate: { packId: "pack_arch", version: "1" },
    });
    process.env.FACET_INTERNAL_TOKEN = "readout-token";
    const res = await fetch(`${h.base}/api/fleets/run-readout?packId=pack_arch&owner=${encodeURIComponent(OWNER)}`, {
      headers: { "x-facet-token": "readout-token" },
    });
    assert.equal(res.status, 200, "archived linked workspace is not a 404");
    const body = await res.json();
    assert.equal(body.fleet.id, "fl_tpl");
    assert.equal(body.fleet.state, "archived");
    assert.equal(body.archived, true);
    assert.equal(body.code, "workspace_archived");
    assert.match(body.notice, /已归档/);
  } finally {
    if (prevToken === undefined) delete process.env.FACET_INTERNAL_TOKEN;
    else process.env.FACET_INTERNAL_TOKEN = prevToken;
    await h.close();
  }
});