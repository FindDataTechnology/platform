// openspec: cross-machine-expose — 目录 + grant 签验 单测（无网络；文件落临时目录）。
// Run: node --test lib/expose-catalog.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  createExposeCatalog,
  normalizeUpstream,
  normalizePathPrefixes,
  validateSlug,
  normalizeServiceTtl,
} from "./expose-catalog.js";
import { loadOrCreateSigningKey, signExposeGrant, verifyExposeGrant, extractGrantToken } from "./expose-grants.js";

const tmpCatalog = (tag) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `facet-expose-${tag}-`));
  return { dir, file: path.join(dir, "catalog.json") };
};

test("upstream 归一：只接受 host:port，拒绝路径/凭据/非 http", () => {
  assert.deepEqual(normalizeUpstream("127.0.0.1:8790"), { ok: true, upstream: "127.0.0.1:8790" });
  assert.deepEqual(normalizeUpstream("http://localhost:8790/"), { ok: true, upstream: "localhost:8790" });
  assert.deepEqual(normalizeUpstream("http://[::1]:8790"), { ok: true, upstream: "[::1]:8790" });
  assert.equal(normalizeUpstream("127.0.0.1").ok, false); // 缺端口
  assert.equal(normalizeUpstream("https://127.0.0.1:8790").ok, false);
  assert.equal(normalizeUpstream("http://127.0.0.1:8790/admin").ok, false);
  assert.equal(normalizeUpstream("http://user:pw@127.0.0.1:8790").ok, false);
});

test("pathPrefixes 归一 & slug & TTL 校验", () => {
  assert.deepEqual(normalizePathPrefixes("/join, /api/chat/").prefixes, ["/join", "/api/chat"]);
  assert.equal(normalizePathPrefixes("join").ok, false);
  assert.equal(normalizePathPrefixes("/a?x=1").ok, false);
  assert.equal(normalizePathPrefixes("/../etc").ok, false);
  assert.equal(validateSlug("hall-1").ok, true);
  assert.equal(validateSlug("Hall").slug, "hall");
  assert.equal(validateSlug("-bad").ok, false);
  assert.equal(validateSlug("www").ok, false);
  assert.equal(normalizeServiceTtl(0).ttlSec, null);
  assert.equal(normalizeServiceTtl(10).ok, false);
  assert.equal(normalizeServiceTtl(3600).ttlSec, 3600);
});

test("机器注册：一次性节点密钥（只存 hash）+ 验密钥 + 心跳 + 移除级联到服务", () => {
  const { file } = tmpCatalog("machines");
  let t = 1_700_000_000_000;
  const store = createExposeCatalog({ file, now: () => t });
  const r = store.registerMachine({ name: "windows-laptop", account: "Me@Example.com" });
  assert.equal(r.ok, true);
  assert.equal(r.machine.account, "me@example.com");
  assert.equal(r.machine.nodeKeyHash, undefined); // 不外泄 hash
  assert.match(r.nodeKey, /^exn_/);
  // 落盘文件里也只有 hash，没有明文 nodeKey
  assert.equal(fs.readFileSync(file, "utf8").includes(r.nodeKey), false);
  assert.equal(store.verifyNodeCredential(r.machine.id, r.nodeKey), true);
  assert.equal(store.verifyNodeCredential(r.machine.id, "exn_wrong"), false);
  assert.equal(store.verifyNodeCredential("m_nope", r.nodeKey), false);
  t += 1000;
  const hb = store.heartbeatMachine(r.machine.id, { agentVersion: "0.1.0" });
  assert.equal(hb.lastSeenAt, t);
  assert.equal(hb.agentVersion, "0.1.0");
  // 服务挂到机器上，删机器级联删服务
  const svc = store.createService({ machineId: r.machine.id, account: "me@example.com", name: "demo", slug: "demo", upstream: "127.0.0.1:9000", mode: "private" });
  assert.equal(svc.ok, true);
  assert.equal(store.removeMachine(r.machine.id), true);
  assert.equal(store.getService(svc.service.id), null);
});

