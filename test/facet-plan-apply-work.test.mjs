// 二〇二六年十二月三十日「内容线统一入口」：
//
//   1. `facet plan apply --target work` 把同一张 execution-plan 物化到
//      work 台账（默认内容线 space=content），不需要 repo/baseSha/Tide change，
//      并写回 applied.target="work"；重复 apply 明确报已物化到哪个 space。
//   2. `facet plan status` 对 work 目标读 work 台账的卡状态。
//   3. `facet work import-plan` 默认落到内容线 `content`（不再落 plan:<id>，
//      那个 space 没有任何常驻 worker 认领）。

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { planMain } from "../facet/cli/plan-commands.mjs";
import { workMain } from "../facet/cli/work-commands.mjs";
import { saveExecutionPlan, readExecutionPlanRecord } from "../lib/execution-plan-store.js";

function samplePlan(overrides = {}) {
  return {
    schema: "execution-plan/1",
    planId: "promo-apply",
    goalId: "goal-promo",
    title: "宣传片 apply 验证",
    objective: "做一支 45 秒竖屏宣传片",
    acceptance: ["成片 out/promo-v1.mp4 存在，45 秒竖版"],
    executionMode: "multi_session",
    roles: [
      { id: "writer", kind: "implementer", pack: "promo", permissions: [{ resource: "out/script.md", actions: ["read", "create", "update"] }] },
      { id: "boss", kind: "steward", pack: "promo", permissions: [{ resource: "out/*", actions: ["read", "create", "update"] }] },
    ],
    clusters: [{ id: "script", title: "脚本" }],
    cards: [
      {
        id: "script",
        title: "写脚本",
        kind: "implement",
        role: "writer",
        cluster: "script",
        approach: "写三版开场",
        files: ["out/script.md"],
        acceptance: [{ id: "script-file", kind: "artifact-exists", target: "out/script.md" }],
        needs: [],
      },
      {
        id: "edit",
        title: "剪第一版",
        kind: "implement",
        role: "writer",
        cluster: "script",
        approach: "剪 45 秒竖版",
        files: ["out/promo-v1.mp4"],
        acceptance: [{ id: "mp4", kind: "artifact-exists", target: "out/promo-v1.mp4" }],
        needs: ["script"],
      },
    ],
    merge: {
      mode: "auto",
      title: "合并交付",
      role: "boss",
      after: ["script", "edit"],
      acceptance: [{ id: "final", kind: "artifact-exists", target: "out/promo-v1.mp4" }],
    },
    budget: { maxConcurrent: 2 },
    ...overrides,
  };
}

function makeHarness() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facet-plan-work-"));
  const dir = path.join(tmp, "plans");
  const root = path.join(tmp, "root");
  const env = { FACET_WORK_STORE_BACKEND: "sqlite" };
  return { tmp, dir, root, env };
}

function makeDeps(h) {
  const logs = [];
  const errors = [];
  return {
    logs,
    errors,
    deps: {
      dir: h.dir,
      env: h.env,
      log: (line) => logs.push(String(line)),
      logError: (line) => errors.push(String(line)),
    },
  };
}

function lastJson(logs) {
  for (let i = logs.length - 1; i >= 0; i -= 1) {
    try { return JSON.parse(logs[i]); } catch { /* keep scanning */ }
  }
  throw new Error(`no JSON payload in: ${logs.join("\n")}`);
}

