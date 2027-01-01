// ── Executable turn contract (facet-kernel-session-runtime 3.3) ──────────────
//
// ONE assertion set, run against every built-in harness. The contract is about
// the SESSION, not the wire: a session boots on the first turn, one turn
// returns assistant text and a stopReason, the adapter reports a live process
// during the turn, and stop() leaves no turn in flight and no runtime behind.
// Neither branch here knows what harness it is validating.
//
// Exported (not test-file-private) so a host can run the same contract against
// its own adapter, and so the ACP and dsh contract tests cannot drift apart.

import assert from "node:assert/strict";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForProcessExit(pid, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      process.kill(pid, 0);
    } catch (err) {
      if (err?.code === "ESRCH") return true;
      // EPERM means "alive but not ours" — still a leftover, keep polling.
    }
    if (Date.now() > deadline) return false;
    await sleep(25);
  }
}

/**
 * Assert the turn contract on a live session.
 *
 * @param {{
 *   session: { turn: Function, stop: Function, info: Function },
 *   adapter: object,          // the LIVE adapter (or a probe with the same shape):
 *                             // pid() + an activeTurns getter
 *   key: string,              // registered harness name
 *   prompt?: string,
 *   expectText: string,       // substring the assistant text must contain
 *   observe?: Function,       // async ({pid, adapter, session, result}) — runs
 *                             // while the runtime is still live, before stop()
 * }} contract
 * @returns {Promise<object>} the turn result for further (harness-specific) evidence
 */
export async function assertTurnContract({ session, adapter, key, prompt = "say hi", expectText, observe = null }) {
  assert.ok(session && typeof session.turn === "function", "session exposes turn()");
  const info = session.info();
  assert.equal(info.name, key, "info() reports the registered harness name");
  assert.equal(typeof info.capabilities, "object", "info() reports a capability map");

  // `pid()` before start may legitimately be null; after a turn it must name
  // the live runtime process.
  const result = await session.turn(prompt);
  assert.equal(typeof result?.text, "string", "turn returns text");
  assert.ok(result.text.includes(expectText), `turn text contains ${JSON.stringify(expectText)} (got ${JSON.stringify(result.text)})`);
  assert.equal(typeof result.stopReason, "string", "turn returns a stopReason");
  assert.ok(result.stopReason.length > 0, "stopReason is not empty");

  const pid = adapter?.pid?.();
  assert.ok(Number.isInteger(pid) && pid > 0, `adapter.pid() reports the runtime process during a turn (got ${pid})`);
  assert.equal(adapter.activeTurns ?? 0, 0, "no turn is left in flight after it settles");

  if (typeof observe === "function") await observe({ pid, adapter, session, result });

  await session.stop();
  await session.stop(); // idempotent
  assert.equal(adapter?.pid?.() ?? null, null, "the adapter holds no runtime after stop()");
  assert.equal(adapter.activeTurns ?? 0, 0, "no turn is left in flight after stop()");
  assert.ok(await waitForProcessExit(pid, 10_000), `runtime process ${pid} exited after stop() (no leftover session)`);
  assert.equal(typeof session.info().name, "string", "session survives stop() as a closed handle");
  return result;
}
