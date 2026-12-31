// openspec: cross-machine-expose — 授权裁决点（纯函数）单测：三模式 × 默认拒绝 × 路径白名单 × 撤销 × 限流。
// Run: node --test lib/expose-authorize.test.mjs
import test from "node:test";
import assert from "node:assert/strict";

import { decideExposeAccess, pathMatchesPrefixes, createRateLimiter } from "./expose-authorize.js";
import { parseHostSlug } from "./expose-edge.js";

const NOW = 1_700_000_000_000;
const priv = { id: "svc_p", account: "me@example.com", slug: "p", mode: "private", enabled: true, pathPrefixes: [], expiresAt: null };
const granted = { id: "svc_g", account: "me@example.com", slug: "g", mode: "granted", enabled: true, pathPrefixes: ["/api/chat", "/join"], expiresAt: null };
const pub = { id: "svc_a", account: "me@example.com", slug: "hall", mode: "public-anonymous", enabled: true, pathPrefixes: ["/join", "/api/chat", "/qr.png"], expiresAt: NOW + 3600_000 };

test("pathMatchesPrefixes：边界正确（/join 不命中 /joinx；/ 命中全部；* 结尾等价）", () => {
  assert.equal(pathMatchesPrefixes("/join", ["/join"]), true);
  assert.equal(pathMatchesPrefixes("/join/abc", ["/join"]), true);
  assert.equal(pathMatchesPrefixes("/joinx", ["/join"]), false);
  assert.equal(pathMatchesPrefixes("/anything", ["/"]), true);
  assert.equal(pathMatchesPrefixes("/anything/deep", ["/*"]), true);
  assert.equal(pathMatchesPrefixes("/x", []), false);
  assert.equal(pathMatchesPrefixes("/api/chat/send", ["/api/chat/"]), true);
});

test("私有模式：无登录 401；本人 200；别人 403；路径前缀生效时越界 404", () => {
  assert.deepEqual(decideExposeAccess({ service: priv, now: NOW }), { allow: false, status: 401, reason: "login-required" });
  assert.equal(decideExposeAccess({ service: priv, now: NOW, user: { email: "ME@example.com" } }).allow, true);
  assert.equal(decideExposeAccess({ service: priv, now: NOW, user: { email: "other@example.com" } }).reason, "not-owner");
  const scoped = { ...priv, pathPrefixes: ["/api/board"] };
  assert.equal(decideExposeAccess({ service: scoped, now: NOW, user: { email: "me@example.com" }, pathname: "/api/board/x" }).allow, true);
  assert.equal(decideExposeAccess({ service: scoped, now: NOW, user: { email: "me@example.com" }, pathname: "/other" }).reason, "path-not-exposed");
});

test("granted 模式：无 grant 401；验签失败 401；服务不匹配 403；不在 scope 403；记录撤销/过期 403；正常放行", () => {
  const payload = { jti: "gr_1", svc: "svc_g", sub: "agent:r2", scope: ["/api/chat"], exp: Math.floor(NOW / 1000) + 60 };
  const record = { id: "gr_1", serviceId: "svc_g", revokedAt: null, expiresAt: NOW + 60_000 };
  assert.equal(decideExposeAccess({ service: granted, now: NOW, pathname: "/api/chat" }).reason, "grant-required");
  assert.equal(decideExposeAccess({ service: granted, now: NOW, pathname: "/api/chat", grant: { error: "bad-signature" } }).reason, "grant-bad-signature");
  assert.equal(decideExposeAccess({ service: granted, now: NOW, pathname: "/api/chat", grant: { payload: { ...payload, svc: "svc_other" }, record } }).reason, "grant-service-mismatch");
  assert.equal(decideExposeAccess({ service: granted, now: NOW, pathname: "/join", grant: { payload, record } }).reason, "path-not-in-grant");
  assert.equal(decideExposeAccess({ service: granted, now: NOW, pathname: "/api/chat", grant: { payload: { ...payload, exp: 1 }, record } }).reason, "grant-expired");
  assert.equal(decideExposeAccess({ service: granted, now: NOW, pathname: "/api/chat", grant: { payload, record: { ...record, revokedAt: NOW - 1 } } }).reason, "grant-revoked");
  assert.equal(decideExposeAccess({ service: granted, now: NOW, pathname: "/api/chat", grant: { payload, record: null } }).reason, "grant-unknown");
  // 全部满足：放行，主体是 payload.sub，且也受服务登记的前缀约束
  const ok = decideExposeAccess({ service: granted, now: NOW, pathname: "/api/chat/send", grant: { payload, record } });
  assert.equal(ok.allow, true);
  assert.equal(ok.subject, "agent:r2");
  // 服务自身 prefix 白名单（/qr.png 未登记在服务里）→ 即使 grant scope 是全量也 404
  assert.equal(decideExposeAccess({ service: granted, now: NOW, pathname: "/qr.png", grant: { payload: { ...payload, scope: ["/"] }, record } }).reason, "path-not-exposed");
});

