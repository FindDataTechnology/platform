import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  decideSupervisorAction,
  parseSupervisorScript,
  sprintLifecycleBusy,
} from "../scripts/tide-sprint-supervisor-guard.mjs";

const OLD = path.join(path.sep, "runtime", "releases", "oldsha", "scripts", "tide-sprint-supervisor.mjs");
const NEW = path.join(path.sep, "runtime", "releases", "newsha", "scripts", "tide-sprint-supervisor.mjs");

test("guard: same-release live supervisor is kept even while sprint is busy", () => {
  assert.equal(parseSupervisorScript(`/opt/homebrew/bin/node ${OLD}`), OLD);
  assert.equal(
    decideSupervisorAction({ pid: 100, isAlive: () => true, command: `/opt/homebrew/bin/node ${OLD}`, desiredScript: OLD, busy: true }),
    "keep",
  );
});

test("guard: cross-release supervisor is deferred while sprint busy, replaced once idle", () => {
  const args = { pid: 100, isAlive: () => true, command: `/opt/homebrew/bin/node ${OLD}`, desiredScript: NEW };
  assert.equal(decideSupervisorAction({ ...args, busy: true }), "defer", "不能打断在跑的 sprint");
  assert.equal(decideSupervisorAction({ ...args, busy: false }), "replace", "sprint 排空后才换新 release");
});

test("guard: dead pid / unrelated pid command spawns a fresh supervisor", () => {
  assert.equal(decideSupervisorAction({ pid: 0, isAlive: () => false, command: "", desiredScript: NEW, busy: true }), "spawn");
  assert.equal(decideSupervisorAction({ pid: 100, isAlive: () => true, command: "/usr/bin/sleep 100", desiredScript: NEW, busy: true }), "spawn");
});

test("guard: lifecycle busy treats live running loop and live runner record as busy; stale/missing heartbeat alone is not", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sprint-guard-busy-"));
  try {
    const now = 1798840000000;
    fs.writeFileSync(path.join(dir, "sprint.heartbeat"), JSON.stringify({
      at: now - 5000, phase: "running", slotBudget: { running: 0 }, runners: [{ runId: "run-a", pid: 42 }],
    }));
    assert.equal(sprintLifecycleBusy({ dispatchDir: dir, now, isAlive: (pid) => pid === 42 }).busy, true);

    fs.writeFileSync(path.join(dir, "sprint.heartbeat"), JSON.stringify({
      at: now - 10 * 60 * 1000, phase: "running", slotBudget: { running: 18 }, runners: [{ runId: "run-a", pid: 99 }],
    }));
    assert.equal(sprintLifecycleBusy({ dispatchDir: dir, now, isAlive: () => true }).busy, false, "stale heartbeat with no live runner record is not busy");

    fs.writeFileSync(path.join(dir, "sprint-runner.json"), JSON.stringify({ pid: 43 }));
    assert.equal(sprintLifecycleBusy({ dispatchDir: dir, now, isAlive: (pid) => pid === 43 }).busy, true, "live runner pid fallback keeps supervisor pinned");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
