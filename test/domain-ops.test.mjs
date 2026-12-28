// Domain-owned solution-ops read models for platform-hosted domains.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import {
  DOMAIN_OPS_PATHS,
  buildSeriousSocialOps,
  buildYizuoPlatformOps,
  buildMarketingOps,
  buildWanxingOps,
  registerDomainOpsRoutes,
} from "../server/routes/domain-ops.js";

const NOW = Date.UTC(2026, 11, 27, 12, 0, 0);

const zhiyu = {
  rooms: 70, active_rooms: 1, members: 118, messages: 2116, dialogue_messages: 58,
  messages_7d: 63, last_message_at: Date.UTC(2026, 11, 22, 9, 7, 22),
  meetings: 30, open_meetings: 23, last_meeting_at: Date.UTC(2026, 10, 24, 0, 0, 0),
  participants: 66, notifications: 102, identity_links: 0,
};

describe("domain solution-ops builders", () => {
  it("serious-social reports stale activity + stale meetings honestly", () => {
    const out = buildSeriousSocialOps({ stats: zhiyu, dbMs: 20, now: NOW });
    assert.equal(out.schema, "solution-ops/v1");
    assert.equal(out.domain, "serious-social");
    assert.equal(out.evaluation.status, "warn");
    assert.equal(out.monitoring.status, "warn");
    const checks = Object.fromEntries(out.evaluation.checks.map((c) => [c.id, c]));
    assert.equal(checks.meetings.status, "warn");
    const sig = Object.fromEntries(out.monitoring.signals.map((s) => [s.id, s]));
    assert.equal(sig["data:message_freshness"].status, "pass");
    assert.equal(sig["data:meeting_freshness"].status, "warn");
    assert.equal(out.metrics.find((m) => m.id === "social_messages_7d").value, 63);
  });

  it("yizuo-platform warns on open meetings and stale workspace activity", () => {
    const out = buildYizuoPlatformOps({ stats: zhiyu, dbMs: 20, now: NOW });
    assert.equal(out.domain, "yizuo-platform");
    const checks = Object.fromEntries(out.evaluation.checks.map((c) => [c.id, c]));
    assert.equal(checks.workspace_rooms.status, "pass");
    assert.equal(checks.workspace_activity.status, "pass");
    assert.equal(checks.meetings.status, "pass");
    const sig = Object.fromEntries(out.monitoring.signals.map((s) => [s.id, s]));
    assert.equal(sig["data:meetings_open"].status, "warn");
    assert.equal(sig["data:meetings_open"].detail, "open 会议 23 / 共 30");
    assert.equal(out.evaluation.status, "pass");
    assert.equal(out.monitoring.status, "warn");
  });

  it("marketing reports real cta_click=0 and recent drop-off", () => {
    const out = buildMarketingOps({
      stats: {
        tables: 1, total: 22, last_7d: 1, page_views: 21, cta_clicks: 0, bookings: 1,
        bookings_with_order_ref: 1, last_at: Date.UTC(2026, 11, 24, 0, 51, 16),
      },
      dbMs: 15,
      now: NOW,
    });
    assert.equal(out.evaluation.status, "pass");
    assert.equal(out.monitoring.status, "warn");
    const sig = Object.fromEntries(out.monitoring.signals.map((s) => [s.id, s]));
    assert.equal(sig["data:cta_tracking"].status, "warn");
    assert.equal(out.metrics.find((m) => m.id === "marketing_cta_clicks").value, 0);
  });

  it("wanxing fails on equal turns/errors instead of masking a fleet error storm", () => {
    const overview = {
      schema: "wanxing.ops-overview/v1",
      generated_at: NOW - 1000,
      fleet: {
        agents_total: 123,
        states: { serving: 2, resident: 1, unknown: 120 },
        turns_24h: 5037,
        errors_24h: 5037,
        minutes_billed_24h: 0,
        capacity: { errors: 418, turns: 418 },
        alerts: [],
      },
      workloads: {
        summary: {
          total: 91, live: 2, online: 2, calls_total: 4, calls_ok: 4, calls_rejected: 1,
          health: { healthy: 2, unhealthy: 0, unreachable: 0 },
        },
      },
      managed_infra: { summary: { total: 5, healthy: 3, unknown: 2, unhealthy: 0, unreachable: 0 } },
      alerts: [],
    };
    const out = buildWanxingOps({ overview, fetchMs: 30, now: NOW });
    assert.equal(out.evaluation.status, "pass");
    assert.equal(out.monitoring.status, "fail");
    const metrics = Object.fromEntries(out.metrics.map((m) => [m.id, m]));
    assert.equal(metrics.wanxing_turns_24h.value, 5037);
    assert.equal(metrics.wanxing_errors_24h.value, 5037);
    assert.equal(metrics.wanxing_errors_24h.status, "fail");
  });

  it("wanxing reports unreachable managed objects by name, not just a combined bad count", () => {
    const out = buildWanxingOps({
      overview: {
        generated_at: NOW,
        fleet: { turns_24h: 10, errors_24h: 0 },
        workloads: { summary: { live: 2, online: 2, health: { healthy: 2, unhealthy: 0, unreachable: 0 } } },
        managed_infra: { summary: { total: 5, healthy: 3, unknown: 1, unhealthy: 0, unreachable: 1 } },
        alerts: [],
      },
      fetchMs: 12,
      now: NOW,
    });
    const checks = Object.fromEntries(out.evaluation.checks.map((c) => [c.id, c]));
    assert.equal(checks.managed_infra.status, "fail");
    assert.match(checks.managed_infra.detail, /异常 0 \/ 不可达 1/);
    assert.equal(out.evaluation.status, "fail");
  });
});

