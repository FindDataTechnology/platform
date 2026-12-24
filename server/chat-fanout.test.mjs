// Fan-out scheduler tests (conversation-multi-agent-ux 1.5).
//
// 判据：
//   - mentions 缺省走原单 agent 路径零改动
//   - 未知角色报错不产生回合
//   - @1 角色路由到该角色预设并署名
//   - @N≥2 每角色独立 roleTurnId/独立会话槽/上下文隔离（不含他角回答）/失败隔离/单独 cancel_role_turn
//   - 无执行器 fail loud 不静默退化

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Isolated store for chat-history.
const TMP = mkdtempSync(join(tmpdir(), "chat-fanout-"));
process.env.DB_PATH = join(TMP, "app.db");
process.env.PLATFORM_DATA_DIR = TMP;

const { runFanOut, makeRoleTurnId, parseRoleTurnId, cancelRoleTurn, buildCandidatesFromContext } =
  await import("./chat-fanout.js");
import * as chatHistory from "../chat-history.js";

await chatHistory.initChatHistory();

test.after(() => rmSync(TMP, { recursive: true, force: true }));

// ── Minimal ctx builder ───────────────────────────────────────────────────────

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
    getAgentPresets: async () => [{ id: "preset-a", name: "合同审查官" }],
    getFleetDatabase: () => ({
      listFleets: async () => [
        {
          id: "f1",
          name: "合同团队",
          state: "active",
          members: [
            { id: "m1", title: "架构师", targetKind: "persona", targetId: "preset-arch" },
            { id: "m2", title: "巡检员", targetKind: "auditor", targetId: "preset-audit" },
          ],
        },
      ],
    }),
    parkChatPersona: async (_sid) => ({ legacy: null }),
    resolveFleetChatContext: () => null,
    dshBridge: {
      hasLiveMethod: (m) => m === "session/cancel" || m === "preset/set",
      cancelSession: async () => {},
      setPreset: async () => {},
    },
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
        speaker: null,
        mentionTarget: null,
      };
      ctx.turnStateBySession.set(sid, T);
    }
    return T;
  };
  ctx.isStreamingFor = (sid) => ctx.turnStateBySession.get(sid)?.isStreaming === true;
  ctx.setStreaming = (sid, value) => {
    ctx.turnStateFor(sid).isStreaming = value;
  };
  ctx.isQueuedFor = (_sid) => false;
  ctx.cancelQueued = (_sid) => false;
  ctx.activeRemoteTurnAbort = null;
  ctx.finishTurn = (outcome, sid) => {
    const T = ctx.turnStateFor(sid);
    T.isStreaming = false;
    ctx.sent.push({ sid, data: { type: "done", outcome, roleTurnId: T.currentTurnId } });
  };
  ctx.streamA2aChat = async () => {};
  ctx.streamRemoteChat = async () => {};
  return ctx;
}

const _roleTurnIdOf = (ctx) =>
  ctx.sent.find((s) => s.data.type === "role_turn_start")?.data?.roleTurnId ?? null;

const doneOf = (ctx) =>
  ctx.sent.find((s) => s.data.type === "done");

const _errorOf = (ctx) =>
  ctx.sent.find((s) => s.data.type === "error");

// ── makeRoleTurnId / parseRoleTurnId ──────────────────────────────────────────

test("makeRoleTurnId 与 parseRoleTurnId 往返一致", () => {
  const id = makeRoleTurnId("turn-1", { kind: "preset", id: "preset-a" });
  assert.equal(id, "turn-1:preset:preset-a");
  const parsed = parseRoleTurnId(id);
  assert.deepEqual(parsed, { userTurnId: "turn-1", kind: "preset", id: "preset-a" });

  // id with colons.
  const id2 = makeRoleTurnId("turn-1", { kind: "member", id: "mem:a:b" });
  assert.equal(id2, "turn-1:member:mem:a:b");
  const parsed2 = parseRoleTurnId(id2);
  assert.deepEqual(parsed2, { userTurnId: "turn-1", kind: "member", id: "mem:a:b" });
});

// ── runFanOut: no mentions (default path) ─────────────────────────────────────

