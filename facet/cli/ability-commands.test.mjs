import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openFacetDatabase } from "../../lib/facet-pg-store.js";
import { createAbilityStore } from "../../lib/ability-store.js";
import { abilityMain } from "./ability-commands.mjs";

let seq = 0;

async function invoke(argv, deps = {}) {
  const out = [];
  const err = [];
  const code = await abilityMain(argv, {
    ...deps,
    log: (line) => out.push(String(line)),
    logError: (line) => err.push(String(line)),
  });
  return {
    code,
    out: out.map((line) => {
      try { return JSON.parse(line); } catch { return line; }
    }),
    err: err.map((line) => {
      try { return JSON.parse(line); } catch { return line; }
    }),
  };
}

function manifest(over = {}) {
  return {
    schema: "ability/1",
    id: "legal-research",
    name: "法律检索",
    description: "检索法律法规与案例并核验效力",
    version: "1.0.0",
    domain: "legal",
    skills: [{ name: "research", content: "检索指引" }],
    ...over,
  };
}

function setupStore() {
  seq += 1;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `ability-cli-${process.pid}-${seq}-`));
  const { db } = openFacetDatabase({ file: path.join(dir, "packs.db"), label: "packs" });
  return { dir, db, store: createAbilityStore({ db }) };
}

test("ability validate accepts a valid manifest and rejects an invalid one", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `ability-cli-validate-${process.pid}-`));
  const validFile = path.join(dir, "valid.json");
  fs.writeFileSync(validFile, JSON.stringify(manifest()));
  let r = await invoke(["validate", "--file", validFile]);
  assert.equal(r.code, 0);
  assert.equal(r.out[0].ok, true);
  assert.equal(r.out[0].valid, true);
  assert.deepEqual(r.out[0].errors, []);

  const invalidFile = path.join(dir, "invalid.json");
  fs.writeFileSync(invalidFile, JSON.stringify({ schema: "ability/1", id: "Legal Research", version: "nope" }));
  r = await invoke(["validate", "--file", invalidFile]);
  assert.equal(r.code, 1);
  assert.equal(r.out[0].ok, false);
  assert.equal(r.out[0].valid, false);
  assert.ok(Array.isArray(r.out[0].errors));
  assert.ok(r.out[0].errors.length > 0);
});

test("ability publish is immutable and idempotent; list/show read the local store", async () => {
  const { dir, db, store } = setupStore();
  try {
    const file = path.join(dir, "ability.json");
    fs.writeFileSync(file, JSON.stringify(manifest()));
    let r = await invoke(["publish", "--file", file, "--published-by", "local-test"], { store });
    assert.equal(r.code, 0);
    assert.equal(r.out[0].ok, true);
    assert.equal(r.out[0].unchanged, false);
    assert.equal(r.out[0].abilityId, "legal-research");
    assert.equal(r.out[0].version, "1.0.0");
    assert.match(r.out[0].digest, /^[a-f0-9]{64}$/);
    assert.equal(r.out[0].publishedBy, "local-test");
    assert.equal(store.getVersion("legal-research", "1.0.0").publishedBy, "local-test");

    r = await invoke(["publish", "--file", file, "--published-by", "local-test"], { store });
    assert.equal(r.code, 0);
    assert.equal(r.out[0].unchanged, true);

    const changedFile = path.join(dir, "ability-changed.json");
    fs.writeFileSync(changedFile, JSON.stringify(manifest({ description: "修改后的描述" })));
    r = await invoke(["publish", "--file", changedFile], { store });
    assert.equal(r.code, 1);
    assert.equal(r.err[0].ok, false);
    assert.equal(r.err[0].error.code, "ability_version_immutable");

    r = await invoke(["list"], { store });
    assert.equal(r.code, 0);
    assert.equal(r.out[0].schema, "ability-catalog/2");
    assert.equal(r.out[0].count, 1);
    assert.equal(r.out[0].abilities[0].id, "legal-research");
    assert.equal(r.out[0].abilities[0].stableVersion, "1.0.0");

    r = await invoke(["show", "legal-research"], { store });
    assert.equal(r.code, 0);
    assert.equal(r.out[0].ability.version, "1.0.0");
    assert.equal(r.out[0].ability.manifest.name, "法律检索");
    assert.equal(r.out[0].ability.versions.length, 1);

    r = await invoke(["show", "missing-ability"], { store });
    assert.equal(r.code, 1);
    assert.equal(r.err[0].error.code, "ability_not_found");
  } finally {
    db.close?.();
  }
});

