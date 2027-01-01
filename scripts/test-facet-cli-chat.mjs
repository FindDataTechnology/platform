// ── facet CLI: `facet chat` local host (facet-cli-local-host 3.1–3.4) ───────
//
//   node --test scripts/test-facet-cli-chat.mjs
//
// Pins the chat subcommand's contract:
//   · no provider → exit 1 with the three concrete paths (never a platform
//     fallback);
//   · provider.json + a local Messages stub → ONE turn runs with the stub's
//     text, BYOK is the resolving tier, and every model request carries the
//     credential (auth=x-api-key). Session state lands under the user root
//     (~/.facet/chat: dsh home + workspace);
//   · `--harness claude-code` (external) → install guidance, exit 1, no turn;
//   · `--harness acp` → the host's AcpHarnessAdapter is registered as "acp" and
//     a real stdio ACP turn settles (facet-kernel-session-runtime 5.1);
//   · `--prompt` is required when stdin is not a TTY.
//
// Spawn-level: the CLI is a self-contained bin, and the turn runs the REAL dsh
// runtime (not a mock). Every sandbox is a throwaway FACET_HOME.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";

import { startMessagesStub } from "../packages/facet-kernel/scripts/messages-stub.mjs";

const CLI = path.resolve(import.meta.dirname, "..", "facet", "cli", "facet.js");
const STUB_TEXT = "Hello from the local offline stub.";
const BYOK_KEY = "dummy-chat-byok-key";

const PROVIDER_ENV_KEYS = [
  "FACET_PROVIDER_BASE_URL", "FACET_PROVIDER_API_KEY", "FACET_API_KEY", "FACET_PROVIDER_MODEL", "FACET_MODEL",
  "FACET_PROVIDER_PATH", "FACET_LLM_KEY_PATH", "FACET_CREDENTIALS_PATH", "FACET_APPLIED_PATH", "FACET_INSTALLED_PATH",
  "FACET_LLM_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "LLM_API_KEY",
];

/** A throwaway home; `hits` are dotdirs (relative) that should "exist". */
function sandbox(hits = []) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "facet-chat-"));
  for (const dir of hits) fs.mkdirSync(path.join(home, dir), { recursive: true });
  // PATH isolation (2026-12-13): harness discovery probes PATH + INSTALL_PATHS,
  // so a host with claude-agent-acp installed turned the "unknown harness gives
  // install guidance" test into "discovered, just use it" — green here, red on
  // CI (or the reverse), for a reason that has nothing to do with the code.
  // The sandbox keeps only the dirs a turn itself needs (node/python/system).
  const minimalPath = ["/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":");
  const dataDir = path.join(home, "platform-data");
  fs.mkdirSync(dataDir, { recursive: true });
  const env = { ...process.env, PATH: minimalPath, FACET_LANG: "zh-CN", HOME: home, FACET_HOME: home, PLATFORM_DATA_DIR: dataDir, NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost" };
  for (const key of PROVIDER_ENV_KEYS) delete env[key];
  return { home, env };
}

function writeProvider(home, doc) {
  const file = path.join(home, ".facet", "provider.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(doc, null, 2) + "\n", { mode: 0o600 });
}

function writeHarnessConfig(home, doc) {
  const file = path.join(home, ".facet", "harness.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(doc) + "\n", { mode: 0o600 });
}

function run(args, env, { timeout = 120_000 } = {}) {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [CLI, ...args], { env, timeout }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, stdout, stderr });
    });
    // No TTY here — the absence is explicit, not inherited.
    child.stdin?.end();
  });
}

test("chat: no provider refuses with the three paths, and writes no session state", async () => {
  const { home, env } = sandbox();
  const r = await run(["chat", "--prompt", "hello"], env);
  assert.equal(r.code, 1, "no provider is a hard stop");
  assert.match(r.stderr, /未配置 provider/, "the missing-provider message is printed");
  assert.match(r.stderr, /facet provider --base-url/, "path 1 named");
  assert.match(r.stderr, /llm-key\.json/, "path 3 (platform token) named");
  assert.equal(fs.existsSync(path.join(home, ".facet", "chat")), false, "no session state without a provider");
});

test("chat: --prompt runs one BYOK turn against a local stub, state under user root", async () => {
  const stub = await startMessagesStub({ text: STUB_TEXT, model: "deepseek-flash" });
  const { home, env } = sandbox();
  try {
    writeProvider(home, { baseUrl: stub.url, apiKey: BYOK_KEY, model: "deepseek-flash", updatedAt: "test" });
    const r = await run(["chat", "--prompt", "say hi"], env);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /未发现已装的 harness/, "zero harnesses still run on the built-in dsh");
    assert.match(r.stdout, /provider-file/, "BYOK file is the resolving tier");
    assert.match(r.stdout, /不触达平台/, "BYOK is stated as offline");
    assert.match(r.stdout, /tier=request/, "the session reports the user credential tier");
    assert.ok(r.stdout.includes(STUB_TEXT), "the turn's text is printed");
    assert.match(r.stdout, /\[turn ok · harness dsh/, "turn settled with a stop reason");

    const modelReqs = stub.requests.filter((x) => /\/v1\/messages(\?|$)/.test(x.url ?? ""));
    assert.ok(modelReqs.length >= 1, `a model request reached the stub (requests: ${JSON.stringify(stub.requests)})`);
    assert.equal(modelReqs.every((x) => x.auth === "x-api-key"), true, "every model request carried the BYOK key");
    assert.equal(stub.requests.some((x) => x.auth === "none"), false, "no request went unauthenticated");

    const state = path.join(home, ".facet", "chat");
    assert.ok(fs.existsSync(path.join(state, "dsh", "profiles", "facet-chat", "package.json")), "dsh home materialized under ~/.facet/chat");
    assert.ok(fs.existsSync(path.join(state, "workspace")), "workspace under ~/.facet/chat");
  } finally {
    await stub.close();
  }
});