test("服务登记：slug 唯一、public-anonymous 必须显式 pathPrefixes、账号归属校验、TTL 到期", () => {
  const { file } = tmpCatalog("services");
  let t = 1_700_000_000_000;
  const store = createExposeCatalog({ file, now: () => t });
  const { machine } = store.registerMachine({ name: "m1", account: "a@x.com" });
  const base = { machineId: machine.id, account: "a@x.com", name: "直播场", slug: "hall", upstream: "127.0.0.1:8790" };
  const pub = store.createService({ ...base, mode: "public-anonymous" });
  assert.equal(pub.ok, false);
  assert.match(pub.error, /pathPrefixes/);
  const ok = store.createService({ ...base, mode: "public-anonymous", pathPrefixes: ["/join", "/api/chat"], ttlSec: 3600 });
  assert.equal(ok.ok, true);
  assert.equal(ok.service.expiresAt, t + 3600 * 1000);
  // slug 唯一
  const dup = store.createService({ ...base, name: "另一个", mode: "private" });
  assert.equal(dup.ok, false);
  assert.match(dup.error, /已被占用/);
  // 别的账号不能给别人的机器建服务
  const other = store.createService({ ...base, slug: "hall2", account: "b@x.com", mode: "private" });
  assert.equal(other.ok, false);
  assert.match(other.error, /不属于当前账号/);
  // 只按 slug 查
  assert.equal(store.findServiceBySlug("hall").id, ok.service.id);
  assert.equal(store.findServiceBySlug("nope"), null);
  // update：改 mode 成 public-anonymous 时若无 pathPrefixes 拒绝
  const priv = store.createService({ ...base, slug: "priv", name: "私域", mode: "private" });
  assert.equal(store.updateService(priv.service.id, { mode: "public-anonymous" }, { account: "a@x.com" }).ok, false);
  assert.equal(store.updateService(priv.service.id, { mode: "public-anonymous", pathPrefixes: ["/"] }, { account: "a@x.com" }).ok, true);
  // 到期时间可查
  assert.equal(store.updateService(priv.service.id, { ttlSec: 0 }, { account: "a@x.com" }).service.expiresAt, null);
});

test("grant 记录：默认 scope ['/']、TTL 边界、撤销幂等、按账号过滤", () => {
  const { file } = tmpCatalog("grants");
  let t = 1_700_000_000_000;
  const store = createExposeCatalog({ file, now: () => t });
  const { machine } = store.registerMachine({ name: "m1", account: "a@x.com" });
  const svc = store.createService({ machineId: machine.id, account: "a@x.com", name: "s", slug: "s", upstream: "127.0.0.1:9000", mode: "granted" }).service;
  const g = store.createGrantRecord({ serviceId: svc.id, sub: "agent:r2", ttlSec: 120, issuedBy: "a@x.com" });
  assert.equal(g.ok, true);
  assert.deepEqual(g.grant.scope, ["/"]);
  assert.equal(g.grant.expiresAt, t + 120_000);
  assert.equal(store.createGrantRecord({ serviceId: svc.id, sub: "x", ttlSec: 5 }).ok, false);
  assert.equal(store.listGrants({ account: "a@x.com" }).length, 1);
  assert.equal(store.listGrants({ account: "b@x.com" }).length, 0);
  t += 1000;
  const rev = store.revokeGrant(g.grant.id);
  assert.equal(rev.revokedAt, t);
  assert.equal(store.revokeGrant(g.grant.id).revokedAt, t); // 幂等：保留第一次撤销时间
});

test("审计：append-only jsonl，listAudit 取尾部并可按 service 过滤", () => {
  const { dir } = tmpCatalog("audit");
  const store = createExposeCatalog({ file: path.join(dir, "catalog.json"), now: () => 1000 });
  store.appendAudit({ serviceId: "svc_1", allow: true, status: 200, path: "/" });
  store.appendAudit({ serviceId: "svc_2", allow: false, status: 403, path: "/x" });
  store.appendAudit({ serviceId: "svc_1", allow: false, status: 403, path: "/y" });
  assert.equal(store.listAudit({}).length, 3);
  assert.equal(store.listAudit({ serviceId: "svc_1" }).length, 2);
  assert.equal(store.listAudit({ serviceId: "svc_1", limit: 1 })[0].path, "/y");
  assert.equal(fs.readFileSync(store.auditFile, "utf8").trim().split("\n").length, 3);
});

