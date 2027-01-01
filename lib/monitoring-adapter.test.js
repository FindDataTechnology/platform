import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createMonitoringAdapter } from "./monitoring-adapter.js";
import { builtinChannels } from "./notification-channels/index.js";

const ADAPTER_SRC = readFileSync(fileURLToPath(new URL("./monitoring-adapter.js", import.meta.url)), "utf8");
const BUILTIN_IDS = builtinChannels.map((c) => c.id);

/** Fake transport + fake ledger: record what each alert rule asked for, never touch DB/network. */
function recordingDeliver() {
  const calls = [];
  const ledgerCalls = [];
  const seq = [];
  const deliver = async (message, channels) => {
    seq.push(`deliver:${message.payload?.rule}`);
    calls.push({rule: message.payload?.rule, channels});
    return {overallSuccess: true, results: channels.map((id) => ({success: true, channelId: id, messageId: message.id}))};
  };
  const recordAlert = async (message) => {
    seq.push(`ledger:${message.payload?.rule}`);
    ledgerCalls.push(message);
    return {ok: true, messageId: `msg-${message.id}`, created: true, occurrences: 1};
  };
  return {calls, ledgerCalls, seq, deliver, recordAlert, channelsOf: (rule) => calls.find((c) => c.rule === rule)?.channels};
}

test("monitoring adapter computes heartbeat and error-rate alerts", async () => {
  let clock = 1_000_000;
  const rec = recordingDeliver();
  const adapter = createMonitoringAdapter({now: () => clock, deliver: rec.deliver, recordAlert: rec.recordAlert});

  adapter.record({category: "agent.lifecycle", type: "started", source: {kind: "agent", id: "a1"}, payload: {}});
  clock += 305_000;
  let out = await adapter.evaluate();
  assert.equal(out.results.find((r) => r.rule === "agent_stalled")?.action, "firing");
  // Exact channels, not "includes": a legacy IM id sneaking back in, or `inbox`
  // being dropped, both turn this red.
  assert.deepEqual(rec.channelsOf("agent_stalled"), ["inbox", "email"]);

  for (let i = 0; i < 10; i += 1) {
    adapter.record({category: "task.execution", type: "failed", source: {kind: "agent", id: "a1"}, payload: {}});
  }
  for (let i = 0; i < 90; i += 1) {
    adapter.record({category: "task.execution", type: "completed", source: {kind: "agent", id: "a1"}, payload: {}});
  }
  out = await adapter.evaluate();
  assert.equal(out.metrics.agentErrorRate5m, 0.1);
  assert.equal(out.metrics.taskFailureRate5m, 0.1);

  clock += 305_000;
  adapter.record({category: "agent.lifecycle", type: "started", source: {kind: "agent", id: "a1"}, payload: {}});
  out = await adapter.evaluate();
  assert.equal(out.results.find((r) => r.rule === "agent_stalled")?.action, "resolved");
});

test("every alert rule delivers to native/generic channels only", async () => {
  let clock = 1_000_000;
  const rec = recordingDeliver();
  const adapter = createMonitoringAdapter({now: () => clock, deliver: rec.deliver, recordAlert: rec.recordAlert});

  // One evaluate that trips all four rules at once.
  adapter.record({category: "agent.lifecycle", type: "started", source: {kind: "agent", id: "a1"}, payload: {}});
  clock += 305_000;
  for (let i = 0; i < 15; i += 1) {
    adapter.record({category: "task.execution", type: "failed", source: {kind: "agent", id: "a1"}, payload: {}});
  }
  for (let i = 0; i < 85; i += 1) {
    adapter.record({category: "task.execution", type: "completed", source: {kind: "agent", id: "a1"}, payload: {}});
  }
  adapter.setGauge("quotaBytes", 100);
  adapter.setGauge("usageBytes", 95);
  adapter.setGauge("pendingDistill", 1500);

  const out = await adapter.evaluate();
  for (const rule of ["agent_stalled", "agent_error_spike", "memory_quota_exceeded", "distillation_backlog"]) {
    assert.equal(out.results.find((r) => r.rule === rule)?.action, "firing", `${rule} should fire`);
  }

  // Each rule's contracted channel set, exactly.
  assert.deepEqual(rec.channelsOf("agent_stalled"), ["inbox", "email"]);
  assert.deepEqual(rec.channelsOf("agent_error_spike"), ["inbox", "email", "webhook"]);
  assert.deepEqual(rec.channelsOf("memory_quota_exceeded"), ["inbox"]);
  assert.deepEqual(rec.channelsOf("distillation_backlog"), ["inbox"]);

  for (const call of rec.calls) {
    assert.ok(call.channels.includes("inbox"), `${call.rule} must always record to inbox`);
    // Channel ids must exist in the real built-in registry: an unregistered id
    // would only ever answer `unknown_channel` skipped, i.e. a silent dead exit.
    for (const id of call.channels) {
      assert.ok(BUILTIN_IDS.includes(id), `${call.rule} routes to unregistered channel ${id}`);
    }
    assert.ok(!call.channels.includes("mattermost"), `${call.rule} must not route to a retired IM channel`);
  }
  // Delivery still reuses the single channel fanout — one call per firing rule.
  assert.equal(rec.calls.length, 4);
  // Ledger first: every firing rule files into the communication ledger before
  // its channel fanout (pairs are ledger:<rule> then deliver:<rule>).
  assert.equal(rec.ledgerCalls.length, 4);
  for (let i = 0; i < 4; i += 1) {
    assert.equal(rec.seq[2 * i].startsWith("ledger:"), true, `seq[${2 * i}] = ${rec.seq[2 * i]}`);
    assert.equal(rec.seq[2 * i + 1], `deliver:${rec.seq[2 * i].slice("ledger:".length)}`);
  }
  for (const message of rec.ledgerCalls) {
    assert.equal(message.event, `alert.${message.payload.rule}`);
    assert.equal(message.payload.summary, message.payload.rule);
  }
});

