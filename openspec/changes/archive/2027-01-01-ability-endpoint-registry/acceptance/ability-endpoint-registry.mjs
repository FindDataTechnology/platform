// Acceptance for ability-endpoint-registry：多机会话按注册表调用跑在别的机器上的 ability。
//
// 真机纵切见 docs/verification/ability-endpoint-registry.md（win-xinru3 卡 4/4 pass）。
// 本脚本用纯模块级输入把整条装配链钉住：
//   1. 注册表解析（来源优先级 / 坏注册表不猜端点）；
//   2. 平台义务行（注册表命中 → http 行，审计面不泄密）；
//   3. harness 车道名 → wire 行（doubao-acp 桥成 stdio、claude-acp 原样 http）；
//   4. Windows stdio 行的基础 env 白名单（win32 带、darwin 空、密钥不泄漏）。
import assert from "node:assert/strict";

const root = new URL("../../../../../", import.meta.url);
const { loadAbilityEndpoints, endpointHttpRow } = await import(new URL("facet/cli/ability-endpoints.mjs", root));
const { mcpRowsForHarness } = await import(new URL("facet/cli/acp-mcp-rows.mjs", root));
const { stdioBaseEnv } = await import(new URL("facet/cli/stdio-mcp-env.mjs", root));
const { buildPlatformObligationsPlan } = await import(new URL("facet/cli/work-mcp.mjs", root));

const TOKEN = "gw-secret-token-abc";
const REG_INLINE = JSON.stringify({
  schema: "ability-endpoints/1",
  endpoints: {
    "fd-memory": { url: "http://100.64.0.2:7392/mcp/fd-memory", headers: { Authorization: `Bearer ${TOKEN}` } },
    library: { url: "http://100.64.0.2:7392/mcp/library", headers: { Authorization: `Bearer ${TOKEN}` } },
  },
});

// ── 1. 注册表来源优先级与坏输入 ───────────────────────────────────────────────
{
  const inlineWins = loadAbilityEndpoints({
    env: { FACET_ABILITY_ENDPOINTS: REG_INLINE, FACET_ABILITY_ENDPOINTS_FILE: "/nope/none.json" },
    exists: () => true,
    readFileSync: () => { throw new Error("should not read file when inline set"); },
  });
  assert.equal(inlineWins.ok, true);
  assert.equal(inlineWins.source, "env");
  assert.deepEqual(Object.keys(inlineWins.endpoints).sort(), ["fd-memory", "library"]);
  assert.deepEqual(inlineWins.endpoints["fd-memory"].headers, [{ name: "Authorization", value: `Bearer ${TOKEN}` }]);

  const bad = loadAbilityEndpoints({ env: { FACET_ABILITY_ENDPOINTS: "{not json" } });
  assert.equal(bad.ok, false);
  assert.equal(bad.error, "invalid-json");
  assert.deepEqual(bad.endpoints, {}, "坏注册表不猜任何端点");

  const none = loadAbilityEndpoints({ env: {}, home: "/nonexistent-home-dir", exists: () => false });
  assert.equal(none.ok, true);
  assert.equal(none.source, "none");
  assert.deepEqual(none.endpoints, {});
}

// ── 2. 平台义务行：注册表命中且摘要无密 ───────────────────────────────────────
{
  const plan = buildPlatformObligationsPlan({
    harness: "doubao-acp",
    env: { FACET_ABILITY_ENDPOINTS: REG_INLINE },
    cwd: "/tmp",
    home: "/tmp",
  });
  assert.equal(plan.mode, "stdio");
  assert.deepEqual(plan.rows.map((r) => r.name), ["fd-memory", "library"]);
  assert.ok(plan.rows.every((r) => r.type === "stdio" && r.args.some((a) => a.includes("Authorization: Bearer"))));
  // 运行行本身的 args 必须带 Authorization 头（桥按 argv 取头）；但审计摘要
  // （obligations：endpointRegistry / wired / skipped）不得含令牌。
  assert.equal(JSON.stringify(plan.obligations).includes(TOKEN), false, "审计面摘要不得含令牌");
  assert.equal(plan.obligations.endpointRegistry.source, "env");
  assert.deepEqual(plan.obligations.wired, ["fd-memory", "library"]);
}

// ── 3. harness 车道名 → wire 行 ───────────────────────────────────────────────
{
  const httpRow = endpointHttpRow("fd-memory", {
    url: "http://100.64.0.2:7392/mcp/fd-memory",
    headers: [{ name: "Authorization", value: `Bearer ${TOKEN}` }],
  });
  const doubao = mcpRowsForHarness({
    harness: "doubao-acp",
    rows: [httpRow],
    bridge: { available: true, command: "/opt/homebrew/bin/node", script: "/repo/facet/cli/http-mcp-stdio-bridge.mjs" },
    declared: 1,
  });
  assert.equal(doubao.mode, "stdio");
  assert.equal(doubao.rows[0].type, "stdio");
  assert.deepEqual(doubao.rows[0].args.slice(0, 3), [
    "/repo/facet/cli/http-mcp-stdio-bridge.mjs", "--url", "http://100.64.0.2:7392/mcp/fd-memory",
  ]);
  const claude = mcpRowsForHarness({ harness: "claude-acp", rows: [httpRow], declared: 1 });
  assert.equal(claude.mode, "http");
  assert.deepEqual(claude.rows, [httpRow]);
}

// ── 4. Windows stdio 行基础 env ───────────────────────────────────────────────
{
  const winPlan = buildPlatformObligationsPlan({
    harness: "doubao-acp",
    platform: "win32",
    env: {
      FACET_ABILITY_ENDPOINTS: REG_INLINE,
      SystemRoot: "C:\\Windows",
      PATH: "C:\\facet\\node;C:\\Windows\\System32",
      YONGYI_TOKEN_CLAUDE_CODE: "must-not-leak",
    },
    cwd: "C:\\facet\\ws",
    home: "C:\\Users\\Administrator",
  });
  for (const row of winPlan.rows) {
    assert.equal(row.env.find((e) => e.name === "SystemRoot")?.value, "C:\\Windows");
    assert.ok(row.env.some((e) => e.name === "PATH"));
    assert.equal(JSON.stringify(row.env).includes("must-not-leak"), false);
  }
  const macBase = stdioBaseEnv({ env: { SystemRoot: "C:\\Windows", PATH: "x" }, platform: "darwin" });
  assert.deepEqual(macBase, [], "非 Windows 保持 env: []");
}

console.log("ability-endpoint-registry: 4/4 scenarios PASS");
