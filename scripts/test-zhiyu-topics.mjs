#!/usr/bin/env node
// zhiyu-topics: topic/issue message center + OpenConnector adapter tests.
// Runs against a real Express app + real SQLite store + a local fake
// OpenConnector HTTP server (the same HTTP contract as open-connector-mt).

import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import express from "express";
import pg from "pg";
import { registerZhiyuRoutes } from "../gateway/zhiyu/index.js";
import { createZhiyuStore } from "../gateway/zhiyu/store.js";

let passed = 0;
let failed = 0;
const test = async (name, fn) => {
  try {
    await fn();
    passed++;
    console.log(`ok ${passed + failed - 1 + 1 - failed} - ${name}`);
  } catch (err) {
    failed++;
    console.error(`not ok - ${name}`);
    console.error(err?.stack || err);
  }
};
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

const ACTIONS = {
  "gmail.send_email": {
    id: "gmail.send_email",
    service: "gmail",
    name: "send_email",
    description: "Send an email from the connected Gmail account.",
    operationType: "write",
    requiredScopes: ["https://www.googleapis.com/auth/gmail.send"],
    inputSchema: {
      type: "object",
      properties: {
        recipientEmail: { type: "string" },
        subject: { type: "string" },
        body: { type: "string" },
      },
      required: ["recipientEmail", "subject", "body"],
      additionalProperties: false,
    },
  },
  "slack.post_message": {
    id: "slack.post_message",
    service: "slack",
    name: "post_message",
    description: "Post a Slack message.",
    operationType: "write",
    requiredScopes: ["chat:write"],
    inputSchema: {
      type: "object",
      properties: { channelId: { type: "string" }, text: { type: "string" } },
      required: ["channelId", "text"],
    },
  },
  "hackernews.get_top_stories": {
    id: "hackernews.get_top_stories",
    service: "hackernews",
    name: "get_top_stories",
    description: "Get top Hacker News story ids.",
    operationType: "read",
    requiredScopes: [],
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  "gmail.get_message": {
    id: "gmail.get_message",
    service: "gmail",
    name: "get_message",
    description: "Read one Gmail message by id.",
    operationType: "read",
    requiredScopes: ["https://www.googleapis.com/auth/gmail.readonly"],
    inputSchema: {
      type: "object",
      properties: { messageId: { type: "string" } },
      required: ["messageId"],
      additionalProperties: false,
    },
  },
  "gmail.fail_test": {
    id: "gmail.fail_test",
    service: "gmail",
    name: "fail_test",
    description: "Always fails (test fixture).",
    operationType: "write",
    requiredScopes: [],
    inputSchema: { type: "object", properties: {} },
  },
};

async function startFakeOpenConnector() {
  const calls = [];
  const triggerState = { events: [], replay: false, failure: null, reads: [], filtered: 0 };
  const srv = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    let body = "";
    for await (const chunk of req) body += chunk;
    let json = null;
    try {
      json = body ? JSON.parse(body) : null;
    } catch {
      json = null;
    }
    const send = (status, payload) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(payload));
    };
    const ok = (data) => send(200, { success: true, message: "OK", data, meta: {} });
    const fail = (status, code, message) => send(status, { success: false, message, data: null, errorCode: code, meta: {} });

    if (url.pathname === "/v1/health") return ok({ ok: true, runtime: "oomol-connect" });
    if (url.pathname === "/v1/providers") {
      return ok([
        { service: "gmail", displayName: "Gmail", categories: [{ id: "Communication", displayName: "Communication" }], authTypes: ["oauth2"] },
        { service: "slack", displayName: "Slack", categories: [{ id: "Communication", displayName: "Communication" }], authTypes: ["oauth2"] },
        { service: "hackernews", displayName: "Hacker News", categories: [{ id: "Data", displayName: "Data" }], authTypes: ["no_auth"] },
      ]);
    }
    if (url.pathname === "/v1/actions/search") {
      const q = (url.searchParams.get("q") || "").toLowerCase();
      if (!q) return fail(400, "invalid_input", "q must be a non-empty string");
      const data = Object.values(ACTIONS).filter((a) => `${a.id} ${a.description}`.toLowerCase().includes(q));
      return ok(data);
    }
    if (url.pathname === "/v1/actions") {
      const svc = url.searchParams.get("service") || "";
      return ok(Object.values(ACTIONS).filter((a) => a.service === svc));
    }
    const trig = url.pathname.match(/^\/v1\/providers\/([^/]+)\/triggers\/([^/]+)\/execute$/);
    if (trig) {
      const service = decodeURIComponent(trig[1]);
      const triggerId = decodeURIComponent(trig[2]);
      triggerState.reads.push({ service, triggerId, body: json, alias: req.headers["x-oo-connector-alias"] ?? null });
      if (triggerState.failure) {
        return fail(triggerState.failure.status ?? 409, triggerState.failure.code ?? "connection_not_found", triggerState.failure.message);
      }
      if (json?.operation !== "read") return fail(400, "invalid_input", "only operation=read is supported by the fake");
      const checkpoint = json?.checkpoint ?? null;
      const filtered = triggerState.filtered ?? 0;
      if (!checkpoint) return ok({ checkpoint: { historyId: "100" }, events: [], filtered });
      if (checkpoint.historyId === "100") return ok({ checkpoint: { historyId: "101" }, events: triggerState.events, filtered });
      if (triggerState.replay && checkpoint.historyId === "101") {
        return ok({ checkpoint: { historyId: "102" }, events: triggerState.events, filtered });
      }
      return ok({ checkpoint, events: [], filtered: 0 });
    }
    const m = url.pathname.match(/^\/v1\/actions\/([^/]+)$/);
    if (m) {
      const id = decodeURIComponent(m[1]);
      const action = ACTIONS[id];
      if (!action) return fail(404, "unknown_action", `Unknown action: ${id}`);
      if (req.method === "GET") return ok(action);
      if (req.method === "POST") {
        calls.push({
          actionId: id,
          input: json?.input ?? null,
          alias: req.headers["x-oo-connector-alias"] ?? null,
        });
        if (id === "gmail.fail_test") return fail(500, "provider_error", "gmail connection is not configured");
        if (id === "gmail.get_message") {
          return ok({
            id: json?.input?.messageId ?? null,
            from: "alice@example.com",
            to: "ops@example.com",
            subject: `Q4 合同风险（${json?.input?.messageId ?? "?"}）`,
            body: "合同第 3 条需要法务复核，周五前确认。",
            snippet: "合同第 3 条需要法务复核",
          });
        }
        return ok({ ok: true, actionId: id, echo: json?.input ?? null });
      }
    }
    return fail(404, "not_found", `no fake route for ${req.method} ${url.pathname}`);
  });
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  return {
    srv,
    base: `http://127.0.0.1:${srv.address().port}`,
    calls,
    triggerState,
    resetTrigger(events = [], replay = false) {
      triggerState.events = events;
      triggerState.replay = replay;
      triggerState.failure = null;
      triggerState.reads.length = 0;
      triggerState.filtered = 0;
    },
  };
}