test("monitoring adapter evaluates quota and distill backlog rules", async () => {
  const rec = recordingDeliver();
  const adapter = createMonitoringAdapter({deliver: rec.deliver, recordAlert: rec.recordAlert});
  adapter.setGauge("quotaBytes", 100);
  adapter.setGauge("usageBytes", 95);
  adapter.setGauge("pendingDistill", 1500);
  const out = await adapter.evaluate();
  assert.equal(out.results.find((r) => r.rule === "memory_quota_exceeded")?.action, "firing");
  assert.equal(out.results.find((r) => r.rule === "distillation_backlog")?.action, "firing");
  assert.deepEqual(rec.channelsOf("memory_quota_exceeded"), ["inbox"]);
  assert.deepEqual(rec.channelsOf("distillation_backlog"), ["inbox"]);
  assert.equal(rec.calls.length, 2);
});

test("a re-fired alert is suppressed inside the hour window", async () => {
  let clock = 1_000_000;
  const adapter = createMonitoringAdapter({now: () => clock, deliver: async () => ({overallSuccess: true}), recordAlert: async () => ({ok: true})});
  adapter.setGauge("pendingDistill", 1500);
  assert.equal((await adapter.evaluate()).results.find((r) => r.rule === "distillation_backlog")?.action, "firing");
  adapter.setGauge("pendingDistill", 0);
  assert.equal((await adapter.evaluate()).results.find((r) => r.rule === "distillation_backlog")?.action, "resolved");
  clock += 60_000;
  adapter.setGauge("pendingDistill", 2000);
  assert.equal((await adapter.evaluate()).results.find((r) => r.rule === "distillation_backlog")?.action, "suppressed");
});

test("evaluate neither reads nor throws on a retired external IM config", async () => {
  // The adapter must not consult the retired IM webhook env at all: alerts are
  // native-channel alerts, so a missing external IM config is not an error path.
  const saved = {FD_MEMORY_QUOTA_BYTES: process.env.FD_MEMORY_QUOTA_BYTES};
  delete process.env.MATTERMOST_WEBHOOK_URL;
  delete process.env.FD_MEMORY_QUOTA_BYTES;
  try {
    const rec = recordingDeliver();
    const adapter = createMonitoringAdapter({deliver: rec.deliver, recordAlert: rec.recordAlert});
    adapter.record({category: "agent.lifecycle", type: "started", source: {kind: "agent", id: "a1"}, payload: {}});
    adapter.setGauge("pendingDistill", 1500);
    const out = await adapter.evaluate();
    assert.equal(out.results.find((r) => r.rule === "distillation_backlog")?.action, "firing");
    assert.ok(rec.calls.every((c) => c.channels.every((id) => BUILTIN_IDS.includes(id))));
  } finally {
    if (saved.FD_MEMORY_QUOTA_BYTES !== undefined) process.env.FD_MEMORY_QUOTA_BYTES = saved.FD_MEMORY_QUOTA_BYTES;
  }
});

test("broken ledger degrades open: the alert still fans out", async () => {
  const seen = [];
  const adapter = createMonitoringAdapter({
    recordAlert: async () => {
      throw new Error("ledger down");
    },
    deliver: async (message) => {
      seen.push(message.payload.rule);
      return {overallSuccess: true, results: []};
    },
  });
  adapter.setGauge("pendingDistill", 1500);
  const out = await adapter.evaluate();
  const firing = out.results.find((r) => r.rule === "distillation_backlog");
  assert.equal(firing.action, "firing");
  assert.equal(firing.ledger.ok, false);
  assert.match(firing.ledger.error, /ledger down/);
  assert.deepEqual(seen, ["distillation_backlog"]);
});

test("monitoring-adapter source carries no retired IM channel or module", () => {
  assert.equal(/mattermost/i.test(ADAPTER_SRC), false, "lib/monitoring-adapter.js must not mention a retired IM brand");
  assert.equal(ADAPTER_SRC.includes("mattermost-notify"), false, "must not import the deleted specialist module");
  // Guard the guard: the scan really reads the file we think it reads.
  assert.ok(ADAPTER_SRC.includes("createMonitoringAdapter"), "source scan must have loaded the adapter module");
});
