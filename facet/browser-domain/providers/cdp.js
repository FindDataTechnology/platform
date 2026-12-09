// Generic external CDP endpoint provider (Browserbase / Browserless / self).
//
// A raw CDP endpoint is a LEASE (B) surface: the broker hands the caller a
// websocket and a standard CDP client drives it. It cannot execute the broker's
// fixed step vocabulary (A) — there is no commands API behind a bare CDP URL —
// so `run` honestly reports the capability absent rather than faking a verdict.
// This is the "provider 能力如实降级" contract: a lease-only provider is still a
// valid provider; it just is not a judge.

export function createCdpCloudProvider({ cdpEndpoint, name = "cdp-cloud" } = {}) {
  return {
    name,
    capabilities: { liveView: false, headless: true, cdp: true, screenshots: false, contextReuse: false },
    async acquire() {
      if (!cdpEndpoint) return { ok: false, status: "unknown", reason: "cdp-cloud endpoint not configured" };
      return { ok: true, sessionId: null, cdpEndpoint, liveViewUrl: null };
    },
    async run() {
      return { status: "unavailable", reason: "cdp-cloud is a lease-only provider; it cannot execute A-form steps" };
    },
    async release() {
      return { ok: true };
    },
    async liveView() {
      return { ok: false, reason: "cdp-cloud has no interactive live view" };
    },
    async health() {
      return { ok: Boolean(cdpEndpoint) };
    },
  };
}
