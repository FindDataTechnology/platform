// openspec: add-acp-obligation-mcp — 平台义务 MCP（永忆 fd-memory + 知库
// library）的 ACP 行组装。纯单测：无网络、无进程、existsSync 注入。
// Run: node --test facet/cli/acp-obligations.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";

import {
  DEFAULT_MEMORY_MCP_URL,
  LIBRARY_OBLIGATION_NAME,
  MEMORY_OBLIGATION_NAME,
  OBLIGATIONS_GATE_ENV,
  memoryTokenForEnv,
  memoryUrlForEnv,
  obligationSummary,
  platformMcpObligationRows,
  resolveLibraryMcpScript,
} from "./acp-obligations.mjs";
import { ABILITY_ENDPOINTS_ENV } from "./ability-endpoints.mjs";

const SCRIPT = "/repo/server/library-mcp.js";
const existsScript = (p) => p === SCRIPT;

test("no role token: obligations stay empty (byte-equivalent to pre-change chat)", () => {
  const out = platformMcpObligationRows({ harness: "doubao", env: {}, cwd: "/tmp", exists: existsScript });
  assert.deepEqual(out.httpRows, []);
  assert.deepEqual(out.stdioRows, []);
  assert.deepEqual(out.wired, []);
  assert.deepEqual(out.skipped, [{ name: "obligations", reason: "no-role-token" }]);
});

test("explicit gate FACET_MCP_OBLIGATIONS=0: nothing is emitted even with a token", () => {
  const env = { YONGYI_TOKEN_CLAUDE_CODE: "tok-r", [OBLIGATIONS_GATE_ENV]: "0" };
  const out = platformMcpObligationRows({ harness: "doubao", env, cwd: "/tmp", exists: existsScript });
  assert.deepEqual(out.httpRows, []);
  assert.deepEqual(out.stdioRows, []);
  assert.equal(out.wired.length, 0);
  assert.deepEqual(out.skipped, [{ name: "obligations", reason: "disabled-by-env" }]);
});

test("role token (tide shared env): fd-memory http row carries the literal Bearer + default local URL", () => {
  const env = { YONGYI_TOKEN_CLAUDE_CODE: "tok-role-1" };
  const out = platformMcpObligationRows({ harness: "doubao", env, cwd: "/tmp", exists: existsScript });
  assert.equal(out.httpRows.length, 1);
  assert.deepEqual(out.httpRows[0], {
    type: "http",
    name: MEMORY_OBLIGATION_NAME,
    url: DEFAULT_MEMORY_MCP_URL,
    headers: [{ name: "Authorization", value: "Bearer tok-role-1" }],
  });
  assert.ok(out.wired.includes("fd-memory"));
});

test("token lookup order: harness-specific first, then FACET_MEMORY_TOKEN, tide shared, generic", () => {
  assert.equal(memoryTokenForEnv({ YONGYI_TOKEN_CODEX: "a", FACET_MEMORY_TOKEN: "b", YONGYI_TOKEN_CLAUDE_CODE: "c" }, "codex"), "a");
  assert.equal(memoryTokenForEnv({ FACET_MEMORY_TOKEN: "b", YONGYI_TOKEN_CLAUDE_CODE: "c" }, "codex"), "b");
  assert.equal(memoryTokenForEnv({ YONGYI_TOKEN_CLAUDE_CODE: "c" }, "codex"), "c", "tide injects the shared name for every harness");
  assert.equal(memoryTokenForEnv({ YONGYI_TOKEN: "d" }, "doubao"), "d");
  assert.equal(memoryTokenForEnv({ YONGYI_TOKEN_CLAUDE_CODE: "  " }, "doubao"), "", "blank is not a token");
});

