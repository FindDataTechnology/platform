#!/usr/bin/env node
// ── kf API 客户端：令牌生命周期、重试纪律、凭据不泄漏 ───────────────────────
//
// 这里用注入的 fetch 覆盖全部分支，不需要真凭据。四个断言最贵：
//   1. 缓存命中只取一次票（否则每个批次都多一次网络往返，且容易撞频率限制）；
//   2. 令牌失效**只**刷新重试一次（叠加重试会把一次调用放大成 N 次）；
//   3. 凭据错误不重试（secret 错重试一百次还是错）；
//   4. 错误信息里不出现 secret / access_token（官方 errmsg 有时会回显请求串）。
//
//   node --test scripts/test-kf-api.mjs

import assert from "node:assert/strict";
import { test } from "node:test";

const { createKfClient, KfApiError, KfConfigError, redact, classifyKfError } =
  await import("../server/archive/kf/api.js");

const NOW = 1_700_000_000_000;

function json(obj, status = 200) {
  return { status, async json() { return obj; } };
}

/** 按 pathname 分派的桩 fetch，记录每次调用。 */
function stubFetch(handlers) {
  const calls = [];
  const impl = async (url, init = {}) => {
    const u = new URL(url);
    const entry = {
      path: u.pathname,
      query: Object.fromEntries(u.searchParams.entries()),
      body: init.body ? JSON.parse(init.body) : null,
      method: init.method,
    };
    calls.push(entry);
    const h = handlers[u.pathname];
    if (!h) throw new Error(`未覆盖的路径：${u.pathname}`);
    return h(entry, calls.filter((c) => c.path === u.pathname).length);
  };
  impl.calls = calls;
  return impl;
}

function makeClient(fetchImpl, extra = {}) {
  return createKfClient({
    fetchImpl,
    corpId: "ww-corp",
    secret: "S".repeat(40),
    now: () => NOW,
    timeoutMs: 0,
    ...extra,
  });
}

test("缓存命中：连续两次拉取只取一次票", async () => {
  const f = stubFetch({
    "/cgi-bin/gettoken": () => json({ errcode: 0, access_token: "TOK1", expires_in: 7200 }),
    "/cgi-bin/kf/sync_msg": () => json({ errcode: 0, next_cursor: "c1", has_more: 0, msg_list: [] }),
  });
  const client = makeClient(f);
  await client.syncMsg({ cursor: "", openKfId: "kf1" });
  await client.syncMsg({ cursor: "c1", openKfId: "kf1" });
  assert.equal(f.calls.filter((c) => c.path === "/cgi-bin/gettoken").length, 1);
  assert.equal(f.calls.filter((c) => c.path === "/cgi-bin/kf/sync_msg").length, 2);
});

test("缓存过期后重新取票", async () => {
  let clock = NOW;
  const f = stubFetch({
    "/cgi-bin/gettoken": () => json({ errcode: 0, access_token: "TOK1", expires_in: 7200 }),
    "/cgi-bin/kf/sync_msg": () => json({ errcode: 0, next_cursor: "c1", has_more: 0, msg_list: [] }),
  });
  const client = createKfClient({
    fetchImpl: f,
    corpId: "ww-corp",
    secret: "S".repeat(40),
    now: () => clock,
    timeoutMs: 0,
  });
  await client.syncMsg({ openKfId: "kf1" });
  clock = NOW + 7300 * 1000; // 超过 7200s
  await client.syncMsg({ openKfId: "kf1" });
  assert.equal(f.calls.filter((c) => c.path === "/cgi-bin/gettoken").length, 2);
});

test("令牌失效（42001）：刷新一次并重试一次，恰好两次 sync", async () => {
  const f = stubFetch({
    "/cgi-bin/gettoken": (_e, n) => json({ errcode: 0, access_token: `TOK${n}`, expires_in: 7200 }),
    "/cgi-bin/kf/sync_msg": (_e, n) =>
      n === 1
        ? json({ errcode: 42001, errmsg: "access_token expired" })
        : json({ errcode: 0, next_cursor: "c9", has_more: 0, msg_list: [] }),
  });
  const client = makeClient(f);
  const out = await client.syncMsg({ openKfId: "kf1" });
  assert.equal(out.nextCursor, "c9");
  assert.equal(f.calls.filter((c) => c.path === "/cgi-bin/kf/sync_msg").length, 2, "只重试一次");
  assert.equal(f.calls.filter((c) => c.path === "/cgi-bin/gettoken").length, 2, "刷新一次");
});

test("令牌失效重试后仍失败：不再重试，原样抛 errcode", async () => {
  const f = stubFetch({
    "/cgi-bin/gettoken": (_e, n) => json({ errcode: 0, access_token: `TOK${n}`, expires_in: 7200 }),
    "/cgi-bin/kf/sync_msg": () => json({ errcode: 42001, errmsg: "still expired" }),
  });
  const client = makeClient(f);
  await assert.rejects(() => client.syncMsg({ openKfId: "kf1" }), (err) => {
    assert.equal(err.name, "KfTokenError");
    assert.equal(err.errcode, 42001);
    return true;
  });
  assert.equal(f.calls.filter((c) => c.path === "/cgi-bin/kf/sync_msg").length, 2);
});