test("ability CLI usage errors are structured and unknown subcommands exit 2", async () => {
  let r = await invoke(["nope"]);
  assert.equal(r.code, 2);
  assert.equal(r.err[0].error.code, "unknown_command");
  r = await invoke(["publish"]);
  assert.equal(r.code, 2);
  assert.equal(r.err[0].error.code, "usage");
  r = await invoke(["--help"]);
  assert.equal(r.code, 0);
  assert.ok(String(r.out[0]).startsWith("usage: facet ability"));
});

test("ability channel moves pointers, lifecycle append relations, mount refresh repairs drift", async () => {
  const { dir, db, store } = setupStore();
  try {
    const v1 = path.join(dir, "v1.json");
    const v2 = path.join(dir, "v2.json");
    fs.writeFileSync(v1, JSON.stringify(manifest({ version: "1.0.0" })));
    fs.writeFileSync(v2, JSON.stringify(manifest({ version: "1.1.0" })));
    fs.writeFileSync(path.join(dir, "v1.json"), JSON.stringify(manifest({ version: "1.0.0" })));
    let r = await invoke(["publish", "--file", v1], { store });
    assert.equal(r.code, 0, JSON.stringify(r.err));
    store.resolve({ bindings: [{ id: "legal-research", range: "*" }], agentId: "agent-cli", mode: "resident" });
    r = await invoke(["publish", "--file", v2], { store });
    assert.equal(r.code, 0, JSON.stringify(r.err));

    r = await invoke(["mount", "list", "--agent-id", "agent-cli"], { store });
    assert.equal(r.code, 0);
    assert.equal(r.out[0].stale, 1);
    assert.deepEqual(r.out[0].mounts[0].staleAbilities[0], {
      id: "legal-research",
      mountedVersion: "1.0.0",
      currentStableVersion: "1.1.0",
    });

    r = await invoke(["mount", "refresh", "--agent-id", "agent-cli", "--dry-run"], { store });
    assert.equal(r.code, 0);
    assert.equal(r.out[0].dryRun, true);
    assert.equal(r.out[0].changed, 1);
    assert.equal(store.listMounts({ agentId: "agent-cli" })[0].stale, true, "dry-run does not write");

    r = await invoke(["mount", "refresh", "--agent-id", "agent-cli"], { store });
    assert.equal(r.code, 0);
    assert.equal(r.out[0].changed, 1);
    assert.equal(store.listMounts({ agentId: "agent-cli" })[0].stale, false);

    r = await invoke(["channel", "legal-research", "--version", "1.0.0", "--channel", "stable", "--reason", "rollback", "--actor", "cli-test"], { store });
    assert.equal(r.code, 0, JSON.stringify(r.err));
    assert.equal(r.out[0].fromVersion, "1.1.0");
    assert.equal(r.out[0].version, "1.0.0");
    assert.equal(r.out[0].event.reason, "rollback");
    assert.equal(r.out[0].event.actor, "cli-test");
    r = await invoke(["mount", "list", "--agent-id", "agent-cli"], { store });
    assert.equal(r.out[0].stale, 1);
    assert.deepEqual(r.out[0].mounts[0].staleAbilities[0], {
      id: "legal-research",
      mountedVersion: "1.1.0",
      currentStableVersion: "1.0.0",
    });

    r = await invoke(["lifecycle", "legal-research", "--version", "1.1.0", "--status", "deprecated", "--replaced-by", "legal-research@1.0.0", "--reason", "superseded"], { store });
    assert.equal(r.code, 0, JSON.stringify(r.err));
    assert.equal(r.out[0].relation.relation, "deprecate");
    assert.equal(r.out[0].relation.to.abilityId, "legal-research");
    assert.equal(r.out[0].relation.to.version, "1.0.0");
    assert.equal(r.out[0].lifecycle.status, "deprecated");

    r = await invoke(["channel", "legal-research", "--version"], { store });
    assert.equal(r.code, 2);
    assert.equal(r.err[0].error.code, "usage");
  } finally {
    db.close?.();
  }
});