test("memory URL: FACET_MEMORY_MCP_URL / YONGYI_URL override, /mcp suffix normalized, trailing slash ok", () => {
  assert.equal(memoryUrlForEnv({}), DEFAULT_MEMORY_MCP_URL);
  assert.equal(memoryUrlForEnv({ FACET_MEMORY_MCP_URL: "http://127.0.0.1:49375/" }), "http://127.0.0.1:49375/mcp");
  assert.equal(memoryUrlForEnv({ FACET_MEMORY_MCP_URL: "https://yongyi.example/mcp/" }), "https://yongyi.example/mcp");
  assert.equal(memoryUrlForEnv({ YONGYI_URL: "http://127.0.0.1:50001" }), "http://127.0.0.1:50001/mcp");
  assert.equal(memoryUrlForEnv({ YONGYI_URL: "http://x", FACET_MEMORY_MCP_URL: "http://y/mcp" }), "http://y/mcp", "explicit facet env wins");
});

test("library row: native stdio with absolute node + script path, PLATFORM_DATA_DIR/PG/LIBRARY_* passed through", () => {
  const env = {
    YONGYI_TOKEN_CLAUDE_CODE: "tok-role-1",
    FACET_LIBRARY_MCP_SCRIPT: SCRIPT,
    PLATFORM_DATA_DIR: "/Users/u/.facet/data", // absolute-ok: fixture literal, never resolved
    PLATFORM_PG_URI: "postgresql://platform@127.0.0.1:5432/platform",
    LIBRARY_PROJECT_ID: "proj-1",
    LIBRARY_COLLECTIONS: "c1,c2",
    LIBRARY_BOUND: " ",
    UNRELATED: "must-not-leak",
  };
  const out = platformMcpObligationRows({ harness: "claude", env, cwd: "/tmp", cliDir: "/x/facet/cli", nodePath: "/opt/homebrew/bin/node", exists: existsScript });
  assert.equal(out.stdioRows.length, 1);
  assert.deepEqual(out.stdioRows[0], {
    type: "stdio",
    name: LIBRARY_OBLIGATION_NAME,
    command: "/opt/homebrew/bin/node",
    args: [SCRIPT],
    env: [
      { name: "PLATFORM_DATA_DIR", value: "/Users/u/.facet/data" }, // absolute-ok: fixture literal, never resolved
      { name: "PLATFORM_PG_URI", value: "postgresql://platform@127.0.0.1:5432/platform" },
      { name: "LIBRARY_PROJECT_ID", value: "proj-1" },
      { name: "LIBRARY_COLLECTIONS", value: "c1,c2" },
    ],
  });
  assert.ok(out.wired.includes("library"));
  assert.equal(JSON.stringify(out).includes("must-not-leak"), false, "env whitelist only");
});

test("library script resolution: explicit env > platform root > cli-relative repo > cwd/server", () => {
  const explicit = "/opt/explicit/library-mcp.js";
  assert.equal(
    resolveLibraryMcpScript({ env: { FACET_LIBRARY_MCP_SCRIPT: explicit }, cwd: "/tmp", cliDir: "/x", exists: (p) => p === explicit }),
    explicit,
  );
  assert.equal(
    resolveLibraryMcpScript({ env: { FACET_PLATFORM_ROOT: "/plat" }, cwd: "/tmp", cliDir: "/x", exists: (p) => p === path.join("/plat", "server", "library-mcp.js") }),
    path.join("/plat", "server", "library-mcp.js"),
  );
  assert.equal(
    resolveLibraryMcpScript({ env: {}, cwd: "/tmp", cliDir: "/repo/facet/cli", exists: (p) => p === "/repo/server/library-mcp.js" }),
    "/repo/server/library-mcp.js",
    "source-run facet.js resolves the repo it lives in",
  );
  assert.equal(
    resolveLibraryMcpScript({ env: {}, cwd: "/work", cliDir: "/opt/pkg/dist", exists: (p) => p === "/work/server/library-mcp.js" }),
    "/work/server/library-mcp.js",
    "bundled CLI falls back to cwd/server",
  );
  // 全局安装的 dist 形态：CLI 模块在 <repo>/facet/cli/dist/facet.js，上三级是仓库根（实测 2026-12-21 漏过这份候选 → 知库未挂载）
  assert.equal(
    resolveLibraryMcpScript({ env: {}, cwd: "/work", cliDir: "/repo/facet/cli/dist", exists: (p) => p === "/repo/server/library-mcp.js" }),
    "/repo/server/library-mcp.js",
    "bundled CLI in facet/cli/dist resolves the repo it lives in",
  );
  assert.equal(resolveLibraryMcpScript({ env: {}, cwd: "/nowhere", cliDir: "/nowhere/dist", exists: () => false }), null);
});

