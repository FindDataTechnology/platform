// ── Harness routing (substrate-kernel-package) ──────────────────────────────
//
// The agent-level, harness-agnostic seam: an adapter owns exactly one runtime
// process and the turn protocol inside it. The host supplies EXECUTORS — a
// harness adapter through this route, or a plain tool executor — and the
// host composes and meters. SCHEDULING lives in the work route (`src/work.js`):
// `tick(now)` is injected by a driver, and the host does not own a second
// clock. Density tricks, wire session namespacing, persona parking and
// live-control RPCs are host-implementation internals and MUST NOT appear here.
// Capability reporting is a map: callers degrade OPEN on absence.

/** Capability keys an adapter may report. Values: true / false (explicitly not). */
export const ADAPTER_CAPABILITIES = Object.freeze([
  "liveModel", // live model switching on an existing session
  "cancel", // native turn cancellation
  "stream", // incremental text deltas during a turn
  "perSessionPreset", // per-session persona selection
  "cohost", // multi-agent co-hosting in one process
  "asks", // in-flight asks forwarded to the turn's caller
  "resume", // session/resume|load can reattach context (agent-session-supervisor 2.2)
  "reset", // releaseSession/reset can drop the runtime and start fresh
  "sessionLayer", // which session layer backs the adapter ("flotilla" | "legacy"); informational only — callers must not gate behavior on it (flotilla rollout)
  "historyInjection", // adapter can create a new session with injected history prefix (conversation-fork-replay)
]);

/** Structured error for a control call against an unsupported capability. */
export function unsupportedCapability(adapterName, capability) {
  return Object.assign(
    new Error(`harness adapter '${adapterName}' does not support capability '${capability}'`),
    { code: -32006, capability },
  );
}

/** Cold-start failure family: a runtime that could not come up. */
export function coldStartFailure(adapterName, cause) {
  return Object.assign(
    new Error(`harness adapter '${adapterName}' failed to start its runtime (${cause?.message || cause})`),
    { code: -32004, cause },
  );
}

/** Shape check so a bad adapter fails at construction, not mid-turn. */
export function assertAdapter(adapter, { name = adapter?.name ?? "unknown" } = {}) {
  const required = ["start", "turn", "stop", "pid", "capabilities"];
  for (const method of required) {
    if (typeof adapter?.[method] !== "function") {
      throw new TypeError(`harness adapter '${name}' is missing required method '${method}'`);
    }
  }
  const caps = adapter.capabilities();
  if (caps === null || typeof caps !== "object" || Array.isArray(caps)) {
    throw new TypeError(`harness adapter '${name}' capabilities() must return an object map (got ${JSON.stringify(caps)})`);
  }
  for (const key of Object.keys(caps)) {
    if (!ADAPTER_CAPABILITIES.includes(key)) {
      throw new TypeError(`harness adapter '${name}' reports unknown capability '${key}' (known: ${ADAPTER_CAPABILITIES.join(", ")})`);
    }
  }
  return adapter;
}

/** The optional deep-control lane; an adapter without `request` refuses uniformly. */
export async function adapterRequest(adapter, method, params) {
  if (typeof adapter?.request !== "function") {
    throw unsupportedCapability(adapter?.name ?? "unknown", method);
  }
  return adapter.request(method, params);
}

/** Structured error for an unregistered harness name. */
export function unsupportedHarness(name) {
  return Object.assign(new Error(`harness '${name}' is not registered`), { code: -32005, harness: name });
}

/**
 * Host-agnostic registry: the host registers a factory per harness name; the
 * kernel maps names to adapters without knowing which harness is which.
 */
export function createHarnessRegistry({ adapters = {} } = {}) {
  const map = new Map(Object.entries(adapters));
  return {
    names() {
      return [...map.keys()];
    },
    register(name, factory) {
      map.set(name, factory);
    },
    create(name, options) {
      const factory = map.get(name);
      if (typeof factory !== "function") throw unsupportedHarness(name);
      return assertAdapter(factory(options));
    },
  };
}
