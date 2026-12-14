// FlotillaAcpxAdapter: the seven-method boundary, permission parity, usage,
// and the one non-negotiable rule — resume refuses instead of recreating.
// Run: node --test agent-runner/test/flotilla-adapter.test.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

import {
  FLOTILLA_ADAPTER_METHODS,
  FlotillaAcpxAdapter,
  SessionResumeRequiredError,
  permissionPolicyFromEnv,
  usageFromPromptResponse,
} from "../flotilla/adapter.mjs";
import { credentialEnvFor, loadFlotillaManifest } from "../flotilla/manifest.mjs";
import { createMemoryStore, createSessionJournal, sessionKey } from "../flotilla/index.mjs";

const manifest = loadFlotillaManifest();
const quiet = { log() {}, warn() {}, error() {} };

function fakeRuntime({ resume = true, resumeThrows = null, promptResponse = null } = {}) {
  const calls = { create: [], prompt: [], cancel: [], mode: [], config: [], probe: [], resume: [], subscribe: [] };
  const runtime = {
    calls,
    async createSession(spec) {
      calls.create.push(spec);
      return { sessionId: `acpx-${calls.create.length}`, recordId: `rec-${calls.create.length}`, acpSessionId: `acp-${calls.create.length}` };
    },
    async sendPrompt(sessionId, payload) {
      calls.prompt.push({ sessionId, ...payload });
      return promptResponse ?? { stopReason: "end_turn", text: "ok", usage: { totalTokens: 42, inputTokens: 30, outputTokens: 12 } };
    },
    async cancel(sessionId) {
      calls.cancel.push(sessionId);
      return { cancelled: true };
    },
    async setMode(sessionId, mode) {
      calls.mode.push({ sessionId, mode });
      return { ok: true };
    },
    async setConfig(sessionId, key, value) {
      calls.config.push({ sessionId, key, value });
      return { ok: true };
    },
    async probe(name) {
      calls.probe.push(name ?? null);
      // result checked: `probe` is the runtime handshake check
      return { ok: true, name: name ?? null };
    },
    subscribe(sessionId, handler) {
      calls.subscribe.push(sessionId);
      void handler;
      return () => calls.subscribe.push(`unsub:${sessionId}`);
    },
  };
  if (resume !== false) {
    runtime.resumeSession = async (sessionId, payload) => {
      calls.resume.push({ sessionId, ...payload });
      if (resumeThrows) throw new Error(resumeThrows);
      return { resumed: true };
    };
  }
  return runtime;
}

test("the boundary is exactly the seven methods the design names", () => {
  assert.deepEqual([...FLOTILLA_ADAPTER_METHODS], ["createSession", "sendPrompt", "cancel", "setMode", "setConfig", "probe", "subscribeEvents"]);
  const adapter = new FlotillaAcpxAdapter({ runtime: fakeRuntime(), manifest, log: quiet, env: {} });
  for (const method of FLOTILLA_ADAPTER_METHODS) assert.equal(typeof adapter[method], "function", method);
  assert.equal(typeof adapter.resume, "function");
  assert.equal(adapter.capabilities().adapter, "flotilla");
  assert.equal(adapter.capabilities().acpxVersion, "0.23.0");
});

test("an incomplete runtime is refused at construction, naming the missing method", () => {
  const partial = fakeRuntime();
  delete partial.setMode;
  assert.throws(() => new FlotillaAcpxAdapter({ runtime: partial, manifest, log: quiet }), /missing setMode\(\)/);
});

test("doubao routes through the extension argv and only the declared BYOK env", async () => {
  const runtime = fakeRuntime();
  const adapter = new FlotillaAcpxAdapter({
    runtime,
    manifest,
    log: quiet,
    env: { AGENT_RUNNER_ACP_PERMISSION: "allow", ACPX_AUTH_ANTHROPIC: "sk-byok", HOME: "/root" },
  });
  const created = await adapter.createSession({ profile: "doubao", cwd: "/work/t", name: "tide-turn-1", mcpServers: [{ name: "m" }] });
  assert.equal(created.profile, "doubao");
  assert.equal(created.sessionId, "acpx-1");
  const spec = runtime.calls.create[0];
  assert.deepEqual(spec.argv, ["doubao", "acp", "serve"]);
  assert.equal(spec.agentCommand, "doubao");
  assert.deepEqual(spec.env, { ACPX_AUTH_ANTHROPIC: "sk-byok" }, "HOME/PATH must never ride the credential channel");
  assert.equal(spec.approveAll, true);
  assert.equal(spec.cwd, "/work/t");
  assert.deepEqual(spec.mcpServers, [{ name: "m" }]);
  assert.deepEqual(created.permission, { approveAll: true, policyFile: null });
});