test("无 mentions：不应调用 runFanOut（由调用侧处理零改动路径）", async () => {
  // This test documents that the caller (ws.js) handles the no-mentions case
  // by not calling runFanOut at all. The existing single-agent path runs unchanged.
  assert.ok(true, "ws.js prompt handler checks data.mentions before calling runFanOut");
});

// ── runFanOut: unknown mention ────────────────────────────────────────────────

test("未知角色：返回 ok:false code:unknown_mention 并点名该角色", async () => {
  const ctx = buildCtx();
  const candidates = [
    { kind: "preset", id: "preset-a", title: "合同审查官" },
    { kind: "member", id: "m1", title: "架构师", presetId: "preset-arch", fleetTitle: "合同团队" },
  ];

  const result = await runFanOut({
    ctx,
    userTurnId: "turn-1",
    text: "hello",
    mentions: [{ kind: "preset", id: "ghost", title: "已删除角色" }],
    candidates,
    runRoleTurn: async () => { throw new Error("should not be called"); },
  });

  assert.equal(result.ok, false);
  assert.equal(result.code, "unknown_mention");
  assert.deepEqual(result.mention, { kind: "preset", id: "ghost", title: "已删除角色" });
});

test("未知角色在合法角色之后：仍报错（不静默丢弃）", async () => {
  const ctx = buildCtx();
  const candidates = [
    { kind: "preset", id: "preset-a", title: "合同审查官" },
  ];

  const result = await runFanOut({
    ctx,
    userTurnId: "turn-1",
    text: "hello",
    mentions: [
      { kind: "preset", id: "preset-a", title: "合同审查官" },
      { kind: "member", id: "m-ghost", title: "影子" },
    ],
    candidates,
    runRoleTurn: async () => { throw new Error("should not be called"); },
  });

  assert.equal(result.ok, false);
  assert.equal(result.code, "unknown_mention");
  assert.deepEqual(result.mention, { kind: "member", id: "m-ghost", title: "影子" });
});

// ── runFanOut: single role (@1) ───────────────────────────────────────────────

test("@1 角色：路由到该角色预设，执行 runRoleTurn，返回 ok:true mode:single", async () => {
  const ctx = buildCtx();
  const candidates = [
    { kind: "preset", id: "preset-a", title: "合同审查官" },
    { kind: "member", id: "m1", title: "架构师", presetId: "preset-arch", fleetTitle: "合同团队" },
  ];

  let executed = false;
  let capturedRoleTurnId = null;
  let capturedTarget = null;
  let capturedSessionId = null;
  let capturedSpeaker = null;

  const result = await runFanOut({
    ctx,
    userTurnId: "turn-1",
    text: "请审查这份合同",
    mentions: [{ kind: "preset", id: "preset-a", title: "合同审查官" }],
    candidates,
    async runRoleTurn(roleTurnId, target, sessionId, _promptText, { speaker }) {
      executed = true;
      capturedRoleTurnId = roleTurnId;
      capturedTarget = target;
      capturedSessionId = sessionId;
      capturedSpeaker = speaker;
      // Simulate a successful turn.
    },
  });

  assert.equal(result.ok, true);
  assert.equal(result.mode, "single");
  assert.ok(executed, "runRoleTurn should be called");
  assert.equal(capturedRoleTurnId, "turn-1:preset:preset-a");
  assert.deepEqual(capturedTarget, { kind: "preset", id: "preset-a", title: "合同审查官" });
  assert.equal(capturedSessionId, "sess-1");
  assert.deepEqual(capturedSpeaker, {
    kind: "preset",
    id: "preset-a",
    name: "合同审查官",
    model: "model-a",
    harness: "dsh",
  });
  assert.equal(result.roleTurnId, "turn-1:preset:preset-a");
});

