import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadDevModeSnapshot, validateDevModeManifest } from "../lib/development-modes.js";
import {
  createWorkstream,
  readWorkstream,
  listWorkstreams,
  pauseWorkstream,
  resumeWorkstream,
  removeWorkstream,
  claimCandidates,
  listClaims,
  releaseClaimsForRun,
  reconcileClaims,
  summarizeWorkstream,
  activeRunsForWorkstream,
} from "../lib/tide-workstreams.js";
import {
  acquireGlobalSlot,
  globalSlotStatus,
  withLandLock,
  landLockStatus,
} from "../lib/tide-slot-pool.js";
import { tickWorkstreamById } from "../facet/cli/workstream-commands.mjs";
import express from "express";
import { registerSprintRoutes, readSprintSnapshot, buildWorkstreamsPayload } from "../facet/sprint-routes.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function git(cwd, args) {
  const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout.trim();
}

function makeRepo() {
  const dir = tmpDir("tide-ws-repo-");
  git(dir, ["init", "-q"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  git(dir, ["config", "user.name", "Test"]);
  fs.mkdirSync(path.join(dir, "product-blueprints"), { recursive: true });
  fs.writeFileSync(path.join(dir, "README.md"), "hello\n");
  fs.writeFileSync(path.join(dir, "product-blueprints", "alpha.yaml"), `schema: product-blueprint/v1
version: 1
title: Alpha
user_stories:
  - id: us-alpha-one
    title: Alpha one story
    status: ready
    acceptance: []
  - id: us-alpha-two
    title: Alpha two story
    status: ready
    acceptance: []
`);
  fs.writeFileSync(path.join(dir, "product-blueprints", "beta.yaml"), `schema: product-blueprint/v1
version: 1
title: Beta
user_stories:
  - id: us-beta-one
    title: Beta one story
    status: ready
    acceptance: []
`);
  fs.mkdirSync(path.join(dir, "openspec", "changes", "change-x"), { recursive: true });
  fs.writeFileSync(path.join(dir, "openspec", "changes", "change-x", "tasks.md"), "- [ ] finish change x\n");
  fs.cpSync(path.join(REPO_ROOT, "modes"), path.join(dir, "modes"), { recursive: true });
  fs.cpSync(path.join(REPO_ROOT, "objects", "registry"), path.join(dir, "objects", "registry"), { recursive: true });
  fs.cpSync(path.join(REPO_ROOT, "objects", "templates"), path.join(dir, "objects", "templates"), { recursive: true });
  git(dir, ["add", "."]);
  git(dir, ["commit", "-qm", "init"]);
  return dir;
}

function workspaceEnv() {
  const root = tmpDir("tide-ws-env-");
  const dispatchDir = path.join(root, "dispatch");
  const sprintDir = path.join(root, "sprint");
  fs.mkdirSync(dispatchDir, { recursive: true });
  fs.mkdirSync(sprintDir, { recursive: true });
  return {
    root,
    dispatchDir,
    sprintDir,
    env: { ...process.env, TIDE_DISPATCH_DIR: dispatchDir, FACET_SPRINT_DIR: sprintDir, TIDE_SPRINT_SYNC_BEFORE_PLAN: "0" },
  };
}

test("builtin modes declare orchestration; batch labels Sprint while other strategies have no Sprint timebox", () => {
  const fast = loadDevModeSnapshot("fast-sprint", { env: process.env });
  assert.equal(fast.orchestration.strategy, "batch");
  assert.equal(fast.orchestration.label, "Sprint");
  assert.equal(fast.orchestration.workUnit, "story");
  assert.equal(fast.orchestration.timebox, "sprint");
  assert.equal(fast.orchestration.maxItems, 18);

  const tdd = loadDevModeSnapshot("tdd", { env: process.env });
  assert.equal(tdd.orchestration.strategy, "per-item");
  assert.equal(tdd.orchestration.maxItems, 1);
  assert.equal(tdd.orchestration.timebox, "none");

  const bdd = loadDevModeSnapshot("bdd", { env: process.env });
  assert.equal(bdd.orchestration.strategy, "per-item");
  assert.equal(bdd.orchestration.maxItems, 1);

  const ddd = loadDevModeSnapshot("ddd", { env: process.env });
  assert.equal(ddd.orchestration.strategy, "scope-stream");
  assert.equal(ddd.orchestration.timebox, "none");

  const discovery = loadDevModeSnapshot("discovery", { env: process.env });
  assert.equal(discovery.orchestration.strategy, "exploration-round");
  assert.equal(discovery.orchestration.timebox, "none");
});

test("orchestration validation rejects unknown strategies, invalid timebox, and per-item > 1 item", () => {
  const modeDir = path.join(REPO_ROOT, "modes", "tdd");
  const manifest = JSON.parse(fs.readFileSync(path.join(modeDir, "mode.json"), "utf8"));
  assert.equal(validateDevModeManifest(manifest, { expectedId: "tdd", modeDir, repoRoot: REPO_ROOT }).ok, true);

  const badStrategy = validateDevModeManifest({ ...manifest, orchestration: { ...manifest.orchestration, strategy: "parallel" } }, { expectedId: "tdd", modeDir, repoRoot: REPO_ROOT });
  assert.equal(badStrategy.ok, false);
  assert.ok(badStrategy.errors.some((e) => /orchestration.strategy/.test(e)));

  const badTimebox = validateDevModeManifest({ ...manifest, orchestration: { ...manifest.orchestration, timebox: "week" } }, { expectedId: "tdd", modeDir, repoRoot: REPO_ROOT });
  assert.equal(badTimebox.ok, false);
  assert.ok(badTimebox.errors.some((e) => /orchestration.timebox/.test(e)));

  const badMax = validateDevModeManifest({ ...manifest, orchestration: { ...manifest.orchestration, maxItems: 2 } }, { expectedId: "tdd", modeDir, repoRoot: REPO_ROOT });
  assert.equal(badMax.ok, false);
  assert.ok(badMax.errors.some((e) => /maxItems/.test(e)));

  const fastManifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "modes", "fast-sprint", "mode.json"), "utf8"));
  const noOrch = { ...fastManifest };
  delete noOrch.orchestration;
  assert.equal(validateDevModeManifest(noOrch, { expectedId: "fast-sprint", modeDir: path.join(REPO_ROOT, "modes", "fast-sprint"), repoRoot: REPO_ROOT }).ok, true);
});

