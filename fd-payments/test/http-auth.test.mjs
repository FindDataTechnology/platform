// 服务令牌闸（tasks §37）：http-api.js 的 `assertAuthorized` 与 server.js 的
// 「无令牌拒绝启动」此前**零用例**——交付提交 `2216a28ae3` 的注释已写「见 tasks §37」，
// 而 tasks.md 里没有这一节，也没有任何测试会让它红。
//
// 钱端点没有服务令牌 = 任何能连到端口的人都能 POST /credit 铸钱、POST /market/refund
// 抽走平台的余额。这条链分两半：
//   1. `createHttpApi({serviceToken})`：除 /health 与 /channels/:name/notify 外，
//      缺令牌/错令牌一律 401，且**在任何 service 调用之前**拒绝（被拒的请求不留半笔）；
//   2. `createServer()`：令牌为空且未显式 allowUnauthenticated 时构造期就抛错
//      （部署忘了配 PAYMENTS_SERVICE_TOKEN 不会静默变成裸奔端口）。
// 一半在纯函数路由上判，一半起真 node:http + 真 socket（协议适配类改动必须真跑）。
//
// Run: node --test fd-payments/test/http-auth.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";

import { createServer } from "../src/server.js";
import { createHttpApi } from "../src/http-api.js";
import { createTestService } from "./support.mjs";

const openServer = async (options, t) => {
  const server = createServer(options);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  });
  return `http://127.0.0.1:${server.address().port}`;
};

const call = async (base, method, path, { body, token } = {}) => {
  const headers = { connection: "close" };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (token !== undefined) headers.authorization = `Bearer ${token}`;
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let payload = null;
  try {
    payload = JSON.parse(text);
  } catch {
    payload = null;
  }
  return { status: res.status, text, body: payload };
};

test("纯函数路由：钱端点缺令牌 / 错令牌 = 401，且拒绝发生在 service 调用之前", async () => {
  const { service } = createTestService({});
  // 包一层记账：任何 service 方法被碰到就记下来——401 必须是「一个都没碰」。
  const touched = [];
  const spy = new Proxy(service, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== "function") return value;
      return (...args) => {
        touched.push(String(prop));
        return value.apply(target, args);
      };
    },
  });
  const api = createHttpApi({ service: spy, serviceToken: "service-token-1" });

  for (const [method, pathname, body] of [
    ["GET", "/wallet/alice", undefined],
    ["GET", "/reconcile/alice", undefined],
    ["GET", "/usage/drain", undefined],
    ["POST", "/debit", { owner: "alice", amount: 100, idempotencyKey: "d1" }],
    ["POST", "/credit", { owner: "alice", amount: 100_00, idempotencyKey: "c1" }],
    ["POST", "/market/refund", { settleId: "M1", buyer: "alice", price: 100 }],
    ["POST", "/topup/intent", { owner: "alice", amount: 100, channel: "epay", intentKey: "i1" }],
  ]) {
    const missing = await api.handle({ method, pathname, body });
    assert.equal(missing.status, 401, `${method} ${pathname} 缺令牌必须 401（实际 ${missing.status}）`);
    assert.equal(missing.body.code, "unauthorized");
    const wrong = await api.handle({ method, pathname, body, headers: { authorization: "Bearer not-the-token" } });
    assert.equal(wrong.status, 401, `${method} ${pathname} 错令牌必须 401`);
    assert.equal(wrong.body.code, "unauthorized");
  }
  assert.deepEqual(touched, [], `被拒的请求不许碰到 service，实际调用：${touched.join(", ")}`);

  const allowed = await api.handle({ method: "GET", pathname: "/wallet/alice", headers: { authorization: "Bearer service-token-1" } });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.body.owner, "alice");
  assert.deepEqual(touched, ["getWallet"], "正确令牌才放行到 service");
});

test("纯函数路由：/health 与渠道回调免服务令牌（渠道方不可能持有我们的口令）", async () => {
  const { service } = createTestService({});
  const api = createHttpApi({ service, serviceToken: "service-token-1" });

  const health = await api.handle({ method: "GET", pathname: "/health" });
  assert.equal(health.status, 200);
  assert.equal(health.body.ok, true);

  // 回调本身可以进来（验签由渠道 adapter 判）：不许因为缺 Bearer 就先 401，
  // 否则真实渠道的异步通知永远 401、钱到不了账。
  const notify = await api.handle({ method: "POST", pathname: "/channels/epay/notify", body: {} });
  assert.notEqual(notify.status, 401, "渠道回调不得被服务令牌拦下");
  assert.equal(notify.body.code, "merchant-mismatch", "回调进到渠道验签（空参数=商户号不符）");
});

test("构造期：不给令牌又不显式 allowUnauthenticated ⇒ 拒绝启动（不静默裸奔）", () => {
  const { service } = createTestService({});
  assert.throws(() => createServer({ service }), /拒绝以无鉴权方式启动/);
  assert.throws(() => createServer({ service, serviceToken: "   " }), /拒绝以无鉴权方式启动/);
  // 显式的本机测试口子仍可建；且它把「到底有没有强制鉴权」如实暴露给运维读面。
  const open = createServer({ service, allowUnauthenticated: true });
  assert.deepEqual(open.paymentsAuth, { enforced: false, allowUnauthenticated: true });
  const guarded = createServer({ service, serviceToken: "tok" });
  assert.deepEqual(guarded.paymentsAuth, { enforced: true, allowUnauthenticated: false });
});

test("真 socket：无令牌 POST /credit 不铸钱；带令牌才入账", async (t) => {
  // 真 node:http + 真 loopback socket：证明 headers 从 HTTP 层到 assertAuthorized 的
  // 传递没丢、401 的响应体能被调用方读到、被拒的请求确实没动钱包。
  const { service, store } = createTestService({});
  const base = await openServer({ service, serviceToken: "service-token-1" }, t);

  const stolen = await call(base, "POST", "/credit", {
    body: { owner: "mallory", amount: 999_00, dimension: "business", idempotencyKey: "evil-1" },
  });
  assert.equal(stolen.status, 401);
  assert.equal(stolen.body.code, "unauthorized");
  assert.equal(await store.getWallet("mallory"), null, "被拒的请求不得建钱包");

  const wrong = await call(base, "POST", "/credit", {
    body: { owner: "mallory", amount: 999_00, dimension: "business", idempotencyKey: "evil-2" },
    token: "guess",
  });
  assert.equal(wrong.status, 401);
  assert.equal(await store.getWallet("mallory"), null);

  const allowed = await call(base, "POST", "/credit", {
    body: { owner: "alice", amount: 5_00, dimension: "business", idempotencyKey: "ok-1" },
    token: "service-token-1",
  });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.body.balance, 5_00);
  assert.equal((await store.getWallet("alice")).balance, 5_00);
});