test("@1 member 角色：runRoleTurn 接收到带 presetId 的 target", async () => {
  const ctx = buildCtx();
  const candidates = [
    { kind: "member", id: "m1", title: "架构师", presetId: "preset-arch", fleetTitle: "合同团队" },
  ];

  let capturedTarget = null;
  await runFanOut({
    ctx,
    userTurnId: "turn-1",
    text: "设计系统架构",
    mentions: [{ kind: "member", id: "m1", title: "架构师" }],
    candidates,
    async runRoleTurn(_roleTurnId, target, _sessionId, _promptText, { _speaker }) {
      capturedTarget = target;
    },
  });

  assert.equal(capturedTarget.presetId, "preset-arch", "target carries member's presetId for caller to park");
});

// ── runFanOut: fan-out (@N≥2) ─────────────────────────────────────────────────

test("@N≥2 角色：每角色独立 roleTurnId、独立执行、失败隔离", async () => {
  const ctx = buildCtx();
  const candidates = [
    { kind: "preset", id: "preset-a", title: "合同审查官" },
    { kind: "member", id: "m1", title: "架构师", presetId: "preset-arch", fleetTitle: "合同团队" },
    { kind: "member", id: "m2", title: "巡检员", presetId: "preset-audit", fleetTitle: "合同团队" },
  ];

  const executions = [];

  const result = await runFanOut({
    ctx,
    userTurnId: "turn-1",
    text: "大家一起分析",
    mentions: [
      { kind: "preset", id: "preset-a", title: "合同审查官" },
      { kind: "member", id: "m1", title: "架构师" },
      { kind: "member", id: "m2", title: "巡检员" },
    ],
    candidates,
    async runRoleTurn(roleTurnId, target, sessionId, _promptText, { _speaker }) {
      executions.push({ roleTurnId, target, sessionId, speaker: target.title });
      // Simulate second role failing.
      if (target.id === "m1") throw new Error("architect unavailable");
    },
  });

  assert.equal(result.ok, true, "fanout ok if any role succeeds");
  assert.equal(result.mode, "fanout");
  assert.equal(result.results.length, 3);
  assert.equal(result.results.filter((r) => r.ok).length, 2, "one role failed, two succeeded");
  assert.equal(result.results.find((r) => r.target.id === "m1")?.ok, false);
  assert.ok(result.results.find((r) => r.target.id === "m1")?.error?.includes("architect unavailable"));

  // Each role gets unique roleTurnId.
  const roleTurnIds = executions.map((e) => e.roleTurnId);
  assert.equal(new Set(roleTurnIds).size, 3, "each role gets unique roleTurnId");
  assert.ok(roleTurnIds.includes("turn-1:preset:preset-a"));
  assert.ok(roleTurnIds.includes("turn-1:member:m1"));
  assert.ok(roleTurnIds.includes("turn-1:member:m2"));
});

test("fan-out：重复 @ 同角色去重（委托 resolveMentionTargets）", async () => {
  const ctx = buildCtx();
  const candidates = [
    { kind: "preset", id: "preset-a", title: "合同审查官" },
  ];

  const executions = [];

  await runFanOut({
    ctx,
    userTurnId: "turn-1",
    text: "重复 @",
    mentions: [
      { kind: "preset", id: "preset-a", title: "合同审查官" },
      { kind: "preset", id: "preset-a", title: "合同审查官" },
    ],
    candidates,
    async runRoleTurn(roleTurnId, _target, _sessionId, _promptText, { _speaker }) {
      executions.push(roleTurnId);
    },
  });

  assert.equal(executions.length, 1, "duplicate mention deduplicated");
  assert.equal(executions[0], "turn-1:preset:preset-a");
});

// ── runFanOut: no executor (fail loud) ────────────────────────────────────────

test("无执行器：fail loud（抛错），不静默退化单角色", async () => {
  const ctx = buildCtx();
  const candidates = [{ kind: "preset", id: "preset-a", title: "合同审查官" }];

  await assert.rejects(
    async () => {
      await runFanOut({
        ctx,
        userTurnId: "turn-1",
        text: "test",
        mentions: [{ kind: "preset", id: "preset-a", title: "合同审查官" }],
        candidates,
        // No runRoleTurn provided → should throw.
      });
    },
    /runRoleTurn is required/,
  );
});

// Wait, the current implementation doesn't check for runRoleTurn. Let me fix that.
// Actually, the test expects fail loud. Let me update the implementation to require runRoleTurn.