test("workstream CRUD pins mode snapshot, scope and strategy, and pause/resume/remove work", () => {
  const repo = makeRepo();
  const { dispatchDir, env } = workspaceEnv();
  const ws = createWorkstream({
    id: "tdd-alpha",
    mode: "tdd",
    repo,
    blueprint: "alpha",
    maxSlots: 2,
  }, { env, dispatchDir });
  assert.equal(ws.schema, "tide-workstream/1");
  assert.equal(ws.mode, "tdd");
  assert.equal(ws.strategy, "per-item");
  assert.equal(ws.label, "TDD 循环");
  assert.equal(ws.timebox, "none");
  assert.equal(ws.maxItems, 1);
  assert.equal(ws.maxSlots, 2);
  assert.equal(ws.scope.blueprint, "alpha");
  assert.equal(ws.modeSnapshot.orchestration.strategy, "per-item");
  assert.equal(ws.modeSnapshot.schema, "tide-development-mode-snapshot/1");

  assert.throws(() => createWorkstream({ id: "tdd-alpha", mode: "tdd", repo }, { env, dispatchDir }), (e) => e.code === "WORKSTREAM_EXISTS");
  assert.equal(listWorkstreams({ dispatchDir }).length, 1);

  assert.equal(pauseWorkstream("tdd-alpha", { dispatchDir }).status, "paused");
  assert.equal(readWorkstream("tdd-alpha", { dispatchDir }).status, "paused");
  assert.equal(resumeWorkstream("tdd-alpha", { dispatchDir }).status, "active");
  assert.equal(removeWorkstream("tdd-alpha", { dispatchDir }), true);
  assert.equal(readWorkstream("tdd-alpha", { dispatchDir }), null);
  assert.equal(removeWorkstream("tdd-alpha", { dispatchDir }), false);
});

