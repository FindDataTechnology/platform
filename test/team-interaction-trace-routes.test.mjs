// Team-builder interaction trace route E2E (us-tb-interaction-trace-store):
// A1 POST/GET traces by session & time range; A2 JSONL export (id+session),
// retention exclusion, masking, denied export audited, RBAC member allowed.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import express from "express";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "team-interaction-trace-routes-"));
process.env.CRON_STORAGE_PATH = tmpRoot;
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.PLATFORM_DATA_DIR = tmpRoot;
process.env.DSH_HOME = path.join(tmpRoot, "dsh");
fs.mkdirSync(process.env.DSH_HOME, { recursive: true });

const cron = await import("../cron.js");
const chatHistory = await import("../chat-history.js");
const dbModule = await import("../db.js");
const engine = await import("../task-engine.js");
const { createFleetDatabase, setFleetDatabase } = await import("../server/routes/fleets-db.js");
const { createFleetRoutes } = await import("../server/routes/fleets.js");
const { buildInteractionTraceRecord } = await import("../lib/team-interaction-trace.js");

await dbModule.initDb();
await chatHistory.initChatHistory();
fs.writeFileSync(path.join(tmpRoot, "jobs.json"), "[]");
await engine.initTaskEngine({
  broadcast: () => {},
  runTurn: async () => ({ ok: true }),
  isBusy: () => false,
});

