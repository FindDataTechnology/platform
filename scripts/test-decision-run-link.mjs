// object-lens-foundation 2.1/2.2/2.3: the ONLY writes in this change are the
// two nullable attribution columns, stamped at the existing escalate/report
// seams. Pre-change rows stay NULL; merge never rewrites the first attribution.
// Run: node --test scripts/test-decision-run-link.mjs
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import express from "express";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "object-lens-"));
process.env.CRON_STORAGE_PATH = tmpRoot;
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.PLATFORM_DATA_DIR = tmpRoot;
process.env.DSH_HOME = path.join(tmpRoot, "dsh");
fs.mkdirSync(process.env.DSH_HOME, { recursive: true });

const cron = await import("../cron.js");
const { initDb } = await import("../db.js");
const { createFleetDatabase, setFleetDatabase } = await import("../server/routes/fleets-db.js");
const { createFleetRoutes } = await import("../server/routes/fleets.js");

await initDb();

let fleetDb;
let fileSeq = 0;
beforeEach(() => {
  fleetDb = createFleetDatabase({ file: path.join(tmpRoot, `fleets-${fileSeq++}.db`) });
  setFleetDatabase(fleetDb);
});

test.after(async () => {
  cron.shutdown?.();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

function fixtureFleet(db) {
  return db.createFleet({
    id: `fleet_${Math.random().toString(36).slice(2, 8)}`,
    name: "对象层测试队",
    ownerEmail: "owner@test",
  });
}

function fixtureMember(db, fleetId) {
  return db.createMember({
    id: `m_${Math.random().toString(36).slice(2, 8)}`,
    fleetId,
    title: "内容部",
    targetKind: "persona",
    targetId: "persona-content",
    kpiSlots: [{ key: "sales_week" }],
    cadence: { cron: "0 3 1 1 *", tz: null, promptTemplate: "巡视", enabled: true },
  });
}

async function startServer(turnOf) {
  const app = express();
  app.use(express.json());
  const ctx = {
    authEnabled: false,
    cellUserEmail: "owner@test",
    fleetTurnLedger: {
      openTurns: () => {
        const turn = typeof turnOf === "function" ? turnOf() : turnOf;
        return turn ? [turn] : [];
      },
      lookupByToken: () => null,
    },
  };
  createFleetRoutes(app, ctx);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (route, body) =>
    fetch(`${base}${route}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
  return { server, call };
}

const options = [{ value: "now", label: "立即发布" }, { value: "fri", label: "周五发布" }];

test("2.1 migration adds both nullable columns and is idempotent across boots", () => {
  const file = path.join(tmpRoot, `migrate-${Date.now()}.db`);
  for (let boot = 0; boot < 2; boot++) {
    const db = createFleetDatabase({ file });
    for (const table of ["decision_items", "member_reports"]) {
      const columns = Object.fromEntries(db.db.prepare(`PRAGMA table_info(${table})`).all().map((c) => [c.name, c]));
      for (const name of ["run_id", "turn_id"]) {
        assert.equal(columns[name]?.type, "TEXT", `${table}.${name} exists after boot ${boot}`);
        assert.equal(columns[name].notnull, 0, `${table}.${name} is nullable`);
        assert.equal(columns[name].dflt_value, null, `${table}.${name} has no default`);
      }
    }
    assert.ok(db.db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_decision_items_run'").get());
    assert.ok(db.db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_member_reports_run'").get());
    db.close();
  }
  // Old rows (written without the new columns) keep NULL.
  const db = createFleetDatabase({ file });
  const fleet = fixtureFleet(db);
  const member = fixtureMember(db, fleet.id);
  const d = db.appendDecision({ id: `d_old_${Date.now()}`, fleetId: fleet.id, memberId: member.id, question: "旧行", options });
  const r = db.appendReport({ id: `r_old_${Date.now()}`, fleetId: fleet.id, memberId: member.id, summary: "旧报数" });
  assert.equal(db.getDecision(d.id).runId, null);
  assert.equal(db.getDecision(d.id).turnId, null);
  assert.equal(db.getReport(r.id).runId, null);
  assert.equal(db.getReport(r.id).turnId, null);
  db.close();
});

test("2.2 turn-attributed escalate stamps run+turn; non-turn path stays NULL", async () => {
  const fleet = fixtureFleet(fleetDb);
  const member = fixtureMember(fleetDb, fleet.id);
  const turn = {
    fleetId: fleet.id, memberId: member.id, runId: "run_turn_a", turnId: "turn_a",
    parentTurnId: null, edgeKind: "root", startedAt: Date.now(),
  };
  const { server, call } = await startServer(turn);
  try {
    const r = await call("/api/fleets/escalate", { question: "本周视频是否提前发布", options, severity: "high" });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const item = fleetDb.getDecision(r.body.itemId);
    assert.equal(item.runId, "run_turn_a");
    assert.equal(item.turnId, "turn_a");

    // Same member, but attribution comes from the self-report coordinate with
    // no turn handle — the honest non-turn path writes NULL.
    const noTurn = await call("/api/fleets/escalate", {
      question: "无回合来源的问题", options, severity: "normal",
      selfIdentity: { fleetId: fleet.id, memberId: member.id, persona: "persona-content" },
    });
    assert.equal(noTurn.status, 201, JSON.stringify(noTurn.body));
    const item2 = fleetDb.getDecision(noTurn.body.itemId);
    assert.equal(item2.runId, null);
    assert.equal(item2.turnId, null);
  } finally {
    server.close();
  }
});

test("2.3 report stamps run only; merge preserves the first item's run/turn", async () => {
  const fleet = fixtureFleet(fleetDb);
  const member = fixtureMember(fleetDb, fleet.id);
  const turn = {
    fleetId: fleet.id, memberId: member.id, runId: "run_report_a", turnId: "turn_report_a",
    parentTurnId: null, edgeKind: "root", startedAt: Date.now(),
  };
  let currentTurn = turn;
  const { server, call } = await startServer(() => currentTurn);
  try {
    const rep = await call("/api/fleets/report", { summary: "本周销售", metrics: { sales_week: { value: "$309" } } });
    assert.equal(rep.status, 201, JSON.stringify(rep.body));
    const report = fleetDb.getReport(rep.body.reportId);
    assert.equal(report.runId, "run_report_a");
    assert.equal(report.turnId, null, "report lane only needs the run edge");

    const noTurnRep = await call("/api/fleets/report", {
      summary: "无回合来源的报数", metrics: { sales_week: { value: "$1" } },
      selfIdentity: { fleetId: fleet.id, memberId: member.id, persona: "persona-content" },
    });
    assert.equal(noTurnRep.status, 201, JSON.stringify(noTurnRep.body));
    assert.equal(fleetDb.getReport(noTurnRep.body.reportId).runId, null);

    const first = await call("/api/fleets/escalate", { question: "归并不改写既有执行的关联标识", options, severity: "high" });
    assert.equal(first.status, 201);
    const firstRow = fleetDb.getDecision(first.body.itemId);
    assert.equal(firstRow.runId, "run_report_a");

    // A later escalation from a DIFFERENT run merges into the same open item.
    currentTurn = { ...turn, runId: "run_later", turnId: "turn_later" };
    const second = await call("/api/fleets/escalate", { question: "归并不改写既有执行的关联标识", options, severity: "high" });
    assert.equal(second.status, 200);
    assert.equal(second.body.merged, true);
    assert.equal(second.body.itemId, firstRow.id);
    const merged = fleetDb.getDecision(firstRow.id);
    assert.equal(merged.runId, "run_report_a", "first association is a fact; merge is not a new execution");
    assert.equal(merged.turnId, "turn_report_a");
  } finally {
    server.close();
  }
});
