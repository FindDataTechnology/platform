// tide-acp-pack-context: the pack→ACP spawn injection (pure parts).
// Run: node --test facet/cli/acp-pack-context.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { acpPackMcpServers, acpMcpStartFailureHint, packMcpPlan } from "./facet.js";

const CLI = path.join(import.meta.dirname, "facet.js");

// Two resolved refs, the shape a pack manifest carries after the registry gave
// endpoints. The stdio e2e asserts its rows against `acpPackMcpServers` on THIS
// same list — same assembly, no second resolver in the test either.
const _REFS = [
  { registryName: "legal", resolvedEndpoint: "https://mcp.example/legal" },
  { registryName: "data", resolvedEndpoint: "https://mcp.example/data" },
];

// A fake ACP agent that records the EXACT session/new + session/prompt params
// (the wire bytes facet chat sends), then answers the turn with "OK".
function writeFakeAcp(home, { captureNew, capturePrompt, failNew = null }) {
  const fake = path.join(home, "fake-acp.js");
  fs.writeFileSync(fake, `#!${process.execPath}
const { createInterface } = require("node:readline");
const fs = require("node:fs");
const CAP_NEW = ${JSON.stringify(captureNew)};
const CAP_PROMPT = ${JSON.stringify(capturePrompt)};
const FAIL_NEW = ${JSON.stringify(failNew)};
const send = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === "initialize") return send(msg.id, { protocolVersion: 1, agentCapabilities: { loadSession: false } });
  if (msg.method === "session/new") {
    fs.writeFileSync(CAP_NEW, JSON.stringify(msg.params || {}));
    if (FAIL_NEW) return process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: FAIL_NEW }) + "\\n");
    return send(msg.id, { sessionId: "fake-acp-session" });
  }
  if (msg.method === "session/prompt") {
    fs.writeFileSync(CAP_PROMPT, JSON.stringify(msg.params || {}));
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "fake-acp-session", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "OK" } } } }) + "\\n");
    return send(msg.id, { stopReason: "end_turn" });
  }
  if (msg.id !== undefined) send(msg.id, {});
});
`, { mode: 0o755 });
  return fake;
}

// doubao is stdio-only over ACP. The catalog (`lib/harness-catalog.json`,
// names:["doubao"], adapter:"acp") is what makes it selectable — so installing a
// fake `doubao` on PATH for this sandbox reaches the real resolution path,
// instead of the test reaching into chatRun internals.
function _writeFakeDoubaoBin(home) {
  const binDir = path.join(home, "bin");
  fs.mkdirSync(binDir, { recursive: true });
  const fake = writeFakeAcp(home, {
    captureNew: path.join(home, "captured-new.json"),
    capturePrompt: path.join(home, "captured-prompt.json"),
  });
  const shim = path.join(binDir, "doubao");
  fs.copyFileSync(fake, shim);
  fs.chmodSync(shim, 0o755);
  return binDir;
}

function _sandboxEnv(home, extra = {}) {
  const env = {
    ...process.env,
    HOME: home,
    FACET_HOME: home,
    PATH: `${path.join(home, "bin")}:${process.env.PATH ?? ""}`,
    NO_PROXY: "127.0.0.1,localhost",
    no_proxy: "127.0.0.1,localhost",
  };
  for (const k of ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY", "FACET_ACP_BIN"]) delete env[k];
  // 平台义务 MCP（add-acp-obligation-mcp）以岗位令牌为门：测试沙盒必须剥掉
  // 宿主进程的令牌（tide worker 会给测试子进程注入 YONGYI_TOKEN_CLAUDE_CODE），
  // 否则「恰好 1 条行」的既有断言在 tide 里跑就会看到额外义务行。
  // extra 最后合并：调用方显式给的值（fake bin / 岗位令牌）必须生效。
  for (const k of Object.keys(env)) {
    if (k.startsWith("YONGYI_TOKEN_") || k === "FACET_MEMORY_TOKEN" || k === "YONGYI_TOKEN" || k === "FACET_MEMORY_MCP_URL" || k === "YONGYI_URL" || k === "FACET_LIBRARY_MCP_SCRIPT" || k === "FACET_MCP_OBLIGATIONS") delete env[k];
  }
  return { ...env, ...extra };
}

function _runChat(args, env) {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [CLI, "chat", ...args], { env, timeout: 60_000 },
      (err, stdout, stderr) => resolve({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, stdout, stderr }));
    child.stdin?.end();
  });
}