test.after(async () => {
  if (server) await new Promise((r) => server.close(r));
  try {
    fleetDb?.close?.();
  } catch {
    /* already closed */
  }
  cron.shutdown?.();
  await engine.idle();
  await new Promise((r) => setTimeout(r, 50));
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

let fleetDb;
let app;
let server;
let base;
let fleetId;

const OWNER = { email: "owner@test", groups: [] };

async function call(method, p, { body, user = OWNER, headers = {} } = {}) {
  const res = await fetch(`${base}${p}`, {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(user ? { "x-test-user": user.email } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* JSONL / empty body */
  }
  return { status: res.status, text, json, headers: res.headers };
}

beforeEach(async () => {
  if (server) await new Promise((r) => server.close(r));
  fleetDb = createFleetDatabase({
    file: path.join(tmpRoot, `fleets-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.db`),
  });
  setFleetDatabase(fleetDb);
  fleetId = "fleet-trace";
  fleetDb.createFleet({ id: fleetId, name: "Trace Team", ownerEmail: OWNER.email });
  fleetDb.createMember({
    id: "member-data",
    fleetId,
    title: "Data Steward",
    targetKind: "persona",
    targetId: "p1",
    kpiSlots: [],
    ref: "data",
  });
  fleetDb.createMember({
    id: "member-reader",
    fleetId,
    title: "Trace Reader",
    targetKind: "persona",
    targetId: "p2",
    kpiSlots: [],
    ref: "reader",
    rbac: { version: 1, permissions: [{ action: "read", resource: "interaction_trace" }] },
  });
  app = express();
  app.use(express.json());
  // authEnabled=true: resolveUser reads req.user set here from x-test-user.
  app.use((req, _res, next) => {
    const email = req.headers["x-test-user"];
    req.user = email ? { email: String(email), groups: [] } : null;
    next();
  });
  createFleetRoutes(app, { authEnabled: true, cellUserEmail: OWNER.email, fleetTargetResolver: () => ({ alive: true, label: "p", clusterName: null }) });
  server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});

test("A1/A2 routes: record, query by session/time, export JSONL masked, retention, audit + RBAC", async () => {
  const t1 = Date.parse("2026-12-20T10:00:00.000Z");
  const created = await call("POST", `/api/fleets/${fleetId}/interaction-traces`, {
    body: {
      session: "sess-route-1",
      member: "member-data",
      role: "Data Steward",
      messages: [
        { role: "user", content: "查订单" },
        { role: "assistant", content: "42 单" },
      ],
      tool_calls: [
        { id: "call-route-1", name: "sql_query", args: { sql: "select 42", apiKey: "sk-secret-route" }, at: new Date(t1 + 1000).toISOString() },
      ],
      results: [{ callId: "call-route-1", name: "sql_query", result: "42", at: new Date(t1 + 2000).toISOString() }],
      verdict: "ok",
      timestamps: { startedAt: new Date(t1).toISOString(), endedAt: new Date(t1 + 4000).toISOString(), createdAt: new Date(t1 + 4000).toISOString() },
      source: "manual",
      redactFields: ["messages[0].content"],
    },
  });
  assert.equal(created.status, 201, created.text);
  assert.equal(created.json.ok, true);
  const traceId = created.json.record.id;
  assert.ok(traceId);
  assert.equal(created.json.record.messages[0].content, "[REDACTED]");
  assert.equal(created.json.record.tool_calls[0].args.apiKey, "[REDACTED]");
  // Stored record remains raw (masking applies on read/export only).
  const raw = fleetDb.getInteractionTrace(traceId, { fleetId });
  assert.equal(raw.messages[0].content, "查订单");
  assert.equal(raw.tool_calls[0].args.apiKey, "sk-secret-route");

  // Invalid POST names missing session.
  const bad = await call("POST", `/api/fleets/${fleetId}/interaction-traces`, { body: { member: "member-data" } });
  assert.equal(bad.status, 400);
  assert.match(bad.text, /session/);

  // Second fresh trace in another session.
  const t2 = Date.parse("2026-12-25T12:00:00.000Z");
  const second = await call("POST", `/api/fleets/${fleetId}/interaction-traces`, {
    body: {
      session: "sess-route-2",
      member: "member-data",
      messages: [{ role: "user", content: "第二轮" }],
      tool_calls: [],
      results: [],
      verdict: "ok",
      timestamps: { startedAt: new Date(t2).toISOString(), endedAt: new Date(t2 + 1000).toISOString(), createdAt: new Date(t2 + 1000).toISOString() },
      source: "cron",
    },
  });
  assert.equal(second.status, 201);
  // Old expired trace (120 days before now) for retention exclusion.
  const oldTime = Date.now() - 120 * 86_400_000;
  const oldRecord = buildInteractionTraceRecord({
    id: "itr_expired_route",
    fleetId,
    session: "sess-old",
    member: "member-data",
    role: "Data Steward",
    messages: [{ role: "user", content: "过期" }],
    verdict: "ok",
    source: "manual",
    timestamps: { startedAt: oldTime, endedAt: oldTime, createdAt: oldTime },
  });
  fleetDb.appendInteractionTrace({ fleetId, record: oldRecord, turnId: null });

  // Query by session returns complete structured record.
  const bySession = await call("GET", `/api/fleets/${fleetId}/interaction-traces?session=sess-route-1`);
  assert.equal(bySession.status, 200);
  assert.equal(bySession.json.count, 1);
  const rec = bySession.json.records[0];
  for (const field of ["session", "member", "role", "messages", "tool_calls", "results", "verdict", "timestamps", "source"]) {
    assert.equal(Object.hasOwn(rec, field), true, `field ${field}`);
  }
  assert.equal(rec.id, traceId);
  assert.equal(rec.tool_calls[0].name, "sql_query");
  assert.equal(rec.results[0].result, "42");
  assert.equal(rec.role, "Data Steward");

  // Query by time range (first only) and single record read.
  const byTime = await call(
    "GET",
    `/api/fleets/${fleetId}/interaction-traces?from=${encodeURIComponent("2026-12-19T00:00:00.000Z")}&to=${encodeURIComponent("2026-12-21T00:00:00.000Z")}`,
  );
  assert.equal(byTime.status, 200);
  assert.equal(byTime.json.count, 1);
  assert.equal(byTime.json.records[0].id, traceId);
  const single = await call("GET", `/api/fleets/${fleetId}/interaction-traces/${traceId}`);
  assert.equal(single.status, 200);
  assert.equal(single.json.record.id, traceId);
  // Expired trace is excluded from default query.
  const all = await call("GET", `/api/fleets/${fleetId}/interaction-traces`);
  assert.equal(all.status, 200);
  assert.equal(all.json.records.some((r) => r.id === "itr_expired_route"), false);

  // Export as owner via POST: JSONL, one line per record, id+session preserved, masked.
  const exp = await call("POST", `/api/fleets/${fleetId}/interaction-traces/export`, {
    body: { format: "jsonl" },
  });
  assert.equal(exp.status, 200, exp.text);
  assert.match(exp.headers.get("content-type") || "", /ndjson/);
  assert.equal(exp.headers.get("x-trace-retention-days"), "90");
  const lines = exp.text.trim().split("\n");
  assert.equal(lines.length, 2, "two in-retention records exported; expired excluded");
  const exported = lines.map((l) => JSON.parse(l));
  assert.equal(exported.some((r) => r.id === "itr_expired_route"), false);
  const exp1 = exported.find((r) => r.id === traceId);
  assert.ok(exp1);
  assert.equal(exp1.session, "sess-route-1");
  assert.equal(exp1.messages[0].content, "[REDACTED]");
  assert.equal(exp1.tool_calls[0].args.apiKey, "[REDACTED]");
  assert.equal(exp1.tool_calls[0].args.sql, "select 42");
  assert.ok(Array.isArray(exp1.maskedFields) && exp1.maskedFields.length >= 2);

  // Export via GET with session filter.
  const expFiltered = await call("GET", `/api/fleets/${fleetId}/interaction-traces/export?session=sess-route-2`);
  assert.equal(expFiltered.status, 200);
  const filteredLines = expFiltered.text.trim().split("\n");
  assert.equal(filteredLines.length, 1);
  assert.equal(JSON.parse(filteredLines[0]).session, "sess-route-2");
  assert.equal(JSON.parse(filteredLines[0]).id, second.json.record.id);

  // Unauthorized exports: anonymous -> 401; intruder user -> 403; member without RBAC -> 403. All audited.
  const anon = await call("POST", `/api/fleets/${fleetId}/interaction-traces/export`, { body: {}, user: null });
  assert.equal(anon.status, 401);
  const intruder = await call("POST", `/api/fleets/${fleetId}/interaction-traces/export`, {
    body: {},
    user: { email: "intruder@test", groups: [] },
  });
  assert.equal(intruder.status, 403);
  assert.equal(intruder.json.reason, "not_authorized_to_export_interaction_traces");
  assert.ok(intruder.json.auditId);
  const noPerm = await call("POST", `/api/fleets/${fleetId}/interaction-traces/export`, {
    body: { actorMemberId: "member-data" },
    user: { email: "data-user@test", groups: [] },
  });
  assert.equal(noPerm.status, 403);
  assert.equal(noPerm.json.reason, "member_rbac_denied");

  // Member with RBAC read interaction_trace is allowed (via actorMemberId).
  const memberAllowed = await call("POST", `/api/fleets/${fleetId}/interaction-traces/export`, {
    body: { actorMemberId: "member-reader", session: "sess-route-1" },
    user: { email: "reader-user@test", groups: [] },
  });
  assert.equal(memberAllowed.status, 200, memberAllowed.text);
  assert.equal(memberAllowed.text.trim().split("\n").length, 1);

  // Audit records include denied entries and allowed entries.
  const audit = await call("GET", `/api/fleets/${fleetId}/interaction-traces/export-audit?limit=20`);
  assert.equal(audit.status, 200);
  const audits = audit.json.audits;
  const deniedAudits = audits.filter((a) => a.status === "denied");
  assert.ok(deniedAudits.length >= 3, JSON.stringify(audits));
  assert.ok(deniedAudits.some((a) => a.reason === "not_authorized_to_export_interaction_traces" && a.actor === "intruder@test"));
  assert.ok(deniedAudits.some((a) => a.reason === "member_rbac_denied" && a.memberId === "member-data"));
  assert.ok(deniedAudits.some((a) => a.reason === "authentication_required"));
  assert.ok(audits.some((a) => a.status === "allowed" && a.actorKind === "member" && a.memberId === "member-reader"));
  assert.ok(audits.some((a) => a.status === "allowed" && a.actorKind === "owner" && a.recordCount === 2));
});