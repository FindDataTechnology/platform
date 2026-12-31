// openspec: cross-machine-expose — expose 目录 → ability-endpoints/1 投影单测：
// 目录 ability 字段（校验/唯一）、投影范围（同账号/启用/未过期/非匿名/带前缀挂载）、
// 机器凭据解析、授权裁决的 machine 分支、节点侧注册表形状可被 loadAbilityEndpoints 读回。
// Run: node --test lib/expose-ability-projection.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createExposeCatalog, normalizeAbilityName } from "./expose-catalog.js";
import { decideExposeAccess } from "./expose-authorize.js";
import {
  machineFromRequest,
  projectAbilityEndpoints,
  buildNodeAbilityEndpointsFile,
  abilityEndpointUrl,
  parseHubDirectUrl,
  parseHubWebUrl,
  normalizeHubBaseUrl,
  HUB_DIRECT_PREFIX,
} from "./expose-ability-projection.js";
import { loadAbilityEndpoints } from "../facet/cli/ability-endpoints.mjs";

function mkStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "expose-proj-"));
  return { dir, store: createExposeCatalog({ file: path.join(dir, "catalog.json"), now: () => 1_700_000_000_000 }) };
}

test("normalizeAbilityName：合法小写名通过；空/none → null；非法字符拒绝", () => {
  assert.deepEqual(normalizeAbilityName("fd-memory"), { ok: true, ability: "fd-memory" });
  assert.deepEqual(normalizeAbilityName("  Library "), { ok: true, ability: "library" });
  assert.deepEqual(normalizeAbilityName(""), { ok: true, ability: null });
  assert.deepEqual(normalizeAbilityName("none"), { ok: true, ability: null });
  assert.deepEqual(normalizeAbilityName(null), { ok: true, ability: null });
  assert.equal(normalizeAbilityName("bad name").ok, false);
  assert.equal(normalizeAbilityName("a/b").ok, false);
});

test("目录 service.ability：创建/更新/同账号唯一", () => {
  const { store } = mkStore();
  const m = store.registerMachine({ name: "mac", account: "me@example.com" });
  const base = { machineId: m.machine.id, account: "me@example.com", name: "永忆", slug: "fd-memory", upstream: "127.0.0.1:7391", mode: "private", pathPrefixes: "/mcp/fd-memory" };
  const s1 = store.createService({ ...base, ability: "fd-memory" });
  assert.equal(s1.ok, true);
  assert.equal(s1.service.ability, "fd-memory");
  const dup = store.createService({ ...base, name: "永忆2", slug: "fd-memory-2", ability: "fd-memory" });
  assert.equal(dup.ok, false);
  assert.match(dup.error, /已被本账号/);
  const s2 = store.createService({ ...base, name: "知库", slug: "library", ability: "library" });
  assert.equal(s2.ok, true);
  const upd = store.updateService(s2.service.id, { ability: null }, { account: "me@example.com" });
  assert.equal(upd.ok, true);
  assert.equal(upd.service.ability, null);
  // 另一个账号可复用同一逻辑名
  const m2 = store.registerMachine({ name: "other", account: "other@example.com" });
  const s3 = store.createService({ ...base, machineId: m2.machine.id, account: "other@example.com", name: "永忆", slug: "fd-memory-other", ability: "fd-memory" });
  assert.equal(s3.ok, true);
});

test("projectAbilityEndpoints：同账号 / 带 ability / 启用 / 未过期 / 非匿名；url 挂第一个非根前缀且响应无令牌", () => {
  const { store } = mkStore();
  const me = store.registerMachine({ name: "mac", account: "me@example.com" });
  const other = store.registerMachine({ name: "other", account: "other@example.com" });
  const mk = (over = {}) =>
    store.createService({
      machineId: me.machine.id,
      account: "me@example.com",
      name: "s",
      slug: "fd-memory",
      upstream: "127.0.0.1:7391",
      mode: "private",
      pathPrefixes: "/mcp/fd-memory",
      ability: "fd-memory",
      ...over,
    });
  assert.equal(mk().ok, true);
  assert.equal(mk({ slug: "library", ability: "library", pathPrefixes: [] }).ok, true);
  assert.equal(mk({ slug: "disabled", ability: "disabled" }).ok, true);
  const dis = store.findServiceBySlug("disabled");
  store.updateService(dis.id, { enabled: false }, { account: "me@example.com" });
  assert.equal(mk({ slug: "pub", ability: "pub", mode: "public-anonymous", pathPrefixes: "/join" }).ok, true);
  assert.equal(mk({ name: "plain", slug: "plain", ability: null }).ok, true, "没 ability 的普通服务");
  assert.equal(
    store.createService({ machineId: me.machine.id, account: "me@example.com", name: "x", slug: "x", upstream: "127.0.0.1:1", mode: "private", ability: "x", ttlSec: 60 }).ok,
    true,
  );
  const proj = projectAbilityEndpoints({ store, machine: me.machine, publicScheme: "http", publicDomain: "apps.localhost", now: 1_700_000_000_000 + 61_000 });
  assert.equal(proj.ok, true);
  assert.equal(proj.schema, "ability-endpoints/1");
  assert.deepEqual(Object.keys(proj.endpoints).sort(), ["fd-memory", "library"]);
  assert.equal(proj.endpoints["fd-memory"].url, "http://fd-memory.apps.localhost/mcp/fd-memory");
  assert.equal(proj.endpoints.library.url, "http://library.apps.localhost");
  assert.equal(JSON.stringify(proj).includes("exn_"), false, "hub 投影不含节点密钥");
  // 别的账号的机器拿不到我的能力端点
  const otherProj = projectAbilityEndpoints({ store, machine: other.machine });
  assert.deepEqual(otherProj.endpoints, {});
  assert.equal(abilityEndpointUrl({ slug: "a", pathPrefixes: ["/", "/mcp/x"] }, { publicScheme: "https", publicDomain: "d" }), "https://a.d/mcp/x");
});

