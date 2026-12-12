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
// Second half pins the runner-lane receive contracts (subagent-metering-runner-hook
// 2.2 / 2.3 / 4.1 / 4.2):
//   - a dispatched runner turn's fleet `turn_ended` is marked `subagent: true`
//     and never becomes a parent row; one child turn lands exactly one child row
//     even when both channels (turn_ended + subagent_turn) deliver it;
//   - `agent_id` / `pack_id` are the descriptor pair, never the runner mount slug;
//   - recorder/sink failures are isolated and warned naming the child session.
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
  subagentTurnPacket,
  runnerEntryIdentity,
} = await import("../lib/subagent-metering.js");
const { createRunnerMeteringIngest, ingestAttribution } = await import(
  "../server/runner-subagent-metering.js"
);
const { attachDshEvents } = await import("../server/dsh-events.js");
const { ChildManager } = await import("../agent-runner/manager.js");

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

// ── runner lane (subagent-metering-runner-hook 2.2 / 2.3 / 4.1 / 4.2) ────────
//
// A real ChildManager drives the runner's emit seam; only the child PROCESS is
// doubled at the acquire boundary (its usage shape is the dsh contract). The
// turn machinery, fleet payloads, packets and the SQLite writes are real.

const ENTRY_CALLER = {
  path: "/packs/pk-caller/caller",
  supported_protocol: "a2a",
  is_enabled: true,
  metadata: { protocol: "a2a", packId: "pk-caller", agentId: "caller" },
};
const ENTRY_CHILD = {
  path: "/packs/pk-abc/pack-fingpt",
  supported_protocol: "a2a",
  is_enabled: true,
  metadata: { protocol: "a2a", packId: "pk-abc", agentId: "pack-fingpt" },
};
// The runner's hosting coordinate for ENTRY_CHILD — what must NEVER become an
// agent_id (the cell path writes the catalog id, not this slug).
const CHILD_MOUNT_SLUG = "packs-pk-abc-pack-fingpt";

function runnerManager({ events = null, warn = () => {} } = {}) {
  const meterFile = path.join(tmpRoot, `meter-${Math.random().toString(36).slice(2)}.jsonl`);
  const manager = new ChildManager({
    config: {
      homeRoot: path.join(tmpRoot, "homes"),
      meterFile,
      maxChildren: 2,
      turnTimeoutMs: 5_000,
      dshProfile: "platform",
      cwd: tmpRoot,
      provider: "test-provider",
      model: "test-model",
      residencyMetering: false,
    },
    registryClient: {
      listServedAgents: async () => [ENTRY_CALLER, ENTRY_CHILD],
      fetchSkillContent: async () => "",
      mcpUrlFor: (n) => `https://mcp.example.test/${n}/mcp`,
    },
    clientFactory: () => () => ({ start() {}, stop() {} }),
    log: { log() {}, warn, error() {} },
    events,
  });
  // The child PROCESS is a double; manager.turn() is the code under test.
  manager.acquire = async () => ({
    pid: null,
    activeTurns: 1,
    draining: false,
    async turn() {
      return { text: "ok", usage: { inputTokens: 120, outputTokens: 30 } };
    },
    async stop() {},
  });
  return manager;
}

const packRows = () => db.getDb().prepare("SELECT * FROM pack_usage_events ORDER BY id").all();

// ── 4.1 identity口径 ─────────────────────────────────────────────────────────

test("4.1 runner identity is the descriptor pair; the mount slug is never an agent_id", () => {
  assert.deepEqual(runnerEntryIdentity(ENTRY_CHILD), { agentId: "pack-fingpt", packId: "pk-abc" });
  const packet = subagentTurnPacket({
    childSessionId: "child-id-1",
    childTurnId: "turn-id-1",
    dispatchLink: { parentSessionId: "parent-id-1", parentTurnId: "turn-p-1" },
    agentId: "pack-fingpt",
    packId: "pk-abc",
    promptTokens: 12,
    completionTokens: 3,
  });
  assert.equal(packet.agentId, "pack-fingpt");
  assert.equal(packet.packId, "pk-abc");
  assert.notEqual(packet.agentId, CHILD_MOUNT_SLUG);

  const ingest = createRunnerMeteringIngest({ warn: () => {} });
  assert.equal(ingest.ingest({ kind: "subagent_turn", agent: ENTRY_CHILD.path, payload: packet }).status, "recorded");
  const row = rows().find((r) => r.child_session_id === "child-id-1");
  assert.equal(row.agent_id, "pack-fingpt", "descriptor agent id = the cell catalog id");
  // The temp catalog has no pack installed, so this pack_id can only come from
  // the explicit descriptor pair — the runner path writes what the cell writes.
  assert.equal(row.pack_id, "pk-abc");
});