test("claimCandidates is atomic across workstreams and release/reconcile unblock work items", () => {
  const repo = makeRepo();
  const { dispatchDir, env } = workspaceEnv();
  const candidates = [{ id: "us-alpha-one", title: "one" }, { id: "us-alpha-two", title: "two" }];
  const first = claimCandidates({ dispatchDir, workstreamId: "ws-a", runId: "run-a", repoRoot: repo, candidates, limit: 2 });
  assert.deepEqual(first.selected.map((c) => c.id), ["us-alpha-one", "us-alpha-two"]);
  assert.equal(first.skipped.length, 0);
  const second = claimCandidates({ dispatchDir, workstreamId: "ws-b", runId: "run-b", repoRoot: repo, candidates, limit: 2 });
  assert.equal(second.selected.length, 0);
  assert.deepEqual(second.skipped, ["us-alpha-one", "us-alpha-two"]);
  assert.equal(listClaims({ dispatchDir }).length, 2);

  // Releasing one run frees exactly its own claims.
  assert.equal(releaseClaimsForRun("run-a", { dispatchDir }), 2);
  assert.equal(listClaims({ dispatchDir }).length, 0);
  const third = claimCandidates({ dispatchDir, workstreamId: "ws-b", runId: "run-b", repoRoot: repo, candidates, limit: 1 });
  assert.deepEqual(third.selected.map((c) => c.id), ["us-alpha-one"]);

  // Reconcile keeps an active run's claim and drops claims of a finished/missing run.
  fs.writeFileSync(path.join(env.FACET_SPRINT_DIR, "run-b.json"), JSON.stringify({
    schema: "facet-sprint/1",
    sprintId: "run-b",
    workstreamId: "ws-b",
    mode: "tdd",
    packets: [{ id: "p1", status: "running" }],
  }));
  assert.equal(reconcileClaims({ dispatchDir, env }), 0);
  assert.equal(listClaims({ dispatchDir }).length, 1);
  fs.writeFileSync(path.join(env.FACET_SPRINT_DIR, "run-b.json"), JSON.stringify({
    schema: "facet-sprint/1",
    sprintId: "run-b",
    workstreamId: "ws-b",
    mode: "tdd",
    packets: [{ id: "p1", status: "integrated" }],
  }));
  assert.equal(reconcileClaims({ dispatchDir, env }), 1);
  assert.equal(listClaims({ dispatchDir }).length, 0);
});

