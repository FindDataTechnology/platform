// Real PG + HTTP + CLI tests for memory transfer conflict inbox:
// · conflicts are persisted only on explicit import apply (skip policy), with
//   durable snapshots of both sides, deterministic ids and idempotent replay
// · explicit resolutions keep_target / merge_evidence / accept_source
//   (supersede old active + transfer/conflict provenance), fail-closed stale
//   targets and already-resolved conflicts
// · HTTP conflicts list/detail/resolve, overview.memory.conflicts, CLI
//   conflicts / conflict / conflict-resolve, tenant isolation
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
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
const T0 = Date.UTC(2026, 11, 26, 22, 0, 0);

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

function makeSeeder(store, tenantId, projectId, tag) {
  return async (scope, subject, title, body, opts = {}) => {
    const out = await store.writeMemoryCandidate({
      tenantId,
      projectId,
      scope,
      kind: opts.kind ?? "decision",
      subject,
      title,
      body,
      confidence: opts.confidence ?? 0.8,
      evidenceRefs: opts.evidenceRefs ?? [`ev:${subject}:${tag}`],
      tags: opts.tags ?? ["transfer", subject],
      source: opts.source ?? { harness: "doubao-acp", role: "architect", changeId: "chg-conflict", agentId: "agent-1" },
    }, { autoAccept: true, actor: "seed", nowMs: T0 - 5000 });
    return out.entry;
  };
}

