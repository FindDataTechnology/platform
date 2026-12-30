// Pure-rule tests for the phone's read-only control plane.
//
// The two failures these tests exist to prevent are both silent on a phone:
//   1. a goal with no `stats` block rendered as "0/12" — the screen says
//      "nothing is running" when the truth is "we do not know";
//   2. 503 ("this instance has no ledger DB") collapsed into an empty list.
// Both look fine in a screenshot and both are wrong, so they are pinned here.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = readFileSync(path.join(ROOT, "packages/core/src/mobile-control-plane.ts"), "utf8");

async function loadModule() {
  // Same approach as test/mobile-projects.test.mjs: Node erases the TS itself,
  // only the extensionless `./api/http` import is stubbed. The stub reads a
  // per-test responder so the fetch mapping (404/503/200) can be exercised.
  const body = SRC.replace(
    /^import \{ http \} from "\.\/api\/http";$/m,
    'const http = async (url) => globalThis.__cpHttp(url);',
  );
  assert.ok(!body.includes("./api/http"), "the http import must be stubbed out");
  const dir = mkdtempSync(path.join(tmpdir(), "mobile-control-plane-"));
  const file = path.join(dir, "mobile-control-plane.mts");
  writeFileSync(file, body);
  return import(pathToFileURL(file).href);
}

const m = await loadModule();

function respondWith(status, payload) {
  globalThis.__cpHttp = async () => ({ ok: status >= 200 && status < 300, status, async json() { return payload; } });
}

test("normalizeGoalSummaries: goals with an open round come first, then newest", () => {
  const rows = m.normalizeGoalSummaries({
    goals: [
      { goalId: "idle-old", status: "completed", updatedAt: "2026-01-01T00:00:00Z" },
      { goalId: "idle-new", status: "completed", updatedAt: "2026-06-01T00:00:00Z" },
      {
        goalId: "running",
        status: "open",
        updatedAt: "2026-02-01T00:00:00Z",
        openRound: { roundNumber: 5, status: "open" },
      },
      { goalId: "paused", status: "paused", updatedAt: "2026-03-01T00:00:00Z", pauseReason: "额度用尽" },
    ],
  });
  assert.deepEqual(rows.map((g) => g.id), ["running", "paused", "idle-new", "idle-old"]);
  assert.equal(rows[0].openRound.number, 5);
  assert.equal(rows[1].pauseReason, "额度用尽");
});

test("normalizeGoalSummaries: a missing stats block is null, never 0/0", () => {
  const [withStats, without] = m.normalizeGoalSummaries([
    { goalId: "a", stats: { totalRounds: 4, maxRounds: 12, verifiedRounds: 4, openRounds: 0, roundsRemaining: 8 } },
    { goalId: "b" },
  ]);
  assert.equal(withStats.rounds.total, 4);
  assert.equal(m.goalRoundsLabel(withStats), "4/12");
  assert.equal(without.rounds, null, "no stats ⇒ unknown, not zero");
  assert.equal(m.goalRoundsLabel(without), "", "the phone must show nothing rather than 0/0");
});

test("normalizeGoalSummaries: drops rows with no id, falls back title to id", () => {
  const rows = m.normalizeGoalSummaries([{ title: "no id" }, { goalId: "" }, { goalId: "x" }]);
  assert.deepEqual(rows.map((g) => g.id), ["x"]);
  assert.equal(rows[0].title, "x");
});

test("normalizeGoalSummaries: accepts a bare array and snake_case", () => {
  const rows = m.normalizeGoalSummaries([{ goal_id: "s", space: "mobile", updated_at: "2026-02-02T00:00:00Z" }]);
  assert.equal(rows[0].id, "s");
  assert.equal(rows[0].updatedAt, "2026-02-02T00:00:00Z");
});

test("normalizeAbilities: drops id-less rows, alphabetical by id, flags deprecated", () => {
  const rows = m.normalizeAbilities({
    schema: "ability-catalog/2",
    abilities: [
      { id: "zeta", name: "Zeta", stableVersion: "2.0.0", latestVersion: "2.1.0" },
      { id: "alpha" },
      { name: "no id" },
      { id: "beta", deprecated: true },
    ],
  });
  assert.deepEqual(rows.map((a) => a.id), ["alpha", "beta", "zeta"]);
  assert.equal(rows[0].name, "alpha", "name falls back to id");
  assert.equal(rows[1].deprecated, true);
  assert.equal(m.abilityVersionLabel(rows[2]), "2.0.0", "stable channel wins over latest");
  assert.equal(m.abilityVersionLabel(rows[0]), "", "no version ⇒ empty, not 'undefined'");
});

test("groupAbilitiesByDomain: sorted domains, absent domain last", () => {
  const groups = m.groupAbilitiesByDomain([
    { id: "a", name: "a", domain: null },
    { id: "b", name: "b", domain: "legal" },
    { id: "c", name: "c", domain: "finance" },
  ]);
  assert.deepEqual(groups.map((g) => g.domain), ["finance", "legal", null]);
});

test("fetch mapping: 503 is unavailable, 404 is absent — neither is an empty list", async () => {
  respondWith(503, { ok: false, error: "GOAL_LOOP_PG_REQUIRED" });
  await assert.rejects(m.fetchGoalSummaries(), (err) => m.isControlPlaneUnavailable(err));
  respondWith(404, { err: "not found" });
  await assert.rejects(m.fetchAbilities(), (err) => m.isControlPlaneAbsent(err));
  assert.equal(m.isControlPlaneAbsent(new m.ControlPlaneUnavailableError("/x")), false);
  assert.equal(m.isControlPlaneUnavailable(new m.ControlPlaneAbsentError("/x")), false);
});

test("fetch mapping: 200 flows through the normalizer, and ?space= is forwarded", async () => {
  let seen = null;
  globalThis.__cpHttp = async (url) => {
    seen = url;
    return { ok: true, status: 200, async json() { return { ok: true, goals: [{ goalId: "mobile-clients-v1", space: "mobile" }] }; } };
  };
  const goals = await m.fetchGoalSummaries({ space: "mobile" });
  assert.equal(goals[0].id, "mobile-clients-v1");
  assert.equal(seen, "/api/goal/loops?space=mobile");
});
