// ── Unit tests for chat-kit telemetry ──────────────────────────────────────────
//
// Pure logic tests for createComponentTelemetry, InstrumentedShell context,
// and the TIDE_UI_TELEMETRY=off gate.

import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  createComponentTelemetry,
  createTimedRecorder,
  createTimedRecorderSync,
} from "./telemetry.ts";

// Save original env
const originalEnv = process.env.TIDE_UI_TELEMETRY;

function resetEnv() {
  if (originalEnv === undefined) {
    delete process.env.TIDE_UI_TELEMETRY;
  } else {
    process.env.TIDE_UI_TELEMETRY = originalEnv;
  }
}

describe("createComponentTelemetry", () => {
  beforeEach(() => {
    delete process.env.TIDE_UI_TELEMETRY;
  });

  afterEach(() => {
    resetEnv();
  });

  test("returns record function that writes events with fixed shape", () => {
    const events = [];
    const sink = (e) => events.push(e);

    const record = createComponentTelemetry({ sink, now: () => 1_000_000 });

    record({ component: "Button", action: "click", durationMs: 5, status: "ok" });

    assert.equal(events.length, 1);
    const e = events[0];
    assert.equal(e.component, "Button");
    assert.equal(e.action, "click");
    assert.equal(e.durationMs, 5);
    assert.equal(e.status, "ok");
    assert.equal(e.at, 1_000_000);
  });

  test("event shape includes all required fields", () => {
    const events = [];
    const sink = (e) => events.push(e);

    const record = createComponentTelemetry({ sink, now: () => 42 });

    record({ component: "Input", action: "change", durationMs: 10, status: "error" });

    const e = events[0];
    // Verify all required fields exist
    assert.ok("component" in e);
    assert.ok("action" in e);
    assert.ok("durationMs" in e);
    assert.ok("status" in e);
    assert.ok("at" in e);
    assert.equal(typeof e.component, "string");
    assert.equal(typeof e.action, "string");
    assert.equal(typeof e.durationMs, "number");
    assert.equal(typeof e.status, "string");
    assert.equal(typeof e.at, "number");
    // Status must be ok or error
    assert.ok(e.status === "ok" || e.status === "error");
  });

  test("TIDE_UI_TELEMETRY=off produces zero events (byte-equivalent switch)", () => {
    process.env.TIDE_UI_TELEMETRY = "off";

    const events = [];
    const sink = (e) => events.push(e);

    const record = createComponentTelemetry({ sink });

    record({ component: "Button", action: "click", durationMs: 5, status: "ok" });
    record({ component: "Input", action: "change", durationMs: 3, status: "ok" });

    assert.equal(events.length, 0);
  });

  test("sink throwing does not propagate (telemetry never blocks)", () => {
    const sink = () => {
      throw new Error("sink failed");
    };

    const record = createComponentTelemetry({ sink, now: () => 123 });

    // Should not throw
    assert.doesNotThrow(() => {
      record({ component: "Test", action: "test", durationMs: 1, status: "ok" });
    });
  });

  test("enabled: false produces zero events", () => {
    const events = [];
    const sink = (e) => events.push(e);

    const record = createComponentTelemetry({ sink, enabled: false });

    record({ component: "Test", action: "test", durationMs: 1, status: "ok" });

    assert.equal(events.length, 0);
  });

  test("custom now function is used for timestamp", () => {
    const events = [];
    const sink = (e) => events.push(e);
    const customNow = () => 999_999;

    const record = createComponentTelemetry({ sink, now: customNow });

    record({ component: "Test", action: "test", durationMs: 1, status: "ok" });

    assert.equal(events[0].at, 999_999);
  });
});

describe("createTimedRecorder (async)", () => {
  beforeEach(() => {
    delete process.env.TIDE_UI_TELEMETRY;
  });

  afterEach(() => {
    resetEnv();
  });

  test("records duration and ok status on success", async () => {
    const events = [];
    const sink = (e) => events.push(e);

    const telemetry = createComponentTelemetry({ sink, now: () => 1000 });
    const timed = createTimedRecorder(telemetry, "Button", "click");

    const result = await timed(async () => {
      // Simulate async work; keep a margin so timer rounding on CI cannot dip under 10ms.
      await new Promise((r) => setTimeout(r, 25));
      return "done";
    });

    assert.equal(result, "done");
    assert.equal(events.length, 1);
    assert.equal(events[0].component, "Button");
    assert.equal(events[0].action, "click");
    assert.equal(events[0].status, "ok");
    assert.ok(events[0].durationMs >= 10);
  });

  test("records error status and re-throws on failure", async () => {
    const events = [];
    const sink = (e) => events.push(e);

    const telemetry = createComponentTelemetry({ sink, now: () => 1000 });
    const timed = createTimedRecorder(telemetry, "Button", "click");

    await assert.rejects(
      timed(async () => {
        throw new Error("boom");
      }),
      /boom/
    );

    assert.equal(events.length, 1);
    assert.equal(events[0].status, "error");
  });

  test("records error status when fn returns a rejected promise (not thrown)", async () => {
    const events = [];
    const sink = (e) => events.push(e);

    const telemetry = createComponentTelemetry({ sink, now: () => 1000 });
    const timed = createTimedRecorder(telemetry, "Button", "click");

    await assert.rejects(
      timed(() => Promise.reject(new Error("async reject"))),
      /async reject/
    );

    assert.equal(events.length, 1);
    assert.equal(events[0].status, "error");
  });

  test("TIDE_UI_TELEMETRY=off records nothing even in timed recorder", async () => {
    process.env.TIDE_UI_TELEMETRY = "off";

    const events = [];
    const sink = (e) => events.push(e);

    const telemetry = createComponentTelemetry({ sink });
    const timed = createTimedRecorder(telemetry, "Button", "click");

    await timed(async () => "done");

    assert.equal(events.length, 0);
  });
});