test("ability diff and impact subcommands emit structured JSON without mutating channels", async () => {
  const { store } = setupStore();
  store.publish({ manifest: manifest({ version: "1.0.0", permissions: ["network:read"] }) });
  store.publish({ manifest: manifest({ version: "1.1.0", permissions: ["network:read", "file:write"] }) });
  store.publish({
    manifest: manifest({
      version: "2.0.0",
      compatibility: { breaking: true, notes: "major preview" },
      skills: [{ name: "research", content: "v2 检索指引" }],
      permissions: ["network:read", "file:write"],
    }),
    channel: "canary",
  });
  const mount = store.resolve({ bindings: [{ id: "legal-research", range: "*", channel: "stable" }], agentId: "agent-cli", mode: "resident" });
  assert.equal(mount.snapshot.abilities[0].version, "1.1.0");

  let r = await invoke(["diff", "legal-research", "--from", "1.0.0", "--to", "2.0.0"], { store });
  assert.equal(r.code, 0);
  assert.equal(r.out[0].ok, true);
  assert.equal(r.out[0].diff.bump, "major");
  assert.equal(r.out[0].diff.breaking.declared, true);
  assert.deepEqual(r.out[0].diff.permissions.added, ["file:write"]);

  r = await invoke(["impact", "legal-research", "--version", "2.0.0"], { store });
  assert.equal(r.code, 0);
  assert.equal(r.out[0].ok, true);
  assert.equal(r.out[0].impact.schema, "ability-channel-impact/1");
  assert.equal(r.out[0].impact.channel, "stable");
  assert.equal(r.out[0].impact.mounts.affectedCount, 1);
  assert.equal(r.out[0].diff.bump, "major");
  assert.equal(store.getAbility("legal-research").stableVersion, "1.1.0");

  r = await invoke(["diff", "legal-research", "--from", "1.0.0"], { store });
  assert.equal(r.code, 2);
  assert.equal(r.out.length, 0);
  r = await invoke(["impact", "legal-research"], { store });
  assert.equal(r.code, 2);
  assert.equal(r.out.length, 0);
});

test("ability health subcommand emits structured JSON and rejects invalid window", async () => {
  const { store } = setupStore();
  store.publish({ manifest: manifest({ version: "1.0.0" }) });
  store.resolve({ bindings: [{ id: "legal-research", range: "*" }], agentId: "agent-cli", mode: "resident" });
  let r = await invoke(["health", "legal-research", "--window-days", "7", "--now", "2026-12-29T00:00:00.000Z"], { store });
  assert.equal(r.code, 0);
  assert.equal(r.out[0].ok, true);
  assert.equal(r.out[0].health.schema, "ability-health/1");
  assert.equal(r.out[0].health.windowDays, 7);
  assert.equal(r.out[0].health.mounts.total, 1);
  assert.equal(r.out[0].health.mounts.stale, 0);

  r = await invoke(["health", "legal-research", "--window-days", "0"], { store });
  assert.equal(r.code, 1);
  assert.equal(r.err[0].error.code, "ability_health_window_invalid");
  r = await invoke(["health"], { store });
  assert.equal(r.code, 2);
  assert.equal(r.err[0].error.code, "usage");
});


test("ability events subcommand lists version-attributed contract events with filters", async () => {
  const { store } = setupStore();
  store.publish({ manifest: manifest({ version: "1.0.0" }) });
  const okEvent = store.recordContractEvent({
    abilities: [{ id: "legal-research", version: "1.0.0", digest: "d1" }],
    ok: true,
    createdAt: "2026-12-28T01:00:00.000Z",
  });
  const blocked = store.recordContractEvent({
    abilities: [{ id: "legal-research", version: "1.0.0" }],
    ok: false,
    violations: [{ code: "mcp_unresolved", message: "missing mcp" }],
    createdAt: "2026-12-28T02:00:00.000Z",
  });
  store.recordContractEvent({
    abilities: ["legal-research"],
    ok: true,
    createdAt: "2026-12-28T03:00:00.000Z",
  });

  let r = await invoke(["events", "legal-research", "--version", "1.0.0", "--ok", "false", "--code", "mcp_unresolved"], { store });
  assert.equal(r.code, 0);
  assert.equal(r.out[0].ok, true);
  assert.equal(r.out[0].schema, "ability-contract-events/1");
  assert.equal(r.out[0].count, 1);
  assert.equal(r.out[0].events[0].id, blocked.id);
  assert.deepEqual(r.out[0].events[0].abilityEntries, [{ id: "legal-research", version: "1.0.0", digest: null }]);

  r = await invoke(["events", "legal-research", "--version", "1.0.0", "--limit", "10"], { store });
  assert.equal(r.code, 0);
  assert.equal(r.out[0].count, 2);
  assert.ok(r.out[0].events.some((event) => event.id === okEvent.id));

  r = await invoke(["events", "legal-research", "--version", "9.9.9"], { store });
  assert.equal(r.code, 0);
  assert.equal(r.out[0].count, 0);

  r = await invoke(["events"], { store });
  assert.equal(r.code, 2);
  assert.equal(r.err[0].error.code, "usage");
  r = await invoke(["events", "legal-research", "--ok", "maybe"], { store });
  assert.equal(r.code, 2);
  assert.equal(r.err[0].error.code, "usage");
});

