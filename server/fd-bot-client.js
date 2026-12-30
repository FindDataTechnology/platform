// fd-bot client + transport switch (adopt-fd-bot-transport 6.1-6.3).
//
// WHY A SWITCH AND NOT A REPLACEMENT: the migration is per binding, and a leg
// that regresses must be able to go back without touching the legs that were
// already moved. `BOTS_TRANSPORT=fd-bot|legacy` is read per bot ROW
// (`bot.transport`), not globally, so both paths run in one cell at the same
// time — that is what makes "double-write verification then switch" possible at
// all.
//
// WHAT DOES NOT MOVE: everything about what a message MEANS — the sender
// allowlist, the rate bucket, the readiness latch, the pending-ask state
// machine, the tool posture, the room bridge. fd-bot hands over an envelope and
// takes back a delivery verdict; the turn still runs here.
import { fetchWithTimeout } from "../lib/fetch-with-timeout.js";

const FD_BOT_URL = (env = process.env) => (env.FD_BOT_URL || "").replace(/\/+$/, "");
// fd-bot ≥2.2 refuses the deployment key on tenant-facing routes; it is accepted
// only via `x-fd-bot-internal-token` (Bearer is reserved for per-tenant tokens).
// pre-2.2 fd-bot reads ONLY `Authorization: Bearer`, so during the transition we
// send both headers on every internal call: either fd-bot version authenticates.
// TODO(follow-up): drop `Authorization: Bearer` once fd-bot 2.2 is fully rolled out.
const FD_BOT_SECRET = (env = process.env) => env.FD_BOT_SECRET || "";
const internalAuthHeaders = (env = process.env) => ({
  "x-fd-bot-internal-token": FD_BOT_SECRET(env),
  authorization: `Bearer ${FD_BOT_SECRET(env)}`,
});

export function fdBotConfigured(env = process.env) {
  return Boolean(FD_BOT_URL(env) && FD_BOT_SECRET(env));
}

/**
 * The capability of a bot's leg, as fd-bot reports it.
 *
 * Returns { available:false } when fd-bot cannot be reached. That is
 * deliberately DIFFERENT from `{mode:"none"}`: "the platform has no outbound
 * path" and "the transport service is down" need different operator actions,
 * and reporting `none` for the latter would send someone to rebind a bot that
 * is configured correctly. Spec: "服务不可达时调用方必须显式降级".
 */
export async function capabilityFromFdBot(bot, { fetchImpl = null } = {}) {
  if (!fdBotConfigured() || !bot?.fdBotBindingId) return { available: false, reason: "not-configured" };
  const doFetch = (url, init) => fetchWithTimeout(url, init, { fetchImpl, timeoutMs: 3_000 });
  try {
    const r = await doFetch(`${FD_BOT_URL()}/v1/bindings/${encodeURIComponent(bot.fdBotBindingId)}`, {
      headers: { ...internalAuthHeaders() },
    });
    // Drain the body: an unread response poisons the connection for the NEXT call.
    const text = await r.text();
    if (!r.ok) return { available: false, reason: `http-${r.status}`, detail: text.slice(0, 160) };
    const body = JSON.parse(text);
    return { available: true, mode: body.outbound?.mode ?? "none", inbound: body.outbound?.inbound ?? false, health: body.health ?? null };
  } catch (err) {
    return { available: false, reason: "unreachable", detail: err.message };
  }
}

