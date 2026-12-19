// dsh-events usage 细项累积 + 回合署名 + 子代理汇总（conversation-multi-agent-ux 1.3）。
//
// 判据：
//   - 多 step 回合 usageDetail 按 step 累加（input/output/cacheRead/cacheWrite/reasoning/steps，
//     运行时未报记 null 不补 0；整轮未报则 usageDetail 缺省）
//   - T.usage 仍为最后一步
//   - subagentUsageByParent 汇总挂 subagentTokens
//   - speaker 由 preset roster 名称与本回合模型与 harness(dsh) 组成，查无名称退回 id；
//     fan-out 路径可在回合态预置 speaker（member）与 mentionTarget，done 照原样带出
//   - done 载荷 additive 带 speaker 与 usageDetail

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Isolated store: the rollup reads the real DB, so both the app db and the
// credential key must land in a throwaway dir (never the repo's data/auth).
const TMP = mkdtempSync(join(tmpdir(), "dsh-usage-"));
process.env.DB_PATH = join(TMP, "app.db");
process.env.PLATFORM_DATA_DIR = TMP;

const { attachDshEvents } = await import("./dsh-events.js");

after(() => rmSync(TMP, { recursive: true, force: true }));

// ── 最小 ctx：finishTurn / handleDshEvent 只摸这些 ──────────────────────────

function buildCtx(overrides = {}) {
  const ctx = {
    dshSessionId: "sess-1",
    currentAgentId: "agt-1",
    cellUserEmail: "owner@x",
    runtimeOwnerEmail: "owner@x",
    runtimeModel: { id: "model-a", provider: "test" },
    currentPreset: "preset-a",
    turnStateBySession: new Map(),
    turnBuffers: new Map(),
    turnBufferFor: (sid) => ctx.turnBuffers.get(sid) ?? null,
    resetTurnBuffer: (sid) => ctx.turnBuffers.delete(sid),
    sent: [],
    sendToViewers: (sid, data) => ctx.sent.push({ sid, data }),
    broadcastSessions: async () => {},
    onRuntimeIdle: () => {},
    presetRoster: [{ id: "preset-a", name: "合同审查官" }],
    db: { getHiddenAgents: () => [] },
    ...overrides,
  };
  ctx.webTurnSessions = new Set();
  ctx.turnStateFor = (sid) => {
    let T = ctx.turnStateBySession.get(sid);
    if (!T) {
      T = {
        isStreaming: false,
        origin: null,
        startedAt: null,
        error: null,
        toolNames: new Map(),
        blocks: [],
        usage: null,
        promptStopped: false,
        currentTurnId: null,
        streamedText: false,
        reasoningFilter: null,
        chartScopeSince: null,
      };
      ctx.turnStateBySession.set(sid, T);
    }
    return T;
  };
  const sid = ctx.dshSessionId;
  const T = ctx.turnStateFor(sid);
  T.isStreaming = true;
  T.origin = { user: "owner@x", sessionId: sid };
  T.startedAt = Date.now() - 2000;
  ctx.turnBuffers.set(sid, { events: [], bytes: 0, overflow: false });
  return ctx;
}

// ── 事件发射 ────────────────────────────────────────────────────────────────

function emitAssistantMessage(ctx, sid, stepUsage) {
  ctx.handleDshEvent({
    method: "session.event",
    params: {
      sessionId: sid,
      event: {
        type: "assistant/message",
        data: {
          message: { content: [{ type: "text", text: `回答第 ${stepUsage?.step || 1} 步` }] },
          usage: stepUsage,
        },
      },
    },
  });
}

function emitTurnEnd(ctx, sid) {
  ctx.handleDshEvent({
    method: "session.event",
    params: { sessionId: sid, event: { type: "turn/end", data: { reason: { kind: "stop" } } } },
  });
}

function emitSessionIdle(ctx, sid) {
  ctx.handleDshEvent({ method: "session.status", params: { sessionId: sid, status: "idle" } });
}

const doneOf = (ctx) => ctx.sent.find((s) => s.data.type === "done");

// ── 测试 ─────────────────────────────────────────────────────────────────────