test("4.1 a packet without a descriptor pair lands agent_id=local and warns the child session", () => {
  const warns = [];
  const ingest = createRunnerMeteringIngest({ warn: (m) => warns.push(m) });
  const packet = subagentTurnPacket({
    childSessionId: "child-no-id",
    childTurnId: "t-no-id",
    dispatchLink: { parentSessionId: "p-no-id", parentTurnId: "tp-no-id" },
    promptTokens: 1,
    completionTokens: 1,
  });
  assert.equal(packet.agentId, null);
  assert.equal(ingest.ingest({ kind: "subagent_turn", agent: ENTRY_CHILD.path, payload: packet }).status, "recorded");
  const row = rows().find((r) => r.child_session_id === "child-no-id");
  assert.equal(row.agent_id, "local");
  assert.ok(warns.some((m) => m.includes("child-no-id") && m.includes("no agent_id")), "the identity gap is warned, never silent");
});

// ── 2.1 runner-lane attribution parity (the receive side reuses the resolver) ──

test("2.1 runner lane: upstream / dispatch / none all reach the row (none warns)", () => {
  const warns = [];
  const ingest = createRunnerMeteringIngest({ warn: (m) => warns.push(m) });
  const mk = (childSessionId, extra) =>
    subagentTurnPacket({ childSessionId, childTurnId: `${childSessionId}-t`, promptTokens: 2, completionTokens: 1, ...extra });

  ingest.ingest({
    kind: "subagent_turn",
    agent: "a",
    payload: mk("attr-up", {
      upstream: { parentSessionId: "up-p", parentTurnId: "up-t" },
      dispatchLink: { parentSessionId: "dp-p", parentTurnId: "dp-t" },
    }),
  });
  ingest.ingest({
    kind: "subagent_turn",
    agent: "a",
    payload: mk("attr-dp", { dispatchLink: { parentSessionId: "dp-p", parentTurnId: "dp-t" } }),
  });
  ingest.ingest({ kind: "subagent_turn", agent: "a", payload: mk("attr-none") });

  const by = (sid) => rows().find((r) => r.child_session_id === sid);
  assert.equal(by("attr-up").attribution_source, "upstream");
  assert.equal(by("attr-up").parent_session_id, "up-p");
  assert.equal(by("attr-dp").attribution_source, "dispatch");
  assert.equal(by("attr-dp").parent_session_id, "dp-p");
  assert.equal(by("attr-none").attribution_source, "none");
  assert.equal(by("attr-none").parent_session_id, null);
  assert.equal(by("attr-none").total_tokens, 3);
  assert.ok(warns.some((m) => m.includes("attr-none")));
  assert.deepEqual(ingestAttribution({ parentSessionId: null, parentTurnId: null }), {
    parentSessionId: null,
    parentTurnId: null,
    source: "none",
  });
});

// ── 2.2 parent row never folds child tokens; child total = prompt + completion ──

test("2.2 parent row counts only the parent session; the child spend is one separate row", async () => {
  const events = [];
  const manager = runnerManager({ events: (ev) => events.push(ev) });
  const parentSession = "parent-turn-2";
  const childSession = "child-turn-2";
  try {
    const parentOut = await manager.turn(ENTRY_CALLER, parentSession, "hi");
    assert.equal(parentOut.text, "ok");
    await manager.turn(ENTRY_CHILD, childSession, "hi", { parentSessionId: parentSession, parentTurnId: "turn-2" });
  } finally {
    await manager.stopAll();
  }

  const parentEnded = events.find((e) => e.kind === "turn_ended" && e.payload.session === parentSession);
  const childEnded = events.find((e) => e.kind === "turn_ended" && e.payload.session === childSession);
  const childPacket = events.find((e) => e.kind === "subagent_turn");
  assert.ok(parentEnded && childEnded && childPacket, "both turns emitted; the child turn adds a packet");
  // Each room's own fleet event counts only its OWN turn (parent 120+30, child 120+30).
  assert.equal(parentEnded.payload.tokens, 150);
  assert.equal(parentEnded.payload.subagent, undefined);
  assert.equal(childEnded.payload.subagent, true, "the child turn is marked so it can never become a parent row");
  assert.equal(childEnded.payload.parent_session_id, parentSession);
  assert.equal(childPacket.payload.childSessionId, childSession);
  assert.equal(childPacket.payload.promptTokens, 120);
  assert.equal(childPacket.payload.completionTokens, 30);
  assert.equal(childPacket.payload.totalTokens, 150);

  const ingest = createRunnerMeteringIngest({ warn: () => {} });
  const statuses = [
    ingest.ingest(parentEnded),
    ingest.ingest(childEnded), // fleet channel: must NOT create a second row
    ingest.ingest(childPacket), // metering channel: the one row
  ].map((r) => r.status);
  assert.deepEqual(statuses, ["recorded", "ignored", "recorded"]);

  const parentRow = db.getDb().prepare("SELECT * FROM pack_usage_events WHERE session_id = ?").get(parentSession);
  assert.ok(parentRow, "the parent turn lands one pack row");
  assert.equal(parentRow.agent_id, "caller");
  assert.equal(parentRow.pack_id, "pk-caller");
  // pack_usage_events has no token columns: there is no merge point for child
  // spend, and the child session never produces a pack row of its own.
  assert.equal(parentRow.prompt_tokens ?? parentRow.completion_tokens ?? undefined, undefined);
  assert.equal(
    db.getDb().prepare("SELECT COUNT(*) AS n FROM pack_usage_events WHERE session_id = ?").get(childSession).n,
    0,
    "the child turn never becomes a parent row",
  );

  const childRows = rows().filter((r) => r.child_session_id === childSession);
  assert.equal(childRows.length, 1, "one child row");
  assert.equal(childRows[0].total_tokens, 150);
  assert.equal(childRows[0].prompt_tokens + childRows[0].completion_tokens, 150, "total = prompt + completion");
  assert.equal(childRows[0].agent_id, "pack-fingpt");
  assert.equal(childRows[0].pack_id, "pk-abc");
  assert.equal(childRows[0].parent_session_id, parentSession);
  assert.equal(childRows[0].parent_turn_id, "turn-2");
  assert.equal(childRows[0].attribution_source, "dispatch");
});

