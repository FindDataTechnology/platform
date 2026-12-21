// tide-slot-hour-window-fallback：槽位按小时窗选 harness（纯规则 + slot-worker 真计数）。
// Run: node --test scripts/test-slot-hour-window-fallback.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { pickHarnessForWindow } from "../lib/harness-ladder.js";
import { harnessForSpawn } from "./tide-slot-worker.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-slot-hour-window-"));
process.env.FACET_HOME = dir;

function writeConfig(doc) {
  const file = path.join(dir, `harness-${Math.random().toString(36).slice(2)}.json`);
  fs.writeFileSync(file, JSON.stringify({
    schema: "facet-harness-config/v1",
    priority: ["doubao-cdp", "doubao-acp", "codex-acp"],
    limits: {
      perHarnessPerHour: { "doubao-cdp": 140, "doubao-acp": 140, "codex-acp": "unlimited" },
    },
    ...doc,
  }, null, 2));
  return file;
}

function fixture({ counts = {}, now = 1_800_000_000_000 } = {}) {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE session_budget (agent TEXT, opened_at INTEGER, closed_at INTEGER)");
  const ins = db.prepare("INSERT INTO session_budget (agent, opened_at, closed_at) VALUES (?, ?, NULL)");
  for (const [agent, n] of Object.entries(counts)) {
    for (let i = 0; i < n; i++) ins.run(agent, now - 1000 - i);
  }
  const sqlQuery = (q) => db.prepare(q).raw().all().map(([agent, n]) => `${agent}|${n}`);
  return { db, sqlQuery, now: () => now };
}

const ALL_CREDS = { "doubao-cdp": true, "doubao-acp": true, "codex-acp": true };

test("A1 小时窗 nearFull（cap-2）→ 槽位切到下一个 priority harness", async () => {
  const cfg = writeConfig({});
  const fx = fixture({ counts: { "doubao-cdp": 138, "doubao-acp": 0, "codex-acp": 0 } });
  const harness = await harnessForSpawn({
    env: { FACET_HARNESS_CONFIG: cfg, FACET_HOME: dir, PATH: process.env.PATH },
    sqlQuery: fx.sqlQuery,
    now: fx.now,
    creds: ALL_CREDS,
  });
  assert.equal(harness, "doubao-acp", "cdp 138/140（>= cap-2）必须切 doubao-acp");
  fx.db.close();
});

test("A1b cdp 137/140 仍未 nearFull（< cap-2）→ 保持 primary", async () => {
  const cfg = writeConfig({});
  const fx = fixture({ counts: { "doubao-cdp": 137 } });
  const harness = await harnessForSpawn({
    env: { FACET_HARNESS_CONFIG: cfg, FACET_HOME: dir, PATH: process.env.PATH },
    sqlQuery: fx.sqlQuery,
    now: fx.now,
    creds: ALL_CREDS,
  });
  assert.equal(harness, "doubao-cdp");
  fx.db.close();
});

test("A2 FACET_HARNESS 显式覆盖最高（不读配置/台账）", async () => {
  const harness = await harnessForSpawn({
    env: { FACET_HARNESS: "custom-lane", FACET_HARNESS_CONFIG: "/nonexistent", PATH: process.env.PATH },
    sqlQuery: () => { throw new Error("should not query"); },
  });
  assert.equal(harness, "custom-lane");
});

test("A3 备胎无窗/无凭据 → 回 primary（诚实拒派，不乱切）", async () => {
  const cfg = writeConfig({});
  const fx = fixture({ counts: { "doubao-cdp": 140, "doubao-acp": 139, "codex-acp": 0 } });
  const noCodex = await harnessForSpawn({
    env: { FACET_HARNESS_CONFIG: cfg, FACET_HOME: dir, PATH: process.env.PATH },
    sqlQuery: fx.sqlQuery,
    now: fx.now,
    creds: { "doubao-cdp": true, "doubao-acp": true, "codex-acp": false },
  });
  assert.equal(noCodex, "doubao-cdp", "doubao-acp 也满窗、codex 无凭据 → 回 primary");
  // codex-acp 若凭据可见且 unlimited，则正确切 codex-acp
  const withCodex = await harnessForSpawn({
    env: { FACET_HARNESS_CONFIG: cfg, FACET_HOME: dir, PATH: process.env.PATH },
    sqlQuery: fx.sqlQuery,
    now: fx.now,
    creds: ALL_CREDS,
  });
  assert.equal(withCodex, "codex-acp");
  fx.db.close();
});

test("A4 旧别名（doubao/claude）配置与 canonical 台账计数对齐", async () => {
  const cfg = writeConfig({
    priority: ["doubao", "claude"],
    limits: { perHarnessPerHour: { doubao: 140, claude: "unlimited" } },
  });
  const fx = fixture({ counts: { "doubao-cdp": 139 } });
  const harness = await harnessForSpawn({
    env: { FACET_HARNESS_CONFIG: cfg, FACET_HOME: dir, PATH: process.env.PATH },
    sqlQuery: fx.sqlQuery,
    now: fx.now,
    creds: { "doubao-cdp": true, "claude-acp": true },
  });
  assert.equal(harness, "claude-acp");
  fx.db.close();
});

test("pickHarnessForWindow: cap<=2 / unlimited / creds 判定", () => {
  assert.equal(pickHarnessForWindow({
    primary: "a",
    priority: ["b"],
    perHourFor: { a: 2, b: 10 },
    openedInWindow: { a: 2, b: 0 },
    creds: { b: true },
  }), "b", "cap=2 时 opened 到 2 算满");
  assert.equal(pickHarnessForWindow({
    primary: "a",
    priority: ["b"],
    perHourFor: { a: "unlimited", b: "unlimited" },
    openedInWindow: { a: 9999, b: 0 },
    creds: { b: true },
  }), "a", "unlimited 永不 nearFull");
  assert.equal(pickHarnessForWindow({
    primary: "a",
    priority: ["b"],
    perHourFor: { a: 10, b: 10 },
    openedInWindow: { a: 9, b: 0 },
    creds: { b: false },
  }), "a", "无凭据不切");
});

test.after(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});