test("a builtin profile uses acpx's own registry (no argv override)", async () => {
  const runtime = fakeRuntime();
  const adapter = new FlotillaAcpxAdapter({ runtime, manifest, log: quiet, env: {} });
  await adapter.createSession({ profile: "claude-code", cwd: "/work/t" });
  const spec = runtime.calls.create[0];
  assert.equal(spec.argv, null);
  assert.equal(spec.agentCommand, "claude-code");
  assert.equal(spec.approveAll, false, "absent AGENT_RUNNER_ACP_PERMISSION must not open the tool gate");
});

test("permission parity: allow → approve-all, anything else → policy file", () => {
  assert.equal(permissionPolicyFromEnv({ AGENT_RUNNER_ACP_PERMISSION: "allow" }).approveAll, true);
  assert.equal(permissionPolicyFromEnv({ AGENT_RUNNER_ACP_PERMISSION: "ALLOW" }).approveAll, true);
  const deny = permissionPolicyFromEnv({ AGENT_RUNNER_ACP_PERMISSION: "deny", AGENT_RUNNER_ACP_POLICY_FILE: "/etc/policy.json" });
  assert.equal(deny.approveAll, false);
  assert.equal(deny.policyFile, "/etc/policy.json");
  assert.equal(permissionPolicyFromEnv({}).approveAll, false);
});

test("usage comes from the prompt response, normalized once", async () => {
  const adapter = new FlotillaAcpxAdapter({ runtime: fakeRuntime(), manifest, log: quiet, env: {} });
  await adapter.createSession({ profile: "claude-code" });
  const turn = await adapter.sendPrompt("acpx-1", [{ type: "text", text: "hello " }, { type: "text", text: "world" }], { timeoutMs: 5_000 });
  assert.equal(turn.stopReason, "end_turn");
  assert.deepEqual(turn.usage, { inputTokens: 30, outputTokens: 12, totalTokens: 42, source: "usage.totalTokens" });
  assert.equal(turn.usageSource, "usage.totalTokens");

  const derived = usageFromPromptResponse({ usage: { input_tokens: 7, output_tokens: 3 } });
  assert.deepEqual(derived, { inputTokens: 7, outputTokens: 3, totalTokens: 10, source: "usage.input+output" });
  assert.equal(usageFromPromptResponse({}), null);
  assert.equal(usageFromPromptResponse({ usage: { total_tokens: 99 } }).totalTokens, 99);
});

test("a cancelled prompt is reported as cancelled, not as empty output", async () => {
  const adapter = new FlotillaAcpxAdapter({
    runtime: fakeRuntime({ promptResponse: { stopReason: "cancelled", text: "" } }),
    manifest,
    log: quiet,
    env: {},
  });
  await adapter.createSession({ profile: "claude-code" });
  const turn = await adapter.sendPrompt("acpx-1", "hold");
  assert.equal(turn.cancelled, true);
  assert.equal(turn.usage, null);
});

test("resume without a saved acp session id refuses (no silent session/new)", async () => {
  const adapter = new FlotillaAcpxAdapter({ runtime: fakeRuntime(), manifest, log: quiet, env: {} });
  // A session the adapter never created has no tracked id either.
  await assert.rejects(
    () => adapter.resume("never-seen", { acpSessionId: null, preferences: {} }),
    (e) => e instanceof SessionResumeRequiredError && e.code === "SESSION_RESUME_REQUIRED" && e.reason === "no_acp_session_id",
  );
});

test("a runtime without resume refuses, naming the missing capability", async () => {
  const adapter = new FlotillaAcpxAdapter({ runtime: fakeRuntime({ resume: false }), manifest, log: quiet, env: {} });
  await adapter.createSession({ profile: "claude-code" });
  await assert.rejects(
    () => adapter.resume("acpx-1", { acpSessionId: "acp-1" }),
    (e) => e.reason === "runtime_has_no_resume" && /must not be recreated silently/.test(e.message),
  );
});

test("a rejected resume round-trip keeps the cause and refuses to fall back", async () => {
  const adapter = new FlotillaAcpxAdapter({ runtime: fakeRuntime({ resumeThrows: "unknown session acp-1" }), manifest, log: quiet, env: {} });
  await adapter.createSession({ profile: "claude-code" });
  await assert.rejects(
    () => adapter.resume("acpx-1", { acpSessionId: "acp-1" }),
    (e) => e.reason === "resume_rejected" && /unknown session acp-1/.test(e.message) && e.cause instanceof Error,
  );
});

