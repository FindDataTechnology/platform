// Pure resolution tests for Goal Loop / Work Narrative PostgreSQL target.
import test from "node:test";
import assert from "node:assert/strict";
import { resolveGoalLoopPgUrl } from "../lib/goal-loop-store.js";

const FACET_URI = "postgresql://facet:facetpw@10.0.0.1:5432/facet";
const TIDE_URI = "postgresql://tide:tidepw@10.0.0.1:5432/tide";

const parts = (raw) => {
  const u = new URL(raw);
  return { user: u.username, password: u.password, host: u.host, database: u.pathname.slice(1) };
};

test("resolveGoalLoopPgUrl prefers FACET_PG_URI over TIDE_PG_URI", () => {
  const got = parts(resolveGoalLoopPgUrl({
    env: { FACET_PG_URI: FACET_URI, TIDE_PG_URI: TIDE_URI },
  }));
  assert.deepEqual(got, { user: "facet", password: "facetpw", host: "10.0.0.1:5432", database: "facet" });
});

test("resolveGoalLoopPgUrl falls back to TIDE_PG_URI and keeps its role while switching db to facet", () => {
  const got = parts(resolveGoalLoopPgUrl({
    env: { TIDE_PG_URI: TIDE_URI },
  }));
  assert.deepEqual(got, { user: "tide", password: "tidepw", host: "10.0.0.1:5432", database: "facet" });
});

test("resolveGoalLoopPgUrl uses FACET_PG_URI credentials for FACET_GOAL_PG_DATABASE override", () => {
  const got = parts(resolveGoalLoopPgUrl({
    env: { FACET_PG_URI: FACET_URI, TIDE_PG_URI: TIDE_URI, FACET_GOAL_PG_DATABASE: "facet_goal" },
  }));
  assert.deepEqual(got, { user: "facet", password: "facetpw", host: "10.0.0.1:5432", database: "facet_goal" });
});

test("resolveGoalLoopPgUrl explicit FACET_GOAL_DATABASE_URL wins over everything", () => {
  const explicit = "postgresql://goal:goalpw@10.0.0.2:5432/goal_db";
  assert.equal(
    resolveGoalLoopPgUrl({
      env: {
        FACET_PG_URI: FACET_URI,
        TIDE_PG_URI: TIDE_URI,
        FACET_GOAL_DATABASE_URL: explicit,
      },
    }),
    explicit,
  );
});

test("resolveGoalLoopPgUrl returns null when no PG configuration exists", () => {
  assert.equal(resolveGoalLoopPgUrl({ env: {} }), null);
});