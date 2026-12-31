#!/usr/bin/env node
// Real CLI smoke for `facet spec ...` (Spec-Driven Harness layer).
// Uses the shared 5432 PostgreSQL instance with an isolated tenant and cleans
// up its own rows afterwards. No SQLite fallback.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { resolveWorkNarrativePgUrl } from "../lib/work-narrative-store.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const FACET_CLI = path.join(ROOT, "facet", "cli", "facet.js");
const pgUrl = resolveWorkNarrativePgUrl({ env: process.env });
const skip = !process.env.TIDE_ALLOW_PG_IN_TESTS || !pgUrl ? "TIDE_ALLOW_PG_IN_TESTS=1 + shared PG required" : false;

function runSpec(args, { expectCode = 0, env = process.env } = {}) {
  const res = spawnSync(process.execPath, [FACET_CLI, "spec", ...args], {
    cwd: ROOT,
    env: { ...env, FACET_NARRATIVE_DATABASE_URL: pgUrl, TIDE_ALLOW_PG_IN_TESTS: "1" },
    encoding: "utf8",
    timeout: 120_000,
  });
  assert.equal(res.status, expectCode, `facet spec ${args.join(" ")}\nstdout=${res.stdout}\nstderr=${res.stderr}`);
  if (expectCode !== 0) return { stdout: res.stdout, stderr: res.stderr };
  const line = String(res.stdout ?? "").trim().split("\n").filter(Boolean).pop();
  return JSON.parse(line);
}