/** Create a binding on fd-bot for a bot row; returns the binding id. */
export async function createBinding({ platform, tenantId = null, credentials, subscriberUrl, deliveryToken, inboundMode = null, label = null, fetchImpl = null }) {
  const doFetch = (url, init) => fetchWithTimeout(url, init, { fetchImpl, timeoutMs: 5_000 });
  const r = await doFetch(`${FD_BOT_URL()}/v1/bindings`, {
    method: "POST",
    headers: { "content-type": "application/json", ...internalAuthHeaders() },
    body: JSON.stringify({ platform, tenantId, credentials, subscriberUrl, deliveryToken, inboundMode, label }),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`fd-bot refused the binding: ${r.status} ${text.slice(0, 200)}`);
  return JSON.parse(text);
}

/**
 * Probe a credential against the platform without saving anything
 * (self-serve-channel-onboarding 4.3). Returns { ok:true } or throws an Error
 * carrying `.failure` (unreachable / bad-signature / invalid-credentials) and
 * `.detail`, exactly the classification fd-bot's /v1/onboarding uses.
 *
 * A 404/405 means the fd-bot in front of us predates the probe endpoint; that
 * is "cannot check yet", not "bad credential", so it resolves ok with
 * `skipped:"unsupported"` and the normal create path still runs.
 */
export async function probeHandshake({ platform, credentials, fetchImpl = null }) {
  const doFetch = (url, init) => fetchWithTimeout(url, init, { fetchImpl, timeoutMs: 12_000 });
  let r;
  try {
    r = await doFetch(`${FD_BOT_URL()}/v1/handshake`, {
      method: "POST",
      headers: { "content-type": "application/json", ...internalAuthHeaders() },
      body: JSON.stringify({ platform, credentials }),
    });
  } catch (err) {
    throw Object.assign(new Error(err.message), { fdBotUnreachable: true });
  }
  const text = await r.text();
  if (r.ok) return { ok: true };
  if (r.status === 404 || r.status === 405) return { ok: true, skipped: "unsupported" };
  let body = {};
  try { body = JSON.parse(text); } catch { /* non-JSON refusal */ }
  const err = new Error(body.detail || body.error || `handshake failed (${r.status})`);
  err.failure = ["unreachable", "bad-signature", "invalid-credentials"].includes(body.failure)
    ? body.failure
    : "unreachable";
  err.detail = body.detail || text.slice(0, 200);
  throw err;
}

/**
 * Send through fd-bot. Returns fd-bot's own verdict shape:
 *   { ok:true } | { ok:false, failure, detail }
 * A transport failure (service down) THROWS — the caller must report it as
 * "unreachable", not as a platform failure. Spec: never disguise unreachable
 * as a quiet empty success.
 */
/** Read one binding (callback URL included). Returns null when unreachable. */
export async function getBinding(bindingId, { fetchImpl = null } = {}) {
  if (!fdBotConfigured() || !bindingId) return null;
  const doFetch = (url, init) => fetchWithTimeout(url, init, { fetchImpl, timeoutMs: 5_000 });
  try {
    const r = await doFetch(`${FD_BOT_URL()}/v1/bindings/${encodeURIComponent(bindingId)}`, {
      headers: { ...internalAuthHeaders() },
    });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}

/**
 * Per-tenant traffic counters (fd-bot /v1/usage). fd-bot only counts; the
 * caller turns counts into billing (design D8). Returns null when unconfigured
 * or unreachable — a metering sample must never read as "usage was zero".
 */
export async function usageForTenant(tenantId, { fetchImpl = null } = {}) {
  if (!fdBotConfigured() || !tenantId) return null;
  const doFetch = (url, init) => fetchWithTimeout(url, init, { fetchImpl, timeoutMs: 5_000 });
  try {
    const r = await doFetch(`${FD_BOT_URL()}/v1/usage?tenant=${encodeURIComponent(tenantId)}`, {
      headers: { ...internalAuthHeaders() },
    });
    const text = await r.text();
    if (!r.ok) return null;
    const body = JSON.parse(text);
    return {
      tenantId: String(body.tenantId ?? tenantId),
      inbound: Number(body.inbound) || 0,
      outbound: Number(body.outbound) || 0,
      outboundFailed: Number(body.outboundFailed) || 0,
      bindings: Number(body.bindings) || 0,
    };
  } catch {
    return null;
  }
}

export async function sendThrough({ bindingId, chatKey, text, fetchImpl = null, env = process.env }) {
  const doFetch = (url, init) => fetchWithTimeout(url, init, { fetchImpl, timeoutMs: 15_000 });
  const r = await doFetch(`${FD_BOT_URL(env)}/v1/send`, {
    method: "POST",
    headers: { "content-type": "application/json", ...internalAuthHeaders(env) },
    body: JSON.stringify({ bindingId, chatKey, text }),
  });
  const bodyText = await r.text();
  if (!r.ok) {
    const err = new Error(`fd-bot send failed: ${r.status} ${bodyText.slice(0, 200)}`);
    err.code = "fd_bot_unreachable";
    throw err;
  }
  return JSON.parse(bodyText);
}