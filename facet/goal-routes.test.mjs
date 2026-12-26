// Route tests: GET /api/goal/loops and /api/goal/loops/:goalId — auth posture,
// readable payload, 404 unknown goal, 503 when PG is not configured.
import test from "node:test";
import assert from "node:assert/strict";
import { GOAL_LOOP_API_SCHEMA, registerGoalRoutes } from "./goal-routes.js";
import { GOAL_LOOP_SCHEMA, GOAL_LOOP_ROUND_SCHEMA, computeGoalStats, decideNextAction } from "../lib/goal-loop.js";

function fakeApp() {
  const routes = [];
  return {
    routes,
    get(path, handler) { routes.push({ method: "GET", path, handler }); },
    post(path, handler) { routes.push({ method: "POST", path, handler }); },
    options(path, handler) { routes.push({ method: "OPTIONS", path, handler }); },
    route(method, path) { return routes.find((r) => r.method === method && r.path === path); },
  };
}

function fakeRes() {
  return {
    statusCode: 200,
    body: null,
    headers: {},
    sentStatus: null,
    status(code) { this.statusCode = code; return this; },
    setHeader(k, v) { this.headers[k] = v; return this; },
    json(data) { this.body = data; return this; },
    sendStatus(code) { this.sentStatus = code; return this; },
  };
}

const CONTRACT = {
  schema: GOAL_LOOP_SCHEMA,
  goalId: "route-goal",
  space: "tide",
  title: "路由读面目标",
  objective: "验证 GET /api/goal/loops",
  definitionOfDone: ["读面可读"],
  nonGoals: [],
  budget: { maxRounds: 2, maxLocalAttemptsPerRound: 2, maxCiRetriesPerRound: 1, maxNoProgressRounds: 2 },
  autonomy: { reversibleOnly: true, allowPush: false, allowDeploy: false, allowIrreversible: false },
  stopConditions: { onBudgetExhausted: "pause", onRepeatedCiRed: "pause", onNoProgress: "pause", onAmbiguousGoal: "pause" },
  candidates: [{ id: "c1", title: "候选", evidence: ["e"], value: 1, riskReduction: 0, cost: 1 }],
};
const GOAL = {
  schema: GOAL_LOOP_SCHEMA,
  goalId: "route-goal",
  space: "tide",
  status: "active",
  contract: CONTRACT,
  pauseReason: null,
  decision: null,
  createdAt: 1,
  updatedAt: 2,
  completedAt: null,
};
const ROUNDS = [{
  schema: GOAL_LOOP_ROUND_SCHEMA,
  roundId: "route-goal:r1",
  goalId: "route-goal",
  roundNumber: 1,
  candidateId: "c1",
  candidate: CONTRACT.candidates[0],
  status: "local_converging",
  localAttempts: 1,
  ciRetries: 0,
  pauseReason: null,
  events: [],
  createdAt: 3,
  updatedAt: 3,
  finishedAt: null,
}];

function fakeStore() {
  return {
    async getGoal(id) { return id === GOAL.goalId ? GOAL : null; },
    async listRounds(id) { return id === GOAL.goalId ? ROUNDS : []; },
    async listGoals() { return [GOAL]; },
    async close() {},
  };
}

async function call(route, { req = {}, store = fakeStore(), createStore = () => store, user = { email: "owner@local" } } = {}) {
  const app = fakeApp();
  registerGoalRoutes(app, { resolveUser: () => user, createStore, now: () => 100 });
  const handler = app.route(route.method, route.path);
  assert.ok(handler, `route not registered: ${route.method} ${route.path}`);
  const res = fakeRes();
  await handler.handler({ query: {}, params: {}, ...req }, res);
  return res;
}

