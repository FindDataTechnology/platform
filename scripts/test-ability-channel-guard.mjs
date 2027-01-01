import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openFacetDatabase } from "../lib/facet-pg-store.js";
import { createAbilityStore } from "../lib/ability-store.js";
import { GUARD_SCHEMA, parseArgs, policyFromOpts, runChannelGuard } from "./ability-channel-guard.mjs";

function manifest(version, over = {}) {
  return {
    schema: "ability/1",
    id: "legal-research",
    name: "法律检索",
    description: "检索法律法规与案例并核验效力",
    version,
    skills: [{ name: "research", content: `v${version}` }],
    ...over,
  };
}

test("parseArgs and policyFromOpts map guard flags deterministically", () => {
  const opts = parseArgs(["--ability-id", "legal-research", "--channel", "canary", "--window-days", "7", "--min-contract-samples", "2", "--max-blocked-rate=0.25", "--min-outcome-samples", "3", "--max-failure-rate", "0.5", "--apply", "--fail-on-degraded", "--now", "2026-12-29T00:00:00.000Z"]);
  assert.equal(opts.abilityId, "legal-research");
  assert.equal(opts.channel, "canary");
  assert.equal(opts.apply, true);
  assert.equal(opts.failOnDegraded, true);
  assert.deepEqual(policyFromOpts(opts), { windowDays: 7, minContractSamples: 2, maxBlockedRate: 0.25, minOutcomeSamples: 3, maxFailureRate: 0.5 });
  assert.throws(() => parseArgs(["--bogus"]), (e) => e.code === "USAGE");
  assert.throws(() => parseArgs(["--max-blocked-rate"]), (e) => e.code === "USAGE");
});

test("runChannelGuard reports degraded channels and optionally rolls them back", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ability-guard-"));
  const { db } = openFacetDatabase({ file: path.join(dir, "packs.db"), label: "packs" });
  const store = createAbilityStore({ db });
  store.publish({ manifest: manifest("1.0.0") });
  store.publish({ manifest: manifest("1.1.0", { skills: [{ name: "research", content: "v1.1" }] }), channel: "canary" });
  store.promoteChannel({ abilityId: "legal-research", channel: "stable", version: "1.1.0" });
  store.recordContractEvent({
    agentId: "agent-guard",
    abilities: [{ id: "legal-research", version: "1.1.0" }],
    ok: false,
    violations: [{ code: "mcp_unresolved", message: "missing" }],
    createdAt: "2026-12-28T00:00:00.000Z",
  });
  const policy = { minContractSamples: 1, maxBlockedRate: 0.1 };
  const dry = runChannelGuard({ store, abilityId: "legal-research", channel: "stable", policy, now: "2026-12-29T00:00:00.000Z" });
  assert.equal(dry.schema, GUARD_SCHEMA);
  assert.equal(dry.total, 1);
  assert.equal(dry.degraded, 1);
  assert.equal(dry.unresolved, 1);
  assert.equal(dry.ok, false);
  assert.equal(dry.rolledBack, 0);

  const applied = runChannelGuard({ store, abilityId: "legal-research", channel: "stable", policy, apply: true, now: "2026-12-29T00:00:00.000Z" });
  assert.equal(applied.ok, true);
  assert.equal(applied.degraded, 1);
  assert.equal(applied.rolledBack, 1);
  assert.equal(applied.unresolved, 0);
  assert.equal(applied.results[0].rollbackReason, "degraded");
  assert.equal(store.getAbility("legal-research").stableVersion, "1.0.0");
});
