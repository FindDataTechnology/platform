// FACET generic dispatch kernel tests — a non-Tide pack runs through the same
// claim → start → heartbeat → converge → gate → settle lifecycle.
//
//   node --test packages/facet-runtime/src/dispatch.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  clearDispatchPacks,
  dispatchOffered,
  dispatchTask,
  getDispatchPack,
  listDispatchPacks,
  registerDispatchPack,
} from "./dispatch.js";
import { DEFAULT_GLOBAL_SLOTS, resolveDispatchDir } from "./slot-pool.js";
import {
  configureWaveLedgerDb,
  createTask,
  createWave,
  getTask,
  listTaskEvents,
  offerTask,
} from "../../../lib/wave-ledger.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const tempDirs = [];

function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-dispatch-"));
  tempDirs.push(dir);
  configureWaveLedgerDb(path.join(dir, "fleets.db"));
  return dir;
}

function newWave() {
  return createWave({ capacity: 3, wipMultiplier: 2, customId: `wave-dispatch-${Date.now()}-${Math.random().toString(16).slice(2)}` });
}

function addTask(waveId, taskId, prompt = "写一篇内容") {
  createTask({
    taskId,
    waveId,
    changeId: "content-campaign",
    repo: "/tmp/content-repo",
    baseSha: "abc123",
    branch: "main",
    fileWhitelist: ["draft.md"],
    acceptance: [{ kind: "command-succeeds", target: "true" }],
    kind: "implement",
    card: { id: taskId, input: { prompt } },
  });
  offerTask(taskId);
}

test.after(() => {
  clearDispatchPacks();
  for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true });
});

test("kernel does not import Tide; an unregistered pack fails with a named code", async () => {
  const src = fs.readFileSync(path.join(HERE, "dispatch.js"), "utf8");
  const imports = [...src.matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]);
  assert.equal(imports.some((s) => /tide/i.test(s)), false, `dispatch.js must stay pack-agnostic, saw imports: ${imports.join(", ")}`);
  const runtimeSrc = fs.readFileSync(path.join(HERE, "runtime.js"), "utf8");
  assert.equal(/server\/tide-(?:dispatch|pack)/.test(runtimeSrc), false, "facet-runtime runtime.js must not import the Tide dispatch/pack adapter");
  clearDispatchPacks();
  freshDb();
  const w = newWave();
  addTask(w.waveId, "content-missing-pack");
  await assert.rejects(
    () => dispatchTask({ taskId: "content-missing-pack", pack: "content-demo", runner: { name: "x", runTask: async () => ({ text: "ok" }) } }),
    (err) => err?.code === "FACET_DISPATCH_PACK_NOT_REGISTERED" && /content-demo/.test(err.message),
  );
});

test("a non-Tide pack runs through dispatchTask using its own hooks and no gate", async () => {
  clearDispatchPacks();
  freshDb();
  const w = newWave();
  addTask(w.waveId, "content-0");
  const seen = {};
  registerDispatchPack({
    id: "content-demo",
    aliases: ["content"],
    defaultAgent: "content-writer",
    defaultConvergenceRounds: 2,
    maxConvergenceRounds: 4,
    buildPrompt(task) { seen.promptTask = task.taskId; return `CONTENT-PROMPT:${task.taskId}`; },
    declarationOf() { seen.declaration = true; return { deliverable: "required" }; },
    probeDeliverable() { seen.probe = true; return { observed: true, files: ["draft.md"], reason: null }; },
    classifyConvergence({ stopReason }) {
      seen.classify = true;
      return { verdict: "converged", reason: "draft_ready", stopReason, declaration: null };
    },
    taskRoleOf() { seen.role = true; return "content-writer"; },
  });
  assert.equal(getDispatchPack("content").id, "content-demo", "alias resolves to the same adapter");
  assert.deepEqual(listDispatchPacks().map((p) => p.id), ["content-demo"]);
  const runner = { name: "content-runner", calls: [], async runTask(task, ctx) { this.calls.push({ task, ctx }); return { text: "draft ready" }; } };
  const r = await dispatchTask({ taskId: "content-0", pack: "content-demo", runner, cwd: "/tmp/content-wt", heartbeatMs: 0 });
  assert.equal(r.ok, true);
  assert.equal(r.status, "ready", "no runGate hook → settle-ok path, never a fake done");
  assert.equal(runner.calls.length, 1);
  assert.equal(runner.calls[0].ctx.prompt, "CONTENT-PROMPT:content-0");
  assert.equal(seen.promptTask, "content-0");
  assert.equal(seen.declaration, true);
  assert.equal(seen.probe, true);
  assert.equal(seen.classify, true);
  assert.equal(seen.role, true);
  const t = getTask("content-0");
  assert.equal(t.status, "ready");
  const claimed = listTaskEvents("content-0").find((e) => e.kind === "task.claimed");
  assert.equal(claimed?.detail?.agent, "content-writer", "pack defaultAgent is used instead of Tide's tide-worker");
  assert.equal(claimed?.detail?.role, "content-writer", "pack taskRoleOf controls claim role");
});

