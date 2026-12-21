#!/usr/bin/env node
// ── orphanQueuedOf: adopt queued rows stranded in CLOSED waves (2026-12-15) ────
//
// Measured 94 stranded rows: offerQueuedCards is wave-scoped and a closed wave
// is never visited again, so a needs chain behind such a row can never advance.
// Adoption re-homes the row into the RUNNING wave; status stays queued so the
// needs gate keeps its say. Red/green pair: a queued row from another wave is
// adopted; done/blocked rows and rows already in THIS wave are not.
import assert from "node:assert/strict";
import { test } from "node:test";
import { orphanQueuedOf } from "./tide-run-backlog.mjs";

test("orphanQueuedOf: only queued rows from OTHER waves", () => {
  const rows = [
    { taskId: "a--1.2", status: "queued", waveId: "old-wave" },
    { taskId: "a--1.3", status: "queued", waveId: "current" },
    { taskId: "a--1.4", status: "done", waveId: "old-wave" },
    { taskId: "a--1.5", status: "blocked", waveId: "old-wave" },
    { taskId: "a--1.6", status: "offered", waveId: "old-wave" },
  ];
  assert.deepEqual(orphanQueuedOf({ rows, waveId: "current" }), ["a--1.2"]);
  assert.deepEqual(orphanQueuedOf({ rows: [], waveId: "current" }), []);
  assert.deepEqual(orphanQueuedOf({}), []);
});

// The production caller feeds rows straight from SQL: `task_id` / `wave_id`.
// The camelCase-only version matched nothing there and adoption was a silent
// no-op (log: "收养 4 张关波 queued 卡进本波: , , , ," — 2026-12-21 15:32).
test("orphanQueuedOf: reads snake_case ledger rows", () => {
  const rows = [
    { task_id: "b--1.1", status: "queued", waveId: "old-wave" },
    { task_id: "b--1.2", status: "queued", wave_id: "ancient-wave" },
    { task_id: "", status: "queued", waveId: "old-wave" },
    { task_id: "b--1.3", status: "queued", wave_id: "current" },
  ];
  assert.deepEqual(orphanQueuedOf({ rows, waveId: "current" }), ["b--1.1", "b--1.2"]);
});
