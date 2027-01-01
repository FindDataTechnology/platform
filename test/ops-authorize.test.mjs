// ── 运维写面收口（facet/ops-authorize.js）──────────────────────────────────
//
// 这组断言存在的理由是一个真实漏洞：接线后的第一次实测里，未认证的
// POST /api/ops/join 返回了 201 + 明文 join token —— 因为 facet 本机 owner
// 免登录，而 8787 绑的是所有接口。收口逻辑一旦被改松，这里必须先红。

import { test } from "node:test";
import assert from "node:assert/strict";

import { isLoopbackAddress, opsActionAllowed } from "../facet/ops-authorize.js";

const TAILNET = ["100", "64", "0", "2"].join(".");
const human = { kind: "user", id: "chengsishi@finddata" };
const agent = { kind: "agent", id: "facet-acp-x" };

test("isLoopbackAddress 认回环的三种写法，不认内网/tailnet", () => {
  for (const ip of ["127.0.0.1", "127.1.2.3", "::1", "::ffff:127.0.0.1"]) {
    assert.equal(isLoopbackAddress(ip), true, `${ip} 应判为回环`);
  }
  for (const ip of ["192.168.1.2", TAILNET, `::ffff:${TAILNET}`, "10.0.0.5", "", null, undefined]) {
    assert.equal(isLoopbackAddress(ip), false, `${ip} 不应判为回环`);
  }
});

test("ops.view：Agent 也能读（AI 看不见机器 = 人看不见机器）", () => {
  assert.equal(opsActionAllowed({ action: "ops.view", remoteAddress: TAILNET, principal: agent }), true);
  assert.equal(opsActionAllowed({ action: "ops.view", remoteAddress: "", principal: null }), true);
});

test("ops.join：回环 + 人类账号才放行", () => {
  assert.equal(opsActionAllowed({ action: "ops.join", remoteAddress: "127.0.0.1", principal: human }), true);
  assert.equal(opsActionAllowed({ action: "ops.join", remoteAddress: "::1", principal: human }), true);
});

test("ops.join：非回环人类账号也拒绝（远程签发没有确认流）", () => {
  assert.equal(opsActionAllowed({ action: "ops.join", remoteAddress: TAILNET, principal: human }), false);
  assert.equal(opsActionAllowed({ action: "ops.join", remoteAddress: "192.168.1.2", principal: human }), false);
});

test("ops.join：回环但身份是 Agent → 拒绝（Agent 不能给自己发机器身份）", () => {
  assert.equal(opsActionAllowed({ action: "ops.join", remoteAddress: "127.0.0.1", principal: agent }), false);
  assert.equal(opsActionAllowed({ action: "ops.join", remoteAddress: "127.0.0.1", principal: null }), false);
});

test("ops.act：与 ops.join 同档（给机器下发动作同样只由回环人类发起）", () => {
  assert.equal(opsActionAllowed({ action: "ops.act", remoteAddress: "127.0.0.1", principal: human }), true);
  assert.equal(opsActionAllowed({ action: "ops.act", remoteAddress: "127.0.0.1", principal: agent }), false);
  assert.equal(opsActionAllowed({ action: "ops.act", remoteAddress: TAILNET, principal: human }), false);
});
