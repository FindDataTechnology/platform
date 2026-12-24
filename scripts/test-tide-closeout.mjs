import test from "node:test";
import assert from "node:assert/strict";
import { closeoutActionFor, mergeCardCloseoutAction } from "./tide-closeout.mjs";

test("closeoutActionFor: landed sha must be proven ancestor of main", () => {
  assert.deepEqual(
    closeoutActionFor({ phase: "landed", landedSha: "abc", activeOnMain: true, archivedOnMain: false, ancestorOfMain: true }),
    { ok: true, action: "archive", reason: "landed-on-main" },
  );
  assert.deepEqual(
    closeoutActionFor({ phase: "landed", landedSha: "abc", activeOnMain: true, archivedOnMain: false, ancestorOfMain: false }),
    { ok: false, action: "blocked", reason: "landed-sha-not-on-main" },
  );
  assert.deepEqual(
    closeoutActionFor({ phase: "landed", landedSha: null, activeOnMain: true, archivedOnMain: false, ancestorOfMain: false }),
    { ok: false, action: "blocked", reason: "missing-landed-sha" },
  );
});

test("closeoutActionFor: already archived on main only writes phase; archived phase skips", () => {
  assert.deepEqual(
    closeoutActionFor({ phase: "landed", landedSha: "abc", activeOnMain: false, archivedOnMain: true, ancestorOfMain: true }),
    { ok: true, action: "mark-archived", reason: "already-archived-on-main" },
  );
  assert.deepEqual(
    closeoutActionFor({ phase: "archived", landedSha: "abc", activeOnMain: false, archivedOnMain: true, ancestorOfMain: true }),
    { ok: true, action: "skip", reason: "already-archived-phase" },
  );
  assert.deepEqual(
    closeoutActionFor({ phase: "landed", landedSha: "abc", activeOnMain: false, archivedOnMain: false, ancestorOfMain: true }),
    { ok: false, action: "blocked", reason: "change-dir-not-on-main" },
  );
});

test("mergeCardCloseoutAction: closes idle cards, never live or terminal", () => {
  assert.equal(mergeCardCloseoutAction("queued").close, true);
  assert.equal(mergeCardCloseoutAction("blocked").close, true);
  assert.equal(mergeCardCloseoutAction("done").close, false);
  assert.equal(mergeCardCloseoutAction("running").close, false);
  assert.equal(mergeCardCloseoutAction("leased").close, false);
  assert.equal(mergeCardCloseoutAction("cancelled").close, false);
});
