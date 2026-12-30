import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import express from "express";
import { readSprintSnapshot, registerSprintRoutes, sprintStatusColumn, sprintStatusLabel } from "./sprint-routes.js";
import { BUILTIN_DASHBOARDS, buildDashboardCatalogPayload } from "./dashboard-catalog.js";

const NOW = 1_800_000_000_000;

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
}

function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-board-"));
  const sprintDir = path.join(root, "sprint");
  const dispatchDir = path.join(root, "dispatch");
  const supervisorLog = path.join(root, "supervisor.log");
  const loopLog = path.join(root, "loop.log");
  fs.mkdirSync(sprintDir, { recursive: true });
  fs.mkdirSync(dispatchDir, { recursive: true });
  fs.writeFileSync(supervisorLog, "supervisor boot\nheartbeat ok\nlast line visible\n");
  fs.writeFileSync(loopLog, `{"noise":"${"x".repeat(600)}"}\nloop finished tick\n`);

  const recordA = {
    schema: "facet-sprint/1",
    sprintId: "sprint-20261228-010000",
    status: "running",
    repoRoot: "/tmp/repo",
    baseSha: "abcdef1234567890",
    mode: "fast-sprint",
    modePlugin: {
      id: "fast-sprint",
      name: "快捷开发模式",
      version: "1.0.0",
      manifestPath: "modes/fast-sprint/mode.json",
      materials: [{ id: "delivery-contract", title: "敏捷交付契约", file: "modes/fast-sprint/materials/delivery-contract.md", chars: 634 }],
      documents: [{ id: "change-summary", title: "变更摘要", stage: "land", required: true, template: { id: "doc-change-summary", version: "1.0.0", digest: "sha256:95e0fec7433b391bb86f76ae330ecdbb23b91725dfa56634fc3db7f5049bb5e7" } }],
      method: {
        id: "scrum",
        name: "Scrum（敏捷交付）",
        description: "增量交付",
        stages: [
          { id: "verify", title: "验证", intent: "运行验证", exitCriteria: ["测试通过"] },
          { id: "land", title: "交付", intent: "集成落地", exitCriteria: [] },
        ],
        gates: [{ id: "acceptance", stage: "verify", title: "验收通过", type: "auto", required: true }],
        roles: [{ id: "worker", title: "执行会话", responsibility: "完成工作包" }],
      },
    },
    storyGroups: [{ key: "yizuo", title: "yizuo", count: 2, storyIds: ["story-1", "story-2"], packetIds: ["pkt-002", "pkt-004"] }],
    createdAt: NOW - 600_000,
    updatedAt: NOW - 1_000,
    capacity: 18,
    worktreeRoot: "/tmp/worktrees",
    scanStats: { blueprintsScanned: 3, activeChangesScanned: 2, changeGaps: 2, storyGaps: 3, total: 10, skippedExisting: 5, returned: 5 },
    stats: { total: 5, byStatus: { running: 1 } },
    packets: [
      {
        id: "pkt-001",
        title: "正在运行的任务",
        source: "active_change",
        changeId: "change-a",
        candidateId: "change:change-a",
        blueprint: null,
        storyId: null,
        objective: "完成 change A",
        evidence: ["tasks.md 剩 1 项"],
        scope: ["openspec/changes/change-a/"],
        acceptance: ["任务全部勾选"],
        status: "running",
        attempts: 1,
        branch: "sprint/sprint-20261228-010000/pkt-001",
        worktree: "/tmp/worktrees/pkt-001",
        startedAt: NOW - 60_000,
        finishedAt: null,
      },
      {
        id: "pkt-002",
        title: "排队中的故事",
        source: "blueprint_story",
        blueprint: "yizuo",
        group: "yizuo",
        storyId: "story-1",
        candidateId: "story:yizuo/story-1",
        objective: "实现故事 1",
        evidence: [],
        scope: [],
        acceptance: [],
        status: "queued",
        attempts: 0,
        startedAt: null,
        finishedAt: null,
      },
      {
        id: "pkt-003",
        title: "已完成的任务",
        source: "active_change",
        changeId: "change-b",
        status: "integrated",
        attempts: 1,
        summary: "完成并验证",
        commitSha: "1234567890abcdef",
        startedAt: NOW - 180_000,
        finishedAt: NOW - 60_000,
      },
      {
        id: "pkt-004",
        title: "失败的任务",
        source: "blueprint_story",
        blueprint: "yizuo",
        storyId: "story-2",
        status: "failed",
        attempts: 2,
        lastError: "boom: quota exhausted forever",
        startedAt: NOW - 100_000,
        finishedAt: NOW - 40_000,
      },
      {
        id: "pkt-005",
        title: "待集成的任务",
        source: "active_change",
        changeId: "change-c",
        status: "awaiting_integration",
        attempts: 1,
        startedAt: NOW - 20_000,
        finishedAt: null,
      },
    ],
  };
  const recordB = {
    schema: "facet-sprint/1",
    sprintId: "sprint-20261227-010000",
    status: "partially_integrated",
    repoRoot: "/tmp/repo",
    baseSha: "bbbbbbbb",
    mode: "scrum-mode",
    modeSnapshot: {
      id: "scrum-mode",
      name: "Scrum Mode",
      version: "1",
      method: {
        id: "scrum",
        name: "Scrum",
        description: "",
        stages: [{ id: "land", title: "交付", intent: "落地", exitCriteria: [] }],
        gates: [],
        roles: [],
      },
    },
    createdAt: NOW - 86_400_000,
    updatedAt: NOW - 43_200_000,
    capacity: 18,
    packets: [
      {
        id: "pkt-001",
        title: "历史阻塞任务",
        source: "active_change",
        changeId: "old-change",
        status: "blocked",
        attempts: 3,
        lastError: "waiting for human",
        startedAt: NOW - 86_100_000,
        finishedAt: NOW - 86_000_000,
      },
    ],
  };
  writeJson(path.join(sprintDir, "sprint-20261228-010000.json"), recordA);
  writeJson(path.join(sprintDir, "sprint-20261227-010000.json"), recordB);
  writeJson(path.join(dispatchDir, "sprint.heartbeat"), {
    at: NOW - 5_000,
    supervisorPid: process.pid,
    mode: "sprint",
    devMode: "fast-sprint",
    repo: "/tmp/repo",
    capacity: 18,
    limit: 200,
    freeMb: 4200,
    minFreeMb: 3000,
    phase: "running",
    runnerPid: process.pid,
    sprintId: "sprint-20261228-010000",
  });
  writeJson(path.join(dispatchDir, "sprint-runner.json"), {
    pid: process.pid,
    sprintId: "sprint-20261228-010000",
    startedAt: NOW - 500_000,
    logFile: loopLog,
    supervisorPid: process.pid,
  });
  fs.writeFileSync(path.join(dispatchDir, "pump-mode"), "sprint\n");
  return {
    root, sprintDir, dispatchDir, supervisorLog, loopLog,
    env: {
      FACET_SPRINT_DIR: sprintDir,
      TIDE_DISPATCH_DIR: dispatchDir,
      TIDE_SPRINT_SUPERVISOR_LOG: supervisorLog,
    },
  };
}

