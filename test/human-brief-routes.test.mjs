import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { registerHumanBriefRoutes } from "../facet/human-brief-routes.js";

function fakeApp() {
  const routes = new Map();
  return {
    options: (p, h) => routes.set(`OPTIONS ${p}`, h),
    get: (p, h) => routes.set(`GET ${p}`, h),
    post: (p, h) => routes.set(`POST ${p}`, h),
    call(method, p, req = {}) {
      for (const [key, h] of routes.entries()) {
        const [m, pattern] = key.split(" ");
        if (m !== method) continue;
        const ps = pattern.split("/");
        const es = p.split("/");
        if (ps.length !== es.length) continue;
        const params = {};
        let matched = true;
        for (let i = 0; i < ps.length; i += 1) {
          if (ps[i].startsWith(":")) params[ps[i].slice(1)] = es[i];
          else if (ps[i] !== es[i]) {
            matched = false;
            break;
          }
        }
        if (!matched) continue;
        const res = fakeRes();
        h({ query: {}, params, ...req }, res);
        return res.result();
      }
      throw new Error(`no route ${method} ${p}`);
    },
  };
}

function fakeRes() {
  let status = 200;
  let body = null;
  const headers = {};
  return {
    setHeader(k, v) {
      headers[k.toLowerCase()] = v;
    },
    status(n) {
      status = n;
      return this;
    },
    json(v) {
      body = v;
      return this;
    },
    sendStatus(n) {
      status = n;
      return this;
    },
    result() {
      return { status, body, headers };
    },
  };
}

function rawBrief(overrides = {}) {
  return {
    schema: "human-brief/1",
    briefId: "api-brief-001",
    dedupeKey: "api-dedupe-1",
    kind: "decision",
    title: "合同 #C-102 下月到期，建议续签但账期要改",
    summary: ["原合同 2027-01-31 到期，客户已口头同意续签。"],
    whyMe: "续签条款变更需要你拍板。",
    source: { type: "topic", id: "topic-contract-102" },
    evidence: [{ kind: "excerpt", ref: "doc-889#L12" }],
    asks: {
      what: "decide",
      options: [
        { id: "renew", label: "续签" },
        { id: "reject", label: "不续签" },
      ],
    },
    priority: "normal",
    estSeconds: 120,
    ...overrides,
  };
}

test("human brief routes: auth, submit, list, detail, filters", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-human-brief-routes-"));
  const app = fakeApp();
  registerHumanBriefRoutes(app, { resolveUser: (req) => req.user ?? null, storeDir: dir });

  // 匿名 401
  assert.equal(app.call("GET", "/api/human-briefs", {}).status, 401);
  assert.equal(app.call("GET", "/api/human-briefs/api-brief-001", {}).status, 401);
  assert.equal(app.call("POST", "/api/human-briefs", { body: rawBrief() }).status, 401);
  assert.equal(
    app.call("POST", "/api/human-briefs/api-brief-001/actions", { body: { action: "seen" } }).status,
    401,
  );

  const authed = { user: { email: "boss@example.com", name: "Boss" } };

  // 入口校验：泛标题被拒（400 + 错误码）
  let res = app.call("POST", "/api/human-briefs", { ...authed, body: rawBrief({ title: "通知" }) });
  assert.equal(res.status, 400);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.error, "TITLE_NOT_A_CLAIM");
  assert.ok(Array.isArray(res.body.errors) && res.body.errors.length >= 1);

  // 合法投递：缺省 recipient.owner / producedBy.agent 取当前登录者
  res = app.call("POST", "/api/human-briefs", { ...authed, body: rawBrief() });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(res.body.ok, true);
  assert.equal(res.body.briefId, "api-brief-001");
  assert.equal(res.body.brief.recipient.owner, "boss@example.com");
  assert.equal(res.body.brief.producedBy.agent, "boss@example.com");
  assert.equal(res.body.brief.state, "delivered");
  assert.equal(res.body.brief.needsHuman, true);

  // 重复 dedupeKey → 409
  res = app.call("POST", "/api/human-briefs", { ...authed, body: rawBrief({ briefId: "api-brief-dup" }) });
  assert.equal(res.status, 409);
  assert.equal(res.body.error, "DUPLICATE_BRIEF");
  assert.equal(res.body.details.existingBriefId, "api-brief-001");

  // supersedes 出新版本：旧条目标 superseded，新条目 version=2
  res = app.call(
    "POST",
    "/api/human-briefs",
    { ...authed, body: rawBrief({ briefId: "api-brief-002", supersedes: "api-brief-001" }) },
  );
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(res.body.brief.version, 2);

  let detail = app.call("GET", "/api/human-briefs/api-brief-001", authed);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.brief.state, "superseded");
  assert.equal(detail.body.history.length, 2);

  // 列表 + 计数 + 预算
  res = app.call("GET", "/api/human-briefs", authed);
  assert.equal(res.status, 200);
  assert.equal(res.body.schema, "human-brief-api/1");
  assert.equal(res.body.count, 2);
  assert.equal(res.body.counts.total, 2);
  assert.equal(res.body.counts.open, 1);
  assert.equal(res.body.counts.needsHuman, 1);
  assert.equal(res.body.load.openCount, 1);
  assert.equal(res.body.load.openSeconds, 120);

  // 过滤：打开中的 needsHuman
  res = app.call("GET", "/api/human-briefs", { ...authed, query: { needsHuman: "true", includeClosed: "false" } });
  assert.equal(res.body.count, 1);
  assert.equal(res.body.briefs[0].briefId, "api-brief-002");

  // 检索
  res = app.call("GET", "/api/human-briefs", { ...authed, query: { q: "合同" } });
  assert.equal(res.body.count, 2);
  res = app.call("GET", "/api/human-briefs", { ...authed, query: { q: "不存在的关键词" } });
  assert.equal(res.body.count, 0);

  // 未知 id → 404
  res = app.call("GET", "/api/human-briefs/nope", authed);
  assert.equal(res.status, 404);
  assert.equal(res.body.error, "BRIEF_NOT_FOUND");

  // OPTIONS
  const opt = app.call("OPTIONS", "/api/human-briefs", {});
  assert.equal(opt.status, 204);
  assert.ok(String(opt.headers["access-control-allow-methods"]).includes("POST"));
});