// Write a pack whose MCP declarations are exactly `mcpServers`.
function _writePack(home, mcpServers) {
  const packDir = path.join(home, "pack");
  fs.mkdirSync(packDir, { recursive: true });
  fs.writeFileSync(path.join(packDir, "manifest.json"), JSON.stringify({
    id: "ctx-pack", name: "上下文包", version: "1.0.0",
    agents: [{ id: "solo", name: "单岗", persona: "你是上下文测试岗，只回一句话。" }],
    skills: [],
    mcpServers,
  }, null, 2));
  return packDir;
}

// The wire's session/prompt prompt is an array of content blocks.
function _promptTextOf(params) {
  return (Array.isArray(params?.prompt) ? params.prompt : []).map((p) => p?.text ?? "").join("");
}

test("acpPackMcpServers builds the SDK http wire shape with the bearer token", () => {
  const rows = acpPackMcpServers(
    [
      { registryName: "legal", resolvedEndpoint: "https://mcp.example/legal" },
      { registryName: "data", resolvedEndpoint: "https://mcp.example/data" },
    ],
    "wgk-abc123",
  );
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], {
    type: "http",
    name: "legal",
    url: "https://mcp.example/legal",
    headers: [{ name: "Authorization", value: "Bearer wgk-abc123" }],
  });
});

test("acpPackMcpServers with no key still builds rows (agent sees server, 401s honestly)", () => {
  const [row] = acpPackMcpServers([{ registryName: "legal", resolvedEndpoint: "https://mcp.example/legal" }], null);
  assert.equal(row.type, "http");
  assert.deepEqual(row.headers, [], "no token = empty headers, not a dropped server");
});

test("acpPackMcpServers drops refs the server gave no endpoint for (never guesses a URL)", () => {
  const rows = acpPackMcpServers(
    [
      { registryName: "resolved", resolvedEndpoint: "https://mcp.example/x" },
      { registryName: "unresolved" }, // no resolvedEndpoint — cannot connect
      { registryName: "builtin", resolvedEndpoint: "x", resolvedKind: "builtin-local" },
    ],
    "k",
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, "resolved");
});

test("acpPackMcpServers tolerates empty / non-array input", () => {
  assert.deepEqual(acpPackMcpServers([], "k"), []);
  assert.deepEqual(acpPackMcpServers(null, "k"), []);
  assert.deepEqual(acpPackMcpServers(undefined), []);
});

test("the bearer token never leaks into any non-header field", () => {
  const token = "wgk-SECRET-should-only-be-in-header";
  const [row] = acpPackMcpServers([{ registryName: "x", resolvedEndpoint: "https://e/x" }], token);
  const { headers, ...rest } = row;
  assert.equal(JSON.stringify(rest).includes(token), false, "token only in headers");
  assert.equal(headers[0].value.includes(token), true);
});

