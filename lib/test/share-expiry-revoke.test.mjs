// ── memory-share-package 1.3: 期限与撤回（过期/撤回后 410 且不返回正文） ─────
//   node --test lib/test/share-expiry-revoke.test.mjs
//
// 判据（tasks.yaml 1.3 / acceptance ms-expiry-revoke）：
//   A1 expires_at 已过的包打开返回 410，响应体不含包正文（负例断言正文关键字零命中）；
//   A2 未过期包被责任人撤回后立即 410，此前 viewed 记录仍在、revoked 事件可审计；
//   A3 先判撤回后判过期：两者同时成立时报撤回（错误信息可区分）；
//   A4 zy_widget_tokens 增加 expires_at 列（sqlite 与 pg 迁移同步），
//      过期令牌打开 /zhiyu/join/:token 返回 404 死链页。

import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";

const REPO = path.resolve(import.meta.dirname, "..", "..");
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "share-expiry-"));
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.SESSIONS_STORE_DIR = path.join(tmpRoot, "sessions-store");
fs.mkdirSync(process.env.SESSIONS_STORE_DIR, { recursive: true });

const dbModule = await import("../../db.js");
await dbModule.initDb();
const share = await import("../share-package.js");
const { createShareRoutes } = await import("../../server/share-routes.js");

let server;
let base;
let pageSeq = 0;

const handle = () => dbModule.getDb();

