// facet-settings-surface 4.2: the prefs pane's save body must not drop limits
// the pane does not display.
//
// `POST /api/harness-prefs` merges `{ ...cfg, ...value }` and
// `validateHarnessPrefs` replaces `limits` wholesale — so a body rebuilt from
// only `total` + `perHarness` (the two inputs on screen) silently deleted
// `perHarnessPerHour` / `perPack`, both of which `harnessLimitFor` reads. This
// pins the carry-through and that the displayed fields stay authoritative.
//
// Run: node --test facet/web/src/lib/harnessPrefs.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";

const { buildPrefsBody, parseKvLines } = await import("./harnessPrefs.ts");

const LOADED = {
  total: 11,
  perHarness: { doubao: 7 },
  perHarnessPerHour: { doubao: 30 },
  perPack: { tide: 2 },
};

const draftOf = () => ({
  priority: "doubao, claude",
  models: "doubao: deepseek-v4.1-flash",
  limitsPer: "doubao: 7",
  total: "11",
  subagents: "prefer",
});

test("limits the pane does not display survive a save", () => {
  const body = buildPrefsBody(LOADED, draftOf());
  assert.deepEqual(body.limits, LOADED);
  assert.deepEqual(body.priority, ["doubao", "claude"]);
  assert.deepEqual(body.models, { doubao: "deepseek-v4.1-flash" });
});

test("emptying the total field removes that bound but keeps hidden keys", () => {
  const body = buildPrefsBody(LOADED, { ...draftOf(), total: "  " });
  assert.equal("total" in body.limits, false);
  assert.deepEqual(body.limits.perHarnessPerHour, { doubao: 30 });
  assert.deepEqual(body.limits.perPack, { tide: 2 });
});

test("the perHarness textarea is authoritative (removing a line drops it)", () => {
  const body = buildPrefsBody(LOADED, { ...draftOf(), limitsPer: "claude: 5" });
  assert.deepEqual(body.limits.perHarness, { claude: 5 });
  assert.deepEqual(body.limits.perHarnessPerHour, { doubao: 30 });
});

test("no loaded limits: only what the user typed is sent", () => {
  const body = buildPrefsBody(undefined, { ...draftOf(), total: "", limitsPer: "" });
  assert.deepEqual(body.limits, {});
});

test("a malformed line is refused in place, not silently dropped", () => {
  assert.throws(() => parseKvLines("badline", "models"), /models: "badline"/);
  assert.throws(() => buildPrefsBody(LOADED, { ...draftOf(), models: "badline" }), /models: "badline"/);
});