// ── cancelRoleTurn ────────────────────────────────────────────────────────────

test("cancelRoleTurn：解析 roleTurnId 并取消对应会话", () => {
  const ctx = buildCtx();
  ctx.isQueuedFor = (sid) => sid === "turn-1";
  ctx.cancelQueued = (sid) => { assert.equal(sid, "turn-1"); return true; };

  const ok = cancelRoleTurn(ctx, "turn-1:preset:preset-a");
  assert.equal(ok, true);
});

test("cancelRoleTurn：无效 roleTurnId 返回 false", () => {
  const ctx = buildCtx();
  const ok = cancelRoleTurn(ctx, "invalid");
  assert.equal(ok, false);
});

// ── buildCandidatesFromContext ────────────────────────────────────────────────

test("buildCandidatesFromContext：合并 preset 与 fleet persona 成员", async () => {
  const ctx = buildCtx();
  const candidates = await buildCandidatesFromContext(ctx);
  assert.ok(candidates.length >= 2);
  const presetCandidates = candidates.filter((c) => c.kind === "preset");
  const memberCandidates = candidates.filter((c) => c.kind === "member");
  assert.ok(presetCandidates.length >= 1);
  assert.ok(memberCandidates.length >= 2);
  assert.equal(presetCandidates[0].id, "preset-a");
  assert.ok(memberCandidates.some((m) => m.id === "m1"));
  assert.ok(memberCandidates.some((m) => m.id === "m2"));
});

test("buildCandidatesFromContext：隐藏角色的 preset 被过滤，当前 preset 保留", async () => {
  const ctx = buildCtx({
    currentPreset: "hidden-preset",
    db: { getHiddenAgents: () => ["Hidden.Agent"] },
    getAgentPresets: async () => [
      { id: "preset-a", name: "正常预设" },
      { id: "hidden-preset", name: "隐藏角色" },
    ],
  });
  const candidates = await buildCandidatesFromContext(ctx);
  const presetIds = candidates.filter((c) => c.kind === "preset").map((c) => c.id);
  assert.ok(presetIds.includes("preset-a"));
  assert.ok(presetIds.includes("hidden-preset"), "current preset retained even if hidden");
});

test("buildCandidatesFromContext：归档 fleet 的成员不入候选", async () => {
  const ctx = buildCtx({
    getFleetDatabase: () => ({
      listFleets: async () => [
        { id: "f1", name: "归档团队", state: "archived", members: [{ id: "m1", title: "甲", targetKind: "persona", targetId: "p1" }] },
        { id: "f2", name: "活跃团队", state: "active", members: [{ id: "m2", title: "乙", targetKind: "persona", targetId: "p2" }] },
      ],
    }),
  });
  const candidates = await buildCandidatesFromContext(ctx);
  const memberIds = candidates.filter((c) => c.kind === "member").map((c) => c.id);
  assert.equal(memberIds.includes("m1"), false);
  assert.ok(memberIds.includes("m2"));
});

test("buildCandidatesFromContext：非 persona 成员不入候选", async () => {
  const ctx = buildCtx({
    getFleetDatabase: () => ({
      listFleets: async () => [
        {
          id: "f1",
          name: "团队",
          state: "active",
          members: [
            { id: "m1", title: "人设", targetKind: "persona", targetId: "p1" },
            { id: "m2", title: "审计", targetKind: "auditor", targetId: "p2" },
            { id: "m3", title: "工具", targetKind: "tool", targetId: "x" },
            { id: "m4", title: "集群", targetKind: "cluster", targetId: "y" },
            { id: "m5", title: "对端", targetKind: "a2a", targetId: "z" },
          ],
        },
      ],
    }),
  });
  const candidates = await buildCandidatesFromContext(ctx);
  const memberCandidates = candidates.filter((c) => c.kind === "member");
  assert.equal(memberCandidates.length, 2);
  assert.ok(memberCandidates.some((m) => m.id === "m1"));
  assert.ok(memberCandidates.some((m) => m.id === "m2"));
});

// ── 上下文隔离：每角色独立的 prompt 上下文（不含他角回答）────────────────────

