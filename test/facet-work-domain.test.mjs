// Virtual domain ownership + multi-mode scheduling for `facet work`.
//
// Covers:
//   1. requires.domain normalization and pure domain placement verdicts
//      (owner / pool / overflow / unassigned / unknown).
//   2. Mutable assignment in the shared ledger: an owner-mode card is claimed
//      only by the assigned node; after `assignDomain` the *same* card is
//      claimed by the new owner on the next tick (no node restart, no card
//      rewrite), and every change is audited.
//   3. Module path ownership: path globs resolve to domains and deliveries are
//      refused when they touch files outside the domain's scope.
//   4. Goal adapter: a domain-routed work card carries requires.domain without
//      a round-robin node pin; an explicit --node pin still wins.
//   5. CLI: `facet work domain set/assign/list/show/resolve/remove`.
//   6. Postgres ledger trigger rejects an OLD bundle's raw lease insert for a
//      domain card (run when FACET_WORK_STORE_TEST_URL is set).

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createWorkEngine,
  domainPlacementVerdict,
  domainScopeVerdict,
  matchDomainPath,
  domainsForPath,
} from "../packages/facet-kernel/src/work.js";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";
import { workMain } from "../facet/cli/work-commands.mjs";
import { buildGoalRoundWorkCard, goalRoundNode, resolveGoalWorkConfig } from "../lib/goal-loop-work-adapter.js";

const T0 = Date.parse("2027-01-02T00:00:00.000Z");
const MIN = 60_000;
const PG_URL = process.env.FACET_WORK_STORE_TEST_URL || "";
const PG_SKIP = PG_URL ? false : "FACET_WORK_STORE_TEST_URL not set — postgres not exercised";

function card(id, extra = {}) {
  const { requires: extraRequires, ...rest } = extra;
  const requires = {
    kinds: ["tool"],
    capabilities: ["implement"],
    project: "facet",
    domain: "kernel",
    ...(extraRequires ?? {}),
  };
  return {
    schema: "run-card/1",
    id,
    input: { prompt: "do the thing" },
    acceptance: [{ id: "said", kind: "output-contains", expect: "done" }],
    budget: {},
    deadline: { seconds_max: 60 },
    allowed_harnesses: [],
    ...rest,
    requires,
  };
}

function stubExecutor(calls) {
  return {
    name: "stub",
    kind: "tool",
    capabilities: ["implement"],
    async execute(task) {
      calls.push(task.id);
      return { success: true, output: "done", facts: {}, artifacts: [] };
    },
  };
}

function makeNode(store, node, executor, extra = {}) {
  return createWorkEngine({
    store,
    space: "s",
    node,
    capabilities: ["implement"],
    projects: { facet: "/tmp/facet" },
    executors: [executor],
    slots: 1,
    strictAcceptance: false,
    nodeStaleMs: 120_000,
    ...extra,
  });
}

test("normalizeRequires keeps domain as a routing constraint and rejects empty ids", () => {
  const store = createWorkStore({ backend: "memory" });
  const engine = createWorkEngine({ store, holder: "A", strictAcceptance: false });
  const task = engine.declare(card("norm-card", {
    requires: { kinds: ["tool"], capabilities: ["implement"], project: "facet", domain: " facet-kernel " },
  }), { now: T0 });
  assert.equal(task.card.requires.domain, "facet-kernel");
  assert.throws(
    () => engine.declare(card("bad-card", {
      requires: { kinds: ["tool"], capabilities: ["implement"], project: "facet", domain: "   " },
    }), { now: T0 }),
    (err) => err.code === "INVALID_CARD",
  );
});

