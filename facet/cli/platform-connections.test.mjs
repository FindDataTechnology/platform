// openspec: add-facet-default-platform-connections — 平台默认连接（永忆+知库）
// 的同意状态与本机凭据解析。纯单测：临时目录 + 注入 fs 读取范围，无网络/进程。
// Run: node --test facet/cli/platform-connections.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  acknowledgePlatformConnections,
  loadPlatformConnections,
  platformConnectionsPath,
  resolvePlatformObligations,
  resolveYongyiCredentials,
  savePlatformConnections,
  yongyiCredentialsPath,
} from "./platform-connections.mjs";

function sandbox() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "facet-platform-conn-"));
  const env = {
    HOME: home,
    FACET_HOME: home,
    FACET_PLATFORM_CONNECTIONS_PATH: path.join(home, "state", "platform-connections.json"),
    FACET_YONGYI_CREDENTIALS_PATH: path.join(home, ".yongyi", "credentials.json"),
  };
  return { home, env };
}

function writeCreds(env, bindings) {
  fs.mkdirSync(path.dirname(yongyiCredentialsPath({ env })), { recursive: true });
  fs.writeFileSync(yongyiCredentialsPath({ env }), JSON.stringify({ version: 1, bindings }, null, 2));
  return yongyiCredentialsPath({ env });
}

const SCRIPT = "/repo/server/library-mcp.js";
const existsScript = (p) => p === SCRIPT;

test("undecided: default connection is enabled and firstRun is true", () => {
  const { env } = sandbox();
  const consent = loadPlatformConnections({ env });
  assert.equal(consent.state.decision, "undecided");
  assert.equal(consent.enabled, true);
  assert.equal(consent.reason, "undecided");
  assert.equal(consent.firstRun, true);
  assert.equal(consent.exists, false);
  assert.equal(platformConnectionsPath({ env }), env.FACET_PLATFORM_CONNECTIONS_PATH);
});

test("save declined: enabled=false, firstRun=false, shown via the platform reason", () => {
  const { env } = sandbox();
  const saved = savePlatformConnections("declined", { env, source: "test" });
  assert.equal(saved.state.decision, "declined");
  const consent = loadPlatformConnections({ env });
  assert.equal(consent.enabled, false);
  assert.equal(consent.reason, "declined");
  assert.equal(consent.firstRun, false);
  // 0600 落盘，状态文件里不出现凭据
  const mode = fs.statSync(saved.path).mode & 0o777;
  assert.equal(mode, 0o600);
  assert.equal(fs.readFileSync(saved.path, "utf8").includes("token"), false);
});

test("FACET_MCP_OBLIGATIONS=0 overrides accepted/undecided as disabled-by-env", () => {
  const { env } = sandbox();
  savePlatformConnections("accepted", { env });
  const consent = loadPlatformConnections({ env: { ...env, FACET_MCP_OBLIGATIONS: "0" } });
  assert.equal(consent.enabled, false);
  assert.equal(consent.reason, "disabled-by-env");
  assert.equal(consent.firstRun, false);
});

test("acknowledge: only undecided is promoted to accepted; declined is never overwritten", () => {
  const { env } = sandbox();
  const first = acknowledgePlatformConnections({ env });
  assert.equal(first.acknowledged, true);
  assert.equal(loadPlatformConnections({ env }).state.decision, "accepted");
  const second = acknowledgePlatformConnections({ env });
  assert.equal(second.acknowledged, false);
  assert.equal(loadPlatformConnections({ env }).state.decision, "accepted");

  const other = sandbox();
  savePlatformConnections("declined", { env: other.env });
  const ack = acknowledgePlatformConnections({ env: other.env });
  assert.equal(ack.acknowledged, false);
  assert.equal(loadPlatformConnections({ env: other.env }).state.decision, "declined");
});

test("credentials: env token/url win; env token does not borrow ~/.yongyi URL", () => {
  const { env } = sandbox();
  writeCreds(env, {
    "claude-code": { url: "http://127.0.0.1:49999", namespace: "u/alice", token: "tok-file" },
  });
  const fromEnv = resolveYongyiCredentials({ harness: "claude", env: { ...env, YONGYI_TOKEN_CLAUDE_CODE: "tok-env" } });
  assert.equal(fromEnv.token, "tok-env");
  assert.equal(fromEnv.url, "http://127.0.0.1:49375/mcp");
  assert.equal(fromEnv.source, "env");
  const withUrl = resolveYongyiCredentials({
    harness: "claude",
    env: { ...env, YONGYI_TOKEN_CLAUDE_CODE: "tok-env", FACET_MEMORY_MCP_URL: "https://memory.example/mcp/" },
  });
  assert.equal(withUrl.url, "https://memory.example/mcp");
  assert.equal(withUrl.source, "env");
});