test("memory conflict PG store: durable inbox, idempotent replay, explicit keep/merge/accept, stale targets", { skip }, async () => {
  const tag = stamp();
  const tenantId = `memcf-${tag}`;
  const otherTenant = `memcf-other-${tag}`;
  const projectId = `proj-${tag}`;
  const srcScope = `task:cf-src-${tag}`;
  const dstScope = `task:cf-dst-${tag}`;
  const store = makeStore();
  await store.ensureSchema();
  const seed = makeSeeder(store, tenantId, projectId, tag);
  try {
    // Source bundle: 4 active entries, each with distinct content from target.
    const sA = await seed(srcScope, "rule-a", "Source Rule A", "Source body for rule A from doubao-acp.", { evidenceRefs: [`ev:src:a1:${tag}`, `ev:src:a2:${tag}`] });
    await seed(srcScope, "rule-b", "Source Rule B", "Source body for rule B from doubao-acp.", { evidenceRefs: [`ev:src:b1:${tag}`, `ev:src:b2:${tag}`] });
    const sC = await seed(srcScope, "rule-c", "Source Rule C", "Source body for rule C from doubao-acp.", { kind: "fact", confidence: 0.71 });
    await seed(srcScope, "rule-new", "Source Rule New", "Source body for brand new rule from doubao-acp.");
    const bundle = (await store.exportMemoryTransfer({ tenantId, projectId, scope: srcScope, harness: "doubao-acp", note: `conflict handoff ${tag}`, nowMs: T0 })).bundle;
    assert.equal(bundle.summary.items, 4);

    // Target address already has active versions of rule-a/b/c with different content.
    const tA = await seed(dstScope, "rule-a", "Target Rule A", "Target body for rule A in doubao-cdp.", { evidenceRefs: [`ev:tgt:a:${tag}`], tags: ["target", "rule-a"], source: { harness: "doubao-cdp", role: "reviewer" } });
    const tB = await seed(dstScope, "rule-b", "Target Rule B", "Target body for rule B in doubao-cdp.", { evidenceRefs: [`ev:tgt:b:${tag}`], tags: ["target", "rule-b"], source: { harness: "doubao-cdp", role: "reviewer" } });
    const tC = await seed(dstScope, "rule-c", "Target Rule C", "Target body for rule C in doubao-cdp.", { evidenceRefs: [`ev:tgt:c:${tag}`], tags: ["target", "rule-c"], source: { harness: "doubao-cdp", role: "reviewer" } });
    await store.recordMemoryFeedback({ entryId: tA.entryId, outcome: "success" });
    await store.recordMemoryFeedback({ entryId: tA.entryId, outcome: "used" });

    // Dry-run: conflicts are planned but neither entries nor conflict rows are created.
    const dry = await store.runMemoryTransferImport({ tenantId, projectId, scope: dstScope, bundle, apply: false, actor: "importer", note: "dry", nowMs: T0 + 100 });
    assert.equal(dry.summary.conflict, 3);
    assert.equal(dry.summary.insert, 1);
    assert.equal(dry.summary.applied, 0);
    assert.equal(dry.items.filter((i) => i.action === "conflict").length, 3);
    assert.equal(dry.items.every((i) => i.conflictId === null), true);
    assert.equal((await store.listMemoryConflicts({ tenantId, status: "all" })).length, 0);

    // Explicit apply (skip policy): 3 conflicts persisted, new item inserted, target entries untouched.
    const applied = await store.runMemoryTransferImport({ tenantId, projectId, scope: dstScope, bundle, apply: true, actor: "importer", note: "apply", nowMs: T0 + 200 });
    assert.equal(applied.summary.conflict, 3);
    assert.equal(applied.summary.insert, 1);
    assert.equal(applied.summary.applied, 1);
    const conflictItems = applied.items.filter((i) => i.action === "conflict");
    assert.equal(conflictItems.length, 3);
    assert.equal(conflictItems.every((i) => i.applied === false && /^mcf:/.test(i.conflictId || "")), true);
    assert.equal(applied.items.find((i) => i.action === "insert").conflictId, null);
    const conflicts = await store.listMemoryConflicts({ tenantId, status: "open" });
    assert.equal(conflicts.length, 3);
    assert.equal(conflicts.every((c) => c.schema === "memory-conflict/1" && c.status === "open" && c.resolution === null), true);
    const bySubject = Object.fromEntries(conflicts.map((c) => [c.sourceItem.subject, c]));
    assert.equal(bySubject["rule-a"].sourceEntryId, sA.entryId);
    assert.equal(bySubject["rule-a"].targetEntryId, tA.entryId);
    assert.equal(bySubject["rule-a"].source.harness, "doubao-acp");
    assert.equal(bySubject["rule-a"].source.tenantId, tenantId);
    assert.equal(bySubject["rule-a"].source.scope, srcScope);
    assert.equal(bySubject["rule-a"].targetSnapshot.title, "Target Rule A");
    assert.equal(bySubject["rule-a"].targetSnapshot.body, "Target body for rule A in doubao-cdp.");
    assert.equal(bySubject["rule-a"].sourceItem.title, "Source Rule A");
    assert.deepEqual(bySubject["rule-a"].sourceItem.evidenceRefs, [`ev:src:a1:${tag}`, `ev:src:a2:${tag}`]);
    assert.equal(bySubject["rule-a"].runId, applied.runId);
    assert.equal(bySubject["rule-a"].bundleId, bundle.bundleId);
    assert.equal(bySubject["rule-a"].bundleDigest, bundle.digest);
    assert.equal(bySubject["rule-a"].addressKey, tA.addressKey);
    // Target entries unchanged (counters preserved), new entry inserted.
    const afterApply = Object.fromEntries((await store.listMemoryEntries({ tenantId, projectId, scope: dstScope, status: null })).map((e) => [e.entryId, e]));
    assert.equal(afterApply[tA.entryId].status, "active");
    assert.equal(afterApply[tA.entryId].title, "Target Rule A");
    assert.equal(afterApply[tA.entryId].usedCount, 1);
    assert.equal(afterApply[tA.entryId].successCount, 1);
    assert.equal(afterApply[tA.entryId].contentHash, bySubject["rule-a"].targetContentHash);
    assert.equal(Object.values(afterApply).filter((e) => e.subject === "rule-new" && e.status === "active").length, 1);

    // Replay same run -> duplicate, same conflict ids, conflict rows not duplicated.
    const replay = await store.runMemoryTransferImport({ tenantId, projectId, scope: dstScope, bundle, apply: true, actor: "importer", note: "apply", nowMs: T0 + 200, runId: applied.runId });
    assert.equal(replay.duplicate, true);
    assert.equal(replay.runId, applied.runId);
    assert.equal((await store.listMemoryConflicts({ tenantId, status: "all" })).length, 3);
    // Re-import same bundle as a new run -> same deterministic conflict ids, ON CONFLICT keeps one row each.
    const again = await store.runMemoryTransferImport({ tenantId, projectId, scope: dstScope, bundle, apply: true, actor: "importer", note: "again", nowMs: T0 + 300 });
    assert.notEqual(again.runId, applied.runId);
    assert.equal(again.summary.conflict, 3);
    assert.equal(again.summary.duplicate, 1);
    const sameIds = again.items.filter((i) => i.action === "conflict").map((i) => i.conflictId).sort();
    assert.deepEqual(sameIds, conflictItems.map((i) => i.conflictId).sort());
    assert.equal((await store.listMemoryConflicts({ tenantId, status: "all" })).length, 3);
    assert.equal((await store.listMemoryConflicts({ tenantId, runId: applied.runId, status: "all" })).length, 3);
    assert.equal((await store.listMemoryConflicts({ tenantId, runId: again.runId, status: "all" })).length, 0);

    // Cross-tenant isolation.
    assert.equal((await store.getMemoryConflict(bySubject["rule-a"].conflictId, { tenantId: otherTenant })), null);
    assert.equal((await store.listMemoryConflicts({ tenantId: otherTenant, status: "all" })).length, 0);
    await assert.rejects(
      () => store.resolveMemoryConflict(bySubject["rule-a"].conflictId, { tenantId: otherTenant, action: "keep_target" }),
      (e) => e.code === "MEMORY_CONFLICT_NOT_FOUND",
    );
    await assert.rejects(
      () => store.resolveMemoryConflict("mcf:does-not-exist", { tenantId, action: "keep_target" }),
      (e) => e.code === "MEMORY_CONFLICT_NOT_FOUND",
    );

    // 1) keep_target: target untouched, conflict resolved with resolution audit.
    const tAbeforeKeep = await store.getMemoryEntry(tA.entryId);
    const keep = await store.resolveMemoryConflict(bySubject["rule-a"].conflictId, {
      tenantId, action: "keep", actor: "owner@local", note: "target remains canonical", nowMs: T0 + 1000,
    });
    assert.equal(keep.schema, "memory-conflict-resolution/1");
    assert.equal(keep.conflictId, bySubject["rule-a"].conflictId);
    assert.equal(keep.action, "keep_target");
    assert.equal(keep.actor, "owner@local");
    assert.equal(keep.note, "target remains canonical");
    assert.equal(keep.resultEntryId, tA.entryId);
    assert.equal(keep.resolutionId.startsWith("mcr:"), true);
    assert.equal(keep.conflict.status, "resolved");
    assert.equal(keep.conflict.resolution.action, "keep_target");
    assert.equal(keep.conflict.resolution.actor, "owner@local");
    assert.equal(keep.conflict.resolution.at, T0 + 1000);
    assert.deepEqual(keep.supersedeEntryIds, []);
    const tAafter = await store.getMemoryEntry(tA.entryId);
    assert.equal(tAafter.status, "active");
    assert.equal(tAafter.title, "Target Rule A");
    assert.equal(tAafter.usedCount, 1);
    assert.equal(tAafter.updatedAt, tAbeforeKeep.updatedAt);
    assert.equal(tAafter.evidenceRefs.length, tAbeforeKeep.evidenceRefs.length);
    await assert.rejects(
      () => store.resolveMemoryConflict(bySubject["rule-a"].conflictId, { tenantId, action: "merge_evidence" }),
      (e) => e.code === "MEMORY_CONFLICT_ALREADY_RESOLVED",
    );

    // 2) merge_evidence: content/title/body/hash preserved, evidence + tags unioned.
    const tBbefore = await store.getMemoryEntry(tB.entryId);
    const merge = await store.resolveMemoryConflict(bySubject["rule-b"].conflictId, {
      tenantId, action: "merge", actor: "reviewer@local", note: "keep target but absorb evidence", nowMs: T0 + 1100,
    });
    assert.equal(merge.action, "merge_evidence");
    assert.equal(merge.resultEntryId, tB.entryId);
    assert.deepEqual(merge.addedEvidenceRefs, [`ev:src:b1:${tag}`, `ev:src:b2:${tag}`]);
    assert.deepEqual(merge.addedTags, ["transfer"]);
    const tBafter = await store.getMemoryEntry(tB.entryId);
    assert.equal(tBafter.status, "active");
    assert.equal(tBafter.title, tBbefore.title);
    assert.equal(tBafter.body, tBbefore.body);
    assert.equal(tBafter.contentHash, tBbefore.contentHash);
    assert.equal(tBafter.updatedAt, T0 + 1100);
    assert.deepEqual(tBafter.evidenceRefs, [`ev:tgt:b:${tag}`, `ev:src:b1:${tag}`, `ev:src:b2:${tag}`]);
    assert.deepEqual(tBafter.tags, ["target", "rule-b", "transfer"]);
    assert.equal(merge.conflict.resolution.action, "merge_evidence");
    assert.deepEqual(merge.conflict.resolution.details.addedEvidenceRefs, [`ev:src:b1:${tag}`, `ev:src:b2:${tag}`]);
    // No extra entries were created by merge.
    assert.equal(Object.values(afterApply).filter((e) => e.subject === "rule-b").length, 1);
    assert.equal((await store.listMemoryEntries({ tenantId, projectId, scope: dstScope, status: null })).filter((e) => e.subject === "rule-b").length, 1);

    // 3) accept_source: old active target superseded, new active entry with reset runtime state
    // and transfer + conflict provenance.
    const accept = await store.resolveMemoryConflict(bySubject["rule-c"].conflictId, {
      tenantId, action: "accept", actor: "owner@local", note: "source wins", nowMs: T0 + 1200,
    });
    assert.equal(accept.action, "accept_source");
    assert.notEqual(accept.resultEntryId, tC.entryId);
    assert.deepEqual(accept.supersedeEntryIds, [tC.entryId]);
    const newC = await store.getMemoryEntry(accept.resultEntryId);
    assert.equal(newC.status, "active");
    assert.equal(newC.subject, "rule-c");
    assert.equal(newC.kind, "fact");
    assert.equal(newC.title, "Source Rule C");
    assert.equal(newC.body, "Source body for rule C from doubao-acp.");
    assert.equal(newC.usedCount, 0);
    assert.equal(newC.successCount, 0);
    assert.equal(newC.contradictedCount, 0);
    assert.equal(newC.pinned, false);
    assert.deepEqual(newC.supersedes, [tC.entryId]);
    assert.equal(newC.source.harness, "doubao-acp");
    assert.deepEqual(newC.source.transfer, {
      bundleId: bundle.bundleId,
      bundleDigest: bundle.digest,
      fromEntryId: sC.entryId,
      from: { tenantId, projectId, scope: srcScope, harness: "doubao-acp" },
      importedAt: T0 + 1200,
      conflictId: bySubject["rule-c"].conflictId,
      resolvedBy: "owner@local",
    });
    assert.equal((await store.getMemoryEntry(tC.entryId)).status, "superseded");
    assert.equal(accept.conflict.resolution.resultEntryId, newC.entryId);
    assert.equal((await store.listMemoryConflicts({ tenantId, status: "open" })).length, 0);
    assert.equal((await store.listMemoryConflicts({ tenantId, status: "resolved" })).length, 3);
    assert.equal((await store.listMemoryConflicts({ tenantId, status: "all" })).length, 3);
    await assert.rejects(
      () => store.listMemoryConflicts({ tenantId, status: "bogus" }),
      (e) => e.code === "MEMORY_CONFLICT_STATUS_INVALID",
    );

    // Stale targets: conflict exists, then target is superseded by another accepted candidate.
    const staleScope = `task:cf-stale-${tag}`;
    const staleDst = `task:cf-stale-dst-${tag}`;
    await seed(staleScope, "rule-stale", "Source Stale", "Source body for stale target test.");
    const staleBundle = (await store.exportMemoryTransfer({ tenantId, projectId, scope: staleScope, harness: "doubao-acp", note: "stale bundle", nowMs: T0 + 2000 })).bundle;
    const staleTarget = await seed(staleDst, "rule-stale", "Target Stale", "Target body that will be superseded.", { source: { harness: "doubao-cdp", role: "reviewer" } });
    const staleRun = await store.runMemoryTransferImport({ tenantId, projectId, scope: staleDst, bundle: staleBundle, apply: true, actor: "importer", note: "stale conflict", nowMs: T0 + 2100 });
    const staleConflict = (await store.listMemoryConflicts({ tenantId, scope: staleDst, status: "open" }))[0];
    assert.equal(staleRun.summary.conflict, 1);
    assert.equal(staleConflict.targetEntryId, staleTarget.entryId);
    await seed(staleDst, "rule-stale", "Replacement Target", "A newer active target replaced the snapshotted one.", { source: { harness: "doubao-cdp", role: "reviewer" } });
    assert.equal((await store.getMemoryEntry(staleTarget.entryId)).status, "superseded");
    await assert.rejects(
      () => store.resolveMemoryConflict(staleConflict.conflictId, { tenantId, action: "merge_evidence", actor: "owner@local", nowMs: T0 + 2200 }),
      (e) => e.code === "MEMORY_CONFLICT_TARGET_STALE",
    );
    const stillOpen = await store.getMemoryConflict(staleConflict.conflictId, { tenantId });
    assert.equal(stillOpen.status, "open");
    assert.equal(stillOpen.resolution, null);
  } finally {
    await store.close();
  }
});

