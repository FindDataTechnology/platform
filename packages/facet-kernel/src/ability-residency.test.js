import test from "node:test";
import assert from "node:assert/strict";

import {
  resolveResidencyPolicy,
  resolveResidencyMode,
  simulateResidency,
} from "./ability-residency.js";

const SPAWN_COLD = { mountModes: ["spawn"], warmPool: "cold", isolation: "pod" };

test("档案没有可承载形态：明确 unsupported，不装作按需", () => {
  const out = simulateResidency({ profile: {}, events: [{ at: 0 }] });
  assert.equal(out.ok, false);
  assert.equal(out.code, "ability_residency_unsupported");
});

test("只有 resident：如实报 resident，不谎称按需", () => {
  assert.deepEqual(resolveResidencyMode({ mountModes: ["resident"] }), { mode: "resident", ok: true, code: null });
  assert.deepEqual(resolveResidencyMode({ mountModes: ["service"] }), { mode: "service", ok: true, code: null });
  assert.equal(resolveResidencyMode({ mountModes: ["spawn", "resident"] }).mode, "spawn");
});

test("策略：未知键与非法值都记 note，不静默吞", () => {
  const { policy, notes } = resolveResidencyPolicy({ idleReleaseSeconds: -5, bogus: 1 });
  assert.equal(policy.idleReleaseSeconds, 120);
  assert.equal(notes.length, 2);
});

test("一天三次调用：按需只有几秒算账，比值远大于 1", () => {
  const events = [
    { at: 3600, traceId: "a", units: 10, sessionId: "s1" },
    { at: 43200, traceId: "b", units: 10, sessionId: "s2" },
    { at: 82800, traceId: "c", units: 10, sessionId: "s3" },
  ];
  const out = simulateResidency({ profile: SPAWN_COLD, policy: { idleReleaseSeconds: 60 }, events });
  assert.equal(out.ok, true);
  assert.equal(out.mode, "spawn");
  assert.equal(out.coldStarts, 3);
  assert.equal(out.awakeSeconds, 180); // 3 段 × 60s
  assert.equal(out.residentSecondsIfAlwaysOn, 82860);
  assert.ok(out.savedRatio > 400, `savedRatio 应远大于 1，实际 ${out.savedRatio}`);
  assert.equal(out.releases, 3);
});

test("密集调用不抖动：同一会话在 idle 窗口内续命，只算一段", () => {
  const events = [
    { at: 0, traceId: "a", units: 1, sessionId: "s1" },
    { at: 30, traceId: "b", units: 1, sessionId: "s1" },
    { at: 90, traceId: "c", units: 1, sessionId: "s1" },
  ];
  const out = simulateResidency({ profile: SPAWN_COLD, policy: { idleReleaseSeconds: 120 }, events });
  assert.equal(out.coldStarts, 1);
  assert.equal(out.awakeSeconds, 210); // 0..210
  assert.equal(out.sessions[0].segments, 1);
});

test("warm 窗口内再来调用：复用槽，不重新冷启；超窗口才冷启", () => {
  const warm = simulateResidency({
    profile: SPAWN_COLD,
    policy: { idleReleaseSeconds: 10, warmHoldSeconds: 600, warmSlots: 1 },
    events: [
      { at: 0, traceId: "a", units: 1 },
      { at: 100, traceId: "b", units: 1 },
    ],
  });
  assert.equal(warm.coldStarts, 1);
  assert.equal(warm.warmReuses, 1);

  const cold = simulateResidency({
    profile: SPAWN_COLD,
    policy: { idleReleaseSeconds: 10, warmHoldSeconds: 60, warmSlots: 1 },
    events: [
      { at: 0, traceId: "a", units: 1 },
      { at: 100, traceId: "b", units: 1 },
    ],
  });
  assert.equal(cold.coldStarts, 2);
  assert.equal(cold.warmReuses, 0);
});

test("warmSlots=0：每次唤醒都冷启（如实记账，不假装有缓存）", () => {
  const out = simulateResidency({
    profile: SPAWN_COLD,
    policy: { idleReleaseSeconds: 10, warmHoldSeconds: 600, warmSlots: 0 },
    events: [
      { at: 0, traceId: "a", units: 1 },
      { at: 100, traceId: "b", units: 1 },
    ],
  });
  assert.equal(out.coldStarts, 2);
  assert.equal(out.warmReuses, 0);
});

test("跨唤醒会话身份不变：同一 sessionId 多段仍是一条记录", () => {
  const out = simulateResidency({
    profile: SPAWN_COLD,
    policy: { idleReleaseSeconds: 10 },
    events: [
      { at: 0, traceId: "a", units: 1, sessionId: "s1" },
      { at: 3600, traceId: "b", units: 1, sessionId: "s1" },
    ],
  });
  assert.equal(out.sessions.length, 1);
  assert.equal(out.sessions[0].segments, 2);
  assert.equal(out.sessions[0].identityStable, true);
});

test("分段数超上限：ok=false 并点名会话，避免无限续命", () => {
  const events = Array.from({ length: 5 }, (_, i) => ({ at: i * 3600, traceId: `t${i}`, sessionId: "s1" }));
  const out = simulateResidency({ profile: SPAWN_COLD, policy: { maxWakeSegments: 3 }, events });
  assert.equal(out.ok, false);
  assert.equal(out.code, "ability_residency_segments_exceeded");
  assert.deepEqual(out.segmentsExceeded, ["s1"]);
});

test("并发排队不在本规划器里假装：只出驻留账，不编等待秒数", () => {
  const out = simulateResidency({
    profile: SPAWN_COLD,
    policy: { idleReleaseSeconds: 120 },
    events: [
      { at: 0, traceId: "a", units: 1, sessionId: "s1" },
      { at: 10, traceId: "b", units: 1, sessionId: "s2" },
    ],
  });
  assert.equal(out.queuedSeconds, undefined);
  assert.equal(out.sessions.length, 2);
});

test("空序列：报零，不算错误", () => {
  const out = simulateResidency({ profile: SPAWN_COLD, events: [] });
  assert.equal(out.ok, true);
  assert.equal(out.calls, 0);
  assert.equal(out.savedRatio, null);
});