test("a pack with runGate gets pass -> done and pack-owned gate evidence", async () => {
  clearDispatchPacks();
  freshDb();
  const w = newWave();
  addTask(w.waveId, "content-gated");
  const seen = {};
  registerDispatchPack({
    id: "content-demo",
    defaultAgent: "content-writer",
    buildPrompt: () => "prompt",
    declarationOf: () => ({ deliverable: "required" }),
    probeDeliverable: () => ({ observed: true, files: ["draft.md"] }),
    classifyConvergence: ({ stopReason }) => ({ verdict: "converged", reason: "ok", stopReason, declaration: null }),
    collectGateEvidence: ({ result }) => { seen.collect = true; return { text: result?.text ?? null, changedFiles: ["draft.md"] }; },
    gateProbesOf: ({ given }) => { seen.probes = given; return { ...given, content: { ok: true } }; },
    runGate: async ({ task, evidence, probes, pack }) => {
      seen.gate = { taskId: task.taskId, evidence, probes, pack };
      return { ok: true, verdict: "pass", checks: [{ id: "content-check", status: "pass" }], missing: [] };
    },
    gateEventDetail: (gate, evidence, byRole) => ({ byRole, verdict: gate.verdict, pack: "content-demo", changedFiles: evidence.changedFiles }),
    envGatedPending: "waiting_content_env",
  });
  const runner = { name: "content-runner", runTask: async () => ({ text: "ready for gate" }) };
  const r = await dispatchTask({
    taskId: "content-gated",
    pack: "content-demo",
    runner,
    cwd: "/tmp/content-wt",
    heartbeatMs: 0,
    gateProbes: { givenFlag: true },
  });
  assert.equal(r.ok, true);
  assert.equal(r.status, "done");
  assert.equal(seen.collect, true);
  assert.deepEqual(seen.probes, { givenFlag: true });
  assert.equal(seen.gate.pack, "content-demo");
  assert.equal(seen.gate.taskId, "content-gated");
  assert.deepEqual(seen.gate.evidence.changedFiles, ["draft.md"]);
  assert.equal(getTask("content-gated").status, "done");
  const gateEvent = listTaskEvents("content-gated").find((e) => e.kind === "task.gate");
  assert.equal(gateEvent?.detail?.pack, "content-demo");
  assert.equal(gateEvent?.detail?.verdict, "pass");
});