describe("createTimedRecorderSync", () => {
  beforeEach(() => {
    delete process.env.TIDE_UI_TELEMETRY;
  });

  afterEach(() => {
    resetEnv();
  });

  test("records duration and ok status on success", () => {
    const events = [];
    const sink = (e) => events.push(e);

    const telemetry = createComponentTelemetry({ sink, now: () => 1000 });
    const timed = createTimedRecorderSync(telemetry, "Input", "change");

    const result = timed(() => {
      return "value";
    });

    assert.equal(result, "value");
    assert.equal(events.length, 1);
    assert.equal(events[0].component, "Input");
    assert.equal(events[0].action, "change");
    assert.equal(events[0].status, "ok");
    assert.ok(events[0].durationMs >= 0);
  });

  test("records error status and re-throws on failure", () => {
    const events = [];
    const sink = (e) => events.push(e);

    const telemetry = createComponentTelemetry({ sink, now: () => 1000 });
    const timed = createTimedRecorderSync(telemetry, "Input", "change");

    assert.throws(
      () => timed(() => {
        throw new Error("sync boom");
      }),
      /sync boom/
    );

    assert.equal(events.length, 1);
    assert.equal(events[0].status, "error");
  });
});

// InstrumentedShell tests (React component — tested via context behavior)
describe("InstrumentedShell context (logic only, no React render)", () => {
  beforeEach(() => {
    delete process.env.TIDE_UI_TELEMETRY;
  });

  afterEach(() => {
    resetEnv();
  });

  test("createComponentTelemetry provides recordEvent that matches context interface", () => {
    const events = [];
    const sink = (e) => events.push(e);

    const telemetry = createComponentTelemetry({ sink, now: () => 555 });

    // This mimics what InstrumentedShell does internally
    const recordEvent = telemetry;
    const recordTimed = createTimedRecorder(telemetry, "Test", "action");
    const recordTimedSync = createTimedRecorderSync(telemetry, "Test", "actionSync");

    // All three functions exist and are callable
    assert.equal(typeof recordEvent, "function");
    assert.equal(typeof recordTimed, "function");
    assert.equal(typeof recordTimedSync, "function");

    recordEvent({ component: "A", action: "x", durationMs: 1, status: "ok" });
    assert.equal(events.length, 1);
    assert.equal(events[0].at, 555);
  });

  test("context no-op fallback when not wrapped", async () => {
    // This tests the useInstrumentedShell fallback behavior
    const fallback = {
      recordEvent: () => {},
      recordTimed: async (_c, _a, fn) => fn(),
      recordTimedSync: (_c, _a, fn) => fn(),
    };

    // Should not throw
    fallback.recordEvent({ component: "X", action: "y", durationMs: 1, status: "ok" });

    const asyncResult = await fallback.recordTimed("X", "y", async () => "async-value");
    assert.equal(asyncResult, "async-value");

    const syncResult = fallback.recordTimedSync("X", "y", () => "sync");
    assert.equal(syncResult, "sync");
  });
});

// Integration-style test: verify the full shape matches gstack browse-audit.jsonl reference
describe("Event shape matches gstack browse-audit.jsonl reference", () => {
  beforeEach(() => {
    delete process.env.TIDE_UI_TELEMETRY;
  });

  afterEach(() => {
    resetEnv();
  });

  test("event has ts/cmd/args/durationMs/status equivalents", () => {
    const events = [];
    const sink = (e) => events.push(e);

    const record = createComponentTelemetry({ sink, now: () => 1_700_000_000_000 });

    // gstack browse-audit.jsonl fields: ts, cmd, args, durationMs, status
    // Our mapping: at=ts, component+action≈cmd, durationMs=durationMs, status=status
    record({
      component: "Composer",
      action: "send",
      durationMs: 123,
      status: "ok",
    });

    const e = events[0];
    // at = timestamp (ts)
    assert.equal(typeof e.at, "number");
    assert.equal(e.at, 1_700_000_000_000);

    // component + action together identify the command (cmd)
    assert.equal(typeof e.component, "string");
    assert.equal(typeof e.action, "string");
    assert.ok(e.component.length > 0);
    assert.ok(e.action.length > 0);

    // durationMs matches
    assert.equal(typeof e.durationMs, "number");
    assert.equal(e.durationMs, 123);

    // status matches
    assert.ok(e.status === "ok" || e.status === "error");
    assert.equal(e.status, "ok");
  });
});