test("GET /api/goal/loops returns goal summaries with stats and open round", async () => {
  const res = await call({ method: "GET", path: "/api/goal/loops" }, { req: { query: { space: "tide" } } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.schema, GOAL_LOOP_API_SCHEMA);
  assert.equal(res.body.count, 1);
  assert.equal(res.body.goals[0].goalId, "route-goal");
  assert.equal(res.body.goals[0].stats.totalRounds, 1);
  assert.equal(res.body.goals[0].openRound.roundId, "route-goal:r1");
});

test("GET /api/goal/loops/:goalId returns contract, rounds, stats and next action", async () => {
  const res = await call({ method: "GET", path: "/api/goal/loops/:goalId" }, { req: { params: { goalId: "route-goal" } } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.schema, GOAL_LOOP_API_SCHEMA);
  assert.equal(res.body.goal.goalId, "route-goal");
  assert.equal(res.body.rounds.length, 1);
  assert.equal(res.body.stats.totalRounds, 1);
  assert.equal(res.body.nextAction.action, "wait_round");
  assert.equal(res.body.nextAction.round.roundId, "route-goal:r1");
});

test("anonymous requests get 401; unknown goal gets 404; missing PG gets 503", async () => {
  const unauth = await call({ method: "GET", path: "/api/goal/loops" }, { user: null });
  assert.equal(unauth.statusCode, 401);
  assert.equal(unauth.body.error, "Authentication required");

  const missing = await call({ method: "GET", path: "/api/goal/loops/:goalId" }, { req: { params: { goalId: "nope" } } });
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.body.ok, false);
  assert.equal(missing.body.error, "GOAL_NOT_FOUND");

  const noPg = await call(
    { method: "GET", path: "/api/goal/loops" },
    { createStore: () => { throw Object.assign(new Error("需要 PG"), { code: "GOAL_LOOP_PG_REQUIRED" }); } },
  );
  assert.equal(noPg.statusCode, 503);
  assert.equal(noPg.body.ok, false);
  assert.equal(noPg.body.error, "GOAL_LOOP_PG_REQUIRED");
});

test("OPTIONS preflight returns 204 with CORS headers", () => {
  const app = fakeApp();
  registerGoalRoutes(app, { resolveUser: () => ({ email: "x" }) });
  const route = app.route("OPTIONS", "/api/goal/loops");
  const res = fakeRes();
  route.handler({}, res);
  assert.equal(res.sentStatus, 204);
  assert.equal(res.headers["Access-Control-Allow-Origin"], "*");
});

test("route module does not depend on express or concrete db at import time; computeGoalStats/decideNextAction agree with fake data", () => {
  const stats = computeGoalStats({ goal: GOAL, rounds: ROUNDS });
  assert.equal(stats.openRounds, 1);
  assert.equal(decideNextAction({ goal: GOAL, rounds: ROUNDS, now: 10 }).action, "wait_round");
});
test("GET /api/goal/loops list/detail expose round execution metadata", async () => {
  const rounds = [{
    ...ROUNDS[0],
    execution: {
      workTaskId: "goal-route-goal-r1-a1-c0",
      workState: "committed",
      localVerify: { status: "green", exitCode: 0 },
      ciVerify: { status: "failed", exitCode: 1 },
    },
  }];
  const store = {
    ...fakeStore(),
    async listRounds(id) { return id === GOAL.goalId ? rounds : []; },
  };
  const listRes = await call({ method: "GET", path: "/api/goal/loops" }, { store });
  assert.equal(listRes.statusCode, 200);
  assert.equal(listRes.body.goals[0].openRound.execution.workTaskId, "goal-route-goal-r1-a1-c0");
  assert.equal(listRes.body.goals[0].openRound.execution.localVerify.status, "green");
  assert.equal(listRes.body.goals[0].openRound.execution.ciVerify.status, "failed");
  const detailRes = await call({ method: "GET", path: "/api/goal/loops/:goalId" }, { req: { params: { goalId: "route-goal" } }, store });
  assert.equal(detailRes.statusCode, 200);
  assert.equal(detailRes.body.rounds[0].execution.workState, "committed");
});

test("GOAL routes list/detail expose artifactGate for goals declaring artifacts and close artifact store", async () => {
  const goal = {
    ...GOAL,
    contract: {
      ...CONTRACT,
      candidates: [],
      artifacts: [{ id: "arch-art", title: "架构产出物", kind: "architecture", path: "arch.html", requiredStatus: "published", requireFresh: true, minRevision: 1 }],
    },
  };
  const store = {
    async getGoal(id) { return id === goal.goalId ? goal : null; },
    async listRounds() { return []; },
    async listGoals() { return [goal]; },
    async close() {},
  };
  let created = 0;
  let closed = 0;
  const artifactStore = {
    async getArtifact() { return null; },
    async listReviews() { return []; },
    async close() { closed += 1; },
  };
  const app = fakeApp();
  registerGoalRoutes(app, {
    resolveUser: () => ({ email: "owner@local" }),
    createStore: () => store,
    createArtifactStore: () => { created += 1; return artifactStore; },
    artifactTenant: () => "default",
    baseDir: () => "/tmp",
    now: () => 100,
  });

  const listHandler = app.route("GET", "/api/goal/loops");
  const listRes = fakeRes();
  await listHandler.handler({ query: {} }, listRes);
  assert.equal(listRes.statusCode, 200);
  assert.equal(listRes.body.goals[0].declaredArtifacts, 1);
  assert.equal(listRes.body.goals[0].artifactGate.declared, 1);
  assert.equal(listRes.body.goals[0].artifactGate.actionable, 1);
  assert.equal(created, 1);
  assert.equal(closed, 1);

  const detailHandler = app.route("GET", "/api/goal/loops/:goalId");
  const detailRes = fakeRes();
  await detailHandler.handler({ params: { goalId: goal.goalId } }, detailRes);
  assert.equal(detailRes.statusCode, 200);
  assert.equal(detailRes.body.artifactGate.declared, 1);
  assert.equal(detailRes.body.artifactGate.requirements[0].state, "missing");
  assert.equal(detailRes.body.nextAction.action, "artifact_gaps");
  assert.equal(created, 2);
  assert.equal(closed, 2);
});