test("sprint status mapping covers the four board columns", () => {
  assert.equal(sprintStatusColumn("running"), "running");
  assert.equal(sprintStatusColumn("awaiting_integration"), "running");
  assert.equal(sprintStatusColumn("queued"), "queued");
  assert.equal(sprintStatusColumn("integrated"), "done");
  assert.equal(sprintStatusColumn("no_changes"), "done");
  assert.equal(sprintStatusColumn("failed"), "attention");
  assert.equal(sprintStatusColumn("interrupted"), "attention");
  assert.equal(sprintStatusColumn("something-new"), "attention");
  assert.equal(sprintStatusLabel("merge_conflict"), "合并冲突");
});

test("readSprintSnapshot selects the live sprint and projects summary, pipeline, runtime and guide", () => {
  const fx = makeFixture();
  try {
    const snap = readSprintSnapshot({ env: fx.env, dir: fx.sprintDir, now: NOW });
    assert.equal(snap.ok, true);
    assert.equal(snap.readOnly, true);
    assert.equal(snap.selectedId, "sprint-20261228-010000");
    assert.equal(snap.sprints.length, 2);
    assert.equal(snap.selected.name, "yizuo");
    assert.equal(snap.selected.nameSource, "auto");
    const historicRow = snap.sprints.find((s) => s.sprintId === "sprint-20261227-010000");
    assert.equal(historicRow.nameSource, "auto");
    assert.match(historicRow.name, /^Scrum Mode · \d{2}-\d{2} \d{2}:\d{2}$/);
    assert.equal(snap.selected.total, 5);
    assert.deepEqual(snap.selected.byStatus, { running: 1, queued: 1, integrated: 1, failed: 1, awaiting_integration: 1 });
    assert.deepEqual(
      { done: snap.selected.progress.done, active: snap.selected.progress.active, queued: snap.selected.progress.queued, attention: snap.selected.progress.attention },
      { done: 1, active: 2, queued: 1, attention: 1 }
    );
    assert.equal(snap.selected.progress.percent, 20);
    assert.equal(snap.selected.avgDurationMs, 120_000);
    assert.equal(snap.selected.mode, "fast-sprint");
    assert.equal(snap.selected.modeName, "快捷开发模式");
    assert.equal(snap.selected.modePlugin.materials[0].id, "delivery-contract");
    assert.equal(snap.selected.modePlugin.documents[0].id, "change-summary");
    assert.equal(snap.selected.modePlugin.documents[0].template.version, "1.0.0");
    assert.equal(snap.selected.modePlugin.method.id, "scrum");
    assert.equal(snap.modeStats.totalSprints, snap.sprints.length);
    assert.equal(snap.modeStats.modes["fast-sprint"].packets, 5);
    assert.equal(snap.modeStats.modes["scrum-mode"].packets, 1);
    assert.ok(snap.modeStats.modes["fast-sprint"].completionRate !== undefined);
    assert.equal(snap.selected.modePlugin.method.name, "Scrum（敏捷交付）");
    assert.deepEqual(snap.selected.modePlugin.method.stages.map((s) => s.id), ["verify", "land"]);
    assert.equal(snap.selected.modePlugin.method.gates[0].required, true);
    assert.equal(snap.selected.modePlugin.method.roles[0].id, "worker");
    assert.equal(snap.selected.storyGroups.length, 1);
    assert.equal(snap.selected.storyGroups[0].key, "yizuo");
    assert.equal(snap.selected.packets.length, 5);
    const running = snap.selected.packets.find((p) => p.id === "pkt-001");
    assert.equal(running.statusColumn, "running");
    assert.deepEqual(running.stageProgress.map((s) => s.status), ["done", "current"]);
    assert.equal(running.gateResults[0].id, "acceptance");
    assert.equal(running.gateResults[0].status, "pending");
    assert.equal(running.gateProgress.requiredPending, 1);
    assert.equal(Array.isArray(running.documentResults), true);
    assert.equal(running.documentResults[0].status, "unverified");
    const integratedPacket = snap.selected.packets.find((p) => p.id === "pkt-003");
    assert.deepEqual(integratedPacket.stageProgress.map((s) => s.status), ["done", "done"]);
    assert.equal(running.statusLabel, "运行中");
    assert.equal(running.durationMs, 60_000);
    assert.equal(running.objective, "完成 change A");
    const queued = snap.selected.packets.find((p) => p.id === "pkt-002");
    assert.equal(queued.group, "yizuo");

    assert.equal(snap.pipeline.length, 5);
    assert.deepEqual(snap.pipeline.map((s) => s.id), ["scan", "plan", "run", "integrate", "release"]);

    assert.equal(snap.runtime.heartbeatFresh, true);
    assert.equal(snap.runtime.heartbeatAgeMs, 5_000);
    assert.equal(snap.runtime.pumpMode, "sprint");
    assert.equal(snap.runtime.devMode, "fast-sprint");
    assert.equal(snap.runtime.phase, "running");
    assert.equal(snap.runtime.freeMb, 4200);
    assert.equal(snap.runtime.minFreeMb, 3000);
    assert.equal(snap.runtime.supervisor.alive, true);
    assert.equal(snap.runtime.runner.alive, true);
    assert.ok(snap.runtime.logs.supervisor.includes("last line visible"));
    assert.ok(snap.runtime.logs.loop.includes("loop finished tick"));
    assert.ok(snap.runtime.logs.loop.every((line) => line.length <= 401));

    assert.equal(snap.guide.endpoint, "/api/tide/sprint");
    assert.equal(snap.guide.readOnly, true);
    assert.ok(snap.guide.forAgents.length >= 3);
    assert.match(snap.guide.cli.show, /sprint-20261228-010000/);
    assert.equal(snap.guide.cli.cwd, "/tmp/repo");
  } finally {
    fs.rmSync(fx.root, { recursive: true, force: true });
  }
});

test("readSprintSnapshot exposes an explicit sprint name with nameSource=explicit", () => {
  const fx = makeFixture();
  try {
    const file = path.join(fx.sprintDir, "sprint-20261228-010000.json");
    const rec = JSON.parse(fs.readFileSync(file, "utf8"));
    rec.name = "专题批次";
    writeJson(file, rec);
    const snap = readSprintSnapshot({ env: fx.env, dir: fx.sprintDir, now: NOW });
    assert.equal(snap.selectedId, "sprint-20261228-010000");
    assert.equal(snap.selected.name, "专题批次");
    assert.equal(snap.selected.nameSource, "explicit");
    assert.equal(snap.sprints.find((s) => s.sprintId === "sprint-20261228-010000").name, "专题批次");
  } finally {
    fs.rmSync(fx.root, { recursive: true, force: true });
  }
});

