// ── Per-tenant IM channel metering (self-serve-channel-onboarding 6.3) ──────
//
// fd-bot counts inbound/outbound per tenant but deliberately does not price
// them (design D8: "fd-bot 只懂协议，不懂业务语义"). The caller aggregates and
// reports. This reporter samples fd-bot's cumulative counters once per period
// and emits ONE `channel_usage` event per tenant per period through the existing
// Wanxing fleet ingest — the same ships-dark plane as the cell sampler
// (gateway/fleet-cells.js) and hosted-workspace metering. No new credential and
// no new table.
//
// AGGREGATION CONTRACT (for the fleet-observer / billing reader):
//   • payload carries the tenant's CUMULATIVE counters at sample time
//     (`inbound`, `outbound`, `outbound_failed`, `bindings`);
//   • billable usage for a period = this sample minus the previous sample of
//     the same tenant. fd-bot counters never reset, so the first sample is a
//     baseline, not usage;
//   • `id` is deterministic from (tenant, period), so a replay or a process
//     restart inside the same period dedupes in the observer's id-keyed store
//     and cannot double-count.
//
// Inert unless fd-bot AND the ingest are both configured (no FLEET_INGEST_URL,
// no metering), and a failed fd-bot read emits nothing — "could not sample"
// must not become "usage was zero".
import { fetchWithTimeout } from "../lib/fetch-with-timeout.js";
import { usageForTenant } from "./fd-bot-client.js";

const DEFAULT_PERIOD_MS = 5 * 60_000;

/** The tenant whose bindings this caller owns. A hosted cell IS tenant #N. */
export function channelBillingTenant(env = process.env) {
  const explicit = String(env.CHANNEL_BILLING_TENANT || "").trim();
  if (explicit) return explicit;
  const cell = String(env.CELL_ID || "").trim();
  return cell ? `cell:${cell}` : null;
}

export function createChannelBilling({
  env = process.env,
  fetchImpl = null,
  usage = usageForTenant,
  now = Date.now,
  log = console,
} = {}) {
  const base = String(env.FLEET_INGEST_URL || "").trim().replace(/\/+$/, "");
  const token = String(env.FLEET_INGEST_TOKEN || "").trim();
  const tenantId = channelBillingTenant(env);
  if (!base || !token || !tenantId || !env.FD_BOT_URL || !env.FD_BOT_SECRET) return null;
  const periodMs = Math.max(60_000, Number(env.CHANNEL_BILLING_PERIOD_MS) || DEFAULT_PERIOD_MS);

  async function reportOnce() {
    const used = await usage(tenantId, { fetchImpl });
    if (!used) return false;
    const ts = now();
    const period = Math.floor(ts / periodMs);
    const event = {
      id: `channel-usage:${tenantId}:${period}`,
      source: "platform:channel-billing",
      agent: `channel:${tenantId}`,
      kind: "channel_usage",
      ts,
      payload: {
        schema: 1,
        tenant_id: tenantId,
        period,
        period_ms: periodMs,
        inbound: used.inbound,
        outbound: used.outbound,
        outbound_failed: used.outboundFailed,
        bindings: used.bindings,
        sampled_at: ts,
      },
    };
    try {
      const r = await fetchWithTimeout(`${base}/ingest`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ events: [event] }),
      }, { fetchImpl, timeoutMs: 5_000 });
      await r.text();
      if (!r.ok) log.warn(`[channel-billing] ingest ${r.status} — dropping one ${event.id}`);
      return r.ok;
    } catch (e) {
      // Metering must never take down anything else.
      log.warn(`[channel-billing] emit failed: ${e?.message || e}`);
      return false;
    }
  }

  let timer = null;
  return {
    tenantId,
    reportOnce,
    start({ immediate = true } = {}) {
      if (timer) return;
      timer = setInterval(() => { void reportOnce(); }, periodMs);
      timer.unref?.();
      if (immediate) void reportOnce();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
