// The unattended-ask CANCEL must travel on the bridge the turn is running on
// (fix-unattended-ask-parks-turn, the structural half).
//
// Production evidence that motivated this: 2026-11-14, cell 1da519d4c1c0bf89 —
// nine `carrier=worker` cron rounds each burned the full 480s budget soft stop
// with `lastTool=ask_user_question` and `lastToolWaitedMs≈458s`. The collector
// DID cancel every ask it saw, but `collectTurn` sent that cancel through
// `ctx.dshBridge` — the CELL child — while the ask was pending inside
// `worker.bridge`. The cell answered `{accepted:false}` (no such askId) and the
// `.catch(() => {})` swallowed it, so the round looked cancelled and wasn't.
//
// These two cases pin both directions: an injected bridge is the one used, and
// the cell lane still falls back to the primary bridge.
//
// Run: node --test scripts/test-unattended-ask-lane.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { collectTurn } from "../server/cron-runner.js";

const ASK = (sessionId = "child-1", askId = "ask-1") => ({
  method: "userQuestion/ask",
  params: { sessionId, askId, questions: [{ id: "q1", question: "继续吗？" }] },
});

// A ctx shaped like the ones collectTurn runs against, recording which bridge
// each answer/cancel went out on.
function makeCtx() {
  const calls = { primary: [], injected: [] };
  const ctx = {
    dshBridge: {
      async answerUserQuestion(payload) {
        calls.primary.push(payload);
        // The real cell child has no such askId — that is precisely the silent
        // no-op this test exists to prevent.
        return { accepted: false, reason: "unknown or already-resolved ask" };
      },
    },
    onRuntimeIdle() {},
  };
  return { ctx, calls };
}

// Start a turn, hand back its collector plus the promise (which the caller must
// settle so the timers do not outlive the test).
function startTurn(ctx, collectors, activeTurns, opts = {}) {
  const settled = collectTurn(ctx, "child-1", 5_000, activeTurns, collectors, "member-1", opts);
  const collector = collectors.get("child-1");
  assert.equal(typeof collector, "function", "collectTurn registers its collector synchronously");
  return { collector, settled };
}

const finish = async (collector, settled) => {
  collector({ method: "session.status", params: { sessionId: "child-1", status: "idle" } });
  await settled;
};

test("worker 车道的无人值守问询走该回合自己的桥，不打主桥", async () => {
  const { ctx, calls } = makeCtx();
  const collectors = new Map();
  const activeTurns = new Map();
  const { collector, settled } = startTurn(ctx, collectors, activeTurns, {
    earlyStop: true,
    answerQuestion: async (payload) => {
      calls.injected.push(payload);
      return { accepted: true };
    },
  });

  collector(ASK());
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(calls.injected.length, 1, "注入的桥必须收到取消");
  assert.deepEqual(
    calls.injected[0],
    { sessionId: "child-1", askId: "ask-1", cancelled: true },
    "取消载荷照旧：按 askId 取消，带原会话",
  );
  assert.equal(
    calls.primary.length,
    0,
    "worker 回合的取消不得再打到主桥——那正是九轮烧满 480 秒的形态",
  );
  await finish(collector, settled);
});

test("cell 车道（未注入）仍回落到主桥并保持取消语义", async () => {
  const { ctx, calls } = makeCtx();
  const collectors = new Map();
  const activeTurns = new Map();
  const { collector, settled } = startTurn(ctx, collectors, activeTurns, { earlyStop: true });

  collector(ASK("child-2", "ask-2"));
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(calls.primary.length, 1, "未注入时回落到主桥（cell 车道的行为不变）");
  assert.deepEqual(calls.primary[0], { sessionId: "child-2", askId: "ask-2", cancelled: true });
  assert.equal(calls.injected.length, 0);
  await finish(collector, settled);
});
