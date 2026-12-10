#!/usr/bin/env node
// flotilla-doubao-real-gun.mjs — the real-machine gun for the doubao profile
// (openspec: flotilla-multi-device-session-layer, task 5.2).
//
//   node scripts/flotilla-doubao-real-gun.mjs \
//     --agent 'doubao acp serve' -s test-task --timeout 60 "读取 CPI_YOY @ 2024-02-01"
//
// What it proves, in order (each step prints its own line, and the whole run
// exits non-zero on the first failure):
//   ① acpx starts the doubao process (acpx/runtime; the argv is the manifest's
//      extension entry, exactly `doubao acp serve`)
//   ② the ACP handshake succeeds (initialize → session/new returns a session)
//   ③ the turn returns REAL data (assistant text is non-empty; the CPI question
//      is the same double-readable probe the rig uses: direct= vs turn=)
//   ④ exit 0 with a machine-readable evidence line
//
// It is DELIBERATELY not run by CI: it needs a host with @bytedance/doubao-cli
// and ACPX_AUTH_* BYOK credentials. `--print-plan` prints what it WOULD launch
// and exits 0 without contacting anything — that mode is safe everywhere and is
// what a blocked environment should use.
//
// Env: ACPX_AUTH_* (BYOK), FLOTILLA_TENANT_ID / FLOTILLA_CELL_ID (required for
// the session identity), FLOTILLA_DB (sqlite session store).

import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";

import {
  FlotillaAcpxAdapter,
  SessionResumeRequiredError,
  createSessionJournal,
  createSqliteStore,
  credentialEnvFor,
  loadFlotillaManifest,
  openAcpxRuntime,
  profileArgvString,
  resolveProfile,
  sessionKey,
} from "../agent-runner/flotilla/index.mjs";

function parseArgs(argv) {
  const opts = { agent: null, session: "test-task", timeout: 60, prompt: null, printPlan: false, profile: null, db: process.env.FLOTILLA_DB ?? null };
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--agent") opts.agent = argv[++i] ?? null;
    else if (a === "-s" || a === "--session") opts.session = argv[++i] ?? opts.session;
    else if (a === "--timeout") opts.timeout = Number(argv[++i] ?? opts.timeout);
    else if (a === "--profile") opts.profile = argv[++i] ?? null;
    else if (a === "--db") opts.db = argv[++i] ?? null;
    else if (a === "--print-plan") opts.printPlan = true;
    else if (a === "--help" || a === "-h") opts.help = true;
    else rest.push(a);
  }
  opts.prompt = rest.join(" ").trim() || null;
  return opts;
}

function usage() {
  console.log(`usage: node scripts/flotilla-doubao-real-gun.mjs [--agent '<argv>'] [-s name] [--timeout 60] [--profile doubao] [--print-plan] "<prompt>"`);
}

const fail = (code, message, extra = {}) => {
  console.error(JSON.stringify({ ok: false, code, error: message, ...extra }));
  process.exit(2);
};

const opts = parseArgs(process.argv.slice(2));
if (opts.help) {
  usage();
  process.exit(0);
}

const manifest = loadFlotillaManifest();
const profileName = opts.profile ?? (opts.agent ? null : "doubao");

// `--agent '<argv>'` is the acpx escape hatch; the manifest is the default so a
// bare run and a hand-typed run cannot diverge silently.
let profile = null;
let argv = null;
if (opts.agent) {
  argv = opts.agent.split(/\s+/).filter(Boolean);
  profile = { name: opts.agent, builtin: false, argv, credentialEnv: manifest.extensions?.doubao?.credentialEnv ?? [] };
} else {
  profile = resolveProfile(manifest, profileName);
  argv = profile.argv;
  if (!argv) fail("FLOTILLA_PROFILE_HAS_NO_ARGV", `profile '${profile.name}' is an acpx built-in; this gun only exercises the --agent escape hatch`);
}

const cred = credentialEnvFor(manifest, opts.agent ? "doubao" : profile.name, process.env);
const plan = {
  acpxVersion: manifest.acpx.version,
  profile: profile.name,
  agentArgv: argv.join(" "),
  session: opts.session,
  cwd: process.cwd(),
  timeoutSec: opts.timeout,
  prompt: opts.prompt,
  credentials: { declared: cred.declared, present: Object.keys(cred.injected), missing: cred.missing },
};