// ── 4.2 the two channels cannot double-count one child turn ───────────────────

test("4.2 turn_ended + subagent_turn for one child turn → exactly one child row", () => {
  const childSessionId = "child-dup-4-2";
  const packet = subagentTurnPacket({
    childSessionId,
    childTurnId: "turn-dup-4-2",
    dispatchLink: { parentSessionId: "parent-dup", parentTurnId: "turn-dup-4-2" },
    agentId: "pack-fingpt",
    packId: "pk-abc",
    promptTokens: 70,
    completionTokens: 30,
  });
  const ended = {
    kind: "turn_ended",
    agent: ENTRY_CHILD.path,
    payload: {
      session: childSessionId,
      turn_kind: "message",
      outcome: "ok",
      tokens: 100,
      agent_id: "pack-fingpt",
      pack_id: "pk-abc",
      subagent: true,
      parent_session_id: "parent-dup",
      parent_turn_id: "turn-dup-4-2",
    },
  };
  const ingest = createRunnerMeteringIngest({ warn: () => {} });
  const statuses = [
    ingest.ingest(ended),
    ingest.ingest({ kind: "subagent_turn", agent: ENTRY_CHILD.path, payload: packet }),
    // At-least-once delivery: the fleet reporter retries until acked.
    ingest.ingest({ kind: "subagent_turn", agent: ENTRY_CHILD.path, payload: packet }),
    ingest.ingest({ kind: "turn_started", agent: ENTRY_CHILD.path, payload: { session: childSessionId } }),
  ].map((r) => r.status);
  assert.deepEqual(statuses, ["ignored", "recorded", "duplicate", "ignored"]);
  const childRows = rows().filter((r) => r.child_session_id === childSessionId);
  assert.equal(childRows.length, 1, "exactly one row despite three deliveries on two channels");
  assert.equal(childRows[0].total_tokens, 100);
  assert.equal(packRows().filter((r) => r.session_id === childSessionId).length, 0, "no pack row for a child session");
});

// ── 2.3 failure isolation ────────────────────────────────────────────────────

test("2.3 a throwing recorder never escapes; the gap names the child session and stays retryable", () => {
  const childSessionId = "child-fail-2-3";
  const packet = subagentTurnPacket({
    childSessionId,
    childTurnId: "turn-fail-2-3",
    dispatchLink: { parentSessionId: "parent-fail", parentTurnId: "turn-fail-2-3" },
    agentId: "pack-fingpt",
    packId: "pk-abc",
    promptTokens: 10,
    completionTokens: 5,
  });
  const warns = [];
  let calls = 0;
  const ingest = createRunnerMeteringIngest({
    recordChild: (args) => {
      calls += 1;
      if (calls === 1) throw new Error("disk full");
      return recordSubagentUsage(args);
    },
    warn: (m) => warns.push(m),
  });

  const first = ingest.ingest({ kind: "subagent_turn", agent: ENTRY_CHILD.path, payload: packet });
  assert.equal(first.status, "failed", "ingest returns a failure descriptor instead of throwing");
  assert.ok(warns.some((m) => m.includes(childSessionId) && m.includes("disk full")), "the gap names the child session");
  assert.equal(rows().filter((r) => r.child_session_id === childSessionId).length, 0, "nothing landed on the failed attempt");

  const second = ingest.ingest({ kind: "subagent_turn", agent: ENTRY_CHILD.path, payload: packet });
  assert.equal(second.status, "recorded", "the failed event is not deduped away — a redelivery can still land");
  assert.equal(rows().filter((r) => r.child_session_id === childSessionId).length, 1);
});

test("2.3 a fleet sink that drops the packet never breaks the runner turn; the gap names the child session", async () => {
  const warns = [];
  const manager = runnerManager({
    events: (ev) => {
      if (ev.kind === "subagent_turn") throw new Error("sink down");
    },
    warn: (m) => warns.push(m),
  });
  let out;
  try {
    out = await manager.turn(ENTRY_CHILD, "child-sink-2-3", "hi", {
      parentSessionId: "parent-sink",
      parentTurnId: "turn-sink",
    });
  } finally {
    await manager.stopAll();
  }
  assert.equal(out?.text, "ok", "the turn completed despite the metering sink failure");
  assert.ok(
    warns.some((m) => m.includes("child-sink-2-3") && m.includes("metering gap")),
    "the dropped packet is warned with the child session named — never silently swallowed",
  );
});
