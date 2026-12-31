import test from "node:test";
import assert from "node:assert/strict";
import {
  deterministicTideWatchHealthy,
  runStewardDutyRound,
  validateDutyOutput,
} from "../lib/steward-duty-workflow.js";

const manifest = {
  id: "facet-steward-team",
  agents: [
    { id: "planner", name: "计划官", serving: { card: { skills: [{ id: "watch.observe" }, { id: "watch.report" }] } } },
    { id: "steward", name: "主理人", serving: { card: { skills: [{ id: "watch.escalate" }] } } },
  ],
};

function healthyInput() {
  return {
    collectedAt: "2026-12-28T01:30:00.000Z",
    host: "mac",
    pump: { heartbeatAt: 1, heartbeatAgeMs: 1200, heartbeatFresh: true, launchAlive: true, slotWorkers: 18 },
    disk: { ok: true, mount: "/", availGiB: 55, usedPercent: 70 },
    load: { ok: true, load1: 1.2, load5: 1.1, load15: 1.0 },
    swap: { ok: true, totalMiB: 3072, usedMiB: 100, usedPercent: 3 },
    facetWork: { ok: true, backend: "postgres", space: "tide", count: 441 },
    tide: { ok: true, waves: 3, openWaves: 1 },
    runtime: { ok: true, observedAt: "2026-12-28T01:30:00.000Z", stale: false, degraded: false },
    flags: [],
  };
}

test("deterministic tide-watch healthy verdict satisfies the duty output contract", () => {
  const out = deterministicTideWatchHealthy(healthyInput());
  assert.equal(out.status, "healthy");
  assert.deepEqual(validateDutyOutput(out), { ok: true, errors: [] });
  assert.match(out.summary, /未调用模型/);
});

test("deterministic healthy tide-watch skips openSession (no model token spend)", async () => {
  let opened = 0;
  const r = await runStewardDutyRound({
    duty: "tide-watch",
    manifest,
    collect: async () => ({ input: healthyInput(), inputSource: { kind: "collected" } }),
    openSession: () => {
      opened += 1;
      throw new Error("model should not be called for healthy metrics");
    },
    noWrite: true,
    consumeInbox: false,
    escalation: false,
    env: { ...process.env, STEWARD_WATCH_DETERMINISTIC: "1" },
  });
  assert.equal(opened, 0);
  assert.equal(r.status, "healthy");
  assert.equal(r.validated, true);
  assert.equal(r.exitCode, 0);
  assert.equal(r.chat.harness, "metrics-monitor");
  assert.equal(r.memory.reason, "deterministic-metrics-only");
});

test("flagged tide-watch metrics still fall through to the ACP diagnostic turn", async () => {
  let opened = 0;
  const bad = healthyInput();
  bad.flags = ["pump_heartbeat_stale_or_unreadable"];
  bad.pump.heartbeatFresh = false;
  const r = await runStewardDutyRound({
    duty: "tide-watch",
    manifest,
    collect: async () => ({ input: bad, inputSource: { kind: "collected" } }),
    openSession: () => {
      opened += 1;
      return {
        session: {
          async turn() {
            return {
              text: JSON.stringify({
                status: "issue",
                summary: "泵心跳过期",
                evidence: [{ command: "pump.heartbeat", result: "stale" }],
                changes: [],
                escalate: null,
                needsUserDecision: false,
                activeIncidents: ["pump-heartbeat-stale"],
              }),
              stopReason: "end_turn",
            };
          },
        },
      };
    },
    noWrite: true,
    consumeInbox: false,
    escalation: false,
    env: { ...process.env, STEWARD_WATCH_DETERMINISTIC: "1" },
  });
  assert.equal(opened, 1);
  assert.equal(r.status, "issue");
  assert.equal(r.validated, true);
  assert.equal(r.exitCode, 3);
});