test("readSprintSnapshot supports id/status/column/view filters without changing totals", () => {
  const fx = makeFixture();
  try {
    const historic = readSprintSnapshot({ env: fx.env, dir: fx.sprintDir, id: "sprint-20261227-010000", now: NOW });
    assert.equal(historic.ok, true);
    assert.equal(historic.selectedId, "sprint-20261227-010000");
    assert.equal(historic.selected.total, 1);
    assert.equal(historic.selected.packets[0].status, "blocked");
    assert.equal(historic.selected.packets[0].statusColumn, "attention");
    assert.equal(historic.selected.modePlugin.id, "scrum-mode");
    assert.equal(historic.selected.modePlugin.method.id, "scrum", "method is projected from modeSnapshot fallback too");

    const filtered = readSprintSnapshot({ env: fx.env, dir: fx.sprintDir, status: "running,queued", now: NOW });
    assert.equal(filtered.selected.total, 5);
    assert.equal(filtered.selected.packets.length, 2);
    assert.deepEqual(filtered.selected.packets.map((p) => p.id).sort(), ["pkt-001", "pkt-002"]);
    assert.equal(filtered.selected.filter.returned, 2);

    const column = readSprintSnapshot({ env: fx.env, dir: fx.sprintDir, column: "attention", now: NOW });
    assert.equal(column.selected.packets.length, 1);
    assert.equal(column.selected.packets[0].id, "pkt-004");

    const compact = readSprintSnapshot({ env: fx.env, dir: fx.sprintDir, view: "summary", now: NOW });
    const p1 = compact.selected.packets.find((p) => p.id === "pkt-001");
    assert.equal(p1.statusLabel, "运行中");
    assert.equal("objective" in p1, false);
    assert.equal("evidence" in p1, false);
    assert.equal("scope" in p1, false);
    assert.equal("acceptance" in p1, false);
    assert.equal(compact.selected.packets.find((p) => p.id === "pkt-002").group, "yizuo");
    assert.equal(compact.selected.totalPackets, 5);
  } finally {
    fs.rmSync(fx.root, { recursive: true, force: true });
  }
});

test("readSprintSnapshot reports unknown ids and handles an empty store honestly", () => {
  const fx = makeFixture();
  try {
    const missing = readSprintSnapshot({ env: fx.env, dir: fx.sprintDir, id: "sprint-nope", now: NOW });
    assert.equal(missing.ok, false);
    assert.equal(missing.error, "sprint_not_found");
    assert.deepEqual(missing.available.sort(), ["sprint-20261227-010000", "sprint-20261228-010000"]);

    const emptyDir = path.join(fx.root, "empty-sprint");
    fs.mkdirSync(emptyDir, { recursive: true });
    const empty = readSprintSnapshot({ env: { ...fx.env, FACET_SPRINT_DIR: emptyDir }, dir: emptyDir, now: NOW });
    assert.equal(empty.ok, true);
    assert.equal(empty.selected, null);
    assert.deepEqual(empty.sprints, []);
    assert.ok(empty.messages.some((m) => m.includes("no sprint records")));
  } finally {
    fs.rmSync(fx.root, { recursive: true, force: true });
  }
});

