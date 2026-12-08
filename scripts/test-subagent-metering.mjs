#!/usr/bin/env node
// ── Subagent child-turn metering tests (runtime-profile-tiers-and-subagents 5.1/5.2) ──
//
// Pins the D6 contracts:
//   - each child turn lands its OWN row in `subagent_usage_events`, back-linked
//     to the parent turn; the parent pack_usage_events row never folds child
//     tokens in;
//   - attribution priority upstream descriptor → dispatch link → empty key +
//     warn-visible source `none`;
//   - child usage sums across steps; outcome maps from the turn/end reason;
//   - a metering write failure never breaks the turn (recorder is total).
//
// Run: node --test scripts/test-subagent-metering.mjs

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const tmpRoot = mkdtempSync(path.join(tmpdir(), "subagent-metering-"));
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.PLATFORM_DATA_DIR = path.join(tmpRoot, "data");

test.after(() => rmSync(tmpRoot, { recursive: true, force: true }));

const db = await import("../db.js");
await db.initDb();
const { recordSubagentUsage, subagentUsageByParent, recordPackUsage } = await import(
  "../server/usage-telemetry.js"
);
const {
  resolveParentIdentity,
  initChildEntry,
  accumulateChildUsage,
  childOutcome,
} = await import("../lib/subagent-metering.js");
const { attachDshEvents } = await import("../server/dsh-events.js");

const rows = () =>
  db
    .getDb()
    .prepare("SELECT * FROM subagent_usage_events ORDER BY id")
    .all();

// ── 5.1 schema + recorder ─────────────────────────────────────────────────────

test("5.1 migration creates subagent_usage_events with parent-link + token columns", () => {
  const cols = db
    .getDb()
    .prepare("PRAGMA table_info(subagent_usage_events)")
    .all()
    .map((c) => c.name);
  for (const c of [
    "parent_session_id",
    "parent_turn_id",
    "child_session_id",
    "attribution_source",
    "prompt_tokens",
    "completion_tokens",
    "total_tokens",
  ]) {
    assert.ok(cols.includes(c), `column ${c} present`);
  }
});

test("5.1 a child turn records its own row; total = prompt + completion; parent row stays separate", () => {
  recordPackUsage({ userEmail: "u@x", sessionId: "parent-s1", agentId: "agent-x", outcome: "ok" });
  recordSubagentUsage({
    childSessionId: "child-c1",
    parentSessionId: "parent-s1",
    parentTurnId: "turn-t1",
    agentId: "agent-x",
    outcome: "ok",
    model: "cheap-model",
    attributionSource: "upstream",
    promptTokens: 120,
    completionTokens: 30,
    startedAt: Date.now() - 1_000,
  });
  const child = subagentUsageByParent({ parentSessionId: "parent-s1", parentTurnId: "turn-t1" });
  assert.equal(child.length, 1);
  assert.equal(child[0].promptTokens, 120);
  assert.equal(child[0].completionTokens, 30);
  assert.equal(child[0].totalTokens, 150);
  assert.equal(child[0].attributionSource, "upstream");
  // The parent pack-usage row carries no child token columns at all — the
  // spend lives only on the child row (no double count, no merge).
  const parentRow = db
    .getDb()
    .prepare("SELECT * FROM pack_usage_events WHERE session_id = ?")
    .get("parent-s1");
  assert.ok(parentRow);
  assert.equal(parentRow.prompt_tokens ?? parentRow.completion_tokens ?? undefined, undefined);
});

// ── 5.2 attribution three paths ────────────────────────────────────────────────

test("5.2 attribution: upstream descriptor identity wins over the dispatch link", () => {
  const res = resolveParentIdentity({
    data: { parentSessionId: "up-s", parentTurnId: "up-t" },
    dispatchLink: { parentSessionId: "dp-s", parentTurnId: "dp-t" },
  });
  assert.deepEqual(res, { parentSessionId: "up-s", parentTurnId: "up-t", source: "upstream" });
});