before(async () => {
  const app = express();
  app.use(express.json());
  createShareRoutes(app, { db: handle() });
  await new Promise((resolve) => {
    server = app.listen(0, "127.0.0.1", resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  try {
    handle().close();
  } catch {
    /* already closed */
  }
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
});

function seedPage(body = "期限测试的原始结论正文") {
  const id = `pg-expiry-${++pageSeq}`;
  handle()
    .prepare(
      `INSERT INTO knowledge_pages
         (id, rel, type, title, description, status, trust, stale, generated_by,
          generated_at, verified_by, verified_at, superseded_by, body, updated_at)
       VALUES (?, ?, 'note', ?, NULL, 'stable', 'unverified', 0, 'test',
               '2026-12-30T08:00:00.000Z', NULL, NULL, NULL, ?, '2026-12-30T08:00:00.000Z')`,
    )
    .run(id, `notes/${id}.md`, `标题 ${id}`, body);
  return id;
}

async function http(method, urlPath, body) {
  const res = await fetch(`${base}${urlPath}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, body: json, text };
}

async function createPackage({ pageId, sharedBy = "owner@example.com", audience = "internal", expiresAt } = {}) {
  const res = await http("POST", "/api/share/packages", { pageId, sharedBy, audience, expiresAt });
  assert.equal(res.status, 201, `创建分享包应 201，实际 ${res.status}: ${res.text}`);
  return res.body.package;
}

test("A1 过期后读不到正文：GET 与 open 都 410，响应体零命中正文关键字", async () => {
  const secret = "过期验证的机密结论-EXPIRY-ALPHA-9317";
  const pageId = seedPage(secret);
  const past = new Date(Date.now() - 60_000).toISOString();
  const pkg = await createPackage({ pageId, expiresAt: past });
  assert.equal(pkg.expires_at, past, "期限如实记录在包上");

  // 读包体：410 + 说明已过期 + 正文关键字零命中
  const got = await http("GET", `/api/share/packages/${pkg.id}`);
  assert.equal(got.status, 410, `过期包读包体必须 410，实际 ${got.status}`);
  assert.equal(got.body.code, "SHARE_PACKAGE_EXPIRED");
  assert.match(got.body.error, /过期/);
  assert.ok(!got.text.includes("EXPIRY-ALPHA-9317"), `410 响应体不得含包正文：${got.text}`);
  assert.ok(!got.text.includes("snapshot_body"), "410 响应体不得带包体字段");

  // 接收者打开：同样 410，且不得写 viewed 回执
  const opened = await http("POST", `/api/share/packages/${pkg.id}/open`, {
    recipient: "viewer@example.com",
  });
  assert.equal(opened.status, 410);
  assert.equal(opened.body.code, "SHARE_PACKAGE_EXPIRED");
  assert.ok(!opened.text.includes("EXPIRY-ALPHA-9317"), "open 的 410 响应体不得含包正文");
  assert.equal(
    share.listShareReceipts(pkg.id, { db: handle() }).filter((r) => r.kind === "viewed").length,
    0,
    "被 410 拦下的打开不得留下 viewed 回执",
  );

  // 过期事件落在同一份只增审计里（且重复访问不刷重复事件）
  await http("GET", `/api/share/packages/${pkg.id}`);
  const trace = share.shareTrace(pkg.id, { db: handle() });
  assert.deepEqual(
    trace.map((e) => e.type),
    ["created", "expired"],
    "过期访问应追写一条 expired 事件（重复访问不重复记）",
  );
});

test("A2 撤回后立即失效且留痕：此前 viewed 记录仍在，revoked 事件可审计", async () => {
  const secret = "撤回验证正文-REVOKE-8821";
  const pageId = seedPage(secret);
  const future = new Date(Date.now() + 3600_000).toISOString();
  const pkg = await createPackage({ pageId, expiresAt: future });

  // 先被查看一次：留下 viewed 回执与事件
  const opened = await http("POST", `/api/share/packages/${pkg.id}/open`, {
    recipient: "first-viewer@example.com",
  });
  assert.equal(opened.status, 200);
  assert.equal(opened.body.status.status, "viewed");

  // 责任人在期限前撤回
  const revoked = await http("POST", `/api/share/packages/${pkg.id}/revoke`, {
    by: "owner@example.com",
    reason: "发错了对象",
  });
  assert.equal(revoked.status, 200, `撤回应 200，实际 ${revoked.status}: ${revoked.text}`);
  assert.equal(revoked.body.status, "revoked");
  assert.ok(revoked.body.revoked_at, "撤回时间落库");
  assert.ok(!revoked.text.includes("REVOKE-8821"), "撤回响应体也不得回传正文");

  // 立即 410（读包体与再次打开都拒）
  const got = await http("GET", `/api/share/packages/${pkg.id}`);
  assert.equal(got.status, 410);
  assert.equal(got.body.code, "SHARE_PACKAGE_REVOKED");
  assert.match(got.body.error, /撤回/);
  assert.ok(!got.text.includes("REVOKE-8821"));
  const reopen = await http("POST", `/api/share/packages/${pkg.id}/open`, {
    recipient: "second-viewer@example.com",
  });
  assert.equal(reopen.status, 410);
  assert.equal(reopen.body.code, "SHARE_PACKAGE_REVOKED");
  assert.ok(!reopen.text.includes("REVOKE-8821"));

  // 此前的 viewed 记录仍在（回执未删、状态仍是已查看）
  const viewed = share
    .listShareReceipts(pkg.id, { db: handle() })
    .filter((r) => r.kind === "viewed");
  assert.equal(viewed.length, 1, "撤回不得删除此前的查看回执");
  assert.equal(viewed[0].recipient, "first-viewer@example.com");
  const status = await http("GET", `/api/share/packages/${pkg.id}/status`);
  assert.equal(status.status, 200);
  assert.equal(status.body.status, "viewed");
  assert.equal(status.body.open_count, 1);

  // revoked 事件可审计（actor / reason / revoked_at），且后续 410 访问不追加伪事件
  const trace = share.shareTrace(pkg.id, { db: handle() });
  assert.deepEqual(
    trace.map((e) => e.type),
    ["created", "viewed", "revoked"],
    "created → viewed → revoked 三类事件按时间互不覆盖",
  );
  const revEvent = trace.find((e) => e.type === "revoked");
  assert.equal(revEvent.actor, "owner@example.com");
  assert.equal(revEvent.details.reason, "发错了对象");
  assert.equal(revEvent.details.revoked_at, revoked.body.revoked_at);
  assert.equal(revEvent.at, revoked.body.revoked_at);

  // 重复撤回幂等：不再追加 revoked 事件
  const again = await http("POST", `/api/share/packages/${pkg.id}/revoke`, {
    by: "owner@example.com",
  });
  assert.equal(again.status, 200);
  assert.equal(again.body.already_revoked, true);
  assert.equal(
    share.shareTrace(pkg.id, { db: handle() }).filter((e) => e.type === "revoked").length,
    1,
  );
});

test("A3 先判撤回后判过期：两者同时成立时报撤回，错误信息可区分", async () => {
  const pageId = seedPage("同时撤回与过期的正文-DUAL-4410");
  const past = new Date(Date.now() - 60_000).toISOString();
  const pkg = await createPackage({ pageId, expiresAt: past });

  // 单独过期：报过期
  const expiredOnly = await http("GET", `/api/share/packages/${pkg.id}`);
  assert.equal(expiredOnly.status, 410);
  assert.equal(expiredOnly.body.code, "SHARE_PACKAGE_EXPIRED");
  assert.match(expiredOnly.body.error, /过期/);
  assert.ok(!expiredOnly.body.error.includes("撤回"));

  // 再撤回：撤回与过期同时成立 → 必须报撤回
  const revoked = await http("POST", `/api/share/packages/${pkg.id}/revoke`, {
    by: "owner@example.com",
  });
  assert.equal(revoked.status, 200);
  const both = await http("GET", `/api/share/packages/${pkg.id}`);
  assert.equal(both.status, 410);
  assert.equal(both.body.code, "SHARE_PACKAGE_REVOKED", "同时成立时先判撤回");
  assert.match(both.body.error, /撤回/);
  assert.ok(!both.body.error.includes("过期"), "报撤回时不得混说过期");
  const openBoth = await http("POST", `/api/share/packages/${pkg.id}/open`, {
    recipient: "x@example.com",
  });
  assert.equal(openBoth.status, 410);
  assert.equal(openBoth.body.code, "SHARE_PACKAGE_REVOKED");
});

test("A4 zy_widget_tokens 带 expires_at（DDL 与迁移单源同步），过期令牌 /zhiyu/join 返回 404 死链页", async () => {
  // (1) 迁移同步：同一份 DDL 同时服务 sqlite 与 pg（zhiyu store 单源），
  //     建表语句与已有库的 ALTER 迁移都必须带 expires_at。
  const storeSrc = fs.readFileSync(path.join(REPO, "gateway/zhiyu/store.js"), "utf8");
  assert.match(
    storeSrc,
    /CREATE TABLE IF NOT EXISTS zy_widget_tokens \([\s\S]*?\bexpires_at INTEGER\b[\s\S]*?\)/,
    "zy_widget_tokens 建表 DDL 缺 expires_at 列",
  );
  assert.match(
    storeSrc,
    /pragma_table_info\('zy_widget_tokens'\)\s*WHERE name = 'expires_at'[\s\S]{0,220}ADD COLUMN expires_at INTEGER/,
    "已有库（旧行）缺 expires_at 的 ALTER 迁移",
  );

  // (2) 真实 PG store（zhiyu 唯一后端走 PG，同一 DDL 经 opener 执行）读写 expiresAt，
  //     过期令牌在 verifyWidgetToken 处即判死。
  const { createZhiyuStore } = await import("../../gateway/zhiyu/store.js");
  const { newWidgetToken, newSiteSecret, verifyWidgetToken } = await import(
    "../../gateway/zhiyu/guest-auth.js"
  );
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zhiyu-exp-"));
  const store = createZhiyuStore({ file: path.join(dir, "zhiyu.db") });
  try {
    const room = store.roomCreate({ title: "期限房", ownerEmail: "owner@example.com" });
    const sk = newSiteSecret();
    const future = Date.now() + 3600_000;
    const live = newWidgetToken();
    const liveRow = store.widgetTokenCreate({
      rowId: live.id,
      roomId: room.id,
      secHash: live.secHash,
      fingerprint: live.fingerprint,
      allowlist: [],
      siteSecretHash: sk.secretHash,
      kind: "link",
      expiresAt: future,
    });
    assert.equal(liveRow.expiresAt, future, "expires_at 落库并读回");
    assert.equal(verifyWidgetToken(store, live.token)?.id, live.id, "未过期令牌通过校验");

    const dead = newWidgetToken();
    store.widgetTokenCreate({
      rowId: dead.id,
      roomId: room.id,
      secHash: dead.secHash,
      fingerprint: dead.fingerprint,
      allowlist: [],
      siteSecretHash: sk.secretHash,
      kind: "link",
      expiresAt: Date.now() - 1000,
    });
    assert.equal(verifyWidgetToken(store, dead.token), null, "过期令牌不得通过校验");

    const noExp = newWidgetToken();
    const noExpRow = store.widgetTokenCreate({
      rowId: noExp.id,
      roomId: room.id,
      secHash: noExp.secHash,
      fingerprint: noExp.fingerprint,
      allowlist: [],
      siteSecretHash: sk.secretHash,
      kind: "link",
    });
    assert.equal(noExpRow.expiresAt, null, "缺省 expires_at = null（不过期）");
    assert.equal(verifyWidgetToken(store, noExp.token)?.id, noExp.id);
  } finally {
    store.close();
  }

  // (3) 真实 HTTP：过期令牌 /zhiyu/join/:token 返回 404 死链页（与未知令牌同一张页）
  const { registerZhiyuRoutes } = await import("../../gateway/zhiyu/index.js");
  const app = express();
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "zhiyu-join-exp-"));
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), "zhiyu-dist-exp-"));
  fs.writeFileSync(path.join(dist, "index.html"), "<!doctype html><title>join-shell</title>");
  const zhiyu = registerZhiyuRoutes(app, {
    dataRoot,
    resolveUser: (req) => (req.headers["x-user"] ? { email: req.headers["x-user"], groups: [] } : null),
    rejectUnauthenticated: (_req, res) => res.status(401).json({ error: "auth" }),
    env: { ZHIYU_WIDGET: "1", PAAS_BASE_URL: "https://platform.test" },
    secret: "test-gateway-secret",
    webDist: dist,
    callAgent: async () => ({ text: "ok" }),
    ssePollMs: 60,
    startTimers: false,
  });
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const joinBase = `http://127.0.0.1:${srv.address().port}`;
  try {
    const call = async (method, p, body) => {
      const r = await fetch(`${joinBase}${p}`, {
        method,
        headers: {
          "x-user": "owner@example.com",
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const text = await r.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        /* html */
      }
      return { status: r.status, text, json };
    };
    const roomId = (await call("POST", "/api/zhiyu/rooms", { title: "期限房" })).json.room.id;

    // 先签一条已过期的链接（同房间再次签发会替换旧链接，所以先测死链）
    const deadLink = await call("POST", `/api/zhiyu/rooms/${roomId}/share-link`, {
      expiresAt: Date.now() - 1000,
    });
    assert.equal(deadLink.status, 200, deadLink.text);
    const deadJoin = await fetch(`${joinBase}/zhiyu/join/${deadLink.json.token}`);
    assert.equal(deadJoin.status, 404, "过期令牌必须 404 死链页");
    assert.match(deadJoin.headers.get("content-type") ?? "", /text\/html/);
    const deadText = await deadJoin.text();
    assert.ok(deadText.includes("失效"), "死链页要说明链接已失效");

    const unknownJoin = await fetch(
      `${joinBase}/zhiyu/join/wtr_deadbeefdead.deadbeefdeadbeefdeadbeefdeadbeef`,
    );
    assert.equal(unknownJoin.status, 404);
    assert.equal(await unknownJoin.text(), deadText, "过期与不存在给出同一张死链页");

    // 未过期的链接正常打开进房壳（对照，证明确实是期限在起作用）
    const liveLink = await call("POST", `/api/zhiyu/rooms/${roomId}/share-link`, {
      expiresAt: Date.now() + 3600_000,
    });
    assert.equal(liveLink.status, 200, liveLink.text);
    assert.equal(liveLink.json.expiresAt > Date.now(), true, "share-link 回执带期限");
    const liveJoin = await fetch(`${joinBase}/zhiyu/join/${liveLink.json.token}`);
    assert.equal(liveJoin.status, 200, "未过期链接应正常打开");
  } finally {
    srv.close();
    try {
      zhiyu.store.close();
    } catch {
      /* already closed */
    }
  }
});
