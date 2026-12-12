// lane-skip: spawns a real dsh runtime and a local Messages stub (heavy,
// ~10-20s, and CI shards have no stable spawn budget) — run it by name:
//   node --test packages/facet-kernel/src/dsh-contract.test.js
//
// ── dsh harness contract test (facet-kernel-session-runtime 3.3) ─────────────
//
// Boots the KERNEL's own profile (dsh-profile/) on a throwaway DSH home, with
// a host-injected clientFactory and a BYOK provider pointed at a local
// Messages stub, then runs the SHARED turn contract (turn-contract.js) —
// the same assertion set the ACP contract test runs. Nothing in this file
// asserts "it is dsh"; the contract is the session's.

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { HarnessClient } from "@deepseek-ai/dsh-sdk-client";
import { createHarnessRegistry } from "./harness.js";
import { createSession } from "./session.js";
import { createDshAdapterFactory, materializeDshProfile } from "./dsh.js";
import { assertTurnContract } from "./turn-contract.js";
import { dshClientRuntime } from "../../../lib/dsh-client-launch.js";
import { startMessagesStub } from "../scripts/messages-stub.mjs";

const REPO = fileURLToPath(new URL("../../../", import.meta.url));
const DSH_BIN = join(REPO, "node_modules", "@deepseek-ai", "dsh", "lib", "bin.js");
const MODULES = join(REPO, "node_modules");
const available = existsSync(DSH_BIN);
const STUB_TEXT = "Hello from the dsh contract stub.";

// The host side of the seam: spawn policy + process lifecycle only. The
// adapter never sees argv construction or spawn options — this is the same
// clientFactory shape the host runner injects.
function makeClientFactory(baseEnv) {
  return ({ args, cwd, env }) => {
    const client = new HarnessClient(
      {},
      dshClientRuntime({
        command: process.execPath,
        args: [DSH_BIN, ...args],
        cwd,
        env: { ...baseEnv, ...env },
        requestTimeoutMs: 90_000,
        shutdownTimeoutMs: 5_000,
        initializeTimeoutMs: 60_000,
      }),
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
}

test("dsh: session runs one turn under the shared turn contract", { skip: !available && `dsh runtime not installed at ${DSH_BIN}` }, async () => {
  const home = mkdtempSync(join(tmpdir(), "facet-kernel-dsh-home-"));
  const work = mkdtempSync(join(tmpdir(), "facet-kernel-dsh-work-"));
  // A clean HOME too: the turn must not need anything from the machine's
  // ~/.dsh (the 壹座-private home dependency this profile extraction removed).
  const cleanHome = mkdtempSync(join(tmpdir(), "facet-kernel-dsh-userhome-"));
  const stub = await startMessagesStub({ text: STUB_TEXT, model: "deepseek-flash" });
  let session = null;
  try {
    // 3.1: the kernel's own profile scaffold, materialized into a host home.
    const { profile } = materializeDshProfile({ home, name: "facet-kernel", modulesDir: MODULES });

    // 3.2: the host injects the transport; the kernel supplies the adapter.
    // `adapter` tracks the LIVE instance (createSession builds one throwaway
    // for capability reporting, then a fresh one for the lifecycle).
    let adapter = null;
    const base = createDshAdapterFactory({ clientFactory: makeClientFactory({ DSH_HOME: home, HOME: cleanHome }) });
    const registry = createHarnessRegistry({ adapters: { dsh: (options) => (adapter = base(options)) } });
    const liveAdapter = {
      get activeTurns() { return adapter?.activeTurns ?? 0; },
      pid: () => adapter?.pid?.() ?? null,
    };

    // BYOK first-class: the credential names the wire protocol, so baseUrl +
    // apiKey reach the child as DEEPSEEK_BASE_URL / DEEPSEEK_API_KEY.
    session = createSession({
      harness: registry,
      key: "dsh",
      spawnSpec: {
        profile,
        cwd: work,
        provider: "deepseek-official",
        model: "deepseek-flash",
        env: { DSH_SYSTEM_PROMPT: "You are a concise verification agent." },
      },
      provider: { api: "deepseek", baseUrl: stub.url, apiKey: "sk-byok-stub", model: "deepseek-flash" },
    });

    // The contract — identical to the ACP path (turn-contract.js).
    const result = await assertTurnContract({ session, adapter: liveAdapter, key: "dsh", prompt: "say hi", expectText: STUB_TEXT });

    // Harness-specific evidence, AFTER the contract: the provider injection
    // seam really carried the turn to the local stub (no other endpoint).
    assert.ok(stub.requests.length >= 1, "the stub served the turn");
    const served = stub.requests.filter((r) => /\/v1\/messages(\?|$)/.test(r.url));
    assert.ok(served.length >= 1, "the turn went to the Messages endpoint");
    assert.equal(served[0].auth, "x-api-key", "the BYOK apiKey reached the child (DEEPSEEK_API_KEY → x-api-key)");
    assert.equal(result.stopReason, "complete");
    console.log(`[dsh-contract] ok: ${JSON.stringify(result.text)} (stopReason=${result.stopReason}, stub requests=${stub.requests.length})`);
  } finally {
    if (session) await session.stop().catch(() => {});
    await stub.close();
    rmSync(home, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
    rmSync(cleanHome, { recursive: true, force: true });
  }
});
