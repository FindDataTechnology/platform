// Create / re-create the fd-bot binding that backs a bot row
// (adopt-fd-bot-transport 6.1). Until this ran, NOTHING ever called
// createBinding: a bot could be switched to `transport='fd-bot'` by hand and the
// row would carry a binding id fd-bot had never minted.
//
// The subscriber URL is deliberately ID-FREE (`<base>/api/bots/events`): the
// binding's URL is fixed at creation, and the binding id does not exist until
// fd-bot answers — pointing the URL at `/api/bots/events/:id` would be circular.
// Routing rides the envelope's own `bindingId` instead (gateway/index.js reads
// it from the body and resolves the owning cell).
//
// Failure is never fatal to the bot: no configuration, an unsupported platform,
// or an fd-bot refusal leaves the row on `legacy` (loudly logged) so the
// in-cell adapter keeps carrying messages.

import * as db from "../db.js";
import { adapterForBot, validateCredentials } from "../server/bots/adapter.js";
import { createBinding, fdBotConfigured, probeHandshake } from "../server/fd-bot-client.js";

// One line per deployment, not per bot: an unset PUBLIC_BASE_URL is a
// deployment fact and repeating it on every save buries the real warnings.
let warnedNoBase = false;

/**
 * Handshake-only preflight for the onboarding page
 * (self-serve-channel-onboarding 4.3). Runs BEFORE the row is written, so a
 * credential the platform rejects never becomes a saved bot that silently
 * cannot receive. Returns { ok:true } (including "nothing to probe") or
 * { ok:false, failure, detail } with a classification the page can explain.
 *
 * Platforms without a probe, an unconfigured fd-bot, or an fd-bot too old to
 * have /v1/handshake are all skipped — this gate must not block creation for
 * reasons the customer cannot act on.
 */
export async function checkFdBotHandshake({ bot, env = process.env, fetchImpl = null }) {
  if (!fdBotConfigured()) return { ok: true, skipped: "not-configured" };
  const adapter = adapterForBot(bot);
  if (!adapter) return { ok: true, skipped: "no-adapter" };
  if (validateCredentials(bot.type, bot.credentials)) return { ok: true, skipped: "incomplete" };
  try {
    const out = await probeHandshake({
      platform: bot.credentials?.platform || bot.type,
      credentials: bot.credentials,
      fetchImpl,
    });
    return out;
  } catch (err) {
    if (err.fdBotUnreachable) return { ok: true, skipped: "fd-bot-unreachable" };
    if (["unreachable", "bad-signature", "invalid-credentials"].includes(err.failure)) {
      return { ok: false, failure: err.failure, detail: err.detail || err.message };
    }
    return { ok: true, skipped: "probe-error" };
  }
}

/**
 * Ensure `bot` has a live fd-bot binding. Returns the updated row, or null when
 * nothing was moved (not configured / unsupported / refused). `force` re-binds
 * an already-bound row (credentials changed) — the old binding is left on
 * fd-bot's side; there is no delete verb in the client, and a stale binding
 * nobody addresses is inert.
 */
export async function ensureFdBotBinding({ bot, publicBaseUrl, env = process.env, fetchImpl = null, force = false }) {
  const legacy = (reason) => {
    console.warn(`[fd-bot-binding] "${bot.name}" stays on legacy: ${reason}`);
    return db.setBotTransport(bot.id, "legacy");
  };
  if (!fdBotConfigured()) return null;
  const adapter = adapterForBot(bot);
  if (!adapter) return null; // awaiting-connection (pack bot) — nothing to bind yet
  if (validateCredentials(bot.type, bot.credentials)) return null; // incomplete credentials
  if (!publicBaseUrl) {
    if (!warnedNoBase) {
      warnedNoBase = true;
      console.warn("[fd-bot-binding] PUBLIC_BASE_URL is unset — fd-bot bindings cannot be created on this deployment");
    }
    return null;
  }
  if (!force && bot.transport === "fd-bot" && bot.fdBotBindingId) return bot;

  try {
    const created = await createBinding({
      // A generic `channel` row names its platform in credentials; a plain row
      // names it in `type` (same rule as adapterForBot).
      platform: bot.credentials?.platform || bot.type,
      // Tenant ownership: the cell IS the tenant in v1 (per-user cells; an org
      // layer can map onto these ids later without changing the wire contract).
      // Unset outside a hosted cell — fd-bot then keeps the binding unowned and
      // unusable rather than guessing.
      tenantId: String(env.CELL_ID || "").trim() ? `cell:${String(env.CELL_ID).trim()}` : null,
      credentials: bot.credentials,
      subscriberUrl: `${publicBaseUrl.replace(/\/+$/, "")}/api/bots/events`,
      // The subscriber's own token, so rotating BOTS_EVENTS_TOKEN rotates both
      // sides at once. Unset → the cell route is inert (404) and delivery
      // cannot work, so refuse the switch rather than create a dead binding.
      deliveryToken: String(env.BOTS_EVENTS_TOKEN || "").trim() || null,
      label: bot.id,
      fetchImpl,
    });
    const id = String(created?.id ?? "");
    if (!id) return legacy("fd-bot returned no binding id");
    // fd-bot mints the per-binding callback secret; keep the URL it gave us so
    // the operators page shows a live address instead of the retired legacy one.
    return db.setBotTransport(bot.id, "fd-bot", id, created?.callbackUrl ?? null);
  } catch (err) {
    return legacy(`fd-bot refused the binding: ${err.message}`);
  }
}
