// Real PG + HTTP + CLI tests for cross-harness memory transfer:
// · deterministic digest-addressed bundle export (active only, evidence required,
//   no local runtime counters/pin state)
// · import dry-run plans without writes and persists an audited run; explicit
//   apply writes entries transactionally with provenance (source.transfer)
// · duplicate/conflict/skip/supersede policies, idempotent replay, cross-tenant
//   run conflict and fail-closed tampered bundle
// · HTTP transfer/export|import|runs, overview.memory.transfer, CLI
//   transfer-export|transfer-import|transfer-runs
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
const T0 = Date.UTC(2026, 11, 26, 20, 0, 0);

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

test("memory transfer PG store: digest bundle, dry-run, transactional apply, provenance, conflict/supersede and idempotent replay", { skip }, async () => {
  const tag = stamp();
  const tenantId = `memtr-${tag}`;
  const otherTenant = `memtr-other-${tag}`;
  const projectId = `proj-${tag}`;
  const srcScope = `task:src-${tag}`;
  const dstScope = `task:dst-${tag}`;
  const src2Scope = `task:src2-${tag}`;
  const store = makeStore();
  await store.ensureSchema();
  const seed = async (scope, subject, title, body, opts = {}) => {
    const out = await store.writeMemoryCandidate({
      tenantId, projectId, scope,
      kind: opts.kind ?? "decision",
      subject,
      title,
      body,
      confidence: opts.confidence ?? 0.8,
      evidenceRefs: opts.evidenceRefs ?? [`ev:${subject}:${tag}`],
      tags: ["transfer", subject],
      source: { harness: "doubao-acp", role: "architect", changeId: "chg-transfer", agentId: "agent-1" },
    }, { autoAccept: true, actor: "seed", nowMs: T0 - 5000 });
    return out.entry;
  };
  try {
    // Source scope: 3 active + 1 expired (expired must not be exported).
    const a = await seed(srcScope, "rule-a", "Rule A", "Always verify evidence before merge.");
    const b = await seed(srcScope, "rule-b", "Rule B", "Run contract audit in strict mode.");
    const c = await seed(srcScope, "rule-c", "Rule C", "Keep shared PG logical isolation.", { kind: "fact", confidence: 0.66 });
    const expired = await seed(srcScope, "rule-expired", "Rule Expired", "This memory was manually expired.");
    await store.reviewMemoryEntry({ entryId: expired.entryId, decision: "expire", actor: "seed", nowMs: T0 - 1000 });
    await store.recordMemoryFeedback({ entryId: a.entryId, outcome: "success" });
    await store.recordMemoryFeedback({ entryId: a.entryId, outcome: "used" });

    const exported = await store.exportMemoryTransfer({ tenantId, projectId, scope: srcScope, harness: "doubao-acp", note: `handoff ${tag}`, nowMs: T0 });
    assert.equal(exported.schema, "memory-transfer-export/1");
    assert.equal(exported.entries, 3);
    const bundle = exported.bundle;
    assert.equal(bundle.schema, "memory-transfer-bundle/1");
    assert.equal(bundle.bundleId, `mtb:${bundle.digest.slice(0, 20)}`);
    assert.equal(/^[0-9a-f]{40}$/.test(bundle.digest), true);
    assert.deepEqual(bundle.summary, { items: 3, kinds: { decision: 2, fact: 1 } });
    assert.deepEqual(bundle.items.map((i) => i.sourceEntryId), [a.entryId, b.entryId, c.entryId].sort());
    assert.equal(bundle.items.some((i) => i.sourceEntryId === expired.entryId), false);
    assert.equal(bundle.items.some((i) => "usedCount" in i || "pinned" in i || "contradictedCount" in i), false);
    assert.equal(bundle.source.addressKey.includes(`:${srcScope}`), true);

    // Dry-run import: plan only, no target entries, run persisted.
    const dry = await store.runMemoryTransferImport({ tenantId, projectId, scope: dstScope, bundle, apply: false, actor: "importer", note: "dry", nowMs: T0 + 100 });
    assert.equal(dry.schema, "memory-transfer-import/1");
    assert.equal(dry.apply, false);
    assert.equal(dry.dryRun, true);
    assert.equal(dry.runId.startsWith("mti:"), true);
    assert.equal(dry.bundleId, bundle.bundleId);
    assert.deepEqual({ ...dry.summary }, { total: 3, insert: 3, supersede: 0, duplicate: 0, conflict: 0, skip: 0, planned: 3, applied: 0 });
    assert.equal(dry.items.length, 3);
    assert.equal(dry.items.every((i) => i.applied === false && i.action === "insert"), true);
    assert.equal((await store.listMemoryEntries({ tenantId, projectId, scope: dstScope, status: null })).length, 0);
    assert.equal((await store.getMemoryTransferRun(dry.runId, { tenantId }))?.runId, dry.runId);
    assert.equal(await store.getMemoryTransferRun(dry.runId, { tenantId: otherTenant }), null);

    // Replay same dry-run id -> duplicate, no second run row.
    const dryReplay = await store.runMemoryTransferImport({ tenantId, projectId, scope: dstScope, bundle, apply: false, actor: "importer", note: "dry", nowMs: T0 + 100, runId: dry.runId });
    assert.equal(dryReplay.duplicate, true);
    assert.equal(dryReplay.runId, dry.runId);
    assert.equal((await store.listMemoryTransferRuns({ tenantId, scope: dstScope })).length, 1);

    // Explicit apply: transactional inserts with provenance, counters reset.
    const applied = await store.runMemoryTransferImport({ tenantId, projectId, scope: dstScope, bundle, apply: true, actor: "importer", note: "apply", nowMs: T0 + 200 });
    assert.equal(applied.apply, true);
    assert.equal(applied.dryRun, false);
    assert.equal(applied.runId.startsWith("mti:"), true);
    assert.notEqual(applied.runId, dry.runId);
    assert.deepEqual({ ...applied.summary }, { total: 3, insert: 3, supersede: 0, duplicate: 0, conflict: 0, skip: 0, planned: 3, applied: 3 });
    assert.equal(applied.items.every((i) => i.applied === true && i.action === "insert"), true);
    const dstEntries = await store.listMemoryEntries({ tenantId, projectId, scope: dstScope, status: null });
    assert.equal(dstEntries.length, 3);
    const bySubject = Object.fromEntries(dstEntries.map((e) => [e.subject, e]));
    assert.equal(bySubject["rule-a"].status, "active");
    assert.equal(bySubject["rule-a"].usedCount, 0);
    assert.equal(bySubject["rule-a"].successCount, 0);
    assert.equal(bySubject["rule-a"].source.harness, "doubao-acp");
    assert.equal(bySubject["rule-a"].source.transfer.bundleId, bundle.bundleId);
    assert.equal(bySubject["rule-a"].source.transfer.fromEntryId, a.entryId);
    assert.deepEqual(bySubject["rule-a"].source.transfer.from, { tenantId, projectId, scope: srcScope, harness: "doubao-acp" });
    assert.equal(bySubject["rule-a"].source.transfer.importedAt, T0 + 200);
    assert.equal(bySubject["rule-a"].entryId !== a.entryId, true);
    assert.equal(bySubject["rule-c"].kind, "fact");
    assert.equal(bySubject["rule-c"].confidence, 0.66);

    // Replay same apply run -> duplicate, no new entries.
    const applyReplay = await store.runMemoryTransferImport({ tenantId, projectId, scope: dstScope, bundle, apply: true, actor: "importer", note: "apply", nowMs: T0 + 200 });
    assert.equal(applyReplay.duplicate, true);
    assert.equal(applyReplay.runId, applied.runId);
    assert.equal((await store.listMemoryEntries({ tenantId, projectId, scope: dstScope, status: null })).length, 3);

    // Re-import identical bundle later -> all duplicates, still 3 entries.
    const again = await store.runMemoryTransferImport({ tenantId, projectId, scope: dstScope, bundle, apply: true, actor: "importer", note: "again", nowMs: T0 + 300 });
    assert.deepEqual({ ...again.summary }, { total: 3, insert: 0, supersede: 0, duplicate: 3, conflict: 0, skip: 0, planned: 0, applied: 0 });
    assert.equal((await store.listMemoryEntries({ tenantId, projectId, scope: dstScope, status: null })).length, 3);

    // Second source bundle: same subject rule-a with different body (conflict) + new rule-z.
    await seed(src2Scope, "rule-a", "Rule A v2", "Updated rule A from another harness with stronger evidence.");
    await seed(src2Scope, "rule-z", "Rule Z", "Brand new memory only present in the second bundle.");
    const bundle2 = (await store.exportMemoryTransfer({ tenantId, projectId, scope: src2Scope, harness: "doubao-cdp", note: `handoff2 ${tag}`, nowMs: T0 + 400 })).bundle;

    const skipConflict = await store.runMemoryTransferImport({ tenantId, projectId, scope: dstScope, bundle: bundle2, onConflict: "skip", apply: true, actor: "importer", note: "skip-conflict", nowMs: T0 + 500 });
    const skipItems = Object.fromEntries(skipConflict.items.map((i) => [i.sourceEntryId, i]));
    const bundle2BySubject = Object.fromEntries(bundle2.items.map((i) => [i.subject, i.sourceEntryId]));
    assert.equal(skipConflict.summary.conflict, 1);
    assert.equal(skipConflict.summary.insert, 1);
    assert.equal(skipConflict.summary.applied, 1);
    assert.equal(skipItems[bundle2BySubject["rule-a"]].action, "conflict");
    assert.equal(skipItems[bundle2BySubject["rule-a"]].applied, false);
    assert.equal(skipItems[bundle2BySubject["rule-z"]].action, "insert");
    assert.equal(skipItems[bundle2BySubject["rule-z"]].applied, true);
    let allDst = await store.listMemoryEntries({ tenantId, projectId, scope: dstScope, status: null });
    assert.equal(allDst.length, 4);
    assert.equal(allDst.find((e) => e.subject === "rule-a" && e.status === "active").title, "Rule A");

    // Explicit supersede: old active rule-a superseded, new active inserted.
    const sup = await store.runMemoryTransferImport({ tenantId, projectId, scope: dstScope, bundle: bundle2, onConflict: "supersede", apply: true, actor: "importer", note: "supersede", nowMs: T0 + 600 });
    assert.equal(sup.summary.supersede, 1);
    assert.equal(sup.summary.duplicate, 1);
    assert.equal(sup.summary.applied, 1);
    const supA = sup.items.find((i) => i.action === "supersede");
    assert.equal(supA.supersedes.length, 1);
    assert.equal(supA.applied, true);
    allDst = await store.listMemoryEntries({ tenantId, projectId, scope: dstScope, status: null });
    const ruleAs = allDst.filter((e) => e.subject === "rule-a");
    assert.equal(ruleAs.length, 2);
    assert.equal(ruleAs.filter((e) => e.status === "superseded").length, 1);
    const activeA = ruleAs.find((e) => e.status === "active");
    assert.equal(activeA.title, "Rule A v2");
    assert.equal(activeA.supersedes.length, 1);
    assert.equal(activeA.source.transfer.from.scope, src2Scope);
    assert.equal(activeA.source.transfer.from.harness, "doubao-cdp");

    // Cross-tenant run conflict + tampered bundle fails closed without new runs.
    const runsBefore = (await store.listMemoryTransferRuns({ tenantId, scope: dstScope, limit: 50 })).length;
    await assert.rejects(
      () => store.runMemoryTransferImport({ tenantId: otherTenant, projectId, scope: dstScope, bundle, apply: true, runId: applied.runId, nowMs: T0 + 700 }),
      (e) => e.code === "MEMORY_TRANSFER_RUN_CONFLICT",
    );
    const tampered = structuredClone(bundle);
    tampered.items[0].body = "tampered body";
    await assert.rejects(
      () => store.runMemoryTransferImport({ tenantId, projectId, scope: dstScope, bundle: tampered, apply: true, nowMs: T0 + 800 }),
      (e) => e.code === "MEMORY_TRANSFER_BUNDLE_DIGEST_MISMATCH",
    );
    const runs = await store.listMemoryTransferRuns({ tenantId, scope: dstScope, limit: 50 });
    assert.equal(runs.length, runsBefore);
    assert.equal(runs.length, 5);
    assert.equal((await store.listMemoryTransferRuns({ tenantId, scope: dstScope, apply: true })).length, 4);
    assert.equal((await store.listMemoryTransferRuns({ tenantId, scope: dstScope, apply: false })).length, 1);
    assert.equal((await store.listMemoryTransferRuns({ tenantId: otherTenant, scope: dstScope })).length, 0);

    // Export of empty scope fails closed.
    await assert.rejects(() => store.exportMemoryTransfer({ tenantId, projectId, scope: `task:empty-${tag}` }), (e) => e.code === "MEMORY_TRANSFER_EMPTY");
  } finally {
    await store.close();
  }
});