test("registerSprintRoutes enforces auth and serves the snapshot over HTTP", async () => {
  const fx = makeFixture();
  const saved = {
    FACET_SPRINT_DIR: process.env.FACET_SPRINT_DIR,
    TIDE_DISPATCH_DIR: process.env.TIDE_DISPATCH_DIR,
    TIDE_SPRINT_SUPERVISOR_LOG: process.env.TIDE_SPRINT_SUPERVISOR_LOG,
  };
  process.env.FACET_SPRINT_DIR = fx.sprintDir;
  process.env.TIDE_DISPATCH_DIR = fx.dispatchDir;
  process.env.TIDE_SPRINT_SUPERVISOR_LOG = fx.supervisorLog;

  const app = express();
  registerSprintRoutes(app, {
    resolveUser: (req) => (req.headers.authorization === "Bearer test" ? { email: "owner@local" } : null),
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const unauth = await fetch(`${base}/api/tide/sprint`);
    assert.equal(unauth.status, 401);
    assert.equal((await unauth.json()).error, "Authentication required");

    const preflight = await fetch(`${base}/api/tide/sprint`, { method: "OPTIONS" });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-methods"), "GET, OPTIONS");

    const ok = await fetch(`${base}/api/tide/sprint?view=summary&column=attention`, {
      headers: { authorization: "Bearer test" },
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("cache-control"), "no-store");
    const body = await ok.json();
    assert.equal(body.ok, true);
    assert.equal(body.selectedId, "sprint-20261228-010000");
    assert.equal(body.selected.packets.length, 1);
    assert.equal(body.selected.packets[0].id, "pkt-004");
    assert.equal(body.selected.total, 5);
    assert.equal(body.runtime.freeMb, 4200);

    const notFound = await fetch(`${base}/api/tide/sprint?id=sprint-nope`, {
      headers: { authorization: "Bearer test" },
    });
    assert.equal(notFound.status, 404);
    const nf = await notFound.json();
    assert.equal(nf.ok, false);
    assert.equal(nf.error, "sprint_not_found");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(fx.root, { recursive: true, force: true });
  }
});

test("dashboard catalog exposes the fast-sprint board entry", () => {
  const entry = BUILTIN_DASHBOARDS.find((d) => d.id === "tide-sprint");
  assert.ok(entry, "tide-sprint builtin dashboard must be registered");
  assert.equal(entry.href, "/sprint");
  assert.equal(entry.kind, "static");
  const payload = buildDashboardCatalogPayload();
  const projected = payload.dashboards.find((d) => d.id === "tide-sprint");
  assert.ok(projected);
  assert.equal(projected.source, "builtin");
  assert.equal(projected.href, "/sprint");
});

test("registerSprintRoutes exposes local approve capability and POST approval writes audited decisions", async () => {
  const fx = makeFixture();
  const saved = {
    FACET_SPRINT_DIR: process.env.FACET_SPRINT_DIR,
    TIDE_DISPATCH_DIR: process.env.TIDE_DISPATCH_DIR,
    TIDE_SPRINT_SUPERVISOR_LOG: process.env.TIDE_SPRINT_SUPERVISOR_LOG,
  };
  process.env.FACET_SPRINT_DIR = fx.sprintDir;
  process.env.TIDE_DISPATCH_DIR = fx.dispatchDir;
  process.env.TIDE_SPRINT_SUPERVISOR_LOG = fx.supervisorLog;

  const recordPath = path.join(fx.sprintDir, "sprint-20261228-010000.json");
  const record = JSON.parse(fs.readFileSync(recordPath, "utf8"));
  record.modePlugin.method.gates.push({ id: "review", stage: "land", title: "人工评审", type: "judge", required: true });
  const target = record.packets.find((p) => p.id === "pkt-005");
  target.status = "verify_failed";
  target.lastError = "method gate failed: review (pending)";
  target.gateResults = [
    { id: "acceptance", stage: "verify", title: "验收通过", type: "auto", required: true, status: "passed", blocking: false, detail: "ok" },
    { id: "review", stage: "land", title: "人工评审", type: "judge", required: true, status: "pending", blocking: true, detail: "需要 judge 裁决" },
  ];
  writeJson(recordPath, record);

  const app = express();
  app.use(express.json());
  registerSprintRoutes(app, {
    resolveUser: (req) => (req.headers.authorization === "Bearer test" ? { email: "owner@local" } : null),
    writeEnabled: true,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const authHeaders = { authorization: "Bearer test", "content-type": "application/json" };
  try {
    const read = await fetch(`${base}/api/tide/sprint?id=sprint-20261228-010000`, {
      headers: { authorization: "Bearer test" },
    });
    const readBody = await read.json();
    assert.equal(readBody.capabilities.approve, true);
    assert.equal(readBody.guide.approve.enabled, true);
    assert.equal(readBody.guide.approve.endpoint, "/api/tide/sprint/approve");
    assert.equal(readBody.selected.packets.find((p) => p.id === "pkt-005").status, "verify_failed");

    const unauth = await fetch(`${base}/api/tide/sprint/approve`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sprintId: "sprint-20261228-010000", packetId: "pkt-005", gateId: "review" }),
    });
    assert.equal(unauth.status, 401);

    const crossOrigin = await fetch(`${base}/api/tide/sprint/approve`, {
      method: "POST",
      headers: { ...authHeaders, origin: "http://evil.example" },
      body: JSON.stringify({ sprintId: "sprint-20261228-010000", packetId: "pkt-005", gateId: "review" }),
    });
    assert.equal(crossOrigin.status, 403);
    assert.equal((await crossOrigin.json()).error, "cross_origin_forbidden");

    const invalid = await fetch(`${base}/api/tide/sprint/approve`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ sprintId: "sprint-20261228-010000", packetId: "pkt-005" }),
    });
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).error, "invalid_request");

    const missingSprint = await fetch(`${base}/api/tide/sprint/approve`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ sprintId: "sprint-nope", packetId: "pkt-005", gateId: "review" }),
    });
    assert.equal(missingSprint.status, 404);
    assert.equal((await missingSprint.json()).error, "sprint_not_found");

    const approve = await fetch(`${base}/api/tide/sprint/approve`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        sprintId: "sprint-20261228-010000",
        packetId: "pkt-005",
        gateId: "review",
        approved: true,
        note: "看板批准：证据已复核",
      }),
    });
    assert.equal(approve.status, 200, JSON.stringify(await approve.clone().json()));
    const approveBody = await approve.json();
    assert.equal(approveBody.ok, true);
    assert.equal(approveBody.approved, true);
    assert.equal(approveBody.statusChanged, true);
    assert.equal(approveBody.packetStatus, "awaiting_integration");
    const savedAfterApprove = JSON.parse(fs.readFileSync(recordPath, "utf8"));
    const savedPkt = savedAfterApprove.packets.find((p) => p.id === "pkt-005");
    assert.equal(savedPkt.status, "awaiting_integration");
    assert.equal(savedPkt.gateResults.find((g) => g.id === "review").status, "passed");
    assert.equal(savedPkt.gateApprovals.review.by, "owner@local");
    assert.match(savedPkt.gateApprovals.review.note, /看板批准/);
    assert.equal(savedPkt.gateApprovalLog.length, 1);

    const nextRead = await fetch(`${base}/api/tide/sprint?id=sprint-20261228-010000`, {
      headers: { authorization: "Bearer test" },
    });
    const nextPkt = (await nextRead.json()).selected.packets.find((p) => p.id === "pkt-005");
    assert.equal(nextPkt.status, "awaiting_integration");
    assert.equal(nextPkt.gateApprovalLog.length, 1);

    const autoGate = await fetch(`${base}/api/tide/sprint/approve`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ sprintId: "sprint-20261228-010000", packetId: "pkt-005", gateId: "acceptance", approved: true }),
    });
    assert.equal(autoGate.status, 409);
    assert.equal((await autoGate.json()).code, "GATE_NOT_APPROVABLE");

    const revoke = await fetch(`${base}/api/tide/sprint/approve`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ sprintId: "sprint-20261228-010000", packetId: "pkt-005", gateId: "review", approved: false, note: "撤销" }),
    });
    assert.equal(revoke.status, 200);
    const revokeBody = await revoke.json();
    assert.equal(revokeBody.approved, false);
    assert.equal(revokeBody.statusChanged, true);
    assert.equal(revokeBody.packetStatus, "verify_failed");

    // Integrated packets are frozen.
    const frozen = JSON.parse(fs.readFileSync(recordPath, "utf8"));
    frozen.packets.find((p) => p.id === "pkt-005").status = "integrated";
    writeJson(recordPath, frozen);
    const frozenRes = await fetch(`${base}/api/tide/sprint/approve`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ sprintId: "sprint-20261228-010000", packetId: "pkt-005", gateId: "review", approved: true }),
    });
    assert.equal(frozenRes.status, 409);
    assert.equal((await frozenRes.json()).code, "PACKET_ALREADY_INTEGRATED");

    // Hosted/read-only posture does not mount the write route at all.
    const hostedApp = express();
    hostedApp.use(express.json());
    registerSprintRoutes(hostedApp, {
      resolveUser: () => ({ email: "viewer@example.com" }),
    });
    const hostedServer = await new Promise((resolve) => {
      const s = hostedApp.listen(0, "127.0.0.1", () => resolve(s));
    });
    const hostedBase = `http://127.0.0.1:${hostedServer.address().port}`;
    try {
      const hostedGet = await fetch(`${hostedBase}/api/tide/sprint`);
      const hostedGetBody = await hostedGet.json();
      assert.equal(hostedGetBody.capabilities.approve, false);
      assert.equal(hostedGetBody.guide.approve.enabled, false);
      const hostedPost = await fetch(`${hostedBase}/api/tide/sprint/approve`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sprintId: "sprint-20261228-010000", packetId: "pkt-005", gateId: "review" }),
      });
      assert.equal(hostedPost.status, 404);
    } finally {
      await new Promise((resolve) => hostedServer.close(resolve));
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(fx.root, { recursive: true, force: true });
  }
});

