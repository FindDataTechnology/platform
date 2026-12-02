#!/usr/bin/env node
// ── Per-tenant channel billing reporter (self-serve-channel-onboarding 6.3,
//    design D8 "计量在传输层计数、在调用方折算") ────────────────────────────────
//
// Pins the aggregation contract the Wanxing fleet observer reads:
//   • one event per tenant per period, carrying CUMULATIVE counters
//     (billing = this sample minus the previous; first is a baseline);
//   • deterministic id (tenant, period) so a replay/restart cannot double-count;
//   • inert when the ingest/fd-bot is not configured, and NEVER a zero-usage
//     event when fd-bot could not be read ("could not sample" ≠ "zero usage").
//
// No network, no credentials: fd-bot reads and the ingest sink are stubs.
//
//   node --test scripts/test-channel-billing.mjs

import test from "node:test";
import assert from "node:assert/strict";

import { createChannelBilling, channelBillingTenant } from "../server/channel-billing.js";
import { usageForTenant } from "../server/fd-bot-client.js";

const NOW = 1_800_000_000_000;
const PERIOD_MS = 60_000;
const ENV = {
  FD_BOT_URL: "https://bot.test",
  FD_BOT_SECRET: "internal-secret",
  FLEET_INGEST_URL: "https://ingest.test/",
  FLEET_INGEST_TOKEN: "ingest-token",
  CELL_ID: "cell-7",
  CHANNEL_BILLING_PERIOD_MS: String(PERIOD_MS),
};

function sink() {
  const calls = [];
  const fetchImpl = (url, init) => {
    calls.push({ url, init, body: init?.body ? JSON.parse(init.body) : null });
    return Promise.resolve({ ok: true, status: 200, text: async () => "" });
  };
  return { calls, fetchImpl };
}

test("one event per tenant per period, carrying that tenant's cumulative counters", async () => {
  const { calls, fetchImpl } = sink();
  const reporter = createChannelBilling({
    env: ENV,
    fetchImpl,
    now: () => NOW,
    usage: async (tenantId) => {
      assert.equal(tenantId, "cell:cell-7", "cell identity is the tenant in v1");
      return { inbound: 7, outbound: 9, outboundFailed: 2, bindings: 3 };
    },
  });

  assert.equal(reporter.tenantId, "cell:cell-7");
  assert.equal(await reporter.reportOnce(), true);
  assert.equal(calls.length, 1, "exactly one round trip");
  assert.equal(calls[0].url, "https://ingest.test/ingest");

  const [event] = calls[0].body.events;
  assert.equal(calls[0].body.events.length, 1, "one event per tenant per period");
  assert.equal(event.id, `channel-usage:cell:cell-7:${Math.floor(NOW / PERIOD_MS)}`);
  assert.equal(event.source, "platform:channel-billing");
  assert.equal(event.agent, "channel:cell:cell-7");
  assert.equal(event.kind, "channel_usage");
  assert.equal(event.ts, NOW);
  assert.deepEqual(event.payload, {
    schema: 1,
    tenant_id: "cell:cell-7",
    period: Math.floor(NOW / PERIOD_MS),
    period_ms: PERIOD_MS,
    inbound: 7,
    outbound: 9,
    outbound_failed: 2,
    bindings: 3,
    sampled_at: NOW,
  });
});

test("idempotent per period: same id on replay, a new id next period", async () => {
  const { calls, fetchImpl } = sink();
  let clock = NOW;
  const reporter = createChannelBilling({
    env: ENV, fetchImpl, now: () => clock,
    usage: async () => ({ inbound: 1, outbound: 1, outboundFailed: 0, bindings: 1 }),
  });

  await reporter.reportOnce();
  await reporter.reportOnce(); // e.g. process restart or overlapping tick
  clock += PERIOD_MS;
  await reporter.reportOnce();

  const ids = calls.map((c) => c.body.events[0].id);
  assert.equal(ids[0], ids[1], "same period → same id, so the observer dedupes");
  assert.notEqual(ids[2], ids[0], "next period → new id");
  assert.equal(new Set(ids).size, 2);
});

test("inert when unconfigured, and never reports a zero-usage event on a failed read", async () => {
  const { calls, fetchImpl } = sink();
  assert.equal(createChannelBilling({ env: {}, fetchImpl }), null, "no config → the reporter does not exist");

  const noIngest = createChannelBilling({ env: { ...ENV, FLEET_INGEST_URL: "" }, fetchImpl });
  assert.equal(noIngest, null, "no ingest → ships dark");

  const reporter = createChannelBilling({
    env: ENV, fetchImpl, now: () => NOW,
    usage: async () => null, // fd-bot unreachable / unconfigured
  });
  assert.equal(await reporter.reportOnce(), false);
  assert.equal(calls.length, 0, "an unreadable sample emits nothing — not zeros");
});

test("tenant id: explicit override wins, otherwise the hosted cell", () => {
  assert.equal(channelBillingTenant({ CELL_ID: "abc" }), "cell:abc");
  assert.equal(channelBillingTenant({ CELL_ID: "abc", CHANNEL_BILLING_TENANT: "finddata" }), "finddata");
  assert.equal(channelBillingTenant({}), null);
});

test("usageForTenant reads /v1/usage for the named tenant and maps fd-bot's shape", async () => {
  const saved = { ...process.env };
  Object.assign(process.env, { FD_BOT_URL: "https://bot.test", FD_BOT_SECRET: "internal-secret" });
  const seen = [];
  const fetchImpl = (url, init) => {
    seen.push({ url, headers: init?.headers });
    return Promise.resolve({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ tenantId: "acme", inbound: 3, outbound: 4, outboundFailed: 1, bindings: 2 }),
    });
  };
  try {
    const usage = await usageForTenant("acme", { fetchImpl });
    assert.deepEqual(usage, { tenantId: "acme", inbound: 3, outbound: 4, outboundFailed: 1, bindings: 2 });
    assert.equal(seen[0].url, "https://bot.test/v1/usage?tenant=acme");
    assert.equal(seen[0].headers["x-fd-bot-internal-token"], "internal-secret");
  } finally {
    for (const k of ["FD_BOT_URL", "FD_BOT_SECRET"]) {
      if (k in saved) process.env[k] = saved[k];
      else delete process.env[k];
    }
  }
});