test("凭据错误（40001）不重试，判为配置错误", async () => {
  const f = stubFetch({
    "/cgi-bin/gettoken": () => json({ errcode: 40001, errmsg: "invalid credential" }),
  });
  const client = makeClient(f);
  await assert.rejects(() => client.getToken(), (err) => {
    assert.equal(err.name, "KfConfigError");
    assert.equal(err.errcode, 40001);
    return true;
  });
  assert.equal(f.calls.length, 1, "只请求一次，不进入重试循环");
});

test("缺少 corpid / secret 时本地直接判配置错误，不发请求", async () => {
  const f = stubFetch({});
  const noCorp = createKfClient({ fetchImpl: f, corpId: "", secret: "x".repeat(20), timeoutMs: 0 });
  await assert.rejects(() => noCorp.getToken(), (e) => e instanceof KfConfigError);
  const noSecret = createKfClient({ fetchImpl: f, corpId: "c", secret: "", timeoutMs: 0 });
  await assert.rejects(() => noSecret.getToken(), (e) => e instanceof KfConfigError);
  assert.equal(f.calls.length, 0);
});

test("错误信息里不得出现 secret 或 access_token（即使服务端回显）", async () => {
  const SECRET = "Z".repeat(40);
  const f = stubFetch({
    "/cgi-bin/gettoken": () => json({ errcode: 0, access_token: "TOKEN-LEAK-CANARY", expires_in: 7200 }),
    "/cgi-bin/kf/sync_msg": () =>
      json({ errcode: 40058, errmsg: `bad request access_token=TOKEN-LEAK-CANARY secret=${SECRET}` }),
  });
  const client = createKfClient({
    fetchImpl: f,
    corpId: "ww-corp",
    secret: SECRET,
    now: () => NOW,
    timeoutMs: 0,
  });
  await assert.rejects(() => client.syncMsg({ openKfId: "kf1" }), (err) => {
    assert.ok(!err.message.includes("TOKEN-LEAK-CANARY"), `泄漏了令牌：${err.message}`);
    assert.ok(!err.message.includes(SECRET), `泄漏了 secret：${err.message}`);
    assert.equal(err.errcode, 40058);
    return true;
  });
});

test("redact 只擦长度 ≥6 的串，短串原样保留", () => {
  assert.equal(redact("a TOK123456 b", ["TOK123456"]), "a *** b");
  assert.equal(redact("a abc b", ["abc"]), "a abc b");
});

test("sync_msg 请求体不含 token，且 limit 被夹到 1000", async () => {
  const f = stubFetch({
    "/cgi-bin/gettoken": () => json({ errcode: 0, access_token: "T".repeat(20), expires_in: 7200 }),
    "/cgi-bin/kf/sync_msg": () => json({ errcode: 0, next_cursor: "c1", has_more: 0, msg_list: [] }),
  });
  const client = makeClient(f);
  await client.syncMsg({ cursor: "c0", limit: 5000, openKfId: "kf1" });
  const call = f.calls.find((c) => c.path === "/cgi-bin/kf/sync_msg");
  assert.equal(call.body.limit, 1000);
  assert.equal(call.body.cursor, "c0");
  assert.equal(call.body.open_kfid, "kf1");
  assert.equal(call.body.token, undefined, "事件令牌不得出现在轮询请求里");
  assert.equal(call.body.access_token, undefined, "令牌走 query，不进 body");
  assert.ok(call.query.access_token);
});

test("首次拉取不带 cursor 字段", async () => {
  const f = stubFetch({
    "/cgi-bin/gettoken": () => json({ errcode: 0, access_token: "T".repeat(20), expires_in: 7200 }),
    "/cgi-bin/kf/sync_msg": () => json({ errcode: 0, next_cursor: "c1", has_more: 0, msg_list: [] }),
  });
  const client = makeClient(f);
  await client.syncMsg({ openKfId: "kf1" });
  const call = f.calls.find((c) => c.path === "/cgi-bin/kf/sync_msg");
  assert.equal("cursor" in call.body, false);
});

test("getCustomers 按 100 分片", async () => {
  const f = stubFetch({
    "/cgi-bin/gettoken": () => json({ errcode: 0, access_token: "T".repeat(20), expires_in: 7200 }),
    "/cgi-bin/kf/customer/batchget": (entry) =>
      json({
        errcode: 0,
        customer_list: entry.body.external_userid_list.map((id) => ({ external_userid: id, nickname: `n-${id}` })),
        invalid_external_userid: [],
      }),
  });
  const client = makeClient(f);
  const ids = Array.from({ length: 150 }, (_, i) => `u${i}`);
  const out = await client.getCustomers(ids);
  const calls = f.calls.filter((c) => c.path === "/cgi-bin/kf/customer/batchget");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].body.external_userid_list.length, 100);
  assert.equal(calls[1].body.external_userid_list.length, 50);
  assert.equal(out.customers.length, 150);
});