test("registerSprintRoutes exposes local ownership capability and POST ownership writes audited owner changes", async () => {
  const fx = makeFixture();
  const saved = {
    FACET_SPRINT_DIR: process.env.FACET_SPRINT_DIR,
    TIDE_DISPATCH_DIR: process.env.TIDE_DISPATCH_DIR,
    TIDE_SPRINT_SUPERVISOR_LOG: process.env.TIDE_SPRINT_SUPERVISOR_LOG,
  };
  process.env.FACET_SPRINT_DIR = fx.sprintDir;
  process.env.TIDE_DISPATCH_DIR = fx.dispatchDir;
  process.env.TIDE_SPRINT_SUPERVISOR_LOG = fx.supervisorLog;
  const sprintId = "sprint-20261228-010000";
  const packetId = "pkt-002";
  const recordPath = path.join(fx.sprintDir, `${sprintId}.json`);

  const app = express();
  app.use(express.json());
  registerSprintRoutes(app, {
    resolveUser: (req) => (req.headers.authorization === "Bearer test" ? { email: "owner@local" } : null),
    writeEnabled: true,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const authHeaders = { authorization: "Bearer test", "content-type": "application/json" };
  const postOwn = (body, headers = authHeaders) => fetch(`${base}/api/tide/sprint/ownership`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  try {
    const read = await fetch(`${base}/api/tide/sprint?id=${sprintId}`, { headers: { authorization: "Bearer test" } });
    const readBody = await read.json();
    assert.equal(readBody.capabilities.ownership, true);
    assert.equal(readBody.guide.ownership.enabled, true);
    assert.equal(readBody.guide.ownership.endpoint, "/api/tide/sprint/ownership");
    assert.deepEqual(readBody.guide.ownership.actions, ["claim", "assign", "takeover", "release"]);

    const unauth = await postOwn({ sprintId, packetId, action: "claim" }, { "content-type": "application/json" });
    assert.equal(unauth.status, 401);

    const crossOrigin = await postOwn({ sprintId, packetId, action: "claim" }, { ...authHeaders, origin: "http://evil.example" });
    assert.equal(crossOrigin.status, 403);
    assert.equal((await crossOrigin.json()).error, "cross_origin_forbidden");

    const invalid = await postOwn({ sprintId, packetId });
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).error, "invalid_request");

    const missingSprint = await postOwn({ sprintId: "sprint-nope", packetId, action: "claim" });
    assert.equal(missingSprint.status, 404);
    assert.equal((await missingSprint.json()).error, "sprint_not_found");

    const claim = await postOwn({ sprintId, packetId, action: "claim" });
    assert.equal(claim.status, 200, JSON.stringify(await claim.clone().json()));
    const claimBody = await claim.json();
    assert.equal(claimBody.ok, true);
    assert.equal(claimBody.changed, true);
    assert.equal(claimBody.owner, "owner@local");
    assert.equal(claimBody.entry.action, "claim");
    assert.equal(claimBody.entry.to, "owner@local");

    const conflict = await postOwn({ sprintId, packetId, action: "claim", by: "bob" });
    assert.equal(conflict.status, 409);
    assert.equal((await conflict.json()).code, "OWNERSHIP_CONFLICT");

    const assignMissingTo = await postOwn({ sprintId, packetId, action: "assign", by: "owner@local" });
    assert.equal(assignMissingTo.status, 400);
    assert.equal((await assignMissingTo.json()).code, "USAGE");

    const assign = await postOwn({ sprintId, packetId, action: "assign", to: "bob", by: "owner@local", note: "bob 负责这个包" });
    assert.equal(assign.status, 200);
    const assignBody = await assign.json();
    assert.equal(assignBody.previousOwner, "owner@local");
    assert.equal(assignBody.owner, "bob");

    const takeoverNoNote = await postOwn({ sprintId, packetId, action: "takeover", by: "carol" });
    assert.equal(takeoverNoNote.status, 400);
    assert.equal((await takeoverNoNote.json()).code, "TAKEOVER_NOTE_REQUIRED");

    const takeover = await postOwn({ sprintId, packetId, action: "takeover", by: "carol", note: "bob 离线，急需复核" });
    assert.equal(takeover.status, 200);
    const takeoverBody = await takeover.json();
    assert.equal(takeoverBody.previousOwner, "bob");
    assert.equal(takeoverBody.owner, "carol");

    const afterTakeover = await fetch(`${base}/api/tide/sprint?id=${sprintId}`, { headers: { authorization: "Bearer test" } });
    const afterPkt = (await afterTakeover.json()).selected.packets.find((p) => p.id === packetId);
    assert.equal(afterPkt.ownership.assignee, "carol");
    assert.equal(afterPkt.ownership.assignedBy, "carol");
    assert.equal(afterPkt.ownershipLog.length, 3);
    assert.deepEqual(afterPkt.ownershipLog.map((e) => e.action), ["claim", "assign", "takeover"]);

    const release = await postOwn({ sprintId, packetId, action: "release", by: "carol" });
    assert.equal(release.status, 200);
    const releaseBody = await release.json();
    assert.equal(releaseBody.owner, null);
    assert.equal(releaseBody.ownership, null);
    assert.equal(releaseBody.ownershipLog.length, 4);

    const savedRecord = JSON.parse(fs.readFileSync(recordPath, "utf8"));
    const savedPkt = savedRecord.packets.find((p) => p.id === packetId);
    assert.equal(savedPkt.ownership, null);
    assert.equal(savedPkt.ownershipLog.at(-1).action, "release");

    const frozen = await postOwn({ sprintId, packetId: "pkt-003", action: "claim" });
    assert.equal(frozen.status, 409);
    assert.equal((await frozen.json()).code, "PACKET_CLOSED");

    const hostedApp = express();
    hostedApp.use(express.json());
    registerSprintRoutes(hostedApp, { resolveUser: () => ({ email: "viewer@example.com" }) });
    const hostedServer = await new Promise((resolve) => {
      const s = hostedApp.listen(0, "127.0.0.1", () => resolve(s));
    });
    const hostedBase = `http://127.0.0.1:${hostedServer.address().port}`;
    try {
      const hostedGet = await fetch(`${hostedBase}/api/tide/sprint?id=${sprintId}`);
      const hostedBody = await hostedGet.json();
      assert.equal(hostedBody.capabilities.ownership, false);
      assert.equal(hostedBody.guide.ownership.enabled, false);
      const hostedPost = await fetch(`${hostedBase}/api/tide/sprint/ownership`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sprintId, packetId, action: "claim" }),
      });
      assert.equal(hostedPost.status, 404);
    } finally {
      await new Promise((resolve) => hostedServer.close(resolve));
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(fx.root, { recursive: true, force: true });
  }
});


