// Unit tests: lib/capability-loop.js — the one shared implementation of the
// verification-driven growth loop reading (CLI / collector / HTTP / patrol).
//
// Run: node --test lib/capability-loop.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  CAPABILITY_LOOP_SCHEMA,
  capabilityLoopRound,
  prevCapabilityLoopKeysOf,
  readCapabilityLoop,
  resolveLoopPacksDir,
  resolveLoopRoot,
  resolveLoopSpace,
} from "./capability-loop.js";

const SNAPSHOT = {
  schema: "capability-set/1",
  goal: "对齐目标",
  role: "proposer",
  selected: [{ id: "demo-pack:alpha", kind: "skill", why: "match", cost: 300 }],
  deferred: [{ id: "demo-pack:idle", kind: "skill", reason: "no_match", cost: 100 }],
  excluded: [],
};

function stubStore({ tasks = [], evidence = [], ledger = [] } = {}) {
  return {
    backend: "stub",
    listTasks: () => tasks,
    listRecords: (kind) => (kind === "evidence" ? evidence : kind === "ledger" ? ledger : []),
    close() {},
  };
}

test("resolve helpers: explicit > env > defaults", () => {
  assert.equal(resolveLoopRoot({ root: "/x/y", env: { FACET_ROOT: "/env/root" }, home: "/h" }), "/x/y");
  assert.equal(resolveLoopRoot({ env: { FACET_ROOT: "/env/root" }, home: "/h" }), "/env/root");
  assert.equal(resolveLoopRoot({ env: {}, home: "/h" }), "/h/.facet");
  assert.equal(resolveLoopSpace({ space: "s1", env: { FACET_WORK_SPACE: "s2" } }), "s1");
  assert.equal(resolveLoopSpace({ env: { FACET_WORK_SPACE: "s2" } }), "s2");
  assert.equal(resolveLoopSpace({ env: {} }), "local");
  assert.equal(resolveLoopPacksDir({ packsDir: "/tmp/p1", env: { FACET_PACKS_DIR: "/tmp/p2" } }), path.resolve("/tmp/p1"));
  assert.equal(resolveLoopPacksDir({ env: { FACET_PACKS_DIR: "/tmp/p2" } }), path.resolve("/tmp/p2"));
  // repo default is discovered from the repo checkout
  const repoDefault = resolveLoopPacksDir({ env: {} });
  assert.ok(repoDefault && fs.existsSync(path.join(repoDefault, "tide-guide", "manifest.json")), `repo packs dir: ${repoDefault}`);
});

test("readCapabilityLoop: joins work book + catalog → attribution + draft proposals (never auto-applied)", () => {
  const now = Date.parse("2026-12-25T12:00:00.000Z");
  const task = { id: "t-1", space: "work", updatedAt: now, card: { capabilitySet: SNAPSHOT } };
  const evidence = [0, 1, 2].map((i) => ({
    taskId: `t-${i + 1}`,
    at: now - i * 1000,
    capabilitySet: { digest: SNAPSHOT.schema + i, selected: ["demo-pack:alpha"], role: "proposer" },
    verdict: { outcome: "fail", reason: "acceptance failed" },
    evidence: { usage: { tokensIn: 300, tokensOut: 100 } },
  }));
  const tasks = [task, task, task].map((t, i) => ({ ...t, id: `t-${i + 1}` }));
  const seen = [];
  const loop = readCapabilityLoop({
    root: "/tmp/loop-root",
    space: "work",
    env: {},
    since: now - 86_400_000,
    until: now + 1000,
    generatedAt: "2026-12-25T12:00:01.000Z",
    createStore: (opts) => {
      seen.push(opts);
      return stubStore({ tasks, evidence, ledger: [] });
    },
  });
  assert.equal(loop.schema, CAPABILITY_LOOP_SCHEMA);
  assert.equal(loop.root, path.resolve("/tmp/loop-root"));
  assert.equal(loop.space, "work");
  assert.equal(loop.backend, "stub");
  assert.equal(seen[0].dir, path.join(path.resolve("/tmp/loop-root"), "work"));
  assert.equal(loop.attribution.schema, "capability-attribution/1");
  assert.equal(loop.attribution.totals.snapshots, 3);
  assert.equal(loop.attribution.totals.executions, 3);
  assert.equal(loop.attribution.totals.fail, 3);
  assert.equal(loop.attribution.capabilities.find((c) => c.id === "demo-pack:idle").deferredNoMatchCount, 3);
  assert.equal(loop.proposals.schema, "capability-proposals/1");
  assert.equal(loop.proposals.count, 2); // alpha revise-capability + idle rewrite-triggers
  for (const p of loop.proposals.proposals) {
    assert.equal(p.status, "draft");
    assert.equal(p.requiresHumanApproval, true);
    assert.equal(p.generatedAt, "2026-12-25T12:00:01.000Z");
  }
});

