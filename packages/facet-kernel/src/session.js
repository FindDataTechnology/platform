// ── Session runtime layer (substrate-kernel-package) ──────────────────────────
//
// The session is the host-agnostic turn loop: it holds exactly one harness
// adapter lifecycle (start → turn* → stop) and exposes a minimal surface.
// The kernel never depends on a specific harness; the host supplies adapters
// via the registry. No host-private concepts leak here.

import { createHarnessRegistry, assertAdapter } from "./harness.js";

/**
 * Create a session bound to a harness adapter.
 *
 * @param {{
 *   harness: ReturnType<typeof createHarnessRegistry>,
 *   key: string,
 *   spawnSpec: unknown,
 *   provider: unknown
 * }} options
 * @returns {{ turn: Function, stop: Function, info: Function }}
 */
export function createSession({ harness, key, spawnSpec, provider }) {
  if (!harness || typeof harness.create !== "function") {
    throw new TypeError("createSession requires a valid harness registry (from createHarnessRegistry)");
  }
  if (!key || typeof key !== "string") {
    throw new TypeError("createSession requires a string 'key' (harness name)");
  }

  // Get the factory to read capabilities without starting
  const factory = harness.names().includes(key) ? harness.create(key, { spawnSpec, provider }) : null;
  const staticCapabilities = factory?.capabilities?.() ?? {};

  let adapter = null;
  let started = false;

  async function ensureStarted() {
    if (started) return;
    // Create fresh adapter instance for the actual lifecycle
    adapter = harness.create(key, { spawnSpec, provider });
    assertAdapter(adapter, { name: key });
    await adapter.start();
    started = true;
  }

  /**
   * Execute a single turn. Settles on the adapter's stopReason.
   * @param {string} text
   * @param {object} [opts]
   * @returns {Promise<{ text: string, stopReason: string, usage?: object }>}
   */
  async function turn(text, opts = {}) {
    await ensureStarted();
    const result = await adapter.turn(text, opts);
    // Adapter's turn must return an object with stopReason (per contract)
    const stopReason = result?.stopReason ?? "unknown";
    return { ...result, stopReason };
  }

  /**
   * Release the adapter (stop the runtime). Idempotent.
   * @returns {Promise<void>}
   */
  async function stop() {
    if (adapter && started) {
      await adapter.stop();
      started = false;
      adapter = null;
    }
  }

  /**
   * Report harness name and capabilities.
   * @returns {{ name: string, capabilities: object }}
   */
  function info() {
    // Prefer live adapter capabilities if started, else static from factory
    const liveCaps = adapter?.capabilities?.();
    return {
      name: key,
      capabilities: (started && liveCaps) ? liveCaps : staticCapabilities,
    };
  }

  return { turn, stop, info };
}

/**
 * Convenience: create a session directly from an adapter map (bypasses host registry).
 * Useful for tests and self-hosters that don't use the registry.
 *
 * @param {{
 *   adapters: Record<string, Function>,
 *   key: string,
 *   spawnSpec: unknown,
 *   provider: unknown
 * }} options
 * @returns {{ turn: Function, stop: Function, info: Function }}
 */
export function createSessionFromAdapters({ adapters, key, spawnSpec, provider }) {
  const registry = createHarnessRegistry({ adapters });
  return createSession({ harness: registry, key, spawnSpec, provider });
}
