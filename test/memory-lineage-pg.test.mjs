// Real PG + HTTP + CLI tests for memory lineage & cross-harness provenance:
// · transfer + conflict accept_source chain yields supersede/transfer/conflict edges
// · inserted transfer entry exposes external origin; merge/keep conflicts stay attached
// · list summary / compact chains, tenant isolation, anomalies clean on real data
// · HTTP lineage list + entry lineage + 404/cross-tenant + overview.memory.lineage
// · CLI memory lineage / lineages
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { registerHarnessRoutes } from "../facet/harness-routes.js";
import { createHarnessLayerStore } from "../lib/harness-layer-store.js";
import { resolveWorkNarrativePgUrl } from "../lib/work-narrative-store.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const FACET_CLI = path.join(ROOT, "facet", "cli", "facet.js");
const pgUrl = resolveWorkNarrativePgUrl({ env: process.env });
const skip = !process.env.TIDE_ALLOW_PG_IN_TESTS || !pgUrl ? "TIDE_ALLOW_PG_IN_TESTS=1 + shared PG required" : false;
const T0 = Date.UTC(2026, 11, 27, 0, 10, 0);

function stamp() {
  return `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
}

function makeStore() {
  return createHarnessLayerStore({ env: { ...process.env, FACET_NARRATIVE_DATABASE_URL: pgUrl, TIDE_ALLOW_PG_IN_TESTS: "1" } });
}

function runSpec(args, env = {}) {
  const res = spawnSync(process.execPath, [FACET_CLI, "spec", ...args], {
    cwd: ROOT,
    env: { ...process.env, FACET_NARRATIVE_DATABASE_URL: pgUrl, TIDE_ALLOW_PG_IN_TESTS: "1", ...env },
    encoding: "utf8",
    timeout: 120_000,
  });
  assert.equal(res.status, 0, `facet spec ${args.join(" ")}\nstdout=${res.stdout}\nstderr=${res.stderr}`);
  const line = String(res.stdout ?? "").trim().split("\n").filter(Boolean).pop();
  return JSON.parse(line);
}

async function startApp() {
  const app = express();
  app.use(express.json({ limit: "2mb" }));
  const resolveUser = (req) => {
    if (!req.headers["x-test-user"]) return null;
    return { email: req.headers["x-test-user"], tenantId: String(req.headers["x-test-tenant"] || "default") };
  };
  registerHarnessRoutes(app, {
    resolveUser,
    env: { ...process.env, FACET_WORKSPACE_ROOT: ROOT },
    contractRoot: ROOT,
    now: () => Date.now(),
  });
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

test("memory lineage PG + HTTP + CLI: provenance graph across transfer, conflict resolution and harnesses", { skip }, async () => {
  const tag = stamp();
  const tenantId = `memln-${tag}`;
  const otherTenant = `memln-other-${tag}`;
  const projectId = `proj-${tag}`;
  const srcScope = `task:ln-src-${tag}`;
  const dstScope = `task:ln-dst-${tag}`;
  const store = makeStore();
  await store.ensureSchema();
  const seed = async (scope, subject, title, body, opts = {}) => {
    const out = await store.writeMemoryCandidate({
      tenantId,
      projectId,
      scope,
      kind: opts.kind ?? "decision",
      subject,
      title,
      body,
      confidence: 0.8,
      evidenceRefs: opts.evidenceRefs ?? [`ev:${subject}:${tag}`],
      tags: opts.tags ?? ["lineage", subject],
      source: opts.source ?? { harness: "doubao-acp", role: "architect", agentId: "agent-1" },
    }, { autoAccept: true, actor: "seed", nowMs: T0 });
    return out.entry;
  };
  let app = null;
  try {
    // Source harness (doubao-acp): three conflicting rules + one brand new rule.
    await seed(srcScope, "rule-a", "Source Rule A", "Source body A from doubao-acp.", { evidenceRefs: [`ev:src:a1:${tag}`, `ev:src:a2:${tag}`] });
    await seed(srcScope, "rule-b", "Source Rule B", "Source body B from doubao-acp.");
    await seed(srcScope, "rule-c", "Source Rule C", "Source body C from doubao-acp.");
    const sNew = await seed(srcScope, "rule-new", "Source Rule New", "Brand new body from doubao-acp.");
    const bundle = (await store.exportMemoryTransfer({ tenantId, projectId, scope: srcScope, harness: "doubao-acp", note: `lineage ${tag}`, nowMs: T0 + 100 })).bundle;
    assert.equal(bundle.summary.items, 4);

    // Target harness (doubao-cdp): active rule-a/b/c with different content.
    const tA = await seed(dstScope, "rule-a", "Target Rule A", "Target body A from doubao-cdp.", { source: { harness: "doubao-cdp", role: "reviewer" } });
    const tB = await seed(dstScope, "rule-b", "Target Rule B", "Target body B from doubao-cdp.", { source: { harness: "doubao-cdp", role: "reviewer" } });
    const tC = await seed(dstScope, "rule-c", "Target Rule C", "Target body C from doubao-cdp.", { source: { harness: "doubao-cdp", role: "reviewer" } });

    const applied = await store.runMemoryTransferImport({
      tenantId, projectId, scope: dstScope, bundle, apply: true, actor: "importer", note: "apply", nowMs: T0 + 200,
    });
    assert.equal(applied.summary.conflict, 3);
    assert.equal(applied.summary.insert, 1);
    const conflicts = await store.listMemoryConflicts({ tenantId, status: "open" });
    assert.equal(conflicts.length, 3);
    const bySubject = Object.fromEntries(conflicts.map((c) => [c.sourceItem.subject, c]));
    const insertedItem = applied.items.find((i) => i.action === "insert");
    assert.ok(/^me:/.test(insertedItem.entryId));

    // accept_source → supersede old target + new active imported entry.
    const accepted = await store.resolveMemoryConflict(bySubject["rule-a"].conflictId, {
      tenantId, action: "accept_source", actor: "owner@local", note: "accept for lineage", nowMs: T0 + 300,
    });
    assert.equal(accepted.action, "accept_source");
    assert.equal(accepted.conflict.status, "resolved");
    // merge_evidence → no new entry, evidence merged on target.
    const merged = await store.resolveMemoryConflict(bySubject["rule-b"].conflictId, {
      tenantId, action: "merge_evidence", actor: "owner@local", note: "merge for lineage", nowMs: T0 + 400,
    });
    assert.equal(merged.resultEntryId, tB.entryId);
    // rule-c conflict stays open on purpose.

    // 1. Accepted chain: old target (doubao-cdp, superseded) → imported entry (doubao-acp, active)
    const lineage = await store.getMemoryLineage(accepted.resultEntryId, { tenantId });
    assert.equal(lineage.schema, "memory-lineage/1");
    assert.equal(lineage.subject, "rule-a");
    assert.equal(lineage.addressKey, tA.addressKey);
    assert.deepEqual(lineage.chain, [tA.entryId, accepted.resultEntryId]);
    assert.equal(lineage.headEntryId, accepted.resultEntryId);
    assert.equal(lineage.hops, 1);
    assert.equal(lineage.crossHarness, true);
    assert.deepEqual(lineage.harnesses, ["doubao-cdp", "doubao-acp"]);
    assert.equal(lineage.origin.kind, "local");
    assert.equal(lineage.origin.entryId, tA.entryId);
    assert.equal(lineage.stats.nodes, 2);
    assert.equal(lineage.stats.active, 1);
    assert.equal(lineage.stats.superseded, 1);
    assert.equal(lineage.stats.transferredEntries, 1);
    assert.equal(lineage.stats.conflictResolutions, 1);
    assert.equal(lineage.stats.anomalies, 0);
    assert.deepEqual(lineage.anomalies, []);
    const edgeKinds = lineage.edges.map((e) => e.kind).sort();
    assert.deepEqual(edgeKinds, ["conflict_resolution", "supersede", "transfer"]);
    const transferEdge = lineage.edges.find((e) => e.kind === "transfer");
    assert.equal(transferEdge.bundleId, bundle.bundleId);
    assert.equal(transferEdge.from, bySubject["rule-a"].sourceEntryId);
    assert.equal(transferEdge.to, accepted.resultEntryId);
    assert.equal(transferEdge.external, true);
    const headNode = lineage.nodes.find((n) => n.entryId === accepted.resultEntryId);
    assert.equal(headNode.imported, true);
    assert.equal(headNode.sourceHarness, "doubao-acp");
    assert.equal(headNode.resolvedConflicts.length, 1);
    assert.equal(headNode.resolvedConflicts[0].action, "accept_source");
    assert.equal(headNode.resolvedConflicts[0].actor, "owner@local");
    assert.equal(lineage.conflicts.length, 1);
    assert.equal(lineage.conflicts[0].status, "resolved");
    assert.equal(lineage.conflicts[0].action, "accept_source");

    // Old entry resolves to the same chain; focus is explicit.
    const oldLineage = await store.getMemoryLineage(tA.entryId, { tenantId });
    assert.equal(oldLineage.lineageId, lineage.lineageId);
    assert.equal(oldLineage.focusEntryId, tA.entryId);
    assert.equal(oldLineage.headEntryId, accepted.resultEntryId);

    // 2. Inserted imported entry: external origin, transfer run present, no conflict.
    const importedLineage = await store.getMemoryLineage(insertedItem.entryId, { tenantId });
    assert.equal(importedLineage.origin.kind, "transfer");
    assert.equal(importedLineage.origin.external, true);
    assert.equal(importedLineage.origin.entryId, sNew.entryId);
    assert.equal(importedLineage.origin.harness, "doubao-acp");
    assert.equal(importedLineage.origin.bundleId, bundle.bundleId);
    assert.equal(importedLineage.hops, 0);
    assert.equal(importedLineage.stats.transferredEntries, 1);
    assert.equal(importedLineage.anomalies.length, 0);
    assert.equal(importedLineage.edges.some((e) => e.kind === "transfer" && e.external === true), true);

    // 3. Merge chain keeps local origin, attaches merge resolution, no cross harness entry.
    const mergeLineage = await store.getMemoryLineage(tB.entryId, { tenantId });
    assert.deepEqual(mergeLineage.chain, [tB.entryId]);
    assert.equal(mergeLineage.crossHarness, false);
    assert.equal(mergeLineage.stats.conflictResolutions, 1);
    assert.equal(mergeLineage.nodes[0].resolvedConflicts[0].action, "merge_evidence");
    assert.equal(mergeLineage.conflicts[0].action, "merge_evidence");

    // 4. Open conflict still visible on rule-c lineage.
    const openLineage = await store.getMemoryLineage(tC.entryId, { tenantId });
    assert.equal(openLineage.stats.openConflicts, 1);
    assert.equal(openLineage.conflicts[0].status, "open");

    // 5. List + summary over the tenant/project.
    const list = await store.listMemoryLineages({ tenantId, projectId, scope: dstScope, limit: 10 });
    assert.equal(list.schema, "memory-lineage-list/1");
    assert.equal(list.total, 4);
    assert.equal(list.summary.schema, "memory-lineage-summary/1");
    assert.equal(list.summary.chains, 4);
    assert.equal(list.summary.entries, 5);
    assert.equal(list.summary.active, 4);
    assert.equal(list.summary.superseded, 1);
    assert.equal(list.summary.transferredEntries, 2);
    assert.equal(list.summary.crossHarnessChains, 1);
    assert.equal(list.summary.conflictChains, 3);
    assert.equal(list.summary.resolvedConflicts, 2);
    assert.equal(list.summary.openConflicts, 1);
    assert.equal(list.summary.anomalies, 0);
    assert.equal(list.summary.byOriginHarness["doubao-cdp"], 3);
    assert.equal(list.summary.byOriginHarness["doubao-acp"], 1);
    assert.equal(list.summary.maxHops, 1);
    assert.equal(list.chains.length, 4);
    const listedA = list.chains.find((c) => c.subject === "rule-a");
    assert.equal(listedA.headEntryId, accepted.resultEntryId);
    assert.equal(listedA.headTitle, "Source Rule A");
    assert.equal(listedA.headStatus, "active");
    assert.equal(listedA.headHarness, "doubao-acp");
    assert.equal(listedA.crossHarness, true);
    assert.equal(listedA.chain.length, 2);
    assert.equal(listedA.chain[1].imported, true);
    assert.equal(listedA.conflicts[0].action, "accept_source");

    // Tenant isolation: other tenant sees nothing; cross-tenant entry returns null.
    const otherList = await store.listMemoryLineages({ tenantId: otherTenant, projectId, scope: dstScope, limit: 10 });
    assert.equal(otherList.total, 0);
    assert.equal(otherList.summary.chains, 0);
    assert.equal(await store.getMemoryLineage(accepted.resultEntryId, { tenantId: otherTenant }), null);
    assert.equal(await store.getMemoryLineage("me:does-not-exist", { tenantId }), null);

    // 6. HTTP faces.
    app = await startApp();
    const anon = await fetch(`${app.base}/api/harness/memory/lineage?tenantId=${tenantId}&projectId=${projectId}`);
    assert.equal(anon.status, 401);
    const headers = { "content-type": "application/json", "x-test-user": "lin-test@local", "x-test-tenant": tenantId };
    const listRes = await fetch(`${app.base}/api/harness/memory/lineage?tenantId=${tenantId}&projectId=${projectId}&scope=${encodeURIComponent(dstScope)}&limit=10`, { headers });
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    assert.equal(listJson.ok, true);
    assert.equal(listJson.schema, "harness-layer-api/1");
    assert.equal(listJson.total, 4);
    assert.equal(listJson.summary.anomalies, 0);
    assert.equal(listJson.chains.length, 4);

    const entryRes = await fetch(`${app.base}/api/harness/memory/entries/${encodeURIComponent(accepted.resultEntryId)}/lineage?tenantId=${tenantId}`, { headers });
    assert.equal(entryRes.status, 200);
    const entryJson = await entryRes.json();
    assert.equal(entryJson.lineage.schema, "memory-lineage/1");
    assert.equal(entryJson.lineage.focusEntryId, accepted.resultEntryId);
    assert.equal(entryJson.lineage.chain.length, 2);
    assert.equal(entryJson.lineage.crossHarness, true);

    const unknownRes = await fetch(`${app.base}/api/harness/memory/entries/me:unknown/lineage?tenantId=${tenantId}`, { headers });
    assert.equal(unknownRes.status, 404);
    assert.equal((await unknownRes.json()).error, "MEMORY_LINEAGE_ENTRY_NOT_FOUND");

    const otherHeaders = { ...headers, "x-test-user": "other@local", "x-test-tenant": otherTenant };
    const crossRes = await fetch(`${app.base}/api/harness/memory/entries/${encodeURIComponent(accepted.resultEntryId)}/lineage?tenantId=${otherTenant}`, { headers: otherHeaders });
    assert.equal(crossRes.status, 404);
    assert.equal((await crossRes.json()).error, "MEMORY_LINEAGE_ENTRY_NOT_FOUND");

    const overview = await (await fetch(`${app.base}/api/harness/overview?tenantId=${tenantId}&projectId=${projectId}&scope=${encodeURIComponent(dstScope)}`, { headers })).json();
    assert.equal(overview.ok, true);
    const lineageOverview = overview.memory.lineage;
    assert.equal(lineageOverview.schema, "memory-lineage-summary/1");
    assert.equal(lineageOverview.summary.chains, 4);
    assert.equal(lineageOverview.summary.crossHarnessChains, 1);
    assert.equal(lineageOverview.summary.transferredEntries, 2);
    assert.equal(lineageOverview.summary.anomalies, 0);
    assert.equal(lineageOverview.total, 4);
    assert.equal(lineageOverview.recent.length, 4);
    assert.equal(lineageOverview.recent.some((c) => c.subject === "rule-a" && c.headHarness === "doubao-acp"), true);
    assert.deepEqual(lineageOverview.anomalies, []);

    // 7. CLI faces.
    const cliLineage = runSpec(["memory", "lineage", "--id", accepted.resultEntryId, "--tenant", tenantId]);
    assert.equal(cliLineage.ok, true);
    assert.equal(cliLineage.lineage.schema, "memory-lineage/1");
    assert.equal(cliLineage.lineage.focusEntryId, accepted.resultEntryId);
    assert.equal(cliLineage.lineage.crossHarness, true);
    assert.equal(cliLineage.lineage.chain.length, 2);
    const cliList = runSpec(["memory", "lineages", "--tenant", tenantId, "--project", projectId, "--scope", dstScope, "--limit", "10"]);
    assert.equal(cliList.ok, true);
    assert.equal(cliList.schema, "harness-layer-cli/1");
    assert.equal(cliList.lineageListSchema, "memory-lineage-list/1");
    assert.equal(cliList.total, 4);
    assert.equal(cliList.summary.crossHarnessChains, 1);
    assert.equal(cliList.summary.anomalies, 0);
    assert.equal(cliList.chains.length, 4);

    const badCli = spawnSync(process.execPath, [FACET_CLI, "spec", "memory", "lineage", "--tenant", tenantId], {
      cwd: ROOT, env: { ...process.env, FACET_NARRATIVE_DATABASE_URL: pgUrl, TIDE_ALLOW_PG_IN_TESTS: "1" }, encoding: "utf8", timeout: 120_000,
    });
    assert.equal(badCli.status, 2);
    assert.equal(String(badCli.stdout + badCli.stderr).includes("USAGE"), true);
  } finally {
    if (app) app.server.close();
    await store.close();
  }
});