function listen(app) {
  return new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
}

describe("domain solution-ops routes", () => {
  it("mounts all five anonymous routes and proxies validated daas payload", async () => {
    const app = express();
    const calls = [];
    registerDomainOpsRoutes(app, {
      now: NOW,
      fetchImpl: async (url) => {
        calls.push(String(url));
        if (String(url).includes("investment-research")) {
          return new Response(JSON.stringify({
            schema: "solution-ops/v1", domain: "investment-research", available: true,
            generated_at: new Date(NOW).toISOString(), evaluation: { status: "fail" },
            monitoring: { status: "fail" }, metrics: [],
          }), { status: 200, headers: { "content-type": "application/json" } });
        }
        return new Response(JSON.stringify({ schema: "wanxing.ops-overview/v1", generated_at: NOW, fleet: {}, workloads: {}, managed_infra: {} }), {
          status: 200, headers: { "content-type": "application/json" },
        });
      },
    });
    const server = await listen(app);
    try {
      const base = `http://127.0.0.1:${server.address().port}`;
      const r = await fetch(`${base}/api/solution/investment-research/ops`);
      assert.equal(r.status, 200);
      const body = await r.json();
      assert.equal(body.schema, "solution-ops/v1");
      assert.equal(body.domain, "investment-research");
      assert.equal(typeof body.transport_ms, "number");
      assert.equal(r.headers.get("cache-control"), "no-store, max-age=0");

      const bad = express();
      registerDomainOpsRoutes(bad, {
        now: NOW,
        fetchImpl: async () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } }),
      });
      const s2 = await listen(bad);
      try {
        const r2 = await fetch(`http://127.0.0.1:${s2.address().port}/api/solution/investment-research/ops`);
        assert.equal(r2.status, 503);
        const b2 = await r2.json();
        assert.equal(b2.available, false);
        assert.equal(b2.error, "solution-ops unavailable");
      } finally {
        s2.close();
      }
      assert.equal(DOMAIN_OPS_PATHS.length, 5);
      assert.ok(calls.length >= 1);
    } finally {
      server.close();
    }
  });
});
