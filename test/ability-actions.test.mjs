// 动作表（ability-actions/1）与接线的双向绑定。
//
// 这一层要钉的不是"有没有一张表"，而是三件**只有表被真的用起来**才成立的事：
//   ① 表本身自洽：动作唯一、资源族成形、每个动作都要设备身份、都有可读摘要；
//   ② 解析会拒绝错配（未知动作 / 资源不在动作的族里），而不是照样放行；
//   ③ 路由真的从表里取动作（用一个记录 action 的 authorizer 观测），并且
//      `/actions` 吐出来的集合与路由实际使用的是同一份——不会各写一份然后漂移。
import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";

import express from "express";
import { evaluate, KNOWN_ACTIONS, CLOUD_ACCESS_ACTIONS } from "../lib/rbac-decision.js";
import { registerAbilityCloudAccessRoutes } from "../facet/ability-cloud-access-routes.js";
import {
  ABILITY_ACTIONS,
  ABILITY_ACTIONS_LIST,
  ABILITY_PRINCIPALS,
  ABILITY_SIDES,
  listAbilityActions,
  resolveAbilityAction,
  resourceInFamily,
} from "../lib/ability-actions.js";

function storeStub() {
  return {
    listDevices: () => [],
    listGrants: () => [],
    getUsage: () => ({ calls: 0, seconds: 0, lastAt: null }),
    getDevice: () => null,
    getGrant: () => null,
    listMeteringSamples: () => [],
    bumpUsage: () => {},
    recordMeteringSample: () => null,
  };
}