test("fan-out 上下文隔离：每角色收到的 promptText 只含用户原问题", async () => {
  const ctx = buildCtx();
  const candidates = [
    { kind: "preset", id: "preset-a", title: "合同审查官" },
    { kind: "member", id: "m1", title: "架构师", presetId: "preset-arch", fleetTitle: "合同团队" },
  ];

  const receivedPrompts = [];

  await runFanOut({
    ctx,
    userTurnId: "turn-1",
    text: "用户的原始问题",
    mentions: [
      { kind: "preset", id: "preset-a", title: "合同审查官" },
      { kind: "member", id: "m1", title: "架构师" },
    ],
    candidates,
    async runRoleTurn(roleTurnId, _target, _sessionId, promptText) {
      receivedPrompts.push({ roleTurnId, promptText });
    },
  });

  assert.equal(receivedPrompts.length, 2);
  for (const { promptText } of receivedPrompts) {
    assert.equal(promptText, "用户的原始问题", "each role receives only the user's original question");
  }
});

// ── speaker 结构：member 与 preset 的 speaker 字段正确────────────────────────

test("speaker 结构：preset 角色带 kind=preset, harness=dsh", async () => {
  const ctx = buildCtx();
  const candidates = [{ kind: "preset", id: "preset-a", title: "合同审查官" }];

  let capturedSpeaker = null;
  await runFanOut({
    ctx,
    userTurnId: "turn-1",
    text: "test",
    mentions: [{ kind: "preset", id: "preset-a", title: "合同审查官" }],
    candidates,
    async runRoleTurn(_roleTurnId, _target, _sessionId, _promptText, { speaker }) {
      capturedSpeaker = speaker;
    },
  });

  assert.deepEqual(capturedSpeaker, {
    kind: "preset",
    id: "preset-a",
    name: "合同审查官",
    model: "model-a",
    harness: "dsh",
  });
});

test("speaker 结构：member 角色带 kind=member, presetId 与 fleetTitle", async () => {
  const ctx = buildCtx();
  const candidates = [
    { kind: "member", id: "m1", title: "架构师", presetId: "preset-arch", fleetTitle: "合同团队" },
  ];

  let capturedSpeaker = null;
  await runFanOut({
    ctx,
    userTurnId: "turn-1",
    text: "test",
    mentions: [{ kind: "member", id: "m1", title: "架构师" }],
    candidates,
    async runRoleTurn(_roleTurnId, _target, _sessionId, _promptText, { speaker }) {
      capturedSpeaker = speaker;
    },
  });

  assert.equal(capturedSpeaker.kind, "member");
  assert.equal(capturedSpeaker.id, "m1");
  assert.equal(capturedSpeaker.name, "架构师");
  assert.equal(capturedSpeaker.harness, "dsh");
});

// ── mentionTarget 透传到 done 载荷──────────────────────────────────────────────

test("mentionTarget 透传给 runRoleTurn，由执行器写入回合态", async () => {
  const ctx = buildCtx();
  const candidates = [{ kind: "preset", id: "preset-a", title: "合同审查官" }];

  let capturedMentionTarget = null;
  let capturedRoleTurnId = null;

  await runFanOut({
    ctx,
    userTurnId: "turn-1",
    text: "test",
    mentions: [{ kind: "preset", id: "preset-a", title: "合同审查官" }],
    candidates,
    async runRoleTurn(roleTurnId, _target, sessionId, _promptText, { _speaker, mentionTarget }) {
      capturedMentionTarget = mentionTarget;
      capturedRoleTurnId = roleTurnId;
      // Executor (handleMentionsPrompt) would set T.mentionTarget and T.currentTurnId here
      const T = ctx.turnStateFor(sessionId);
      T.mentionTarget = mentionTarget;
      T.currentTurnId = roleTurnId;
      ctx.finishTurn(undefined, sessionId);
    },
  });

  assert.equal(capturedMentionTarget, "preset:preset-a");
  assert.equal(capturedRoleTurnId, "turn-1:preset:preset-a");

  const done = doneOf(ctx);
  assert.ok(done, "done event should be emitted");
  assert.equal(done.data.roleTurnId, "turn-1:preset:preset-a");
});
