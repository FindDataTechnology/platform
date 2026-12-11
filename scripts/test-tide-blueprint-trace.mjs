// story→implementation trace: the join the debugging question needed.
//
// WHY (2026-12-11, user): "一个蓝图可能涉及多个 acp 会话，有机制包含他们的关系
// 吗？调试的时候需要知道到底一个蓝图是怎么实现的。" The data was all there
// (story.changes → task_ledger.change_id → session_budget.task_id) but no read
// face stitched it together; answering took three hand-written SQL joins.
//
// Run: node --test scripts/test-tide-blueprint-trace.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

test("traceStory: story → changes → tasks → sessions, joined from a real ledger", async () => {
  const { traceStory, formatTrace } = await import("../scripts/tide-blueprint.mjs");
  const Database = require("better-sqlite3");
  const dir = mkdtempSync(path.join(tmpdir(), "trace-"));
  const file = path.join(dir, "tide.db");
  try {
    const db = new Database(file);
    db.exec(`
      CREATE TABLE task_ledger(task_id TEXT, wave_id TEXT, change_id TEXT, status TEXT);
      CREATE TABLE session_budget(session_id TEXT PRIMARY KEY, task_id TEXT, parent_id TEXT, agent TEXT, opened_at INTEGER, closed_at INTEGER);
      CREATE TABLE task_events(id INTEGER PRIMARY KEY, task_id TEXT, kind TEXT, detail TEXT, at INTEGER);
    `);
    db.prepare("INSERT INTO task_ledger VALUES(?,?,?,?)").run("t1", "w1", "change-a", "done");
    db.prepare("INSERT INTO task_ledger VALUES(?,?,?,?)").run("t2", "w1", "change-b", "ready");
    db.prepare("INSERT INTO session_budget VALUES(?,?,?,?,?,?)").run("s1", "t1", null, "doubao", 1000, 601000);
    db.prepare("INSERT INTO session_budget VALUES(?,?,?,?,?,?)").run("s2", "t2", "s1", "doubao", 2000, null);
    db.prepare("INSERT INTO task_events(task_id,kind,detail,at) VALUES(?,?,?,?)").run("t1", "task.gate", "{}", 900);
    db.close();

    const story = {
      id: "us-demo",
      title: "demo story",
      verdict: "ready",
      changes: [{ changeId: "change-a", gateVerdict: "pass", failingChecks: [] }, { changeId: "change-b", gateVerdict: null, failingChecks: ["ci"] }],
      scenarios: [{ id: "a1" }, { id: "a2" }],
    };
    const trace = traceStory(story, { dbPath: file });
    assert.equal(trace.ledger, "read");
    assert.equal(trace.changes.length, 2);
    const a = trace.changes.find((c) => c.changeId === "change-a");
    assert.equal(a.tasks[0].taskId, "t1");
    assert.equal(a.tasks[0].sessions[0].sessionId, "s1");
    assert.equal(a.tasks[0].sessions[0].agent, "doubao");
    assert.ok(a.tasks[0].recentEvents.some((e) => e.kind === "task.gate"));

    const text = formatTrace(trace);
    assert.match(text, /us-demo/);
    assert.match(text, /session s1/);
    assert.match(text, /10min/, "duration computed from opened/closed");

    // A missing ledger degrades honestly — never a fabricated trace.
    const missing = traceStory(story, { dbPath: path.join(dir, "nope.db") });
    assert.equal(missing.ledger, "unavailable");
    assert.equal(missing.changes.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("traceStory: a story with no changes returns the story block only", async () => {
  const { traceStory } = await import("../scripts/tide-blueprint.mjs");
  const trace = traceStory({ id: "us-orphan", title: "t", verdict: "draft", changes: [], scenarios: [] }, { dbPath: "/nonexistent" });
  assert.equal(trace.story.id, "us-orphan");
  assert.deepEqual(trace.changes, []);
});
