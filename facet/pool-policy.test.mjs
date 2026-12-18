// ── pool-policy write face tests (tide-task-pool 1.4) ─────────────────────────
//
// Run: node --test facet/pool-policy.test.mjs
//
// Pins the two halves of the config plane: (a) facet validates at SAVE time so
// a deadlock rule never lands, (b) the pool builder hot-reads the same file so
// "change config → next build" really happens without a restart.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { applyPoolPolicyUpdate, readPoolPolicy, validatePoolPolicyUpdate } from "./pool-policy.js";
import { registerTideOverviewRoutes } from "./tide-overview-routes.js";
import { buildTasksFromPool, createTaskPoolFromLedger, getBatchRules, loadPoolPolicy } from "../lib/task-pool.mjs";

function withFile(fn) {
  const dir = mkdtempSync(path.join(tmpdir(), "pool-policy-"));
  const file = path.join(dir, ".facet", "pool-policy.json");
  mkdirSync(path.dirname(file), { recursive: true });
  try {
    return fn(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function reviewCards(n = 5) {
  return Array.from({ length: n }, (_, i) => ({
    taskId: `rev-${i}`, changeId: `ch-${i}`, roleFamily: "review", status: "queued", createdAt: i, priority: 0,
  }));
}

function fakeApp({ posture = { localMode: true }, user = { role: "operator" } } = {}) {
  const routes = {};
  const app = {
    get: (p, h) => { routes[`GET ${p}`] = h; },
    put: (p, h) => { routes[`PUT ${p}`] = h; },
    options: (p, h) => { routes[`OPTIONS ${p}`] = h; },
  };
  registerTideOverviewRoutes(app, { resolveUser: () => user, posture });
  const res = () => ({
    statusCode: 200, body: null, headers: {},
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    setHeader(k, v) { this.headers[k] = v; return this; },
    sendStatus(c) { this.statusCode = c; return this; },
  });
  return { routes, res };
}

test("missing file = built-in defaults (ships-dark), never a throw", () => {
  withFile((file) => {
    const face = readPoolPolicy({ file });
    assert.equal(face.ok, true);
    assert.equal(face.source, "default");
    assert.equal(face.batchRules.implement.maxCards, 3);
    assert.equal(face.batchRules.review.maxCards, 5);
    assert.equal(face.batchRules.implement.needsAdjacent, true);
    assert.equal(face.slots.count, 10);
    assert.equal(loadPoolPolicy({ file }).source, "default");
  });
});

test("PUT one role: written 0600, read face changes, other planes survive", () => {
  withFile((file) => {
    writeFileSync(file, JSON.stringify({ schema: "facet-pool-policy/v1", otherPlane: { keep: 1 },
      batchRules: {}, slots: { count: 10, maxConcurrent: 10, harnessPriority: [] } }));
    const out = applyPoolPolicyUpdate({ role: "review", rule: { maxCards: 2 }, file });
    assert.equal(out.ok, true);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    const doc = JSON.parse(readFileSync(file, "utf8"));
    assert.equal(doc.otherPlane.keep, 1, "unrelated keys survive read-modify-write");
    assert.equal(doc.batchRules.review.maxCards, 2);
    assert.equal(doc.batchRules.implement.maxCards, 3, "other roles untouched");
    assert.equal(readPoolPolicy({ file }).source, "file");
    assert.equal(readPoolPolicy({ file }).roles.find((r) => r.role === "review").maxCards, 2);
  });
});

test("a role family added through PUT shows up on the read face (config-only extension)", () => {
  withFile((file) => {
    const out = applyPoolPolicyUpdate({ role: "release", rule: { maxCards: 2 }, file });
    assert.equal(out.ok, true);
    const face = readPoolPolicy({ file });
    const listed = face.roles.find((r) => r.role === "release");
    assert.ok(listed, "写入面接受的角色族，读面的 roles 清单必须同时可见");
    assert.equal(listed.maxCards, 2);

    // 新增角色族只改配置：builder 立刻按新规则聚合，不改任务构建代码。
    const cards = [
      { taskId: "rel-a1", changeId: "ch-a", roleFamily: "release", status: "ready", createdAt: 1 },
      { taskId: "rel-a2", changeId: "ch-a", roleFamily: "release", status: "ready", createdAt: 2 },
      { taskId: "rel-b1", changeId: "ch-b", roleFamily: "release", status: "ready", createdAt: 3 },
    ];
    const tasks = buildTasksFromPool(cards, { batchRules: face.batchRules });
    assert.deepEqual(tasks.map((t) => t.cards.length), [2, 1]);
  });
});

test("deadlock rule refused at save time; the old file is byte-for-byte intact", () => {
  withFile((file) => {
    applyPoolPolicyUpdate({ role: "review", rule: { maxCards: 2 }, file });
    const before = readFileSync(file, "utf8");
    const bad = applyPoolPolicyUpdate({ role: "implement", rule: { maxCards: 3, needsAdjacent: false }, file });
    assert.equal(bad.ok, false);
    assert.equal(bad.code, "implement_needs_boundary");
    assert.equal(readFileSync(file, "utf8"), before, "a refused PUT writes nothing");
    // Same guard on the pure validator, so the route and the module agree.
    assert.equal(validatePoolPolicyUpdate({ role: "implement", rule: { maxCards: 3, needsAdjacent: false }, file }).ok, false);
  });
});

test("count / min>max / bad slots rejected; valid slots accepted", () => {
  withFile((file) => {
    assert.equal(validatePoolPolicyUpdate({ role: "review", rule: { minCards: 3, maxCards: 2 }, file }).code, "min_exceeds_max");
    assert.equal(validatePoolPolicyUpdate({ role: "review", rule: { maxCards: 0 }, file }).code, "cards_count_invalid");
    assert.equal(validatePoolPolicyUpdate({ role: "review", rule: { maxCards: 99 }, file }).code, "cards_cap_exceeded");
    assert.equal(validatePoolPolicyUpdate({ slots: { count: 0 }, file }).code, "slots_invalid");
    assert.equal(validatePoolPolicyUpdate({ file }).code, "update_required");
    const ok = applyPoolPolicyUpdate({ slots: { count: 18, harnessPriority: ["claude"] }, file });
    assert.equal(ok.ok, true);
    assert.deepEqual(readPoolPolicy({ file }).slots, { count: 18, maxConcurrent: 10, harnessPriority: ["claude"] });
  });
});

test("builder consumes the config: 5 review cards → 1 task default, 3 after max=2", () => {
  withFile((file) => {
    const defaultTasks = buildTasksFromPool(reviewCards(), { batchRules: getBatchRules({ FACET_POOL_POLICY: file }) });
    assert.equal(defaultTasks.length, 1, "ships-dark: one 5-card review batch");
    assert.equal(loadPoolPolicy({ file }).source, "default");

    applyPoolPolicyUpdate({ role: "review", rule: { maxCards: 2 }, file });
    const env = { FACET_POOL_POLICY: file };
    const loaded = loadPoolPolicy({ env });
    assert.equal(loaded.source, "file", "hot read sees the saved file");
    const tasks = buildTasksFromPool(reviewCards(), { batchRules: loaded.batchRules });
    assert.equal(tasks.length, 3, "2+2+1: the builder really consumed pool-policy.json");
    assert.deepEqual(tasks.map((t) => t.cards.length), [2, 2, 1]);
  });
});

test("pool assembly hot-reads the slots plane: slot count comes from pool-policy.json", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "pool-policy-"));
  const file = path.join(dir, ".facet", "pool-policy.json");
  mkdirSync(path.dirname(file), { recursive: true });
  const prevPolicy = process.env.FACET_POOL_POLICY;
  const prevLegacy = process.env.TIDE_TASK_BATCH_RULES;
  try {
    applyPoolPolicyUpdate({ slots: { count: 5 }, file });
    process.env.FACET_POOL_POLICY = file;
    delete process.env.TIDE_TASK_BATCH_RULES;
    const cards = [{ taskId: "rev-0", changeId: "ch-0", kind: "review", status: "ready", createdAt: 0, priority: 0 }];
    const { runner } = await createTaskPoolFromLedger(cards, {});
    await runner.fillAllFree();
    assert.equal(runner.busyCount, 1);
    assert.equal(runner.freeCount, 4, "5 slots from config; a hardcoded 3 would leave 2 free");
  } finally {
    if (prevPolicy === undefined) delete process.env.FACET_POOL_POLICY; else process.env.FACET_POOL_POLICY = prevPolicy;
    if (prevLegacy === undefined) delete process.env.TIDE_TASK_BATCH_RULES; else process.env.TIDE_TASK_BATCH_RULES = prevLegacy;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a hand-written deadlock file is ignored by the builder, not applied", () => {
  withFile((file) => {
    writeFileSync(file, JSON.stringify({ batchRules: { implement: { maxCards: 3, needsAdjacent: false } } }));
    const loaded = loadPoolPolicy({ file });
    assert.equal(loaded.source, "default");
    assert.equal(loaded.reason, "implement_needs_boundary");
    assert.equal(loaded.batchRules.implement.maxCards, 3);
    assert.equal(loaded.batchRules.implement.needsAdjacent, true, "the safe default wins over the bad edit");
  });
});

test("a deadlock rule in legacy env is ignored by the builder, not applied", () => {
  withFile((file) => {
    const env = {
      FACET_POOL_POLICY: file,
      TIDE_TASK_BATCH_RULES: JSON.stringify({ implement: { maxCards: 3, needsAdjacent: false, sameChange: false } }),
    };
    const loaded = loadPoolPolicy({ file, env });
    assert.equal(loaded.source, "default", "an invalid env rule falls back to ships-dark");
    assert.equal(loaded.reason, "implement_needs_boundary");
    assert.equal(loaded.batchRules.implement.needsAdjacent, true);
    assert.equal(getBatchRules(env).implement.needsAdjacent, true, "builder hot-read never consumes a deadlock env rule");
  });
});

test("legacy TIDE_TASK_BATCH_RULES still wins when set", () => {
  withFile((file) => {
    applyPoolPolicyUpdate({ role: "review", rule: { maxCards: 2 }, file });
    const loaded = loadPoolPolicy({ file, env: { FACET_POOL_POLICY: file, TIDE_TASK_BATCH_RULES: '{"review":{"maxCards":4}}' } });
    assert.equal(loaded.source, "env");
    assert.equal(loaded.batchRules.review.maxCards, 4);
  });
});

test("legacy env overrides batch rules only: the slots plane keeps hot-reading the file", () => {
  withFile((file) => {
    applyPoolPolicyUpdate({ slots: { count: 7 }, file });
    const env = { FACET_POOL_POLICY: file, TIDE_TASK_BATCH_RULES: '{"review":{"maxCards":4}}' };
    const loaded = loadPoolPolicy({ file, env });
    assert.equal(loaded.source, "env");
    assert.equal(loaded.batchRules.review.maxCards, 4, "legacy env wins for batch rules");
    assert.equal(loaded.slots.count, 7, "slots are not a batch-rule key: the file's slots plane still applies");
    // A role PUT under the legacy env must not reset the slots plane it never touched.
    applyPoolPolicyUpdate({ role: "review", rule: { maxCards: 2 }, file, env });
    assert.equal(readPoolPolicy({ file }).slots.count, 7, "role update preserves the configured slot count");
  });
});

test("GET/PUT /api/tide/pool-policy: auth, local-only write, validated PUT", () => {
  withFile((file) => {
    const prev = process.env.FACET_POOL_POLICY;
    process.env.FACET_POOL_POLICY = file;
    try {
      const { routes, res } = fakeApp({ posture: { localMode: true } });
      assert.equal(typeof routes["OPTIONS /api/tide/pool-policy"], "function");

      const anonApp = fakeApp({ user: null });
      const anon = anonApp.res();
      anonApp.routes["GET /api/tide/pool-policy"]({}, anon);
      assert.equal(anon.statusCode, 401);

      const get = res();
      routes["GET /api/tide/pool-policy"]({}, get);
      assert.equal(get.statusCode, 200);
      assert.equal(get.body.source, "default");
      assert.equal(get.headers["Cache-Control"], "no-store");

      const bad = res();
      routes["PUT /api/tide/pool-policy"]({ body: { role: "implement", rule: { maxCards: 3, needsAdjacent: false } } }, bad);
      assert.equal(bad.statusCode, 400);
      assert.equal(bad.body.code, "implement_needs_boundary");
      assert.equal(process.env.FACET_POOL_POLICY ? readPoolPolicy({ file }).source : null, "default", "refused PUT did not create the file");

      const put = res();
      routes["PUT /api/tide/pool-policy"]({ body: { role: "review", rule: { maxCards: 2 } } }, put);
      assert.equal(put.statusCode, 200);
      assert.equal(readPoolPolicy({ file }).batchRules.review.maxCards, 2);

      const noBody = res();
      routes["PUT /api/tide/pool-policy"]({}, noBody);
      assert.equal(noBody.statusCode, 400);
      assert.equal(noBody.body.code, "body_required");

      const hosted = fakeApp({ posture: { localMode: false } });
      const blocked = hosted.res();
      hosted.routes["PUT /api/tide/pool-policy"]({ body: { role: "review", rule: { maxCards: 3 } } }, blocked);
      assert.equal(blocked.statusCode, 403);
      assert.equal(blocked.body.code, "write_face_hosted");
    } finally {
      if (prev === undefined) delete process.env.FACET_POOL_POLICY;
      else process.env.FACET_POOL_POLICY = prev;
    }
  });
});