test("global slot pool enforces shared limit, reclaims dead leases, and land lock serializes", async () => {
  const { dispatchDir } = workspaceEnv();
  const a = await acquireGlobalSlot({ dispatchDir, limit: 2, pollMs: 20, timeoutMs: 200 });
  const b = await acquireGlobalSlot({ dispatchDir, limit: 2, pollMs: 20, timeoutMs: 200 });
  assert.ok(a && b);
  assert.notEqual(a.slot, b.slot);
  assert.equal(globalSlotStatus({ dispatchDir, limit: 2 }).active, 2);
  const blocked = await acquireGlobalSlot({ dispatchDir, limit: 2, pollMs: 20, timeoutMs: 80 });
  assert.equal(blocked, null);
  a.release();
  const c = await acquireGlobalSlot({ dispatchDir, limit: 2, pollMs: 20, timeoutMs: 200 });
  assert.ok(c);
  c.release();
  b.release();
  assert.equal(globalSlotStatus({ dispatchDir, limit: 2 }).active, 0);

  // Dead pid lease is reclaimed.
  const slotsDir = path.join(dispatchDir, "slots");
  fs.mkdirSync(slotsDir, { recursive: true });
  fs.writeFileSync(path.join(slotsDir, "slot-01.lease"), JSON.stringify({ pid: 999999, slot: 1 }));
  const d = await acquireGlobalSlot({ dispatchDir, limit: 1, pollMs: 20, timeoutMs: 200 });
  assert.ok(d);
  d.release();

  // Landing lock serializes overlapping critical sections.
  const events = [];
  let releaseFirst;
  const gate = new Promise((resolve) => { releaseFirst = resolve; });
  const p1 = withLandLock({
    repoRoot: "/tmp/repo-lock",
    dispatchDir,
    pollMs: 20,
    timeoutMs: 2000,
    fn: async () => {
      events.push("enter-1");
      await gate;
      events.push("exit-1");
      return "one";
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 40));
  const p2 = withLandLock({
    repoRoot: "/tmp/repo-lock",
    dispatchDir,
    pollMs: 20,
    timeoutMs: 2000,
    fn: async () => {
      events.push("enter-2");
      return "two";
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.deepEqual(events, ["enter-1"]);
  assert.ok(landLockStatus({ dispatchDir }).length >= 1);
  releaseFirst();
  const results = await Promise.all([p1, p2]);
  assert.deepEqual(results, ["one", "two"]);
  assert.deepEqual(events, ["enter-1", "exit-1", "enter-2"]);
  assert.equal(landLockStatus({ dispatchDir }).filter((l) => !l.stale).length, 0);
});

test("TDD workstream tick creates single-item runs scoped to blueprint and claims work items across workstreams", () => {
  const repo = makeRepo();
  const { dispatchDir, env } = workspaceEnv();
  createWorkstream({ id: "tdd-alpha", mode: "tdd", repo, blueprint: "alpha", maxSlots: 2 }, { env, dispatchDir });
  const first = tickWorkstreamById("tdd-alpha", { env });
  assert.equal(first.ok, true);
  assert.equal(first.created.length, 2, "per-item workstream fills up to maxSlots runs");
  assert.ok(first.created.every((c) => c.runKind === "item" && c.label === "TDD 循环" && c.total === 1 && c.capacity === 1));
  const records = fs.readdirSync(env.FACET_SPRINT_DIR).filter((n) => n.endsWith(".json")).map((n) => JSON.parse(fs.readFileSync(path.join(env.FACET_SPRINT_DIR, n), "utf8")));
  assert.equal(records.length, 2);
  assert.ok(records.every((r) => r.workstreamId === "tdd-alpha" && r.runKind === "item" && r.modeLabel === "TDD 循环" && r.packets.length === 1 && r.globalSlotPool === true));
  // No changes from openspec leaked into a blueprint-scoped workstream.
  assert.ok(records.every((r) => r.packets.every((p) => !String(p.id).includes("change"))));
  assert.equal(listClaims({ dispatchDir }).length, 2);

  const again = tickWorkstreamById("tdd-alpha", { env });
  assert.equal(again.planned, false);
  assert.equal(again.reason, "active_run_exists");

  // Another workstream on the same repo cannot claim the alpha stories already owned by tdd-alpha.
  createWorkstream({ id: "fast-alpha", mode: "fast-sprint", repo, blueprint: "alpha", maxItems: 18 }, { env, dispatchDir });
  const fastFirst = tickWorkstreamById("fast-alpha", { env });
  assert.equal(fastFirst.planned, false);
  assert.equal(fastFirst.reason, "no_gaps");
  assert.equal(listWorkstreams({ dispatchDir }).length, 2);

  // A workstream scoped to beta still gets its own work while tdd-alpha runs.
  createWorkstream({ id: "fast-beta", mode: "fast-sprint", repo, blueprint: "beta", maxItems: 18 }, { env, dispatchDir });
  const beta = tickWorkstreamById("fast-beta", { env });
  assert.equal(beta.planned, true);
  assert.equal(beta.created.length, 1);
  assert.equal(beta.created[0].runKind, "sprint");
  assert.equal(beta.created[0].label, "Sprint");
  assert.equal(beta.created[0].total, 1);

  const summary = summarizeWorkstream(readWorkstream("tdd-alpha", { dispatchDir }), { env });
  assert.equal(summary.activeRuns.length, 2);
  assert.equal(activeRunsForWorkstream("tdd-alpha", { env }).length, 2);

  // API view merges global slot + land lock state and lists workstreams.
  const payload = buildWorkstreamsPayload({ env, writeEnabled: true });
  assert.equal(payload.ok, true);
  assert.equal(payload.count, 3);
  assert.equal(payload.globalSlots.limit, 18);
  assert.equal(payload.capabilities.create, true);
  const snapshot = readSprintSnapshot({ env });
  assert.equal(snapshot.workstreams.length, 3);
  assert.ok(snapshot.globalSlots);
});

test("workstream HTTP API lists, creates, pauses, resumes and removes only same-origin", async () => {
  const repo = makeRepo();
  const { dispatchDir, sprintDir } = workspaceEnv();
  const prevDispatch = process.env.TIDE_DISPATCH_DIR;
  const prevSprint = process.env.FACET_SPRINT_DIR;
  process.env.TIDE_DISPATCH_DIR = dispatchDir;
  process.env.FACET_SPRINT_DIR = sprintDir;
  const app = express();
  app.use(express.json());
  registerSprintRoutes(app, { resolveUser: () => ({ email: "tester@example.com" }), writeEnabled: true });
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const empty = await (await fetch(`${base}/api/tide/workstreams`)).json();
    assert.equal(empty.ok, true);
    assert.equal(empty.count, 0);
    assert.equal(empty.globalSlots.limit, 18);
    assert.equal(empty.capabilities.write, true);

    const cross = await fetch(`${base}/api/tide/workstreams/create`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://evil.example" },
      body: JSON.stringify({ id: "tdd-api", mode: "tdd", repo }),
    });
    assert.equal(cross.status, 403);

    const createdRes = await fetch(`${base}/api/tide/workstreams/create`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify({ id: "tdd-api", mode: "tdd", repo, blueprint: "alpha", maxSlots: 2 }),
    });
    const created = await createdRes.json();
    assert.equal(createdRes.status, 200, JSON.stringify(created));
    assert.equal(created.workstream.id, "tdd-api");
    assert.equal(created.workstream.strategy, "per-item");
    assert.equal(created.workstream.label, "TDD 循环");

    const list = await (await fetch(`${base}/api/tide/workstreams`)).json();
    assert.equal(list.count, 1);
    assert.equal(list.workstreams[0].mode, "tdd");

    const pausedRes = await fetch(`${base}/api/tide/workstreams/action`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify({ id: "tdd-api", action: "pause" }),
    });
    const paused = await pausedRes.json();
    assert.equal(pausedRes.status, 200, JSON.stringify(paused));
    assert.equal(paused.workstream.status, "paused");

    const resumed = await (await fetch(`${base}/api/tide/workstreams/action`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify({ id: "tdd-api", action: "resume" }),
    })).json();
    assert.equal(resumed.workstream.status, "active");

    const removed = await (await fetch(`${base}/api/tide/workstreams/action`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify({ id: "tdd-api", action: "remove" }),
    })).json();
    assert.equal(removed.removed, true);
    assert.equal((await (await fetch(`${base}/api/tide/workstreams`)).json()).count, 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (prevDispatch === undefined) delete process.env.TIDE_DISPATCH_DIR; else process.env.TIDE_DISPATCH_DIR = prevDispatch;
    if (prevSprint === undefined) delete process.env.FACET_SPRINT_DIR; else process.env.FACET_SPRINT_DIR = prevSprint;
  }
});
