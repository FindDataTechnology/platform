import test from "node:test";
import assert from "node:assert/strict";

import { collabMetricsMain, COLLAB_METRICS_USAGE } from "./collab-metrics-commands.mjs";

async function run(argv, { store = undefined, env = {} } = {}) {
  const out = [];
  const errs = [];
  const code = await collabMetricsMain(argv, {
    log: (line) => out.push(String(line)),
    error: (line) => errs.push(String(line)),
    env,
    ...(store ? { store } : {}),
  });
  const parse = (line) => {
    try {
      return JSON.parse(line);
    } catch {
      return null;
    }
  };
  return { code, out, errs, json: parse(out.at(-1)), errJson: parse(errs.at(-1)) };
}

test("collab-metrics CLI: usage, help and argument parse failures", async () => {
  const noArgs = await run([]);
  assert.equal(noArgs.code, 2);
  assert.equal(noArgs.out[0], COLLAB_METRICS_USAGE);

  const help = await run(["--help"]);
  assert.equal(help.code, 0);
  assert.equal(help.out[0], COLLAB_METRICS_USAGE);

  const missingValue = await run(["catalog", "--url"]);
  assert.equal(missingValue.code, 2);
  assert.equal(missingValue.errJson.ok, false);
  assert.equal(missingValue.errJson.error.code, "COLLAB_METRICS_INVALID");

  const unknown = await run(["nope"], { store: {} });
  assert.equal(unknown.code, 2);
  assert.equal(unknown.errJson.ok, false);
  assert.equal(unknown.errJson.error.code, "COLLAB_METRICS_INVALID");
  assert.match(unknown.errJson.error.message, /未知子命令：nope/);
});

test("collab-metrics CLI: catalog works offline from repo YAML", async () => {
  const result = await run(["catalog"], { env: {} });
  assert.equal(result.code, 0, JSON.stringify(result.errs));
  assert.equal(result.json.ok, true);
  assert.ok(result.json.metricCount > 0);
  assert.ok(result.json.catalog.metrics.length > 0);
  assert.ok(result.json.catalog.requiredDimensions.length >= 0);
  assert.equal(result.json.catalog.schema, result.json.catalog.schema);
});

test("collab-metrics CLI: cohorts and show validate args and map store results", async () => {
  let received = null;
  const store = {
    listCohorts: async (args) => {
      received = args;
      return [{ cohort_key: "coh:1", tenantId: "t1" }];
    },
    loadSnapshotByCohort: async (key) => (key === "coh:1" ? { cohortKey: key, dimensions: { tenantId: "t1" }, metrics: [] } : null),
  };

  const cohorts = await run(["cohorts", "--tenant", "t1", "--limit", "5"], { store });
  assert.equal(cohorts.code, 0);
  assert.equal(cohorts.json.count, 1);
  assert.equal(cohorts.json.tenantId, "t1");
  assert.deepEqual(received, { tenantId: "t1", windowSizeMs: null, limit: 5 });

  const badLimit = await run(["cohorts", "--limit", "0"], { store });
  assert.equal(badLimit.code, 1);
  assert.equal(badLimit.errJson.error.code, "COLLAB_METRICS_INVALID");

  const show = await run(["show", "--cohort", "coh:1"], { store });
  assert.equal(show.code, 0);
  assert.equal(show.json.ok, true);
  assert.equal(show.json.cohortKey, "coh:1");
  assert.ok("definitionVersion" in show.json);

  const missingArg = await run(["show"], { store: {} });
  assert.equal(missingArg.code, 1);
  assert.equal(missingArg.errJson.error.code, "COLLAB_METRICS_INVALID");

  const missing = await run(["show", "--cohort", "coh:missing"], { store });
  assert.equal(missing.code, 1);
  assert.equal(missing.errJson.error.code, "COLLAB_METRICS_COHORT_NOT_FOUND");
});

test("collab-metrics CLI: token-record validates inputs and persists through store", async () => {
  let recorded = null;
  const store = {
    recordTokenLedger: async (entry) => {
      recorded = entry;
      return { entryId: "entry-1", created: true, idempotent: false };
    },
  };

  const noChange = await run(["token-record", "--tokens", "10"], { store });
  assert.equal(noChange.code, 1);
  assert.equal(noChange.errJson.error.code, "COLLAB_METRICS_INVALID");

  const noTokens = await run(["token-record", "--change-id", "c1"], { store });
  assert.equal(noTokens.code, 1);
  assert.equal(noTokens.errJson.error.code, "COLLAB_METRICS_INVALID");

  const negative = await run(["token-record", "--change-id", "c1", "--tokens", "-1"], { store });
  assert.equal(negative.code, 1);
  assert.equal(negative.errJson.error.code, "COLLAB_METRICS_INVALID");

  const badTime = await run(["token-record", "--change-id", "c1", "--tokens", "10", "--recorded-at", "not-a-time"], { store });
  assert.equal(badTime.code, 1);
  assert.equal(badTime.errJson.error.code, "COLLAB_METRICS_INVALID");

  const ok = await run(
    [
      "token-record",
      "--tenant",
      "acme",
      "--change-id",
      "c1",
      "--tokens",
      "120",
      "--input-tokens",
      "100",
      "--output-tokens",
      "20",
      "--model",
      "m1",
      "--harness",
      "doubao",
      "--source",
      "tide",
      "--evidence-ref",
      "ev-1",
      "--actor",
      "tester",
      "--recorded-at",
      "2026-12-29T01:00:00Z",
    ],
    { store },
  );
  assert.equal(ok.code, 0, JSON.stringify(ok.errs));
  assert.equal(ok.json.persisted.entryId, "entry-1");
  assert.equal(ok.json.persisted.created, true);
  assert.equal(recorded.tenantId, "acme");
  assert.equal(recorded.tokens, 120);
  assert.equal(recorded.inputTokens, 100);
  assert.equal(recorded.outputTokens, 20);
  assert.equal(recorded.recordedAt, Date.parse("2026-12-29T01:00:00Z"));
});

test("collab-metrics CLI: compare rejects invalid modes, missing or cross-tenant cohorts", async () => {
  const store = {
    loadSnapshotByCohort: async (key) => {
      if (key === "coh:left") return { cohortKey: key, dimensions: { tenantId: "acme" } };
      if (key === "coh:right") return { cohortKey: key, dimensions: { tenantId: "acme" } };
      if (key === "coh:other") return { cohortKey: key, dimensions: { tenantId: "other" } };
      return null;
    },
  };

  const badMode = await run(["compare", "--mode", "week", "--left", "coh:left", "--right", "coh:right"], { store });
  assert.equal(badMode.code, 1);
  assert.equal(badMode.errJson.error.code, "COLLAB_METRICS_INVALID");

  const missingLeft = await run(["compare", "--mode", "generation"], { store });
  assert.equal(missingLeft.code, 1);
  assert.equal(missingLeft.errJson.error.code, "COLLAB_METRICS_INVALID");

  const missingCohort = await run(["compare", "--mode", "generation", "--left", "coh:none", "--right", "coh:right"], { store });
  assert.equal(missingCohort.code, 1);
  assert.equal(missingCohort.errJson.error.code, "COLLAB_METRICS_COHORT_NOT_FOUND");

  const crossTenant = await run(
    ["compare", "--mode", "generation", "--tenant", "acme", "--left", "coh:other", "--right", "coh:right"],
    { store },
  );
  assert.equal(crossTenant.code, 1);
  assert.equal(crossTenant.errJson.error.code, "COLLAB_METRICS_CROSS_TENANT");
});