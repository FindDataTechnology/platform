// ── Run workbench host: the acquire/sweep race (fleet-run-workbench §1.4) ───
//
// sweep() with keepDays=0 skips the age check, so a bench that exists on disk
// but is not yet in the host's live set is a directory it deletes on sight.
// acquire() awaits create() (mkdir) before it used to mark live — the window
// between the two is exactly where a concurrent hourly sweep would reap the
// run's brand-new bench. This pins that acquire marks live BEFORE create, so a
// sweep fired in that window leaves the bench alone.
//
//   node --test scripts/test-run-workbench-host.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs/promises";

import { createRunWorkbenchHost } from "../server/run-workbench-host.js";

async function tmp(prefix) {
  return fs.mkdtemp(path.join(os.tmpdir(), `${prefix}-`));
}

test("a sweep fired while acquire is mid-create does NOT reap the new bench", async () => {
  const base = await tmp("wbhost-base"); // plain dir ⇒ directory backend
  const dataRoot = await tmp("wbhost-data");
  const host = createRunWorkbenchHost({ base, dataRoot });

  // Start the acquire and, without awaiting it, fire a sweep. acquire() has
  // already marked the ref live synchronously before its first await (create's
  // mkdir), so the sweep must see it as live and keep it.
  const acquireP = host.acquire({ id: "run-race-1" }, null);
  const sweepP = host.sweep();
  const [wb, swept] = await Promise.all([acquireP, sweepP]);

  assert.ok(swept.removed.every((d) => !d.endsWith(wb.workbenchRef)), "the new bench was not swept");
  // And the bench is actually usable (a file can be written under it).
  await fs.writeFile(path.join(wb.cwd, "out.txt"), "x");
  assert.equal((await fs.readFile(path.join(wb.cwd, "out.txt"), "utf8")), "x");
});

test("a clean bench released with keepDays=0 is gone after release; a sweep confirms", async () => {
  const base = await tmp("wbhost-base");
  const dataRoot = await tmp("wbhost-data");
  const host = createRunWorkbenchHost({ base, dataRoot });
  const wb = await host.acquire({ id: "run-rel-1" }, null);
  const rel = await host.release(wb);
  assert.equal(rel.retained, undefined, "an empty bench has nothing to retain");
  await assert.rejects(() => fs.stat(wb.cwd), "released (keepDays=0) removes the dir now");
});

test("a directory bench with uncollected artifacts is retained with its path, not wiped", async () => {
  const base = await tmp("wbhost-base");
  const dataRoot = await tmp("wbhost-data");
  const host = createRunWorkbenchHost({ base, dataRoot });
  const wb = await host.acquire({ id: "run-rel-2" }, null);
  await fs.writeFile(path.join(wb.cwd, "f.txt"), "y");
  const rel = await host.release(wb);
  assert.equal(rel.retained?.path, wb.cwd, "the retention path is named");
  assert.match(rel.retained?.reason ?? "", /uncollected artifacts/);
  assert.equal(await fs.readFile(path.join(wb.cwd, "f.txt"), "utf8"), "y", "the artifact was not wiped");
});

test("acquire of an invalid ref fails without leaking a live mark", async () => {
  const base = await tmp("wbhost-base");
  const dataRoot = await tmp("wbhost-data");
  const host = createRunWorkbenchHost({ base, dataRoot });
  await assert.rejects(() => host.acquire({ id: "   " }, null), /工作台未建立|non-empty/);
  // A later sweep must not be confused by a dangling live mark.
  const swept = await host.sweep();
  assert.equal(swept.failed.length, 0);
});

// ── reject round: no bare task-id fallback ──────────────────────────────────
test("without a claimRef, two acquires of the same task id get DIFFERENT refs", async () => {
  const base = await tmp("wbhost-base");
  const dataRoot = await tmp("wbhost-data");
  const host = createRunWorkbenchHost({ base, dataRoot });

  const a = await host.acquire({ id: "same-task" }, null);
  const b = await host.acquire({ id: "same-task" }, null);
  assert.notEqual(a.workbenchRef, b.workbenchRef, "a bare task id would collide across rounds");
  assert.notEqual(a.cwd, b.cwd);
  assert.ok(a.workbenchRef.startsWith("same-task"), "still derived from the task for readability");
});

test("a claimRef is used verbatim (the unique address from the ledger)", async () => {
  const base = await tmp("wbhost-base");
  const dataRoot = await tmp("wbhost-data");
  const host = createRunWorkbenchHost({ base, dataRoot });
  const wb = await host.acquire({ id: "task-x" }, { claimRef: "claim-abc" });
  assert.equal(wb.workbenchRef, "claim-abc");
});