test("单 step 回合：usageDetail 等于该 step 的 usage，done 带 speaker 与 usageDetail", async () => {
  const ctx = buildCtx();
  attachDshEvents(ctx);

  emitAssistantMessage(ctx, "sess-1", { inputTokens: 100, outputTokens: 50, model: "model-a" });
  emitTurnEnd(ctx, "sess-1");
  emitSessionIdle(ctx, "sess-1");

  const done = doneOf(ctx);
  assert.ok(done, "应有 done 事件");
  assert.deepEqual(done.data.usage, { inputTokens: 100, outputTokens: 50 }, "usage=最后一步");
  assert.ok(done.data.usageDetail, "done additive 带 usageDetail");
  const ud = done.data.usageDetail;
  assert.equal(ud.inputTokens, 100);
  assert.equal(ud.outputTokens, 50);
  assert.equal(ud.cacheReadTokens, null, "未报字段为 null");
  assert.equal(ud.cacheWriteTokens, null);
  assert.equal(ud.reasoningTokens, null);
  assert.equal(ud.subagentTokens, null);
  assert.equal(ud.steps, 1);
  assert.deepEqual(done.data.speaker, {
    kind: "preset",
    id: "preset-a",
    name: "合同审查官",
    model: "model-a",
    harness: "dsh",
  });
});

test("多 step 回合：usageDetail 按 step 累加（input/output/cacheRead/cacheWrite/reasoning/steps）", async () => {
  const ctx = buildCtx();
  attachDshEvents(ctx);

  emitAssistantMessage(ctx, "sess-1", { inputTokens: 100, outputTokens: 50, step: 1 });
  emitAssistantMessage(ctx, "sess-1", { inputTokens: 150, outputTokens: 60, cacheReadTokens: 30, step: 2 });
  emitAssistantMessage(ctx, "sess-1", {
    inputTokens: 200, outputTokens: 70, cacheReadTokens: 30, cacheWriteTokens: 10, reasoningTokens: 20, step: 3,
  });
  emitTurnEnd(ctx, "sess-1");
  emitSessionIdle(ctx, "sess-1");

  const ud = doneOf(ctx).data.usageDetail;
  assert.equal(ud.inputTokens, 450, "100+150+200");
  assert.equal(ud.outputTokens, 180, "50+60+70");
  assert.equal(ud.cacheReadTokens, 30);
  assert.equal(ud.cacheWriteTokens, 10);
  assert.equal(ud.reasoningTokens, 20);
  assert.equal(ud.steps, 3);
});

test("多 step 回合：运行时未报字段记 null（不补 0）", async () => {
  const ctx = buildCtx();
  attachDshEvents(ctx);

  emitAssistantMessage(ctx, "sess-1", { inputTokens: 100, outputTokens: 50, step: 1 });
  emitAssistantMessage(ctx, "sess-1", { inputTokens: 150, outputTokens: 60, step: 2 });
  emitTurnEnd(ctx, "sess-1");
  emitSessionIdle(ctx, "sess-1");

  const ud = doneOf(ctx).data.usageDetail;
  assert.equal(ud.inputTokens, 250);
  assert.equal(ud.outputTokens, 110);
  assert.equal(ud.cacheReadTokens, null, "未报 cacheRead 为 null");
  assert.equal(ud.cacheWriteTokens, null, "未报 cacheWrite 为 null");
  assert.equal(ud.reasoningTokens, null, "未报 reasoning 为 null");
  assert.equal(ud.steps, 2);
});

test("T.usage 仍为最后一步的 input/output（live context size）", async () => {
  const ctx = buildCtx();
  attachDshEvents(ctx);

  emitAssistantMessage(ctx, "sess-1", { inputTokens: 100, outputTokens: 50, step: 1 });
  emitAssistantMessage(ctx, "sess-1", { inputTokens: 200, outputTokens: 80, step: 2 });
  emitTurnEnd(ctx, "sess-1");
  emitSessionIdle(ctx, "sess-1");

  const done = doneOf(ctx);
  assert.deepEqual(done.data.usage, { inputTokens: 200, outputTokens: 80 }, "usage=最后一步");
  assert.equal(done.data.usageDetail.inputTokens, 300, "usageDetail=累加");
  assert.equal(done.data.usageDetail.outputTokens, 130);
});