test("POST /api/tide/sprint/notify is local-only and writes A2A audit + outbox via the shared kernel", async () => {
  const fx = makeFixture();
  const saved = {
    FACET_SPRINT_DIR: process.env.FACET_SPRINT_DIR,
    TIDE_DISPATCH_DIR: process.env.TIDE_DISPATCH_DIR,
    TIDE_SPRINT_SUPERVISOR_LOG: process.env.TIDE_SPRINT_SUPERVISOR_LOG,
  };
  process.env.FACET_SPRINT_DIR = fx.sprintDir;
  process.env.TIDE_DISPATCH_DIR = fx.dispatchDir;
  process.env.TIDE_SPRINT_SUPERVISOR_LOG = fx.supervisorLog;
  const sprintId = "sprint-20261228-010000";
  const packetId = "pkt-005";
  const recordPath = path.join(fx.sprintDir, `${sprintId}.json`);
  const receiver = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ result: { parts: [{ text: JSON.stringify({ schema: "tide-a2a-receipt/1", ackId: "ack-route", status: "accepted" }) }] } }));
  });
  await new Promise((resolve) => receiver.listen(0, "127.0.0.1", resolve));
  const receiverUrl = `http://127.0.0.1:${receiver.address().port}`;
  const record = JSON.parse(fs.readFileSync(recordPath, "utf8"));
  record.modePlugin = record.modePlugin || {};
  record.modePlugin.method = record.modePlugin.method || {};
  record.modePlugin.method.bindings = {
    a2a: {
      channel: "tide.sprint",
      endpoint: receiverUrl,
      notifyOn: ["packet_ready", "packet_integrated"],
    },
  };
  writeJson(recordPath, record);

  const app = express();
  app.use(express.json());
  registerSprintRoutes(app, {
    resolveUser: (req) => (req.headers.authorization === "Bearer test" ? { email: "owner@local" } : null),
    writeEnabled: true,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const authHeaders = { authorization: "Bearer test", "content-type": "application/json" };
  try {
    const read = await fetch(`${base}/api/tide/sprint?id=${sprintId}`, { headers: { authorization: "Bearer test" } });
    const readBody = await read.json();
    assert.equal(readBody.capabilities.notify, true);
    assert.equal(readBody.guide.notify.enabled, true);
    assert.equal(readBody.guide.notify.endpoint, "/api/tide/sprint/notify");

    const unauth = await fetch(`${base}/api/tide/sprint/notify`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sprintId, packetId, event: "packet_ready" }),
    });
    assert.equal(unauth.status, 401);
    const crossOrigin = await fetch(`${base}/api/tide/sprint/notify`, {
      method: "POST",
      headers: { ...authHeaders, origin: "http://evil.example" },
      body: JSON.stringify({ sprintId, packetId, event: "packet_ready" }),
    });
    assert.equal(crossOrigin.status, 403);
    const badEvent = await fetch(`${base}/api/tide/sprint/notify`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ sprintId, packetId, event: "not_an_event" }),
    });
    assert.equal(badEvent.status, 400);

    const notify = await fetch(`${base}/api/tide/sprint/notify`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ sprintId, packetId, event: "packet_ready" }),
    });
    assert.equal(notify.status, 200, JSON.stringify(await notify.clone().json()));
    const body = await notify.json();
    assert.equal(body.ok, true);
    assert.equal(body.delivered, true);
    assert.equal(body.notification.receipt.ackId, "ack-route");
    assert.equal(body.a2aLogCount, 1);
    const stored = JSON.parse(fs.readFileSync(recordPath, "utf8"));
    const pkt = stored.packets.find((p) => p.id === packetId);
    assert.equal(pkt.a2aLog[0].event, "packet_ready");
    assert.equal(pkt.a2aLog[0].receipt.ackId, "ack-route");
    assert.equal((pkt.a2aOutbox ?? []).length, 0);

    const hostedApp = express();
    hostedApp.use(express.json());
    registerSprintRoutes(hostedApp, { resolveUser: () => ({ email: "viewer@example.com" }) });
    const hostedServer = await new Promise((resolve) => {
      const s = hostedApp.listen(0, "127.0.0.1", () => resolve(s));
    });
    const hostedBase = `http://127.0.0.1:${hostedServer.address().port}`;
    try {
      const hostedGet = await fetch(`${hostedBase}/api/tide/sprint?id=${sprintId}`);
      const hostedBody = await hostedGet.json();
      assert.equal(hostedBody.capabilities.notify, false);
      assert.equal(hostedBody.guide.notify.enabled, false);
      const hostedPost = await fetch(`${hostedBase}/api/tide/sprint/notify`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sprintId, packetId, event: "packet_ready" }),
      });
      assert.equal(hostedPost.status, 404);
    } finally {
      await new Promise((resolve) => hostedServer.close(resolve));
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await new Promise((resolve) => receiver.close(resolve));
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(fx.root, { recursive: true, force: true });
  }
});