test("memory transfer HTTP + CLI + overview surface (real PG)", { skip }, async () => {
  const tag = stamp();
  const tenantId = `memtrapi-${tag}`;
  const otherTenant = `memtrapi-other-${tag}`;
  const projectId = `proj-${tag}`;
  const srcScope = `task:api-src-${tag}`;
  const dstScope = `task:api-dst-${tag}`;
  const dst2Scope = `task:api-dst2-${tag}`;
  const app = await startApp();
  const headers = { "content-type": "application/json", "x-test-user": "tr-test@local", "x-test-tenant": tenantId };
  const otherHeaders = { "content-type": "application/json", "x-test-user": "tr-other@local", "x-test-tenant": otherTenant };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-transfer-api-"));
  try {
    // Auth required on all transfer faces.
    assert.equal((await fetch(`${app.base}/api/harness/memory/transfer/export`)).status, 401);
    assert.equal((await fetch(`${app.base}/api/harness/memory/transfer/import`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status, 401);
    assert.equal((await fetch(`${app.base}/api/harness/memory/transfer/runs`)).status, 401);

    const create = async (subject, title) => {
      const res = await fetch(`${app.base}/api/harness/memory/candidates`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          projectId, scope: srcScope, autoAccept: true, kind: "decision", subject,
          title, body: `Body for ${title} exported across harnesses.`,
          confidence: 0.83, evidenceRefs: [`ev:${subject}:${tag}`], tags: ["api-transfer", subject],
          source: { harness: "doubao-acp", role: "architect" },
        }),
      });
      assert.equal(res.status, 201);
      return (await res.json()).entry;
    };
    const eA = await create("api-rule-a", "API Rule A");
    const eB = await create("api-rule-b", "API Rule B");

    const exportRes = await fetch(`${app.base}/api/harness/memory/transfer/export?tenantId=${tenantId}&projectId=${projectId}&scope=${encodeURIComponent(srcScope)}&harness=doubao-acp&note=${encodeURIComponent(`api handoff ${tag}`)}`, { headers });
    assert.equal(exportRes.status, 200);
    const exported = await exportRes.json();
    assert.equal(exported.ok, true);
    assert.equal(exported.schema, "memory-transfer-export/1");
    assert.equal(exported.bundle.schema, "memory-transfer-bundle/1");
    assert.equal(exported.bundle.bundleId, `mtb:${exported.bundle.digest.slice(0, 20)}`);
    assert.equal(exported.bundle.summary.items, 2);
    assert.equal(exported.bundle.items.some((i) => i.sourceEntryId === eA.entryId || i.sourceEntryId === eB.entryId), true);

    const bundle = exported.bundle;
    const postImport = async (body, targetHeaders = headers) => {
      const res = await fetch(`${app.base}/api/harness/memory/transfer/import`, { method: "POST", headers: targetHeaders, body: JSON.stringify(body) });
      return { status: res.status, json: await res.json() };
    };

    // Dry-run import.
    const dry = await postImport({ projectId, scope: dstScope, bundle, note: "api dry-run", actor: "api-importer" });
    assert.equal(dry.status, 200);
    assert.equal(dry.json.ok, true);
    assert.equal(dry.json.schema, "memory-transfer-import/1");
    assert.equal(dry.json.apply, false);
    assert.equal(dry.json.summary.planned, 2);
    assert.equal(dry.json.summary.applied, 0);
    assert.equal(dry.json.runId.startsWith("mti:"), true);
    const entriesAfterDry = await (await fetch(`${app.base}/api/harness/memory/entries?tenantId=${tenantId}&projectId=${projectId}&scope=${encodeURIComponent(dstScope)}&status=all`, { headers })).json();
    assert.equal(entriesAfterDry.entries.length, 0);

    // Explicit apply.
    const applied = await postImport({ projectId, scope: dstScope, bundle, note: "api apply", actor: "api-importer", apply: true });
    assert.equal(applied.status, 200);
    assert.equal(applied.json.apply, true);
    assert.equal(applied.json.summary.applied, 2);
    assert.equal(applied.json.items.every((i) => i.applied === true && i.action === "insert"), true);
    const runId = applied.json.runId;
    const entriesAfterApply = await (await fetch(`${app.base}/api/harness/memory/entries?tenantId=${tenantId}&projectId=${projectId}&scope=${encodeURIComponent(dstScope)}&status=active`, { headers })).json();
    assert.equal(entriesAfterApply.entries.length, 2);
    const importedA = entriesAfterApply.entries.find((e) => e.subject === "api-rule-a");
    assert.equal(importedA.source.transfer.bundleId, bundle.bundleId);
    assert.equal(importedA.source.transfer.from.scope, srcScope);
    assert.equal(importedA.usedCount, 0);

    // Runs list/detail + tenant isolation + cross-tenant conflict + tampered bundle.
    const runsRes = await (await fetch(`${app.base}/api/harness/memory/transfer/runs?tenantId=${tenantId}&projectId=${projectId}&scope=${encodeURIComponent(dstScope)}`, { headers })).json();
    assert.equal(runsRes.runs.length, 2);
    assert.equal(runsRes.runs[0].runId, runId);
    assert.equal(runsRes.runs[0].apply, true);
    const applyOnlyRes = await (await fetch(`${app.base}/api/harness/memory/transfer/runs?tenantId=${tenantId}&projectId=${projectId}&scope=${encodeURIComponent(dstScope)}&apply=true`, { headers })).json();
    assert.equal(applyOnlyRes.runs.length, 1);
    const detailRes = await fetch(`${app.base}/api/harness/memory/transfer/runs/${encodeURIComponent(runId)}?tenantId=${tenantId}`, { headers });
    assert.equal(detailRes.status, 200);
    assert.equal((await detailRes.json()).run.runId, runId);
    const otherDetail = await fetch(`${app.base}/api/harness/memory/transfer/runs/${encodeURIComponent(runId)}?tenantId=${otherTenant}`, { headers: otherHeaders });
    assert.equal(otherDetail.status, 404);
    assert.equal((await otherDetail.json()).error, "MEMORY_TRANSFER_RUN_NOT_FOUND");
    const conflict = await postImport({ projectId, scope: dstScope, bundle, apply: true, runId }, otherHeaders);
    assert.equal(conflict.status, 409);
    assert.equal(conflict.json.error, "MEMORY_TRANSFER_RUN_CONFLICT");
    const tampered = structuredClone(bundle);
    tampered.items[0].body = "tampered";
    const tamperedRes = await postImport({ projectId, scope: dstScope, bundle: tampered, apply: true });
    assert.equal(tamperedRes.status, 400);
    assert.equal(tamperedRes.json.error, "MEMORY_TRANSFER_BUNDLE_DIGEST_MISMATCH");

    // Overview exposes transfer runs.
    const overview = await (await fetch(`${app.base}/api/harness/overview?tenantId=${tenantId}&projectId=${projectId}`, { headers })).json();
    assert.equal(overview.ok, true);
    assert.equal(overview.memory.transfer.schema, "memory-transfer/1");
    assert.equal(overview.memory.transfer.total >= 2, true);
    assert.equal(overview.memory.transfer.lastRun.runId, runId);
    assert.equal(overview.memory.transfer.lastRun.apply, true);
    assert.equal(overview.memory.transfer.recent.some((r) => r.runId === runId), true);

    // CLI: export -> import dry-run -> apply -> runs list -> entries verify.
    const cliExport = runSpec(["memory", "transfer-export", "--tenant", tenantId, "--project", projectId, "--scope", srcScope, "--harness", "doubao-acp", "--note", "cli handoff"]);
    assert.equal(cliExport.ok, true);
    assert.equal(cliExport.bundle.schema, "memory-transfer-bundle/1");
    assert.equal(cliExport.bundle.summary.items, 2);
    const bundleFile = path.join(dir, "bundle.json");
    fs.writeFileSync(bundleFile, JSON.stringify(cliExport.bundle));
    const cliDry = runSpec(["memory", "transfer-import", "--tenant", tenantId, "--project", projectId, "--scope", dst2Scope, "--file", bundleFile, "--actor", "cli-importer", "--note", "cli dry"]);
    assert.equal(cliDry.ok, true);
    assert.equal(cliDry.runSchema, "memory-transfer-import/1");
    assert.equal(cliDry.apply, false);
    assert.equal(cliDry.summary.planned, 2);
    assert.equal(cliDry.summary.applied, 0);
    const cliApply = runSpec(["memory", "transfer-import", "--tenant", tenantId, "--project", projectId, "--scope", dst2Scope, "--file", bundleFile, "--actor", "cli-importer", "--note", "cli apply", "--apply"]);
    assert.equal(cliApply.ok, true);
    assert.equal(cliApply.apply, true);
    assert.equal(cliApply.summary.applied, 2);
    const cliRuns = runSpec(["memory", "transfer-runs", "--tenant", tenantId, "--project", projectId, "--scope", dst2Scope, "--limit", "10"]);
    assert.equal(cliRuns.runs.length, 2);
    assert.equal(cliRuns.runs.some((r) => r.runId === cliApply.runId && r.apply === true), true);
    const cliRunsApply = runSpec(["memory", "transfer-runs", "--tenant", tenantId, "--project", projectId, "--scope", dst2Scope, "--apply", "--limit", "10"]);
    assert.equal(cliRunsApply.runs.length, 1);
    assert.equal(cliRunsApply.runs[0].runId, cliApply.runId);
    const cliEntries = runSpec(["memory", "entries", "--tenant", tenantId, "--project", projectId, "--scope", dst2Scope, "--status", "active"]);
    assert.equal(cliEntries.entries.length, 2);
    assert.equal(cliEntries.entries.every((e) => e.source?.transfer?.bundleId === cliExport.bundle.bundleId), true);

    // Memory context pack in target scope uses imported active memories.
    const pack = await (await fetch(`${app.base}/api/harness/memory/context-pack?tenantId=${tenantId}&projectId=${projectId}&scope=${encodeURIComponent(dst2Scope)}&harness=doubao-cdp`, { headers })).json();
    assert.equal(pack.ok, true);
    assert.equal(pack.pack.citations.some((c) => c.title === "API Rule A" && c.sourceHarness === "doubao-acp"), true);
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});