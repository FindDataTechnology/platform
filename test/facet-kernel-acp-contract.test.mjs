// ── ACP harness contract test (facet-kernel-session-runtime 3.3) ─────────────
//
// The ACP half of the SAME contract the dsh test runs (turn-contract.js):
// real claude-agent-acp, a BYOK provider pointed at a local Messages stub,
// one turn, no leftover runtime. This file only differs in how the host
// supplies its adapter and its isolated config — the assertions are shared,
// so the two harnesses can never silently drift apart.
//
// Skips (not fails) where the ACP agent or the Claude CLI is not installed:
// CI runners have neither.

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AcpHarnessAdapter } from "../agent-runner/harness/acp.js";
import { createHarnessRegistry } from "../packages/facet-kernel/src/harness.js";
import { createSession } from "../packages/facet-kernel/src/session.js";
import { assertTurnContract } from "../packages/facet-kernel/src/turn-contract.js";
import { startMessagesStub } from "../packages/facet-kernel/scripts/messages-stub.mjs";

const ACP_BIN = process.env.CLAUDE_AGENT_ACP || "/opt/homebrew/bin/claude-agent-acp";
const ACP_DIST = "/opt/homebrew/lib/node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js";
const CLAUDE_BIN = process.env.CLAUDE_CODE_EXECUTABLE || "/opt/homebrew/bin/claude";
const hasAgent = existsSync(ACP_BIN);
const hasClaude = existsSync(CLAUDE_BIN);
const STUB_TEXT = "Hello from the ACP contract stub.";

test("acp: session runs one turn under the shared turn contract", {
  skip: !(hasAgent && hasClaude) && `claude-agent-acp or claude not installed (${ACP_BIN}, ${CLAUDE_BIN})`,
}, async () => {
  const work = mkdtempSync(join(tmpdir(), "facet-kernel-acp-work-"));
  const configDir = mkdtempSync(join(tmpdir(), "facet-kernel-acp-config-"));
  const stub = await startMessagesStub({ text: STUB_TEXT, model: "claude-stub" });
  let session = null;
  try {
    let adapter = null;
    const registry = createHarnessRegistry({
      adapters: {
        acp: (options) => {
          adapter = new AcpHarnessAdapter({ ...options, log: { warn() {}, error() {}, info() {} } });
          return adapter;
        },
      },
    });
    const liveAdapter = {
      get activeTurns() { return adapter?.activeTurns ?? 0; },
      pid: () => adapter?.pid?.() ?? null,
    };

    // The real ACP agent, with its HOME/CONFIG isolated so a developer's
    // ~/.claude settings cannot redirect the turn, and a dead proxy so any
    // external HTTPS fails: only the local stub can serve the model call.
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
          HOME: configDir,
          CLAUDE_CONFIG_DIR: configDir,
          CLAUDE_CODE_EXECUTABLE: CLAUDE_BIN,
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
          DISABLE_TELEMETRY: "1",
          HTTP_PROXY: "http://127.0.0.1:1",
          HTTPS_PROXY: "http://127.0.0.1:1",
          ALL_PROXY: "http://127.0.0.1:1",
          NO_PROXY: "127.0.0.1,localhost",
        },
      },
      // BYOK first-class: `api: anthropic` projects baseUrl + apiKey onto
      // ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN inside the spawn env.
      provider: { api: "anthropic", baseUrl: stub.url, apiKey: "sk-byok-stub", model: "claude-stub" },
    });

    const result = await assertTurnContract({ session, adapter: liveAdapter, key: "acp", prompt: "say hi", expectText: STUB_TEXT });

    assert.ok(stub.requests.length >= 1, "the stub served the turn");
    const served = stub.requests.filter((r) => /\/v1\/messages(\?|$)/.test(r.url));
    assert.ok(served.length >= 1, "the turn went to the Messages endpoint");
    console.log(`[acp-contract] ok: ${JSON.stringify(result.text)} (stopReason=${result.stopReason}, stub requests=${stub.requests.length})`);
  } finally {
    if (session) await session.stop().catch(() => {});
    await stub.close();
    // The agent's background writers (session files, auth probes) can still be
    // settling when stop() returns; retry instead of failing on the race.
    const cleanup = { recursive: true, force: true, maxRetries: 8, retryDelay: 100 };
    rmSync(work, cleanup);
    rmSync(configDir, cleanup);
  }
});
