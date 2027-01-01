import test from "node:test";
import assert from "node:assert/strict";
import { abilityMcpDeclarations, abilityMcpRows } from "./acp-ability-mcp.mjs";

const gatewayProbe = { available: true, command: "/usr/bin/node", script: "/opt/facet/mcp-ability-gateway.mjs" };
const bridgeProbe = { available: true, command: "/usr/bin/node", script: "/opt/facet/http-mcp-stdio-bridge.mjs" };

function snapshot(abilities) {
  return { schema: "ability-mount/1", digest: "d".repeat(64), abilities };
}

function ledgers() {
  return snapshot([
    {
      id: "erp-ledger-core",
      version: "1.0.1",
      mcpServers: [
        {
          registryName: "fd-erp-ledger-mcp",
          endpoint: "https://mcp.finddatatech.cloud/fd-erp-ledger-mcp/mcp",
          allowTools: ["query_balance", "submit_proposal"],
        },
      ],
    },
  ]);
}

test("声明去重：同名 server 的 allowTools 取并集，端点收集进 endpoints", () => {
  const snap = snapshot([
    { id: "a", version: "1.0.0", mcpServers: [{ registryName: "srv", endpoint: "https://x/mcp", allowTools: ["t2"] }] },
    { id: "b", version: "1.0.0", mcpServers: [{ registryName: "srv", endpoint: "https://x/mcp", allowTools: ["t1", "t2"] }] },
  ]);
  const decls = abilityMcpDeclarations(snap);
  assert.equal(decls.length, 1);
  assert.deepEqual(decls[0].allowTools, ["t1", "t2"]);
  assert.deepEqual(decls[0].endpoints, ["https://x/mcp"]);
  assert.equal(decls[0].sources.length, 2);
});

test("allowTools 非空 → 经能力网关收窄成 stdio 行；http harness 的线上行不带 type", () => {
  const out = abilityMcpRows({ snapshot: ledgers(), gateway: gatewayProbe, harness: "claude" });
  assert.equal(out.mode, "http");
  assert.equal(out.rows.length, 1);
  const row = out.rows[0];
  assert.equal(row.name, "fd-erp-ledger-mcp");
  assert.equal(row.command, "/usr/bin/node");
  assert.equal(row.args[0], "/opt/facet/mcp-ability-gateway.mjs");
  assert.ok(row.args.includes("--allow"));
  assert.ok(row.args.includes("query_balance,submit_proposal"));
  assert.ok(row.args.includes("--http-url"));
  assert.ok(row.args.includes("https://mcp.finddatatech.cloud/fd-erp-ledger-mcp/mcp"));
  assert.equal(Object.hasOwn(row, "type"), false, "claude/acp/codex 的 stdio 行必须无 type");
  assert.deepEqual(out.skipped, []);
});

test("stdio harness（doubao）下网关行带 type:stdio，且不需要 http 桥", () => {
  const out = abilityMcpRows({ snapshot: ledgers(), gateway: gatewayProbe, harness: "doubao" });
  assert.equal(out.mode, "stdio");
  assert.equal(out.rows.length, 1);
  assert.equal(out.rows[0].type, "stdio");
  assert.equal(out.rows[0].name, "fd-erp-ledger-mcp");
});

test("网关不可用 → 宁可不挂，一行都不发，原因可查", () => {
  const out = abilityMcpRows({ snapshot: ledgers(), gateway: { available: false }, harness: "claude" });
  assert.equal(out.rows.length, 0);
  assert.deepEqual(out.skipped, [{ name: "fd-erp-ledger-mcp", reason: "ability-gateway-unavailable" }]);
});

test("没有 endpoint → 不猜端点，计 skipped no-endpoint", () => {
  const snap = snapshot([{ id: "a", version: "1.0.0", mcpServers: [{ registryName: "srv-x", allowTools: ["t1"] }] }]);
  const out = abilityMcpRows({ snapshot: snap, gateway: gatewayProbe, harness: "claude" });
  assert.equal(out.rows.length, 0);
  assert.deepEqual(out.skipped, [{ name: "srv-x", reason: "no-endpoint" }]);
  assert.equal(out.declared, 1);
});

