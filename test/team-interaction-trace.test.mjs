// Team-builder interaction trace story (us-tb-interaction-trace-store):
// A1 turn end records a structured trace (session/member/role/messages/
//    tool_calls/results/verdict/timestamps/source) queryable by session or
//    time range.
// A2 export JSONL keeps id+session, masks sensitive fields, excludes expired
//    records; authorization allows owner / RBAC member and denies others.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createFleetDatabase } from "../server/routes/fleets-db.js";
import { recordTurnEvent } from "../server/fleet-events.js";
import {
  INTERACTION_TRACE_SCHEMA,
  INTERACTION_TRACE_REDACTED,
  authorizeInteractionTraceExport,
  buildInteractionTraceRecord,
  filterInteractionTraces,
  interactionTraceRetentionCutoff,
  isInteractionTraceExpired,
  maskInteractionTraceForExport,
  parseInteractionTraceFilters,
  serializeInteractionTraceJsonl,
  validateInteractionTraceRecord,
} from "../lib/team-interaction-trace.js";

function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "team-interaction-trace-"));
  const db = createFleetDatabase({ file: path.join(dir, "fleets.db") });
  db.createFleet({ id: "fleet-1", name: "Data Team", ownerEmail: "owner@example.com" });
  db.createMember({
    id: "member-1",
    fleetId: "fleet-1",
    title: "Data Steward",
    targetKind: "persona",
    targetId: "persona-1",
    kpiSlots: [],
    ref: "data",
  });
  db.createMember({
    id: "member-2",
    fleetId: "fleet-1",
    title: "Reader",
    targetKind: "persona",
    targetId: "persona-2",
    kpiSlots: [],
    ref: "reader",
    rbac: { version: 1, permissions: [{ action: "read", resource: "interaction_trace" }] },
  });
  return { db, cleanup: () => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

function jobFor(sessionId, prompt) {
  return {
    sessionId,
    prompt,
    trigger: "manual",
    preset: "persona-1",
    origin: { fleet: { fleetId: "fleet-1", memberId: "member-1" } },
  };
}

test("A1: turn end persists a complete structured trace; query by session/time replays", () => {
  const { db, cleanup } = freshDb();
  try {
    const started1 = 1_700_000_000_000;
    const ended1 = started1 + 5_000;
    const job1 = jobFor("sess-1", "查一下今天的订单数");
    const outcome1 = {
      ok: true,
      text: "今天共 42 单。",
      usage: { input: 100, output: 20 },
      toolBlocks: [
        {
          kind: "tool",
          id: "call-1",
          name: "sql_query",
          args: { sql: "select count(*) from orders", apiKey: "sk-live-secret" },
          at: started1 + 1_000,
          result: "42",
          resultAt: started1 + 2_000,
        },
      ],
    };
    const meta1 = { startedAt: started1, endedAt: ended1, model: "m1", ledgerTurn: { fleetId: "fleet-1", memberId: "member-1", turnId: "turn-1" } };
    const event = recordTurnEvent(db, job1, outcome1, meta1);
    assert.ok(event);

    const records = db.listInteractionTraces({ fleetId: "fleet-1", sessionId: "sess-1" });
    assert.equal(records.length, 1);
    const rec = records[0];
    assert.equal(rec.schema, INTERACTION_TRACE_SCHEMA);
    assert.ok(rec.id, "record id present");
    assert.equal(rec.session, "sess-1");
    assert.equal(rec.member, "member-1");
    assert.equal(rec.role, "Data Steward");
    assert.equal(rec.source, "manual");
    assert.equal(rec.verdict, "ok");
    assert.deepEqual(rec.messages.map((m) => m.role), ["user", "assistant"]);
    assert.equal(rec.messages[0].content, "查一下今天的订单数");
    assert.equal(rec.messages[1].content, "今天共 42 单。");
    assert.equal(rec.tool_calls.length, 1);
    assert.equal(rec.tool_calls[0].id, "call-1");
    assert.equal(rec.tool_calls[0].name, "sql_query");
    assert.equal(rec.tool_calls[0].args.sql, "select count(*) from orders");
    assert.equal(rec.results.length, 1);
    assert.equal(rec.results[0].callId, "call-1");
    assert.equal(rec.results[0].result, "42");
    assert.equal(rec.results[0].pending, false);
    assert.equal(rec.timestamps.startedAt, new Date(started1).toISOString());
    assert.equal(rec.timestamps.endedAt, new Date(ended1).toISOString());
    for (const field of ["session", "member", "role", "messages", "tool_calls", "results", "verdict", "timestamps", "source"]) {
      assert.equal(Object.hasOwn(rec, field), true, `field ${field} present`);
    }
    assert.equal(validateInteractionTraceRecord(rec).ok, true, JSON.stringify(validateInteractionTraceRecord(rec).errors));

    // Same turn re-settled -> no duplicate row (idempotent by turnId).
    recordTurnEvent(db, job1, outcome1, meta1);
    assert.equal(db.listInteractionTraces({ fleetId: "fleet-1", sessionId: "sess-1" }).length, 1);

    // Second turn in the same session (multi-turn interaction).
    const started2 = started1 + 60_000;
    const ended2 = started2 + 3_000;
    const job2 = jobFor("sess-1", "按地区拆分");
    recordTurnEvent(
      db,
      job2,
      {
        ok: true,
        text: "华东 20，华南 22。",
        usage: { input: 80, output: 15 },
        toolBlocks: [
          {
            kind: "tool",
            id: "call-2",
            name: "sql_query",
            args: { sql: "select region, count(*) from orders group by 1" },
            at: started2 + 500,
            result: "华东 20\n华南 22",
            resultAt: started2 + 1_000,
          },
        ],
      },
      { startedAt: started2, endedAt: ended2, model: "m1", ledgerTurn: { fleetId: "fleet-1", memberId: "member-1", turnId: "turn-2" } },
    );

    const replay = db.listInteractionTraces({ fleetId: "fleet-1", sessionId: "sess-1" });
    assert.equal(replay.length, 2);
    assert.equal(replay[0].id, rec.id);
    assert.equal(replay[1].messages[0].content, "按地区拆分");

    // Time-range query: only the first turn.
    const inRange = db.listInteractionTraces({ fleetId: "fleet-1", from: started1, to: ended1 });
    assert.equal(inRange.length, 1);
    assert.equal(inRange[0].id, rec.id);
    const later = db.listInteractionTraces({ fleetId: "fleet-1", from: started2, to: ended2 });
    assert.equal(later.length, 1);
    assert.equal(later[0].messages[0].content, "按地区拆分");

    // Single-record read by id.
    assert.equal(db.getInteractionTrace(rec.id, { fleetId: "fleet-1" }).id, rec.id);
    assert.equal(db.getInteractionTrace(rec.id, { fleetId: "other" }), null);
  } finally {
    cleanup();
  }
});

test("A1 validation names missing fields", () => {
  const rec = buildInteractionTraceRecord({
    id: "itr_test",
    fleetId: "fleet-1",
    session: "sess-x",
    member: "member-1",
    role: "Data Steward",
    messages: [{ role: "user", content: "hi" }],
    toolCalls: [],
    results: [],
    verdict: "ok",
    source: "manual",
    now: 1_700_000_000_000,
  });
  assert.equal(validateInteractionTraceRecord(rec).ok, true);

  const missing = JSON.parse(JSON.stringify(rec));
  delete missing.messages;
  delete missing.tool_calls;
  const bad = validateInteractionTraceRecord(missing);
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.field === "messages"));
  assert.ok(bad.errors.some((e) => e.field === "tool_calls"));
});

