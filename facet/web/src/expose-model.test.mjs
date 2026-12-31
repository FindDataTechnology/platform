import test from "node:test";
import assert from "node:assert/strict";
import {
  buildServicePayload,
  firstGrantScope,
  grantIsActive,
  hubDirectUrl,
  nodeInstallCommand,
  normalizeHubBase,
  parsePathList,
} from "./expose-model.ts";

test("parsePathList：逗号/中文逗号/空白分隔、去空、去重", () => {
  assert.deepEqual(parsePathList(" /api/health, /mcp/fd-memory ,, /api/health "), ["/api/health", "/mcp/fd-memory"]);
  assert.deepEqual(parsePathList("  "), []);
});

test("buildServicePayload：空 ability/ttl/paths 不发送；合法 ttl 转整数", () => {
  const base = { machineId: "m_1", name: "看板", slug: "dash", upstream: "127.0.0.1:3155", mode: "private", paths: "", ability: "", ttlSec: "" };
  assert.deepEqual(buildServicePayload(base), { machineId: "m_1", name: "看板", slug: "dash", upstream: "127.0.0.1:3155", mode: "private" });
  assert.deepEqual(buildServicePayload({ ...base, mode: "granted", paths: "/api,/join", ability: "library", ttlSec: "600" }), {
    machineId: "m_1",
    name: "看板",
    slug: "dash",
    upstream: "127.0.0.1:3155",
    mode: "granted",
    pathPrefixes: "/api,/join",
    ability: "library",
    ttlSec: 600,
  });
  // 非正整数 ttl 不发送（由服务端默认/校验）
  assert.equal("ttlSec" in buildServicePayload({ ...base, ttlSec: "0" }), false);
  assert.equal("ttlSec" in buildServicePayload({ ...base, ttlSec: "abc" }), false);
});

test("nodeInstallCommand / normalizeHubBase：去尾斜杠且保留一次性 token 位置", () => {
  assert.equal(normalizeHubBase(" http://chengs-mac:3155/// "), "http://chengs-mac:3155");
  assert.equal(
    nodeInstallCommand({ machineId: "m_ed6af32fa8ca145e", nodeToken: "exn_demo", hub: "http://chengs-mac:3155/" }),
    "facet expose node install --machine m_ed6af32fa8ca145e --token exn_demo --hub http://chengs-mac:3155",
  );
});

test("grant：首 scope 与生效判定", () => {
  assert.equal(firstGrantScope(["/api/chat"]), "/api/chat");
  assert.equal(firstGrantScope(["/"]), "/");
  assert.equal(firstGrantScope([]), "/");
  assert.equal(firstGrantScope("/join,/api"), "/join");
  const now = 1_000;
  assert.equal(grantIsActive({ expiresAt: 2_000, revokedAt: null }, now), true);
  assert.equal(grantIsActive({ expiresAt: 2_000, revokedAt: 900 }, now), false);
  assert.equal(grantIsActive({ expiresAt: 999, revokedAt: null }, now), false);
});

test("hubDirectUrl：机器调用面 x 与浏览器访问面 b，补前导斜杠、根路径不拼接", () => {
  assert.equal(hubDirectUrl("http://chengs-mac:3155/", "x", "fd-memory", "/mcp/fd-memory"), "http://chengs-mac:3155/api/expose/x/fd-memory/mcp/fd-memory");
  assert.equal(hubDirectUrl("http://chengs-mac:3155", "b", "dash", "/"), "http://chengs-mac:3155/api/expose/b/dash");
  assert.equal(hubDirectUrl("http://chengs-mac:3155", "b", "dash", ""), "http://chengs-mac:3155/api/expose/b/dash");
  assert.equal(hubDirectUrl("http://chengs-mac:3155", "x", "dash", "chat"), "http://chengs-mac:3155/api/expose/x/dash/chat");
  assert.equal(hubDirectUrl("", "x", "dash", "/"), "");
  assert.equal(hubDirectUrl("http://chengs-mac:3155", "x", "", "/"), "");
});