test("chat: --harness acp registers the host ACP adapter and settles a real turn", async () => {
  // facet-kernel-session-runtime 5.1: `--harness acp` must reach the kernel as
  // key "acp" (createSession refuses an unregistered key), which means chatRun
  // injected the host's AcpHarnessAdapter factory. The agent below is a real
  // stdio ACP process — the turn travels the actual wire, not a stub object.
  const { home, env } = sandbox();
  const fake = path.join(home, "fake-acp-agent.js");
  const fakeSource = `#!${process.execPath}
const { createInterface } = require("node:readline");
const send = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === "initialize") return send(msg.id, { protocolVersion: 1, agentCapabilities: { loadSession: false } });
  if (msg.method === "session/new") return send(msg.id, { sessionId: "fake-acp-session" });
  if (msg.method === "session/prompt") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "fake-acp-session", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "FACETOK" } } } }) + "\\n");
    return send(msg.id, { stopReason: "end_turn" });
  }
  if (msg.id !== undefined) send(msg.id, {});
});
`;
  fs.writeFileSync(fake, fakeSource, { mode: 0o755 });
  // No Claude env and no ambient ANTHROPIC pair: the ACP credential falls back
  // to the facet provider file, exactly the documented fallback order.
  const acpEnv = { ...env, FACET_ACP_BIN: fake };
  for (const key of ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY"]) delete acpEnv[key];
  try {
    writeProvider(home, { baseUrl: "http://127.0.0.1:1", apiKey: BYOK_KEY, model: "acp-test-model" });
    const r = await run(["chat", "--harness", "acp", "--prompt", "Reply with exactly: FACETOK"], acpEnv);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /harness=acp/, "the banner names the acp harness");
    assert.match(r.stdout, /provider-file/, "the fallback credential tier is stated");
    assert.ok(r.stdout.includes("FACETOK"), "the assistant text is printed");
    assert.match(r.stdout, /\[turn ok · harness acp/, "the turn settled through the acp registry key");
  } finally {
    fs.rmSync(fake, { force: true });
  }
});

test("chat: --harness claude-code gives install guidance and starts no turn", async () => {
  const stub = await startMessagesStub({ text: STUB_TEXT, model: "deepseek-flash" });
  const { home, env } = sandbox([".claude"]);
  try {
    writeProvider(home, { baseUrl: stub.url, apiKey: BYOK_KEY, model: "deepseek-flash" });
    const r = await run(["chat", "--prompt", "say hi", "--harness", "claude-code"], env);
    assert.equal(r.code, 1, "an external harness is not silently faked");
    assert.match(r.stdout, /内建 harness 只有 dsh/);
    assert.match(r.stdout, /已在本机被发现/, "the discovered harness is named");
    assert.match(r.stdout, /facet install <packRef> --target claude-code/, "install guidance names the concrete command");
    assert.match(r.stderr, /未起会话/);
    assert.equal(stub.requests.length, 0, "no model request was made");
  } finally {
    await stub.close();
  }
});

test("chat: external harness absent names its own install step; missing --prompt is an error", async () => {
  const { home, env } = sandbox();
  try {
    writeProvider(home, { baseUrl: "http://127.0.0.1:1", apiKey: BYOK_KEY, model: "deepseek-flash" });
    const ext = await run(["chat", "--prompt", "x", "--harness", "codex"], env);
    assert.equal(ext.code, 1);
    assert.match(ext.stdout, /本机未发现 codex/);
    assert.match(ext.stdout, /npm i -g @openai\/codex/);

    const noPrompt = await run(["chat"], env);
    assert.equal(noPrompt.code, 1, "no TTY and no --prompt is an error");
    assert.match(noPrompt.stderr, /需要 --prompt/);
  } finally {
    // nothing to close
  }
});

test("chat: no --harness falls back to the config default and drives that harness", async () => {
  // harness-default-resolution: a configured default (doubao) picks the harness
  // when --harness is absent. The banner names it and reports the config origin;
  // a missing agent's message names the configured harness, not a hardcoded one.
  const { home, env } = sandbox();
  const noAcp = { ...env };
  for (const key of ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY"]) delete noAcp[key];
  try {
    writeProvider(home, { baseUrl: "http://127.0.0.1:1", apiKey: BYOK_KEY, model: "m" });
    writeHarnessConfig(home, { default: "doubao" });
    const r = await run(["chat", "--prompt", "hi"], noAcp);
    // doubao's ACP binary is not guaranteed on CI: either it runs, or it names
    // doubao as the missing agent. Either way the CONFIG default decided — the
    // banner states the resolved harness + origin.
    assert.match(r.stdout, /harness 由配置解析：doubao（来源 default）/, "the config default picked the harness");
    if (r.code !== 0) {
      // The banner only prints once a session starts — a host without doubao
      // (CI, or any machine whose PATH lost it after the sandbox isolation)
      // fails BEFORE the banner and names doubao in the guidance instead.
      assert.match(r.stderr, /doubao/, "a missing agent names doubao, not claude");
      assert.match(r.stdout, /本机未发现 doubao|未起会话|doubao/, "guidance names the configured harness");
    } else {
      assert.match(r.stdout, /harness=doubao/, "the session banner names the resolved harness");
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