test("A2: masking replaces flagged paths and sensitive keys without mutating stored record", () => {
  const rec = buildInteractionTraceRecord({
    id: "itr_mask",
    fleetId: "fleet-1",
    session: "sess-mask",
    member: "member-1",
    role: "Data Steward",
    messages: [
      { role: "user", content: "我的手机号是 13800000000，密码是 abc" },
      { role: "assistant", content: "已收到" },
    ],
    toolCalls: [
      { id: "c1", name: "http_call", args: { url: "https://x", apiKey: "sk-live-SECRET", nested: { password: "pw" } } },
      { id: "c2", name: "safe", args: { query: "orders" } },
    ],
    results: [{ callId: "c1", name: "http_call", result: { token: "tok-1", ok: true } }],
    verdict: "ok",
    source: "manual",
    redactFields: ["messages[0].content"],
    now: 1_700_000_000_000,
  });
  const masked = maskInteractionTraceForExport(rec);
  // Flagged path masked.
  assert.equal(masked.messages[0].content, INTERACTION_TRACE_REDACTED);
  assert.equal(masked.messages[1].content, "已收到");
  // Key-based sensitive fields masked recursively.
  assert.equal(masked.tool_calls[0].args.apiKey, INTERACTION_TRACE_REDACTED);
  assert.equal(masked.tool_calls[0].args.nested.password, INTERACTION_TRACE_REDACTED);
  assert.equal(masked.tool_calls[0].args.url, "https://x");
  assert.equal(masked.tool_calls[1].args.query, "orders");
  assert.equal(masked.results[0].result.token, INTERACTION_TRACE_REDACTED);
  assert.equal(masked.results[0].result.ok, true);
  assert.equal(masked.redacted, true);
  assert.ok(masked.maskedFields.length >= 4);
  // Original record untouched.
  assert.equal(rec.messages[0].content.includes("13800000000"), true);
  assert.equal(rec.tool_calls[0].args.apiKey, "sk-live-SECRET");
  // Export JSONL keeps id + session for traceability, one record per line.
  const jsonl = serializeInteractionTraceJsonl([masked]);
  const lines = jsonl.trim().split("\n");
  assert.equal(lines.length, 1);
  const parsed = JSON.parse(lines[0]);
  assert.equal(parsed.id, "itr_mask");
  assert.equal(parsed.session, "sess-mask");
});