test("memory conflict HTTP + CLI + overview surface (real PG)", { skip }, async () => {
  const tag = stamp();
  const tenantId = `memcfapi-${tag}`;
  const otherTenant = `memcfapi-other-${tag}`;
  const projectId = `proj-${tag}`;
  const srcScope = `task:api-cf-src-${tag}`;
  const dstScope = `task:api-cf-dst-${tag}`;
  const app = await startApp();
  const headers = { "content-type": "application/json", "x-test-user": "cf-test@local", "x-test-tenant": tenantId };
  const otherHeaders = { "content-type": "application/json", "x-test-user": "cf-other@local", "x-test-tenant": otherTenant };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-conflict-api-"));
  try {
    // Auth required on conflict faces.
    assert.equal((await fetch(`${app.base}/api/harness/memory/conflicts`)).status, 401);
    assert.equal((await fetch(`${app.base}/api/harness/memory/conflicts/mcf:x`)).status, 401);
    assert.equal((await fetch(`${app.base}/api/harness/memory/conflicts/mcf:x/resolve`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status, 401);

    const create = async (scope, subject, title, body, source, evidenceRefs = [`ev:${subject}:${tag}`]) => {
      const res = await fetch(`${app.base}/api/harness/memory/candidates`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          projectId, scope, autoAccept: true, kind: "decision", subject, title, body, confidence: 0.84,
          evidenceRefs, tags: [scope, subject],
          source,
        }),
      });
      assert.equal(res.status, 201);
      return (await res.json()).entry;
    };
    await create(srcScope, "api-rule-a", "API Source A", "API source body A.", { harness: "doubao-acp", role: "architect" });
    await create(srcScope, "api-rule-b", "API Source B", "API source body B.", { harness: "doubao-acp", role: "architect" });
    await create(srcScope, "api-rule-new", "API Source New", "API source new body.", { harness: "doubao-acp", role: "architect" });
    const tgtA = await create(dstScope, "api-rule-a", "API Target A", "API target body A.", { harness: "doubao-cdp", role: "reviewer" }, [`ev:tgt:api-rule-a:${tag}`]);
    await create(dstScope, "api-rule-b", "API Target B", "API target body B.", { harness: "doubao-cdp", role: "reviewer" }, [`ev:tgt:api-rule-b:${tag}`]);

    const exported = await (await fetch(`${app.base}/api/harness/memory/transfer/export?tenantId=${tenantId}&projectId=${projectId}&scope=${encodeURIComponent(srcScope)}&harness=doubao-acp&note=${encodeURIComponent(`api conflicts ${tag}`)}`, { headers })).json();
    assert.equal(exported.ok, true);
    const bundle = exported.bundle;
    const importRes = await (await fetch(`${app.base}/api/harness/memory/transfer/import`, {
      method: "POST", headers, body: JSON.stringify({ projectId, scope: dstScope, bundle, apply: true, note: "api conflict apply", actor: "api-importer" }),
    })).json();
    assert.equal(importRes.summary.conflict, 2);
    assert.equal(importRes.summary.insert, 1);
    assert.equal(importRes.items.filter((i) => i.action === "conflict").length, 2);
    assert.equal(importRes.items.filter((i) => i.action === "conflict").every((i) => /^mcf:/.test(i.conflictId)), true);

    // List (default open) + detail + tenant isolation.
    const list = await (await fetch(`${app.base}/api/harness/memory/conflicts?tenantId=${tenantId}`, { headers })).json();
    assert.equal(list.ok, true);
    assert.equal(list.schema, "harness-layer-api/1");
    assert.equal(list.count, 2);
    assert.equal(list.conflicts.every((c) => c.status === "open"), true);
    const cfA = list.conflicts.find((c) => c.sourceItem.subject === "api-rule-a");
    const cfB = list.conflicts.find((c) => c.sourceItem.subject === "api-rule-b");
    assert.equal(cfA.targetEntryId, tgtA.entryId);
    const listAll = await (await fetch(`${app.base}/api/harness/memory/conflicts?tenantId=${tenantId}&status=all&runId=${encodeURIComponent(importRes.runId)}&limit=10`, { headers })).json();
    assert.equal(listAll.count, 2);
    const detail = await (await fetch(`${app.base}/api/harness/memory/conflicts/${encodeURIComponent(cfA.conflictId)}?tenantId=${tenantId}`, { headers })).json();
    assert.equal(detail.ok, true);
    assert.equal(detail.conflict.conflictId, cfA.conflictId);
    const missing = await fetch(`${app.base}/api/harness/memory/conflicts/${encodeURIComponent(cfA.conflictId)}`, { headers: otherHeaders });
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).error, "MEMORY_CONFLICT_NOT_FOUND");
    const otherList = await (await fetch(`${app.base}/api/harness/memory/conflicts?status=all`, { headers: otherHeaders })).json();
    assert.equal(otherList.count, 0);
    const badStatus = await fetch(`${app.base}/api/harness/memory/conflicts?status=bogus`, { headers });
    assert.equal(badStatus.status, 400);
    assert.equal((await badStatus.json()).error, "MEMORY_CONFLICT_STATUS_INVALID");

    // Resolve via HTTP: invalid action 400; keep_target 200; re-resolve 409; stale 409.
    const badAction = await fetch(`${app.base}/api/harness/memory/conflicts/${encodeURIComponent(cfA.conflictId)}/resolve`, {
      method: "POST", headers, body: JSON.stringify({ action: "drop", note: "x" }),
    });
    assert.equal(badAction.status, 400);
    assert.equal((await badAction.json()).error, "MEMORY_CONFLICT_ACTION_INVALID");
    const keep = await fetch(`${app.base}/api/harness/memory/conflicts/${encodeURIComponent(cfA.conflictId)}/resolve`, {
      method: "POST", headers, body: JSON.stringify({ action: "keep_target", note: "keep via http" }),
    });
    assert.equal(keep.status, 200);
    const keepJson = await keep.json();
    assert.equal(keepJson.ok, true);
    assert.equal(keepJson.schema, "memory-conflict-resolution/1");
    assert.equal(keepJson.action, "keep_target");
    assert.equal(keepJson.actor, "cf-test@local");
    assert.equal(keepJson.resultEntryId, tgtA.entryId);
    assert.equal(keepJson.conflict.status, "resolved");
    const keepAgain = await fetch(`${app.base}/api/harness/memory/conflicts/${encodeURIComponent(cfA.conflictId)}/resolve`, {
      method: "POST", headers, body: JSON.stringify({ action: "merge_evidence" }),
    });
    assert.equal(keepAgain.status, 409);
    assert.equal((await keepAgain.json()).error, "MEMORY_CONFLICT_ALREADY_RESOLVED");

    // Merge via HTTP with body actor fallback (principal wins when present).
    const merge = await fetch(`${app.base}/api/harness/memory/conflicts/${encodeURIComponent(cfB.conflictId)}/resolve`, {
      method: "POST", headers, body: JSON.stringify({ action: "merge_evidence", note: "merge via http" }),
    });
    assert.equal(merge.status, 200);
    const mergeJson = await merge.json();
    assert.equal(mergeJson.action, "merge_evidence");
    assert.ok(mergeJson.addedEvidenceRefs.length >= 1);
    assert.equal(mergeJson.conflict.status, "resolved");

    // Overview exposes summary + recent rows.
    const overview = await (await fetch(`${app.base}/api/harness/overview?tenantId=${tenantId}&projectId=${projectId}`, { headers })).json();
    assert.equal(overview.ok, true);
    const cfOverview = overview.memory.conflicts;
    assert.equal(cfOverview.schema, "memory-conflicts/1");
    assert.equal(cfOverview.total, 2);
    assert.equal(cfOverview.open, 0);
    assert.equal(cfOverview.summary.resolved, 2);
    assert.equal(cfOverview.summary.byResolution.keep_target, 1);
    assert.equal(cfOverview.summary.byResolution.merge_evidence, 1);
    assert.equal(cfOverview.summary.bySourceHarness["doubao-acp"], 2);
    assert.equal(cfOverview.recent.length, 2);
    assert.equal(cfOverview.recentOpen.length, 0);

    // CLI: conflicts / conflict / conflict-resolve + bad action exit 2.
    const cliList = runSpec(["memory", "conflicts", "--tenant", tenantId, "--status", "all"]);
    assert.equal(cliList.ok, true);
    assert.equal(cliList.count, 2);
    assert.equal(cliList.summary.schema, "memory-conflict-summary/1");
    const cliDetail = runSpec(["memory", "conflict", "--id", cfA.conflictId, "--tenant", tenantId]);
    assert.equal(cliDetail.conflict.conflictId, cfA.conflictId);
    assert.equal(cliDetail.conflict.resolution.action, "keep_target");

    // Seed active targets in a second destination scope, then import the same
    // bundle to create fresh open conflicts for CLI resolve paths.
    const dst2Scope = `task:api-cf-dst2-${tag}`;
    for (const subject of ["api-rule-a", "api-rule-b", "api-rule-new"]) {
      await create(dst2Scope, subject, `Dst2 Target ${subject}`, `Dst2 target body for ${subject}.`, { harness: "doubao-cdp", role: "reviewer" }, [`ev:dst2:${subject}:${tag}`]);
    }
    const extraRes = await (await fetch(`${app.base}/api/harness/memory/transfer/import`, {
      method: "POST", headers, body: JSON.stringify({ projectId, scope: dst2Scope, bundle, apply: true, note: "api conflict apply 2", actor: "api-importer" }),
    })).json();
    assert.equal(extraRes.summary.conflict, 3);
    const openC = extraRes.items.filter((i) => i.action === "conflict")[0];
    const badCli = spawnSync(process.execPath, [FACET_CLI, "spec", "memory", "conflict-resolve", "--id", openC.conflictId, "--action", "nope", "--tenant", tenantId], {
      cwd: ROOT, env: { ...process.env, FACET_NARRATIVE_DATABASE_URL: pgUrl, TIDE_ALLOW_PG_IN_TESTS: "1" }, encoding: "utf8", timeout: 120_000,
    });
    assert.equal(badCli.status, 1);
    assert.equal(String(badCli.stdout + badCli.stderr).includes("MEMORY_CONFLICT_ACTION_INVALID"), true);
    const cliResolved = runSpec(["memory", "conflict-resolve", "--id", openC.conflictId, "--action", "accept-source", "--actor", "cli-reviewer", "--note", `cli ${tag}`, "--tenant", tenantId]);
    assert.equal(cliResolved.ok, true);
    assert.equal(cliResolved.resolutionSchema, "memory-conflict-resolution/1");
    assert.equal(cliResolved.action, "accept_source");
    assert.equal(cliResolved.actor, "cli-reviewer");
    assert.equal(cliResolved.conflict.status, "resolved");
    const acceptedEntry = await (await fetch(`${app.base}/api/harness/memory/entries?tenantId=${tenantId}&projectId=${projectId}&scope=${encodeURIComponent(dst2Scope)}&status=all`, { headers })).json();
    const transferred = acceptedEntry.entries.find((e) => e.entryId === cliResolved.resultEntryId);
    assert.equal(transferred.status, "active");
    assert.equal(transferred.source.transfer.fromEntryId, openC.sourceEntryId);
    assert.equal(transferred.source.transfer.conflictId, openC.conflictId);
    assert.equal(transferred.source.transfer.resolvedBy, "cli-reviewer");
    // The other two conflicts at dst2 remain open, resolve via CLI merge for one and keep for other.
    const cliList2 = runSpec(["memory", "conflicts", "--tenant", tenantId, "--scope", dst2Scope]);
    assert.equal(cliList2.count, 2);
    assert.equal(cliList2.conflicts.every((c) => c.status === "open"), true);
    const cliKeep = runSpec(["memory", "conflict-resolve", "--id", cliList2.conflicts[0].conflictId, "--action", "keep", "--actor", "cli-reviewer", "--tenant", tenantId]);
    assert.equal(cliKeep.action, "keep_target");
    // 404 via HTTP for unknown conflict.
    const unknown = await fetch(`${app.base}/api/harness/memory/conflicts/mcf:unknown/resolve`, { method: "POST", headers, body: JSON.stringify({ action: "keep_target" }) });
    assert.equal(unknown.status, 404);
    assert.equal((await unknown.json()).error, "MEMORY_CONFLICT_NOT_FOUND");

    // 404 on resolve via HTTP for unknown conflict.
    const overviewFinal = await (await fetch(`${app.base}/api/harness/overview?tenantId=${tenantId}&projectId=${projectId}`, { headers })).json();
    assert.equal(overviewFinal.memory.conflicts.open, 1);
    assert.equal(overviewFinal.memory.conflicts.summary.total, 5);
    assert.equal(overviewFinal.memory.conflicts.summary.resolved, 4);
    assert.equal(overviewFinal.memory.conflicts.recentOpen.length, 1);
  } finally {
    app.server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});