test("domainPlacementVerdict: owner / pool / overflow / unassigned / unknown", () => {
  const now = T0 + 10 * MIN;
  const nodes = [{ nodeId: "a", status: "online" }, { nodeId: "b", status: "online" }];
  const owner = { id: "kernel", mode: "owner", ownerNode: "a", memberNodes: ["a2"], paths: [] };
  assert.equal(domainPlacementVerdict({ domain: owner, nodeId: "a", nowMs: now, nodes }).ok, true);
  assert.equal(domainPlacementVerdict({ domain: owner, nodeId: "a2", nowMs: now, nodes }).ok, true);
  const notOwner = domainPlacementVerdict({ domain: owner, nodeId: "b", nowMs: now, nodes });
  assert.equal(notOwner.ok, false);
  assert.equal(notOwner.reason, "domain_not_owner");

  const pool = { ...owner, mode: "pool" };
  assert.equal(domainPlacementVerdict({ domain: pool, nodeId: "b", nowMs: now, nodes }).ok, true);

  const unassigned = { id: "kernel", mode: "owner", ownerNode: null, memberNodes: [] };
  const un = domainPlacementVerdict({ domain: unassigned, nodeId: "a", nowMs: now, nodes });
  assert.equal(un.ok, false);
  assert.equal(un.reason, "domain_unassigned");

  const unknown = domainPlacementVerdict({ domain: null, nodeId: "a", nowMs: now, nodes, task: { card: { requires: { domain: "missing" } } } });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.reason, "domain_unknown");

  // overflow: a helper waits until the card is past overflowAfterMs while an assigned node is online...
  const overflow = { id: "kernel", mode: "overflow", ownerNode: "a", memberNodes: ["a"], overflowAfterMs: 5 * MIN };
  const recentTask = { nextAt: new Date(now - MIN).toISOString() };
  const blocked = domainPlacementVerdict({ domain: overflow, nodeId: "b", nowMs: now, nodes, task: recentTask });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, "domain_owner_active");
  // ...or immediately when no assigned node is online.
  const offlineNodes = [{ nodeId: "a", status: "offline" }, { nodeId: "b", status: "online" }];
  const offline = domainPlacementVerdict({ domain: overflow, nodeId: "b", nowMs: now, nodes: offlineNodes, task: recentTask });
  assert.equal(offline.ok, true);
  assert.equal(offline.via, "overflow_owner_offline");
  const oldTask = { nextAt: new Date(now - 6 * MIN).toISOString() };
  const waited = domainPlacementVerdict({ domain: overflow, nodeId: "b", nowMs: now, nodes, task: oldTask });
  assert.equal(waited.ok, true);
  assert.equal(waited.via, "overflow_wait");
});

test("domain moves on the next claim without changing the card or restarting a node", async () => {
  const store = createWorkStore({ backend: "memory" });
  const calls = [];
  const executor = stubExecutor(calls);
  const nodeA = makeNode(store, "node-a", executor);
  const nodeB = makeNode(store, "node-b", executor);

  const created = nodeA.setDomain({
    id: "kernel",
    title: "FACET kernel",
    paths: ["packages/facet-kernel/**", "facet/cli/work-*.mjs"],
    mode: "owner",
    ownerNode: "node-a",
  }, { now: T0, by: "test", reason: "initial seat" });
  assert.equal(created.schema, "work-domain/1");
  assert.equal(created.revision, 1);
  assert.equal(created.history[0].action, "create");

  nodeA.declare(card("d1"), { now: T0 });
  const tickA = await nodeA.tick(T0 + 2 * MIN);
  assert.equal(tickA.settled.length, 1);
  assert.equal(tickA.settled[0].state, "committed");
  assert.equal(store.getTask("d1").lastHolder, "node-a");
  assert.deepEqual(calls, ["d1"]);

  // A second card is declared while node-a owns the seat. node-b ticks alone:
  // it must be skipped with domain_not_owner and the task must stay pending.
  nodeB.declare(card("d2"), { now: T0 + 2 * MIN });
  const tickB1 = await nodeB.tick(T0 + 3 * MIN);
  assert.equal(tickB1.settled.length, 0);
  const skip = tickB1.skipped.find((item) => item.taskId === "d2");
  assert.ok(skip, "node-b reports the domain skip reason");
  assert.equal(skip.reason, "domain_not_owner");
  assert.equal(store.getTask("d2").state, "pending");
  assert.equal(store.getLease("task", "d2"), null);

  // Reassign the virtual seat to node-b. The already-declared card is NOT
  // rewritten and node-b is NOT restarted; the very next tick claims it.
  const reassigned = nodeA.assignDomain("kernel", { ownerNode: "node-b" }, { now: T0 + 3 * MIN, by: "test", reason: "handoff" });
  assert.equal(reassigned.revision, 2);
  assert.equal(reassigned.ownerNode, "node-b");
  assert.equal(reassigned.history.at(-1).action, "assign");
  assert.equal(reassigned.history.at(-1).from.ownerNode, "node-a");
  assert.equal(reassigned.history.at(-1).to.ownerNode, "node-b");
  assert.deepEqual(store.getTask("d2").card.requires.domain, "kernel");
  assert.equal(store.getTask("d2").card.requires.node, undefined, "the card stores only the virtual seat");

  const tickB2 = await nodeB.tick(T0 + 4 * MIN);
  assert.equal(tickB2.settled.length, 1);
  assert.equal(tickB2.settled[0].state, "committed");
  assert.equal(store.getTask("d2").lastHolder, "node-b");
  assert.deepEqual(calls, ["d1", "d2"]);
});

