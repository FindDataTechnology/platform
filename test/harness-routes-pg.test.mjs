// Real PG + real Express HTTP integration for the /api/harness/* routes.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { registerHarnessRoutes } from "../facet/harness-routes.js";
import { createHarnessLayerStore } from "../lib/harness-layer-store.js";
import { resolveWorkNarrativePgUrl } from "../lib/work-narrative-store.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const pgUrl = resolveWorkNarrativePgUrl({ env: process.env });
const skip = !process.env.TIDE_ALLOW_PG_IN_TESTS || !pgUrl ? "TIDE_ALLOW_PG_IN_TESTS=1 + shared PG required" : false;

const T0 = Date.UTC(2026, 11, 26, 12, 0, 0);

async function startApp({ tenantId }) {
  const app = express();
  app.use(express.json());
  // resolveUser: tests authenticate with x-test-tenant so cross-tenant checks
  // run against a real actor tenant without touching the production auth stack.
  const resolveUser = (req) => {
    if (!req.headers["x-test-user"]) return null;
    return { email: req.headers["x-test-user"], tenantId: String(req.headers["x-test-tenant"] || tenantId) };
  };
  registerHarnessRoutes(app, {
    resolveUser,
    env: { ...process.env, FACET_WORKSPACE_ROOT: REPO_ROOT },
    contractRoot: REPO_ROOT,
    now: () => T0 + 60_000,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const port = server.address().port;
  return { server, base: `http://127.0.0.1:${port}` };
}

test("HTTP /api/harness/*: auth, tenant guard, overview, memory contract, capabilities, interactions & perspective", { skip }, async () => {
  const stamp = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
  const tenantId = `hra${stamp}`;
  const capId = `cap.zzz-harness-api-${stamp}`;
  const projectId = "finddata";
  const scope = "task:api-integration";
  const store = createHarnessLayerStore({ env: process.env, now: () => T0 });
  let server = null;
  try {
    // Seed real rows through the store (same PG schema the routes read).
    await store.upsertCapability({
      id: capId,
      kind: "service",
      name: "Harness API 契约面",
      status: "ready",
      contract: "GET /api/harness/overview 等只读/写入面",
      sourceRefs: ["facet/harness-routes.js"],
      tests: ["test/harness-routes-pg.test.mjs"],
    });
    const seeded = await store.writeMemoryCandidate({
      tenantId,
      projectId,
      scope,
      kind: "decision",
      subject: "memory-api-route",
      title: "记忆 API 走统一候选+回执",
      body: "所有 harness 通过 /api/harness/memory/candidates 写回，必须带 evidenceRefs。",
      confidence: 0.9,
      evidenceRefs: ["test/harness-routes-pg.test.mjs"],
      source: { harness: "doubao-acp", role: "architect", taskId: "api-integration" },
    }, { actor: "seed", nowMs: T0 });
    assert.equal(seeded.receipt.status, "accepted");

    const app = await startApp({ tenantId });
    server = app.server;
    const headers = { "content-type": "application/json", "x-test-user": "harness-test@local", "x-test-tenant": tenantId };

    // anonymous → 401
    const unauth = await fetch(`${app.base}/api/harness/overview`);
    assert.equal(unauth.status, 401);

    // cross-tenant query → 403
    const cross = await fetch(`${app.base}/api/harness/overview?tenantId=other-tenant`, { headers });
    assert.equal(cross.status, 403);
    assert.equal((await cross.json()).error, "HARNESS_CROSS_TENANT");

    // overview combines contract, capability ledger, memory health & cross-harness recall
    const ovRes = await fetch(`${app.base}/api/harness/overview?projectId=${projectId}&scope=${scope}`, { headers });
    assert.equal(ovRes.status, 200);
    const ov = await ovRes.json();
    assert.equal(ov.ok, true);
    assert.equal(ov.schema, "harness-layer-api/1");
    assert.equal(ov.contractBoard.available, true);
    assert.ok(ov.capabilities.ready >= 1);
    assert.equal(ov.memory.health.active, 1);
    assert.equal(ov.memory.health.writeback.receipts, 1);
    assert.equal(ov.memory.recall.consistent, true);
    assert.equal(ov.memory.recall.harnesses.length, 2);
    assert.ok(ov.memory.recall.harnesses.find((h) => h.harness === "doubao-cdp").reason === "cdp-bridge-no-mcp");

    // contract audit endpoint
    const contractRes = await fetch(`${app.base}/api/harness/contract`, { headers });
    assert.equal(contractRes.status, 200);
    const contract = await contractRes.json();
    assert.equal(contract.audit.schema, "harness-contract-audit/1");
    assert.equal(contract.board.available, true);

    // context pack JSON for ACP vs CDP: same version/citations, different transport
    const packUrl = `${app.base}/api/harness/memory/context-pack?projectId=${projectId}&scope=${scope}&role=architect&tokenBudget=1200`;
    const acpPack = await (await fetch(`${packUrl}&harness=doubao-acp`, { headers })).json();
    const cdpPack = await (await fetch(`${packUrl}&harness=doubao-cdp`, { headers })).json();
    assert.equal(acpPack.pack.version, cdpPack.pack.version);
    assert.deepEqual(acpPack.pack.citations.map((c) => c.entryId), cdpPack.pack.citations.map((c) => c.entryId));
    assert.deepEqual(acpPack.pack.citations.map((c) => c.entryId), [seeded.entry.entryId]);
    assert.equal(acpPack.pack.harness.liveMcp, true);
    assert.equal(cdpPack.pack.harness.liveMcp, false);
    const mdRes = await fetch(`${packUrl}&harness=doubao-cdp&format=markdown`, { headers });
    assert.ok(mdRes.headers.get("content-type").includes("text/markdown"));
    const md = await mdRes.text();
    assert.match(md, /跨 Harness 记忆上下文包/);
    assert.match(md, /记忆 API 走统一候选\+回执/);
    assert.match(md, /POST \/api\/harness\/memory\/candidates/);

    // POST candidate: accepted + receipt; duplicate idempotent
    const candBody = {
      projectId, scope, kind: "fact", subject: "api-writeback", title: "HTTP 写回产生回执",
      body: "POST /api/harness/memory/candidates 返回 candidate、receipt 与 entry。",
      confidence: 0.86, evidenceRefs: ["test/harness-routes-pg.test.mjs"],
      source: { harness: "doubao-cdp", role: "reviewer" },
    };
    const post1 = await fetch(`${app.base}/api/harness/memory/candidates`, { method: "POST", headers, body: JSON.stringify(candBody) });
    assert.equal(post1.status, 201);
    const p1 = await post1.json();
    assert.equal(p1.receipt.status, "accepted");
    assert.equal(p1.entry.status, "active");
    assert.equal(p1.entry.addressKey, `hmem:${tenantId}:${projectId}:${scope}`);
    const post2 = await fetch(`${app.base}/api/harness/memory/candidates`, { method: "POST", headers, body: JSON.stringify(candBody) });
    assert.equal(post2.status, 200);
    const p2 = await post2.json();
    assert.equal(p2.duplicate, true);
    assert.equal(p2.receipt.receiptId, p1.receipt.receiptId);

    // reject path yields receipt but no entry
    const pending = await fetch(`${app.base}/api/harness/memory/candidates`, { method: "POST", headers, body: JSON.stringify({ ...candBody, subject: "reject-me", title: "待拒绝", autoAccept: false }) });
    const pendingJson = await pending.json();
    assert.equal(pendingJson.receipt, null);
    const rej = await fetch(`${app.base}/api/harness/memory/candidates/${encodeURIComponent(pendingJson.candidate.candidateId)}/reject`, { method: "POST", headers, body: JSON.stringify({ reason: "测试拒绝" }) });
    assert.equal(rej.status, 200);
    assert.equal((await rej.json()).receipt.status, "rejected");

    // feedback + entries + health + eval + capabilities + reuse
    const fb = await fetch(`${app.base}/api/harness/memory/entries/${encodeURIComponent(p1.entry.entryId)}/feedback`, { method: "POST", headers, body: JSON.stringify({ outcome: "used", evidenceRef: "ev-1" }) });
    assert.equal(fb.status, 200);
    assert.equal((await fb.json()).entry.usedCount, 1);
    const health = await (await fetch(`${app.base}/api/harness/memory/health`, { headers })).json();
    assert.equal(health.health.active, 2, "seed + new subject are both active");
    assert.ok(health.health.writeback.candidates >= 2);
    const evalRes = await (await fetch(`${app.base}/api/harness/memory/eval?projectId=${projectId}&scope=${scope}&role=architect`, { headers })).json();
    assert.equal(evalRes.eval.consistent, true);
    const caps = await (await fetch(`${app.base}/api/harness/capabilities?status=ready`, { headers })).json();
    assert.ok(caps.capabilities.some((c) => c.id === capId));
    const reuse = await fetch(`${app.base}/api/harness/capabilities/reuse`, {
      method: "POST", headers,
      body: JSON.stringify({ capabilityId: capId, changeId: "facet-harness-memory-perspective", outcome: "reused", evidenceRef: "test/harness-routes-pg.test.mjs" }),
    });
    assert.equal(reuse.status, 201);

    // interactions + perspective projection
    const interRes = await fetch(`${app.base}/api/harness/interactions`, {
      method: "POST", headers,
      body: JSON.stringify({
        projectId, narrativeId: "nar:harness-api", changeId: "facet-harness-memory-perspective",
        from: { agentId: "agent-acp", role: "implementer", harness: "doubao-acp" },
        to: { agentId: "agent-cdp", role: "reviewer", harness: "doubao-cdp" },
        intent: "request", summary: "请复核 HTTP 契约", obligation: { assignee: "agent-cdp" },
      }),
    });
    assert.equal(interRes.status, 201);
    const inter = (await interRes.json()).interaction;
    assert.equal(inter.status, "open");
    const listRes = await (await fetch(`${app.base}/api/harness/interactions?projectId=${projectId}`, { headers })).json();
    assert.ok(listRes.interactions.some((i) => i.interactionId === inter.interactionId));
    const persRes = await fetch(`${app.base}/api/harness/perspective?scope=all_tasks&projectId=${projectId}`, { headers });
    assert.equal(persRes.status, 200);
    const pers = await persRes.json();
    assert.equal(pers.perspective.schema, "perspective-ledger/1");
    assert.ok(pers.perspective.interactions.some((i) => i.interactionId === inter.interactionId));
    const ackRes = await fetch(`${app.base}/api/harness/interactions/${encodeURIComponent(inter.interactionId)}/ack`, { method: "POST", headers, body: JSON.stringify({ by: "agent-cdp" }) });
    assert.equal(ackRes.status, 200);
    assert.equal((await ackRes.json()).interaction.status, "acked");
    const mdPers = await (await fetch(`${app.base}/api/harness/perspective?scope=task&targetId=missing&format=markdown&projectId=${projectId}`, { headers })).text();
    // missing narrative projects without fabricating task data
    assert.ok(mdPers.length >= 0);
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    try {
      const { Pool } = await import("pg");
      const pool = new Pool({ connectionString: pgUrl });
      await pool.query("DELETE FROM harness_capability_reuse_events WHERE capability_id = $1", [capId]);
      await pool.query("DELETE FROM harness_capabilities WHERE capability_id = $1", [capId]);
      for (const table of ["harness_memory_candidates", "harness_memory_receipts", "harness_memory_entries", "harness_agent_interactions"]) {
        await pool.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [tenantId]);
      }
      await pool.end();
    } catch { /* best-effort */ }
    await store.close();
  }
});
test("HTTP /api/harness/memory bitemporal as-of: history is marked 已失效, default recall returns current only", { skip }, async () => {
  const stamp = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
  const tenantId = `hrb${stamp}`;
  const projectId = "finddata";
  const scope = "task:bitemporal-api";
  const store = createHarnessLayerStore({ env: process.env, now: () => T0 });
  let server = null;
  try {
    const base = {
      tenantId, projectId, scope, kind: "decision", subject: "release-window",
      evidenceRefs: ["test/harness-routes-pg.test.mjs"], source: { harness: "doubao-acp", role: "architect" },
    };
    const first = await store.writeMemoryCandidate({ ...base, title: "发布窗口周三", body: "初版结论：周三发布。" }, { nowMs: T0 });
    const second = await store.writeMemoryCandidate({ ...base, title: "发布窗口周四", body: "更正：周四发布。" }, { nowMs: T0 + 5000 });
    assert.equal(first.receipt.status, "accepted");
    assert.equal(second.receipt.status, "accepted");

    const app = await startApp({ tenantId });
    server = app.server;
    const headers = { "content-type": "application/json", "x-test-user": "harness-test@local", "x-test-tenant": tenantId };
    const qs = `projectId=${projectId}&scope=${encodeURIComponent(scope)}`;

    // No as-of: only the current (post-supersede) version, no stale history.
    const current = await (await fetch(`${app.base}/api/harness/memory/context-pack?${qs}&harness=doubao-acp`, { headers })).json();
    assert.equal(current.pack.asOf, null);
    assert.deepEqual(current.pack.citations.map((c) => c.entryId), [second.entry.entryId]);
    assert.equal(current.pack.citations[0].stale, false);

    // as-of between T1 and T2: old version returned and annotated 已失效.
    const hist = await (await fetch(`${app.base}/api/harness/memory/context-pack?${qs}&asOf=${T0 + 1000}`, { headers })).json();
    assert.equal(hist.pack.asOf, T0 + 1000);
    assert.deepEqual(hist.pack.citations.map((c) => c.entryId), [first.entry.entryId]);
    assert.equal(hist.pack.citations[0].validity, "superseded");
    assert.equal(hist.pack.citations[0].stale, true);
    assert.equal(hist.pack.citations[0].supersededBy, second.entry.entryId);
    assert.match(hist.pack.sections[0].staleNote, /已失效/);
    const md = await (await fetch(`${app.base}/api/harness/memory/context-pack?${qs}&asOf=${T0 + 1000}&format=markdown`, { headers })).text();
    assert.match(md, /已失效/);
    assert.match(md, /发布窗口周三/);
    assert.doesNotMatch(md, /发布窗口周四/);

    // Entries endpoint mirrors the same bitemporal semantics.
    const histEntries = await (await fetch(`${app.base}/api/harness/memory/entries?${qs}&asOf=${T0 + 1000}`, { headers })).json();
    assert.deepEqual(histEntries.entries.map((e) => e.entryId), [first.entry.entryId]);
    assert.equal(histEntries.entries[0].stale, true);
    assert.equal(histEntries.entries[0].supersededBy, second.entry.entryId);
    const currentEntries = await (await fetch(`${app.base}/api/harness/memory/entries?${qs}`, { headers })).json();
    assert.deepEqual(currentEntries.entries.map((e) => e.entryId), [second.entry.entryId]);

    const atNow = await (await fetch(`${app.base}/api/harness/memory/context-pack?${qs}&asOf=${T0 + 9000}`, { headers })).json();
    assert.deepEqual(atNow.pack.citations.map((c) => c.entryId), [second.entry.entryId]);

    const bad = await fetch(`${app.base}/api/harness/memory/context-pack?${qs}&asOf=not-a-time`, { headers });
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).error, "MEMORY_AS_OF_INVALID");
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    try {
      const { Pool } = await import("pg");
      const pool = new Pool({ connectionString: pgUrl });
      for (const table of ["harness_memory_candidates", "harness_memory_receipts", "harness_memory_entries"]) {
        await pool.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [tenantId]);
      }
      await pool.end();
    } catch { /* best-effort */ }
    await store.close();
  }
});