test("a successful resume replays the saved preference set", async () => {
  const runtime = fakeRuntime();
  const adapter = new FlotillaAcpxAdapter({ runtime, manifest, log: quiet, env: {} });
  const created = await adapter.createSession({ profile: "claude-code" });
  const resumed = await adapter.resume(created.sessionId, {
    acpSessionId: created.acpSessionId,
    preferences: { mode: "code", model: "claude-sonnet-4-5" },
  });
  assert.equal(resumed.resumed, true);
  assert.deepEqual(resumed.replayed, ["mode", "model"]);
  assert.deepEqual(runtime.calls.resume[0], { sessionId: "acpx-1", acpSessionId: "acp-1", cwd: null });
  assert.deepEqual(runtime.calls.mode[0], { sessionId: "acpx-1", mode: "code" });
  assert.deepEqual(runtime.calls.config[0], { sessionId: "acpx-1", key: "model", value: "claude-sonnet-4-5" });
});

test("subscribeEvents always hands back a callable unsubscribe", () => {
  const runtime = fakeRuntime();
  const adapter = new FlotillaAcpxAdapter({ runtime, manifest, log: quiet, env: {} });
  const unsub = adapter.subscribeEvents("acpx-1", () => {});
  assert.equal(typeof unsub, "function");
  unsub();
  assert.deepEqual(runtime.calls.subscribe, ["acpx-1", "unsub:acpx-1"]);

  // A runtime that forgets to return one still yields a safe no-op.
  const bare = fakeRuntime();
  bare.subscribe = () => undefined;
  const safe = new FlotillaAcpxAdapter({ runtime: bare, manifest, log: quiet, env: {} }).subscribeEvents("s", () => {});
  assert.equal(typeof safe, "function");
  assert.doesNotThrow(() => safe());
});

test("an injected journal survives a restart: a fresh adapter reads back both sessions' acp ids", async () => {
  const store = createMemoryStore();
  const key = sessionKey({ tenantId: "t", cellId: "c", taskAddress: "d|s|run-14|turn-1" });
  const journal = createSessionJournal({ store, key });
  const first = new FlotillaAcpxAdapter({ runtime: fakeRuntime(), manifest, log: quiet, env: {}, journal });
  const a = await first.createSession({ profile: "claude-code", cwd: "/work/a" });
  const b = await first.createSession({ profile: "doubao", cwd: "/work/b" });

  // Simulate a process restart: new adapter (empty #sessions), same journal/store.
  const restarted = new FlotillaAcpxAdapter({ runtime: fakeRuntime(), manifest, log: quiet, env: {}, journal });
  const readA = await restarted.getSession(a.sessionId);
  const readB = await restarted.getSession(b.sessionId);
  // acp ids are per-context; the task-level metadata is one record (last write wins).
  assert.equal(readA.acpSessionId, "acp-1");
  assert.equal(readB.acpSessionId, "acp-2");
  assert.equal(readB.recordId, "rec-2");
  assert.equal(readB.profile, "doubao");
  assert.equal(readB.cwd, "/work/b");
  const stored = await store.getSession(key);
  assert.deepEqual(stored.preferences.acpSessions, { [a.sessionId]: "acp-1", [b.sessionId]: "acp-2" });

  // A restart also resumes from the journal without an explicit acpSessionId.
  const resumed = await restarted.resume(b.sessionId, { preferences: {} });
  assert.equal(resumed.acpSessionId, "acp-2");

  // The store + key spelling builds the same journal lazily (no better-sqlite3 here).
  const viaStore = new FlotillaAcpxAdapter({ runtime: fakeRuntime(), manifest, log: quiet, env: {}, store, key });
  assert.equal((await viaStore.getSession(b.sessionId))?.acpSessionId, "acp-2");
});

test("the BYOK channel really reaches a CHILD process, and nothing else does", () => {
  // task 5.3, verified for real: spawn a child that prints its own env keys,
  // give it exactly what the adapter would hand acpx, and check the subset.
  const env = credentialEnvFor(manifest, "doubao", {
    ACPX_AUTH_ANTHROPIC: "sk-child-ok",
    ACPX_AUTH_OPENAI: "sk-not-declared",
    HOME: "/root",
    PATH: process.env.PATH,
  });
  assert.deepEqual(Object.keys(env.injected), ["ACPX_AUTH_ANTHROPIC"], "only declared keys are injected");

  const child = spawnSync(
    process.execPath,
    ["-e", "process.stdout.write(JSON.stringify(Object.keys(process.env).filter((k) => k.startsWith('ACPX_AUTH_')).sort()))"],
    { env: { PATH: process.env.PATH, ...env.injected }, encoding: "utf8" },
  );
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout), ["ACPX_AUTH_ANTHROPIC"]);
  // The undeclared sibling key never left the parent.
  assert.ok(!child.stdout.includes("ACPX_AUTH_OPENAI"));
});
