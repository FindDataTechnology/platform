// honor-declared-execution-harness A (minimal form):
// a task/member DECLARING an execution harness this host does not run must fail
// the turn before round start — never silently execute on dsh, and never switch
// models/credentials first. Hosted set == ["dsh"] (this cell spawns exactly one
// execution runtime: the DshBridge).

import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "harness-hosted-"));
process.env.CRON_STORAGE_PATH = tmpRoot;
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.PLATFORM_DATA_DIR = tmpRoot;
process.env.DSH_HOME = path.join(tmpRoot, "dsh");
fs.mkdirSync(process.env.DSH_HOME, { recursive: true });

const { initDb } = await import("../db.js");
const {
  runPersonaTurn,
  resolveTaskHarness,
  HOSTED_HARNESS_IDS,
  isHarnessHostedHere,
  harnessReadFace,
  attachCronRunner,
} = await import("../server/cron-runner.js");
const { createFleetDatabase, setFleetDatabase } = await import("../server/routes/fleets-db.js");
const fleetDb = createFleetDatabase();
setFleetDatabase(fleetDb);

await initDb();

function spyCtx() {
  const calls = { switchModelTo: 0, applyTaskKey: 0, prompt: 0 };
  return {
    calls,
    dshBridge: {
      isReady: () => false, // the turn fails LATER at readiness unless it should have
      prompt: async () => { calls.prompt++; },
    },
    switchModelTo: async () => { calls.switchModelTo++; },
    applyTaskKey: async () => { calls.applyTaskKey++; },
  };
}

const job = (over = {}) => ({
  id: "job_h1",
  sessionId: "cron-harness",
  prompt: "巡视并报数",
  ...over,
});

test("hosted set is exactly the runtime this cell can execute", () => {
  assert.deepEqual(HOSTED_HARNESS_IDS, ["dsh"]);
  assert.equal(isHarnessHostedHere(null), true); // undeclared → platform default dsh
  assert.equal(isHarnessHostedHere("dsh"), true);
  assert.equal(isHarnessHostedHere("cursor"), false);
  assert.equal(isHarnessHostedHere("claude-code"), false);
});

test("runPersonaTurn: a task declaring an unhosted harness is refused before round start", async () => {
  const ctx = spyCtx();
  const out = await runPersonaTurn(ctx, job({ harness: "cursor" }), 5_000, new Map(), { startedAt: Date.now() });
  assert.equal(out.ok, false);
  assert.equal(out.code, "harness_not_hosted_here");
  assert.equal(out.detail.declared, "cursor");
  assert.deepEqual(out.detail.hosted, ["dsh"]);
  assert.match(out.error, /cursor/);
  // no model/credential switch, no prompt: the rejection wastes no network work
  assert.equal(ctx.calls.switchModelTo, 0);
  assert.equal(ctx.calls.applyTaskKey, 0);
  assert.equal(ctx.calls.prompt, 0);
});

test("runPersonaTurn: an id outside the catalog is refused too (not just catalog members)", async () => {
  const out = await runPersonaTurn(spyCtx(), job({ harness: "totally-fake-harness" }), 5_000, new Map(), { startedAt: Date.now() });
  assert.equal(out.code, "harness_not_hosted_here");
  assert.equal(out.detail.declared, "totally-fake-harness");
});

test("runPersonaTurn: a member declaring an unhosted harness is refused before round start", async () => {
  const fleet = fleetDb.createFleet({ id: "fleet_h", name: "甲队", ownerEmail: "owner@test" });
  fleetDb.createMember({
    id: "m_h", fleetId: fleet.id, title: "电商部", parentId: null,
    targetKind: "persona", targetId: "persona-a", kpiSlots: [], cadence: null,
    harness: "cursor",
  });
  const out = await runPersonaTurn(spyCtx(), job({ sourceTag: { fleetId: fleet.id, memberId: "m_h" } }), 5_000, new Map(), { startedAt: Date.now() });
  assert.equal(out.ok, false);
  assert.equal(out.code, "harness_not_hosted_here");
  assert.equal(out.detail.declared, "cursor");
});

test("runPersonaTurn: a hosted declaration (dsh) passes the gate — the round proceeds", async () => {
  const ctx = spyCtx();
  const out = await runPersonaTurn(ctx, job({ harness: "dsh" }), 5_000, new Map(), { startedAt: Date.now() });
  assert.equal(out.code, undefined, "the gate did not fire");
  assert.match(String(out.error), /runtime is not ready/); // it walked past the gate to readiness
});

test("runPersonaTurn: an undeclared harness (inherit) passes the gate", async () => {
  const out = await runPersonaTurn(spyCtx(), job(), 5_000, new Map(), { startedAt: Date.now() });
  assert.equal(out.code, undefined, "the gate did not fire");
  assert.match(String(out.error), /runtime is not ready/);
});

test("resolveTaskHarness: the member's declaration is read when the task carries none", () => {
  const db = { getMember: (id) => (id === "m-1" ? { harness: "cursor" } : null) };
  assert.equal(resolveTaskHarness({ sourceTag: { memberId: "m-1" } }, { db }), "cursor");
  assert.equal(resolveTaskHarness({ sourceTag: { memberId: "m-2" } }, { db }), null);
  assert.equal(resolveTaskHarness({ harness: "dsh" }, { db }), "dsh");
});

// 2.3 settlement semantics: the refused turn lands `failed` (never `skipped`),
// classified as its own harness kind, and MUST NOT be swept into cold_start.
// Fed from the REAL gate output — a literal copy here would pass even if the
// gate changed shape.
const { shapeTurnOutcome, classifyErrorKind, ERROR_KINDS } = await import("../server/fleet-events.js");

