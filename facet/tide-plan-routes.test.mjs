// tide-plan-routes — 方案读面 (openspec: change-proposal-review-gate 1.3).
//
// 判据（acceptance plan-projection-route）：GET /api/tide/changes/:id/plan 返回
// {cards:[{id,kind,needs,acceptance,fileWhitelist}], approvalStatus, flow}，
// 与 tasks.yaml 真读逐字段一致；未知 change → 404 具名；匿名 401（与 overview
// 同规）。另钉：proposed 与 approved 的 change 都可读（读面不被门挡住——门在
// dispatch，读面恰恰是人审的工具）；坏计划 422 具名；changeId 越界 400。
//
// Run: node --test facet/tide-plan-routes.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildChangePlan,
  registerTidePlanRoutes,
} from "./tide-plan-routes.js";
import { loadTaskPlanFile } from "../server/tide-task-plan.js";

// ── fixtures ───────────────────────────────────────────────────────────────

let seq = 0;
function freshChangesDir() {
  seq += 1;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `tide-plan-routes-${process.pid}-${seq}-`));
  return { dir, changesDir: path.join(dir, "openspec", "changes") };
}

const PLAN_YAML = `tasks:
  - id: "1.1"
    kind: implement
    role: tide-implementer
    files:
      - lib/a.js
      - lib/a.test.mjs
    acceptance:
      - id: a1
        kind: command-succeeds
        command: node --test lib/a.test.mjs
  - id: "1.2"
    kind: implement
    role: tide-implementer
    needs: ["1.1"]
    files:
      - facet/b.js
    acceptance:
      - id: b1
        kind: command-succeeds
        command: node --test facet/b.test.mjs
  - id: "2.1"
    kind: review
    role: tide-reviewer
    files: []
    acceptance:
      - id: r1
        kind: command-succeeds
        command: node --test lib/a.test.mjs
`;

function writeChange(changesDir, changeId, { plan = PLAN_YAML, approval = null } = {}) {
  const dir = path.join(changesDir, changeId);
  fs.mkdirSync(dir, { recursive: true });
  if (plan != null) fs.writeFileSync(path.join(dir, "tasks.yaml"), plan);
  if (approval != null) fs.writeFileSync(path.join(dir, ".openspec.yaml"), approval);
  return dir;
}

async function listen(app) {
  return new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
}

async function setup({ changesDir, resolveUser = () => ({ email: "owner@local", groups: [] }) } = {}) {
  const app = express();
  const mount = registerTidePlanRoutes(app, { resolveUser, changesDir });
  const server = await listen(app);
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = (route) => fetch(`${base}${route}`).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
  return { mount, base, get, teardown: () => new Promise((r) => server.close(r)) };
}

// ── route: 逐字段与 tasks.yaml 真读一致 ────────────────────────────────────

test("plan face mirrors tasks.yaml field by field (cards/needs/acceptance/fileWhitelist/flow)", async () => {
  const { changesDir } = freshChangesDir();
  writeChange(changesDir, "demo", { approval: "approval:\n  status: proposed\n  by: owner\n  at: 2026-12-15T10:00:00.000Z\n" });
  const t = await setup({ changesDir });
  try {
    const { status, body } = await t.get("/api/tide/changes/demo/plan");
    assert.equal(status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.changeId, "demo");
    assert.equal(body.approvalStatus, "proposed");

    // The expected card list is the SAME validator the dispatcher runs — the
    // face cannot drift from dispatch because both call loadTaskPlanFile.
    const planFile = path.join(changesDir, "demo", "tasks.yaml");
    const plan = loadTaskPlanFile(planFile, { changeId: "demo" });
    assert.equal(body.cards.length, plan.tasks.length);
    for (const [i, card] of body.cards.entries()) {
      const src = plan.tasks[i];
      assert.equal(card.id, src.id);
      assert.equal(card.kind, src.kind);
      assert.deepEqual(card.needs, src.needs);
      assert.deepEqual(card.acceptance, src.acceptance);
      assert.deepEqual(card.fileWhitelist, src.files);
    }
    // Flow = needs edges of the page.
    assert.deepEqual(body.flow, [
      { from: "1.1", to: "1.2" },
      { from: "1.1", to: "2.1" },
      { from: "1.2", to: "2.1" },
    ]);
  } finally {
    await t.teardown();
  }
});

test("approval state is read from .openspec.yaml: absent key = approved; raw status string also honored", async () => {
  const { changesDir } = freshChangesDir();
  writeChange(changesDir, "stock", {}); // no .openspec.yaml at all
  writeChange(changesDir, "raw", { approval: "approval: approved\n" });
  writeChange(changesDir, "changes-requested", { approval: "approval:\n  status: changes_requested\n  note: \"拆卡太粗\"\n" });
  const t = await setup({ changesDir });
  try {
    assert.equal((await t.get("/api/tide/changes/stock/plan")).body.approvalStatus, "approved");
    assert.equal((await t.get("/api/tide/changes/raw/plan")).body.approvalStatus, "approved");
    const cr = await t.get("/api/tide/changes/changes-requested/plan");
    assert.equal(cr.status, 200);
    assert.equal(cr.body.approvalStatus, "changes_requested");
  } finally {
    await t.teardown();
  }
});