async function bootGateway({ openConnectorUrl = "", callAgent = null, startTimers = false, subSweepMs = null } = {}) {
  const app = express();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "zy-topics-"));
  const env = {
    ...(openConnectorUrl ? { OPEN_CONNECTOR_URL: openConnectorUrl } : {}),
    ...(subSweepMs ? { ZHIYU_TOPIC_SUB_SWEEP_MS: String(subSweepMs) } : {}),
  };
  // Optional PG run: `ZHIYU_TEST_PG=1 ZHIYU_TEST_PG_URL=... node scripts/test-zhiyu-topics.mjs`
  // gives each gateway its own throwaway schema, so the full suite proves the
  // same SQL path on PostgreSQL without touching the live `zhiyu` schema.
  let pgSchema = null;
  let storeOpt;
  const pgUrl = process.env.ZHIYU_TEST_PG_URL || "";
  if (process.env.ZHIYU_TEST_PG === "1" && pgUrl) {
    pgSchema = `zy_test_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    storeOpt = createZhiyuStore({ backend: "pg", pgUrl, schema: pgSchema });
  }
  const zhiyu = registerZhiyuRoutes(app, {
    dataRoot: tmp,
    resolveUser: (req) => (req.headers["x-user"] ? { email: req.headers["x-user"], groups: [] } : null),
    rejectUnauthenticated: (_req, res) => res.status(401).json({ error: "auth" }),
    env,
    ssePollMs: 50,
    startTimers,
    ...(storeOpt ? { storeOpt } : {}),
    ...(callAgent ? { callAgent } : {}),
  });
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (method, p, { email = "owner@x", body, headers = {} } = {}) => {
    const r = await fetch(`${base}${p}`, {
      method,
      headers: {
        ...(email ? { "x-user": email } : {}),
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  return {
    tmp,
    zhiyu,
    base,
    get: (p, email = "owner@x") => call("GET", p, { email }),
    post: (p, body, email = "owner@x") => call("POST", p, { email, body }),
    patch: (p, body, email = "owner@x") => call("PATCH", p, { email, body }),
    del: (p, email = "owner@x") => call("DELETE", p, { email }),
    raw: (method, p, opts) => call(method, p, opts),
    close: async () => {
      await new Promise((resolve) => srv.close(resolve));
      zhiyu.close();
      if (pgSchema) {
        const client = new pg.Client({ connectionString: pgUrl });
        await client.connect();
        await client.query(`DROP SCHEMA IF EXISTS "${pgSchema}" CASCADE`);
        await client.end();
      }
      fs.rmSync(tmp, { recursive: true, force: true });
    },
  };
}

const fake = await startFakeOpenConnector();

const autoInboundBody = (overrides = {}) => ({
  name: "Gmail 自动收件",
  actionId: "gmail.get_message",
  direction: "inbound",
  inputTemplate: {},
  config: {
    autoInbound: {
      triggerId: "gmail.on_message_received",
      triggerConfig: { maxMessagesPerPoll: 5 },
      fetchActionId: "gmail.get_message",
      fetchInputTemplate: { messageId: "{{event.messageId}}" },
    },
  },
  ...overrides,
});

async function waitFor(fn, timeoutMs = 5000, label = "condition") {
  const start = Date.now();
  let lastError = null;
  while (Date.now() - start < timeoutMs) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastError = err;
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  throw new Error(`timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ""}`);
}

await test("topic create/list/get/patch: durable room metadata, owner seat, tags/refs/status", async () => {
  const gw = await bootGateway({ openConnectorUrl: fake.base });
  try {
    const created = await gw.post("/api/zhiyu/topics", {
      title: "Q4 数据合规",
      tags: "合规, 客户，合规",
      refs: ["change:zhiyu-topics", "doc:https://example.test/spec"],
      description: "背景：季度合规评审需要长期沉淀结论。",
    });
    assert(created.status === 200, `create status ${created.status}: ${JSON.stringify(created.json)}`);
    const topic = created.json.topic;
    assert(topic.kind === "topic", "room kind not topic");
    assert(topic.topicStatus === "open", "topic status not open");
    assert(topic.idleMinutes === 0, "topic must never idle-close");
    assert(JSON.stringify(topic.tags) === JSON.stringify(["合规", "客户"]), `tags mismatch: ${JSON.stringify(topic.tags)}`);
    assert(topic.refs.length === 2, "refs mismatch");
    assert(topic.stats.messages === 2, `expected description+event, got ${topic.stats.messages}`);

    const list = await gw.get("/api/zhiyu/topics?status=open");
    assert(list.status === 200 && list.json.topics.length === 1, "topic list missing");
    assert(list.json.topics[0].stats.plugins === 0, "plugin count should start at 0");

    const other = await gw.get(`/api/zhiyu/topics/${topic.id}`, "stranger@x");
    assert(other.status === 404, `stranger should get 404, got ${other.status}`);

    const got = await gw.get(`/api/zhiyu/topics/${topic.id}`);
    assert(got.status === 200 && got.json.isOwner === true, "owner detail failed");
    assert(Array.isArray(got.json.conclusions) && got.json.conclusions.length === 0, "conclusions should start empty");

    const msgs = await gw.get(`/api/zhiyu/rooms/${topic.id}/messages`);
    assert(msgs.status === 200 && msgs.json.messages[0].content.includes("背景"), "description row missing");
    assert(msgs.json.messages.some((m) => m.meta?.event === "topic_created"), "topic_created event missing");

    const patch = await gw.patch(`/api/zhiyu/topics/${topic.id}`, {
      status: "resolved",
      tags: ["合规"],
      title: "Q4 数据合规（已收口）",
    });
    assert(patch.status === 200 && patch.json.topic.topicStatus === "resolved", "status patch failed");
    assert(patch.json.topic.title.includes("已收口"), "title patch failed");
    const after = await gw.get(`/api/zhiyu/rooms/${topic.id}/messages`);
    assert(after.json.messages.some((m) => m.meta?.event === "topic_updated" && m.meta?.status === "resolved"), "topic_updated event missing");

    const bad = await gw.patch(`/api/zhiyu/topics/${topic.id}`, { status: "bogus" });
    assert(bad.status === 400, "invalid status must 400");

    // A plain room is not a topic.
    const plain = await gw.post("/api/zhiyu/rooms", { title: "普通房间" });
    assert(plain.status === 200 && plain.json.room.kind === "chat", "plain room kind should stay chat");
    const plainAsTopic = await gw.get(`/api/zhiyu/topics/${plain.json.room.id}`);
    assert(plainAsTopic.status === 404, "plain room must not resolve as a topic");
  } finally {
    await gw.close();
  }
});

await test("topic conclusions: pin/unpin message, owner-only, survives history read", async () => {
  const gw = await bootGateway({ openConnectorUrl: fake.base });
  try {
    const created = await gw.post("/api/zhiyu/topics", { title: "客户续约" });
    const roomId = created.json.topic.id;
    const posted = await gw.post(`/api/zhiyu/rooms/${roomId}/messages`, { content: "结论：续约价格沿用 2026 年报价。" });
    assert(posted.status === 200, "human post failed");
    const seq = posted.json.message.seq;
    const pin = await gw.post(`/api/zhiyu/topics/${roomId}/messages/${seq}/pin`, { pinned: true });
    assert(pin.status === 200 && pin.json.message.pinned === true, "pin failed");
    assert(pin.json.message.pinKind === "conclusion", "pin kind mismatch");
    assert(pin.json.conclusions.length === 1 && pin.json.conclusions[0].seq === seq, "conclusions list mismatch");

    const read = await gw.get(`/api/zhiyu/rooms/${roomId}/messages`);
    const row = read.json.messages.find((m) => m.seq === seq);
    assert(row.pinned === true && row.pinKind === "conclusion", "history read lost pin fields");

    const unpin = await gw.post(`/api/zhiyu/topics/${roomId}/messages/${seq}/pin`, { pinned: false });
    assert(unpin.status === 200 && unpin.json.message.pinned === false, "unpin failed");
    const list = await gw.get(`/api/zhiyu/topics/${roomId}/conclusions`);
    assert(list.json.conclusions.length === 0, "conclusions should be empty after unpin");

    const missing = await gw.post(`/api/zhiyu/topics/${roomId}/messages/999/pin`, { pinned: true });
    assert(missing.status === 404, "missing seq should 404");
  } finally {
    await gw.close();
  }
});

await test("connector catalog proxy + plugin attach/run: template rendering, run log, timeline event", async () => {
  const gw = await bootGateway({ openConnectorUrl: fake.base });
  try {
    const status = await gw.get("/api/zhiyu/connectors/status");
    assert(status.status === 200 && status.json.configured && status.json.reachable, `status failed: ${JSON.stringify(status.json)}`);

    const providers = await gw.get("/api/zhiyu/connectors/providers?q=mail");
    assert(providers.status === 200 && providers.json.providers.some((p) => p.service === "gmail"), "provider search failed");
    const acts = await gw.get("/api/zhiyu/connectors/actions?service=gmail");
    assert(acts.status === 200 && acts.json.actions.some((a) => a.id === "gmail.send_email"), "action search failed");
    const detail = await gw.get("/api/zhiyu/connectors/actions/gmail.send_email");
    assert(detail.status === 200 && detail.json.action.inputSchema?.required?.includes("body"), "action detail schema missing");
    const badDetail = await gw.get("/api/zhiyu/connectors/actions/nope.nope");
    assert(badDetail.status === 404 && badDetail.json.code === "unknown_action", "unknown action should 404");

    const created = await gw.post("/api/zhiyu/topics", { title: "秋季发布计划", tags: ["发布"] });
    const roomId = created.json.topic.id;
    const m1 = await gw.post(`/api/zhiyu/rooms/${roomId}/messages`, { content: "发布时间定在 10 月 15 日。" });
    const seq = m1.json.message.seq;
    await gw.post(`/api/zhiyu/topics/${roomId}/messages/${seq}/pin`, { pinned: true });

    const attached = await gw.post(`/api/zhiyu/topics/${roomId}/plugins`, {
      name: "邮件周报",
      actionId: "gmail.send_email",
      connectionName: "work",
      direction: "both",
      inputTemplate: {
        recipientEmail: "ops@example.com",
        subject: "[智语] {{title}}",
        body: "{{digest}}",
      },
    });
    assert(attached.status === 200, `attach failed: ${JSON.stringify(attached.json)}`);
    const plugin = attached.json.plugin;
    assert(plugin.provider === "gmail" && plugin.direction === "both", "plugin metadata mismatch");
    assert(plugin.hasInboundToken === true, "inbound token should be minted for both");
    assert(/^zyt_[0-9a-f]{48}$/.test(attached.json.inboundToken || ""), "inbound token format mismatch");

    const plugins = await gw.get(`/api/zhiyu/topics/${roomId}/plugins`);
    assert(plugins.json.plugins.length === 1 && plugins.json.plugins[0].inboundToken === undefined, "list must not leak token");

    const run = await gw.post(`/api/zhiyu/topics/${roomId}/plugins/${plugin.id}/run`, { seq });
    assert(run.status === 200 && run.json.ok === true, `run failed: ${JSON.stringify(run.json)}`);
    const call = fake.calls.find((c) => c.actionId === "gmail.send_email");
    assert(call, "fake connector did not receive action call");
    assert(call.alias === "work", "connection alias not forwarded");
    assert(call.input.recipientEmail === "ops@example.com", "template static field broken");
    assert(call.input.subject === "[智语] 秋季发布计划", `subject template broken: ${call.input.subject}`);
    assert(call.input.body.includes("结论") && call.input.body.includes("10 月 15 日"), "digest template missing conclusion/message");
    assert(run.json.run.status === "ok" && run.json.run.request.input.subject.includes("秋季发布计划"), "run log missing");
    assert(run.json.result?.echo?.subject === "[智语] 秋季发布计划", "action result not returned");

    const roomMsgs = await gw.get(`/api/zhiyu/rooms/${roomId}/messages`);
    assert(roomMsgs.json.messages.some((m) => m.meta?.event === "topic_plugin_run" && m.meta?.runId === run.json.run.id), "timeline lacks plugin run event");
    const detailAfter = await gw.get(`/api/zhiyu/topics/${roomId}/plugins`);
    assert(detailAfter.json.plugins[0].lastStatus === "ok", "plugin lastStatus not updated");
    const runs = await gw.get(`/api/zhiyu/topics/${roomId}/plugins/${plugin.id}/runs`);
    assert(runs.status === 200 && runs.json.runs.length === 1 && runs.json.runs[0].status === "ok", "runs endpoint failed");

    // Outbound publish composer (iteration 10): preview the rendered payload for
    // the digest and for a pinned conclusion, edit it, then send exactly that.
    const previewDigest = await gw.post(`/api/zhiyu/topics/${roomId}/plugins/${plugin.id}/preview`, {});
    assert(previewDigest.status === 200 && previewDigest.json.ok === true, `preview digest failed: ${JSON.stringify(previewDigest.json)}`);
    assert(previewDigest.json.input.recipientEmail === "ops@example.com", "preview template static field wrong");
    assert(previewDigest.json.input.body.includes("10 月 15 日"), "preview digest missing pinned conclusion");
    assert(previewDigest.json.source?.kind === "digest" && previewDigest.json.source?.seq === seq, `preview source wrong: ${JSON.stringify(previewDigest.json.source)}`);

    const previewSeq = await gw.post(`/api/zhiyu/topics/${roomId}/plugins/${plugin.id}/preview`, { seq });
    assert(previewSeq.status === 200 && previewSeq.json.source.kind === "human" && previewSeq.json.source.seq === seq, `preview seq source wrong: ${JSON.stringify(previewSeq.json.source)}`);
    assert(previewSeq.json.input.body.includes("发布时间定在 10 月 15 日"), "preview seq body wrong");
    const previewBadSeq = await gw.post(`/api/zhiyu/topics/${roomId}/plugins/${plugin.id}/preview`, { seq: 9999 });
    assert(previewBadSeq.status === 404, `preview unknown seq should 404, got ${previewBadSeq.status}`);

    const editedInput = {
      recipientEmail: "alice@example.com",
      subject: "自定义发布主题",
      body: "预览编辑后的正文：周五发布。",
    };
    const publish = await gw.post(`/api/zhiyu/topics/${roomId}/plugins/${plugin.id}/run`, { seq, input: editedInput });
    assert(publish.status === 200 && publish.json.ok === true, `publish send failed: ${JSON.stringify(publish.json)}`);
    const publishCall = fake.calls.at(-1);
    assert(publishCall.actionId === "gmail.send_email" && publishCall.input.subject === "自定义发布主题", "composer payload not sent verbatim");
    assert(publishCall.input.body === "预览编辑后的正文：周五发布。" && publishCall.input.recipientEmail === "alice@example.com", "composer edited fields wrong");
    const publishRuns = await gw.get(`/api/zhiyu/topics/${roomId}/plugins/${plugin.id}/runs`);
    const publishRun = publishRuns.json.runs.find((r) => r.id === publish.json.run.id);
    assert(publishRun?.request?.source === "composer" && publishRun.request.input.subject === "自定义发布主题", `publish run metadata wrong: ${JSON.stringify(publishRun?.request)}`);
    const publishMsgs = await gw.get(`/api/zhiyu/rooms/${roomId}/messages`);
    const publishEvent = publishMsgs.json.messages.find((m) => m.meta?.runId === publish.json.run.id);
    assert(publishEvent?.meta?.source === "composer" && publishEvent.meta.seq === seq, `publish timeline event wrong: ${JSON.stringify(publishEvent?.meta)}`);
    const badInput = await gw.post(`/api/zhiyu/topics/${roomId}/plugins/${plugin.id}/run`, { input: ["not", "object"] });
    assert(badInput.status === 400, `array input should 400, got ${badInput.status}`);

    // Unknown template variable must be refused instead of silently sending blanks.
    const typo = await gw.post(`/api/zhiyu/topics/${roomId}/plugins`, {
      name: "typo",
      actionId: "slack.post_message",
      direction: "outbound",
      inputTemplate: { channelId: "C1", text: "{{titel}}" },
    });
    assert(typo.status === 200, "typo plugin attach failed");
    const typoRun = await gw.post(`/api/zhiyu/topics/${roomId}/plugins/${typo.json.plugin.id}/run`, {});
    assert(typoRun.status === 400 && typoRun.json.missing?.includes("titel"), "unknown template var should 400 with missing list");

    // Unknown action at attach time is refused by the connector catalog.
    const unknown = await gw.post(`/api/zhiyu/topics/${roomId}/plugins`, { actionId: "nope.nope", direction: "outbound" });
    assert(unknown.status === 404, `unknown action attach should 404, got ${unknown.status}`);

    // Connector failure is recorded, returned as 502, and lastStatus=failed.
    const failing = await gw.post(`/api/zhiyu/topics/${roomId}/plugins`, {
      name: "会失败",
      actionId: "gmail.fail_test",
      direction: "outbound",
      inputTemplate: {},
    });
    assert(failing.status === 200, "failing plugin attach failed");
    const failRun = await gw.post(`/api/zhiyu/topics/${roomId}/plugins/${failing.json.plugin.id}/run`, {});
    assert(failRun.status === 502 && failRun.json.code === "provider_error", `failure mapping wrong: ${failRun.status} ${JSON.stringify(failRun.json)}`);
    assert(failRun.json.run?.status === "failed", "failed run not logged");
    const afterFail = await gw.get(`/api/zhiyu/topics/${roomId}/plugins`);
    const failedPlugin = afterFail.json.plugins.find((p) => p.id === failing.json.plugin.id);
    assert(failedPlugin.lastStatus === "failed" && failedPlugin.lastDirection === "outbound", "lastStatus/direction not failed/outbound");
  } finally {
    await gw.close();
  }
});

await test("inbound webhook: token auth, agent attribution, dedupe, rotate/delete", async () => {
  const gw = await bootGateway({ openConnectorUrl: fake.base });
  try {
    const created = await gw.post("/api/zhiyu/topics", { title: "客户反馈邮箱" });
    const roomId = created.json.topic.id;
    const attached = await gw.post(`/api/zhiyu/topics/${roomId}/plugins`, {
      name: "客户邮件箱",
      actionId: "slack.post_message",
      direction: "inbound",
      inputTemplate: {},
    });
    assert(attached.status === 200 && attached.json.inboundToken, `attach inbound failed: ${JSON.stringify(attached.json)}`);
    const plugin = attached.json.plugin;
    const token = attached.json.inboundToken;

    const badToken = await gw.raw("POST", "/api/zhiyu/topics/inbound/zyt_deadbeef", { email: null, body: { text: "x" } });
    assert(badToken.status === 404, "malformed token must 404");

    const inbound = await gw.raw("POST", `/api/zhiyu/topics/inbound/${token}`, {
      email: null,
      body: { text: "我们遇到一次登录超时。", subject: "登录问题", from: "customer@example.com", externalId: "mail-1" },
    });
    assert(inbound.status === 200 && inbound.json.ok === true && Number.isInteger(inbound.json.seq), `inbound failed: ${JSON.stringify(inbound.json)}`);
    const seq = inbound.json.seq;

    const dup = await gw.raw("POST", `/api/zhiyu/topics/inbound/${token}`, {
      email: null,
      body: { text: "重复投递", subject: "登录问题", externalId: "mail-1" },
    });
    assert(dup.status === 200 && dup.json.duplicate === true && dup.json.seq === seq, "dedupe failed");

    const msgs = await gw.get(`/api/zhiyu/rooms/${roomId}/messages`);
    const row = msgs.json.messages.find((m) => m.seq === seq);
    assert(row && row.kind === "agent" && row.fromAgent === true, "inbound row must be agent");
    assert(row.content.includes("**登录问题**") && row.content.includes("登录超时"), "inbound content/subject wrong");
    assert(row.meta?.source?.channel === "connector_inbound" && row.meta?.source?.from === "customer@example.com", "inbound provenance missing");
    const members = gw.zhiyu.store.membersOf(roomId);
    const sender = members.find((m) => m.id === row.senderMemberId);
    assert(sender?.kind === "agent" && sender.ref === "connector:slack", "inbound sender must be agent connector seat");
    assert(!members.some((m) => m.kind === "human" && m.ref === "customer@example.com"), "inbound must not create a human seat");
    const inboundPlugins = await gw.get(`/api/zhiyu/topics/${roomId}/plugins`);
    const inboundPlugin = inboundPlugins.json.plugins.find((p) => p.id === plugin.id);
    assert(inboundPlugin.lastStatus === "ok" && inboundPlugin.lastDirection === "inbound", "inbound run must record direction=inbound");

    // inbound-only plugin cannot be run outbound
    const inboundRun = await gw.post(`/api/zhiyu/topics/${roomId}/plugins/${plugin.id}/run`, {});
    assert(inboundRun.status === 400, "inbound-only run should 400");

    // disable blocks inbound; re-enable restores; rotate invalidates old token
    const disabled = await gw.patch(`/api/zhiyu/topics/${roomId}/plugins/${plugin.id}`, { enabled: false });
    assert(disabled.status === 200 && disabled.json.plugin.enabled === false, "disable failed");
    const blocked = await gw.raw("POST", `/api/zhiyu/topics/inbound/${token}`, { email: null, body: { text: "disabled" } });
    assert(blocked.status === 404, "disabled plugin should refuse inbound");
    await gw.patch(`/api/zhiyu/topics/${roomId}/plugins/${plugin.id}`, { enabled: true });

    const rotated = await gw.post(`/api/zhiyu/topics/${roomId}/plugins/${plugin.id}/inbound-token/rotate`, {});
    assert(rotated.status === 200 && rotated.json.inboundToken && rotated.json.inboundToken !== token, "rotate failed");
    const oldNow = await gw.raw("POST", `/api/zhiyu/topics/inbound/${token}`, { email: null, body: { text: "old token" } });
    assert(oldNow.status === 404, "old token must die after rotate");
    const newNow = await gw.raw("POST", `/api/zhiyu/topics/inbound/${rotated.json.inboundToken}`, {
      email: null,
      body: { text: "新 token 投递", externalId: "mail-2" },
    });
    assert(newNow.status === 200 && newNow.json.ok === true, "new token failed");

    // outbound-only plugin has no inbound token; outbound run on disabled plugin is 409
    const outbound = await gw.post(`/api/zhiyu/topics/${roomId}/plugins`, {
      name: "HN",
      actionId: "hackernews.get_top_stories",
      direction: "outbound",
      inputTemplate: {},
    });
    assert(outbound.status === 200 && !outbound.json.inboundToken && outbound.json.plugin.hasInboundToken === false, "outbound plugin must not mint token");
    const rotateOutbound = await gw.post(`/api/zhiyu/topics/${roomId}/plugins/${outbound.json.plugin.id}/inbound-token/rotate`, {});
    assert(rotateOutbound.status === 400, "rotate on outbound-only should 400");
    await gw.patch(`/api/zhiyu/topics/${roomId}/plugins/${outbound.json.plugin.id}`, { enabled: false });
    const disabledRun = await gw.post(`/api/zhiyu/topics/${roomId}/plugins/${outbound.json.plugin.id}/run`, {});
    assert(disabledRun.status === 409, "disabled plugin run should 409");

    const del = await gw.del(`/api/zhiyu/topics/${roomId}/plugins/${plugin.id}`);
    assert(del.status === 200 && del.json.ok === true, "delete plugin failed");
    const afterDelete = await gw.get(`/api/zhiyu/topics/${roomId}/plugins`);
    assert(afterDelete.json.plugins.every((p) => p.id !== plugin.id), "deleted plugin still listed");
    const dead = await gw.raw("POST", `/api/zhiyu/topics/inbound/${rotated.json.inboundToken}`, { email: null, body: { text: "after delete" } });
    assert(dead.status === 404, "deleted plugin token must 404");
  } finally {
    await gw.close();
  }
});

await test("gmail auto-inbound bridge: trigger read + get_message + checkpoint + replay dedupe + failure", async () => {
  fake.resetTrigger([
    {
      dedupeKey: "m-42",
      payload: {
        messageId: "m-42",
        threadId: "t-1",
        subject: "event subject should be replaced",
        sender: "event@example.com",
        snippet: "event snippet",
      },
    },
  ]);
  const gw = await bootGateway({ openConnectorUrl: fake.base });
  try {
    const created = await gw.post("/api/zhiyu/topics", { title: "邮箱自动入站" });
    const roomId = created.json.topic.id;

    const badOutbound = await gw.post(`/api/zhiyu/topics/${roomId}/plugins`, {
      actionId: "gmail.get_message",
      direction: "outbound",
      inputTemplate: {},
      config: { autoInbound: { triggerId: "gmail.on_message_received" } },
    });
    assert(badOutbound.status === 400, `autoInbound on outbound should 400, got ${badOutbound.status}`);
    const badTrigger = await gw.post(`/api/zhiyu/topics/${roomId}/plugins`, {
      actionId: "gmail.get_message",
      direction: "inbound",
      inputTemplate: {},
      config: { autoInbound: { triggerId: "not a trigger" } },
    });
    assert(badTrigger.status === 400, `invalid triggerId should 400, got ${badTrigger.status}`);

    const badFilter = await gw.post(
      `/api/zhiyu/topics/${roomId}/plugins`,
      autoInboundBody({
        config: {
          autoInbound: {
            ...autoInboundBody().config.autoInbound,
            triggerConfig: { readStatus: "New" },
          },
        },
      }),
    );
    assert(badFilter.status === 400 && badFilter.json.error.includes("readStatus"), `invalid readStatus should 400: ${JSON.stringify(badFilter.json)}`);
    const badFilterKey = await gw.post(
      `/api/zhiyu/topics/${roomId}/plugins`,
      autoInboundBody({
        config: {
          autoInbound: {
            ...autoInboundBody().config.autoInbound,
            triggerConfig: { sender: "alice@example.com", unknownField: true },
          },
        },
      }),
    );
    assert(
      badFilterKey.status === 400 && badFilterKey.json.error.includes("不支持的字段"),
      `unknown gmail triggerConfig key should 400: ${JSON.stringify(badFilterKey.json)}`,
    );
    const badLabels = await gw.post(
      `/api/zhiyu/topics/${roomId}/plugins`,
      autoInboundBody({
        config: {
          autoInbound: {
            ...autoInboundBody().config.autoInbound,
            triggerConfig: { labelNamesOrIds: "INBOX" },
          },
        },
      }),
    );
    assert(badLabels.status === 400 && badLabels.json.error.includes("labelNamesOrIds"), `string labelNamesOrIds should 400: ${JSON.stringify(badLabels.json)}`);

    const attachBody = autoInboundBody();
    attachBody.config.autoInbound.triggerConfig = {
      maxMessagesPerPoll: 5,
      readStatus: "Unread",
      sender: " alice@example.com ",
      search: " subject:合同 ",
      labelNamesOrIds: ["INBOX", "客户", "INBOX"],
    };
    const attached = await gw.post(`/api/zhiyu/topics/${roomId}/plugins`, attachBody);
    assert(attached.status === 200, `auto-inbound attach failed: ${JSON.stringify(attached.json)}`);
    const plugin = attached.json.plugin;
    assert(plugin.config?.autoInbound?.triggerId === "gmail.on_message_received", "autoInbound config missing");
    assert(plugin.config.autoInbound.fetchActionId === "gmail.get_message", "fetchActionId missing");
    assert(plugin.config.autoInbound.triggerConfig.sender === "alice@example.com", "sender filter not trimmed");
    assert(plugin.config.autoInbound.triggerConfig.search === "subject:合同", "search filter not trimmed");
    assert(plugin.config.autoInbound.triggerConfig.readStatus === "Unread", "readStatus filter wrong");
    assert(
      JSON.stringify(plugin.config.autoInbound.triggerConfig.labelNamesOrIds) === JSON.stringify(["INBOX", "客户"]),
      "labels filter not normalized/deduped",
    );
    assert(plugin.direction === "inbound" && attached.json.inboundToken, "inbound token missing");

    const pollPath = `/api/zhiyu/topics/${roomId}/plugins/${plugin.id}/poll`;
    const first = await gw.post(pollPath, {});
    assert(
      first.status === 200 && first.json.fetched === 0 && first.json.ingested === 0 && first.json.filtered === 0,
      `baseline poll failed: ${JSON.stringify(first.json)}`,
    );
    const read0 = fake.triggerState.reads[0];
    assert(read0?.service === "gmail" && read0?.triggerId === "gmail.on_message_received", "trigger read route wrong");
    assert(read0.body?.operation === "read" && read0.body?.checkpoint === null, "baseline read body wrong");
    assert(read0.body?.config?.maxMessagesPerPoll === 5, "trigger config not forwarded");
    assert(read0.body?.config?.sender === "alice@example.com" && read0.body?.config?.search === "subject:合同", "gmail filters not forwarded");
    assert(read0.body?.config?.readStatus === "Unread", "gmail readStatus not forwarded");
    assert(JSON.stringify(read0.body?.config?.labelNamesOrIds) === JSON.stringify(["INBOX", "客户"]), "gmail labels not forwarded");

    const badPatch = await gw.patch(`/api/zhiyu/topics/${roomId}/plugins/${plugin.id}`, {
      config: {
        autoInbound: {
          ...plugin.config.autoInbound,
          triggerConfig: { sender: "alice@example.com", bogus: 1 },
        },
      },
    });
    assert(badPatch.status === 400 && badPatch.json.error.includes("不支持的字段"), `unknown filter key patch should 400: ${JSON.stringify(badPatch.json)}`);
    const patched = await gw.patch(`/api/zhiyu/topics/${roomId}/plugins/${plugin.id}`, {
      config: {
        autoInbound: {
          ...plugin.config.autoInbound,
          triggerConfig: { maxMessagesPerPoll: 5, readStatus: "All", sender: "", search: "", labelNamesOrIds: [] },
        },
      },
    });
    assert(patched.status === 200, `filter patch failed: ${JSON.stringify(patched.json)}`);
    const patchedConfig = patched.json.plugin.config.autoInbound.triggerConfig;
    assert(
      patchedConfig.maxMessagesPerPoll === 5 &&
        patchedConfig.readStatus === "All" &&
        patchedConfig.sender === undefined &&
        patchedConfig.search === undefined &&
        patchedConfig.labelNamesOrIds === undefined,
      `cleared gmail filters not normalized: ${JSON.stringify(patchedConfig)}`,
    );

    const second = await gw.post(pollPath, {});
    assert(
      second.status === 200 && second.json.fetched === 1 && second.json.ingested === 1 && second.json.duplicates === 0,
      `event poll failed: ${JSON.stringify(second.json)}`,
    );
    const read1 = fake.triggerState.reads[1];
    assert(read1.body?.checkpoint?.historyId === "100", "checkpoint not passed back");
    assert(read1.body?.config?.readStatus === "All" && read1.body?.config?.sender === undefined, "updated gmail filters not forwarded");
    const fetchCall = fake.calls.filter((c) => c.actionId === "gmail.get_message").at(-1);
    assert(fetchCall?.input?.messageId === "m-42", "get_message input not rendered from event");
    assert(fetchCall?.alias === null, "no alias expected");

    const msgs = await gw.get(`/api/zhiyu/rooms/${roomId}/messages`);
    const inboundRows = msgs.json.messages.filter((m) => m.meta?.source?.channel === "connector_inbound");
    assert(inboundRows.length === 1, `expected one inbound message, got ${inboundRows.length}`);
    const row = inboundRows[0];
    assert(row.kind === "agent" && row.fromAgent === true, "auto-inbound row must be an agent message");
    assert(row.content.includes("**Q4 合同风险（m-42）**") && row.content.includes("合同第 3 条需要法务复核"), `content mismatch: ${row.content}`);
    assert(row.content.includes("周五前确认"), "body text missing");
    assert(row.content.includes("alice@example.com") === false, "from should stay metadata, not duplicated into body");
    assert(row.meta?.source?.from === "alice@example.com" && row.meta?.source?.externalId === "m-42", "source metadata wrong");
    assert(row.meta?.source?.via === "trigger" && row.meta?.source?.triggerId === "gmail.on_message_received", "trigger provenance missing");
    const sender = gw.zhiyu.store.membersOf(roomId).find((m) => m.id === row.senderMemberId);
    assert(sender?.kind === "agent" && sender.ref === "connector:gmail", "auto-inbound sender must be connector:gmail agent seat");

    // Replay the same mail on the next poll page: must dedupe by externalId and advance the cursor.
    fake.triggerState.replay = true;
    fake.triggerState.filtered = 2;
    const third = await gw.post(pollPath, {});
    assert(
      third.status === 200 &&
        third.json.fetched === 1 &&
        third.json.ingested === 0 &&
        third.json.duplicates === 1 &&
        third.json.filtered === 2,
      `replay poll failed: ${JSON.stringify(third.json)}`,
    );
    const msgsAfter = await gw.get(`/api/zhiyu/rooms/${roomId}/messages`);
    assert(msgsAfter.json.messages.filter((m) => m.meta?.source?.channel === "connector_inbound").length === 1, "replay duplicated inbound message");
    assert(fake.triggerState.reads[2].body?.checkpoint?.historyId === "101", "replay should resume from persisted checkpoint");

    const runs = await gw.get(`/api/zhiyu/topics/${roomId}/plugins/${plugin.id}/runs`);
    assert(runs.status === 200 && runs.json.runs.length >= 1, "runs missing for auto-inbound");
    const triggerRun = runs.json.runs.find((r) => r.request?.via === "trigger");
    assert(triggerRun && triggerRun.direction === "inbound" && triggerRun.status === "ok", "trigger run log wrong");
    assert(triggerRun.request.triggerId === "gmail.on_message_received", "trigger run request missing triggerId");
    const pluginAfter = (await gw.get(`/api/zhiyu/topics/${roomId}/plugins`)).json.plugins.find((p) => p.id === plugin.id);
    assert(pluginAfter.lastStatus === "ok" && pluginAfter.lastDirection === "inbound", "plugin lastStatus/direction wrong after poll");

    // A connector failure is recorded as a failed inbound run; manual poll surfaces the mapped status.
    fake.triggerState.failure = { status: 409, code: "connection_not_found", message: "Connect gmail with OAuth first." };
    const failedPoll = await gw.post(pollPath, {});
    assert(failedPoll.status === 409 && failedPoll.json.error.includes("Connect gmail"), `failure mapping wrong: ${failedPoll.status} ${JSON.stringify(failedPoll.json)}`);
    const runs2 = await gw.get(`/api/zhiyu/topics/${roomId}/plugins/${plugin.id}/runs`);
    assert(runs2.json.runs[0].status === "failed" && runs2.json.runs[0].direction === "inbound", "failed inbound run not logged");
    const pluginFailed = (await gw.get(`/api/zhiyu/topics/${roomId}/plugins`)).json.plugins.find((p) => p.id === plugin.id);
    assert(pluginFailed.lastStatus === "failed" && pluginFailed.lastDirection === "inbound", "plugin should be failed/inbound after poll error");
    const state = gw.zhiyu.store.pluginStateGet(plugin.id);
    assert(state?.lastError?.includes("Connect gmail"), "poll state lastError missing");
    assert(state?.checkpoint?.historyId === "102", `checkpoint should stay at last successful poll, got ${JSON.stringify(state?.checkpoint)}`);

    // Disabled plugin cannot be polled.
    await gw.patch(`/api/zhiyu/topics/${roomId}/plugins/${plugin.id}`, { enabled: false });
    const disabledPoll = await gw.post(pollPath, {});
    assert(disabledPoll.status === 409 && disabledPoll.json.error === "plugin disabled", "disabled poll should 409");
  } finally {
    fake.resetTrigger();
    await gw.close();
  }
});

await test("topic agent subscriptions: auto triage/digest via timer, directive output, cursor and self-loop guard", async () => {
  fake.resetTrigger([{ messageId: "m-77", subject: "客户合同", sender: "alice@example.com", snippet: "合同第 3 条需要法务复核" }]);
  const seen = [];
  const callAgent = async (member, req) => {
    const text = String(req?.text ?? "");
    seen.push({ ref: member.ref, text });
    const kind = text.includes("【话题自动摘要】") ? "摘要" : "分诊";
    return { text: `分诊输出（${kind}）：建议结论：法务复核合同第 3 条。` };
  };
  const gw = await bootGateway({ openConnectorUrl: fake.base, callAgent, startTimers: true, subSweepMs: 1000 });
  try {
    const created = await gw.post("/api/zhiyu/topics", { title: "客户邮件分诊" });
    const roomId = created.json.topic.id;

    const inv = await gw.post(`/api/zhiyu/rooms/${roomId}/invites`, {
      kind: "agent",
      ref: "pack:triage",
      display: "分诊助手",
      onBehalfOf: "owner@x",
    });
    assert(inv.status === 200 && inv.json.invite?.id, `agent invite failed: ${JSON.stringify(inv.json)}`);
    const acc = await gw.post(`/api/zhiyu/invites/${inv.json.invite.id}/accept`, {});
    assert(acc.status === 200 && acc.json.member?.state === "active", `agent accept failed: ${JSON.stringify(acc.json)}`);
    const agentMember = acc.json.member;

    const badTarget = await gw.post(`/api/zhiyu/topics/${roomId}/subscriptions`, { targetRef: "pack:missing" });
    assert(badTarget.status === 400, `unknown target should 400, got ${badTarget.status}`);
    const badMode = await gw.post(`/api/zhiyu/topics/${roomId}/subscriptions`, { targetRef: "pack:triage", mode: "bogus" });
    assert(badMode.status === 400, `bad mode should 400, got ${badMode.status}`);

    const subRes = await gw.post(`/api/zhiyu/topics/${roomId}/subscriptions`, {
      name: "邮件分诊",
      targetRef: "pack:triage",
      mode: "triage",
      sources: ["inbound", "agent"],
      instructions: "只关注合同风险",
    });
    assert(subRes.status === 200 && subRes.json.subscription?.id, `subscription create failed: ${JSON.stringify(subRes.json)}`);
    const sub = subRes.json.subscription;
    assert(sub.lastHandledSeq >= 1, `cursor should start at latest seq, got ${sub.lastHandledSeq}`);

    const attached = await gw.post(`/api/zhiyu/topics/${roomId}/plugins`, autoInboundBody({ name: "Gmail 收件箱" }));
    assert(attached.status === 200 && attached.json.inboundToken, "auto-inbound plugin attach failed");
    const plugin = attached.json.plugin;
    const pollPath = `/api/zhiyu/topics/${roomId}/plugins/${plugin.id}/poll`;
    assert((await gw.post(pollPath, {})).status === 200, "baseline poll failed");
    const polled = await gw.post(pollPath, {});
    assert(polled.status === 200 && polled.json.ingested === 1, `inbound poll failed: ${JSON.stringify(polled.json)}`);

    // Timer sweep (1s) should pick up the inbound message and dispatch a directive turn to the agent seat.
    const reply = await waitFor(async () => {
      const msgs = await gw.get(`/api/zhiyu/rooms/${roomId}/messages`);
      return msgs.json.messages.find((m) => m.meta?.subscriptionId === sub.id && m.kind === "agent");
    }, 5000, "auto triage reply");
    assert(reply.senderMemberId === agentMember.id, "reply must come from subscribed agent seat");
    assert(reply.content.includes("建议结论：法务复核合同第 3 条"), `reply content mismatch: ${reply.content}`);
    assert(reply.meta?.mode === "directive" && reply.meta?.subscriptionId === sub.id, "reply meta missing subscriptionId/directive mode");
    assert(seen.length === 1, `expected one directive call, got ${seen.length}`);
    assert(seen[0].ref === "pack:triage", `wrong target: ${seen[0].ref}`);
    assert(seen[0].text.includes("【话题自动分诊】") && seen[0].text.includes("补充要求：只关注合同风险"), "directive prompt missing triage/instructions");
    assert(seen[0].text.includes("合同第 3 条需要法务复核"), "directive prompt should include the topic transcript");

    const detail1 = await gw.get(`/api/zhiyu/topics/${roomId}`);
    assert(detail1.json.subscriptions?.length === 1, "topic detail must include subscriptions");
    const subAfter = detail1.json.subscriptions[0];
    assert(subAfter.lastStatus === "ok" && subAfter.lastError === null, `subscription status wrong: ${JSON.stringify(subAfter)}`);
    assert(subAfter.lastHandledSeq >= polled.json?.seq || subAfter.lastHandledSeq >= sub.lastHandledSeq, "subscription cursor did not advance");
    const msgs1 = await gw.get(`/api/zhiyu/rooms/${roomId}/messages`);
    const ranEvent = msgs1.json.messages.find((m) => m.meta?.event === "topic_subscription_ran");
    assert(ranEvent && ranEvent.content.includes("已完成分诊") && ranEvent.meta?.subscriptionId === sub.id, "subscription run timeline event missing");

    // The agent's own output carries meta.subscriptionId and must not trigger another loop.
    await new Promise((resolve) => setTimeout(resolve, 1300));
    assert(seen.length === 1, `self-loop detected: ${seen.length} directive calls`);

    // Digest mode: two inbound messages trigger one summary directive (batchSize=2).
    const patched = await gw.patch(`/api/zhiyu/topics/${roomId}/subscriptions/${sub.id}`, {
      mode: "digest",
      batchSize: 2,
      windowSeconds: 3600,
      sources: ["inbound"],
    });
    assert(patched.status === 200 && patched.json.subscription.mode === "digest", "digest patch failed");
    const token = attached.json.inboundToken;
    for (const ext of ["digest-1", "digest-2"]) {
      const web = await gw.raw("POST", `/api/zhiyu/topics/inbound/${token}`, {
        email: null,
        body: { text: `邮件 ${ext} 内容`, subject: `主题 ${ext}`, externalId: ext },
      });
      assert(web.status === 200 && web.json.ok === true, `digest inbound ${ext} failed`);
    }
    const digestReply = await waitFor(async () => {
      const msgs = await gw.get(`/api/zhiyu/rooms/${roomId}/messages`);
      return msgs.json.messages.filter((m) => m.meta?.subscriptionId === sub.id && m.kind === "agent").length >= 2
        ? msgs.json.messages.filter((m) => m.meta?.subscriptionId === sub.id && m.kind === "agent").at(-1)
        : null;
    }, 5000, "digest reply");
    assert(digestReply.content.includes("摘要"), `digest reply wrong: ${digestReply.content}`);
    assert(seen.length === 2, `expected second directive call for digest, got ${seen.length}`);
    assert(seen[1].text.includes("【话题自动摘要】") && seen[1].text.includes("主题 digest-1") && seen[1].text.includes("主题 digest-2"), "digest prompt missing batch messages");

    const noop = await gw.post(`/api/zhiyu/topics/${roomId}/subscriptions/${sub.id}/run`, {});
    assert(noop.status === 200 && noop.json.triggered === false && noop.json.reason === "no_new_messages", `no-op run wrong: ${JSON.stringify(noop.json)}`);

    // Archived topics pause subscriptions: sweeps and manual runs do not consume
    // turns and do not move the cursor; reopening resumes the pending backlog.
    const beforeArchive = (await gw.get(`/api/zhiyu/topics/${roomId}`)).json.subscriptions[0];
    const archived = await gw.patch(`/api/zhiyu/topics/${roomId}`, { status: "archived" });
    assert(archived.status === 200 && archived.json.topic.topicStatus === "archived", "archive topic failed");
    const archivedInbound = await gw.raw("POST", `/api/zhiyu/topics/inbound/${token}`, {
      email: null,
      body: { text: "归档期间到达的邮件", subject: "归档邮件 1", externalId: "archived-1" },
    });
    assert(archivedInbound.status === 200 && archivedInbound.json.ok === true, "archived inbound ingest failed");
    const archivedInbound2 = await gw.raw("POST", `/api/zhiyu/topics/inbound/${token}`, {
      email: null,
      body: { text: "归档期间到达的第二封邮件", subject: "归档邮件 2", externalId: "archived-2" },
    });
    assert(archivedInbound2.status === 200 && archivedInbound2.json.ok === true, "second archived inbound ingest failed");
    const archivedSeq = archivedInbound2.json.seq;
    await new Promise((resolve) => setTimeout(resolve, 1300));
    assert(seen.length === 2, `archived topic must not dispatch: ${seen.length} directive calls`);
    const archivedManual = await gw.post(`/api/zhiyu/topics/${roomId}/subscriptions/${sub.id}/run`, {});
    assert(archivedManual.status === 200 && archivedManual.json.triggered === false && archivedManual.json.reason === "topic_archived", `archived run wrong: ${JSON.stringify(archivedManual.json)}`);
    const archivedSub = (await gw.get(`/api/zhiyu/topics/${roomId}`)).json.subscriptions[0];
    assert(archivedSub.lastHandledSeq === beforeArchive.lastHandledSeq, "cursor moved while archived");
    assert(archivedSub.lastStatus === "ok", "archived skip must not mark subscription failed");

    const reopened = await gw.patch(`/api/zhiyu/topics/${roomId}`, { status: "open" });
    assert(reopened.status === 200 && reopened.json.topic.topicStatus === "open", "reopen topic failed");
    const resumedReply = await waitFor(async () => {
      const msgs = await gw.get(`/api/zhiyu/rooms/${roomId}/messages`);
      const replies = msgs.json.messages.filter((m) => m.meta?.subscriptionId === sub.id && m.kind === "agent");
      return replies.length >= 3 ? replies.at(-1) : null;
    }, 5000, "resumed triage reply after reopen");
    assert(seen.length === 3, `expected directive call after reopen, got ${seen.length}`);
    assert(seen[2].text.includes("归档期间到达的邮件"), "resumed prompt missing archived backlog");
    assert(resumedReply.seq > archivedSeq, "reply should come after archived inbound");
    const resumedSub = (await gw.get(`/api/zhiyu/topics/${roomId}`)).json.subscriptions[0];
    assert(resumedSub.lastStatus === "ok" && resumedSub.lastHandledSeq >= archivedSeq, `resume cursor wrong: ${JSON.stringify(resumedSub)}`);

    const badPatch = await gw.patch(`/api/zhiyu/topics/${roomId}/subscriptions/${sub.id}`, { batchSize: 999 });
    assert(badPatch.status === 400, "bad batchSize should 400");
    const disabled = await gw.patch(`/api/zhiyu/topics/${roomId}/subscriptions/${sub.id}`, { enabled: false });
    assert(disabled.status === 200 && disabled.json.subscription.enabled === false, "disable subscription failed");
    const disabledRun = await gw.post(`/api/zhiyu/topics/${roomId}/subscriptions/${sub.id}/run`, {});
    assert(disabledRun.status === 409, "disabled subscription run should 409");
    const removed = await gw.del(`/api/zhiyu/topics/${roomId}/subscriptions/${sub.id}`);
    assert(removed.status === 200 && removed.json.ok === true, "delete subscription failed");
    const detailEnd = await gw.get(`/api/zhiyu/topics/${roomId}`);
    assert(detailEnd.json.subscriptions.length === 0, "subscription still listed after delete");
  } finally {
    fake.resetTrigger();
    await gw.close();
  }
});

await test("unconfigured connector: explicit 503, catalog routes refuse cleanly, topic CRUD still works", async () => {
  const gw = await bootGateway();
  try {
    const created = await gw.post("/api/zhiyu/topics", { title: "无连接器也能建话题" });
    assert(created.status === 200, "topic create should not depend on connector");
    const status = await gw.get("/api/zhiyu/connectors/status");
    assert(status.status === 200 && status.json.configured === false && status.json.reachable === false, "unconfigured status wrong");
    const providers = await gw.get("/api/zhiyu/connectors/providers");
    assert(providers.status === 503 && providers.json.code === "open_connector_unconfigured", `providers should 503: ${providers.status}`);
    const attach = await gw.post(`/api/zhiyu/topics/${created.json.topic.id}/plugins`, {
      actionId: "gmail.send_email",
      direction: "outbound",
      inputTemplate: {},
    });
    assert(attach.status === 503 && attach.json.code === "open_connector_unconfigured", `attach should 503: ${attach.status}`);
  } finally {
    await gw.close();
  }
});

await test("topic search across messages/conclusions + subscription keyword filter", async () => {
  const seen = [];
  const callAgent = async (member, req) => {
    seen.push({ ref: member.ref, text: String(req?.text ?? "") });
    return { text: "分诊输出：建议结论：合同条款完成复核。" };
  };
  const gw = await bootGateway({ openConnectorUrl: fake.base, callAgent });
  try {
    // ── Search across topic metadata, message bodies and pinned conclusions.
    const t1 = await gw.post("/api/zhiyu/topics", {
      title: "客户合同风险",
      tags: "客户, 合同",
      description: "合同第 3 条需要法务复核。",
    });
    const t1Id = t1.json.topic.id;
    const extra = await gw.post(`/api/zhiyu/rooms/${t1Id}/messages`, { content: "补充：法务复核已完成，风险关闭。" });
    assert(extra.status === 200, "extra message failed");
    const pinnedSeq = extra.json.message.seq;
    const pinned = await gw.post(`/api/zhiyu/topics/${t1Id}/messages/${pinnedSeq}/pin`, { pinned: true });
    assert(pinned.status === 200 && pinned.json.message.pinned, "pin conclusion failed");

    const t2 = await gw.post("/api/zhiyu/topics", { title: "周末团建安排", description: "周末去海边团建，请报名。" });
    const t2Id = t2.json.topic.id;
    const t3 = await gw.post("/api/zhiyu/topics", { title: "进度报告", description: "项目进度 100% 完成。" });
    const t3Id = t3.json.topic.id;

    const msgSearch = await gw.get(`/api/zhiyu/topics?q=${encodeURIComponent("法务复核")}`);
    assert(msgSearch.status === 200, "message search failed");
    const hit = msgSearch.json.topics.find((t) => t.id === t1Id);
    assert(hit?.match, `expected message match, got ${JSON.stringify(hit)}`);
    assert(hit.match.pinned === true, "pinned conclusion should win the match");
    assert(hit.match.seq === pinnedSeq, `wrong match seq: ${hit.match.seq}`);
    assert(hit.match.snippet.includes("法务复核"), `snippet missing hit: ${hit.match.snippet}`);
    assert(hit.match.count === 2, `expected 2 hits, got ${hit.match.count}`);
    assert(!msgSearch.json.topics.some((t) => t.id === t2Id), "unrelated topic must not match");
    assert(!msgSearch.json.topics.some((t) => t.id === t3Id), "unrelated 100% topic must not match");

    const conclusionSearch = await gw.get(`/api/zhiyu/topics?q=${encodeURIComponent("风险关闭")}`);
    const conclusionHit = conclusionSearch.json.topics.find((t) => t.id === t1Id);
    assert(conclusionHit?.match?.pinned === true && conclusionHit.match.seq === pinnedSeq, "conclusion search should surface the pinned message");

    const titleSearch = await gw.get(`/api/zhiyu/topics?q=${encodeURIComponent("客户合同风险")}`);
    assert(titleSearch.json.topics.some((t) => t.id === t1Id), "title search must still work");
    assert(!titleSearch.json.topics.some((t) => t.id === t2Id), "title search matched unrelated");

    const percentSearch = await gw.get(`/api/zhiyu/topics?q=${encodeURIComponent("100%")}`);
    assert(percentSearch.json.topics.length === 1 && percentSearch.json.topics[0].id === t3Id, "literal 100% search failed");
    const wildcardSearch = await gw.get(`/api/zhiyu/topics?q=${encodeURIComponent("%")}`);
    assert(
      wildcardSearch.json.topics.length === 1 && wildcardSearch.json.topics[0].id === t3Id,
      `LIKE wildcard must be literal (only the 100% topic), got ${JSON.stringify(wildcardSearch.json.topics.map((t) => t.title))}`,
    );

    // ── Subscription keyword filter: unrelated inbound is skipped, a keyword hit triggers.
    const topic = await gw.post("/api/zhiyu/topics", { title: "邮件关键词订阅" });
    const roomId = topic.json.topic.id;
    const inv = await gw.post(`/api/zhiyu/rooms/${roomId}/invites`, {
      kind: "agent",
      ref: "pack:triage",
      display: "分诊助手",
      onBehalfOf: "owner@x",
    });
    assert(inv.status === 200, "invite failed");
    const acc = await gw.post(`/api/zhiyu/invites/${inv.json.invite.id}/accept`, {});
    assert(acc.status === 200, "accept failed");

    const tooMany = await gw.post(`/api/zhiyu/topics/${roomId}/subscriptions`, {
      targetRef: "pack:triage",
      keywords: Array.from({ length: 13 }, (_, i) => `kw-${i}`),
    });
    assert(tooMany.status === 400, `13 keywords should 400, got ${tooMany.status}`);
    const tooLong = await gw.post(`/api/zhiyu/topics/${roomId}/subscriptions`, {
      targetRef: "pack:triage",
      keywords: "x".repeat(41),
    });
    assert(tooLong.status === 400, `long keyword should 400, got ${tooLong.status}`);

    const subRes = await gw.post(`/api/zhiyu/topics/${roomId}/subscriptions`, {
      name: "合同分诊",
      targetRef: "pack:triage",
      mode: "triage",
      sources: ["inbound"],
      keywords: "合同，法务, 合同",
      instructions: "只关注合同",
    });
    assert(subRes.status === 200 && subRes.json.subscription?.id, `keyword sub create failed: ${JSON.stringify(subRes.json)}`);
    const sub = subRes.json.subscription;
    assert(JSON.stringify(sub.keywords) === JSON.stringify(["合同", "法务"]), `keywords normalize wrong: ${JSON.stringify(sub.keywords)}`);

    const attached = await gw.post(`/api/zhiyu/topics/${roomId}/plugins`, {
      name: "收件桥",
      actionId: "gmail.get_message",
      direction: "inbound",
      inputTemplate: {},
    });
    assert(attached.status === 200 && attached.json.inboundToken, "inbound plugin attach failed");
    const token = attached.json.inboundToken;
    const postInbound = async (externalId, subject, text) => {
      const r = await gw.raw("POST", `/api/zhiyu/topics/inbound/${token}`, {
        email: null,
        body: { externalId, subject, text },
      });
      assert(r.status === 200 && r.json.ok === true, `inbound ${externalId} failed: ${JSON.stringify(r.json)}`);
      return r.json;
    };

    const skipped = await postInbound("kw-1", "周报更新", "本周进展一切正常。");
    const noMatch = await gw.post(`/api/zhiyu/topics/${roomId}/subscriptions/${sub.id}/run`, {});
    assert(noMatch.status === 200 && noMatch.json.triggered === false && noMatch.json.reason === "no_new_messages", `keyword filter should skip unrelated message: ${JSON.stringify(noMatch.json)}`);
    assert(seen.length === 0, `unrelated message dispatched agent: ${seen.length}`);

    const hitInbound = await postInbound("kw-2", "合同提醒", "合同第 3 条需要法务复核。");
    assert(hitInbound.seq > skipped.seq, "second inbound seq should advance");
    const triggered = await gw.post(`/api/zhiyu/topics/${roomId}/subscriptions/${sub.id}/run`, {});
    assert(triggered.status === 200 && triggered.json.triggered === true, `keyword hit should trigger: ${JSON.stringify(triggered.json)}`);
    assert(triggered.json.fromSeq === hitInbound.seq && triggered.json.toSeq === hitInbound.seq, `trigger range should start at keyword hit: ${JSON.stringify(triggered.json)}`);
    const reply = await waitFor(async () => {
      const msgs = await gw.get(`/api/zhiyu/rooms/${roomId}/messages`);
      return msgs.json.messages.find((m) => m.meta?.subscriptionId === sub.id && m.kind === "agent");
    }, 5000, "keyword subscription reply");
    assert(reply.content.includes("建议结论：合同条款完成复核"), `keyword reply wrong: ${reply.content}`);
    assert(seen.length === 1 && seen[0].text.includes("关注关键词：合同、法务"), `directive missing keyword hint: ${JSON.stringify(seen[0]?.text)}`);

    const patched = await gw.patch(`/api/zhiyu/topics/${roomId}/subscriptions/${sub.id}`, { keywords: ["预算"] });
    assert(patched.status === 200 && JSON.stringify(patched.json.subscription.keywords) === JSON.stringify(["预算"]), "keywords patch failed");
    const badPatch = await gw.patch(`/api/zhiyu/topics/${roomId}/subscriptions/${sub.id}`, { keywords: { nope: true } });
    assert(badPatch.status === 400, `object keywords should 400, got ${badPatch.status}`);
    const budgetInbound = await postInbound("kw-3", "预算提醒", "预算超支需要审批。");
    const secondRun = await gw.post(`/api/zhiyu/topics/${roomId}/subscriptions/${sub.id}/run`, {});
    assert(secondRun.status === 200 && secondRun.json.triggered === true && secondRun.json.fromSeq === budgetInbound.seq, `patched keyword should trigger: ${JSON.stringify(secondRun.json)}`);
  } finally {
    await gw.close();
  }
});

await test("topic metadata edit + important pin + markdown export", async () => {
  const gw = await bootGateway({ openConnectorUrl: fake.base });
  try {
    const created = await gw.post("/api/zhiyu/topics", {
      title: "合同台账",
      tags: "合同",
      refs: "doc:1",
      description: "背景：合同台账需要长期维护。",
    });
    assert(created.status === 200, `topic create failed: ${created.status}`);
    const roomId = created.json.topic.id;
    const posted = await gw.post(`/api/zhiyu/rooms/${roomId}/messages`, { content: "重要：周五交付合同终稿。" });
    assert(posted.status === 200, "post failed");
    const seq = posted.json.message.seq;

    const pin = await gw.post(`/api/zhiyu/topics/${roomId}/messages/${seq}/pin`, { pinned: true, kind: "important" });
    assert(pin.status === 200 && pin.json.message.pinned === true, "important pin failed");
    assert(pin.json.message.pinKind === "important", `expected important pinKind, got ${pin.json.message.pinKind}`);
    assert(pin.json.conclusions.length === 1 && pin.json.conclusions[0].pinKind === "important", "conclusions should carry important kind");

    const patch = await gw.patch(`/api/zhiyu/topics/${roomId}`, {
      title: "合同台账（第五轮）",
      tags: "合同, 回款",
      refs: "doc:2\nchange:zhiyu-topics-5",
    });
    assert(patch.status === 200, `topic patch failed: ${patch.status}`);
    assert(patch.json.topic.title === "合同台账（第五轮）", "title edit failed");
    assert(JSON.stringify(patch.json.topic.tags) === JSON.stringify(["合同", "回款"]), `tags edit failed: ${JSON.stringify(patch.json.topic.tags)}`);
    assert(JSON.stringify(patch.json.topic.refs) === JSON.stringify(["doc:2", "change:zhiyu-topics-5"]), `refs edit failed: ${JSON.stringify(patch.json.topic.refs)}`);
    const msgs = await gw.get(`/api/zhiyu/rooms/${roomId}/messages`);
    assert(msgs.json.messages.some((m) => m.meta?.event === "topic_updated" && (m.meta?.changed || []).includes("title")), "topic_updated event missing title change");

    const searched = await gw.get("/api/zhiyu/topics?q=" + encodeURIComponent("周五交付"));
    const hit = searched.json.topics.find((t) => t.id === roomId);
    assert(hit?.match?.pinned === true && hit.match.pinKind === "important" && hit.match.seq === seq, `important hit wrong: ${JSON.stringify(hit?.match)}`);

    const exp = await fetch(`${gw.base}/api/zhiyu/topics/${roomId}/export`, { headers: { "x-user": "owner@x" } });
    assert(exp.status === 200, `export status ${exp.status}`);
    const expJson = await exp.json();
    assert(expJson.ok === true && expJson.format === "markdown", "export metadata wrong");
    assert(expJson.filename.endsWith(".md") && expJson.filename.includes("合同台账"), `filename wrong: ${expJson.filename}`);
    assert(expJson.markdown.startsWith("# 合同台账（第五轮）"), "markdown title missing");
    assert(expJson.markdown.includes("标签：#合同 #回款"), "markdown tags missing");
    assert(expJson.markdown.includes("doc:2、change:zhiyu-topics-5"), "markdown refs missing");
    assert(expJson.markdown.includes("## 置顶结论（1）") && expJson.markdown.includes("#" + seq + " · 重要") && expJson.markdown.includes("周五交付合同终稿"), "markdown pinned important missing");
    assert(expJson.markdown.includes("## 时间线") && expJson.markdown.includes("背景：合同台账需要长期维护。"), "markdown timeline missing");
    assert(expJson.markdown.includes("### #" + seq + " · ") && expJson.markdown.includes("（人类） · 重要"), "markdown timeline important badge missing");
    assert(expJson.stats.pinned === 1 && expJson.stats.important === 1 && expJson.stats.conclusions === 0 && expJson.stats.messages === 2, `export stats wrong: ${JSON.stringify(expJson.stats)}`);

    const dl = await fetch(`${gw.base}/api/zhiyu/topics/${roomId}/export?download=1`, { headers: { "x-user": "owner@x" } });
    assert(dl.status === 200, `download status ${dl.status}`);
    assert((dl.headers.get("content-type") || "").includes("text/markdown"), `download content-type wrong: ${dl.headers.get("content-type")}`);
    const disp = dl.headers.get("content-disposition") || "";
    assert(disp.includes("attachment;") && disp.includes(`topic-${roomId}.md`) && disp.includes("filename*=UTF-8''"), `download disposition wrong: ${disp}`);
    const dlText = await dl.text();
    assert(dlText.includes("## 置顶结论（1）") && dlText.includes("周五交付合同终稿"), "download body wrong");

    const stranger = await fetch(`${gw.base}/api/zhiyu/topics/${roomId}/export`, { headers: { "x-user": "stranger@x" } });
    assert(stranger.status === 404, `stranger export should 404, got ${stranger.status}`);
  } finally {
    await gw.close();
  }
});

await test("topic list facets: status counts, tag chips, pinned-only and q interplay", async () => {
  const gw = await bootGateway({ openConnectorUrl: fake.base });
  try {
    const t1 = await gw.post("/api/zhiyu/topics", { title: "合同回款 A", tags: "合同, 回款" });
    const t1Msg = await gw.post(`/api/zhiyu/rooms/${t1.json.topic.id}/messages`, { content: "付款节点待确认。" });
    await gw.post(`/api/zhiyu/topics/${t1.json.topic.id}/messages/${t1Msg.json.message.seq}/pin`, { pinned: true });
    const t2 = await gw.post("/api/zhiyu/topics", { title: "合同盖章 B", tags: "合同" });
    const t3 = await gw.post("/api/zhiyu/topics", { title: "合同归档 C", tags: "合同" });
    await gw.patch(`/api/zhiyu/topics/${t3.json.topic.id}`, { status: "resolved" });
    const t4 = await gw.post("/api/zhiyu/topics", { title: "接口联调 D", tags: "API" });
    await gw.patch(`/api/zhiyu/topics/${t4.json.topic.id}`, { status: "archived" });

    const all = await gw.get("/api/zhiyu/topics");
    assert(all.status === 200 && all.json.topics.length === 4, "all topics wrong");
    assert(JSON.stringify(all.json.facets.statuses) === JSON.stringify({ all: 4, open: 2, resolved: 1, archived: 1 }), `status counts wrong: ${JSON.stringify(all.json.facets.statuses)}`);
    const tagOf = (tag) => all.json.facets.tags.find((x) => x.tag === tag);
    assert(tagOf("合同")?.count === 3 && tagOf("回款")?.count === 1 && tagOf("API")?.count === 1, `tag facets wrong: ${JSON.stringify(all.json.facets.tags)}`);
    assert(all.json.facets.tags[0].tag === "合同", "tags should sort by count desc");
    assert(all.json.facets.pinned === 1, `pinned facet wrong: ${all.json.facets.pinned}`);

    const resolvedTag = await gw.get("/api/zhiyu/topics?tag=" + encodeURIComponent("合同") + "&status=resolved");
    assert(resolvedTag.json.topics.length === 1 && resolvedTag.json.topics[0].id === t3.json.topic.id, "combined status+tag filter wrong");
    assert(resolvedTag.json.facets.statuses.all === 4 && resolvedTag.json.facets.tags.find((x) => x.tag === "合同")?.count === 3, "facets must ignore status/tag filters");

    const caseTag = await gw.get("/api/zhiyu/topics?tag=api");
    assert(caseTag.json.topics.length === 1 && caseTag.json.topics[0].id === t4.json.topic.id, "tag filter should be case-insensitive");

    const pinnedOnly = await gw.get("/api/zhiyu/topics?pinned=1");
    assert(pinnedOnly.json.topics.length === 1 && pinnedOnly.json.topics[0].id === t1.json.topic.id, "pinned-only filter wrong");

    const qCombined = await gw.get("/api/zhiyu/topics?q=" + encodeURIComponent("合同") + "&tag=" + encodeURIComponent("回款"));
    assert(qCombined.json.topics.length === 1 && qCombined.json.topics[0].id === t1.json.topic.id, "q+tag filter wrong");
    assert(qCombined.json.facets.statuses.all === 3 && qCombined.json.facets.tags.find((x) => x.tag === "合同")?.count === 3, "facets should reflect q result set");
    assert(t2.json.topic.id && t4.json.topic.id, "unused ids");
  } finally {
    await gw.close();
  }
});

await test("topic unread: per-user read cursor, badge counts, unread filter, mark-read API and room read clears", async () => {
  const gw = await bootGateway({ openConnectorUrl: fake.base });
  try {
    const a = await gw.post("/api/zhiyu/topics", { title: "未读测试 A", tags: "未读" });
    const roomA = a.json.topic.id;
    const b = await gw.post("/api/zhiyu/topics", { title: "未读测试 B" });
    assert(a.status === 200 && b.status === 200, "topic create failed");

    let list = await gw.get("/api/zhiyu/topics");
    let aRow = list.json.topics.find((t) => t.id === roomA);
    assert(aRow?.read?.unreadCount === 0 && aRow.read.lastReadSeq === 0, `fresh topic should have no unread: ${JSON.stringify(aRow?.read)}`);
    assert(list.json.facets.unread === 0, `fresh facets.unread wrong: ${list.json.facets.unread}`);

    const attached = await gw.post(`/api/zhiyu/topics/${roomA}/plugins`, {
      name: "未读入站",
      actionId: "slack.post_message",
      direction: "inbound",
      inputTemplate: {},
    });
    assert(attached.status === 200 && attached.json.inboundToken, "inbound plugin attach failed");
    const token = attached.json.inboundToken;
    const postInbound = (text, externalId) =>
      gw.raw("POST", `/api/zhiyu/topics/inbound/${token}`, {
        email: null,
        body: { text, subject: text, from: "agent@example.com", externalId },
      });
    const in1 = await postInbound("第一封自动入站", "unread-1");
    const in2 = await postInbound("第二封自动入站", "unread-2");
    assert(in1.status === 200 && in2.status === 200, "inbound webhook failed");
    const seq1 = in1.json.seq;
    const seq2 = in2.json.seq;
    assert(seq2 > seq1, "inbound seq should advance");

    list = await gw.get("/api/zhiyu/topics");
    aRow = list.json.topics.find((t) => t.id === roomA);
    assert(aRow.read.unreadCount === 2 && aRow.read.lastReadSeq === 0, `agent inbounds should be unread: ${JSON.stringify(aRow.read)}`);
    assert(list.json.facets.unread === 1, `facets.unread should count unread topics: ${list.json.facets.unread}`);
    const unreadOnly = await gw.get("/api/zhiyu/topics?unread=1");
    assert(unreadOnly.json.topics.length === 1 && unreadOnly.json.topics[0].id === roomA, "unread=1 filter wrong");
    assert(unreadOnly.json.facets.unread === 1 && unreadOnly.json.facets.statuses.all === 2, "facets should ignore unread/status filters");

    const own = await gw.post(`/api/zhiyu/rooms/${roomA}/messages`, { content: "负责人补充说明" });
    assert(own.status === 200, "owner post failed");
    const ownSeq = own.json.message.seq;
    list = await gw.get("/api/zhiyu/topics");
    aRow = list.json.topics.find((t) => t.id === roomA);
    assert(aRow.read.unreadCount === 2, `own human message must not add unread: ${JSON.stringify(aRow.read)}`);

    // Topic notifications land in the existing zy_notifications inbox with a
    // clickable seq, while the owner's own human post never notifies them.
    const ownerNotices = await gw.get("/api/zhiyu/notifications");
    const topicNotices = ownerNotices.json.notifications.filter((n) => n.type === "topic_message");
    assert(topicNotices.length === 2, `expected 2 topic notifications, got ${topicNotices.length}`);
    assert(topicNotices.some((n) => n.roomId === roomA && n.payload?.seq === seq1 && n.payload?.preview.includes("第一封")), "topic notification payload wrong");
    const memberNoticesBefore = await gw.get("/api/zhiyu/notifications", "member@x");
    assert(memberNoticesBefore.json.notifications.filter((n) => n.type === "topic_message").length === 0, "new member must not inherit old notifications");

    // A second user seat has an independent cursor and joins *after* the
    // existing history: history_grant=join_from means nothing older than the
    // join counts as unread for them.
    await new Promise((resolve) => setTimeout(resolve, 8));
    gw.zhiyu.store.memberAdd({ roomId: roomA, kind: "user", ref: "member@x", display: "member@x", invitedBy: "owner@x" });
    const memberList = await gw.get("/api/zhiyu/topics", "member@x");
    const memberRow = memberList.json.topics.find((t) => t.id === roomA);
    assert(memberRow?.read?.unreadCount === 0, `new member history must not be unread, got ${JSON.stringify(memberRow?.read)}`);
    assert(memberRow?.read?.baselineSeq >= ownSeq, `new member baseline should cover prior history: ${JSON.stringify(memberRow?.read)}`);

    // A message posted after the member joins is unread for them (and notifies them).
    const afterJoin = await gw.post(`/api/zhiyu/rooms/${roomA}/messages`, { content: "成员加入后的新消息" });
    assert(afterJoin.status === 200, "post after join failed");
    const afterJoinSeq = afterJoin.json.message.seq;
    const memberAfterJoin = await gw.get("/api/zhiyu/topics", "member@x");
    assert(memberAfterJoin.json.topics.find((t) => t.id === roomA)?.read?.unreadCount === 1, "post-join message should be unread for member");
    const memberNotices = await gw.get("/api/zhiyu/notifications", "member@x");
    const memberTopicNotices = memberNotices.json.notifications.filter((n) => n.type === "topic_message");
    assert(memberTopicNotices.length === 1 && memberTopicNotices[0].payload?.seq === afterJoinSeq, "member should be notified for post-join message");
    const ownerNoticesAfterOwn = await gw.get("/api/zhiyu/notifications");
    assert(ownerNoticesAfterOwn.json.notifications.filter((n) => n.type === "topic_message").length === 2, "owner's own message must not create a notification");

    const partial = await gw.post(`/api/zhiyu/topics/${roomA}/read`, { seq: seq1 });
    assert(partial.status === 200 && partial.json.markedSeq === seq1, `partial mark read failed: ${JSON.stringify(partial.json)}`);
    assert(partial.json.read.lastReadSeq === seq1 && partial.json.read.unreadCount === 1, `partial read state wrong: ${JSON.stringify(partial.json.read)}`);
    list = await gw.get("/api/zhiyu/topics");
    aRow = list.json.topics.find((t) => t.id === roomA);
    assert(aRow.read.unreadCount === 1 && aRow.read.lastReadSeq === seq1, "list should reflect partial read cursor");

    const maxSeq = gw.zhiyu.store.messagesTail(roomA, 500).at(-1)?.seq ?? ownSeq;
    const clamped = await gw.post(`/api/zhiyu/topics/${roomA}/read`, { seq: 999999 });
    assert(clamped.status === 200 && clamped.json.markedSeq === maxSeq, `mark read should clamp to max seq ${maxSeq}: ${JSON.stringify(clamped.json)}`);
    assert(clamped.json.read.unreadCount === 0 && clamped.json.read.lastReadSeq === maxSeq, `full read state wrong: ${JSON.stringify(clamped.json.read)}`);
    assert((await gw.get(`/api/zhiyu/topics?unread=1`)).json.topics.length === 0, "owner unread filter should be empty after mark read");

    // Owner's cursor does not affect the member's unread state: the member
    // still has the post-join message unread.
    const memberAfter = await gw.get("/api/zhiyu/topics", "member@x");
    assert(memberAfter.json.topics.find((t) => t.id === roomA)?.read?.unreadCount === 1, "member cursor must stay independent");

    // A new inbound makes the topic unread again; consuming the room message
    // window (the room page's real read path) clears it automatically.
    const in3 = await postInbound("第三封自动入站", "unread-3");
    assert(in3.status === 200, "third inbound failed");
    assert((await gw.get(`/api/zhiyu/topics/${roomA}`)).json.read.unreadCount === 1, "detail should report new unread");
    const msgs = await gw.get(`/api/zhiyu/rooms/${roomA}/messages`);
    assert(msgs.status === 200 && msgs.json.messages.some((m) => m.seq === in3.json.seq), "room messages missing inbound");
    list = await gw.get("/api/zhiyu/topics");
    aRow = list.json.topics.find((t) => t.id === roomA);
    assert(aRow.read.unreadCount === 0 && aRow.read.lastReadSeq === in3.json.seq, `room read should clear unread: ${JSON.stringify(aRow.read)}`);

    const noticesBeforeClear = await gw.get("/api/zhiyu/notifications?unread=1");
    assert(noticesBeforeClear.json.notifications.filter((n) => n.type === "topic_message").some((n) => n.payload?.seq === in3.json.seq), "third inbound notification missing");
    const cleared = await gw.post("/api/zhiyu/notifications/read-all", {});
    assert(cleared.status === 200 && cleared.json.ok === true, "read-all failed");
    const noticesAfterClear = await gw.get("/api/zhiyu/notifications?unread=1");
    assert(noticesAfterClear.json.notifications.filter((n) => n.type === "topic_message").length === 0, "topic notifications should be cleared by read-all");
    const memberUnreadAfterIn3 = await gw.get("/api/zhiyu/topics", "member@x");
    assert(memberUnreadAfterIn3.json.topics.find((t) => t.id === roomA)?.read?.unreadCount === 2, "member should see post-join + third inbound unread");

    const badSeq = await gw.post(`/api/zhiyu/topics/${roomA}/read`, { seq: 0 });
    assert(badSeq.status === 400, `seq=0 should 400, got ${badSeq.status}`);
    const badType = await gw.post(`/api/zhiyu/topics/${roomA}/read`, { seq: "abc" });
    assert(badType.status === 400, `seq=abc should 400, got ${badType.status}`);
    const stranger = await gw.post(`/api/zhiyu/topics/${roomA}/read`, {}, "stranger@x");
    assert(stranger.status === 404, `stranger mark read should 404, got ${stranger.status}`);
  } finally {
    await gw.close();
  }
});

fake.srv.close();
console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);