test("A2: retention excludes expired records from queries/export", () => {
  const now = 1_800_000_000_000;
  const fresh = buildInteractionTraceRecord({
    id: "itr_fresh",
    fleetId: "fleet-1",
    session: "sess-a",
    member: "member-1",
    role: "Data Steward",
    verdict: "ok",
    source: "manual",
    timestamps: { startedAt: now - 2 * 60_000, endedAt: now - 60_000, createdAt: now - 60_000 },
  });
  const old = buildInteractionTraceRecord({
    id: "itr_old",
    fleetId: "fleet-1",
    session: "sess-b",
    member: "member-1",
    role: "Data Steward",
    verdict: "ok",
    source: "manual",
    timestamps: { startedAt: now - 120 * 86_400_000, endedAt: now - 120 * 86_400_000, createdAt: now - 120 * 86_400_000 },
  });
  assert.equal(isInteractionTraceExpired(fresh, { now, retentionDays: 90 }), false);
  assert.equal(isInteractionTraceExpired(old, { now, retentionDays: 90 }), true);
  assert.equal(interactionTraceRetentionCutoff({ now, retentionDays: 90 }), now - 90 * 86_400_000);
  assert.deepEqual(
    filterInteractionTraces([old, fresh], { now, retentionDays: 90 }).map((r) => r.id),
    ["itr_fresh"],
  );
  assert.deepEqual(
    filterInteractionTraces([old, fresh], { now, retentionDays: 90, includeExpired: true }).map((r) => r.id),
    ["itr_old", "itr_fresh"],
  );
});

test("A2: export authorization allows owner and RBAC member, denies others", () => {
  const fleet = { id: "fleet-1", ownerEmail: "owner@example.com" };
  const allowMember = { id: "member-2", fleetId: "fleet-1", ref: "reader", rbac: { permissions: [{ action: "read", resource: "interaction_trace" }] } };
  const denyMember = { id: "member-1", fleetId: "fleet-1", ref: "data", rbac: null };

  const owner = authorizeInteractionTraceExport({ fleet, user: { email: "owner@example.com" }, member: null });
  assert.equal(owner.allowed, true);
  assert.equal(owner.actorKind, "owner");

  const allowed = authorizeInteractionTraceExport({ fleet, user: { email: "someone@example.com" }, member: allowMember });
  assert.equal(allowed.allowed, true);
  assert.equal(allowed.via, "member_rbac");
  assert.equal(allowed.memberId, "member-2");

  const denied = authorizeInteractionTraceExport({ fleet, user: { email: "someone@example.com" }, member: denyMember });
  assert.equal(denied.allowed, false);
  assert.equal(denied.status, 403);
  assert.equal(denied.reason, "member_rbac_denied");

  const intruder = authorizeInteractionTraceExport({ fleet, user: { email: "intruder@example.com" }, member: null });
  assert.equal(intruder.allowed, false);
  assert.equal(intruder.status, 403);

  const anon = authorizeInteractionTraceExport({ fleet, user: null, member: null });
  assert.equal(anon.allowed, false);
  assert.equal(anon.status, 401);
});

test("filter parser validates time range and aliases session/member", () => {
  const ok = parseInteractionTraceFilters({
    session: "s1",
    from: "2026-12-01T00:00:00.000Z",
    to: "2026-12-02T00:00:00.000Z",
    limit: "10",
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.filters.session, "s1");
  assert.equal(ok.filters.limit, 10);
  assert.ok(ok.filters.from < ok.filters.to);
  const bad = parseInteractionTraceFilters({ from: "not-a-date", to: "2026-01-01" });
  assert.equal(bad.ok, false);
  const reversed = parseInteractionTraceFilters({ from: "2026-12-05", to: "2026-12-01" });
  assert.equal(reversed.ok, false);
});