test("unreadable approval fails NAMED, never green", async () => {
  const { changesDir } = freshChangesDir();
  writeChange(changesDir, "bad-approval", { approval: "approval:\n  status: maybe\n" });
  const t = await setup({ changesDir });
  try {
    const { status, body } = await t.get("/api/tide/changes/bad-approval/plan");
    // The plan itself is readable — the reviewer needs to SEE it while the
    // gate is broken — but the payload must not say "approved".
    assert.equal(status, 200);
    assert.equal(body.approvalStatus, "unreadable");
    assert.equal(body.approvalError.code, "change_approval_status_invalid");
  } finally {
    await t.teardown();
  }
});

// ── named failures ─────────────────────────────────────────────────────────

test("unknown change → 404 named change_not_found", async () => {
  const { changesDir } = freshChangesDir();
  const t = await setup({ changesDir });
  try {
    const { status, body } = await t.get("/api/tide/changes/nope/plan");
    assert.equal(status, 404);
    assert.equal(body.ok, false);
    assert.equal(body.code, "change_not_found");
    assert.equal(body.error.changeId, "nope");
  } finally {
    await t.teardown();
  }
});

test("legacy change without tasks.yaml → 404 named plan_missing (never an empty card list)", async () => {
  const { changesDir } = freshChangesDir();
  writeChange(changesDir, "legacy", { plan: null });
  const t = await setup({ changesDir });
  try {
    const { status, body } = await t.get("/api/tide/changes/legacy/plan");
    assert.equal(status, 404);
    assert.equal(body.code, "plan_missing");
  } finally {
    await t.teardown();
  }
});

test("a plan the dispatcher would refuse → 422 plan_invalid carrying every violation", async () => {
  const { changesDir } = freshChangesDir();
  // needs dangling + empty acceptance: two violations in one refusal.
  writeChange(changesDir, "broken", {
    plan: `tasks:
  - id: "1.1"
    kind: implement
    change: broken
    needs: ["9.9"]
    files: [lib/x.js]
    acceptance: []
`,
  });
  const t = await setup({ changesDir });
  try {
    const { status, body } = await t.get("/api/tide/changes/broken/plan");
    assert.equal(status, 422);
    assert.equal(body.code, "plan_invalid");
    const codes = body.error.errors.map((e) => e.code);
    assert.ok(codes.includes("needs_dangling"), `errors carry needs_dangling: ${codes.join(",")}`);
    assert.ok(codes.includes("acceptance_required"), `errors carry acceptance_required: ${codes.join(",")}`);
  } finally {
    await t.teardown();
  }
});

test("changeId with a path separator or traversal never yields a 200 plan", async () => {
  const { changesDir } = freshChangesDir();
  // A sibling directory that would be reachable if `..` segments were joined.
  fs.mkdirSync(path.join(changesDir, "..", "sibling"), { recursive: true });
  fs.writeFileSync(path.join(changesDir, "..", "sibling", "tasks.yaml"), PLAN_YAML);
  const t = await setup({ changesDir });
  try {
    // `..` alone is collapsed by WHATWG URL normalization before the request
    // leaves (a 404 from another path, or the guard's 400). Both are "refused";
    // neither may be a 200. The encoded forms DO reach the route and must be
    // named 400s.
    for (const id of ["..", "%2E%2E", "..%2F..%2Fsibling", "a%2Fb", "a%5Cb"]) {
      const { status, body } = await t.get(`/api/tide/changes/${id}/plan`);
      assert.notEqual(status, 200, `id=${id} must never answer a plan, got ${status} ${JSON.stringify(body)}`);
      if (status === 400) assert.equal(body.code, "changeId_invalid");
    }
  } finally {
    await t.teardown();
  }
});

test("anonymous → 401 with loginUrl (same posture as the overview face)", async () => {
  const { changesDir } = freshChangesDir();
  writeChange(changesDir, "demo", {});
  const t = await setup({ changesDir, resolveUser: () => null });
  try {
    const { status, body } = await t.get("/api/tide/changes/demo/plan");
    assert.equal(status, 401);
    assert.equal(body.loginUrl, "/auth/login");
  } finally {
    await t.teardown();
  }
});

// ── pure projection ────────────────────────────────────────────────────────

test("buildChangePlan: review row without needs shows the RESOLVED chain the dispatcher will honour", () => {
  const out = buildChangePlan({
    changeId: "demo",
    plan: {
      tasks: [
        { id: "1.1", kind: "implement", files: ["lib/a.js"], needs: [], acceptance: [{ id: "a", kind: "command-succeeds" }] },
        { id: "2.1", kind: "review", files: [], needs: ["1.1", "1.2"], acceptance: [{ id: "r", kind: "command-succeeds" }] },
      ],
    },
    approval: { status: "approved" },
    now: 42,
  });
  assert.equal(out.ok, true);
  assert.equal(out.approvalStatus, "approved");
  assert.deepEqual(out.cards[1].needs, ["1.1", "1.2"]);
  assert.deepEqual(out.flow, [{ from: "1.1", to: "2.1" }, { from: "1.2", to: "2.1" }]);
  assert.equal(out.sampledAt, 42);
});