test("pool mode keeps shared-pool behavior; unknown domain fails closed", async () => {
  const store = createWorkStore({ backend: "memory" });
  const calls = [];
  const executor = stubExecutor(calls);
  const nodeA = makeNode(store, "node-a", executor);
  const nodeB = makeNode(store, "node-b", executor);
  store.putNode({ nodeId: "node-a", heartbeatAt: T0 + MIN, capabilities: ["implement"], projects: ["facet"] });

  nodeA.setDomain({ id: "docs", mode: "pool", paths: ["docs/**"] }, { now: T0 });
  nodeA.declare(card("pool-card", { requires: { domain: "docs" } }), { now: T0 });
  const tickB = await nodeB.tick(T0 + 2 * MIN);
  assert.equal(tickB.settled.length, 1);
  assert.equal(store.getTask("pool-card").lastHolder, "node-b");

  // Missing domain record: nobody may claim until the seat is declared.
  nodeA.declare(card("mystery-card", { requires: { domain: "not-declared" } }), { now: T0 + 3 * MIN });
  const tickA = await nodeA.tick(T0 + 5 * MIN);
  assert.equal(tickA.settled.length, 0);
  const skip = tickA.skipped.find((item) => item.taskId === "mystery-card");
  assert.equal(skip.reason, "domain_unknown");
  assert.equal(store.getTask("mystery-card").state, "pending");
});

test("module path globs resolve to domains and scope gate rejects out-of-domain files", () => {
  assert.equal(matchDomainPath("packages/facet-kernel/**", "packages/facet-kernel/src/work.js"), true);
  assert.equal(matchDomainPath("packages/facet-kernel/**", "packages/facet-web/src/app.js"), false);
  assert.equal(matchDomainPath("docs/**/*.md", "docs/a/b.md"), true);
  assert.equal(matchDomainPath("docs/**/*.md", "docs/a/b.txt"), false);
  const domains = [
    { id: "kernel", paths: ["packages/facet-kernel/**"] },
    { id: "docs", paths: ["docs/**", "README.md"] },
  ];
  assert.deepEqual(domainsForPath(domains, "packages/facet-kernel/src/work.js").map((d) => d.id), ["kernel"]);
  assert.deepEqual(domainsForPath(domains, "README.md").map((d) => d.id), ["docs"]);

  const domain = { id: "kernel", paths: ["packages/facet-kernel/**", "test/facet-work-*.test.mjs"] };
  assert.equal(domainScopeVerdict(domain, ["packages/facet-kernel/src/work.js", "test/facet-work-domain.test.mjs"]).ok, true);
  const bad = domainScopeVerdict(domain, ["packages/facet-kernel/src/work.js", "lib/goal-loop-work-adapter.js"]);
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.outside, ["lib/goal-loop-work-adapter.js"]);
  // A domain with no path globs declares no module scope (routing only).
  assert.equal(domainScopeVerdict({ id: "fullstack", paths: [] }, ["anything/at/all.js"]).ok, true);
});