test("library script missing: fd-memory still rides, library is skipped with its reason (never guessed)", () => {
  const out = platformMcpObligationRows({ harness: "codex", env: { YONGYI_TOKEN_CLAUDE_CODE: "tok" }, cwd: "/tmp", exists: () => false });
  assert.equal(out.httpRows.length, 1);
  assert.equal(out.stdioRows.length, 0);
  assert.deepEqual(out.wired, ["fd-memory"]);
  assert.deepEqual(out.skipped, [{ name: "library", reason: "library-script-not-found" }]);
  assert.match(obligationSummary(out), /知库未挂载（library-script-not-found）/);
});

test("summary is honest about wired vs skipped (never claims a row that was not emitted)", () => {
  assert.equal(obligationSummary({ wired: ["fd-memory", "library"], skipped: [] }), "已挂载 fd-memory、library");
  assert.equal(
    obligationSummary({ wired: [], skipped: [{ name: "obligations", reason: "cdp-bridge-no-mcp" }] }),
    "未挂载（CDP 桥不承载 ACP mcpServers）",
  );
  assert.equal(obligationSummary({ wired: [], skipped: [{ name: "obligations", reason: "no-role-token" }] }), "");
});

// ── 能力端点注册表（openspec: ability-endpoint-registry）──────────────────────
// 节点没有本机 yongyi 凭据、没有 server/ 树，只放一份注册表 → 两条义务都按注册表
// 的 http 端点出行（多机：能力跑在别的机器上）。
const REG_ENV = {
  [ABILITY_ENDPOINTS_ENV]: JSON.stringify({
    schema: "ability-endpoints/1",
    endpoints: {
      "fd-memory": { url: "http://203.0.113.10:7392/mcp/fd-memory", headers: { Authorization: "Bearer gw-token" } },
      library: { url: "http://203.0.113.10:7392/mcp/library", headers: { Authorization: "Bearer gw-token" } },
    },
  }),
};

test("registry only (no local token, no server/ tree): both obligations ride as registry http rows", () => {
  const out = platformMcpObligationRows({ harness: "doubao", env: REG_ENV, cwd: "/tmp", exists: () => false });
  assert.deepEqual(out.wired, ["fd-memory", "library"]);
  assert.deepEqual(out.httpRows, [
    {
      type: "http",
      name: "fd-memory",
      url: "http://203.0.113.10:7392/mcp/fd-memory",
      headers: [{ name: "Authorization", value: "Bearer gw-token" }],
    },
    {
      type: "http",
      name: "library",
      url: "http://203.0.113.10:7392/mcp/library",
      headers: [{ name: "Authorization", value: "Bearer gw-token" }],
    },
  ]);
  assert.deepEqual(out.stdioRows, [], "registry library is http, not a local stdio spawn");
  assert.deepEqual(out.skipped, []);
  assert.equal(out.endpointRegistry.ok, true);
  assert.equal(out.endpointRegistry.source, "env");
  assert.deepEqual(out.endpointRegistry.names, ["fd-memory", "library"]);
  assert.equal(obligationSummary(out), "已挂载 fd-memory、library");
});