test("5.2 attribution: dispatch link used when the upstream event carries no identity", () => {
  const res = resolveParentIdentity({
    data: {},
    dispatchLink: { parentSessionId: "dp-s", parentTurnId: "dp-t" },
  });
  assert.deepEqual(res, { parentSessionId: "dp-s", parentTurnId: "dp-t", source: "dispatch" });
});

test("5.2 attribution: neither source → empty keys, source none (row still lands)", () => {
  const res = resolveParentIdentity({ data: {}, dispatchLink: null });
  assert.deepEqual(res, { parentSessionId: null, parentTurnId: null, source: "none" });
  // Recorder still writes the row with an empty key; nothing is dropped.
  recordSubagentUsage({
    childSessionId: "child-no-key",
    agentId: "agent-x",
    attributionSource: res.source,
    promptTokens: 10,
    completionTokens: 5,
  });
  const row = rows().find((r) => r.child_session_id === "child-no-key");
  assert.ok(row, "row lands even without a parent key");
  assert.equal(row.parent_session_id, null);
  assert.equal(row.attribution_source, "none");
});

test("5.2 usage accumulates across steps; error reason maps to error outcome", () => {
  const entry = initChildEntry({
    data: {},
    attribution: { parentSessionId: "p", parentTurnId: "t", source: "dispatch" },
  });
  accumulateChildUsage(entry, { usage: { inputTokens: 100, outputTokens: 20 } });
  accumulateChildUsage(entry, { usage: { inputTokens: 40, outputTokens: 8, model: "cheap-model" } });
  assert.deepEqual(entry.usage, { inputTokens: 140, outputTokens: 28 });
  assert.equal(entry.model, "cheap-model");
  assert.equal(childOutcome({ reason: { kind: "error" } }), "error");
  assert.equal(childOutcome({ reason: { kind: "stop" } }), "ok");
});

// ── 5.1 closure wiring: synthetic child event sequence through handleDshEvent ──

test("5.1 closure: a child session sequence lands one row; parent turn state never sees it", () => {
  const ctx = {
    dshSessionId: "parent-s1",
    currentAgentId: "agent-x",
    webTurnSessions: new Set(),
    sessionCollectors: new Map(),
    planBySession: new Map(),
    pendingQuestionBySession: new Map(),
    turnStateBySession: new Map(),
    sendToViewers: () => {},
    broadcastSessions: () => {},
  };
  attachDshEvents(ctx);

  const childSid = "child-wire-1";
  const emit = (event) =>
    ctx.handleDshEvent({
      method: "session.event",
      params: { sessionId: childSid, event },
    });

  // Dispatch link stamped by the platform at spawn (group-6 wiring seam).
  ctx.linkSubagentChild({ childSid, parentSid: "parent-s1", parentTurnId: "turn-w1" });

  emit({ type: "turn/start", data: {} });
  emit({ type: "assistant/message", data: { usage: { inputTokens: 200, outputTokens: 40 } } });
  emit({ type: "turn/end", data: { reason: { kind: "stop" } } });

  const child = subagentUsageByParent({ parentSessionId: "parent-s1", parentTurnId: "turn-w1" });
  assert.equal(child.length, 1);
  assert.equal(child[0].childSessionId, childSid);
  assert.equal(child[0].promptTokens, 200);
  assert.equal(child[0].completionTokens, 40);
  assert.equal(child[0].attributionSource, "dispatch");
  // The parent turn state was never created for the child sid: child events
  // were intercepted in the drop branch before reaching the parent's state.
  assert.equal(ctx.turnStateBySession.has(childSid), false);
});

test("recorder is total: a write failure does not throw into the turn", () => {
  assert.doesNotThrow(() =>
    recordSubagentUsage({
      childSessionId: "child-fail",
      agentId: "agent-x",
      attributionSource: "none",
      // Symbol agentId exercises the defensive String() path without crashing.
      outcome: Symbol("ok"),
    }),
  );
});