test("子代理汇总：subagentUsageByParent 记录挂到 usageDetail.subagentTokens", async () => {
  const db = await import("../db.js");
  await db.initDb();
  const { subagentUsageByParent, recordSubagentUsage } = await import("./usage-telemetry.js");

  recordSubagentUsage({
    childSessionId: "child-1", parentSessionId: "sess-1", parentTurnId: "turn-1",
    agentId: "sub-1", outcome: "ok", model: "model-a", attributionSource: "upstream",
    promptTokens: 100, completionTokens: 50, startedAt: Date.now() - 1000,
  });
  recordSubagentUsage({
    childSessionId: "child-2", parentSessionId: "sess-1", parentTurnId: "turn-1",
    agentId: "sub-2", outcome: "ok", model: "model-a", attributionSource: "dispatch",
    promptTokens: 200, completionTokens: 100, startedAt: Date.now() - 500,
  });

  const ctx = buildCtx();
  ctx.turnStateFor("sess-1").currentTurnId = "turn-1";
  attachDshEvents(ctx);

  emitAssistantMessage(ctx, "sess-1", { inputTokens: 100, outputTokens: 50, step: 1 });
  emitAssistantMessage(ctx, "sess-1", { inputTokens: 150, outputTokens: 60, step: 2 });
  emitTurnEnd(ctx, "sess-1");
  emitSessionIdle(ctx, "sess-1");

  const ud = doneOf(ctx).data.usageDetail;
  assert.equal(ud.subagentTokens, 450, "(100+50)+(200+100)");
  assert.equal(subagentUsageByParent({ parentSessionId: "sess-1", parentTurnId: "turn-1" }).length, 2);
});

test("speaker：查无 roster 名称退回 id", async () => {
  const ctx = buildCtx({ currentPreset: "missing-preset" });
  attachDshEvents(ctx);

  emitAssistantMessage(ctx, "sess-1", { inputTokens: 100, outputTokens: 50 });
  emitTurnEnd(ctx, "sess-1");
  emitSessionIdle(ctx, "sess-1");

  const sp = doneOf(ctx).data.speaker;
  assert.equal(sp.kind, "preset");
  assert.equal(sp.id, "missing-preset");
  assert.equal(sp.name, "missing-preset", "查无名称退回 id");
});

test("fan-out 接缝：回合态预置的 member speaker 原样带到 done", async () => {
  const ctx = buildCtx();
  const member = { kind: "member", id: "mem-1", name: "法务顾问", model: "model-b", harness: "dsh" };
  ctx.turnStateFor("sess-1").speaker = member;
  attachDshEvents(ctx);

  emitAssistantMessage(ctx, "sess-1", { inputTokens: 100, outputTokens: 50 });
  emitTurnEnd(ctx, "sess-1");
  emitSessionIdle(ctx, "sess-1");

  assert.deepEqual(doneOf(ctx).data.speaker, member, "预置 speaker（member）不被 preset 兜底覆盖");
});

test("harness 固定为 dsh（壹座内建运行时）", async () => {
  const ctx = buildCtx();
  attachDshEvents(ctx);

  emitAssistantMessage(ctx, "sess-1", { inputTokens: 100, outputTokens: 50 });
  emitTurnEnd(ctx, "sess-1");
  emitSessionIdle(ctx, "sess-1");

  assert.equal(doneOf(ctx).data.speaker.harness, "dsh");
});

test("done 载荷 additive：旧字段保留（usage），新字段追加（speaker, usageDetail）", async () => {
  const ctx = buildCtx();
  attachDshEvents(ctx);

  emitAssistantMessage(ctx, "sess-1", { inputTokens: 100, outputTokens: 50 });
  emitTurnEnd(ctx, "sess-1");
  emitSessionIdle(ctx, "sess-1");

  const done = doneOf(ctx);
  assert.ok(done.data.usage);
  assert.ok(done.data.speaker);
  assert.ok(done.data.usageDetail);
  assert.deepEqual(done.data.usage, { inputTokens: 100, outputTokens: 50 });
});

test("无 usage 上报的回合：usageDetail 缺省（不伪造 0），speaker 仍在", async () => {
  const ctx = buildCtx();
  attachDshEvents(ctx);

  emitTurnEnd(ctx, "sess-1");
  emitSessionIdle(ctx, "sess-1");

  const done = doneOf(ctx);
  assert.equal(done.data.usage, undefined, "旧 behavior：usage 缺省");
  assert.ok(done.data.speaker, "角色已知，speaker 仍应在");
  assert.equal(done.data.usageDetail, undefined, "未上报 ≠ 0：整轮无 usage 时不给零值细项");
});
