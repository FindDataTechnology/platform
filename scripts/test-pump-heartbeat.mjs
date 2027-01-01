// scripts/test-pump-heartbeat.mjs
// tide-pump-heartbeat-and-versioned-launcher 1.1 验收：四态（alive/stale/dead/
// unreadable）+ 阈值边界 + 负例自证（新鲜心跳不报警、stale 必报且具名）。
//
// 判据纪律（constraint: criterion-must-fire-on-real-data）：每条判据都要有
// 负例——「新鲜心跳 → alive」和「陈旧心跳 → stale」必须真的走不同分支，
// 否则探针就是个永远绿的摆设。
//
// 阈值的真实形状（2026-12-19 实测）：一拍墙钟可以是 150-420s（drive 段可跑满
// DRIVE_CAP）。阈值 45s 会把健康泵判红——所以缺省 600s，且这里专门钉住
// 「420s 的慢 drive 仍然 alive、> 阈值才 stale」这两条边界。

import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyHeartbeat, readHeartbeat, TICK_MS, DEFAULT_STALE_MS } from "./probe-pump-heartbeat.mjs";

const NOW = 1_800_000_000_000;

test("alive：龄期 1 拍、进程在 → alive（负例：新鲜心跳不得报警）", () => {
  const v = classifyHeartbeat({ heartbeatAt: NOW - TICK_MS, now: NOW, running: true });
  assert.equal(v.state, "alive");
  assert.equal(v.ticks, 1);
});

test("alive：420s 的慢 drive 段仍 alive（阈值必须大于最长有界段）", () => {
  // 这条是 2026-12-19 的真实教训：阈值取 45s 时健康的泵每拍都被判 stale。
  const v = classifyHeartbeat({ heartbeatAt: NOW - 420_000, now: NOW, running: true });
  assert.equal(v.state, "alive", "420s 的 drive 是被 timeout 保护的有界段，不算挂起");
});

test("stale：恰好等于阈值 → stale（边界，>= 即报）", () => {
  const v = classifyHeartbeat({ heartbeatAt: NOW - DEFAULT_STALE_MS, now: NOW, running: true });
  assert.equal(v.state, "stale");
  assert.match(v.reason, /没推进/);
});

test("alive 边界：阈值少 1ms → 仍 alive（边界负例，证明判据有区分度）", () => {
  const v = classifyHeartbeat({ heartbeatAt: NOW - (DEFAULT_STALE_MS - 1), now: NOW, running: true });
  assert.equal(v.state, "alive");
});

test("stale 真值：82 分钟没动的那种停摆 → stale 且具名（本夜实测形态）", () => {
  const v = classifyHeartbeat({ heartbeatAt: NOW - 82 * 60_000, now: NOW, running: true });
  assert.equal(v.state, "stale");
  assert.equal(v.ticks, Math.floor((82 * 60_000) / TICK_MS));
  assert.match(v.reason, /活着但挂起/);
});

test("dead：进程不存在 → dead（优先于龄期，别把崩溃说成卡住）", () => {
  const v = classifyHeartbeat({ heartbeatAt: NOW - 1000, now: NOW, running: false });
  assert.equal(v.state, "dead");
  assert.match(v.reason, /进程不存在/);
});

test("dead：进程不存在且无心跳 → dead，不因缺心跳误报 unreadable", () => {
  const v = classifyHeartbeat({ heartbeatAt: null, now: NOW, running: false });
  assert.equal(v.state, "dead");
  assert.equal(v.ageMs, null);
});

test("unreadable：进程在但心跳读不出 → unreadable（判不出，绝不升级成 alive）", () => {
  const v = classifyHeartbeat({ heartbeatAt: null, now: NOW, running: true });
  assert.equal(v.state, "unreadable");
});

test("自定义阈值生效（TIDE_PUMP_STALE_MS 的语义）", () => {
  const v = classifyHeartbeat({ heartbeatAt: NOW - 30_000, now: NOW, running: true, thresholdMs: 20_000 });
  assert.equal(v.state, "stale");
});

test("readHeartbeat：文件缺失 → present=false, at=null", () => {
  const r = readHeartbeat("/nope/pump.heartbeat", { exists: () => false });
  assert.deepEqual(r, { present: false, at: null });
});

test("readHeartbeat：垃圾内容 → present=true, at=null（交给 unreadable）", () => {
  const r = readHeartbeat("/x", { exists: () => true, readFile: () => "not-a-number" });
  assert.deepEqual(r, { present: true, at: null });
});

test("readHeartbeat：真实 epoch ms → 读出数值", () => {
  const r = readHeartbeat("/x", { exists: () => true, readFile: () => `${NOW}\n` });
  assert.deepEqual(r, { present: true, at: NOW });
});