test("readCapabilityLoop: excludes evidence/ledger rows of tasks outside the requested space", () => {
  const now = Date.parse("2026-12-25T12:00:00.000Z");
  const snap = (digest) => ({ digest, selected: ["demo-pack:alpha"], role: "proposer" });
  const tasks = [{ id: "alpha-1", space: "alpha", updatedAt: now, card: { capabilitySet: SNAPSHOT } }];
  const evidence = [
    { taskId: "alpha-1", at: now, capabilitySet: snap("sha256:a"), verdict: { outcome: "pass" } },
    { taskId: "beta-1", at: now, capabilitySet: snap("sha256:b"), verdict: { outcome: "fail" } },
  ];
  const ledger = [
    { taskId: "beta-1", ts: new Date(now).toISOString(), capabilitySet: snap("sha256:b"), outcome: "fail", tokensIn: 999 },
  ];
  const loop = readCapabilityLoop({
    root: "/tmp/loop-root",
    space: "alpha",
    packsDir: "/tmp/no-packs",
    env: {},
    since: now - 86_400_000,
    until: now + 1000,
    createStore: () => stubStore({ tasks, evidence, ledger }),
  });
  assert.equal(loop.attribution.totals.snapshots, 1);
  assert.equal(loop.attribution.totals.executions, 1);
  assert.equal(loop.attribution.totals.evidenceExecutions, 1);
  assert.equal(loop.attribution.totals.ledgerExecutions, 0);
  assert.equal(loop.attribution.totals.pass, 1);
  assert.equal(loop.attribution.totals.fail, 0);
  assert.equal(loop.attribution.capabilities.find((c) => c.id === "demo-pack:alpha").executionCount, 1);
  assert.equal(loop.proposals.count, 0, "foreign-space failures must not generate drafts here");
});

test("readCapabilityLoop: real temp work store (empty) yields zeroed attribution, not an error", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-loop-empty-"));
  const loop = readCapabilityLoop({ root, space: "default", env: { FACET_WORK_STORE_BACKEND: "sqlite" }, packsDir: path.join(root, "no-such-packs") });
  assert.equal(loop.attribution.totals.snapshots, 0);
  assert.equal(loop.attribution.totals.executions, 0);
  assert.equal(loop.proposals.count, 0);
  assert.equal(loop.packs, 0);
});