test("v6/v7/v8 CLI: promote gate, rollback, rollout, guard and execution outcome", async () => {
  const { store } = setupStore();
  store.publish({ manifest: manifest({ version: "1.0.0" }) });
  store.publish({ manifest: manifest({ version: "1.1.0", skills: [{ name: "research", content: "v1.1" }] }), channel: "canary" });

  let r = await invoke(["promote", "legal-research", "--version", "1.1.0"], { store });
  assert.equal(r.code, 0);
  assert.equal(r.out[0].promotion.decision, "allow");
  assert.equal(r.out[0].version, "1.1.0");
  assert.equal(r.out[0].changed, undefined);

  store.publish({ manifest: manifest({ version: "2.0.0", compatibility: { breaking: true, notes: "major" } }), channel: "canary" });
  r = await invoke(["promote", "legal-research", "--version", "2.0.0"], { store });
  assert.equal(r.code, 1);
  assert.equal(r.err[0].error.code, "ability_promotion_confirm_required");
  assert.equal(r.err[0].error.details.evaluation.decision, "confirmation_required");
  r = await invoke(["promote", "legal-research", "--version", "2.0.0", "--confirm"], { store });
  assert.equal(r.code, 0);
  assert.equal(r.out[0].promotion.decision, "allow");

  r = await invoke(["rollback", "legal-research", "--reason", "cli rollback"], { store });
  assert.equal(r.code, 0);
  assert.equal(r.out[0].rollback.ability.stableVersion, "1.1.0");
  assert.equal(r.out[0].rollback.rolledBackFrom, "2.0.0");

  r = await invoke(["rollout", "legal-research", "--version", "2.0.0", "--percentage", "30", "--baseline", "1.1.0"], { store });
  assert.equal(r.code, 0);
  assert.equal(r.out[0].rollout.percentage, 30);
  assert.equal(r.out[0].rollout.version, "2.0.0");
  r = await invoke(["rollout", "legal-research"], { store });
  assert.equal(r.code, 0);
  assert.equal(r.out[0].count, 1);
  r = await invoke(["rollout", "legal-research", "--clear"], { store });
  assert.equal(r.code, 0);
  assert.equal(r.out[0].cleared, true);

  const mount = store.resolve({ bindings: [{ id: "legal-research", range: "*", channel: "stable" }], agentId: "agent-cli", mode: "spawn" });
  const execution = store.recordSpawnExecution({ mountId: mount.mountId, agentId: "agent-cli", harness: "acp" });
  r = await invoke(["outcome", execution.executionId, "--outcome", "success", "--duration-ms", "600", "--tokens", "90", "--cost-usd", "0.02", "--turns", "2"], { store });
  assert.equal(r.code, 0);
  assert.equal(r.out[0].execution.outcome, "success");
  assert.equal(r.out[0].execution.tokens, 90);
  r = await invoke(["outcome", execution.executionId, "--outcome", "bogus"], { store });
  assert.equal(r.code, 1);
  assert.equal(r.err[0].error.code, "ability_outcome_invalid");

  r = await invoke(["health", "legal-research", "--now", "2026-12-29T00:00:00.000Z"], { store });
  assert.equal(r.code, 0);
  assert.equal(r.out[0].health.outcomes.withOutcome, 1);
  assert.equal(r.out[0].health.outcomes.success, 1);
  assert.equal(r.out[0].health.outcomes.tokens.avg, 90);

  store.recordContractEvent({
    agentId: "agent-cli",
    abilities: [{ id: "legal-research", version: "1.1.0" }],
    ok: false,
    violations: [{ code: "mcp_unresolved", message: "missing" }],
    createdAt: "2026-12-28T00:00:00.000Z",
  });
  r = await invoke(["guard", "legal-research", "--min-contract-samples", "1", "--max-blocked-rate", "0.1", "--now", "2026-12-29T00:00:00.000Z"], { store });
  assert.equal(r.code, 1);
  assert.equal(r.out[0].guard.degraded, true);
  assert.equal(r.out[0].guard.blockers.some((item) => item.code === "blocked_rate_exceeded"), true);
  r = await invoke(["guard", "legal-research", "--apply", "--min-contract-samples", "1", "--max-blocked-rate", "0.1", "--now", "2026-12-29T00:00:00.000Z"], { store });
  assert.equal(r.code, 0);
  assert.equal(r.out[0].schema, "ability-rollback/1");
  assert.equal(r.out[0].rolledBack, true);
  assert.equal(r.out[0].rollback.ability.stableVersion, "1.0.0");

  r = await invoke(["--help"], { store });
  assert.equal(r.code, 0);
  const help = r.out.join("\n");
  for (const command of ["outcome", "promote", "rollback", "guard", "rollout"]) assert.match(help, new RegExp(command));
});