test("GET /api/tide/modes, recommend and local POST /api/tide/modes/use", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-modes-api-"));
  const dispatchDir = path.join(root, "dispatch");
  fs.mkdirSync(dispatchDir, { recursive: true });
  const saved = { TIDE_DISPATCH_DIR: process.env.TIDE_DISPATCH_DIR };
  process.env.TIDE_DISPATCH_DIR = dispatchDir;
  const repo = process.cwd();
  const app = express();
  app.use(express.json());
  const resolveUser = (req) => (req?.headers?.authorization === "Bearer test" ? { email: "admin@example.com" } : null);
  registerSprintRoutes(app, { resolveUser, writeEnabled: true });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { authorization: "Bearer test", "content-type": "application/json" };
  const q = `?repo=${encodeURIComponent(repo)}`;
  try {
    const unauth = await fetch(`${base}/api/tide/modes${q}`);
    assert.equal(unauth.status, 401);

    const catalogRes = await fetch(`${base}/api/tide/modes${q}`, { headers: { authorization: "Bearer test" } });
    assert.equal(catalogRes.status, 200);
    const catalog = await catalogRes.json();
    assert.equal(catalog.ok, true);
    assert.equal(catalog.schema, "tide-development-modes/1");
    assert.equal(catalog.active, null);
    assert.equal(catalog.capabilities.use, true);
    assert.ok(catalog.count >= 8, `expected >=8 modes, got ${catalog.count}`);
    const ids = catalog.modes.map((m) => m.id);
    for (const id of ["fast-sprint", "bdd", "tdd", "ddd", "discovery", "spec-driven", "hybrid", "solution-design"]) {
      assert.ok(ids.includes(id), `mode ${id} missing`);
    }
    const ddd = catalog.modes.find((m) => m.id === "ddd");
    assert.ok(ddd && ddd.abilityBinding && Array.isArray(ddd.abilityBinding.missingPacks));

    const recRes = await fetch(`${base}/api/tide/modes/recommend?goal=${encodeURIComponent("先做领域建模和限界上下文，再补行为验收")}&strategy=balanced&noHistory=1${q}`, { headers: { authorization: "Bearer test" } });
    assert.equal(recRes.status, 200);
    const rec = await recRes.json();
    assert.equal(rec.ok, true);
    assert.equal(rec.schema, "tide-mode-recommendation/1");
    assert.ok(Array.isArray(rec.candidates) && rec.candidates.length > 0);
    assert.ok(rec.recommended && rec.recommended.id);

    const cross = await fetch(`${base}/api/tide/modes/use`, {
      method: "POST",
      headers: { ...headers, origin: "http://evil.example" },
      body: JSON.stringify({ id: "ddd", repo }),
    });
    assert.equal(cross.status, 403);

    const bad = await fetch(`${base}/api/tide/modes/use`, {
      method: "POST",
      headers,
      body: JSON.stringify({ id: "not-a-mode", repo }),
    });
    assert.equal(bad.status, 404);

    const use = await fetch(`${base}/api/tide/modes/use`, {
      method: "POST",
      headers,
      body: JSON.stringify({ id: "ddd", repo }),
    });
    assert.equal(use.status, 200, JSON.stringify(await use.clone().json()));
    const useBody = await use.json();
    assert.equal(useBody.active, "ddd");
    assert.equal(fs.readFileSync(path.join(dispatchDir, "dev-mode"), "utf8").trim(), "ddd");

    const auto = await fetch(`${base}/api/tide/modes/use`, {
      method: "POST",
      headers,
      body: JSON.stringify({ id: "recommend", repo }),
    });
    assert.equal(auto.status, 200);
    const autoBody = await auto.json();
    assert.equal(autoBody.active, "auto");
    assert.equal(fs.readFileSync(path.join(dispatchDir, "dev-mode"), "utf8").trim(), "auto");

    const after = await (await fetch(`${base}/api/tide/modes${q}`, { headers: { authorization: "Bearer test" } })).json();
    assert.equal(after.active, "auto");

    const hosted = express();
    hosted.use(express.json());
    registerSprintRoutes(hosted, { resolveUser: (req) => (req?.headers?.authorization === "Bearer test" ? { email: "viewer@example.com" } : null) });
    const hostedServer = await new Promise((resolve) => {
      const s = hosted.listen(0, "127.0.0.1", () => resolve(s));
    });
    const hostedBase = `http://127.0.0.1:${hostedServer.address().port}`;
    try {
      const hostedCatalog = await (await fetch(`${hostedBase}/api/tide/modes${q}`, { headers: { authorization: "Bearer test" } })).json();
      assert.equal(hostedCatalog.capabilities.use, false);
      const hostedPost = await fetch(`${hostedBase}/api/tide/modes/use`, {
        method: "POST",
        headers,
        body: JSON.stringify({ id: "ddd", repo }),
      });
      assert.equal(hostedPost.status, 404);
    } finally {
      await new Promise((resolve) => hostedServer.close(resolve));
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (saved.TIDE_DISPATCH_DIR === undefined) delete process.env.TIDE_DISPATCH_DIR;
    else process.env.TIDE_DISPATCH_DIR = saved.TIDE_DISPATCH_DIR;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("mode experiment board API: read, start, fail-closed apply, stop, apply decision, hosted read-only", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-mode-exp-api-"));
  const dispatchDir = path.join(root, "dispatch");
  const sprintDir = path.join(root, "sprint");
  fs.mkdirSync(dispatchDir, { recursive: true });
  fs.mkdirSync(sprintDir, { recursive: true });
  const saved = { TIDE_DISPATCH_DIR: process.env.TIDE_DISPATCH_DIR, FACET_SPRINT_DIR: process.env.FACET_SPRINT_DIR };
  process.env.TIDE_DISPATCH_DIR = dispatchDir;
  process.env.FACET_SPRINT_DIR = sprintDir;
  fs.writeFileSync(path.join(sprintDir, "sprint-stats-seed.json"), JSON.stringify({
    sprintId: "sprint-stats-seed",
    mode: "bdd",
    packets: [{ id: "p1", status: "integrated", attempts: 1 }],
  }));
  const repo = process.cwd();
  const resolveUser = (req) => (req?.headers?.authorization === "Bearer test" ? { email: "admin@example.com" } : null);
  const app = express();
  app.use(express.json());
  registerSprintRoutes(app, { resolveUser, writeEnabled: true });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const auth = { authorization: "Bearer test" };
  const headers = { ...auth, "content-type": "application/json" };
  try {
    assert.equal((await fetch(`${base}/api/tide/modes/experiments`)).status, 401);

    const initial = await (await fetch(`${base}/api/tide/modes/experiments`, { headers: auth })).json();
    assert.equal(initial.ok, true);
    assert.equal(initial.viewSchema, "tide-mode-experiments-view/1");
    assert.equal(initial.capabilities.write, true);
    assert.equal(initial.activeExperimentId, null);
    assert.deepEqual(initial.experiments, []);

    const cross = await fetch(`${base}/api/tide/modes/experiments/start`, {
      method: "POST",
      headers: { ...headers, origin: "http://evil.example" },
      body: JSON.stringify({ id: "exp-cross", modes: "bdd:1,tdd:1", repo }),
    });
    assert.equal(cross.status, 403);
    const missingModes = await fetch(`${base}/api/tide/modes/experiments/start`, {
      method: "POST",
      headers,
      body: JSON.stringify({ id: "exp-missing", repo }),
    });
    assert.equal(missingModes.status, 400);
    const badMode = await fetch(`${base}/api/tide/modes/experiments/start`, {
      method: "POST",
      headers,
      body: JSON.stringify({ id: "exp-bad", modes: "bdd:1,nope:1", repo }),
    });
    assert.equal(badMode.status, 404);

    const start = await fetch(`${base}/api/tide/modes/experiments/start`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        id: "exp-board-1",
        modes: "bdd:1,tdd:1",
        goal: "对比 BDD 与 TDD",
        minSamples: 2,
        fallbackMode: "fast-sprint",
        activate: true,
        repo,
      }),
    });
    assert.equal(start.status, 200, JSON.stringify(await start.clone().json()));
    const startBody = await start.json();
    assert.equal(startBody.ok, true);
    assert.equal(startBody.experimentId, "exp-board-1");
    assert.equal(startBody.activated, true);
    assert.equal(startBody.active, "auto");
    assert.equal(fs.readFileSync(path.join(dispatchDir, "dev-mode"), "utf8").trim(), "auto");
    assert.ok(fs.existsSync(path.join(dispatchDir, "mode-experiments.json")));

    const statsUnauth = await fetch(`${base}/api/tide/modes/stats`);
    assert.equal(statsUnauth.status, 401);
    const statsRes = await fetch(`${base}/api/tide/modes/stats`, { headers: auth });
    assert.equal(statsRes.status, 200);
    const statsBody = await statsRes.json();
    assert.equal(statsBody.ok, true);
    assert.equal(statsBody.schema, "tide-mode-stats/1");
    assert.equal(statsBody.totalSprints, 1);
    assert.equal(statsBody.modes.bdd.packets, 1);
    assert.equal(statsBody.modes.bdd.completed, 1);
    assert.equal(statsBody.modes.bdd.completionRate, 1);

    const reportUnauth = await fetch(`${base}/api/tide/modes/experiments/report?id=exp-board-1`);
    assert.equal(reportUnauth.status, 401);
    const reportRes = await fetch(`${base}/api/tide/modes/experiments/report?id=exp-board-1&download=1`, { headers: auth });
    assert.equal(reportRes.status, 200);
    assert.match(reportRes.headers.get("content-disposition") || "", /attachment; filename="tide-mode-experiment-report-exp-board-1\.json"/);
    const reportBody = await reportRes.json();
    assert.equal(reportBody.schema, "tide-mode-experiment-report/1");
    assert.equal(reportBody.experimentId, "exp-board-1");
    assert.equal(reportBody.status, "running");
    assert.equal(reportBody.goal, "对比 BDD 与 TDD");
    const reportMissing = await fetch(`${base}/api/tide/modes/experiments/report?id=no-such-exp`, { headers: auth });
    assert.equal(reportMissing.status, 404);

    const mid = await (await fetch(`${base}/api/tide/modes/experiments`, { headers: auth })).json();
    assert.equal(mid.active, "auto");
    assert.equal(mid.activeExperimentId, "exp-board-1");
    assert.equal(mid.experiments.length, 1);
    assert.equal(mid.experiments[0].status, "running");
    assert.equal(mid.experiments[0].variants.length, 2);

    const earlyApply = await fetch(`${base}/api/tide/modes/experiments/apply`, {
      method: "POST",
      headers,
      body: JSON.stringify({ id: "exp-board-1", repo }),
    });
    assert.equal(earlyApply.status, 409);
    const earlyBody = await earlyApply.json();
    assert.equal(earlyBody.code, "MODE_EXPERIMENT_NO_DECISION");

    const stop = await fetch(`${base}/api/tide/modes/experiments/stop`, {
      method: "POST",
      headers,
      body: JSON.stringify({ id: "exp-board-1", note: "board stop" }),
    });
    assert.equal(stop.status, 200);
    const stopBody = await stop.json();
    assert.equal(stopBody.status, "stopped");
    assert.equal(stopBody.activeExperimentId, null);
    assert.equal(fs.readFileSync(path.join(dispatchDir, "dev-mode"), "utf8").trim(), "auto");

    const second = await fetch(`${base}/api/tide/modes/experiments/start`, {
      method: "POST",
      headers,
      body: JSON.stringify({ id: "exp-board-2", modes: [{ mode: "bdd", weight: 1 }, { mode: "tdd", weight: 1 }], repo }),
    });
    assert.equal(second.status, 200);
    const secondBody = await second.json();
    assert.equal(secondBody.activated, undefined);

    const expFile = path.join(dispatchDir, "mode-experiments.json");
    const state = JSON.parse(fs.readFileSync(expFile, "utf8"));
    state.experiments["exp-board-2"].status = "stopped";
    state.experiments["exp-board-2"].stoppedAt = new Date().toISOString();
    state.experiments["exp-board-2"].stoppedReason = "seeded";
    state.experiments["exp-board-2"].result = {
      schema: "tide-mode-experiment-result/1",
      experimentId: "exp-board-2",
      kind: "prefer",
      decision: "tdd",
      winner: "tdd",
      message: "seeded prefer",
      decidedAt: new Date().toISOString(),
    };
    state.activeExperimentId = null;
    fs.writeFileSync(expFile, JSON.stringify(state, null, 2) + "\n");

    const apply = await fetch(`${base}/api/tide/modes/experiments/apply`, {
      method: "POST",
      headers,
      body: JSON.stringify({ id: "exp-board-2", repo }),
    });
    assert.equal(apply.status, 200, JSON.stringify(await apply.clone().json()));
    const applyBody = await apply.json();
    assert.equal(applyBody.ok, true);
    assert.equal(applyBody.decision, "tdd");
    assert.equal(applyBody.applied, true);
    assert.equal(applyBody.active, "tdd");
    assert.equal(fs.readFileSync(path.join(dispatchDir, "dev-mode"), "utf8").trim(), "tdd");

    const hosted = express();
    hosted.use(express.json());
    registerSprintRoutes(hosted, { resolveUser });
    const hostedServer = await new Promise((resolve) => {
      const s = hosted.listen(0, "127.0.0.1", () => resolve(s));
    });
    const hostedBase = `http://127.0.0.1:${hostedServer.address().port}`;
    try {
      const hostedRead = await (await fetch(`${hostedBase}/api/tide/modes/experiments`, { headers: auth })).json();
      assert.equal(hostedRead.capabilities.write, false);
      const hostedStart = await fetch(`${hostedBase}/api/tide/modes/experiments/start`, {
        method: "POST",
        headers,
        body: JSON.stringify({ id: "exp-hosted", modes: "bdd:1,tdd:1", repo }),
      });
      assert.equal(hostedStart.status, 404);
    } finally {
      await new Promise((resolve) => hostedServer.close(resolve));
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("POST /api/tide/monitor/ack acknowledges and clears local alerts with same-origin auth", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-monitor-ack-"));
  const saved = {
    FACET_SPRINT_DIR: process.env.FACET_SPRINT_DIR,
    TIDE_DISPATCH_DIR: process.env.TIDE_DISPATCH_DIR,
    TIDE_ALERT_STATE_FILE: process.env.TIDE_ALERT_STATE_FILE,
  };
  process.env.FACET_SPRINT_DIR = path.join(root, "sprint");
  process.env.TIDE_DISPATCH_DIR = path.join(root, "dispatch");
  process.env.TIDE_ALERT_STATE_FILE = path.join(root, "alert-acks.json");
  const app = express();
  app.use(express.json());
  registerSprintRoutes(app, {
    resolveUser: (req) => (req.headers.authorization === "Bearer test" ? { email: "owner@local" } : null),
    writeEnabled: true,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { authorization: "Bearer test", "content-type": "application/json" };
  try {
    const unauth = await fetch(`${base}/api/tide/monitor/ack`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "ack", id: "LOW_VERIFIED_COMPLETION:fast-sprint" }),
    });
    assert.equal(unauth.status, 401);

    const crossOrigin = await fetch(`${base}/api/tide/monitor/ack`, {
      method: "POST",
      headers: { ...headers, origin: "http://evil.example" },
      body: JSON.stringify({ action: "ack", id: "LOW_VERIFIED_COMPLETION:fast-sprint" }),
    });
    assert.equal(crossOrigin.status, 403);

    const invalid = await fetch(`${base}/api/tide/monitor/ack`, {
      method: "POST",
      headers,
      body: JSON.stringify({ action: "ack" }),
    });
    assert.equal(invalid.status, 400);

    const ack = await fetch(`${base}/api/tide/monitor/ack`, {
      method: "POST",
      headers,
      body: JSON.stringify({ action: "ack", id: "LOW_VERIFIED_COMPLETION:fast-sprint", hours: 24, note: "看板确认" }),
    });
    assert.equal(ack.status, 200);
    const ackBody = await ack.json();
    assert.equal(ackBody.ok, true);
    assert.equal(ackBody.ack.alertId, "LOW_VERIFIED_COMPLETION:fast-sprint");
    const state = JSON.parse(fs.readFileSync(process.env.TIDE_ALERT_STATE_FILE, "utf8"));
    assert.equal(state.acks["LOW_VERIFIED_COMPLETION:fast-sprint"].note, "看板确认");

    const unack = await fetch(`${base}/api/tide/monitor/ack`, {
      method: "POST",
      headers,
      body: JSON.stringify({ action: "unack", id: "LOW_VERIFIED_COMPLETION:fast-sprint" }),
    });
    assert.equal(unack.status, 200);
    assert.equal((await unack.json()).removed, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("POST /api/tide/monitor/notify requires same-origin auth and reports notification receipt", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-monitor-notify-"));
  const saved = {
    FACET_SPRINT_DIR: process.env.FACET_SPRINT_DIR,
    TIDE_DISPATCH_DIR: process.env.TIDE_DISPATCH_DIR,
    TIDE_ALERT_NOTIFY_FILE: process.env.TIDE_ALERT_NOTIFY_FILE,
    TIDE_ALERT_NOTIFY_DISABLE_PG: process.env.TIDE_ALERT_NOTIFY_DISABLE_PG,
  };
  process.env.FACET_SPRINT_DIR = path.join(root, "sprint");
  process.env.TIDE_DISPATCH_DIR = path.join(root, "dispatch");
  process.env.TIDE_ALERT_NOTIFY_FILE = path.join(root, "alert-notifications.json");
  process.env.TIDE_ALERT_NOTIFY_DISABLE_PG = "1";
  const app = express();
  app.use(express.json());
  registerSprintRoutes(app, {
    resolveUser: (req) => (req.headers.authorization === "Bearer test" ? { email: "owner@local" } : null),
    writeEnabled: true,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { authorization: "Bearer test", "content-type": "application/json" };
  try {
    const unauth = await fetch(`${base}/api/tide/monitor/notify`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(unauth.status, 401);
    const crossOrigin = await fetch(`${base}/api/tide/monitor/notify`, { method: "POST", headers: { ...headers, origin: "http://evil.example" }, body: "{}" });
    assert.equal(crossOrigin.status, 403);
    const out = await fetch(`${base}/api/tide/monitor/notify`, { method: "POST", headers, body: JSON.stringify({ channels: ["webhook"], hours: 6 }) });
    assert.equal(out.status, 200);
    const body = await out.json();
    assert.equal(body.ok, true);
    assert.equal(body.schema, "tide-alert-notifications/1");
    assert.equal(body.backend, "file");
    assert.equal(typeof body.sent, "number");
    assert.equal(typeof body.skipped, "number");
    assert.equal(typeof body.failed, "number");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
});
