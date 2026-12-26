import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { registerExecutionPlanRoutes } from "../facet/execution-plan-routes.js";
import { normalizeExecutionPlan } from "../lib/execution-plan.js";
import { saveExecutionPlan } from "../lib/execution-plan-store.js";

function fakeApp() {
  const routes = new Map();
  return {
    options: (p, h) => routes.set(`OPTIONS ${p}`, h),
    get: (p, h) => routes.set(`GET ${p}`, h),
    call(method, p, req = {}) {
      for (const [key, h] of routes.entries()) {
        const [m, pattern] = key.split(" ");
        if (m !== method) continue;
        const ps = pattern.split("/");
        const es = p.split("/");
        if (ps.length !== es.length) continue;
        const params = {};
        let matched = true;
        for (let i = 0; i < ps.length; i += 1) {
          if (ps[i].startsWith(":")) params[ps[i].slice(1)] = es[i];
          else if (ps[i] !== es[i]) { matched = false; break; }
        }
        if (!matched) continue;
        const res = fakeRes();
        h({ query: {}, params, ...req }, res);
        return res.result();
      }
      throw new Error(`no route ${method} ${p}`);
    },
  };
}

function fakeRes() {
  let status = 200;
  let body = null;
  const headers = {};
  return {
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    status(n) { status = n; return this; },
    json(v) { body = v; return this; },
    sendStatus(n) { status = n; return this; },
    result() { return { status, body, headers }; },
  };
}

function rawPlan() {
  return {
    schema: "execution-plan/1",
    planId: "api-plan",
    goalId: "api-goal",
    title: "API plan",
    objective: "Expose plan reads",
    acceptance: ["node --test"],
    executionMode: "single_session",
    roles: [{ id: "implementer", kind: "implementer", permissions: [{ resource: "repo:src", actions: ["read", "update"] }] }],
    cards: [{
      id: "c1", title: "Do it", kind: "implement", role: "implementer",
      approach: "edit src/x.js", files: ["src/x.js"],
      acceptance: [{ id: "a1", kind: "command-succeeds", target: "node --test" }], needs: [],
    }],
    merge: { mode: "none" },
  };
}

test("execution plan routes enforce auth and serve list/detail", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-exec-plan-routes-"));
  const app = fakeApp();
  registerExecutionPlanRoutes(app, { resolveUser: (req) => req.user ?? null, storeDir: dir });

  assert.equal(app.call("GET", "/api/execution-plans", {}).status, 401);
  assert.equal(app.call("GET", "/api/execution-plans/api-plan", {}).status, 401);

  const authed = { user: { id: "u1" } };
  let res = app.call("GET", "/api/execution-plans", authed);
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.schema, "execution-plan-api/1");
  assert.equal(res.body.count, 0);

  saveExecutionPlan(normalizeExecutionPlan(rawPlan()), { dir, now: 1000 });
  res = app.call("GET", "/api/execution-plans", authed);
  assert.equal(res.status, 200);
  assert.equal(res.body.count, 1);
  assert.equal(res.body.plans[0].planId, "api-plan");
  assert.equal(res.body.plans[0].cards, 1);
  assert.equal(res.body.plans[0].applied, null);
  assert.equal(res.headers["cache-control"], "no-store");

  res = app.call("GET", "/api/execution-plans/api-plan", authed);
  assert.equal(res.status, 200);
  assert.equal(res.body.plan.planId, "api-plan");
  assert.equal(res.body.summary.cards, 1);
  assert.equal(res.body.schedule.waves.length, 1);
  assert.equal(res.body.applied, null);

  res = app.call("GET", "/api/execution-plans/missing", authed);
  assert.equal(res.status, 404);
  assert.equal(res.body.error, "PLAN_NOT_FOUND");

  res = app.call("GET", "/api/execution-plans/bad id", authed);
  assert.equal(res.status, 400);
  assert.equal(res.body.error, "PLAN_ID_INVALID");

  res = app.call("OPTIONS", "/api/execution-plans", {});
  assert.equal(res.status, 204);

  fs.rmSync(dir, { recursive: true, force: true });
});