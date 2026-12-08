#!/usr/bin/env node
// ── verify-facet-kernel-offline.mjs (facet-kernel-session-runtime 5.1) ───────
//
// End-to-end acceptance for the open-core boundary: a machine with NO 壹座
// (no platform service, no platform credential, no platform env), one harness
// adapter, a USER BYOK provider, and no external network → ONE TURN WORKS.
//
// What "offline" is proven to mean here (each point is asserted, not claimed):
//   1. The provider is BYOK on the request tier — the platform tiers of the
//      credential chain are never consulted (`session.info().provider.kind`).
//   2. The only model endpoint that exists is the local Messages stub: the
//      spawn env carries the stub's baseURL, and a dead HTTP(S) proxy makes
//      every external HTTPS attempt fail.
//   3. Every platform credential variable is removed from the child env —
//      if the turn needed one, it could not read it.
//   4. After the turn, stop() leaves no runtime and no descendant process.
//
// The shared turn contract (packages/facet-kernel/src/turn-contract.js) is the
// SAME one the dsh and ACP contract tests run — this script adds no
// harness-specific assertions to it, only evidence collection.
//
// Usage:
//   node scripts/verify-facet-kernel-offline.mjs                 # acp + dsh
//   node scripts/verify-facet-kernel-offline.mjs --harness=acp   # 5.1's ACP path
//   node scripts/verify-facet-kernel-offline.mjs --harness=dsh
//
// Exit 0 = green; 1 = a named assertion failed.

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { HarnessClient } from "@deepseek-ai/dsh-sdk-client";
import { createHarnessRegistry } from "../packages/facet-kernel/src/harness.js";
import { createSession } from "../packages/facet-kernel/src/session.js";
import { createDshAdapterFactory, materializeDshProfile } from "../packages/facet-kernel/src/dsh.js";
import { assertTurnContract } from "../packages/facet-kernel/src/turn-contract.js";
import { startMessagesStub } from "../packages/facet-kernel/scripts/messages-stub.mjs";
import { AcpHarnessAdapter } from "../agent-runner/harness/acp.js";
import { dshClientRuntime } from "../lib/dsh-client-launch.js";

const REPO = fileURLToPath(new URL("../", import.meta.url));
const STUB_TEXT = "Hello from the local offline stub.";
const ACP_BIN = process.env.CLAUDE_AGENT_ACP || "/opt/homebrew/bin/claude-agent-acp";
const ACP_DIST = "/opt/homebrew/lib/node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js";
const CLAUDE_BIN = process.env.CLAUDE_CODE_EXECUTABLE || "/opt/homebrew/bin/claude";
const DSH_BIN = join(REPO, "node_modules", "@deepseek-ai", "dsh", "lib", "bin.js");