async function start({ resolveUser, authorizer = null, listHosted = null }) {
  const app = express();
  app.use(express.json());
  registerAbilityCloudAccessRoutes(app, {
    store: storeStub(),
    resolveUser,
    authorizer,
    secret: "test-secret",
    requireAttestation: false,
    now: () => Date.UTC(2027, 0, 2, 9, 0, 0),
    hostProfileId: "cloud-1",
    listHosted,
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

test("表自洽：动作唯一、资源族是前缀族、每个动作都要设备身份并有摘要", () => {
  const actions = ABILITY_ACTIONS_LIST.map((e) => e.action);
  assert.equal(new Set(actions).size, actions.length, "动作不能重复");
  for (const e of ABILITY_ACTIONS_LIST) {
    assert.match(e.action, /^ability\.cloud_access\.[a-z_]+$/, `${e.action} 命名要落在 ability.cloud_access.*`);
    assert.ok(e.resource === "ability-cloud-access:self" || e.resource.endsWith("*"), `${e.resource} 应是以 * 结尾的资源族`);
    assert.equal(e.requiresIdentity, true, "云端能力面一律需要设备身份");
    assert.ok(ABILITY_PRINCIPALS.includes(e.minPrincipal), `${e.minPrincipal} 不是合法主体档`);
    assert.ok(ABILITY_SIDES.includes(e.side), `${e.side} 不是合法调用侧`);
    assert.ok(e.summary && e.summary.length >= 8, `${e.action} 缺可读摘要`);
  }
  // 常量表与列表必须一一对应（路由引用常量，客户端读列表）。
  assert.deepEqual(Object.values(ABILITY_ACTIONS).sort(), actions.slice().sort());
  const listed = listAbilityActions();
  assert.equal(listed.schema, "ability-actions/1");
  assert.equal(listed.count, actions.length);
});

test("解析拒绝错配：未知动作、资源不在族里都不能当成通过", () => {
  const ok = resolveAbilityAction(ABILITY_ACTIONS.decide, "ability:device-farm");
  assert.equal(ok.ok, true);
  assert.equal(ok.entry.action, "ability.cloud_access.decide");

  const unknown = resolveAbilityAction("ability.cloud_access.nope", "ability:x");
  assert.equal(unknown.ok, false);
  assert.equal(unknown.code, "ability_action_unknown");

  const mismatch = resolveAbilityAction(ABILITY_ACTIONS.decide, "device:mbp");
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.code, "ability_action_resource_mismatch");
  assert.match(mismatch.reason, /ability:\*/);

  // 旧的 `read` 字面量不再是合法动作——它正是这次要收掉的那种"两种叫法"。
  assert.equal(resolveAbilityAction("read", "ability-metering:*").code, "ability_action_unknown");

  // 族匹配：族自身、族内实例、族内通配都成立；相邻族不串。
  assert.equal(resourceInFamily("ability:*", "ability:a"), true);
  assert.equal(resourceInFamily("ability:*", "ability:*"), true);
  assert.equal(resourceInFamily("device:*", "device:mbp"), true);
  assert.equal(resourceInFamily("ability:*", "device:mbp"), false);
  assert.equal(resourceInFamily("ability-cloud-access:self", "ability-cloud-access:self"), true);
});

test("接线用的是表里的动作：/self、/actions、/catalog 上报的动作都在表内且资源落在族里", async () => {
  const seen = [];
  const authorizer = {
    authorize: async ({ action, resource }) => {
      seen.push({ action, resource });
      return { allowed: true };
    },
  };
  const srv = await start({
    resolveUser: () => ({ subject: "u@x", email: "u@x" }),
    authorizer,
    listHosted: () => [],
  });
  try {
    const self = await fetch(`${srv.base}/api/abilities/cloud-access/self`);
    assert.equal(self.status, 200);
    const actions = await fetch(`${srv.base}/api/abilities/cloud-access/actions`);
    assert.equal(actions.status, 200);
    const catalog = await fetch(`${srv.base}/api/abilities/cloud-access/catalog`);
    assert.equal(catalog.status, 200);

    const names = seen.map((s) => s.action);
    assert.ok(names.includes(ABILITY_ACTIONS.self), `/self 应上报 ${ABILITY_ACTIONS.self}，实际 ${names}`);
    assert.ok(names.includes(ABILITY_ACTIONS.actions));
    assert.ok(names.includes(ABILITY_ACTIONS.catalog));
    assert.ok(!names.includes("read"), "不允许再有裸 read 动作");
    for (const s of seen) {
      const verdict = resolveAbilityAction(s.action, s.resource);
      assert.equal(verdict.ok, true, `${s.action} / ${s.resource} 不在表里或资源族错配`);
    }

    const body = await actions.json();
    assert.equal(body.count, ABILITY_ACTIONS_LIST.length);
    assert.deepEqual(body.actions.map((a) => a.action).sort(), ABILITY_ACTIONS_LIST.map((a) => a.action).sort());
    assert.equal((await self.json()).self.subject, "u@x");
  } finally {
    await srv.close();
  }
});

test("动作表也走登录门：未登录读 /actions 与其它入口同一句话", async () => {
  const srv = await start({ resolveUser: () => null });
  try {
    const res = await fetch(`${srv.base}/api/abilities/cloud-access/actions`);
    const body = await res.json();
    assert.equal(res.status, 401);
    assert.equal(body.code, "ability_login_required");
    assert.ok(body.loginUrl);
  } finally {
    await srv.close();
  }
});

test("裁决层的已知动作集就是这张表：别再抄一份手写清单", async () => {
  // 这条是 2027-01-02 那次 403 的回归。当时路由侧已收进唯一表，但 lib/rbac-decision.js
  // 还留着一份手写 12 条（缺 self / actions / metering），于是本机实例对 /cloud-access/self
  // 与 /actions 直接 403 unknown_action —— 新面永远打不开，而且看起来像"权限没配"。
  assert.deepEqual(
    [...CLOUD_ACCESS_ACTIONS].sort(),
    ABILITY_ACTIONS_LIST.map((e) => e.action).sort(),
    "CLOUD_ACCESS_ACTIONS 必须由 ability-actions/1 派生，不能另写一份",
  );
  for (const entry of ABILITY_ACTIONS_LIST) {
    assert.ok(KNOWN_ACTIONS.includes(entry.action), `${entry.action} 不在 KNOWN_ACTIONS 里`);
    const verdict = evaluate({
      principal: { kind: "agent", id: "a@x" },
      action: entry.action,
      resource: "ability-actions:*",
      policies: [],
    });
    assert.notEqual(verdict.verdict, "deny", `${entry.action} 被判成未知动作（fail-closed）`);
    assert.ok(!/unknown_action/.test(String(verdict.reason)), `${entry.action} 仍被当成未知动作`);
  }
});
