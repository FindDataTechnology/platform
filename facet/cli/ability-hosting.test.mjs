// facet/cli/ability-hosting.test.mjs — 「能力放哪」的三种形态是纯函数，直接测。
// Run: node --test facet/cli/ability-hosting.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import {
  planAbilitySet,
  applyAbilitySet,
  describeAbilityRows,
  probeAbilityEndpoint,
  isDocEmpty,
} from "./ability-hosting.mjs";

test("local 形态 = 删除覆盖（不写一条 http 顶掉本机 stdio 的知库）", () => {
  const doc = { schema: "ability-endpoints/1", endpoints: { "fd-memory": { url: "http://203.0.113.9:7392/mcp/fd-memory", mode: "self" } } };
  const plan = planAbilitySet({ name: "fd-memory", mode: "local" });
  assert.equal(plan.ok, true);
  assert.equal(plan.remove, true);
  const next = applyAbilitySet(doc, plan);
  assert.deepEqual(next.endpoints, {});
  assert.equal(isDocEmpty(next), true);
  assert.equal(doc.endpoints["fd-memory"].url, "http://203.0.113.9:7392/mcp/fd-memory", "原文档不被改动");
});

test("self 形态：必须有 http(s) url，缺了不落盘", () => {
  const missing = planAbilitySet({ name: "library", mode: "self" });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /--url/);
  const bad = planAbilitySet({ name: "library", mode: "self", url: "ftp://x/y" });
  assert.equal(bad.ok, false);
  const good = planAbilitySet({ name: "library", mode: "self", url: "http://203.0.113.9:7392/mcp/library" });
  assert.equal(good.ok, true);
  const next = applyAbilitySet(null, good);
  assert.equal(next.schema, "ability-endpoints/1");
  assert.equal(next.endpoints.library.url, "http://203.0.113.9:7392/mcp/library");
  assert.equal(next.endpoints.library.mode, "self");
});

test("managed 形态必须带令牌（门在能力与工具级）", () => {
  const noToken = planAbilitySet({ name: "fd-memory", mode: "managed", url: "https://mcp.finddatatech.cloud/fd-memory/mcp" });
  assert.equal(noToken.ok, false);
  assert.match(noToken.error, /令牌/);
  const withEnv = planAbilitySet({
    name: "fd-memory",
    mode: "managed",
    url: "https://mcp.finddatatech.cloud/fd-memory/mcp",
    tokenEnv: "FACET_GATEWAY_TOKEN",
  });
  assert.equal(withEnv.ok, true);
  assert.equal(withEnv.entry.tokenEnv, "FACET_GATEWAY_TOKEN");
  assert.equal(withEnv.entry.token, undefined, "有 tokenEnv 时不写明文令牌");
});

test("未知形态与空能力名都报错", () => {
  assert.equal(planAbilitySet({ name: "fd-memory", mode: "cloud" }).ok, false);
  assert.equal(planAbilitySet({ name: "", mode: "local" }).ok, false);
});

test("列表区分覆盖与同机默认", () => {
  const rows = describeAbilityRows({
    endpoints: { "fd-memory": { url: "https://mcp.finddatatech.cloud/fd-memory/mcp", mode: "managed", tokenEnv: "T" } },
    names: ["fd-memory", "library", "steward"],
  });
  const byName = Object.fromEntries(rows.map((r) => [r.name, r]));
  assert.equal(byName["fd-memory"].source, "override");
  assert.equal(byName["fd-memory"].mode, "managed");
  assert.equal(byName["fd-memory"].auth, "yes");
  assert.equal(byName.library.source, "local-default");
  assert.equal(byName.library.mode, "local");
  assert.equal(byName.steward.source, "none");
});

function fakeFetch({ initStatus = 200, initBody, toolsBody, toolsStatus = 200 }) {
  let call = 0;
  return async () => {
    call += 1;
    const status = call === 1 ? initStatus : toolsStatus;
    const body = call === 1 ? initBody : toolsBody;
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
}

test("probe：真连着 → ok + 工具数", async () => {
  const fetchImpl = fakeFetch({
    initBody: { result: { serverInfo: { name: "fd-memory", version: "1.0.0" } } },
    toolsBody: { result: { tools: [{ name: "a" }, { name: "b" }] } },
  });
  const r = await probeAbilityEndpoint({ url: "http://127.0.0.1:49375/mcp", fetchImpl });
  assert.equal(r.state, "ok");
  assert.equal(r.toolCount, 2);
});

test("probe：握手 200 但工具面报未知 server → fake-handshake（不能当连上了）", async () => {
  const fetchImpl = fakeFetch({
    initBody: { result: { serverInfo: { name: "fd-mcp-gateway:fd-memory" } } },
    toolsBody: { error: { code: -32602, message: "未知 server：fd-memory" } },
  });
  const r = await probeAbilityEndpoint({ url: "https://mcp.finddatatech.cloud/fd-memory/mcp", fetchImpl });
  assert.equal(r.state, "fake-handshake");
  assert.match(r.detail, /未知 server/);
});

test("probe：401 报 auth，连不上报 unreachable", async () => {
  const auth = await probeAbilityEndpoint({ url: "http://x/mcp", fetchImpl: fakeFetch({ initStatus: 401 }) });
  assert.equal(auth.state, "auth");
  const down = await probeAbilityEndpoint({
    url: "http://x/mcp",
    fetchImpl: async () => {
      throw new Error("ECONNREFUSED");
    },
  });
  assert.equal(down.state, "unreachable");
});
