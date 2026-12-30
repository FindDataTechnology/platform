// Source-label tests for the Goal Loop ledger resolution.
//
// Why this exists: `facet goal list` silently returned zero goals on this
// machine because ~/.facet/core-env.json injects FACET_PG_URI pointing at a
// retired tunnel (127.0.0.1:15432), while the pump writes the shared 5432
// `facet` database. The CLI now reports where its ledger came from, so the
// precedence chain itself is a contract worth pinning down.
import test from "node:test";
import assert from "node:assert/strict";
import {
  describeGoalLedger,
  resolveGoalLoopPgLedger,
  resolveGoalLoopPgUrl,
} from "../lib/goal-loop-store.js";

const FACET_URI = "postgresql://facet:facetpw@10.0.0.1:15432/facet";
const TIDE_URI = "postgresql://tide:tidepw@10.0.0.1:5432/tide";

test("ledger source is labelled for each precedence step", () => {
  assert.equal(resolveGoalLoopPgLedger({ url: "postgresql://x@h/db", env: {} }).source, "option:--url");
  assert.equal(
    resolveGoalLoopPgLedger({ env: { FACET_GOAL_DATABASE_URL: "postgresql://a@h/facet" } }).source,
    "env:FACET_GOAL_DATABASE_URL",
  );
  assert.equal(
    resolveGoalLoopPgLedger({ env: { FACET_GOAL_PG_URL: "postgresql://a@h/facet" } }).source,
    "env:FACET_GOAL_PG_URL",
  );
  assert.equal(resolveGoalLoopPgLedger({ env: { FACET_PG_URI: FACET_URI } }).source, "env:FACET_PG_URI");
  assert.equal(resolveGoalLoopPgLedger({ env: { FACET_PG_URL: FACET_URI } }).source, "env:FACET_PG_URL");
  assert.equal(
    resolveGoalLoopPgLedger({ env: { FACET_PG_URI: FACET_URI, TIDE_PG_URI: TIDE_URI } }).source,
    "env:FACET_PG_URI",
  );
});

test("source tracking does not change the resolved URL", () => {
  for (const env of [
    { FACET_PG_URI: FACET_URI },
    { FACET_PG_URI: FACET_URI, TIDE_PG_URI: TIDE_URI },
    { FACET_PG_URI: FACET_URI, FACET_GOAL_PG_DATABASE: "facet_goal" },
  ]) {
    assert.equal(resolveGoalLoopPgLedger({ env }).url, resolveGoalLoopPgUrl({ env }));
  }
});

test("describeGoalLedger never leaks credentials", () => {
  assert.deepEqual(describeGoalLedger("postgresql://facet:secret@127.0.0.1:15432/facet"), {
    host: "127.0.0.1",
    port: 15432,
    database: "facet",
  });
  assert.equal(describeGoalLedger("not-a-url"), null);
  assert.deepEqual(describeGoalLedger("postgresql://127.0.0.1/facet"), {
    host: "127.0.0.1",
    port: 5432,
    database: "facet",
  });
  assert.equal(describeGoalLedger(null), null);
});

test("ledger split is detectable by comparing the two sources", () => {
  const processLedger = resolveGoalLoopPgLedger({ env: { FACET_PG_URI: FACET_URI } });
  const sharedLedger = resolveGoalLoopPgLedger({ env: { FACET_PG_URI: "", TIDE_PG_URI: TIDE_URI } });
  const a = describeGoalLedger(processLedger.url);
  const b = describeGoalLedger(sharedLedger.url);
  assert.notDeepEqual(a, b);
  assert.equal(b.database, "facet");
  assert.equal(b.port, 5432);
});