test("public-anonymous：只在显式前缀内放行（其余 404），被限流 429，TTL 到期 410，停用 404", () => {
  assert.equal(decideExposeAccess({ service: pub, now: NOW, pathname: "/join" }).allow, true);
  assert.equal(decideExposeAccess({ service: pub, now: NOW, pathname: "/qr.png" }).subject, "anonymous");
  assert.equal(decideExposeAccess({ service: pub, now: NOW, pathname: "/admin" }).reason, "path-not-exposed");
  assert.equal(decideExposeAccess({ service: pub, now: NOW, pathname: "/join", rate: { ok: false } }).status, 429);
  assert.equal(decideExposeAccess({ service: pub, now: NOW + 3600_000, pathname: "/join" }).reason, "service-expired");
  assert.equal(decideExposeAccess({ service: { ...pub, enabled: false }, now: NOW, pathname: "/join" }).reason, "service-disabled");
  // 没有任何 pathPrefixes 的 public 服务（数据损坏/绕过）一律拒绝
  assert.equal(decideExposeAccess({ service: { ...pub, pathPrefixes: [] }, now: NOW, pathname: "/join" }).reason, "path-not-exposed");
});

test("默认拒绝：service 为 null / 未知 mode 都拒", () => {
  assert.equal(decideExposeAccess({ service: null, now: NOW }).status, 404);
  assert.equal(decideExposeAccess({ service: { ...priv, mode: "weird" }, now: NOW, user: { email: "me@example.com" } }).reason, "unknown-mode");
});

test("限流器：窗口内计数、超限失败并给 retryAfter、窗口滚动后恢复", () => {
  let t = 1000;
  const rl = createRateLimiter({ limit: 3, windowMs: 60_000, now: () => t });
  assert.equal(rl.check("k").ok, true);
  assert.equal(rl.check("k").ok, true);
  assert.equal(rl.check("k").ok, true);
  const over = rl.check("k");
  assert.equal(over.ok, false);
  assert.equal(over.retryAfterSec, 60);
  assert.equal(rl.check("other").ok, true); // 桶按 key 隔离
  t += 60_000;
  assert.equal(rl.check("k").ok, true);
});

test("parseHostSlug：<slug>.<domain> → slug；裸域名 ''；非该域名 null；多级子域 null", () => {
  assert.equal(parseHostSlug("hall.apps.localhost:3230", "apps.localhost"), "hall");
  assert.equal(parseHostSlug("hall.apps.finddatatech.cloud", "apps.finddatatech.cloud"), "hall");
  assert.equal(parseHostSlug("apps.localhost:3230", "apps.localhost"), "");
  assert.equal(parseHostSlug("127.0.0.1:3230", "apps.localhost"), null);
  assert.equal(parseHostSlug("a.b.apps.localhost", "apps.localhost"), null);
  assert.equal(parseHostSlug("notapps.localhost", "apps.localhost"), null);
  assert.equal(parseHostSlug("HALL.APPS.LOCALHOST:80", "apps.localhost"), "hall");
});
