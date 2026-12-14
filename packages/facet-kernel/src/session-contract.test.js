// ── Kernel session runtime: contract test — ONE assertion set, no harness branch
//
//   node --test packages/facet-kernel/src/session-contract.test.js
//
// facet-kernel-session-runtime 2.2 / 3.3 / 5.1: the kernel layer must produce a
// real turn through ANY registered harness under the SAME contract assertions
// (a returned text, a settled stopReason, no session left behind), with no
// `if (harness === ...)` in the assertions themselves.
//
// Two halves, on purpose:
//   · unit half (always runs): the contract assertions themselves prove they
//     DISCRIMINATE — a silent adapter, an empty text and a leaking session each
//     fail the same assertion set. A green-only contract would pin nothing.
//   · real half (env-gated, `FACET_CONTRACT_REAL=1`): a real `claude-code-acp`
//     turn and a real dsh turn run through createSession + the SAME assertions.
//     The gate is a LIVE ROUND TRIP (real provider via the agent's own env), so
//     it cannot run in the dispatch sandbox; the honest default is skip, never
//     a fake pass.
//
// The ACP half needs: the claude ACP adapter on PATH or in the local catalog,
// and claude's own credentials (CLAUDE_CODE_EXECUTABLE + its settings env).
// The dsh half needs the dsh profile bundle + a provider (resolveProviderEnv).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createHarnessRegistry } from "./harness.js";
import { createSession } from "./session.js";
import { materializeDshProfile, DSH_PROFILE_BUNDLE } from "./index.js";

const REAL = process.env.FACET_CONTRACT_REAL === "1";

// ── The contract: identical assertions for every harness ────────────────────
// Returns a promise; throws (fails) with a named reason when the contract is
// violated. `ctx.makeSession()` must yield { session, stop }.
async function assertTurnContract(makeSession, { prompt = "Reply with exactly: CONTRACT_OK", needle = "CONTRACT_OK" } = {}) {
  const { session, stop } = await makeSession();
  let result;
  try {
    result = await session.turn(prompt);
  } finally {
    // stop() is part of the contract: a turn that leaves an adapter running is
    // a leak, and the assertions must not depend on the turn having succeeded.
    await stop();
  }
  assert.equal(typeof result, "object", "turn must resolve to an object");
  assert.equal(typeof result.text, "string", "turn.text must be a string");
  assert.ok(result.text.includes(needle), `turn.text must contain ${JSON.stringify(needle)} (got ${JSON.stringify(result.text).slice(0, 120)})`);
  assert.equal(typeof result.stopReason, "string", "turn.stopReason must be a string");
  assert.notEqual(result.stopReason, "unknown", "turn must settle a real stopReason, not 'unknown'");
}

function fakeAdapter({ text = "CONTRACT_OK", stopReason = "end_turn", leak = false } = {}) {
  return {
    name: "fake",
    async start() {},
    async turn() { return { text, stopReason, usage: {} }; },
    async stop() { if (leak) throw new Error("leaked: stop() was not the end"); },
    pid: () => 4242,
    capabilities: () => ({}),
  };
}

function fakeSession(adapterOpts) {
  const registry = createHarnessRegistry({ adapters: { fake: () => fakeAdapter(adapterOpts) } });
  const session = createSession({ harness: registry, key: "fake", provider: { baseUrl: "http://fake", apiKey: "k", model: "fake-model" } });
  return { session, stop: () => session.stop() };
}

// ── Unit half: the assertions discriminate (negative controls) ──────────────
test("contract: a real-looking fake turn PASSES the assertion set", async () => {
  await assertTurnContract(async () => fakeSession({ text: "CONTRACT_OK", stopReason: "end_turn" }));
});

test("contract: empty text FAILS (absence of work must not pass)", async () => {
  await assert.rejects(assertTurnContract(async () => fakeSession({ text: "", stopReason: "end_turn" })), /must contain/);
});

test("contract: an 'unknown' stopReason FAILS (an unsettled turn is not a turn)", async () => {
  await assert.rejects(assertTurnContract(async () => fakeSession({ text: "CONTRACT_OK", stopReason: "unknown" })), /stopReason/);
});

test("contract: a leaking adapter FAILS through stop()", async () => {
  await assert.rejects(assertTurnContract(async () => fakeSession({ text: "CONTRACT_OK", stopReason: "end_turn", leak: true })), /leaked/);
});

