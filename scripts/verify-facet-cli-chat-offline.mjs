#!/usr/bin/env node
// ── verify-facet-cli-chat-offline.mjs (facet-cli-local-host 4.1) ─────────────
//
// 4.1 acceptance, executable: a machine with ONLY node and the facet CLI —
// no 壹座 service, no platform credential, no external network, zero external
// harnesses — configures BYOK with `facet provider`, then `facet chat --prompt`
// runs ONE turn and prints text. The only model endpoint that exists is the
// local Messages stub; every external HTTPS attempt dies on a dead proxy; all
// platform env vars are removed before the CLI (and its dsh child) spawn.
//
//   node scripts/verify-facet-cli-chat-offline.mjs
//
// Exit 0 = green; 1 = a named assertion failed.

import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { startMessagesStub } from "../packages/facet-kernel/scripts/messages-stub.mjs";

const REPO = resolve(import.meta.dirname, "..");
const CLI = join(REPO, "facet", "cli", "facet.js");
const STUB_TEXT = "Hello from the local offline stub.";
const BYOK_KEY = "dummy-local-byok-key";

const LOG = (line) => console.log(`[facet-cli-chat-offline] ${line}`);
const PLATFORM_ENV = /^(CIYUAN|DOUBAO|PLATFORM|AGENT_RUNNER|REGISTRY|SEARCH_RELAY|FEISHU|LARK|TCR_|COZE|SUB2API|TOKEN_)/i;

function sanitizedEnv(home, stubUrl) {
  const env = { ...process.env, HOME: home, FACET_HOME: home };
  const removed = [];
  for (const key of Object.keys(env)) {
    if (PLATFORM_ENV.test(key)) {
      delete env[key];
      removed.push(key);
    }
    // Any provider/env path could silently outrank the file under test.
    if (/^FACET_(PROVIDER|LLM_KEY|CREDENTIALS|API_KEY)/.test(key)) {
      delete env[key];
      removed.push(key);
    }
  }
  // Dead proxy: every external HTTPS fails; the local stub is NO_PROXY'd.
  Object.assign(env, {
    HTTP_PROXY: "http://127.0.0.1:1",
    HTTPS_PROXY: "http://127.0.0.1:1",
    ALL_PROXY: "http://127.0.0.1:1",
    NO_PROXY: "127.0.0.1,localhost",
    no_proxy: "127.0.0.1,localhost",
    FACET_BASE: stubUrl,      // even the market URL points at the local stub (404s)
    FACET_REGISTRY: stubUrl,
  });
  return { env, removed };
}

function runCli(args, env) {
  return new Promise((resolvePromise) => {
    const child = execFile(process.execPath, [CLI, ...args], { env, timeout: 180_000 }, (err, stdout, stderr) => {
      resolvePromise({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, stdout, stderr });
    });
    child.stdin?.end();
  });
}

const home = mkdtempSync(join(tmpdir(), "facet-chat-offline-home-"));
const stub = await startMessagesStub({ text: STUB_TEXT, model: "deepseek-flash" });
const { env, removed } = sanitizedEnv(home, stub.url);

try {
  LOG("4.1 — node-only machine: BYOK provider file → one offline chat turn");
  LOG(`node ${process.versions.node} · cli ${CLI}`);
  LOG(`platform env removed before spawn: ${removed.length ? removed.join(", ") : "(none present)"}`);
  LOG(`external network: dead proxy 127.0.0.1:1; only endpoint = local stub ${stub.url}`);

  // Step 1 — `facet provider --base-url ... --api-key ... --model ...`.
  const provider = await runCli(["provider", "--base-url", stub.url, "--api-key", BYOK_KEY, "--model", "deepseek-flash"], env);
  LOG(`step 1: facet provider (exit ${provider.code})`);
  process.stdout.write(provider.stdout + (provider.stderr ? `stderr: ${provider.stderr}` : ""));
  if (provider.code !== 0) throw new Error(`facet provider failed: ${provider.stderr}`);

  const file = join(home, ".facet", "provider.json");
  if (!existsSync(file)) throw new Error(`provider.json was not written at ${file}`);
  const mode = statSync(file).mode & 0o777;
  if (mode !== 0o600) throw new Error(`provider.json mode is ${mode.toString(8)}, expected 600`);
  LOG(`provider.json exists, 0600 (${file})`);

  // Step 2 — `facet chat --prompt "..."` (the acceptance turn).
  const prompt = "say hi from a node-only machine";
  const chat = await runCli(["chat", "--prompt", prompt], env);
  LOG(`step 2: facet chat --prompt ${JSON.stringify(prompt)} (exit ${chat.code})`);
  process.stdout.write(chat.stdout);
  if (chat.stderr) process.stdout.write(`stderr: ${chat.stderr}`);
  if (chat.code !== 0) throw new Error(`facet chat failed: ${chat.stderr}`);

  // Evidence: the text came back, BYOK was the tier, the stub served the model
  // request, and the credential actually rode along.
  if (!chat.stdout.includes(STUB_TEXT)) throw new Error("the turn did not return the stub's text");
  if (!chat.stdout.includes("tier=request")) throw new Error("BYOK was not the resolving tier");
  const served = stub.requests.filter((r) => /\/v1\/messages(\?|$)/.test(r.url ?? ""));
  if (served.length < 1) throw new Error(`no model request reached the local stub (requests: ${JSON.stringify(stub.requests)})`);
  if (served.some((r) => r.auth !== "x-api-key")) throw new Error("a model request carried no BYOK credential");
  for (const r of stub.requests) LOG(`stub ← ${r.method} ${r.url} (auth=${r.auth}, ${r.bodyBytes}B)`);
  const other = stub.requests.filter((r) => !/\/v1\/messages(\?|$)/.test(r.url ?? ""));
  if (other.length) LOG(`note: ${other.length} non-model route(s) answered 404 — no platform route was needed for the turn`);
  LOG(`model requests served locally: ${served.length} — no platform contact (no reachable external endpoint)`);

  // Session state lives under the user root.
  const state = join(home, ".facet", "chat");
  if (!existsSync(join(state, "dsh", "profiles", "facet-chat"))) throw new Error("session state (dsh home) not under ~/.facet/chat");
  LOG(`session state under user root: ${state}`);

  LOG("PASS — 4.1: provider → chat --prompt, one turn, BYOK only, offline, no platform");
} catch (err) {
  LOG(`FAIL: ${err?.message || err}`);
  process.exitCode = 1;
} finally {
  await stub.close();
  rmSync(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
}