test("网络异常翻成 KfApiError，且带得上 op", async () => {
  const client = createKfClient({
    fetchImpl: async () => {
      throw new Error("ECONNRESET");
    },
    corpId: "ww-corp",
    secret: "S".repeat(40),
    timeoutMs: 0,
  });
  await assert.rejects(() => client.getToken(), (err) => {
    assert.ok(err instanceof KfApiError);
    assert.equal(err.op, "gettoken");
    assert.ok(err.message.includes("ECONNRESET"));
    return true;
  });
});

test("classifyKfError 只命名确定的三种", () => {
  assert.equal(classifyKfError({ errcode: 40013, op: "x" }).name, "KfConfigError");
  assert.equal(classifyKfError({ errcode: 41001, op: "x" }).name, "KfTokenError");
  const other = classifyKfError({ errcode: 60030, errmsg: "something", op: "x" });
  assert.equal(other.name, "KfApiError");
  assert.equal(other.errcode, 60030, "未识别的 errcode 原样保留，不猜含义");
});

// 60020 必须单独命名并带出调用方 IP：否则会被当成 secret 填错，改多久都还是 60020。
// 真机实测（2026-11-12）：gettoken 不受 IP 限制，所以这个错一定发生在取票成功之后。
test("60020 = 出口 IP 未被信任：单独命名，并把 errmsg 里的 IP 挖出来", () => {
  const err = classifyKfError({
    errcode: 60020,
    errmsg:
      "not allow to access from your ip, hint: [17944512401529833521], from ip: 103.236.97.121, more info at ...",
    op: "account_list",
  });
  assert.equal(err.name, "KfIpNotTrustedError");
  assert.equal(err.ip, "103.236.97.121", "运维要拿这个 IP 去加白名单，不能只给一句 errmsg");
});

test("60020 的 errmsg 没带 IP 时也不抛错：ip 留空，仍按 IP 不可信分类", () => {
  const err = classifyKfError({ errcode: 60020, errmsg: "not allow to access from your ip", op: "x" });
  assert.equal(err.name, "KfIpNotTrustedError");
  assert.equal(err.ip, "");
});

// ── open_kfid 是官方必填（文档 94670），不能臆造"不填拉全部" ──────────────

test("syncMsg 缺 open_kfid：本地直接拒，不发请求", async () => {
  const f = stubFetch({
    "/cgi-bin/gettoken": () => json({ errcode: 0, access_token: "T".repeat(20), expires_in: 7200 }),
  });
  const client = makeClient(f);
  await assert.rejects(() => client.syncMsg({ cursor: "" }), (err) => {
    assert.equal(err.errcode, -15);
    assert.ok(err.message.includes("open_kfid"));
    return true;
  });
  assert.equal(f.calls.filter((c) => c.path === "/cgi-bin/kf/sync_msg").length, 0, "不该发请求");
});

test("resolveOpenKfId：只有一个账号时自动选中", async () => {
  const f = stubFetch({
    "/cgi-bin/gettoken": () => json({ errcode: 0, access_token: "T".repeat(20), expires_in: 7200 }),
    "/cgi-bin/kf/account/list": () => json({ errcode: 0, account_list: [{ open_kfid: "kf-only", name: "客服" }] }),
  });
  const out = await makeClient(f).resolveOpenKfId();
  assert.equal(out.openKfId, "kf-only");
  assert.equal(out.source, "auto");
});

test("resolveOpenKfId：多个账号时不猜，报错并列出候选", async () => {
  const f = stubFetch({
    "/cgi-bin/gettoken": () => json({ errcode: 0, access_token: "T".repeat(20), expires_in: 7200 }),
    "/cgi-bin/kf/account/list": () =>
      json({ errcode: 0, account_list: [{ open_kfid: "a1" }, { open_kfid: "a2" }] }),
  });
  const out = await makeClient(f).resolveOpenKfId();
  assert.equal(out.openKfId, "");
  assert.equal(out.source, "ambiguous");
  assert.ok(out.reason.includes("a1") && out.reason.includes("a2"));
});

test("resolveOpenKfId：没有账号时指向先建账号并加接待人员", async () => {
  const f = stubFetch({
    "/cgi-bin/gettoken": () => json({ errcode: 0, access_token: "T".repeat(20), expires_in: 7200 }),
    "/cgi-bin/kf/account/list": () => json({ errcode: 0, account_list: [] }),
  });
  const out = await makeClient(f).resolveOpenKfId();
  assert.equal(out.openKfId, "");
  assert.equal(out.source, "none");
  assert.ok(out.reason.includes("接待人员"));
});
