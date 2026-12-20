// ── Budget slot discipline tests (tide-budget-slot-discipline 1.1) ──────────
//
// Core invariant: open sessions == running cards + this-run admitted-but-not-
// settled cards. Queued (offered-not-started) cards must NOT inflate live count.
// Pre-check is read-only; admitSession runs exactly once per card at dispatch.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { precheckBudgetSlot } from "./tide-run-backlog.mjs";

describe("precheckBudgetSlot (pure logic)", () => {
  test("3 cards serial, 1 slot free → first canTake, then admittedWaiting blocks", () => {
    const maxLive = 3;
    // sim: 2 already live in DB, maxLive=3 → 1 free
    const live = 2;
    const admittedWaiting = new Set();
    const first = precheckBudgetSlot({ live, maxLive, admittedWaiting });
    assert.equal(first.canTake, true);
    assert.equal(first.remaining, 1);

    // first card passed precheck, now in admittedWaiting
    admittedWaiting.add("card-1");
    const second = precheckBudgetSlot({ live, maxLive, admittedWaiting });
    assert.equal(second.canTake, false);
    assert.equal(second.remaining, 0);
  });

  test("max-live-ses saturated → canTake false", () => {
    const result = precheckBudgetSlot({ live: 11, maxLive: 11, admittedWaiting: new Set() });
    assert.equal(result.canTake, false);
    assert.equal(result.remaining, 0);
  });

  test("admittedWaiting accounts for pre-admitted cards", () => {
    // 5 live in DB, maxLive=11 → 6 free. But 5 passed precheck.
    const live = 5;
    const maxLive = 11;
    const admittedWaiting = new Set(["a", "b", "c", "d", "e"]);
    const result = precheckBudgetSlot({ live, maxLive, admittedWaiting });
    assert.equal(result.canTake, true);
    assert.equal(result.remaining, 1);
  });

  test("no waiting cards → full free slots available", () => {
    const result = precheckBudgetSlot({ live: 0, maxLive: 11, admittedWaiting: new Set() });
    assert.equal(result.canTake, true);
    assert.equal(result.remaining, 11);
  });
});

describe("integration: slot discipline with real DB", () => {
  test("open sessions == running cards + admittedWaiting (no inflation)", async () => {
    // Load the real wave-ledger with a temp DB
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "budget-slot-"));
    const dbPath = path.join(dir, "tide.db");
    process.env.TIDE_DB = dbPath;

    const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
    const m = await import(path.join(REPO, "lib", "wave-ledger.js"));
    m.configureWaveLedgerDb(dbPath);

    const w = m.createWave({ capacity: 3 });
    // Create 3 tasks
    for (let i = 0; i < 3; i++) {
      m.createTask({
        taskId: `t-slot-${i}`,
        waveId: w.waveId,
        changeId: `change-slot-${i}`,
        repo: dir,
        baseSha: "abc",
        branch: "b",
        fileWhitelist: ["./"],
        acceptance: [{ id: "ok", kind: "file-contains", target: "x", expect: "y" }],
        card: { schema: "run-card/1" },
      });
      m.offerTask(`t-slot-${i}`);
    }

    // Simulate serial dispatch: admit card-0, close it, admit card-1, etc.
    // After admitting card-0 and closing it, live should return to 0 before
    // admitting card-1 (serial lane).
    const maxLive = m.sessionBudgetLimits().maxLive;

    const admitted = [];
    const admittedWaiting = new Set();

    for (let i = 0; i < 3; i++) {
      const taskId = `t-slot-${i}`;
      // Pre-check (read-only): can we take a slot?
      const budget = m.sessionBudgetStatus({});
      const pre = precheckBudgetSlot({ live: budget.live, maxLive, admittedWaiting });
      assert.equal(pre.canTake, true, `card-${i} should pass precheck`);

      // Real admit: exactly one admitSession
      const sessionId = `test:session:${taskId}:${Date.now()}`;
      const admit = m.admitSession({
        sessionId,
        taskId,
        agent: "test-harness",
        limits: m.sessionBudgetLimits(),
      });
      assert.equal(admit.ok, true, `card-${i} admit should succeed`);

      admittedWaiting.add(taskId);
      admitted.push({ taskId, sessionId });

      // Immediately close (simulate settle) — serial lane
      m.closeSession({ sessionId });
      admittedWaiting.delete(taskId);
    }

    // After all 3 cards admitted-then-closed serially, live should be 0
    const after = m.sessionBudgetStatus({});
    assert.equal(after.live, 0, "live sessions should be 0 after serial admit+close");

    // Clean up
    fs.rmSync(dir, { recursive: true, force: true });
    delete process.env.TIDE_DB;
  });

  test("window counting does not double (one admit per card)", async () => {
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "budget-window-"));
    const dbPath = path.join(dir, "tide.db");
    process.env.TIDE_DB = dbPath;

    const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
    const m = await import(path.join(REPO, "lib", "wave-ledger.js"));
    m.configureWaveLedgerDb(dbPath);

    const w = m.createWave({ capacity: 3 });
    // Create 5 tasks to test window counting
    for (let i = 0; i < 5; i++) {
      m.createTask({
        taskId: `t-win-${i}`,
        waveId: w.waveId,
        changeId: `change-win-${i}`,
        repo: dir,
        baseSha: "abc",
        branch: "b",
        fileWhitelist: ["./"],
        acceptance: [{ id: "ok", kind: "file-contains", target: "x", expect: "y" }],
        card: { schema: "run-card/1" },
      });
      m.offerTask(`t-win-${i}`);
    }

    const limits = m.sessionBudgetLimits();
    const admittedWaiting = new Set();

    for (let i = 0; i < 5; i++) {
      const taskId = `t-win-${i}`;
      // Pre-check (read-only)
      const budget = m.sessionBudgetStatus({});
      const pre = precheckBudgetSlot({ live: budget.live, maxLive: limits.maxLive, admittedWaiting });
      assert.equal(pre.canTake, true, `win card-${i} should pass precheck`);

      // Real admit (exactly one) — no parentId to avoid maxChildrenPerSession
      const sessionId = `win:session:${taskId}:${Date.now()}`;
      const admit = m.admitSession({
        sessionId,
        taskId,
        agent: "test-harness",
        limits,
      });
      assert.equal(admit.ok, true, `win card-${i} admit should succeed`);
      assert.equal(admit.openedInWindow, i + 1, `window count should be ${i + 1} after card-${i}`);

      admittedWaiting.add(taskId);
      m.closeSession({ sessionId });
      admittedWaiting.delete(taskId);
    }

    // Final window count should be 5, not 10 (no double counting)
    const after = m.sessionBudgetStatus({});
    assert.equal(after.openedInWindow, 5, "window count should be 5, not doubled");

    fs.rmSync(dir, { recursive: true, force: true });
    delete process.env.TIDE_DB;
  });
});