test("settlement: harness_not_hosted_here records failed, not skipped, not cold_start", async () => {
  const out = await runPersonaTurn(spyCtx(), job({ harness: "cursor" }), 5_000, new Map(), { startedAt: Date.now() });
  assert.equal(out.code, "harness_not_hosted_here"); // guard: the gate really fired
  const shaped = shapeTurnOutcome(out, { hasAttribution: true });
  assert.equal(shaped.status, "failed");
  assert.equal(shaped.errorKind, "harness_unsupported");
  assert.notEqual(shaped.errorKind, "cold_start");
  assert.ok(ERROR_KINDS.includes("harness_unsupported"), "the kind is part of the published vocabulary");
});

// Negative control for the classifier: the cold-start family stays cold-start,
// so the new mapping did not swallow it.
test("classifier: -32004 still classifies as cold_start", () => {
  assert.equal(classifyErrorKind("cold start failed after 4 attempts", { code: -32004 }), "cold_start");
});

// Read face (4.1): declared vs actual. A declaration this host does not run
// yields actualHarness = null (nothing executes) — the UI red-flags it.
test("read face: undeclared inherits the host default", () => {
  assert.deepEqual(harnessReadFace(null), { harness: null, hostedHarness: ["dsh"], actualHarness: "dsh" });
});

test("read face: a hosted declaration runs as declared", () => {
  assert.deepEqual(harnessReadFace("dsh"), { harness: "dsh", hostedHarness: ["dsh"], actualHarness: "dsh" });
});

test("read face: an unhosted declaration has no actual executor", () => {
  const face = harnessReadFace("cursor");
  assert.equal(face.harness, "cursor");
  assert.deepEqual(face.hostedHarness, ["dsh"]);
  assert.equal(face.actualHarness, null); // declared !== actual => red
});

test("runCronJobTurn: an injected persona executor cannot bypass the declaration gate", async () => {
  let executorCalls = 0;
  let recorded = 0;
  const ctx = spyCtx();
  ctx.recordFleetTurnEvent = () => { recorded++; };
  attachCronRunner(ctx, {
    runPersona: async () => { executorCalls++; return { ok: true }; },
  });
  const out = await ctx.runCronJobTurn(
    job({ targetType: "persona", harness: "cursor", sourceTag: { fleetId: "f_1", memberId: "m_1" } }),
    { turnTimeoutMs: 5_000 },
  );
  assert.equal(out.ok, false);
  assert.equal(out.code, "harness_not_hosted_here");
  assert.equal(executorCalls, 0, "the worker executor must not run on an unhosted declaration");
  assert.equal(recorded, 1, "the refusal is recorded as the turn's honest outcome");
});

// ── 3.3 三件套齐备判定：catalog execute ∧ allowlist 映射 ∧ layout 实现 ────────
// The runner heartbeat set is registry.names() (agent-runner/index.js
// harnessProvider). One leg missing ⇒ not reported ⇒ the deploy gate refuses.
// Red→green: each leg is exercised alone against the verdict.

const { createHarnessRegistry, hostabilityVerdict } = await import("../agent-runner/harness/registry.js");

test("3.3 all three legs present ⇒ hosted (codex-acp: catalog execute + allowlist + layout)", () => {
  const reg = createHarnessRegistry({ acpCommands: { "codex-acp": ["codex-acp"] } });
  assert.ok(reg.names().includes("codex-acp"), "all three legs ⇒ in the heartbeat set");
  assert.equal(hostabilityVerdict("codex-acp", { acpCommands: { "codex-acp": ["codex-acp"] } }).hosted, true);
});

test("3.3 catalog execute but NO allowlist command ⇒ not hosted", () => {
  // codex declares a complete execute facet in the catalog; this runner's
  // allowlist carries no command for it, so there is nothing to spawn.
  const verdict = hostabilityVerdict("codex", { acpCommands: {} });
  assert.equal(verdict.hosted, false);
  assert.match(verdict.reason, /allowlist/);
  // And the heartbeat set built with an empty allowlist never names it.
  assert.deepEqual(createHarnessRegistry({ acpCommands: {} }).names().sort(), ["dsh", "flotilla"]);
});

test("3.3 allowlist command but NO layout implementation ⇒ not hosted", () => {
  // An execute facet with no layout is the "materializer cannot place this
  // harness' content" hole; the verdict refuses it by name. (The real catalog
  // forbids such a record — lib/harness-catalog.test.js — so the seam injects
  // the incomplete facet.)
  const verdict = hostabilityVerdict("codex-acp", {
    acpCommands: { "codex-acp": ["codex-acp"] },
    execute: { adapter: "acp", names: ["codex-acp"] },
  });
  assert.equal(verdict.hosted, false);
  assert.match(verdict.reason, /execute\.layout/);
});

test("3.3 allowlist command but NO catalog execute facet ⇒ not hosted", () => {
  // zcode is an install-only catalog harness; an allowlisted command does not
  // invent an execute facet.
  const reg = createHarnessRegistry({ acpCommands: { zcode: ["zcode"] } });
  assert.ok(!reg.names().includes("zcode"));
  assert.deepEqual(reg.names().sort(), ["dsh", "flotilla"]);
  assert.match(hostabilityVerdict("zcode", { acpCommands: { zcode: ["zcode"] } }).reason, /no execute facet/);
});

test("3.3 a name outside the catalog is never hosted, allowlisted or not", () => {
  const verdict = hostabilityVerdict("totally-fake", { acpCommands: { "totally-fake": ["x"] } });
  assert.equal(verdict.hosted, false);
  assert.match(verdict.reason, /not a catalog harness/);
});