test("operator 已有的同名 server → operator 优先，ability 声明让位", () => {
  const out = abilityMcpRows({
    snapshot: ledgers(),
    existingNames: ["fd-erp-ledger-mcp"],
    gateway: gatewayProbe,
    harness: "claude",
  });
  assert.equal(out.rows.length, 0);
  assert.deepEqual(out.skipped, [{ name: "fd-erp-ledger-mcp", reason: "operator-provided" }]);
});

test("同一 server 两个不同端点 → ambiguous-endpoint，不挑一个碰运气", () => {
  const snap = snapshot([
    { id: "a", version: "1.0.0", mcpServers: [{ registryName: "srv", endpoint: "https://a/mcp" }] },
    { id: "b", version: "1.0.0", mcpServers: [{ registryName: "srv", endpoint: "https://b/mcp" }] },
  ]);
  const out = abilityMcpRows({ snapshot: snap, gateway: gatewayProbe, harness: "claude" });
  assert.equal(out.rows.length, 0);
  assert.deepEqual(out.skipped, [{ name: "srv", reason: "ambiguous-endpoint" }]);
});

test("整面（无 allowTools）：http harness 直接发 http 行；doubao 无桥则 unavailable 全记 skipped", () => {
  const snap = snapshot([{ id: "a", version: "1.0.0", mcpServers: [{ registryName: "srv", endpoint: "https://a/mcp" }] }]);
  const http = abilityMcpRows({ snapshot: snap, gateway: gatewayProbe, harness: "claude" });
  assert.equal(http.mode, "http");
  assert.deepEqual(http.rows, [{ name: "srv", type: "http", url: "https://a/mcp", headers: [] }]);

  const noBridge = abilityMcpRows({ snapshot: snap, gateway: gatewayProbe, harness: "doubao" });
  assert.equal(noBridge.mode, "unavailable");
  assert.equal(noBridge.rows.length, 0);
  assert.deepEqual(noBridge.skipped, [{ name: "srv", reason: "transport-no-bridge-command" }]);

  const bridged = abilityMcpRows({ snapshot: snap, gateway: gatewayProbe, bridge: bridgeProbe, harness: "doubao" });
  assert.equal(bridged.mode, "stdio");
  assert.equal(bridged.rows.length, 1);
  assert.equal(bridged.rows[0].type, "stdio");
  assert.ok(bridged.rows[0].args.includes("https://a/mcp"));
});

test("空快照 / 没有 mcpServers：零行、零 skipped", () => {
  const out = abilityMcpRows({ snapshot: snapshot([{ id: "a", version: "1.0.0" }]), gateway: gatewayProbe, harness: "claude" });
  assert.equal(out.rows.length, 0);
  assert.deepEqual(out.skipped, []);
  assert.equal(out.mode, "none");
});

test("声明无端点 → 走市场目录 configTemplate.url 兜底（与 spawn 同一条路），并带调用键 Bearer", () => {
  const snap = snapshot([{ id: "macro-region-analysis", version: "1.0.0", mcpServers: [{ registryName: "fd-cn-report", allowTools: ["get_nbs_stat"] }] }]);
  const catalog = { "fd-cn-report": { configTemplate: { url: "https://mcp.finddatatech.cloud/fd-cn-report/mcp", headers: { Authorization: "Bearer <your_token>" } } } };
  const out = abilityMcpRows({ snapshot: snap, gateway: gatewayProbe, harness: "claude", catalog, key: "wgk-test" });
  assert.equal(out.rows.length, 1);
  const args = out.rows[0].args;
  assert.ok(args.includes("--http-url"));
  assert.ok(args.includes("https://mcp.finddatatech.cloud/fd-cn-report/mcp"));
  assert.ok(args.includes("--header"));
  assert.ok(args.includes("Authorization: Bearer wgk-test"));
  assert.equal(args.some((a) => a.includes("<your_token>")), false, "catalog 占位 Authorization 不能进线");
});

test("整面（无 allowTools）+ 调用键 → http 行带 Bearer 头", () => {
  const snap = snapshot([{ id: "a", version: "1.0.0", mcpServers: [{ registryName: "srv", endpoint: "https://a/mcp" }] }]);
  const out = abilityMcpRows({ snapshot: snap, gateway: gatewayProbe, harness: "claude", key: "wgk-1" });
  assert.deepEqual(out.rows, [{ name: "srv", type: "http", url: "https://a/mcp", headers: [{ name: "Authorization", value: "Bearer wgk-1" }] }]);
});