// ── Real half: ACP (2.2 / 5.1) — same assertions, real agent ────────────────
test("real ACP: claude-code-acp runs one turn through createSession (env-gated)", { skip: !REAL && "set FACET_CONTRACT_REAL=1 (needs a live ACP agent + credentials)" }, async () => {
  const cwd = mkdtempSync(join(tmpdir(), "facet-contract-acp-"));
  try {
    const { AcpHarnessAdapter } = await import(
      pathToFileURL(join(import.meta.dirname, "../../../agent-runner/harness/acp.js")).href
    );
    const { localAcpSpawnSpec } = await import(
      pathToFileURL(join(import.meta.dirname, "../../../server/acp-local-harnesses.js")).href
    );
    const spec = localAcpSpawnSpec("claude", { cwd });
    assert.ok(spec?.command, "claude ACP spawn spec must resolve (install @agentclientprotocol/claude-agent-acp)");
    const adapters = {};
    const registry = createHarnessRegistry({
      adapters: {
        acp: () => new AcpHarnessAdapter({
          key: "contract-acp",
          spawnSpec: { command: spec.command, args: spec.args ?? [], cwd, env: spec.env ?? {} },
          log: { warn() {}, info() {}, debug() {} },
        }),
      },
    });
    adapters.acp = true;
    await assertTurnContract(async () => {
      const session = createSession({ harness: registry, key: "acp", provider: { baseUrl: "http://agent", apiKey: "agent-env", model: "agent-env" } });
      return { session, stop: () => session.stop() };
    });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

// ── Real half: dsh (3.3) — SAME assertions, no harness branch ───────────────
// Needs TWO gates: the shared FACET_CONTRACT_REAL AND a working dsh route
// credential. Without the latter the runtime starts (handshake green) and the
// turn is EMPTY — "model unavailable or refused", which is exactly the honest
// failure this asserts against; skipping here keeps a missing credential from
// reading as a contract violation.
const REAL_DSH = REAL && Boolean(process.env.DSH_BASE_URL && process.env.DSH_API_KEY);
test("real dsh: one turn through createSession, same contract (env-gated)", { skip: !REAL_DSH && "set FACET_CONTRACT_REAL=1 + DSH_BASE_URL/DSH_API_KEY (dsh route credential)" }, async () => {
  const cwd = mkdtempSync(join(tmpdir(), "facet-contract-dsh-"));
  try {
    const home = mkdtempSync(join(tmpdir(), "facet-contract-dsh-home-"));
    try {
      materializeDshProfile({ home, bundle: DSH_PROFILE_BUNDLE });
      // REAL dsh: the SAME host seam facet chat uses (dsh-sdk-client transport +
      // the kernel's createDshAdapterFactory). No in-process stub here — a stub
      // would only re-prove the assertions, not that a provider-served dsh turn
      // satisfies them.
      const { HarnessClient } = await import("@deepseek-ai/dsh-sdk-client");
      const { dshClientRuntime } = await import(
        pathToFileURL(join(import.meta.dirname, "../../../lib/dsh-client-launch.js")).href
      );
      const { createDshAdapterFactory } = await import("./dsh.js");
      const profile = materializeDshProfile({ home, bundle: DSH_PROFILE_BUNDLE });
      const { createRequire } = await import("node:module");
      const req = createRequire(import.meta.url);
      const dshPkgFile = req.resolve("@deepseek-ai/dsh/package.json");
      const modulesDir = join(dshPkgFile, "..", "..", "..");
      const dshBin = join(modulesDir, "@deepseek-ai", "dsh", "lib", "bin.js");
      const quiet = { warn() {}, error() {}, info() {}, log() {} };
      const clientFactory = ({ args, cwd: spawnCwd, env: specEnv }) => {
        const client = new HarnessClient(
          {},
          dshClientRuntime({ command: process.execPath, args: [dshBin, ...args], cwd: spawnCwd, env: specEnv, requestTimeoutMs: 90_000, shutdownTimeoutMs: 5_000, initializeTimeoutMs: 60_000 }),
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
      const registry = createHarnessRegistry({
        adapters: { dsh: createDshAdapterFactory({ clientFactory, log: quiet }) },
      });
      await assertTurnContract(async () => {
        const session = createSession({
          harness: registry,
          key: "dsh",
          spawnSpec: {
            profile: profile.profile,
            patchPaths: profile.patchPaths ?? [],
            cwd,
            // Same route facet chat uses for its built-in dsh: dsh's own
            // provider name, fed by the kernel's DEEPSEEK_* env projection.
            provider: "deepseek-official",
            model: process.env.DSH_MODEL ?? "deepseek-chat",
            env: { ...process.env, DSH_HOME: home },
          },
          provider: { api: "deepseek", baseUrl: process.env.DSH_BASE_URL ?? "http://dsh", apiKey: process.env.DSH_API_KEY ?? "k", model: process.env.DSH_MODEL ?? "deepseek-chat" },
        });
        return { session, stop: () => session.stop() };
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
