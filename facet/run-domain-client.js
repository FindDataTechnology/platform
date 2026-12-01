// Run-domain read client (facet-fleet-run-readout).
//
// The facet is the supply domain (organize-only); truth about whether a fleet
// actually runs — its turns, reports, open decisions — lives in the run domain
// (壹座). This module lets the facet READ that truth for the SAME team, keyed by
// (owner, source pack), through a service channel:
//   GET {RUN_DOMAIN_BASE_URL}/api/fleets/run-readout?packId=&owner=
//   header x-facet-token: FACET_INTERNAL_TOKEN
// The run domain returns the SAME ConsoleViewModel its own /console serves, so
// the facet overlays its runtime blocks without a second wire format.
//
// FAILURE IS HONEST, NEVER FAKE: every failure class is distinct and the caller
// renders "unavailable" — never a 0, never "running". And it is READ-ONLY: only
// GET is ever sent; no write, no dispatch, no decision mutation.

const DEFAULT_TIMEOUT_MS = 3000;
const DEFAULT_TTL_MS = 30_000;

export function createRunDomainClient({ env = process.env, fetchImpl = globalThis.fetch, now = () => Date.now() } = {}) {
  const base = String(env.RUN_DOMAIN_BASE_URL || "").replace(/\/+$/, "");
  const token = String(env.FACET_INTERNAL_TOKEN || "");
  const timeoutMs = Number(env.RUN_READOUT_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS;
  const ttlMs = Number(env.RUN_READOUT_TTL_MS) || DEFAULT_TTL_MS;
  const cache = new Map(); // key `${owner}\u0000${packId}` → { at, result }

  // Result kinds:
  //   { ok:true, view }                         — runtime console view
  //   { ok:false, reason:"unconfigured" }       — no base/token; zero request sent
  //   { ok:false, reason:"no_fleet" }           — run domain has no fleet for this pair
  //   { ok:false, reason:"unreachable" }        — connect error / timeout / 5xx
  async function read({ ownerEmail, packId } = {}) {
    if (!ownerEmail || !packId) return { ok: false, reason: "no_fleet" };
    if (!base || !token) return { ok: false, reason: "unconfigured" };
    const key = `${ownerEmail}\u0000${packId}`;
    const hit = cache.get(key);
    if (hit && now() - hit.at < ttlMs) return hit.result;

    const url = `${base}/api/fleets/run-readout?packId=${encodeURIComponent(packId)}&owner=${encodeURIComponent(ownerEmail)}`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let result;
    try {
      const r = await fetchImpl(url, { method: "GET", headers: { "x-facet-token": token }, signal: ctrl.signal });
      if (r.status === 404) {
        result = { ok: false, reason: "no_fleet" };
      } else if (!r.ok) {
        result = { ok: false, reason: "unreachable" };
      } else {
        const view = await r.json().catch(() => null);
        result = view && Array.isArray(view.blocks) ? { ok: true, view } : { ok: false, reason: "unreachable" };
      }
    } catch {
      result = { ok: false, reason: "unreachable" };
    } finally {
      clearTimeout(timer);
    }
    // Cache negative results briefly too (avoid hammering a down run domain),
    // but never let a stale positive hide a now-down domain for long — ttl is small.
    cache.set(key, { at: now(), result });
    return result;
  }

  return { read, _cache: cache };
}