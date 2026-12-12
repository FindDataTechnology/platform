#!/usr/bin/env node
// ── Flow attribution passthrough on task records (add-task-flow, tasks 1.1/1.2)
//
// The engine knows nothing about flows. This file pins the ONLY thing it must
// do with the field: persist it verbatim, re-emit it verbatim, restore it
// across a reload, and never let it influence scheduling.
//
// The three assertions that matter, and why each is a distinct failure shape:
//   1. round-trip — a field the engine silently drops looks exactly like a
//      field nobody wrote; only a disk read after reload separates them.
//   2. unknown sub-fields survive — the flow layer owns the shape, so an
//      engine that "tidies" unknown keys is a second, drifting schema.
//   3. scheduling is blind to it — two identical tasks differing only in
//      `flow` must dequeue in arrival order, not in flow order.
//
//   node --test scripts/test-task-flow-passthrough.mjs

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

// Env BEFORE the engine import: TASK_STORAGE_DIR is frozen at module load, and
// a late env silently points the engine at the repository's live cron store
// (found 2026-11-13 in the a2a tests — the reload case was reading 115 real
// tasks instead of the fixture).
const tmpRoot = mkdtempSync(path.join(tmpdir(), "task-flow-"));
process.env.CRON_STORAGE_PATH = tmpRoot;
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.PLATFORM_DATA_DIR = path.join(tmpRoot, "data");

const engine = await import("../task-engine.js");
// 6.1: task records live in the work route — a boot without a cell loads
// nothing ("Loaded 0 task(s): no work route attached") and a fresh install
// never grows a jobs.json. The fixture boots the REAL cell (same seam
// cron.initCron uses), one root per installation; a "reload" is a second cell
// over the SAME root.
const { FacetWorkCell } = await import("../server/facet-work-cell.js");

const cells = [];
test.after(() => {
  for (const cell of cells) {
    try { cell.close(); } catch { /* already closed */ }
  }
  rmSync(tmpRoot, { recursive: true, force: true });
});

let fixtureSeq = 0;
const freshRoot = () => path.join(tmpRoot, `facet-${++fixtureSeq}`);
// 6.1: `jobs.json` is a compatibility mirror, written only when it ALREADY
// exists (FacetWorkCell.flushLegacyMirror gates on `legacyFilePresent`).
// Production still hands the path in on every boot (cron.js::workRoutePaths) so
// the cell can answer "does this installation carry a legacy file?". A fixture
// that omits `jobsFile` never exercises that gate — and the snapshot-28 shard-3
// red was born exactly there: the test asserted a legacy file a fresh install
// no longer grows. Boot with the path production resolves, and pin that it
// stays absent (a mirror write behind a fresh install's back is the regression).
const legacyJobsPath = path.join(tmpRoot, "jobs.json");
// A fake turn that settles before the host's write chain drains hands its
// verdict to a kernel that was never told the task exists ("no work task") — a
// race no real turn (seconds long) ever loses. Waiting for the persisted round
// start keeps the fixture's settlement honest instead of swallowing the warning.
const settleAfterPersist = async () => {
  await engine.whenTasksPersisted();
  return { ok: true };
};
async function boot({ root = freshRoot(), runTurn = settleAfterPersist } = {}) {
  // A boot swaps the module-level work route. A turn still settling from the
  // previous fixture would then hand its verdict to the NEW cell ("no work
  // task") — a fixture artifact, not a product finding. Drain first.
  if (engine.isInitialized()) await engine.idle();
  const cell = await new FacetWorkCell({ root, holder: `flow-passthrough-${++fixtureSeq}`, jobsFile: legacyJobsPath }).init();
  cells.push(cell);
  await engine.initTaskEngine({ broadcast: () => {}, isBusy: () => false, runTurn, facetWorkCell: cell });
  return root;
}

// The disk claim reads the cell's OWN store, not a legacy jobs.json: `flow` and
// `card` belong to the host binding (BINDING_FIELDS in facet-work-cell.js — the
// kernel card carries neither), and bindings.json is where the host persists
// them. A mirror-only assertion would pass through a file a fresh install never
// has and that pre-6.1 readers alone need.
const bindingsOnDisk = (root) => JSON.parse(readFileSync(path.join(root, "bindings.json"), "utf8"));

