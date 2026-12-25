#!/usr/bin/env node
// zhiyu-topics: topic/issue message center + OpenConnector adapter tests.
// Runs against a real Express app + real SQLite store + a local fake
// OpenConnector HTTP server (the same HTTP contract as open-connector-mt).

import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import express from "express";
import { registerZhiyuRoutes } from "../gateway/zhiyu/index.js";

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
        return ok({ ok: true, actionId: id, echo: json?.input ?? null });
      }
    }
    return fail(404, "not_found", `no fake route for ${req.method} ${url.pathname}`);
  });
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  return { srv, base: `http://127.0.0.1:${srv.address().port}`, calls };
}

async function bootGateway({ openConnectorUrl = "" } = {}) {
  const app = express();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "zy-topics-"));
  const zhiyu = registerZhiyuRoutes(app, {
    dataRoot: tmp,
    resolveUser: (req) => (req.headers["x-user"] ? { email: req.headers["x-user"], groups: [] } : null),
    rejectUnauthenticated: (_req, res) => res.status(401).json({ error: "auth" }),
    env: openConnectorUrl ? { OPEN_CONNECTOR_URL: openConnectorUrl } : {},
    ssePollMs: 50,
    startTimers: false,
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
      fs.rmSync(tmp, { recursive: true, force: true });
    },
  };
}

const fake = await startFakeOpenConnector();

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

fake.srv.close();
console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);