if (!opts.prompt) {
  usage();
  fail("FLOTILLA_GUN_PROMPT_REQUIRED", "a prompt is required (the CPI probe is '读取 CPI_YOY @ 2024-02-01')");
}

if (opts.printPlan) {
  // Step 0 only: resolve the launch contract. No process, no network, no claim.
  console.log(JSON.stringify({ ok: true, mode: "print-plan", plan }, null, 2));
  process.exit(0);
}

// ── ① + ②: start acpx, launch the agent, complete the handshake ─────────────
let runtime;
try {
  runtime = await openAcpxRuntime({ manifest, log: console });
} catch (e) {
  fail(e?.code ?? "FLOTILLA_ACPX_UNAVAILABLE", e?.message ?? String(e), { plan });
}
console.log(JSON.stringify({ step: "1-acpx-runtime", ok: true, acpxVersion: runtime.version ?? manifest.acpx.version }));

const adapter = new FlotillaAcpxAdapter({ runtime, manifest, log: console, env: process.env });
const tenantId = process.env.FLOTILLA_TENANT_ID ?? "local";
const cellId = process.env.FLOTILLA_CELL_ID ?? "local";
const taskAddress = `crew|flotilla-gun|${opts.session}|turn#1`;

let journal = null;
let store = null;
try {
  if (opts.db) {
    store = createSqliteStore({ file: opts.db });
    journal = createSessionJournal({ store, key: sessionKey({ tenantId, cellId, taskAddress }) });
  }
} catch (e) {
  console.warn(`[gun] session store unavailable (the gun still proves the wire): ${e?.message || e}`);
}

let session;
const startedAt = Date.now();
try {
  session = await adapter.createSession({ profile: profile.name, cwd: process.cwd(), name: opts.session, env: cred.injected });
  console.log(JSON.stringify({ step: "2-acp-handshake", ok: true, sessionId: session.sessionId, acpSessionId: session.acpSessionId }));
} catch (e) {
  fail("FLOTILLA_HANDSHAKE_FAILED", e?.message ?? String(e), { plan, elapsedMs: Date.now() - startedAt });
}

// ── ③: one real turn, with a hard timeout ───────────────────────────────────
let turn;
try {
  turn = await Promise.race([
    adapter.sendPrompt(session.sessionId, opts.prompt, { env: cred.injected }),
    delay(opts.timeout * 1000).then(() => {
      throw Object.assign(new Error(`turn exceeded ${opts.timeout}s`), { code: "FLOTILLA_TURN_TIMEOUT" });
    }),
  ]);
} catch (e) {
  if (e instanceof SessionResumeRequiredError) fail(e.code, e.message, { reason: e.reason });
  fail(e?.code ?? "FLOTILLA_TURN_FAILED", e?.message ?? String(e), { plan, elapsedMs: Date.now() - startedAt });
}

const text = String(turn.text ?? "").trim();
const evidence = {
  step: "3-real-turn",
  ok: text.length > 0,
  stopReason: turn.stopReason,
  usage: turn.usage,
  textChars: text.length,
  textHead: text.slice(0, 400),
  // The double-readable probe: a real agent answers with a number; the gun does
  // not judge the NUMBER (that is the rig's job), only that text came back.
  elapsedMs: Date.now() - startedAt,
};

if (journal) {
  try {
    await journal.write(opts.session, { acpSessionId: session.acpSessionId, cwd: process.cwd() });
    evidence.flotillaSession = { sessionId: journal.flotillaSessionId, taskAddress };
  } catch { /* the store is observability here, not the proof */ }
}

if (!evidence.ok) {
  fail("FLOTILLA_EMPTY_TURN", "the agent returned no assistant text (empty turn is the silent failure shape)", { plan, evidence });
}

console.log(JSON.stringify(evidence));
console.log(JSON.stringify({ step: "4-exit", ok: true, exitCode: 0 }));
if (store) store.close();
process.exit(0);