test("expose grant：Ed25519 签验、过期、篡改、Bearer/?grant 抽取；signing key 持久化复用", () => {
  const { dir } = tmpCatalog("sign");
  const keyFile = path.join(dir, "signing-key.json");
  const k1 = loadOrCreateSigningKey(keyFile);
  const k2 = loadOrCreateSigningKey(keyFile);
  assert.equal(k1.publicKeyPem, k2.publicKeyPem); // 复用同一把钥匙
  // 另一把钥匙签的 token 验不过
  const other = crypto.generateKeyPairSync("ed25519");
  const exp = Math.floor(Date.now() / 1000) + 60;
  const tok = signExposeGrant({ jti: "gr_1", svc: "svc_1", sub: "agent:r2", scope: ["/api/chat"], iat: exp - 60, exp }, k1.privateKey);
  const v = verifyExposeGrant(tok, k1.publicKey);
  assert.equal(v.ok, true);
  assert.equal(v.payload.svc, "svc_1");
  assert.equal(verifyExposeGrant(tok, other.publicKey).error, "bad-signature");
  assert.equal(verifyExposeGrant(`${tok.slice(0, -3)}xxx`, k1.publicKey).error, "bad-signature");
  assert.equal(verifyExposeGrant(tok, k1.publicKey, { nowMs: (exp + 1) * 1000 }).error, "expired");
  assert.equal(verifyExposeGrant("not-a-token", k1.publicKey).error, "malformed");
  assert.equal(extractGrantToken({ headers: { authorization: `Bearer ${tok}` }, url: "/" }), tok);
  assert.equal(extractGrantToken({ headers: {}, url: `/api/chat?x=1&grant=${tok}` }), tok);
  assert.equal(extractGrantToken({ headers: { authorization: "Bearer other" }, url: "/" }), null);
});

test("令牌轮换：新密钥只返回一次、盘上只存新 hash、旧密钥立即失效、归属校验", () => {
  const { file } = tmpCatalog("rotate");
  let t = 1_700_000_000_000;
  const store = createExposeCatalog({ file, now: () => t });
  const reg = store.registerMachine({ name: "win-laptop", account: "a@x.com" });
  const oldKey = reg.nodeKey;
  assert.equal(store.verifyNodeCredential(reg.machine.id, oldKey), true);

  t += 5000;
  const rotated = store.rotateNodeKey(reg.machine.id, { account: "a@x.com" });
  assert.equal(rotated.ok, true);
  assert.match(rotated.nodeKey, /^exn_/);
  assert.notEqual(rotated.nodeKey, oldKey);
  assert.equal(rotated.machine.nodeKeyHash, undefined, "不外泄 hash");
  assert.equal(rotated.machine.keyRotatedAt, t);
  assert.equal(fs.readFileSync(file, "utf8").includes(rotated.nodeKey), false, "盘上只存新 hash");
  assert.equal(store.verifyNodeCredential(reg.machine.id, oldKey), false, "旧密钥立即失效");
  assert.equal(store.verifyNodeCredential(reg.machine.id, rotated.nodeKey), true, "新密钥生效");

  // 别人的账号不能轮换；不存在的机器 404；无 account 参数（内部调用）可轮换
  const wrongAccount = store.rotateNodeKey(reg.machine.id, { account: "b@x.com" });
  assert.equal(wrongAccount.ok, false);
  assert.equal(wrongAccount.status, 403);
  assert.equal(store.verifyNodeCredential(reg.machine.id, rotated.nodeKey), true, "越权轮换不得改动密钥");
  const missing = store.rotateNodeKey("m_nope", { account: "a@x.com" });
  assert.equal(missing.ok, false);
  assert.equal(missing.status, 404);
  const again = store.rotateNodeKey(reg.machine.id);
  assert.equal(again.ok, true);
  assert.equal(store.verifyNodeCredential(reg.machine.id, rotated.nodeKey), false);
  assert.equal(store.verifyNodeCredential(reg.machine.id, again.nodeKey), true);
});