test("human brief routes: action write-back and state transition errors", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-human-brief-actions-"));
  const app = fakeApp();
  registerHumanBriefRoutes(app, { resolveUser: (req) => req.user ?? null, storeDir: dir });
  const authed = { user: { email: "boss@example.com", name: "Boss" } };

  let res = app.call("POST", "/api/human-briefs", { ...authed, body: rawBrief({ briefId: "act-001" }) });
  assert.equal(res.status, 201);

  res = app.call("POST", "/api/human-briefs/act-001/actions", { ...authed, body: { action: "seen" } });
  assert.equal(res.status, 200);
  assert.equal(res.body.brief.state, "seen");
  assert.equal(res.body.history.at(-1).by, "boss@example.com");

  res = app.call("POST", "/api/human-briefs/act-001/actions", { ...authed, body: { action: "read" } });
  assert.equal(res.body.brief.state, "read");

  // 非法 option → 400 OPTION_INVALID
  res = app.call("POST", "/api/human-briefs/act-001/actions", { ...authed, body: { action: "decide", option: "bogus" } });
  assert.equal(res.status, 400);
  assert.equal(res.body.error, "OPTION_INVALID");

  res = app.call("POST", "/api/human-briefs/act-001/actions", { ...authed, body: { action: "decide", option: "renew" } });
  assert.equal(res.status, 200);
  assert.equal(res.body.brief.state, "decided");
  assert.equal(res.body.brief.resolution.option, "renew");

  // 终态后再动作 → 409
  res = app.call("POST", "/api/human-briefs/act-001/actions", { ...authed, body: { action: "reply", text: "ok" } });
  assert.equal(res.status, 409);
  assert.equal(res.body.error, "BAD_STATE_TRANSITION");

  // 未知动作 → 400
  res = app.call("POST", "/api/human-briefs/act-001/actions", { ...authed, body: { action: "wat" } });
  assert.equal(res.status, 400);
  assert.equal(res.body.error, "UNKNOWN_ACTION");

  // 未知条目 → 404
  res = app.call("POST", "/api/human-briefs/missing-brief/actions", { ...authed, body: { action: "seen" } });
  assert.equal(res.status, 404);
  assert.equal(res.body.error, "BRIEF_NOT_FOUND");

  // 落盘可读回
  res = app.call("GET", "/api/human-briefs/act-001", authed);
  assert.equal(res.body.brief.state, "decided");
  assert.equal(res.body.history.length, 4); // delivered + seen + read + decide
});