test("facet spec CLI: contract, capability, memory writeback/context/health/eval, interaction, perspective", { skip }, async () => {
  const stamp = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
  const tenantId = `cli${stamp}`;
  const projectId = "finddata";
  const scope = `task:cli-smoke-${stamp}`;
  const capId = `ztest.cli.${stamp}`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facet-spec-cli-"));
  const pool = new pg.Pool({ connectionString: pgUrl, max: 2 });

  try {
    // 1. Static contract audit: the Harness changes resolve cleanly.
    const contract = runSpec(["contract", "--static", "--blueprint", "long-term-collaboration"]);
    assert.equal(contract.ok, true);
    assert.equal(contract.contract.schema, "harness-contract-audit/1");
    assert.equal(contract.contract.summary.contractStories, 15);
    assert.equal(contract.contract.summary.openGateFailures, 0);
    assert.ok(contract.contract.summary.changesWithContract >= 13, `expected the Harness changes + facet-memory-lineage-diff contract, got ${contract.contract.summary.changesWithContract}`);

    // 2. Capability ledger: register ready capability, record a reuse event.
    const capFile = path.join(tmp, "cap.json");
    fs.writeFileSync(
      capFile,
      JSON.stringify({
        id: capId,
        tenantId,
        kind: "service",
        name: "CLI 冒烟能力",
        status: "ready",
        contract: "纯函数+PG+CLI 可见",
        owner: "test",
        version: "1.0.0",
        tags: ["cli", "test"],
        sourceRefs: ["test/harness-spec-cli.test.mjs"],
        tests: ["test/harness-spec-cli.test.mjs"],
      }),
    );
    const reg = runSpec(["capability", "register", "--file", capFile]);
    assert.equal(reg.capability.id, capId);
    assert.equal(reg.capability.status, "ready");
    const reuse = runSpec([
      "capability", "reuse",
      "--capability", capId,
      "--change", "facet-spec-harness-contract",
      "--evidence", "test/harness-spec-cli.test.mjs",
      "--outcome", "reused",
      "--tenant", tenantId,
    ]);
    assert.equal(reuse.event.outcome, "reused");
    const list = runSpec(["capability", "list", "--status", "ready", "--tenant", tenantId]);
    const found = list.capabilities.find((c) => c.id === capId);
    assert.ok(found, "registered capability must be listed");
    assert.equal(found.reuseCount, 1);

    // 3. Memory writeback → accepted receipt + active entry.
    const candidateFile = path.join(tmp, "candidate.json");
    fs.writeFileSync(
      candidateFile,
      JSON.stringify({
        tenantId,
        projectId,
        scope,
        kind: "decision",
        subject: "cli-memory-address",
        title: "CLI 冒烟结论",
        body: "同一地址下 ACP 与 CDP 读取同一版本记忆；CDP 走 prompt 注入。",
        confidence: 0.9,
        evidenceRefs: ["test/harness-spec-cli.test.mjs"],
        tags: ["multi-harness"],
        source: { harness: "doubao-acp", role: "operator", taskId: `cli-smoke-${stamp}` },
      }),
    );
    const wb = runSpec(["memory", "writeback", "--file", candidateFile]);
    assert.equal(wb.receipt.status, "accepted");
    assert.equal(wb.receipt.code, "MEMORY_WRITEBACK_ACCEPTED");
    assert.equal(wb.entry.status, "active");
    assert.equal(wb.entry.addressKey, `hmem:${tenantId}:${projectId}:${scope}`);
    assert.ok(wb.entry.entryId);

    // 4. Same address/version across ACP and CDP; CDP transport is prompt-based.
    const ctxArgs = ["memory", "context", "--tenant", tenantId, "--project", projectId, "--scope", scope];
    const cdp = runSpec([...ctxArgs, "--harness", "doubao-cdp", "--format", "json"]);
    const acp = runSpec([...ctxArgs, "--harness", "doubao-acp", "--format", "json"]);
    assert.equal(cdp.pack.schema, "harness-memory-contract/1");
    assert.equal(cdp.pack.address.key, `hmem:${tenantId}:${projectId}:${scope}`);
    assert.equal(cdp.pack.harness.liveMcp, false);
    assert.equal(cdp.pack.harness.promptInjection, true);
    assert.equal(cdp.pack.harness.reason, "cdp-bridge-no-mcp");
    assert.equal(acp.pack.harness.liveMcp, true);
    assert.equal(cdp.pack.version, acp.pack.version);
    assert.deepEqual(cdp.pack.citations.map((c) => c.ref), acp.pack.citations.map((c) => c.ref));
    assert.ok(cdp.pack.citations.length >= 1);
    assert.match(cdp.pack.writebackContract.api, /\/api\/harness\/memory\/candidates/);
    const md = spawnSync(
      process.execPath,
      [FACET_CLI, "spec", ...ctxArgs, "--harness", "doubao-cdp", "--format", "md"],
      { cwd: ROOT, env: { ...process.env, FACET_NARRATIVE_DATABASE_URL: pgUrl, TIDE_ALLOW_PG_IN_TESTS: "1" }, encoding: "utf8", timeout: 120_000 },
    );
    assert.equal(md.status, 0, md.stderr);
    assert.match(md.stdout, /跨 Harness 记忆上下文包/);
    assert.match(md.stdout, /cdp-bridge-no-mcp/);
    assert.match(md.stdout, /POST \/api\/harness\/memory\/candidates/);

    // 5. Health real values for this tenant; eval consistent across harnesses.
    const health = runSpec(["memory", "health", "--tenant", tenantId]);
    assert.equal(health.health.schema, "harness-memory-health/1");
    assert.equal(health.health.active, 1);
    assert.equal(health.health.writeback.candidates, 1);
    assert.equal(health.health.writeback.receipts, 1);
    assert.equal(health.health.writeback.candidateReceiptCoverage, 1);
    assert.equal(health.board.available, true);
    const evalRes = runSpec(["memory", "eval", "--tenant", tenantId, "--project", projectId, "--scope", scope, "--harnesses", "doubao-acp,doubao-cdp"]);
    assert.equal(evalRes.eval.schema, "harness-memory-eval/1");
    assert.equal(evalRes.eval.consistent, true);
    assert.equal(evalRes.eval.checked, 2);
    assert.ok(evalRes.eval.recalledMemoryIds.includes(wb.entry.entryId));

    // 5b. Bitemporal as-of CLI: corrected writeback supersedes the old entry;
    // default recall returns current only, --as-of returns the old version marked 已失效.
    const revisedFile = path.join(tmp, "candidate-revised.json");
    fs.writeFileSync(
      revisedFile,
      JSON.stringify({
        tenantId,
        projectId,
        scope,
        kind: "decision",
        subject: "cli-memory-address",
        title: "CLI 冒烟结论（修订）",
        body: "更正后的现行结论：周发布。",
        confidence: 0.95,
        evidenceRefs: ["test/harness-spec-cli.test.mjs"],
        tags: ["multi-harness"],
        source: { harness: "doubao-acp", role: "operator", taskId: `cli-smoke-${stamp}` },
      }),
    );
    const wb2 = runSpec(["memory", "writeback", "--file", revisedFile]);
    assert.notEqual(wb2.entry.entryId, wb.entry.entryId);
    assert.deepEqual(wb2.entry.supersedes, [wb.entry.entryId]);
    const currentCtx = runSpec([...ctxArgs, "--harness", "doubao-acp", "--format", "json"]);
    assert.deepEqual(currentCtx.pack.citations.map((c) => c.entryId), [wb2.entry.entryId]);
    const histCtx = runSpec([...ctxArgs, "--harness", "doubao-acp", "--as-of", String(wb.entry.createdAt), "--format", "json"]);
    assert.deepEqual(histCtx.pack.citations.map((c) => c.entryId), [wb.entry.entryId]);
    assert.equal(histCtx.pack.citations[0].stale, true);
    assert.equal(histCtx.pack.citations[0].validity, "superseded");
    assert.equal(histCtx.pack.citations[0].supersededBy, wb2.entry.entryId);
    assert.match(histCtx.pack.sections[0].staleNote, /已失效/);
    const histEntries = runSpec(["memory", "entries", "--tenant", tenantId, "--project", projectId, "--scope", scope, "--as-of", String(wb.entry.createdAt)]);
    assert.deepEqual(histEntries.entries.map((e) => e.entryId), [wb.entry.entryId]);
    assert.equal(histEntries.entries[0].stale, true);

    // 6. Structured interaction → persistence → ack; decision requires evidence.
    const interactionFile = path.join(tmp, "interaction.json");
    fs.writeFileSync(
      interactionFile,
      JSON.stringify({
        tenantId,
        projectId,
        taskId: `cli-smoke-${stamp}`,
        intent: "request",
        from: { agentId: "agent-a", harness: "doubao-acp" },
        to: { agentId: "agent-b", harness: "doubao-cdp" },
        summary: "请核对记忆注入版本",
        evidenceRefs: ["test/harness-spec-cli.test.mjs"],
        obligation: { assignee: "agent-b" },
      }),
    );
    const posted = runSpec(["interaction", "post", "--file", interactionFile]);
    assert.equal(posted.interaction.status, "open");
    const acked = runSpec(["interaction", "ack", "--id", posted.interaction.interactionId, "--by", "agent-b"]);
    assert.equal(acked.interaction.status, "acked");
    assert.ok(acked.interaction.ackedAt > 0);
    const ilist = runSpec(["interaction", "list", "--tenant", tenantId, "--project", projectId]);
    assert.equal(ilist.interactions.length, 1);
    assert.equal(ilist.interactions[0].interactionId, posted.interaction.interactionId);

    const badDecisionFile = path.join(tmp, "bad-decision.json");
    fs.writeFileSync(
      badDecisionFile,
      JSON.stringify({
        tenantId,
        projectId,
        intent: "decision",
        from: { agentId: "agent-a" },
        summary: "无证据拍板",
      }),
    );
    const bad = runSpec(["interaction", "post", "--file", badDecisionFile], { expectCode: 1 });
    assert.match(bad.stderr, /INTERACTION_EVIDENCE_MISSING/);

    // 7. Perspective projection: all_tasks works; unknown task is explicit.
    const all = runSpec(["perspective", "--tenant", tenantId, "--project", projectId, "--scope", "all_tasks"]);
    assert.equal(all.perspective.schema, "perspective-ledger/1");
    assert.equal(all.perspective.scope, "all_tasks");
    assert.ok(all.perspective.summary.tasks >= 1);
    assert.ok(all.perspective.interactions.some((i) => i.interactionId === posted.interaction.interactionId));
    const missing = runSpec(["perspective", "--tenant", tenantId, "--project", projectId, "--scope", "task", "--target", "nope"], { expectCode: 1 });
    assert.match(missing.stderr, /PERSPECTIVE_NOT_FOUND/);
  } finally {
    try {
      await pool.query("DELETE FROM harness_memory_entries WHERE tenant_id = $1", [tenantId]);
      await pool.query("DELETE FROM harness_memory_candidates WHERE tenant_id = $1", [tenantId]);
      await pool.query("DELETE FROM harness_memory_receipts WHERE tenant_id = $1", [tenantId]);
      await pool.query("DELETE FROM harness_agent_interactions WHERE tenant_id = $1", [tenantId]);
      await pool.query("DELETE FROM harness_capability_reuse_events WHERE capability_id = $1", [capId]);
      await pool.query("DELETE FROM harness_capabilities WHERE capability_id = $1", [capId]);
    } catch { /* cleanup is best-effort */ }
    try { await pool.end(); } catch { /* best-effort */ }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});