test("flow rides the record: passthrough, disk, reload, wire", async () => {
  const root = await boot();
  const flow = { flowId: "content", stationId: "gate", sortKey: "a0", verdict: null };
  const created = engine.createManualTask({ prompt: "flow-carrying", persona: "p1", flow });

  await engine.whenTasksPersisted();

  // Disk is the claim: "persisted" is about the FILE, not the live map.
  const onDisk = bindingsOnDisk(root);
  const row = onDisk.rows?.[created.id];
  assert.ok(row, "the task reached the work-route bindings file");
  assert.deepEqual(row.flow, flow, "flow is persisted verbatim");

  // Wire: the client shape must carry it, or no read surface can see a card.
  const wire = engine.listTasks().find((t) => t.prompt === "flow-carrying");
  assert.deepEqual(wire.flow, flow, "flow is emitted on the client shape");

  // Reload: a field that survives in memory but not across a restart is a
  // field that disappears on every deploy. A second cell over the same root is
  // the process-shaped restart 6.1 defines (there is no host file to re-read).
  await boot({ root });
  const reloaded = engine.listTasks().find((t) => t.prompt === "flow-carrying");
  assert.ok(reloaded, "task survives the reload");
  assert.deepEqual(reloaded.flow, flow, "flow survives the reload verbatim");

  // The residue guard: both boots above were handed the same legacy path
  // production resolves (a path that does not exist). Neither may create it —
  // bindings.json is the host write face, and an install that sprouts a
  // jobs.json behind its own back re-opens the pre-6.1 read path this fixture
  // was migrated off (snapshot 28, shard 3).
  assert.equal(existsSync(legacyJobsPath), false, "a fresh install grows no legacy jobs.json");
});

test("unknown sub-fields are not tidied away by the engine", async () => {
  const root = await boot();
  // The flow layer may add keys the engine has never heard of. An engine that
  // normalizes them away is a second schema definition in disguise.
  const flow = { flowId: "x", futureKey: { deep: [1, 2] }, anotherOne: "keep me" };
  const created = engine.createManualTask({ prompt: "unknown-keys", persona: "p1", flow });
  await engine.whenTasksPersisted();
  assert.deepEqual(bindingsOnDisk(root).rows?.[created.id]?.flow, flow, "unknown sub-fields land on disk verbatim");

  await boot({ root });
  const t = engine.listTasks().find((r) => r.prompt === "unknown-keys");
  assert.ok(t, "task survives the reload");
  assert.deepEqual(t.flow, flow, "unknown sub-fields survive verbatim");
});

test("absent flow equals no flow attribution, and changes nothing", async () => {
  await boot();
  engine.createManualTask({ prompt: "no-flow", persona: "p1" });
  const t = engine.listTasks().find((r) => r.prompt === "no-flow");
  assert.equal(t.flow, null, "absent flow reads as null, never undefined-shaped noise");
});

test("scheduling is blind to flow", async () => {
  const order = [];
  await boot({
    runTurn: async (t) => {
      order.push(t.prompt);
      return { ok: true };
    },
  });

  // Same target, same trigger, differing only in flow — and a flow value that
  // sorts FIRST alphabetically. If the engine ever consulted it, this order
  // would invert.
  engine.createManualTask({ prompt: "first", persona: "p1", flow: { flowId: "zzz" } });
  engine.createManualTask({ prompt: "second", persona: "p1", flow: { flowId: "aaa" } });

  // Bounded wait on the OBSERVED effect, not a guessed sleep: this repo has
  // been burned twice by sleeps that were really races (see the a2a suite's
  // note). Polling for the two calls is the same wait without the guess.
  for (let i = 0; i < 100 && order.length < 2; i += 1) {
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.deepEqual(order, ["first", "second"], "dequeue order follows arrival, not flow");
});

// ── `card` passthrough (improve-flow-board-and-projects 2.1) ────────────────
//
// Same discipline as `flow`, one level down: the attributes belong to the CARD,
// not to the flow layer, so they ride their own block. The engine stores what
// it is given, re-emits it verbatim, and never reads it — a card with no block
// is the normal case, not an error.
test("card block rides the record and survives a reload", async () => {
  const root = await boot();
  const card = { priority: "high", labels: ["urgent", "q4"], dueAt: "2026-12-20", assignee: "aloadtree@gmail.com" };
  const t = engine.createManualTask({ prompt: "card-carrying", persona: "p1", card });
  await engine.whenTasksPersisted();

  assert.deepEqual(engine.getTask(t.id).card, card, "read back through the projection");

  const row = bindingsOnDisk(root).rows?.[t.id];
  assert.ok(row, "the task reached the work-route bindings file");
  assert.deepEqual(row.card, card, "persisted verbatim, unknown fields included");

  // The title's claim: the block comes back after a restart, not just after a
  // save. A second cell over the same root is the restart shape post-6.1.
  await boot({ root });
  assert.deepEqual(engine.getTask(t.id).card, card, "card survives the reload verbatim");
});

test("a card with no attribute block is legal and stays null", async () => {
  await boot();
  const t = engine.createManualTask({ prompt: "no-attrs", persona: "p1" });
  await engine.whenTasksPersisted();
  assert.equal(engine.getTask(t.id).card ?? null, null, "absent means absent — not an empty object");
});
