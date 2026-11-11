#!/usr/bin/env node
// ── 按门的凭据读面（change converge-line-identity-and-keys 4.2）─────────────
//
// 这条路由的价值不在"再多一个接口"，而在它回答的问题和旧面板不同：
// 旧面板按品牌问"这张卡连上了吗"，本路由按**门**回答"这批能力一共要几把钥、
// 现在缺哪把"。任务 4.2 的验收是「新面板与 manifest 的 auth_tracks 一一对应」，
// 所以断言必须落在"分组来自声明"而不是"分组是另一份手写清单"：
//
//   1. 三扇门都在，且门 A 没被画成可用（默认关就必须报 enabled:false）；
//   2. 同一把词元钥匙同时喂多条线时，它只出现在门 K 一次；
//   3. 未连接的 ref 报 missing，读不到报 unknown——两者不同形；
//   4. 任何 token 都没有出现在响应里（只报状态，不报值）。
//
//   node --test --test-concurrency=1 scripts/test-credential-doors.mjs

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const tmpRoot = mkdtempSync(path.join(tmpdir(), "credential-doors-"));
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.PLATFORM_DATA_DIR = path.join(tmpRoot, "data");

const db = await import("../db.js");
await db.initDb();

test.after(() => rmSync(tmpRoot, { recursive: true, force: true }));

//: 极简的 app 假件：把注册进来的 handler 按路径存起来，直接调用。
function makeApp() {
  const routes = new Map();
  return {
    get: (p, h) => routes.set(p, h),
    routes,
  };
}

async function call({ email = "owner@example.com", authEnabled = true, dbReady = true } = {}) {
  const { registerCredentialDoorRoutes } = await import("../server/routes/credential-doors.js");
  const app = makeApp();
  registerCredentialDoorRoutes({ app, db: { isDbReady: () => dbReady }, authEnabled });
  const handler = app.routes.get("/api/credentials/doors");
  assert.ok(handler, "路由必须已注册");
  let status = 200;
  let payload = null;
  const res = {
    status(code) {
      status = code;
      return this;
    },
    json(body) {
      payload = body;
      return this;
    },
  };
  handler({ ssoUser: email ? { email } : null }, res);
  return { status, payload };
}

const door = (payload, id) => payload.doors.find((d) => d.id === id);

test("三扇门都在：客户钥匙 / 成员代做 / 第三方", async () => {
  const { status, payload } = await call();
  assert.equal(status, 200);
  assert.deepEqual(
    payload.doors.map((d) => d.id),
    ["customer-key", "member-assertion", "third-party"],
  );
});

test("门 A 默认关：declared/enabled 如实报，不画成可用", async () => {
  const { payload } = await call();
  const a = door(payload, "member-assertion");
  // 平台侧 FEDERATED_LINES 的 jitPolicy 全是 off、exchangeUrl 全是 null，
  // 所以此刻没有任何线落进门 A——这是配置事实，不是缺陷。
  assert.equal(a.enabled, false, "门 A 不得被报成 enabled");
  assert.deepEqual(a.lines, [], "没有线声明代做时，线清单必须为空而不是占位");
});

test("门 K 只有一把钥匙，不随消费它的线数量增加", async () => {
  const { payload } = await call();
  const k = door(payload, "customer-key");
  assert.deepEqual(
    k.refs.map((r) => r.ref),
    ["ciyuan-account"],
    "词元钥匙在门 K 里必须只有一条：多条线吃同一把钥不等于多把钥",
  );
  for (const line of k.lines) {
    assert.equal(line.track, "key", "门 K 的线必须声明 track=key");
    assert.ok("enabled" in line && "ownTrack" in line, "线要带开关与自有轨，UI 才能如实说明");
  }
});

test("第三方门覆盖其余自有凭据，且每条都有面板落点", async () => {
  const { payload } = await call();
  const t = door(payload, "third-party");
  const refs = t.refs.map((r) => r.ref);
  assert.ok(refs.includes("connector"), "connector 属第三方");
  assert.ok(refs.includes("chatwoot"), "chatwoot 属第三方");
  assert.ok(refs.includes("registry"), "市场登录属第三方");
  assert.equal(refs.includes("ciyuan-account"), false, "词元不属于第三方门");
  for (const r of t.refs) {
    assert.ok(r.panel, `${r.ref} 必须能指到一个面板，否则点击无处可去`);
  }
});

test("状态是 missing/unknown 而不是空，且绝不回显 token", async () => {
  const { payload } = await call();
  const all = payload.doors.flatMap((d) => d.refs);
  for (const r of all) {
    assert.ok(["connected", "missing", "unknown"].includes(r.state), `非法状态: ${r.state}`);
  }
  const blob = JSON.stringify(payload);
  // 只报状态不报值：响应里不该出现任何形如密钥的长串。
  assert.equal(/sk-[A-Za-z0-9]{8,}|Bearer [A-Za-z0-9._-]{8,}|fdt_[A-Za-z0-9]{8,}/.test(blob), false);
});

test("未登录 401；库不可用 503（不是「都没有连接」）", async () => {
  const anon = await call({ email: null });
  assert.equal(anon.status, 401);

  const noDb = await call({ dbReady: false });
  assert.equal(noDb.status, 503);
  assert.equal(noDb.payload.doors, undefined, "503 不得顺带给出「门都空着」的假结论");
});