test("dispatchOffered forwards the selected pack per task", async () => {
  clearDispatchPacks();
  freshDb();
  const w = newWave();
  addTask(w.waveId, "content-batch");
  registerDispatchPack({
    id: "content-demo",
    aliases: ["content"],
    defaultAgent: "content-writer",
    buildPrompt: () => "batch prompt",
    declarationOf: () => ({ deliverable: "required" }),
    probeDeliverable: () => ({ observed: true }),
    classifyConvergence: ({ stopReason }) => ({ verdict: "converged", reason: "ok", stopReason, declaration: null }),
  });
  const runner = { name: "batch-runner", runTask: async () => ({ text: "batch done" }) };
  const out = await dispatchOffered({ waveId: w.waveId, pack: "content", runner, limit: 1, cwdForTask: () => "/tmp/content-wt", heartbeatMs: 0 });
  assert.equal(out.dispatched, 1);
  assert.equal(out.results[0].ok, true);
  assert.equal(out.results[0].status, "ready");
  assert.equal(getTask("content-batch").status, "ready");
});

test("dispatchOffered uses each card's source.facet.dispatchPack and explicit pack still wins", async () => {
  clearDispatchPacks();
  freshDb();
  const w = newWave();
  addTask(w.waveId, "card-pack-content");
  addTask(w.waveId, "card-pack-video");
  // Replace cards with per-task pack declarations.
  const { refreshTaskCard } = await import("../../../lib/wave-ledger.js");
  refreshTaskCard("card-pack-content", { id: "card-pack-content", input: { prompt: "content brief" }, source: { facet: { dispatchPack: "content-demo" } } });
  refreshTaskCard("card-pack-video", { id: "card-pack-video", input: { prompt: "video brief" }, source: { facet: { dispatchPack: "video-demo" } } });
  registerDispatchPack({
    id: "content-demo",
    defaultAgent: "content-writer",
    buildPrompt: () => "PACK:content-demo",
    probeDeliverable: () => ({ observed: true }),
    classifyConvergence: ({ stopReason }) => ({ verdict: "converged", reason: "ok", stopReason, declaration: null }),
  });
  registerDispatchPack({
    id: "video-demo",
    defaultAgent: "video-producer",
    buildPrompt: () => "PACK:video-demo",
    probeDeliverable: () => ({ observed: true }),
    classifyConvergence: ({ stopReason }) => ({ verdict: "converged", reason: "ok", stopReason, declaration: null }),
  });
  const seen = [];
  const runner = { name: "mixed-runner", runTask: async (task, ctx) => { seen.push({ taskId: task.taskId, prompt: ctx.prompt }); return { text: "ok" }; } };
  const out = await dispatchOffered({
    waveId: w.waveId,
    runner,
    limit: 2,
    cwdForTask: () => "/tmp/mixed-wt",
    heartbeatMs: 0,
  });
  assert.equal(out.dispatched, 2);
  const byId = Object.fromEntries(seen.map((r) => [r.taskId, r.prompt]));
  assert.equal(byId["card-pack-content"], "PACK:content-demo");
  assert.equal(byId["card-pack-video"], "PACK:video-demo");
  assert.equal(getTask("card-pack-content").status, "ready");
  assert.equal(getTask("card-pack-video").status, "ready");

  // Explicit dispatch pack overrides the card declaration.
  addTask(w.waveId, "explicit-wins");
  refreshTaskCard("explicit-wins", { id: "explicit-wins", input: { prompt: "override" }, source: { facet: { dispatchPack: "video-demo" } } });
  const seenExplicit = [];
  const r = await dispatchTask({
    taskId: "explicit-wins",
    pack: "content-demo",
    runner: { name: "explicit-runner", runTask: async (_t, ctx) => { seenExplicit.push(ctx.prompt); return { text: "ok" }; } },
    cwd: "/tmp/mixed-wt",
    heartbeatMs: 0,
  });
  assert.equal(r.ok, true);
  assert.deepEqual(seenExplicit, ["PACK:content-demo"]);
});

test("slot pool defaults stay generic (18 slots, FACET_DISPATCH_DIR honoured)", () => {
  assert.equal(DEFAULT_GLOBAL_SLOTS, 18);
  const dir = resolveDispatchDir({ FACET_DISPATCH_DIR: "/tmp/facet-dispatch-dir-test", TIDE_DISPATCH_DIR: "" });
  assert.equal(dir, path.resolve("/tmp/facet-dispatch-dir-test"));
});