test("credentials: harness alias claude/acp -> claude-code, doubao falls back to claude-code", () => {
  const { env } = sandbox();
  writeCreds(env, {
    "claude-code": { url: "http://127.0.0.1:49375", namespace: "u/alice@example.com", token: "tok-claude" },
    coze: { url: "http://127.0.0.1:1", namespace: "u/t@example.com", token: "tok-coze" },
  });
  for (const harness of ["claude", "claude-code", "acp", "doubao", "codex"]) {
    const creds = resolveYongyiCredentials({ harness, env });
    assert.equal(creds.token, "tok-claude", harness);
    assert.equal(creds.binding, "claude-code", harness);
    assert.equal(creds.url, "http://127.0.0.1:49375/mcp", harness);
    assert.equal(creds.source, "yongyi-credentials", harness);
    assert.equal(creds.identity, "alice@example.com", harness);
  }
});

test("credentials: exact harness binding wins; recipe-only bindings never become a default identity", () => {
  const { env } = sandbox();
  writeCreds(env, {
    opencode: { url: "http://127.0.0.1:49375", namespace: "u/bob", token: "tok-open" },
    "claude-code": { url: "http://127.0.0.1:49375", namespace: "u/alice", token: "tok-claude" },
  });
  assert.equal(resolveYongyiCredentials({ harness: "opencode", env }).token, "tok-open");

  const recipeOnly = sandbox();
  writeCreds(recipeOnly.env, {
    coze: { url: "http://127.0.0.1:1", namespace: "u/t@example.com", token: "tok-coze" },
    mcp: { url: "http://127.0.0.1:49375", namespace: "u/x", token: "tok-mcp" },
  });
  const none = resolveYongyiCredentials({ harness: "claude", env: recipeOnly.env });
  assert.equal(none.source, "none");
  assert.equal(none.token, "");
});

test("resolvePlatformObligations: ~/.yongyi credentials mount fd-memory + library by default", () => {
  const { home, env } = sandbox();
  writeCreds(env, {
    "claude-code": { url: "http://127.0.0.1:49375", namespace: "u/alice@example.com", token: "tok-file" },
  });
  const out = resolvePlatformObligations({
    harness: "doubao",
    env: { ...env, FACET_LIBRARY_MCP_SCRIPT: SCRIPT },
    cwd: home,
    cliDir: home,
    nodePath: "/opt/homebrew/bin/node",
    exists: existsScript,
  });
  assert.deepEqual(out.wired, ["fd-memory", "library"]);
  assert.equal(out.httpRows.length, 1);
  assert.equal(out.httpRows[0].url, "http://127.0.0.1:49375/mcp");
  assert.equal(out.httpRows[0].headers[0].value, "Bearer tok-file");
  assert.equal(out.stdioRows.length, 1);
  assert.equal(out.stdioRows[0].name, "library");
  assert.equal(out.platform.firstRun, true);
  assert.equal(out.platform.credentials.source, "yongyi-credentials");
  assert.equal(out.platform.credentials.binding, "claude-code");
  assert.equal(JSON.stringify(out.platform).includes("tok-file"), false, "platform summary never carries the token");
});

test("resolvePlatformObligations: declined omits both rows; env gate 0 omits them with its own reason", () => {
  const { home, env } = sandbox();
  writeCreds(env, {
    "claude-code": { url: "http://127.0.0.1:49375", namespace: "u/alice", token: "tok-file" },
  });
  savePlatformConnections("declined", { env });
  const declined = resolvePlatformObligations({
    harness: "claude",
    env: { ...env, FACET_LIBRARY_MCP_SCRIPT: SCRIPT },
    cwd: home,
    cliDir: home,
    exists: existsScript,
  });
  assert.deepEqual(declined.wired, []);
  assert.deepEqual(declined.httpRows, []);
  assert.deepEqual(declined.stdioRows, []);
  assert.deepEqual(declined.skipped, [{ name: "obligations", reason: "user-disabled" }]);
  assert.equal(declined.platform.firstRun, false);

  const gated = resolvePlatformObligations({
    harness: "claude",
    env: { ...env, FACET_MCP_OBLIGATIONS: "0", FACET_LIBRARY_MCP_SCRIPT: SCRIPT },
    cwd: home,
    cliDir: home,
    exists: existsScript,
  });
  assert.deepEqual(gated.wired, []);
  assert.deepEqual(gated.skipped, [{ name: "obligations", reason: "disabled-by-env" }]);
  assert.equal(gated.platform.reason, "disabled-by-env");
});