test("machineFromRequest：缺头 / 错令牌 / 已移除机器 → 失败；正确凭据 → 机器对象", () => {
  const { store } = mkStore();
  const m = store.registerMachine({ name: "win", account: "me@example.com" });
  const good = machineFromRequest(store, { "x-expose-machine": m.machine.id, authorization: `Bearer ${m.nodeKey}` });
  assert.equal(good.ok, true);
  assert.equal(good.machine.id, m.machine.id);
  assert.equal(good.machine.account, "me@example.com");
  assert.equal(machineFromRequest(store, {}).ok, false);
  assert.equal(machineFromRequest(store, {}).attempted, false);
  const bad = machineFromRequest(store, { "x-expose-machine": m.machine.id, authorization: "Bearer exn_wrong" });
  assert.equal(bad.ok, false);
  assert.equal(bad.attempted, true);
  assert.equal(bad.reason, "machine-credential-invalid");
  store.removeMachine(m.machine.id);
  assert.equal(machineFromRequest(store, { "x-expose-machine": m.machine.id, authorization: `Bearer ${m.nodeKey}` }).ok, false);
});

test("decideExposeAccess：能力服务 + 机器凭据 = 同账号放行、跨账号 403、越界 404、无效 401；普通服务不认机器凭据", () => {
  const NOW = 1_700_000_000_000;
  const svc = { id: "svc_ab", account: "me@example.com", slug: "fd-memory", mode: "private", enabled: true, ability: "fd-memory", pathPrefixes: ["/mcp/fd-memory"], expiresAt: null };
  const caller = { attempted: true, machine: { id: "m_1", name: "win-laptop", account: "me@example.com" } };
  const ok = decideExposeAccess({ service: svc, now: NOW, pathname: "/mcp/fd-memory", machineCaller: caller });
  assert.equal(ok.allow, true);
  assert.equal(ok.subject, "machine:win-laptop");
  assert.equal(decideExposeAccess({ service: svc, now: NOW, pathname: "/other", machineCaller: caller }).reason, "path-not-exposed");
  const foreign = { attempted: true, machine: { id: "m_2", name: "evil", account: "other@example.com" } };
  assert.equal(decideExposeAccess({ service: svc, now: NOW, pathname: "/mcp/fd-memory", machineCaller: foreign }).reason, "machine-not-owner");
  const invalid = { attempted: true, error: "machine-credential-invalid" };
  assert.equal(decideExposeAccess({ service: svc, now: NOW, pathname: "/mcp/fd-memory", machineCaller: invalid }).reason, "machine-credential-invalid");
  assert.equal(decideExposeAccess({ service: svc, now: NOW, pathname: "/mcp/fd-memory", machineCaller: invalid }).status, 401);
  // 没 ability 的服务：机器凭据不产生特权，照常要登录
  const plain = { ...svc, ability: null };
  assert.equal(decideExposeAccess({ service: plain, now: NOW, pathname: "/mcp/fd-memory", machineCaller: caller }).reason, "login-required");
  // 无机器凭据（attempted=false）的能力服务仍可走人类登录面（private）
  assert.equal(decideExposeAccess({ service: svc, now: NOW, pathname: "/mcp/fd-memory", machineCaller: { attempted: false } }).reason, "login-required");
  assert.equal(decideExposeAccess({ service: svc, now: NOW, pathname: "/mcp/fd-memory", user: { email: "me@example.com" } }).allow, true);
});

test("buildNodeAbilityEndpointsFile → loadAbilityEndpoints 读回：调用头 = 节点凭据，url 来自投影", () => {
  const proj = { ok: true, endpoints: { "fd-memory": { url: "http://fd-memory.apps.localhost/mcp/fd-memory" }, library: { url: "http://library.apps.localhost" } } };
  const doc = buildNodeAbilityEndpointsFile(proj, { machineId: "m_abc", nodeToken: "exn_secret", hub: "http://127.0.0.1:3155" });
  assert.equal(doc.schema, "ability-endpoints/1");
  assert.equal(doc.projection.source, "facet-expose");
  assert.deepEqual(doc.endpoints["fd-memory"].headers, { "x-expose-machine": "m_abc", Authorization: "Bearer exn_secret" });
  const loaded = loadAbilityEndpoints({ env: { FACET_ABILITY_ENDPOINTS: JSON.stringify(doc) } });
  assert.equal(loaded.ok, true);
  assert.equal(loaded.endpoints["fd-memory"].url, "http://fd-memory.apps.localhost/mcp/fd-memory");
  const auth = loaded.endpoints["fd-memory"].headers.find((h) => h.name.toLowerCase() === "authorization");
  assert.equal(auth.value, "Bearer exn_secret");
  assert.equal(loaded.endpoints.library.headers.some((h) => h.name === "x-expose-machine"), true);
});

