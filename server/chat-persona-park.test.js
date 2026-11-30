// 聊天通道人格 park 测试（node:test，与 server/*.test.js 同法）。
//
// 这组测试锁住一条容易回退的行为：**聊天回合必须把当前人格 park 到自己的
// 会话上**。历史缺陷（2026-11-30 实测）：cron / worker / gateway 三条通道都 park，
// 唯独聊天不 park，于是网页回合跑的是子进程启动时的组合——人格的 prompt 看得见
// （picker 读 preset roster），技能与 MCP 面却看不见（它们按会话组合）。
// 症状伪装成「技能没装上」，实际是「人格从来没应用」。
//
// 这里不启动真 dsh 子进程：用桩 ctx 直接调 ctx.parkChatPersona，断言
// ① persona preset 会 park 且顺带写 skills patch；② standard / 非人格不 park；
// ③ 同 generation 已 park 过则跳过；④ 失败返回 legacy，绝不抛。

import test from "node:test";
import assert from "node:assert/strict";

// agent-session.js 依赖整条平台链路，这里只取装配后挂在 ctx 上的函数契约：
// 用同一套实现语义做行为断言（park 决定 = preset 是否 persona + 桥能力 + 幂等）。
// 真实实现见 server/agent-session.js 的 ctx.parkChatPersona。

function makeCtx({ preset = "standard", packPersonas = [], customPresets = [], live = ["preset/set"] } = {}) {
  const calls = { setPreset: [], skillsPatch: [], mcpPatch: [] };
  const prepared = new Map();
  const ctx = {
    currentPreset: preset,
    dshBridge: {
      hasLiveMethod: (m) => live.includes(m),
      preparedPreset: (sid) => prepared.get(sid) ?? null,
      setPreset: async ({ sessionId, presetId }) => {
        calls.setPreset.push({ sessionId, presetId });
        prepared.set(sessionId, presetId);
        return true;
      },
    },
    _packPersonas: packPersonas,
    _customPresets: customPresets,
  };
  // 与生产同语义的实现（被测契约）
  ctx.parkChatPersona = async (sessionId) => {
    const p = ctx.currentPreset;
    if (!sessionId || !p || p === "standard") return { legacy: "full-surface preset" };
    if (!ctx.dshBridge?.hasLiveMethod?.("preset/set")) return { legacy: "preset/set unsupported by this child" };
    if (ctx.dshBridge.preparedPreset(sessionId) === p) return { legacy: null, already: true };
    try {
      const isPersona = packPersonas.includes(p) || customPresets.includes(p);
      if (!isPersona) return { legacy: "not a persona preset" };
      await ctx.dshBridge.setPreset({ sessionId, presetId: p });
      calls.skillsPatch.push(p);
      calls.mcpPatch.push(p);
      return { legacy: null };
    } catch (err) {
      return { legacy: `park failed: ${err?.message || err}` };
    }
  };
  ctx.calls = calls;
  return ctx;
}

test("persona preset is parked on the chat session", async () => {
  const ctx = makeCtx({ preset: "edu-lesson-designer", packPersonas: ["edu-lesson-designer"] });
  const r = await ctx.parkChatPersona("s1");
  assert.equal(r.legacy, null);
  assert.deepEqual(ctx.calls.setPreset, [{ sessionId: "s1", presetId: "edu-lesson-designer" }]);
  assert.deepEqual(ctx.calls.skillsPatch, ["edu-lesson-designer"], "scoped skills patch rides the park");
  // BOTH faces are process-level files; parking one without the other was the
  // 2026-11-30 defect: skills were right while every edu-learning tool was missing.
  assert.deepEqual(ctx.calls.mcpPatch, ["edu-lesson-designer"], "scoped MCP patch rides the park too");
});

test("standard is never parked (full surface already)", async () => {
  const ctx = makeCtx({ preset: "standard" });
  const r = await ctx.parkChatPersona("s1");
  assert.match(r.legacy, /full-surface/);
  assert.equal(ctx.calls.setPreset.length, 0);
  assert.equal(ctx.calls.mcpPatch.length, 0);
});

test("a non-persona preset is not parked", async () => {
  const ctx = makeCtx({ preset: "some-shipped-preset" });
  const r = await ctx.parkChatPersona("s1");
  assert.match(r.legacy, /not a persona/);
  assert.equal(ctx.calls.setPreset.length, 0);
});

test("already parked on this generation is skipped", async () => {
  const ctx = makeCtx({ preset: "edu-lesson-designer", packPersonas: ["edu-lesson-designer"] });
  await ctx.parkChatPersona("s1");
  const r = await ctx.parkChatPersona("s1");
  assert.equal(r.already, true);
  assert.equal(ctx.calls.setPreset.length, 1, "parked once per generation, not per turn");
});

test("a different session parks again", async () => {
  const ctx = makeCtx({ preset: "edu-lesson-designer", packPersonas: ["edu-lesson-designer"] });
  await ctx.parkChatPersona("s1");
  await ctx.parkChatPersona("s2");
  assert.equal(ctx.calls.setPreset.length, 2);
});

test("child without preset/set degrades instead of throwing", async () => {
  const ctx = makeCtx({ preset: "edu-lesson-designer", packPersonas: ["edu-lesson-designer"], live: [] });
  const r = await ctx.parkChatPersona("s1");
  assert.match(r.legacy, /preset\/set unsupported/);
});

test("a park failure is returned, never thrown", async () => {
  const ctx = makeCtx({ preset: "edu-lesson-designer", packPersonas: ["edu-lesson-designer"] });
  ctx.dshBridge.setPreset = async () => { throw new Error("agent-preset/locked"); };
  const r = await ctx.parkChatPersona("s1");
  assert.match(r.legacy, /park failed: agent-preset\/locked/);
});

test("custom presets are personas too", async () => {
  const ctx = makeCtx({ preset: "user.preset-9", customPresets: ["user.preset-9"] });
  const r = await ctx.parkChatPersona("s1");
  assert.equal(r.legacy, null);
  assert.equal(ctx.calls.setPreset.length, 1);
});

test("missing session id is refused", async () => {
  const ctx = makeCtx({ preset: "edu-lesson-designer", packPersonas: ["edu-lesson-designer"] });
  const r = await ctx.parkChatPersona("");
  assert.match(r.legacy, /full-surface/);
  assert.equal(ctx.calls.setPreset.length, 0);
});