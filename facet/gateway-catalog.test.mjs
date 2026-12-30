// ── 网关目录源（fd-mcp-gateway）单文件测试 ────────────────────────────────────
//
//   node --test facet/gateway-catalog.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { MCP_SPECIES_FIELDS, speciesFieldSet, createLocalMcpCatalogSource } from "./mcp-catalog-local.js";
import {
  gatewayServerEndpoint,
  projectGatewayServers,
  createGatewayCatalogSource,
} from "./gateway-catalog.js";

const serverRow = (name, extra = {}) => ({
  name,
  description: `${name} 描述`,
  transport: "http",
  url: "http://127.0.0.1:9001/mcp",
  enabled: true,
  tags: ["docs"],
  ...extra,
});

const jsonResponse = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

test("投影：18 键物种形状 == MCP_SPECIES_FIELDS；origin=gateway；端点走 /mcp/<name>", () => {
  const [entry] = projectGatewayServers([serverRow("fd-docs")], { gatewayUrl: "http://127.0.0.1:7391/" });
  assert.deepEqual(speciesFieldSet(entry), [...MCP_SPECIES_FIELDS].sort());
  assert.equal(entry.origin, "gateway");
  assert.equal(entry.name, "fd-docs");
  assert.equal(entry.configTemplate.url, "http://127.0.0.1:7391/mcp/fd-docs");
  assert.deepEqual(entry.configTemplate.headers, { Authorization: "Bearer <your_token>" });
  assert.equal(entry.deployment, "remote");
  assert.equal(entry.category, "docs");
});

test("投影：enabled:false 跳过；stdio ⇒ deployment local；空 tags ⇒ category Gateway；坏行跳过", () => {
  const entries = projectGatewayServers(
    [
      serverRow("on"),
      serverRow("off", { enabled: false }),
      serverRow("local", { transport: "stdio", tags: [] }),
      null,
      { description: "没有 name" },
    ],
    { gatewayUrl: "http://gw.test" },
  );
  assert.deepEqual(entries.map((e) => e.name), ["on", "local"]);
  assert.equal(entries[1].deployment, "local");
  assert.equal(entries[1].category, "Gateway");
  assert.equal(entries[1].configTemplate.url, "http://gw.test/mcp/local");
});

test("gatewayServerEndpoint：去掉尾斜杠并做 encodeURIComponent", () => {
  assert.equal(gatewayServerEndpoint("http://x:1/", "a b"), "http://x:1/mcp/a%20b");
});

test("source：未配置 ⇒ skipped，且不发请求", async () => {
  let called = 0;
  const src = createGatewayCatalogSource({ fetchImpl: async () => (called++, jsonResponse({ servers: [] })) });
  src.ensureFresh();
  const s = await src.refresh();
  assert.equal(called, 0);
  assert.equal(s.status, "skipped");
  assert.deepEqual(src.entries(), []);
});

test("source：refresh ok ⇒ 条目 + 带 token 头；空目录 ⇒ unavailable（不算成功）", async () => {
  const seen = [];
  let body = { servers: [serverRow("fd-docs"), serverRow("off", { enabled: false })] };
  const src = createGatewayCatalogSource({
    gatewayUrl: "http://gw.test/",
    token: "tok-1",
    fetchImpl: async (url, init) => {
      seen.push({ url, auth: init?.headers?.Authorization });
      return jsonResponse(body);
    },
  });
  const s1 = await src.refresh();
  assert.equal(s1.status, "ok");
  assert.equal(s1.count, 1);
  assert.equal(seen[0].url, "http://gw.test/api/servers");
  assert.equal(seen[0].auth, "Bearer tok-1");
  assert.equal(src.entries()[0].name, "fd-docs");

  body = { servers: [] };
  const s2 = await src.refresh();
  assert.equal(s2.status, "unavailable");
  assert.match(s2.reason, /empty/);
  assert.equal(s2.count, 0);
});

test("source：失败保留 last-good（unavailable + reason），不把目录清空", async () => {
  let fail = false;
  const src = createGatewayCatalogSource({
    gatewayUrl: "http://gw.test",
    fetchImpl: async () => (fail ? jsonResponse({}, 503) : jsonResponse({ servers: [serverRow("keep")] })),
  });
  await src.refresh();
  assert.equal(src.state().status, "ok");
  fail = true;
  const s = await src.refresh();
  assert.equal(s.status, "unavailable");
  assert.match(s.reason, /503/);
  assert.deepEqual(src.entries().map((e) => e.name), ["keep"], "last-good 不能清空");
});

test("source：ensureFresh 过 ttl 才刷新（同 ttl 内不重复拉）", async () => {
  let calls = 0;
  let t = 1_000;
  const src = createGatewayCatalogSource({
    gatewayUrl: "http://gw.test",
    ttlMs: 30_000,
    now: () => t,
    fetchImpl: async () => {
      calls += 1;
      return jsonResponse({ servers: [serverRow("a")] });
    },
  });
  await src.refresh();
  assert.equal(calls, 1);
  src.ensureFresh();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(calls, 1, "ttl 内不重拉");
  t += 30_001;
  src.ensureFresh();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(calls, 2);
});

test("接线：createLocalMcpCatalogSource + remoteSourceId=gateway ⇒ report.sources.gateway ok，且本地独有条目仍并入", async () => {
  const src = createGatewayCatalogSource({
    gatewayUrl: "http://gw.test",
    fetchImpl: async () => jsonResponse({ servers: [serverRow("from-gateway")] }),
  });
  await src.refresh();
  const catalog = createLocalMcpCatalogSource({
    registryUrl: "http://gw.test",
    remoteSourceId: "gateway",
    bundledPacksDir: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "packs"),
    remoteEntriesFn: () => ({ entries: src.entries() }),
  });
  const snap = catalog.snapshot();
  assert.equal(snap.sources.gateway.state, "ok");
  assert.equal(snap.sources.gateway.id, "gateway");
  assert.equal(snap.sources.registry, undefined, "网关模式下不该出现 registry 那个键");
  assert.ok(snap.entries.some((e) => e.name === "from-gateway"));
  // 随包 pack 的本地条目（fd-memory / fd-knowledge 之类）仍在：本地独有条目不被远程吞掉
  assert.ok(snap.entries.length >= 2);
});