test("parseHubDirectUrl / normalizeHubBaseUrl：枢纽直连路径拆分与基址规范化", () => {
  assert.equal(HUB_DIRECT_PREFIX, "/api/expose/x");
  assert.deepEqual(parseHubDirectUrl("/api/expose/x/fd-memory/mcp/fd-memory"), { slug: "fd-memory", restPath: "/mcp/fd-memory", restUrl: "/mcp/fd-memory" });
  assert.deepEqual(parseHubDirectUrl("/api/expose/x/library?k=1"), { slug: "library", restPath: "/", restUrl: "/?k=1" });
  assert.deepEqual(parseHubDirectUrl("/api/expose/x/fd-memory/a/b?x=1&y=2"), { slug: "fd-memory", restPath: "/a/b", restUrl: "/a/b?x=1&y=2" });
  assert.equal(parseHubDirectUrl("/api/expose/ability-endpoints"), null);
  assert.equal(parseHubDirectUrl("/api/expose/x/"), null);
  assert.equal(parseHubDirectUrl("/api/expose/x/Bad_Slug/a"), null);
  assert.equal(parseHubDirectUrl("/other"), null);
  assert.equal(normalizeHubBaseUrl("http://hub.example.test:3155/"), "http://hub.example.test:3155");
  assert.equal(normalizeHubBaseUrl("https://mac.tail.ts.net/base/"), "https://mac.tail.ts.net/base");
  assert.equal(normalizeHubBaseUrl("ftp://x"), "");
  assert.equal(normalizeHubBaseUrl("not a url"), "");
  assert.equal(normalizeHubBaseUrl(""), "");
});

test("projectAbilityEndpoints(hubBaseUrl)：url 走枢纽直连（任何机器可达），publicUrl 保留泛域名口径", () => {
  const { store } = mkStore();
  const me = store.registerMachine({ name: "mac", account: "me@example.com" });
  store.createService({
    machineId: me.machine.id,
    account: "me@example.com",
    name: "永忆",
    slug: "fd-memory",
    upstream: "127.0.0.1:7391",
    mode: "private",
    pathPrefixes: "/mcp/fd-memory",
    ability: "fd-memory",
  });
  const proj = projectAbilityEndpoints({ store, machine: me.machine, publicScheme: "http", publicDomain: "apps.localhost", hubBaseUrl: "http://hub.example.test:3155/" });
  assert.equal(proj.endpoints["fd-memory"].url, "http://hub.example.test:3155/api/expose/x/fd-memory/mcp/fd-memory");
  assert.equal(proj.endpoints["fd-memory"].publicUrl, "http://fd-memory.apps.localhost/mcp/fd-memory");
  assert.equal(abilityEndpointUrl({ slug: "fd-memory", pathPrefixes: ["/mcp/fd-memory"] }, { hubBaseUrl: "http://hub.example.test:3155" }), "http://hub.example.test:3155/api/expose/x/fd-memory/mcp/fd-memory");
  // 节点侧文件：url 原样落盘（直连），loadAbilityEndpoints 读回
  const doc = buildNodeAbilityEndpointsFile(proj, { machineId: me.machine.id, nodeToken: "exn_secret", hub: "http://hub.example.test:3155", syncedAt: "2026-12-31T00:00:00.000Z" });
  assert.equal(doc.endpoints["fd-memory"].url, "http://hub.example.test:3155/api/expose/x/fd-memory/mcp/fd-memory");
  assert.equal(JSON.stringify(doc).includes("publicUrl"), false, "节点注册表只留可调用的 url");
});

test("parseHubWebUrl：枢纽直连人类访问面 /api/expose/b/<slug><rest>（保留 query 给 ?grant=）", () => {
  assert.deepEqual(parseHubWebUrl("/api/expose/b/dash/board?grant=tok&x=1"), { slug: "dash", restPath: "/board", restUrl: "/board?grant=tok&x=1" });
  assert.deepEqual(parseHubWebUrl("/api/expose/b/dash?grant=tok"), { slug: "dash", restPath: "/", restUrl: "/?grant=tok" });
  assert.deepEqual(parseHubWebUrl("/api/expose/b/dash"), { slug: "dash", restPath: "/", restUrl: "/" });
  assert.equal(parseHubWebUrl("/api/expose/b/"), null);
  assert.equal(parseHubWebUrl("/api/expose/x/dash/board"), null);
  assert.equal(parseHubWebUrl("/api/expose/b/Bad_Slug/a"), null);
  assert.equal(parseHubWebUrl("/api/expose/ability-endpoints"), null);
});