test("plan apply --target work: 物化到内容线 content，applied 记 work 目标，重复 apply 报已物化", async () => {
  const h = makeHarness();
  saveExecutionPlan(samplePlan(), { dir: h.dir });

  const first = makeDeps(h);
  const rc = await planMain(["apply", "--id", "promo-apply", "--target", "work", "--root", h.root], first.deps);
  assert.equal(rc, 0, first.errors.join("\n"));
  const payload = lastJson(first.logs);
  assert.equal(payload.ok, true);
  assert.equal(payload.target, "work");
  assert.equal(payload.space, "content", "默认落内容线 space，不是 plan:<id>");
  assert.equal(payload.created.length, 3, "两卡 + merge");
  const rec = readExecutionPlanRecord("promo-apply", { dir: h.dir });
  assert.equal(rec.applied.target, "work");
  assert.equal(rec.applied.space, "content");
  assert.equal(rec.applied.cards, 3);

  // 台账里真的有三张卡，needs 边原样在
  const list = makeDeps(h);
  const lrc = await workMain(["list", "--space", "content", "--root", h.root], list.deps);
  assert.equal(lrc, 0, list.errors.join("\n"));
  const listed = lastJson(list.logs);
  assert.equal(listed.space, "content");
  assert.equal(listed.tasks.length, 3);
  const edit = listed.tasks.find((t) => t.id === "promo-apply--edit");
  assert.deepEqual(edit.card.needs, ["promo-apply--script"]);

  // 重复 apply：不静默重来，明确说已物化到 work space 'content'
  const second = makeDeps(h);
  const rc2 = await planMain(["apply", "--id", "promo-apply", "--target", "work", "--root", h.root], second.deps);
  assert.equal(rc2, 1);
  const again = lastJson(second.logs);
  assert.equal(again.ok, false);
  assert.equal(again.error.code, "PLAN_ALREADY_APPLIED");
  assert.match(again.error.message, /work space 'content'/);
});

test("plan apply --target work: 非法 target 明确报用法错误", async () => {
  const h = makeHarness();
  saveExecutionPlan(samplePlan(), { dir: h.dir });
  const ctx = makeDeps(h);
  const rc = await planMain(["apply", "--id", "promo-apply", "--target", "nowhere"], ctx.deps);
  assert.equal(rc, 2);
  const err = JSON.parse(ctx.errors.join("\n"));
  assert.equal(err.error.code, "USAGE");
  assert.match(err.error.message, /--target must be 'work' or 'tide'/);
});

test("plan status: work 目标读工作台账的卡状态（未跑 = queued，波次照计划）", async () => {
  const h = makeHarness();
  saveExecutionPlan(samplePlan(), { dir: h.dir });
  const ctx = makeDeps(h);
  assert.equal(await planMain(["apply", "--id", "promo-apply", "--target", "work", "--root", h.root], ctx.deps), 0);

  const status = makeDeps(h);
  const rc = await planMain(["status", "--id", "promo-apply", "--root", h.root], status.deps);
  assert.equal(rc, 0, status.errors.join("\n"));
  const payload = lastJson(status.logs);
  assert.equal(payload.applied.target, "work");
  assert.equal(payload.target, "work");
  assert.equal(payload.workTasks.length, 3);
  assert.ok(payload.workTasks.every((t) => t.state === "pending"));
  assert.equal(payload.state.cards.find((c) => c.id === "script").status, "queued");
});

test("work import-plan 默认落到 content 线（与常驻 worker 的 space 对齐）", async () => {
  const h = makeHarness();
  saveExecutionPlan(samplePlan({ planId: "promo-import" }), { dir: h.dir });
  const logs = [];
  const deps = {
    env: h.env,
    plansDir: h.dir,
    log: (line) => logs.push(String(line)),
    logError: (line) => logs.push(String(line)),
  };
  const rc = await workMain(["import-plan", "--id", "promo-import", "--root", h.root], deps);
  assert.equal(rc, 0, logs.join("\n"));
  const payload = lastJson(logs);
  assert.equal(payload.ok, true);
  assert.equal(payload.space, "content");
  assert.equal(payload.created.length, 3);
});

test("plan apply --target work --workspace: 工作目录写进每张卡 input.cwd，物化后不再需要手改卡", async () => {
  const h = makeHarness();
  saveExecutionPlan(samplePlan({ planId: "promo-ws" }), { dir: h.dir });
  const ctx = makeDeps(h);
  const rc = await planMain(["apply", "--id", "promo-ws", "--target", "work", "--root", h.root, "--workspace", "/srv/content/tide-video-preproduction"], ctx.deps);
  assert.equal(rc, 0, ctx.errors.join("\n"));
  const list = makeDeps(h);
  assert.equal(await workMain(["list", "--space", "content", "--root", h.root], list.deps), 0, list.errors.join("\n"));
  const tasks = lastJson(list.logs).tasks;
  assert.equal(tasks.length, 3);
  assert.ok(tasks.every((t) => t.card.input.cwd === "/srv/content/tide-video-preproduction"), "三张卡都带 cwd");
});