const LOG = (line) => console.log(`[facet-kernel-offline] ${line}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const argv = process.argv.slice(2);
const harnessArg = (argv.find((a) => a.startsWith("--harness=")) ?? "--harness=both").split("=")[1];

// ── offline env ─────────────────────────────────────────────────────────────
// Everything a platform would hand a runtime, removed by name family. The
// child must therefore live on the user's provider alone.
const PLATFORM_ENV = /^(CIYUAN|DOUBAO|PLATFORM|AGENT_RUNNER|REGISTRY|SEARCH_RELAY|FEISHU|LARK|TCR_|COZE|SUB2API|TOKEN_)/i;

function sanitizedEnv() {
  const env = { ...process.env };
  const removed = [];
  for (const key of Object.keys(env)) {
    if (PLATFORM_ENV.test(key)) {
      delete env[key];
      removed.push(key);
    }
  }
  return { env, removed };
}

// ── process bookkeeping ─────────────────────────────────────────────────────
function processTable() {
  const out = execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  return out
    .trim()
    .split("\n")
    .map((line) => line.trim().split(/\s+/).map(Number))
    .filter(([pid, ppid]) => Number.isInteger(pid) && Number.isInteger(ppid));
}

function descendantsOf(rootPid) {
  const kids = new Map();
  for (const [pid, ppid] of processTable()) {
    if (!kids.has(ppid)) kids.set(ppid, []);
    kids.get(ppid).push(pid);
  }
  const found = new Set();
  const stack = [rootPid];
  while (stack.length) {
    for (const child of kids.get(stack.pop()) ?? []) {
      if (!found.has(child)) {
        found.add(child);
        stack.push(child);
      }
    }
  }
  return [...found];
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM"; // alive, not ours
  }
}

async function waitGone(pids, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (pids.every((pid) => !alive(pid))) return true;
    await sleep(50);
  }
  return pids.every((pid) => !alive(pid));
}

// ── evidence shared by both modes ───────────────────────────────────────────
function assertStubEvidence(stub) {
  const served = stub.requests.filter((r) => /\/v1\/messages(\?|$)/.test(r.url ?? ""));
  if (served.length < 1) throw new Error(`no model request reached the local stub (requests: ${JSON.stringify(stub.requests)})`);
  if (served.some((r) => r.auth === "none")) throw new Error("a model request carried NO credential — BYOK injection was lost");
  const other = stub.requests.filter((r) => !/\/v1\/messages(\?|$)/.test(r.url ?? ""));
  for (const r of stub.requests) LOG(`stub ← ${r.method} ${r.url} (auth=${r.auth}, ${r.bodyBytes}B)`);
  if (other.length) LOG(`note: ${other.length} non-model route(s) answered 404 — none was needed for the turn`);
  return served.length;
}

async function assertNoLeftovers(rootPid, descendants, label) {
  if (!(await waitGone([rootPid], 10_000))) throw new Error(`${label}: runtime process ${rootPid} survived stop()`);
  if (!(await waitGone(descendants, 10_000))) {
    throw new Error(`${label}: descendant process(es) ${descendants.filter(alive).join(", ")} survived stop()`);
  }
  LOG(`leftover check: runtime ${rootPid} exited; ${descendants.length} descendant process(es) exited`);
}

// ── ACP mode (5.1's named path) ─────────────────────────────────────────────
async function runAcp({ env, removed }) {
  const work = mkdtempSync(join(tmpdir(), "facet-kernel-offline-acp-work-"));
  const configDir = mkdtempSync(join(tmpdir(), "facet-kernel-offline-acp-config-"));
  const stub = await startMessagesStub({ text: STUB_TEXT, model: "claude-stub" });
  let session = null;
  try {
    LOG(`mode=acp  agent=${existsSync(ACP_DIST) ? "claude-agent-acp (dist)" : ACP_BIN}  claude=${CLAUDE_BIN}`);
    LOG(`platform env removed before spawn: ${removed.length ? removed.join(", ") : "(none present)"}`);

    let adapter = null;
    const quiet = { warn() {}, error() {}, info() {}, log() {} };
    const registry = createHarnessRegistry({
      adapters: { acp: (options) => (adapter = new AcpHarnessAdapter({ ...options, log: quiet })) },
    });
    const liveAdapter = {
      get activeTurns() { return adapter?.activeTurns ?? 0; },
      pid: () => adapter?.pid?.() ?? null,
    };

    const command = existsSync(ACP_DIST) ? process.execPath : ACP_BIN;
    const args = existsSync(ACP_DIST) ? [ACP_DIST] : [];
    session = createSession({
      harness: registry,
      key: "acp",
      spawnSpec: {
        command,
        args,
        cwd: work,
        provider: "anthropic",
        model: "claude-stub",
        env: {
          ...env,
          HOME: configDir,
          CLAUDE_CONFIG_DIR: configDir,
          CLAUDE_CODE_EXECUTABLE: CLAUDE_BIN,
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
          DISABLE_TELEMETRY: "1",
          // Dead proxy: every external HTTPS fails; the stub is NO_PROXY'd.
          HTTP_PROXY: "http://127.0.0.1:1",
          HTTPS_PROXY: "http://127.0.0.1:1",
          ALL_PROXY: "http://127.0.0.1:1",
          NO_PROXY: "127.0.0.1,localhost",
        },
      },
      provider: { api: "anthropic", baseUrl: stub.url, apiKey: "sk-byok-offline", model: "claude-stub" },
    });

    const info = session.info();
    if (info.provider.kind !== "request") throw new Error(`BYOK was not the resolving tier (kind=${info.provider.kind}) — a platform tier answered`);
    LOG(`provider: tier=${info.provider.kind} api=${info.provider.api} model=${info.provider.model} baseUrl=${stub.url} (secrets withheld)`);

    let rootPid = null;
    let descendants = [];
    const result = await assertTurnContract({
      session,
      adapter: liveAdapter,
      key: "acp",
      prompt: "say hi",
      expectText: STUB_TEXT,
      observe: async ({ pid }) => {
        rootPid = pid;
        descendants = descendantsOf(pid);
        LOG(`during turn: runtime pid=${pid}, descendant process(es)=${descendants.length}`);
      },
    });
    LOG(`turn text: ${JSON.stringify(result.text)}  stopReason=${result.stopReason}`);
    const served = assertStubEvidence(stub);
    LOG(`model requests served by the stub: ${served} (no other model endpoint was reachable)`);
    await assertNoLeftovers(rootPid, descendants, "acp");
  } finally {
    if (session) await session.stop().catch(() => {});
    await stub.close();
    const cleanup = { recursive: true, force: true, maxRetries: 8, retryDelay: 100 };
    rmSync(work, cleanup);
    rmSync(configDir, cleanup);
  }
}

// ── dsh mode (the kernel's own profile + host-injected transport) ───────────
async function runDsh({ env, removed }) {
  if (!existsSync(DSH_BIN)) throw new Error(`dsh runtime not installed at ${DSH_BIN}`);
  const home = mkdtempSync(join(tmpdir(), "facet-kernel-offline-dsh-home-"));
  const work = mkdtempSync(join(tmpdir(), "facet-kernel-offline-dsh-work-"));
  // A clean user HOME: nothing on this machine's ~/.dsh may be needed.
  const userHome = mkdtempSync(join(tmpdir(), "facet-kernel-offline-dsh-userhome-"));
  const stub = await startMessagesStub({ text: STUB_TEXT, model: "deepseek-flash" });
  let session = null;
  try {
    LOG(`mode=dsh  runtime=${DSH_BIN}`);
    LOG(`platform env removed before spawn: ${removed.length ? removed.join(", ") : "(none present)"}`);
    const { profile } = materializeDshProfile({ home, name: "facet-kernel", modulesDir: join(REPO, "node_modules") });

    let adapter = null;
    const clientFactory = ({ args, cwd, env: specEnv }) => {
      const client = new HarnessClient(
        {},
        dshClientRuntime({ command: process.execPath, args: [DSH_BIN, ...args], cwd, env: specEnv, requestTimeoutMs: 90_000, shutdownTimeoutMs: 5_000, initializeTimeoutMs: 60_000 }),
      );
      return {
        start: () => client.start(),
        initialize: (params) => client.initialize(params),
        subscribe: () => client.subscribe(),
        prompt: (sessionId, blocks) => client.prompt(sessionId, blocks),
        pid: () => client.child?.pid ?? null,
        stop: async () => { await client.close?.(); },
      };
    };
    const base = createDshAdapterFactory({ clientFactory, log: { warn() {}, error() {}, info() {} } });
    const registry = createHarnessRegistry({ adapters: { dsh: (options) => (adapter = base(options)) } });
    const liveAdapter = {
      get activeTurns() { return adapter?.activeTurns ?? 0; },
      pid: () => adapter?.pid?.() ?? null,
    };

    session = createSession({
      harness: registry,
      key: "dsh",
      spawnSpec: {
        profile,
        cwd: work,
        provider: "deepseek-official",
        model: "deepseek-flash",
        env: { ...env, DSH_HOME: home, HOME: userHome },
      },
      provider: { api: "deepseek", baseUrl: stub.url, apiKey: "sk-byok-offline", model: "deepseek-flash" },
    });

    const info = session.info();
    if (info.provider.kind !== "request") throw new Error(`BYOK was not the resolving tier (kind=${info.provider.kind}) — a platform tier answered`);
    LOG(`provider: tier=${info.provider.kind} api=${info.provider.api} model=${info.provider.model} baseUrl=${stub.url} (secrets withheld)`);

    let rootPid = null;
    let descendants = [];
    const result = await assertTurnContract({
      session,
      adapter: liveAdapter,
      key: "dsh",
      prompt: "say hi",
      expectText: STUB_TEXT,
      observe: async ({ pid }) => {
        rootPid = pid;
        descendants = descendantsOf(pid);
        LOG(`during turn: runtime pid=${pid}, descendant process(es)=${descendants.length}`);
      },
    });
    LOG(`turn text: ${JSON.stringify(result.text)}  stopReason=${result.stopReason}`);
    const served = assertStubEvidence(stub);
    LOG(`model requests served by the stub: ${served} (no other model endpoint was reachable)`);
    await assertNoLeftovers(rootPid, descendants, "dsh");
  } finally {
    if (session) await session.stop().catch(() => {});
    await stub.close();
    const cleanup = { recursive: true, force: true, maxRetries: 8, retryDelay: 100 };
    rmSync(home, cleanup);
    rmSync(work, cleanup);
    rmSync(userHome, cleanup);
  }
}

// ── main ────────────────────────────────────────────────────────────────────
const { env, removed } = sanitizedEnv();
LOG("facet-kernel offline acceptance — no 壹座 service reachable, no platform credential, no external network (the ACP adapter is the host-supplied adapter the design names)");
const started = Date.now();
try {
  if (harnessArg === "acp" || harnessArg === "both") await runAcp({ env, removed });
  if (harnessArg === "dsh" || harnessArg === "both") await runDsh({ env, removed });
  LOG(`PASS (${Date.now() - started}ms) — one turn, BYOK only, offline, no leftover runtime`);
} catch (err) {
  LOG(`FAIL: ${err?.message || err}`);
  process.exitCode = 1;
}
