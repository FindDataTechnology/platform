// Acceptance check for review must-fix #2 (round 4, facet-work-runtime):
// a CANCELLED task (state=abandoned, nextAt=null) must not be revived by the
// host's normal edit face (`update()` / `FacetWorkCell.updateRecord`). Before
// the fix update() re-computed nextAt for any row, so a prompt-only edit
// re-armed the cadence and the next tick fired a cancelled task.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = new URL("../../../../", import.meta.url);
const { createWorkStore } = await import(new URL("packages/facet-kernel/src/work-store.js", root));
const { createWorkEngine } = await import(new URL("packages/facet-kernel/src/work.js", root));
const { FacetWorkCell } = await import(new URL("server/facet-work-cell.js", root));

const T0 = Date.parse("2026-12-23T00:00:00.000Z");
const MIN = 60_000;
const TTL = 30_000;
const baseCard = {
  schema: "run-card/1",
  id: "d",
  input: { prompt: "say ok" },
  requires: { kinds: ["harness"], capabilities: [] },
  acceptance: [{ id: "ran", kind: "command-succeeds" }],
  budget: {},
  deadline: { seconds_max: 60 },
  allowed_harnesses: [],
  cadence: { every: { number: 1, unit: "minute" }, anchor: new Date(T0).toISOString() },
};
const deferredExecutor = {
  name: "deferred-harness",
  kind: "harness",
  capabilities: [],
  async execute() { return { deferred: true, output: "" }; },
};

// (A) kernel face: cancel → update({prompt}) must not re-arm nextAt, next tick must not fire.
const store = createWorkStore({ backend: "memory" });
const engine = createWorkEngine({ store, holder: "U", executors: [deferredExecutor], tickTtlMs: TTL, taskTtlMs: TTL });
engine.declare(baseCard, { now: T0 });
engine.cancel("d", { now: T0 + 5000 });
const beforeEdit = store.getTask("d");
assert.equal(beforeEdit.state, "abandoned", "cancel puts the task in abandoned");
assert.equal(beforeEdit.nextAt ?? null, null, "cancel clears nextAt");
let updateError = null;
try {
  engine.update("d", { ...baseCard, input: { prompt: "edited prompt" } }, { now: T0 + 6000 });
} catch (err) {
  updateError = String(err?.message ?? err);
}
const afterEdit = store.getTask("d");
const tick = await engine.tick(T0 + 2 * MIN + 1000);
const fired = (tick.triggers ?? []).filter((t) => t.taskId === "d");
const ledger = store.listRecords("ledger", { taskId: "d" });
console.log(JSON.stringify({ kernel: { updateError, afterNextAt: afterEdit.nextAt ?? null, afterState: afterEdit.state, fired: fired.length, ledger: ledger.length } }));
assert.equal(afterEdit.nextAt ?? null, null, `update() must not re-arm a cancelled (abandoned) row (nextAt=${JSON.stringify(afterEdit.nextAt)})`);
assert.equal(fired.length, 0, "cancelled-then-edited task must not fire on a later tick");
assert.equal(ledger.length, 0, "cancelled-then-edited task must not produce a ledger row");

// (B) cell face (the real host edit path): cancel → updateRecord(prompt) → tickOnce must not fire.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facet-acc-"));
const cell = await new FacetWorkCell({ root: tmp, holder: "acc" }).init();
cell.setRunner(async () => ({ ok: true, output: "x" }));
cell.declareRecord({
  id: "job_c",
  trigger: "schedule",
  type: "recurring",
  prompt: "orig prompt",
  cron: "* * * * *",
  tz: "Asia/Shanghai",
  preset: "ops",
  createdAt: new Date(T0).toISOString(),
}, { now: T0 });
cell.engine.cancel("job_c", { now: T0 + 1000 });
let editError = null;
try {
  cell.updateRecord("job_c", { prompt: "edited prompt" }, { now: T0 + 65_000 });
} catch (err) {
  editError = String(err?.message ?? err);
}
const rowAfterEdit = cell.engine.get("job_c");
const tickC = await cell.tickOnce(T0 + 130_000);
const firedC = (tickC.triggers ?? []).filter((t) => t.taskId === "job_c");
console.log(JSON.stringify({ cell: { editError, nextAt: rowAfterEdit?.nextAt ?? null, state: rowAfterEdit?.state, fired: firedC.length } }));
assert.equal(rowAfterEdit?.nextAt ?? null, null, `updateRecord() must not re-arm a cancelled row (nextAt=${JSON.stringify(rowAfterEdit?.nextAt)})`);
assert.equal(firedC.length, 0, "cell edit after cancel must not revive the cadence");
cell.close();
console.log("abandoned-update-negative acceptance: ok");