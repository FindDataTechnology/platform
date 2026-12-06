// Regression: a delegation summary turn whose bridge prompt never settles must
// still release its collector slot when `collectTurn` times out. Dependencies
// are stubbed with data: URLs via registerHooks (no test runner plugins).
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const stub = (body) => "data:text/javascript," + encodeURIComponent(body);
const STUBS = {
  "../task-engine.js": stub(`
    export const allRecords = () => globalThis.__aggTest.records;
    export const saveTasks = async () => {};
    export const addOnFinished = () => {};
    export const chainTurn = (fn) => fn();
  `),
  "../chat-history.js": stub(`
    export const getSession = async () => ({ messages: [] });
    export const recordMessage = () => {};
    export const currentSessionId = () => globalThis.__aggTest.current;
  `),
  "./cron-runner.js": stub(`
    export const waitForIdle = async () => {};
    export const collectTurn = (ctx, sid, timeoutMs, activeTurns) => {
      ctx.sessionCollectors.set(sid, () => {});
      activeTurns.set(sid, (reason) => { globalThis.__aggTest.aborts.push(reason); });
      return new Promise((resolve, reject) => {
        if (globalThis.__aggTest.collectMode === "timeout") setTimeout(() => reject(new Error("turn timed out")), 5);
        else resolve({ ok: true });
      });
    };
  `),
};

registerHooks({
  resolve(specifier, context, next) {
    if (STUBS[specifier]) return { url: STUBS[specifier], shortCircuit: true };
    return next(specifier, context);
  },
});

const { runInjection, attachDelegationAggregator } = await import("../server/delegation-aggregator.js");

function makeCtx() {
  return {
    dshBridge: {
      isReady: () => true,
      prompt: () => {
        const mode = globalThis.__aggTest.collectMode;
        if (mode === "error") return Promise.reject(new Error("bridge prompt failed"));
        return mode === "resolve" ? Promise.resolve({}) : new Promise(() => {});
      },
    },
    workerPool: { drain: async () => {} },
    turnStateFor: () => ({}),
    webTurnSessions: new Set(),
    sendToViewers: () => {},
    session: { prompt: async () => {} },
    sessionCollectors: new Map(),
    taskTurnRegistry: new Map(),
    onRuntimeIdle: () => { globalThis.__aggTest.idles += 1; },
    broadcastSessions: () => {},
  };
}

function setup(mode = "timeout") {
  const task = { id: "t1", trigger: "manual", state: "done", sessionId: "child", initiator: "platform-x", prompt: "go" };
  globalThis.__aggTest = { current: "web-session", records: [task], aborts: [], idles: 0, collectMode: mode };
  const ctx = makeCtx();
  attachDelegationAggregator(ctx);
  return { ctx, task };
}

test("collector timeout releases slot while bridge prompt stays pending", async () => {
  const { ctx } = setup("timeout");
  void runInjection("platform-x"); // never settles: the bridge prompt hangs
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(ctx.sessionCollectors.size, 0);
  assert.equal(ctx.taskTurnRegistry.size, 0);
  assert.deepEqual(globalThis.__aggTest.aborts, ["delegation turn aborted"]);
  assert.ok(globalThis.__aggTest.idles >= 1);
});

test("bridge prompt error releases the slot", async () => {
  const { ctx } = setup("error");
  await runInjection("platform-x");
  assert.equal(ctx.sessionCollectors.size, 0);
  assert.equal(ctx.taskTurnRegistry.size, 0);
  assert.ok(globalThis.__aggTest.idles >= 1);
});

test("normal completion also releases the slot", async () => {
  const { ctx, task } = setup("resolve");
  await runInjection("platform-x");
  assert.equal(ctx.sessionCollectors.size, 0);
  assert.equal(ctx.taskTurnRegistry.size, 0);
  assert.equal(task.aggregated, true);
  assert.ok(globalThis.__aggTest.idles >= 1);
});
