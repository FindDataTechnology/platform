// openspec facet-observability-metrics 2.1 — Tide domain collector (injectable run, no real tide/PG).
import test from "node:test";
import assert from "node:assert/strict";
import { tideCollector, mapTideMetrics } from "./facet-tide-collector.js";
import { builtinRegistry, collectSnapshot } from "./facet-metrics.js";

const payload = JSON.stringify({ ok: true, metrics: { done_cards: 4, sessions_per_done_card: 1.25, refusals: 2, queued_cards: 10, live_sessions: null } });
const retroKeys = ["settled_total","settled_ok","settle_ok_rate","rework_cards","rework_rate","first_pass_cards","first_pass_rate","gate_total","gate_pass","gate_pass_code","closings_total","timeout_events"];
const fakeRetro = { run: () => JSON.stringify({ report: { metrics: Object.fromEntries(retroKeys.map((k) => [k, k === "gate_pass_code" ? null : 1])) } }) };
const fakeBlueprint = { buildBoard: async () => ({ gateSource: "ledger", boards: [{ kpis: { total: 1, verified: 0, blocked: 0, ready: 1, draft: 0 } }] }) };

test("tideCollector maps tide metrics into tide.<id> with directions and skips null", () => {
  const c = tideCollector({ run: () => "warning: something\n" + payload });
  const { metrics } = c.collect();
  assert.equal(c.layer, "L2-tide-execution");
  assert.equal(metrics["tide.done_cards"].value, 4);
  assert.equal(metrics["tide.done_cards"].direction, "up");
  assert.equal(metrics["tide.sessions_per_done_card"].direction, "down");
  assert.equal(metrics["tide.refusals"].direction, "down");
  assert.equal(metrics["tide.queued_cards"].direction, "info");
  assert.equal(metrics["tide.live_sessions"], undefined);
  assert.equal(metrics["tide.refusals"].unit, "条");
});

test("tideCollector supports rows[] shape and skips non-numeric current", () => {
  const m = mapTideMetrics({ rows: [{ id: "median_claim_to_settle_min", current: 12.5, unit: "min", direction: "down", label: "x" }, { id: "bad", current: null }] });
  assert.equal(m["tide.median_claim_to_settle_min"].value, 12.5);
  assert.equal(m["tide.median_claim_to_settle_min"].unit, "min");
  assert.equal(m["tide.bad"], undefined);
});

test("failing tide run → collector error, host still ok, snapshot still produced", async () => {
  const env = { ...process.env }; delete env.TIDE_PG_HOST;
  const reg = builtinRegistry({ statfs: () => ({ bsize: 4096, blocks: 1000, bavail: 500 }), tide: { run: () => { throw new Error("tide missing"); } }, retro: fakeRetro, blueprint: fakeBlueprint });
  const snap = await collectSnapshot({ registry: reg });
  const t = snap.collectors.find((c) => c.id === "tide");
  const h = snap.collectors.find((c) => c.id === "host");
  assert.equal(t.status, "error");
  assert.match(t.error, /tide missing/);
  assert.equal(h.status, "ok");
});

test("garbage JSON → collector error rather than crash; FACET_TIDE_METRICS_CMD override is honored", async () => {
  let seen = null;
  const c = tideCollector({ env: { FACET_TIDE_METRICS_CMD: "/bin/fake" }, run: (cmd, args) => { seen = [cmd, ...args]; return "not json at all"; } });
  assert.throws(() => c.collect(), /JSON/);
  assert.deepEqual(seen, ["/bin/fake", "metrics", "show", "--json"]);
  const snap = await collectSnapshot({ registry: builtinRegistry({ tide: { run: () => "garbage" }, retro: fakeRetro, blueprint: fakeBlueprint }) });
  assert.equal(snap.collectors.find((c2) => c2.id === "tide").status, "error");
  assert.equal(snap.collectors.find((c2) => c2.id === "host").status, "ok");
});

test("builtinRegistry includes host and tide collectors", () => {
  const ids = builtinRegistry().list().map((c) => c.id);
  assert.ok(ids.includes("host"));
  assert.ok(ids.includes("tide"));
});
