#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// team-builder 故事场景判据：us-tb-interaction-trace-store（关键对话与智能体交互结构化留存，可导出供系统迭代与模型微调）。
//
// 验收（product-blueprints/team-builder.yaml）：
//   A1 一次含工具调用的多轮智能体交互 → 回合结束（recordTurnEvent）自动落一条结构化轨迹，
//      session / member / role / messages / tool_calls / results / verdict / timestamps / source
//      字段齐全，且可经真实 HTTP 路由按 session 或时间范围查询回放（同 turnId 幂等）。
//   A2 导出请求按过滤条件产出 JSONL（每行一条、带记录 id 与 session 可回溯原会话）；
//      无权限者导出被拒（401/403）并记审计；保留期外记录被排除；应脱敏字段按规则替换为
//      [REDACTED]（导出副本脱敏、库中原始记录不变）；RBAC 授权成员可导出。
//
// 用法：node scripts/test-team-interaction-trace-stories.mjs --story us-tb-interaction-trace-store --scenario A1
//      node scripts/test-team-interaction-trace-stories.mjs --story us-tb-interaction-trace-store --scenario A2
//      node scripts/test-team-interaction-trace-stories.mjs --all

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : null;
};
const story = arg("story");
const scenario = arg("scenario");
const all = process.argv.includes("--all");

if (!all && (!story || !scenario)) {
  console.error("usage: node scripts/test-team-interaction-trace-stories.mjs --story <id> --scenario <id> | --all");
  process.exit(0);
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "team-interaction-trace-stories-"));
// 独立探针（非 node --test）：显式声明 SQLite 测试夹具模式（platform-pg-url.js 的独立测试通道）。
process.env.PLATFORM_ALLOW_SQLITE_TESTS = "1";
process.env.CRON_STORAGE_PATH = tmpRoot;
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.PLATFORM_DATA_DIR = tmpRoot;
process.env.DSH_HOME = path.join(tmpRoot, "dsh");
fs.mkdirSync(process.env.DSH_HOME, { recursive: true });

const express = (await import("express")).default;
const cron = await import("../cron.js");
const chatHistory = await import("../chat-history.js");
const dbModule = await import("../db.js");
const engine = await import("../task-engine.js");
const { createFleetDatabase, setFleetDatabase } = await import("../server/routes/fleets-db.js");
const { createFleetRoutes } = await import("../server/routes/fleets.js");
const { recordTurnEvent } = await import("../server/fleet-events.js");
const {
  INTERACTION_TRACE_SCHEMA,
  INTERACTION_TRACE_REDACTED,
  buildInteractionTraceRecord,
  validateInteractionTraceRecord,
} = await import("../lib/team-interaction-trace.js");

await dbModule.initDb();
await chatHistory.initChatHistory();
fs.writeFileSync(path.join(tmpRoot, "jobs.json"), "[]");
await engine.initTaskEngine({
  broadcast: () => {},
  runTurn: async () => ({ ok: true }),
  isBusy: () => false,
});

const OWNER = { email: "owner@example.com", groups: [] };
const REQUIRED_FIELDS = ["session", "member", "role", "messages", "tool_calls", "results", "verdict", "timestamps", "source"];

const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

