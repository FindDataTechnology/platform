// Browser capability domain broker.
//
// One identity-scoped execution face over one-or-more browser providers. Two
// call forms (specs/browser-capability-domain):
//   A (judge)   run({steps})     → { status: pass|fail|unknown, evidence }
//   B (lease)   acquire()        → { sessionId, cdpEndpoint }
// Login state is per-owner (context-store) and seeded into each session, so the
// isolation is the store's, not the provider's.
//
// The broker is the honesty point: it refuses to route a request to a provider
// that lacks the capability the request needs, and never swaps in a different
// provider to fake a success. `unknown` from a provider stays `unknown`.

import { Router } from "express";

export function createBrowserBroker({ providers, contextStore, order } = {}) {
  if (!providers || typeof providers !== "object") throw new Error("BROWSER_BROKER_PROVIDERS_REQUIRED");
  if (!contextStore) throw new Error("BROWSER_BROKER_CONTEXT_STORE_REQUIRED");
  const order_ = Array.isArray(order) && order.length ? order : Object.keys(providers);

  function pick(providerName) {
    if (providerName) {
      const p = providers[providerName];
      if (!p) return { error: `unknown provider '${providerName}'` };
      return { provider: p };
    }
    for (const name of order_) {
      if (providers[name]) return { provider: providers[name] };
    }
    return { error: "no provider configured" };
  }

  // A form: needs a provider that can RUN steps (every real provider can; a
  // lease-only one cannot and says so itself). We do not pre-filter `run`
  // because a provider may add the capability; the provider is the last word.
  async function run({ owner, steps, provider: providerName } = {}) {
    if (!owner) return { status: "unknown", reason: "no owner" };
    if (!Array.isArray(steps) || steps.length === 0) return { status: "unknown", reason: "no steps" };
    const { provider, error } = pick(providerName);
    if (error) return { status: "unknown", reason: error };
    const loaded = await readContext(owner, provider.name);
    if (!loaded.ok) return loaded.failure;
    const acq = await provider.acquire({ context: loaded.context });
    if (!acq.ok) return acquireFailure(acq);
    try {
      const result = await provider.run({ sessionId: acq.sessionId, steps });
      return result;
    } finally {
      // A-form sessions are single-shot: never leak a browser per judge call.
      try {
        await provider.release?.(acq.sessionId);
      } catch {
        /* best-effort */
      }
    }
  }

  // B form: the caller drives. The handle is returned as-is; release is the
  // caller's responsibility via the release route.
  async function acquire({ owner, provider: providerName } = {}) {
    if (!owner) return { ok: false, status: "unknown", reason: "no owner" };
    const { provider, error } = pick(providerName);
    if (error) return { ok: false, status: "unknown", reason: error };
    if (!provider.capabilities?.cdp) return { ok: false, status: "unavailable", reason: `provider '${provider.name}' offers no CDP handle` };
    const loaded = await readContext(owner, provider.name);
    if (!loaded.ok) return { ok: false, ...loaded.failure };
    const acq = await provider.acquire({ context: loaded.context });
    if (!acq.ok) return { ok: false, ...acquireFailure(acq) };
    return { ok: true, provider: provider.name, sessionId: acq.sessionId, cdpEndpoint: acq.cdpEndpoint, liveViewUrl: acq.liveViewUrl ?? null };
  }

  // Login-state degradation (6.4), the honesty half of the online context
  // contract: an unreachable store is `context_store_unavailable` BEFORE any
  // session exists (silently acquiring a logged-out browser would read as "the
  // site logged me out"), and an expired login surfaces `needs_reauth` with the
  // live-view handle for a human re-login — never a fake logged-in session.
  async function readContext(owner, providerName) {
    let context;
    try {
      context = await contextStore.get(owner, providerName);
    } catch (e) {
      return { ok: false, failure: { status: "unavailable", reason: "context_store_unavailable", error: String(e?.message ?? e) } };
    }
    return { ok: true, context };
  }
  function acquireFailure(acq) {
    // A provider that noticed the login expired says so in-band; keep its word
    // (and the re-login affordance) instead of collapsing it to a generic failure.
    const reason = String(acq?.reason ?? "unavailable");
    const needsReauth = acq?.needsReauth === true || /needs_reauth|context_expired/.test(reason);
    if (needsReauth) return { status: "needs_reauth", reason: "needs_reauth", liveViewUrl: acq?.liveViewUrl ?? null };
    return { status: "unavailable", reason: `acquire failed: ${reason}` };
  }

  async function release({ provider: providerName, sessionId } = {}) {
    const { provider, error } = pick(providerName);
    if (error) return { ok: false, reason: error };
    return provider.release(sessionId);
  }

  // Human takeover: only a provider with `liveView` can hand the session to the
  // owner. A provider without it reports the capability absent (never a fake URL).
  async function liveView({ owner, provider: providerName, sessionId } = {}) {
    if (!owner) return { ok: false, reason: "no owner" };
    const { provider, error } = pick(providerName);
    if (error) return { ok: false, reason: error };
    if (!provider.capabilities?.liveView) return { ok: false, reason: `provider '${provider.name}' has no interactive live view` };
    return provider.liveView(sessionId);
  }

  return { run, acquire, release, liveView, providers: order_ };
}

// ── Express routes ───────────────────────────────────────────────────────────
// Every route resolves the owner from `resolveUser` (never the body) and refuses
// anonymous callers. The routes are thin: the broker does the work.
export function registerBrowserRoutes(app, { resolveUser, broker, rejectUnauthenticated } = {}) {
  if (typeof resolveUser !== "function") throw new TypeError("registerBrowserRoutes requires resolveUser(req)");
  if (!broker) throw new TypeError("registerBrowserRoutes requires a broker");
  const reject = rejectUnauthenticated ?? ((_req, res) => res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" }));

  const router = Router();
  const ownerOf = (req, res) => {
    const user = resolveUser(req);
    if (!user?.email) {
      reject(req, res);
      return null;
    }
    return user.email;
  };

  // A — judge: { steps: [...], provider? } → { status, evidence }
  router.post("/run", async (req, res, next) => {
    try {
      const owner = ownerOf(req, res);
      if (!owner) return;
      const out = await broker.run({ owner, steps: req.body?.steps, provider: req.body?.provider });
      res.json(out);
    } catch (err) {
      next(err);
    }
  });

  // B — lease: { provider? } → { sessionId, cdpEndpoint }
  router.post("/acquire", async (req, res, next) => {
    try {
      const owner = ownerOf(req, res);
      if (!owner) return;
      const out = await broker.acquire({ owner, provider: req.body?.provider });
      res.status(out.ok ? 200 : 409).json(out);
    } catch (err) {
      next(err);
    }
  });

  router.post("/release", async (req, res, next) => {
    try {
      if (!ownerOf(req, res)) return;
      const out = await broker.release({ provider: req.body?.provider, sessionId: req.body?.sessionId });
      res.json(out);
    } catch (err) {
      next(err);
    }
  });

  // Human takeover: the owner opens this to get the interactive live view of
  // their own session.
  router.post("/live-view", async (req, res, next) => {
    try {
      const owner = ownerOf(req, res);
      if (!owner) return;
      const out = await broker.liveView({ owner, provider: req.body?.provider, sessionId: req.body?.sessionId });
      res.status(out.ok ? 200 : 409).json(out);
    } catch (err) {
      next(err);
    }
  });

  app.use("/api/browser", router);
  return { broker };
}