test("goal adapter: domain-routed card carries requires.domain without a round-robin node pin", () => {
  const goal = {
    goalId: "g-domain",
    status: "active",
    updatedAt: T0,
    contract: {
      schema: "goal-loop/1",
      goalId: "g-domain",
      title: "领域调度",
      objective: "验证 domain 模式下的工作卡不带固定节点 pin",
      definitionOfDone: ["卡片按领域虚拟归属调度"],
      nonGoals: [],
      candidates: [{ id: "c1", title: "实现", description: "实现领域归属", evidence: ["packages/facet-kernel/src/work.js"], value: 5, riskReduction: 4, cost: 2 }],
      standards: [],
      execution: { nodes: ["node-a", "node-b"] },
    },
  };
  const round = { roundId: "r-1", roundNumber: 1, candidateId: "c1", status: "local_converging", localAttempts: 1, ciRetries: 0, events: [] };
  const resolved = resolveGoalWorkConfig({
    goal,
    repoRoot: "/tmp",
    flags: { localCommand: "true", project: "facet", domain: "kernel" },
    env: {},
  });
  assert.equal(resolved.domain, "kernel");
  assert.equal(goalRoundNode(resolved, round), null, "domain-routed round has no up-front node pin");
  const config = { ...resolved, packsDirExists: false, allowedHarnesses: [], space: "tide" };
  const routed = buildGoalRoundWorkCard({ goal, round, config, now: T0 });
  assert.equal(routed.requires.domain, "kernel");
  assert.equal(routed.requires.node, undefined, "no round-robin node pin for a domain-routed card");
  assert.equal(routed.input.goalLoop.domain, "kernel");

  // Explicitly pinned goal: pin still rides along as the hard override.
  const pinned = buildGoalRoundWorkCard({ goal, round, config: { ...config, node: "node-a" }, now: T0 });
  assert.equal(pinned.requires.domain, "kernel");
  assert.equal(pinned.requires.node, "node-a");

  // No domain: historical round-robin node pin remains unchanged.
  const plain = buildGoalRoundWorkCard({ goal, round, config: { ...config, domain: null }, now: T0 });
  assert.equal(plain.requires.domain, undefined);
  assert.equal(plain.requires.node, "node-a");
});

function runWork(args, { env } = {}) {
  const logs = [];
  const errors = [];
  return workMain(args, {
    env: { FACET_WORK_STORE_BACKEND: "sqlite", ...env },
    log: (line) => logs.push(String(line)),
    logError: (line) => errors.push(String(line)),
  }).then((code) => ({ code, logs, errors }));
}

function lastJson(logs) {
  const lines = logs.join("\n").split("\n").map((line) => line.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (!lines[i].startsWith("{")) continue;
    try {
      return JSON.parse(lines[i]);
    } catch { /* keep scanning */ }
  }
  return null;
}