test("capabilityLoopRound: silent when clean, one alarm set per unchanged draft list, dry-run prints only", () => {
  const empty = { proposals: { count: 0, proposals: [] } };
  assert.equal(capabilityLoopRound({ loop: empty }).action, "silent");

  const draft = (id, target = "capability-manifest", extra = {}) => ({
    id,
    target,
    action: "revise-capability",
    capabilityId: "demo-pack:alpha",
    title: "t",
    status: "draft",
    requiresHumanApproval: true,
    ...extra,
  });
  const loop = {
    proposals: {
      count: 3,
      proposals: [
        draft("prop:b"),
        draft("prop:a", "verification-system", { requiresIndependentReview: true }),
        draft("prop:c", "resource"),
      ],
    },
  };
  const first = capabilityLoopRound({ loop });
  assert.equal(first.action, "print-and-emit");
  assert.deepEqual(first.keys, ["prop:a", "prop:b", "prop:c"]);
  assert.equal(first.lines.length, 3);
  assert.match(first.lines.join("\n"), /verification-system\/revise-capability demo-pack:alpha — t（需独立复核）/);
  assert.equal(first.proposals.find((p) => p.id === "prop:a").requiresIndependentReview, true);

  // same key set (any order) → silent (pump runs every 15s; never spam the same alarm)
  assert.equal(capabilityLoopRound({ loop, prevKeys: ["prop:c", "prop:a", "prop:b"] }).action, "silent");
  // a new draft changes the key set → emits again
  const loop2 = { proposals: { count: 4, proposals: [...loop.proposals.proposals, draft("prop:d", "team-profile")] } };
  assert.equal(capabilityLoopRound({ loop: loop2, prevKeys: first.keys }).action, "print-and-emit");
  // dry-run never claims to emit
  assert.equal(capabilityLoopRound({ loop, dryRun: true }).action, "print-only");
  // all previous drafts resolved → silent again (no lingering alarm)
  assert.equal(capabilityLoopRound({ loop: empty, prevKeys: first.keys }).action, "silent");

  // replayed detail round-trips to the same key list
  const detail = JSON.stringify({ proposals: first.proposals });
  assert.deepEqual(prevCapabilityLoopKeysOf(detail), first.keys);
  assert.deepEqual(prevCapabilityLoopKeysOf("not json"), []);
});
test("readCapabilityLoop merges revision ledger decisions and patrol only alarms draft/approved", () => {
  const now = Date.parse("2026-12-25T12:00:00.000Z");
  const task = { id: "t-1", space: "work", updatedAt: now, card: { capabilitySet: SNAPSHOT } };
  const evidence = [0, 1, 2].map((i) => ({
    taskId: `t-${i + 1}`,
    at: now - i * 1000,
    capabilitySet: { digest: SNAPSHOT.schema + i, selected: ["demo-pack:alpha"], role: "proposer" },
    verdict: { outcome: "fail", reason: "acceptance failed" },
    evidence: { usage: { tokensIn: 300, tokensOut: 100 } },
  }));
  const tasks = [task, task, task].map((t, i) => ({ ...t, id: `t-${i + 1}` }));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-loop-ledger-"));
  const reviseId = "prop:capability-manifest:demo-pack:alpha:revise-capability";
  const idleId = "prop:resource:demo-pack:idle:rewrite-triggers";
  fs.writeFileSync(
    path.join(root, "capability-revisions.json"),
    JSON.stringify({
      schema: "capability-revisions/1",
      updatedAt: "2026-12-25T12:05:00.000Z",
      revisions: {
        [reviseId]: {
          id: reviseId,
          target: "capability-manifest",
          action: "revise-capability",
          capabilityId: "demo-pack:alpha",
          title: "t",
          status: "approved",
          requiresHumanApproval: true,
          requiresIndependentReview: false,
          approval: { by: "alice", at: "2026-12-25T12:05:00.000Z", method: "human" },
          createdAt: "2026-12-25T12:05:00.000Z",
          updatedAt: "2026-12-25T12:05:00.000Z",
        },
        [idleId]: {
          id: idleId,
          target: "resource",
          action: "rewrite-triggers",
          capabilityId: "demo-pack:idle",
          title: "t",
          status: "applied",
          requiresHumanApproval: true,
          requiresIndependentReview: false,
          approval: { by: "alice", at: "2026-12-25T12:05:00.000Z", method: "human" },
          application: { by: "alice", at: "2026-12-25T12:06:00.000Z", method: "human", changed: true, changes: [] },
          createdAt: "2026-12-25T12:05:00.000Z",
          updatedAt: "2026-12-25T12:06:00.000Z",
        },
      },
    }),
  );
  const loop = readCapabilityLoop({
    root,
    space: "work",
    env: {},
    since: now - 86_400_000,
    until: now + 1000,
    generatedAt: "2026-12-25T12:00:01.000Z",
    createStore: () => stubStore({ tasks, evidence, ledger: [] }),
  });
  const byId = new Map(loop.proposals.proposals.map((p) => [p.id, p]));
  assert.equal(byId.get(reviseId).status, "approved");
  assert.equal(byId.get(reviseId).approval.by, "alice");
  assert.equal(byId.get(idleId).status, "applied");
  assert.equal(loop.revisions.file, path.join(root, "capability-revisions.json"));
  assert.equal(loop.revisions.counts.approved, 1);
  assert.equal(loop.revisions.counts.applied, 1);
  assert.equal(loop.revisions.records.length, 2);

  const round = capabilityLoopRound({ loop });
  assert.equal(round.action, "print-and-emit");
  assert.deepEqual(round.keys, [reviseId], "applied revision no longer alarms");
  assert.equal(round.proposals.length, 1);
  assert.match(round.lines.join("\n"), /已批准，待应用/);

  // once everything is closed (rejected/applied) the patrol goes silent
  const allClosed = {
    proposals: {
      count: 2,
      proposals: [
        { ...byId.get(reviseId), status: "rejected" },
        { ...byId.get(idleId), status: "applied" },
      ],
    },
  };
  assert.equal(capabilityLoopRound({ loop: allClosed }).action, "silent");
});
