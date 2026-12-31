#!/usr/bin/env node
// Black-box CLI test for `facet spec memory lineage-diff` (pure offline, no PG).
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const FACET_CLI = path.join(ROOT, "facet", "cli", "facet.js");

function noPgEnv() {
  const env = { ...process.env };
  delete env.FACET_NARRATIVE_DATABASE_URL;
  delete env.TIDE_ALLOW_PG_IN_TESTS;
  delete env.FACET_GOAL_DATABASE_URL;
  delete env.TIDE_PG_HOST;
  delete env.TIDE_PG_PORT;
  delete env.TIDE_PG_USER;
  delete env.TIDE_PG_PASSWORD;
  delete env.TIDE_PG_DATABASE;
  return env;
}

function runSpec(args) {
  return spawnSync(process.execPath, [FACET_CLI, "spec", ...args], {
    cwd: ROOT,
    env: noPgEnv(),
    encoding: "utf8",
    timeout: 60_000,
  });
}

function lineage(id, over = {}) {
  return {
    lineageId: id,
    addressKey: "addr:diff-cli",
    subject: "rule-cli",
    headEntryId: "me:head",
    crossHarness: false,
    harnesses: ["doubao-cdp"],
    hops: 0,
    origin: { kind: "local", entryId: "me:root", harness: "doubao-cdp", external: false },
    stats: {
      nodes: 1,
      active: 1,
      superseded: 0,
      expired: 0,
      transferredEntries: 0,
      conflictResolutions: 0,
      openConflicts: 0,
      anomalies: 0,
    },
    chain: ["me:root"],
    anomalies: [],
    ...over,
  };
}

test("facet spec memory lineage-diff: offline JSON diff and USAGE failure", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facet-lineage-diff-"));
  try {
    const beforeFile = path.join(tmp, "before.json");
    const afterFile = path.join(tmp, "after.json");
    fs.writeFileSync(beforeFile, JSON.stringify({
      schema: "memory-lineage-list/1",
      lineages: [
        lineage("mll:keep"),
        lineage("mll:gone"),
        lineage("mll:move", { headEntryId: "me:old", chain: ["me:root", "me:old"], stats: { ...lineage("x").stats, nodes: 2 } }),
      ],
    }));
    fs.writeFileSync(afterFile, JSON.stringify({
      schema: "memory-lineage-list/1",
      lineages: [
        lineage("mll:keep"),
        lineage("mll:new"),
        lineage("mll:move", {
          headEntryId: "me:new",
          chain: ["me:root", "me:new"],
          stats: { ...lineage("x").stats, nodes: 2, active: 1 },
          anomalies: [{ code: "multiple_active_nodes", entryIds: ["me:old", "me:new"] }],
        }),
      ],
    }));

    const ok = runSpec(["memory", "lineage-diff", "--before", beforeFile, "--after", afterFile]);
    assert.equal(ok.status, 0, `stdout=${ok.stdout}\nstderr=${ok.stderr}`);
    const line = String(ok.stdout ?? "").trim().split("\n").filter(Boolean).pop();
    const payload = JSON.parse(line);
    assert.equal(payload.ok, true);
    assert.equal(payload.schema, "harness-layer-cli/1");
    assert.equal(payload.diff.schema, "memory-lineage-diff/1");
    assert.equal(payload.diff.summary.added, 1);
    assert.equal(payload.diff.summary.removed, 1);
    assert.equal(payload.diff.summary.changed, 1);
    assert.equal(payload.diff.summary.unchanged, 1);
    assert.equal(payload.diff.summary.anomaliesOpened, 1);
    assert.equal(payload.diff.anomalies.opened[0].code, "multiple_active_nodes");
    assert.equal(payload.diff.changed[0].lineageId, "mll:move");
    assert.equal(payload.diff.changed[0].fromHeadEntryId, "me:old");
    assert.equal(payload.diff.changed[0].toHeadEntryId, "me:new");

    const missingAfter = runSpec(["memory", "lineage-diff", "--before", beforeFile]);
    assert.equal(missingAfter.status, 2, `stdout=${missingAfter.stdout}\nstderr=${missingAfter.stderr}`);
    assert.match(String(missingAfter.stderr ?? ""), /USAGE/);
    assert.match(String(missingAfter.stderr ?? ""), /--before <file> 与 --after <file>/);

    const missingBefore = runSpec(["memory", "lineage-diff", "--after", afterFile]);
    assert.equal(missingBefore.status, 2);
    assert.match(String(missingBefore.stderr ?? ""), /USAGE/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