test("CLI: facet work domain set/assign/list/show/resolve/remove", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-work-domain-"));
  try {
    const set = await runWork([
      "domain", "set", "--root", root, "--id", "kernel", "--title", "FACET kernel",
      "--paths", "packages/facet-kernel/**,facet/cli/work-*.mjs",
      "--mode", "owner", "--owner", "node-a", "--members", "node-a2",
      "--reason", "initial seat",
    ]);
    assert.equal(set.code, 0, set.errors.join("\n"));
    const created = lastJson(set.logs);
    assert.equal(created.domain.id, "kernel");
    assert.equal(created.domain.ownerNode, "node-a");
    assert.deepEqual(created.domain.memberNodes, ["node-a2"]);
    assert.deepEqual(created.domain.paths, ["packages/facet-kernel/**", "facet/cli/work-*.mjs"]);

    const assign = await runWork(["domain", "assign", "kernel", "--root", root, "--owner", "node-b", "--reason", "handoff"]);
    assert.equal(assign.code, 0, assign.errors.join("\n"));
    assert.equal(lastJson(assign.logs).domain.ownerNode, "node-b");
    assert.equal(lastJson(assign.logs).domain.revision, 2);

    const show = await runWork(["domain", "show", "kernel", "--root", root]);
    assert.equal(show.code, 0, show.errors.join("\n"));
    assert.equal(lastJson(show.logs).domain.ownerNode, "node-b");
    assert.equal(lastJson(show.logs).domain.history.length, 2);

    const list = await runWork(["domain", "list", "--root", root]);
    assert.equal(list.code, 0, list.errors.join("\n"));
    assert.equal(lastJson(list.logs).count, 1);

    const resolve = await runWork(["domain", "resolve", "packages/facet-kernel/src/work.js", "--root", root]);
    assert.equal(resolve.code, 0, resolve.errors.join("\n"));
    assert.equal(lastJson(resolve.logs).count, 1);
    assert.equal(lastJson(resolve.logs).domain.id, "kernel");

    const unassign = await runWork(["domain", "assign", "kernel", "--root", root, "--owner", "none", "--members", "none"]);
    assert.equal(unassign.code, 0, unassign.errors.join("\n"));
    assert.equal(lastJson(unassign.logs).domain.ownerNode, null);
    assert.deepEqual(lastJson(unassign.logs).domain.memberNodes, []);

    const remove = await runWork(["domain", "remove", "kernel", "--root", root]);
    assert.equal(remove.code, 0, remove.errors.join("\n"));
    assert.equal(lastJson(remove.logs).removed, "kernel");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("postgres ledger trigger rejects an old bundle's raw lease insert for a domain card", { skip: PG_SKIP }, async () => {
  const { createSyncPgClient, parsePgUrl } = await import("../packages/facet-kernel/src/pg-wire.js");
  const store = createWorkStore({ url: PG_URL });
  const stamp = `${process.pid}-${Date.now()}`;
  const taskId = `domain-pg-task-${stamp}`;
  const domainId = `domain-pg-${stamp}`;
  const holderA = `domain-pg-a-${stamp}`;
  const holderB = `domain-pg-b-${stamp}`;
  const config = parsePgUrl(PG_URL);
  let raw;
  try {
    const owner = createWorkEngine({ store, node: holderA, capabilities: ["implement"], projects: { facet: "/tmp/facet" }, executors: [stubExecutor([])] });
    owner.setDomain({ id: domainId, mode: "owner", ownerNode: holderA, paths: [] }, { now: Date.now() });
    store.putNode({ nodeId: holderA, heartbeatAt: Date.now(), capabilities: ["implement"], projects: ["facet"] });
    owner.declare(card(taskId, { requires: { domain: domainId } }), { now: Date.now() - MIN });

    raw = createSyncPgClient(PG_URL);
    if (config.schema) raw.exec(`SET search_path TO ${config.schema}`);
    const privileges = raw.query(`SELECT
      (SELECT tableowner FROM pg_tables WHERE schemaname = current_schema() AND tablename = 'work_domains') AS domain_owner,
      (SELECT tableowner FROM pg_tables WHERE schemaname = current_schema() AND tablename = 'work_tasks') AS task_owner,
      (SELECT count(*)::int FROM (
        SELECT DISTINCT t.grantee, t.privilege_type
          FROM information_schema.role_table_grants t
          WHERE t.table_schema = current_schema()
            AND t.table_name = 'work_tasks'
            AND t.grantee <> (SELECT tableowner FROM pg_tables WHERE schemaname = current_schema() AND tablename = 'work_tasks')
            AND t.privilege_type IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE')
        EXCEPT
        SELECT DISTINCT d.grantee, d.privilege_type
          FROM information_schema.role_table_grants d
          WHERE d.table_schema = current_schema()
            AND d.table_name = 'work_domains'
      ) missing
      ) AS missing_grants`).rows[0];
    assert.equal(privileges.domain_owner, privileges.task_owner, "work_domains owner must match work_tasks owner");
    assert.equal(Number(privileges.missing_grants), 0, "work_domains must mirror work_tasks grants for fleet workers");
    const sql = `INSERT INTO work_leases AS l (kind, key, holder, acquired_at, renewed_at, expires_at, generation)
      VALUES ('task', $1, $2, 1, 1, 9999999999999, 0)
      ON CONFLICT (kind, key) DO UPDATE SET holder = EXCLUDED.holder, expires_at = EXCLUDED.expires_at
      WHERE l.expires_at <= 1 RETURNING l.*`;
    assert.throws(
      () => raw.query(sql, [taskId, holderB]),
      (err) => /DOMAIN_NOT_OWNER/.test(String(err?.message || "")),
      "the ledger trigger must reject the old bundle's raw lease insert for a non-owner",
    );
    assert.equal(store.getLease("task", taskId), null);
  } finally {
    try { if (raw) raw.close(); } catch { /* best effort */ }
    try { store.deleteTask(taskId); } catch { /* cleanup */ }
    try { store.deleteDomain(domainId); } catch { /* cleanup */ }
    try { store.deleteNode(holderA); } catch { /* cleanup */ }
    store.close();
  }
});