async function startHarness() {
  const fleetDb = createFleetDatabase({
    file: path.join(tmpRoot, `fleets-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.db`),
  });
  setFleetDatabase(fleetDb);
  const fleetId = "fleet-story-trace";
  fleetDb.createFleet({ id: fleetId, name: "Story Trace Team", ownerEmail: OWNER.email });
  fleetDb.createMember({
    id: "member-data",
    fleetId,
    title: "Data Steward",
    targetKind: "persona",
    targetId: "persona-1",
    kpiSlots: [],
    ref: "data",
  });
  fleetDb.createMember({
    id: "member-reader",
    fleetId,
    title: "Trace Reader",
    targetKind: "persona",
    targetId: "persona-2",
    kpiSlots: [],
    ref: "reader",
    rbac: { version: 1, permissions: [{ action: "read", resource: "interaction_trace" }] },
  });
  const app = express();
  app.use(express.json());
  // authEnabled=true: resolveUser reads req.user set here from x-test-user.
  app.use((req, _res, next) => {
    const email = req.headers["x-test-user"];
    req.user = email ? { email: String(email), groups: [] } : null;
    next();
  });
  createFleetRoutes(app, {
    authEnabled: true,
    cellUserEmail: OWNER.email,
    fleetTargetResolver: () => ({ alive: true, label: "p", clusterName: null }),
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, { body, user = OWNER } = {}) => {
    const res = await fetch(`${base}${p}`, {
      method,
      headers: {
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...(user ? { "x-test-user": user.email } : {}),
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
  };
  const close = async () => {
    await new Promise((r) => server.close(r));
    try {
      fleetDb.close();
    } catch {
      /* already closed */
    }
  };
  return { fleetDb, fleetId, call, close };
}

function jobFor(fleetId, memberId, sessionId, prompt) {
  return {
    sessionId,
    prompt,
    trigger: "manual",
    preset: "persona-1",
    origin: { fleet: { fleetId, memberId } },
  };
}

async function interactionTraceAcc1() {
  const { fleetDb, fleetId, call, close } = await startHarness();
  try {
    const sessionId = "sess-story-a1";
    const started1 = Date.parse("2026-12-28T09:00:00.000Z");
    const ended1 = started1 + 5_000;
    const job1 = jobFor(fleetId, "member-data", sessionId, "查一下今天的订单数");
    const outcome1 = {
      ok: true,
      text: "今天共 42 单。",
      usage: { input: 100, output: 20 },
      toolBlocks: [
        {
          kind: "tool",
          id: "call-story-1",
          name: "sql_query",
          args: { sql: "select count(*) from orders", apiKey: "sk-live-story" },
          at: started1 + 1_000,
          result: "42",
          resultAt: started1 + 2_000,
        },
      ],
    };
    const meta1 = {
      startedAt: started1,
      endedAt: ended1,
      model: "m1",
      ledgerTurn: { fleetId, memberId: "member-data", turnId: "turn-story-1" },
    };
    assert(recordTurnEvent(fleetDb, job1, outcome1, meta1), "A1: first turn event must be recorded");

    // Same turn re-settled -> idempotent by turnId, no duplicate row.
    recordTurnEvent(fleetDb, job1, outcome1, meta1);
    assert(fleetDb.listInteractionTraces({ fleetId, sessionId }).length === 1, "A1: same turn must not duplicate trace");

    // Second turn of the same session (multi-turn interaction).
    const started2 = started1 + 60_000;
    const ended2 = started2 + 3_000;
    const job2 = jobFor(fleetId, "member-data", sessionId, "按地区拆分");
    recordTurnEvent(
      fleetDb,
      job2,
      {
        ok: true,
        text: "华东 20，华南 22。",
        usage: { input: 80, output: 15 },
        toolBlocks: [
          {
            kind: "tool",
            id: "call-story-2",
            name: "sql_query",
            args: { sql: "select region, count(*) from orders group by 1" },
            at: started2 + 500,
            result: "华东 20\n华南 22",
            resultAt: started2 + 1_000,
          },
        ],
      },
      {
        startedAt: started2,
        endedAt: ended2,
        model: "m1",
        ledgerTurn: { fleetId, memberId: "member-data", turnId: "turn-story-2" },
      },
    );

    // Replay by session over the real HTTP read face.
    const bySession = await call("GET", `/api/fleets/${fleetId}/interaction-traces?session=${encodeURIComponent(sessionId)}`);
    assert(bySession.status === 200, `A1: GET by session status ${bySession.status}: ${bySession.text}`);
    assert(bySession.json.count === 2, `A1: expected 2 turns in session, got ${bySession.json.count}`);
    const [first, second] = bySession.json.records;
    assert(first.id !== second.id, "A1: two turns must have distinct trace ids");
    for (const field of REQUIRED_FIELDS) {
      assert(Object.hasOwn(first, field), `A1: field ${field} must be present`);
      assert(Object.hasOwn(second, field), `A1: field ${field} must be present on second turn`);
    }
    assert(first.schema === INTERACTION_TRACE_SCHEMA, `A1: schema mismatch ${first.schema}`);
    assert(first.session === sessionId, `A1: session mismatch ${first.session}`);
    assert(first.member === "member-data", `A1: member mismatch ${first.member}`);
    assert(first.role === "Data Steward", `A1: role mismatch ${first.role}`);
    assert(first.source === "manual", `A1: source mismatch ${first.source}`);
    assert(first.verdict === "ok", `A1: verdict mismatch ${first.verdict}`);
    assert(first.messages.length === 2 && first.messages[0].role === "user" && first.messages[1].role === "assistant", "A1: messages roles");
    assert(first.messages[0].content === "查一下今天的订单数", "A1: user message content");
    assert(first.messages[1].content === "今天共 42 单。", "A1: assistant message content");
    assert(first.tool_calls.length === 1 && first.tool_calls[0].id === "call-story-1" && first.tool_calls[0].name === "sql_query", "A1: tool_calls");
    assert(first.tool_calls[0].args.sql === "select count(*) from orders", "A1: tool call args");
    assert(first.results.length === 1 && first.results[0].callId === "call-story-1" && first.results[0].result === "42" && first.results[0].pending === false, "A1: results");
    assert(first.timestamps.startedAt === new Date(started1).toISOString(), `A1: startedAt mismatch ${first.timestamps.startedAt}`);
    assert(first.timestamps.endedAt === new Date(ended1).toISOString(), `A1: endedAt mismatch ${first.timestamps.endedAt}`);
    const v1 = validateInteractionTraceRecord(first);
    assert(v1.ok, `A1: stored record must validate: ${JSON.stringify(v1.errors)}`);
    assert(second.messages[0].content === "按地区拆分", "A1: replay order must be ascending by start time");

    // Replay by time range over the real HTTP read face: only the first turn falls in range.
    const byTime = await call(
      "GET",
      `/api/fleets/${fleetId}/interaction-traces?from=${started1}&to=${ended1}`,
    );
    assert(byTime.status === 200, `A1: GET by time status ${byTime.status}: ${byTime.text}`);
    assert(byTime.json.count === 1, `A1: expected 1 turn in time range, got ${byTime.json.count}`);
    assert(byTime.json.records[0].id === first.id, "A1: time-range query must return first turn id");
    const laterRange = await call("GET", `/api/fleets/${fleetId}/interaction-traces?from=${started2}&to=${ended2}`);
    assert(laterRange.json.count === 1 && laterRange.json.records[0].id === second.id, "A1: later time range must return second turn");

    // Single record read by id.
    const single = await call("GET", `/api/fleets/${fleetId}/interaction-traces/${first.id}`);
    assert(single.status === 200 && single.json.record.id === first.id, `A1: single read failed ${single.status}`);

    return `回合结束自动落 2 条结构化轨迹（session/member/role/messages/tool_calls/results/verdict/timestamps/source 齐全，同 turnId 幂等）；HTTP 按 session 回放 2 条且按开始时间升序、按时间范围各取 1 条、按 id 单读一致`;
  } finally {
    await close();
  }
}

async function interactionTraceAcc2() {
  const { fleetDb, fleetId, call, close } = await startHarness();
  try {
    const t1 = Date.parse("2026-12-20T10:00:00.000Z");
    const created1 = await call("POST", `/api/fleets/${fleetId}/interaction-traces`, {
      body: {
        session: "sess-story-a",
        member: "member-data",
        role: "Data Steward",
        messages: [
          { role: "user", content: "查订单，密码 abc" },
          { role: "assistant", content: "42 单" },
        ],
        tool_calls: [
          {
            id: "call-story-route-1",
            name: "sql_query",
            args: { sql: "select 42", apiKey: "sk-secret-story-route" },
            at: new Date(t1 + 1_000).toISOString(),
          },
        ],
        results: [{ callId: "call-story-route-1", name: "sql_query", result: "42", at: new Date(t1 + 2_000).toISOString() }],
        verdict: "ok",
        timestamps: {
          startedAt: new Date(t1).toISOString(),
          endedAt: new Date(t1 + 4_000).toISOString(),
          createdAt: new Date(t1 + 4_000).toISOString(),
        },
        source: "manual",
        redactFields: ["messages[0].content"],
      },
    });
    assert(created1.status === 201, `A2: create trace failed ${created1.status}: ${created1.text}`);
    const traceId1 = created1.json.record.id;
    assert(created1.json.record.messages[0].content === INTERACTION_TRACE_REDACTED, "A2: POST response masks flagged path");
    assert(created1.json.record.tool_calls[0].args.apiKey === INTERACTION_TRACE_REDACTED, "A2: POST response masks sensitive key");
    const rawStored = fleetDb.getInteractionTrace(traceId1, { fleetId });
    assert(rawStored.messages[0].content === "查订单，密码 abc", "A2: stored record must stay raw");
    assert(rawStored.tool_calls[0].args.apiKey === "sk-secret-story-route", "A2: stored secret must stay raw for export-time masking");

    const t2 = Date.parse("2026-12-25T12:00:00.000Z");
    const created2 = await call("POST", `/api/fleets/${fleetId}/interaction-traces`, {
      body: {
        session: "sess-story-b",
        member: "member-data",
        messages: [{ role: "user", content: "第二轮" }],
        tool_calls: [],
        results: [],
        verdict: "ok",
        timestamps: {
          startedAt: new Date(t2).toISOString(),
          endedAt: new Date(t2 + 1_000).toISOString(),
          createdAt: new Date(t2 + 1_000).toISOString(),
        },
        source: "cron",
      },
    });
    assert(created2.status === 201, `A2: create second trace failed ${created2.status}: ${created2.text}`);
    const traceId2 = created2.json.record.id;

    // Expired trace (120 days before now, outside default 90-day retention).
    const oldTime = Date.now() - 120 * 86_400_000;
    fleetDb.appendInteractionTrace({
      fleetId,
      record: buildInteractionTraceRecord({
        id: "itr_expired_story",
        fleetId,
        session: "sess-old-story",
        member: "member-data",
        role: "Data Steward",
        messages: [{ role: "user", content: "过期" }],
        verdict: "ok",
        source: "manual",
        timestamps: { startedAt: oldTime, endedAt: oldTime, createdAt: oldTime },
      }),
      turnId: null,
    });

    // Export with session filter: JSONL one line per record, id+session traceable, masked.
    const expFiltered = await call("POST", `/api/fleets/${fleetId}/interaction-traces/export`, {
      body: { format: "jsonl", session: "sess-story-a" },
    });
    assert(expFiltered.status === 200, `A2: filtered export failed ${expFiltered.status}: ${expFiltered.text}`);
    assert(/ndjson/.test(expFiltered.headers.get("content-type") || ""), "A2: export content-type must be ndjson");
    assert(expFiltered.headers.get("x-trace-retention-days") === "90", "A2: export retention header must be 90");
    const filteredLines = expFiltered.text.trim().split("\n");
    assert(filteredLines.length === 1, `A2: filtered export expected 1 line, got ${filteredLines.length}`);
    const exported1 = JSON.parse(filteredLines[0]);
    assert(exported1.id === traceId1, "A2: exported record id must trace back to original trace");
    assert(exported1.session === "sess-story-a", "A2: exported record keeps session");
    assert(exported1.messages[0].content === INTERACTION_TRACE_REDACTED, "A2: flagged field must be redacted in export");
    assert(exported1.tool_calls[0].args.apiKey === INTERACTION_TRACE_REDACTED, "A2: sensitive key must be redacted in export");
    assert(exported1.tool_calls[0].args.sql === "select 42", "A2: non-sensitive args stay intact");
    assert(Array.isArray(exported1.maskedFields) && exported1.maskedFields.length >= 2, "A2: maskedFields must list redacted paths");

    // Export by time range via GET: only the Dec 25 record.
    const expRange = await call(
      "GET",
      `/api/fleets/${fleetId}/interaction-traces/export?from=${encodeURIComponent("2026-12-24T00:00:00.000Z")}&to=${encodeURIComponent("2026-12-26T00:00:00.000Z")}`,
    );
    assert(expRange.status === 200, `A2: GET range export failed ${expRange.status}: ${expRange.text}`);
    const rangeLines = expRange.text.trim().split("\n");
    assert(rangeLines.length === 1, `A2: range export expected 1 line, got ${rangeLines.length}`);
    const exported2 = JSON.parse(rangeLines[0]);
    assert(exported2.id === traceId2 && exported2.session === "sess-story-b", "A2: range export must be second trace");

    // Unfiltered export: 2 in-retention lines, expired excluded, each traceable to original session.
    const expAll = await call("POST", `/api/fleets/${fleetId}/interaction-traces/export`, { body: { format: "jsonl" } });
    assert(expAll.status === 200, `A2: full export failed ${expAll.status}: ${expAll.text}`);
    const allLines = expAll.text.trim().split("\n");
    assert(allLines.length === 2, `A2: full export expected 2 in-retention lines, got ${allLines.length}`);
    const exportedAll = allLines.map((l) => JSON.parse(l));
    assert(!exportedAll.some((r) => r.id === "itr_expired_story"), "A2: expired trace must be excluded from export");
    for (const rec of exportedAll) {
      assert(typeof rec.id === "string" && rec.id.length > 0, "A2: each JSONL line must carry id");
      assert(typeof rec.session === "string" && rec.session.length > 0, "A2: each JSONL line must carry session");
      const original = fleetDb.getInteractionTrace(rec.id, { fleetId });
      assert(original && original.session === rec.session, `A2: exported id ${rec.id} must trace back to original session`);
    }
    // Default query also excludes expired trace.
    const listed = await call("GET", `/api/fleets/${fleetId}/interaction-traces`);
    assert(listed.status === 200 && listed.json.count === 2, `A2: default query expected 2 traces, got ${listed.json?.count}`);

    // Invalid format rejected.
    const badFormat = await call("POST", `/api/fleets/${fleetId}/interaction-traces/export`, { body: { format: "csv" } });
    assert(badFormat.status === 400, `A2: non-jsonl format must be 400, got ${badFormat.status}`);

    // Unauthorized exports: anonymous 401, intruder 403, member without RBAC 403 — all audited.
    const anon = await call("POST", `/api/fleets/${fleetId}/interaction-traces/export`, { body: {}, user: null });
    assert(anon.status === 401, `A2: anonymous export must be 401, got ${anon.status}`);
    assert(typeof anon.json.auditId === "string" && anon.json.auditId.length > 0, "A2: anonymous denial must be audited");
    const intruder = await call("POST", `/api/fleets/${fleetId}/interaction-traces/export`, {
      body: {},
      user: { email: "intruder@example.com", groups: [] },
    });
    assert(intruder.status === 403, `A2: intruder export must be 403, got ${intruder.status}`);
    assert(intruder.json.reason === "not_authorized_to_export_interaction_traces", `A2: intruder reason ${intruder.json.reason}`);
    assert(typeof intruder.json.auditId === "string" && intruder.json.auditId.length > 0, "A2: intruder denial must be audited");
    const noPerm = await call("POST", `/api/fleets/${fleetId}/interaction-traces/export`, {
      body: { actorMemberId: "member-data" },
      user: { email: "data-user@example.com", groups: [] },
    });
    assert(noPerm.status === 403, `A2: member without RBAC must be 403, got ${noPerm.status}`);
    assert(noPerm.json.reason === "member_rbac_denied", `A2: member denial reason ${noPerm.json.reason}`);

    // Member granted RBAC read interaction_trace can export (filtered to one line).
    const memberAllowed = await call("POST", `/api/fleets/${fleetId}/interaction-traces/export`, {
      body: { actorMemberId: "member-reader", session: "sess-story-a" },
      user: { email: "reader@example.com", groups: [] },
    });
    assert(memberAllowed.status === 200, `A2: RBAC member export must be 200, got ${memberAllowed.status}: ${memberAllowed.text}`);
    assert(memberAllowed.text.trim().split("\n").length === 1, "A2: RBAC member filtered export must be 1 line");

    // Audit read face lists all denied decisions and allowed exports.
    const audit = await call("GET", `/api/fleets/${fleetId}/interaction-traces/export-audit?limit=20`);
    assert(audit.status === 200, `A2: audit read failed ${audit.status}`);
    const audits = audit.json.audits;
    const denied = audits.filter((a) => a.status === "denied");
    assert(denied.length >= 3, `A2: expected >=3 denied audit rows, got ${denied.length}`);
    assert(denied.some((a) => a.reason === "authentication_required"), "A2: anonymous denial audited");
    assert(
      denied.some((a) => a.reason === "not_authorized_to_export_interaction_traces" && a.actor === "intruder@example.com"),
      "A2: intruder denial audited with actor",
    );
    assert(denied.some((a) => a.reason === "member_rbac_denied" && a.memberId === "member-data"), "A2: member RBAC denial audited");
    assert(
      audits.some((a) => a.status === "allowed" && a.actorKind === "owner" && a.recordCount === 2),
      "A2: owner allowed export audited with recordCount=2",
    );
    assert(
      audits.some((a) => a.status === "allowed" && a.actorKind === "member" && a.memberId === "member-reader"),
      "A2: member allowed export audited",
    );

    return `JSONL 导出一行一条且 id/session 可回溯原会话（session/时间范围筛选生效、过期记录排除、敏感字段 [REDACTED]）；匿名 401 / 越权 403 / 无 RBAC 成员 403 均被拒并留审计；RBAC 成员与所有者放行亦留审计`;
  } finally {
    await close();
  }
}

const CHECKS = {
  "us-tb-interaction-trace-store.A1": interactionTraceAcc1,
  "us-tb-interaction-trace-store.A2": interactionTraceAcc2,
};

let exitCode = 0;
async function cleanup() {
  cron.shutdown?.();
  await engine.idle();
  await new Promise((r) => setTimeout(r, 50));
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

if (all) {
  let failed = false;
  for (const [key, check] of Object.entries(CHECKS)) {
    const [s, sc] = key.split(".");
    try {
      const detail = await check();
      console.log(`pass ${s}.${sc}: ${detail}`);
    } catch (err) {
      failed = true;
      console.error(err?.message || String(err));
    }
  }
  exitCode = failed ? 1 : 0;
} else {
  const check = CHECKS[`${story}.${scenario}`];
  if (!check) {
    console.error(`fail: unknown scenario ${story}.${scenario}`);
    await cleanup();
    process.exit(2);
  }
  try {
    const detail = await check();
    console.log(`pass ${story}.${scenario}: ${detail}`);
  } catch (err) {
    console.error(err?.message || String(err));
    exitCode = 1;
  }
}

await cleanup();
process.exit(exitCode);