test("registry endpoint wins over local creds for that name; names absent from registry keep the old local path", () => {
  const env = { ...REG_ENV, YONGYI_TOKEN_CLAUDE_CODE: "tok-local", FACET_LIBRARY_MCP_SCRIPT: SCRIPT };
  const out = platformMcpObligationRows({ harness: "doubao", env, cwd: "/tmp", exists: existsScript });
  assert.equal(out.httpRows.length, 2);
  assert.equal(out.httpRows[0].url, "http://203.0.113.10:7392/mcp/fd-memory");
  assert.equal(out.httpRows[1].name, "library");
  assert.equal(out.httpRows[1].url, "http://203.0.113.10:7392/mcp/library");
  assert.deepEqual(out.stdioRows, []);
  assert.deepEqual(out.wired, ["fd-memory", "library"]);
});

test("registry with only fd-memory: library still comes from the local stdio path when a token exists", () => {
  const env = {
    [ABILITY_ENDPOINTS_ENV]: JSON.stringify({ endpoints: { "fd-memory": { url: "http://203.0.113.10:7392/mcp/fd-memory", token: "gw" } } }),
    YONGYI_TOKEN_CLAUDE_CODE: "tok-local",
    FACET_LIBRARY_MCP_SCRIPT: SCRIPT,
  };
  const out = platformMcpObligationRows({ harness: "claude", env, cwd: "/tmp", exists: existsScript });
  assert.equal(out.httpRows.length, 1);
  assert.equal(out.httpRows[0].url, "http://203.0.113.10:7392/mcp/fd-memory");
  assert.deepEqual(out.httpRows[0].headers, [{ name: "Authorization", value: "Bearer gw" }]);
  assert.equal(out.stdioRows.length, 1);
  assert.equal(out.stdioRows[0].name, "library");
  assert.deepEqual(out.wired, ["fd-memory", "library"]);
});

test("registry with only library and no token: library rides, fd-memory is skipped no-role-token (never invents a memory URL)", () => {
  const env = { [ABILITY_ENDPOINTS_ENV]: JSON.stringify({ endpoints: { library: { url: "http://203.0.113.10:7392/mcp/library" } } }) };
  const out = platformMcpObligationRows({ harness: "doubao", env, cwd: "/tmp", exists: () => false });
  assert.deepEqual(out.wired, ["library"]);
  assert.equal(out.httpRows.length, 1);
  assert.equal(out.httpRows[0].name, "library");
  assert.deepEqual(out.skipped, [{ name: "fd-memory", reason: "no-role-token" }]);
});

test("broken registry does not break the session: legacy rows ride, the failure is recorded truthfully", () => {
  const env = { [ABILITY_ENDPOINTS_ENV]: "{bad json", YONGYI_TOKEN_CLAUDE_CODE: "tok-local", FACET_LIBRARY_MCP_SCRIPT: SCRIPT };
  const out = platformMcpObligationRows({ harness: "doubao", env, cwd: "/tmp", exists: existsScript });
  assert.deepEqual(out.wired, ["fd-memory", "library"]);
  assert.equal(out.httpRows[0].url, DEFAULT_MEMORY_MCP_URL);
  assert.equal(out.stdioRows.length, 1);
  assert.deepEqual(out.skipped, [{ name: "endpoint-registry", reason: "invalid-json" }]);
  assert.equal(out.endpointRegistry.ok, false);
  assert.equal(out.endpointRegistry.error, "invalid-json");
});

test("gate env / user-disabled still win over the registry (byte-equivalent off switch)", () => {
  const gated = platformMcpObligationRows({ harness: "doubao", env: { ...REG_ENV, [OBLIGATIONS_GATE_ENV]: "0" }, cwd: "/tmp", exists: () => false });
  assert.deepEqual(gated.wired, []);
  assert.deepEqual(gated.httpRows, []);
  assert.deepEqual(gated.skipped, [{ name: "obligations", reason: "disabled-by-env" }]);
  const declined = platformMcpObligationRows({ harness: "doubao", env: REG_ENV, cwd: "/tmp", exists: () => false, enabled: false });
  assert.deepEqual(declined.wired, []);
  assert.deepEqual(declined.skipped, [{ name: "obligations", reason: "user-disabled" }]);
});