// ── e2e: chat --harness acp --pack carries mcpServers + systemPrompt ────────
// A fake ACP agent records the exact session/new params facet chat sends, so
// this asserts the WIRE (not an internal object): the pack's MCP ref arrives as
// an http mcpServers row, and the persona rides _meta.systemPrompt.append.
test("chat --harness acp --pack injects mcpServers + systemPrompt into session/new", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "facet-packctx-"));
  const env = { ...process.env, HOME: home, FACET_HOME: home, NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost" };
  for (const k of ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY", "FACET_ACP_BIN"]) delete env[k];
  for (const k of Object.keys(env)) {
    if (k.startsWith("YONGYI_TOKEN_") || k === "FACET_MEMORY_TOKEN" || k === "YONGYI_TOKEN" || k === "FACET_MEMORY_MCP_URL" || k === "YONGYI_URL" || k === "FACET_LIBRARY_MCP_SCRIPT" || k === "FACET_MCP_OBLIGATIONS") delete env[k];
  }
  const capture = path.join(home, "captured.json");
  const fake = path.join(home, "fake-acp.js");
  fs.writeFileSync(fake, `#!${process.execPath}
const { createInterface } = require("node:readline");
const fs = require("node:fs");
const CAP = ${JSON.stringify(capture)};
const send = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === "initialize") return send(msg.id, { protocolVersion: 1, agentCapabilities: { loadSession: false } });
  if (msg.method === "session/new") { fs.writeFileSync(CAP, JSON.stringify(msg.params || {})); return send(msg.id, { sessionId: "fake-acp-session" }); }
  if (msg.method === "session/prompt") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "fake-acp-session", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "OK" } } } }) + "\\n");
    return send(msg.id, { stopReason: "end_turn" });
  }
  if (msg.id !== undefined) send(msg.id, {});
});
`, { mode: 0o755 });
  // A local pack: one agent with a persona, one MCP ref with a resolved endpoint.
  const packDir = path.join(home, "pack");
  fs.mkdirSync(packDir, { recursive: true });
  fs.writeFileSync(path.join(packDir, "manifest.json"), JSON.stringify({
    id: "ctx-pack", name: "上下文包", version: "1.0.0",
    agents: [{ id: "solo", name: "单岗", persona: "你是上下文测试岗，只回一句话。" }],
    skills: [],
    mcpServers: [{ registryName: "legal", resolvedEndpoint: "https://mcp.example/legal" }],
  }, null, 2));
  // The wgk- key that authorizes the MCP connection, plus a provider file so
  // chat can build an ACP credential (the fake agent ignores it).
  fs.mkdirSync(path.join(home, ".facet"), { recursive: true });
  fs.writeFileSync(path.join(home, ".facet", "credentials.json"), JSON.stringify({ key: "wgk-testkey" }), { mode: 0o600 });
  fs.writeFileSync(path.join(home, ".facet", "provider.json"),
    JSON.stringify({ baseUrl: "http://127.0.0.1:1", apiKey: "sk-test", model: "test-model" }), { mode: 0o600 });
  try {
    const r = await new Promise((resolve) => {
      const child = execFile(process.execPath, [CLI, "chat", "--harness", "acp", "--pack", packDir, "--prompt", "hi"],
        { env: { ...env, FACET_ACP_BIN: fake }, timeout: 60_000 },
        (err, stdout, stderr) => resolve({ code: err ? 1 : 0, stdout, stderr }));
      child.stdin?.end();
    });
    assert.equal(r.code, 0, r.stderr || r.stdout);
    const params = JSON.parse(fs.readFileSync(capture, "utf8"));
    assert.ok(Array.isArray(params.mcpServers) && params.mcpServers.length === 2, JSON.stringify(params.mcpServers));
    assert.deepEqual(params.mcpServers[0], {
      type: "http", name: "legal", url: "https://mcp.example/legal",
      headers: [{ name: "Authorization", value: "Bearer wgk-testkey" }],
    });
    assert.equal(params.mcpServers[1].name, "facet-core");
    assert.equal("type" in params.mcpServers[1], false, "ACP v1 stdio row omits type (claude/acp adapter shape)");
    assert.equal(params.mcpServers[1].command, process.execPath);
    assert.deepEqual(params.mcpServers[1].env.map((e) => e.name), ["FACET_CORE_ENV_FILE"]);
    assert.match(params._meta?.systemPrompt?.append ?? "", /上下文测试岗/, "persona rode _meta.systemPrompt.append");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// ── add-acp-obligation-mcp e2e: 平台义务 MCP 真的进 session/new ───────────
test("chat --harness acp --pack: role-token session carries fd-memory + library obligation rows on session/new", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "facet-oblig-"));
  const capture = path.join(home, "captured.json");
  const fake = writeFakeAcp(home, { captureNew: capture, capturePrompt: path.join(home, "captured-prompt.json") });
  const libraryScript = path.join(home, "library-mcp.js");
  fs.writeFileSync(libraryScript, "// dummy; this test only asserts the wire row\n");
  const packDir = _writePack(home, [{ registryName: "legal", resolvedEndpoint: "https://mcp.example/legal" }]);
  fs.mkdirSync(path.join(home, ".facet"), { recursive: true });
  fs.writeFileSync(path.join(home, ".facet", "credentials.json"), JSON.stringify({ key: "wgk-testkey" }), { mode: 0o600 });
  fs.writeFileSync(path.join(home, ".facet", "provider.json"),
    JSON.stringify({ baseUrl: "http://127.0.0.1:1", apiKey: "sk-test", model: "test-model" }), { mode: 0o600 });
  const env = _sandboxEnv(home, {
    FACET_ACP_BIN: fake,
    YONGYI_TOKEN_CLAUDE_CODE: "tok-tide-role",
    FACET_LIBRARY_MCP_SCRIPT: libraryScript,
    PLATFORM_DATA_DIR: path.join(home, "platform-data"),
    LIBRARY_PROJECT_ID: "proj-tide",
  });
  try {
    const r = await _runChat(["--harness", "acp", "--pack", packDir, "--prompt", "hi"], env);
    assert.equal(r.code, 0, r.stderr || r.stdout);
    const params = JSON.parse(fs.readFileSync(capture, "utf8"));
    assert.equal(params.mcpServers.length, 4, JSON.stringify(params.mcpServers));
    assert.equal(params.mcpServers[3].name, "facet-core");
    assert.equal("type" in params.mcpServers[3], false, "ACP v1 stdio row omits type");
    assert.deepEqual(params.mcpServers[3].env.map((e) => e.name), ["FACET_CORE_ENV_FILE"]);
    assert.deepEqual(params.mcpServers[0], {
      type: "http", name: "legal", url: "https://mcp.example/legal",
      headers: [{ name: "Authorization", value: "Bearer wgk-testkey" }],
    });
    assert.deepEqual(params.mcpServers[1], {
      type: "http", name: "fd-memory", url: "http://127.0.0.1:49375/mcp",
      headers: [{ name: "Authorization", value: "Bearer tok-tide-role" }],
    });
    assert.equal("type" in params.mcpServers[2], false, "ACP v1 native stdio row omits type");
    assert.equal(params.mcpServers[2].name, "library");
    assert.equal(params.mcpServers[2].command, process.execPath);
    assert.deepEqual(params.mcpServers[2].args, [libraryScript]);
    const envNames = params.mcpServers[2].env.map((e) => e.name).sort();
    assert.deepEqual(envNames, ["LIBRARY_PROJECT_ID", "PLATFORM_DATA_DIR"], "whitelist only");
    const prompt = params._meta?.systemPrompt?.append ?? "";
    assert.match(prompt, /平台固有 MCP/, "prompt tells the agent the obligation tools exist");
    assert.match(prompt, /fd-memory/);
    assert.match(prompt, /library/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("packMcpPlan: a pack-declared name that collides with an obligation row yields ONE row (obligation wins, unresolved stays 0)", () => {
  const plan = packMcpPlan({
    harness: "codex",
    mcpServers: [
      { registryName: "fd-memory", resolvedEndpoint: "https://mcp.example/fd-memory" },
      { registryName: "blueprint-author", resolvedEndpoint: "https://mcp.example/bp" },
    ],
    key: "wgk-key",
    bridge: { available: false, command: null },
    obligations: {
      httpRows: [{ type: "http", name: "fd-memory", url: "http://127.0.0.1:49375/mcp", headers: [{ name: "Authorization", value: "Bearer role-tok" }] }],
      stdioRows: [{ type: "stdio", name: "library", command: "/usr/bin/node", args: ["/repo/server/library-mcp.js"], env: [] }],
      wired: ["fd-memory", "library"],
      skipped: [],
    },
  });
  assert.equal(plan.mode, "http");
  assert.deepEqual(plan.rows.map((r) => r.name), ["blueprint-author", "fd-memory", "library", "facet-core"]);
  const autoCore = plan.rows.find((r) => r.name === "facet-core");
  assert.equal("type" in autoCore, false, "codex ACP v1 stdio row omits type");
  assert.deepEqual(autoCore.env.map((e) => e.name), ["FACET_CORE_ENV_FILE"], "auto core row carries only the env-file pointer");
  const mem = plan.rows.filter((r) => r.name === "fd-memory");
  assert.equal(mem.length, 1, "harness keys MCP servers by name — duplicate fd-memory rows lose tools");
  assert.match(mem[0].headers[0].value, /^Bearer role-tok$/);
  assert.equal(plan.unresolved, 0);
  assert.equal(plan.declared, 2);
});

test("packMcpPlan: every known ACP harness (doubao/claude/codex/acp) gets one local facet-core row carrying only the env-file pointer", () => {
  const emptyObligations = {
    httpRows: [],
    stdioRows: [],
    wired: [],
    skipped: [],
  };
  const env = { FACET_WORK_SPACE: "tide", FACET_WORK_STORE_URL: "postgres://core@127.0.0.1:5432/facet" };
  const expectedRow = (cliPath = "/opt/facet/dist/facet.js", nodePath = "/opt/homebrew/bin/node", includeType = true) => ({
    ...(includeType ? { type: "stdio" } : {}),
    name: "facet-core",
    command: nodePath,
    args: [cliPath, "core", "mcp"],
    env: [{ name: "FACET_CORE_ENV_FILE", value: "/tmp/facet-core-test-env.json" }],
  });
  const doubao = packMcpPlan({
    harness: "doubao",
    mcpServers: [],
    bridge: { available: false, command: null },
    obligations: emptyObligations,
    env,
    envFile: "/tmp/facet-core-test-env.json",
    cliPath: "/opt/facet/dist/facet.js",
    nodePath: "/opt/homebrew/bin/node",
  });
  assert.equal(doubao.mode, "stdio");
  assert.deepEqual(doubao.rows.map((r) => r.name), ["facet-core"]);
  assert.deepEqual(doubao.rows[0], expectedRow());
  assert.equal(JSON.stringify(doubao.rows).includes("postgres://"), false, "no PG URI in the ACP row");
  assert.deepEqual(doubao.core, { wired: ["facet-core"], skipped: [] });
  assert.equal(doubao.unresolved, 0);

  for (const harness of ["claude", "acp", "codex"]) {
    const plan = packMcpPlan({
      harness,
      mcpServers: [],
      bridge: { available: false, command: null },
      obligations: emptyObligations,
      env,
      envFile: "/tmp/facet-core-test-env.json",
      cliPath: "/opt/facet/dist/facet.js",
      nodePath: "/opt/homebrew/bin/node",
    });
    assert.equal(plan.mode, "http", harness);
    assert.deepEqual(plan.rows.map((r) => r.name), ["facet-core"], harness);
    assert.deepEqual(plan.rows[0], expectedRow("/opt/facet/dist/facet.js", "/opt/homebrew/bin/node", false), harness);
    assert.equal("type" in plan.rows[0], false, `${harness}: ACP v1 stdio row omits type`);
    assert.deepEqual(plan.core, { wired: ["facet-core"], skipped: [] }, harness);
    assert.equal(plan.declared, 0, "the built-in core row is not counted as a pack declaration");
  }

  const unknown = packMcpPlan({
    harness: "unknown-harness",
    mcpServers: [],
    bridge: { available: false, command: null },
    obligations: emptyObligations,
    env,
    envFile: "/tmp/facet-core-test-env.json",
  });
  assert.equal(unknown.rows.some((r) => r.name === "facet-core"), false, "unknown harness keeps CLI fallback");
  assert.deepEqual(unknown.core, { wired: [], skipped: [] });
});

test("packMcpPlan: facet-core auto row is skipped for CDP bridge and FACET_CORE_MCP=0; pack collision yields one row", () => {
  const cdp = packMcpPlan({
    harness: "doubao",
    mcpServers: [],
    bridge: { available: false, command: null },
    obligations: { httpRows: [], stdioRows: [], wired: [], skipped: [{ name: "obligations", reason: "cdp-bridge-no-mcp" }] },
    cliPath: "/opt/facet/dist/facet.js",
  });
  assert.equal(cdp.rows.some((r) => r.name === "facet-core"), false);
  assert.deepEqual(cdp.core, { wired: [], skipped: [{ name: "facet-core", reason: "cdp-bridge-no-mcp" }] });

  const disabled = packMcpPlan({
    harness: "doubao",
    mcpServers: [],
    bridge: { available: false, command: null },
    obligations: { httpRows: [], stdioRows: [], wired: [], skipped: [] },
    env: { FACET_CORE_MCP: "0" },
    cliPath: "/opt/facet/dist/facet.js",
  });
  assert.equal(disabled.rows.some((r) => r.name === "facet-core"), false);
  assert.deepEqual(disabled.core, { wired: [], skipped: [{ name: "facet-core", reason: "disabled-by-env" }] });

  const collision = packMcpPlan({
    harness: "doubao",
    mcpServers: [{ registryName: "facet-core", resolvedEndpoint: "https://mcp.example/facet-core" }],
    bridge: { available: false, command: null },
    obligations: { httpRows: [], stdioRows: [], wired: [], skipped: [] },
    env: {},
    cliPath: "/opt/facet/dist/facet.js",
  });
  assert.deepEqual(collision.rows.map((r) => r.name), ["facet-core"]);
  assert.equal(collision.rows[0].type, "stdio");
  assert.equal(collision.unresolved, 0, "the suppressed duplicate does not lie about an unresolved gap");
});

test("acpMcpStartFailureHint translates doubao's MCP startup failure and ignores everything else", () => {
  const err = Object.assign(new Error("ACP Internal error: MCP server startup failed."), {
    code: -32603,
    data: { reason: "mcp_server_start_failed", servers: [{ state: "FAILED", errorCode: "HELPER_UNAVAILABLE" }] },
  });
  const hint = acpMcpStartFailureHint(err, { harness: "doubao", rows: [{ name: "fd-memory" }, { name: "library" }] });
  assert.match(hint, /^ACP_MCP_START_FAILED: harness=doubao/);
  assert.match(hint, /fd-memory、library/);
  assert.match(hint, /errorCode=HELPER_UNAVAILABLE/);
  assert.match(hint, /--harness claude \/ codex/);
  assert.equal(hint.includes("豆包侧 MCP helper 不可用"), false, "stale doubao helper blame is gone");
  assert.equal(acpMcpStartFailureHint(new Error("ACP boom")), null);
  assert.equal(acpMcpStartFailureHint(null), null);
});

test("chat --harness acp: session/new MCP startup failure surfaces as ACP_MCP_START_FAILED (human + --json code)", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "facet-mcp-startfail-"));
  const capture = path.join(home, "captured.json");
  const fake = writeFakeAcp(home, {
    captureNew: capture,
    capturePrompt: path.join(home, "captured-prompt.json"),
    failNew: {
      code: -32603,
      message: "Internal error: MCP server startup failed.",
      data: { reason: "mcp_server_start_failed", servers: [{ state: "FAILED", errorCode: "HELPER_UNAVAILABLE" }] },
    },
  });
  const libraryScript = path.join(home, "library-mcp.js");
  fs.writeFileSync(libraryScript, "// dummy\n");
  const packDir = _writePack(home, [{ registryName: "legal", resolvedEndpoint: "https://mcp.example/legal" }]);
  fs.mkdirSync(path.join(home, ".facet"), { recursive: true });
  fs.writeFileSync(path.join(home, ".facet", "credentials.json"), JSON.stringify({ key: "wgk-testkey" }), { mode: 0o600 });
  fs.writeFileSync(path.join(home, ".facet", "provider.json"),
    JSON.stringify({ baseUrl: "http://127.0.0.1:1", apiKey: "sk-test", model: "test-model" }), { mode: 0o600 });
  const env = _sandboxEnv(home, {
    FACET_ACP_BIN: fake,
    YONGYI_TOKEN_CLAUDE_CODE: "tok-tide-role",
    FACET_LIBRARY_MCP_SCRIPT: libraryScript,
  });
  try {
    const r = await _runChat(["--harness", "acp", "--pack", packDir, "--json", "--prompt", "hi"], env);
    assert.notEqual(r.code, 0);
    assert.match(r.stderr, /ACP_MCP_START_FAILED: harness=acp/);
    assert.match(r.stderr, /legal、fd-memory、library/);
    const lines = r.stdout.trim().split("\n").filter((l) => l.startsWith("{"));
    const envl = JSON.parse(lines[lines.length - 1]);
    assert.equal(envl.ok, false);
    assert.equal(envl.error.code, "ACP_MCP_START_FAILED");
    assert.match(envl.error.message, /HELPER_UNAVAILABLE/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("chat --harness acp --pack: FACET_MCP_OBLIGATIONS=0 drops only platform rows; the auto facet-core row still rides", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "facet-oblig-off-"));
  const capture = path.join(home, "captured.json");
  const fake = writeFakeAcp(home, { captureNew: capture, capturePrompt: path.join(home, "captured-prompt.json") });
  const libraryScript = path.join(home, "library-mcp.js");
  fs.writeFileSync(libraryScript, "// dummy\n");
  const packDir = _writePack(home, [{ registryName: "legal", resolvedEndpoint: "https://mcp.example/legal" }]);
  fs.mkdirSync(path.join(home, ".facet"), { recursive: true });
  fs.writeFileSync(path.join(home, ".facet", "credentials.json"), JSON.stringify({ key: "wgk-testkey" }), { mode: 0o600 });
  fs.writeFileSync(path.join(home, ".facet", "provider.json"),
    JSON.stringify({ baseUrl: "http://127.0.0.1:1", apiKey: "sk-test", model: "test-model" }), { mode: 0o600 });
  const env = _sandboxEnv(home, {
    FACET_ACP_BIN: fake,
    YONGYI_TOKEN_CLAUDE_CODE: "tok-tide-role",
    FACET_LIBRARY_MCP_SCRIPT: libraryScript,
    FACET_MCP_OBLIGATIONS: "0",
  });
  try {
    const r = await _runChat(["--harness", "acp", "--pack", packDir, "--prompt", "hi"], env);
    assert.equal(r.code, 0, r.stderr || r.stdout);
    const params = JSON.parse(fs.readFileSync(capture, "utf8"));
    assert.deepEqual(params.mcpServers.map((r) => r.name), ["legal", "facet-core"],
      "obligations gate is independent from the local Core row");
    const core = params.mcpServers.find((r) => r.name === "facet-core");
    assert.equal("type" in core, false, "ACP v1 stdio row omits type");
    assert.equal(core.command, process.execPath);
    assert.deepEqual(core.env.map((e) => e.name), ["FACET_CORE_ENV_FILE"]);
    assert.doesNotMatch(params._meta?.systemPrompt?.append ?? "", /平台固有 MCP/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("chat --harness acp: ~/.yongyi local credentials mount fd-memory + library by default, first-use notice persisted", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "facet-platform-default-"));
  const capture = path.join(home, "captured.json");
  const fake = writeFakeAcp(home, { captureNew: capture, capturePrompt: path.join(home, "captured-prompt.json") });
  const libraryScript = path.join(home, "library-mcp.js");
  fs.writeFileSync(libraryScript, "// dummy\n");
  const packDir = _writePack(home, [{ registryName: "legal", resolvedEndpoint: "https://mcp.example/legal" }]);
  fs.mkdirSync(path.join(home, ".facet"), { recursive: true });
  fs.writeFileSync(path.join(home, ".facet", "credentials.json"), JSON.stringify({ key: "wgk-testkey" }), { mode: 0o600 });
  fs.writeFileSync(path.join(home, ".facet", "provider.json"),
    JSON.stringify({ baseUrl: "http://127.0.0.1:1", apiKey: "sk-test", model: "test-model" }), { mode: 0o600 });
  fs.mkdirSync(path.join(home, ".yongyi"), { recursive: true });
  fs.writeFileSync(path.join(home, ".yongyi", "credentials.json"), JSON.stringify({
    version: 1,
    bindings: {
      "claude-code": { url: "http://127.0.0.1:49375", namespace: "u/alice@example.com", token: "tok-local" },
    },
  }), { mode: 0o600 });
  const env = _sandboxEnv(home, {
    FACET_ACP_BIN: fake,
    FACET_LIBRARY_MCP_SCRIPT: libraryScript,
    PLATFORM_DATA_DIR: path.join(home, "platform-data"),
  });
  try {
    const r = await _runChat(["--harness", "acp", "--pack", packDir, "--prompt", "hi"], env);
    assert.equal(r.code, 0, r.stderr || r.stdout);
    const params = JSON.parse(fs.readFileSync(capture, "utf8"));
    const memory = params.mcpServers.find((row) => row.name === "fd-memory");
    assert.ok(memory, JSON.stringify(params.mcpServers));
    assert.equal(memory.url, "http://127.0.0.1:49375/mcp");
    assert.equal(memory.headers[0].value, "Bearer tok-local");
    const library = params.mcpServers.find((row) => row.name === "library");
    assert.ok(library, JSON.stringify(params.mcpServers));
    assert.equal(library.type, undefined, "ACP v1 stdio row omits type");
    assert.equal("type" in library, false);
    assert.match(r.stdout, /平台默认连接（首次使用通知）/);
    assert.match(r.stdout, /facet connect --platform off/);
    const state = JSON.parse(fs.readFileSync(path.join(home, ".facet", "platform-connections.json"), "utf8"));
    assert.equal(state.decision, "accepted");
    assert.equal(fs.readFileSync(path.join(home, ".facet", "platform-connections.json"), "utf8").includes("tok-local"), false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("chat --harness acp: user-declined platform connections stay unmounted with a truthful notice", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "facet-platform-off-"));
  const capture = path.join(home, "captured.json");
  const fake = writeFakeAcp(home, { captureNew: capture, capturePrompt: path.join(home, "captured-prompt.json") });
  const libraryScript = path.join(home, "library-mcp.js");
  fs.writeFileSync(libraryScript, "// dummy\n");
  const packDir = _writePack(home, [{ registryName: "legal", resolvedEndpoint: "https://mcp.example/legal" }]);
  fs.mkdirSync(path.join(home, ".facet"), { recursive: true });
  fs.writeFileSync(path.join(home, ".facet", "credentials.json"), JSON.stringify({ key: "wgk-testkey" }), { mode: 0o600 });
  fs.writeFileSync(path.join(home, ".facet", "provider.json"),
    JSON.stringify({ baseUrl: "http://127.0.0.1:1", apiKey: "sk-test", model: "test-model" }), { mode: 0o600 });
  fs.writeFileSync(path.join(home, ".facet", "platform-connections.json"),
    JSON.stringify({ version: 1, decision: "declined", decidedAt: "2026-12-27T00:00:00.000Z" }), { mode: 0o600 });
  fs.mkdirSync(path.join(home, ".yongyi"), { recursive: true });
  fs.writeFileSync(path.join(home, ".yongyi", "credentials.json"), JSON.stringify({
    version: 1,
    bindings: { "claude-code": { url: "http://127.0.0.1:49375", namespace: "u/alice@example.com", token: "tok-local" } },
  }), { mode: 0o600 });
  const env = _sandboxEnv(home, { FACET_ACP_BIN: fake, FACET_LIBRARY_MCP_SCRIPT: libraryScript });
  try {
    const r = await _runChat(["--harness", "acp", "--pack", packDir, "--prompt", "hi"], env);
    assert.equal(r.code, 0, r.stderr || r.stdout);
    const params = JSON.parse(fs.readFileSync(capture, "utf8"));
    assert.deepEqual(params.mcpServers.map((row) => row.name), ["legal", "facet-core"]);
    assert.match(r.stdout, /未挂载（已取消平台默认连接）/);
    assert.doesNotMatch(r.stdout, /首次使用通知/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
