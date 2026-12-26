// Real PG integration: work-session memory contract injection reaches both
// CDP bridge (no live MCP) and ACP-style harnesses with the same pack version.
import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import { openWorkHarnessSession } from "../facet/cli/work-session.mjs";
import { createHarnessLayerStore } from "../lib/harness-layer-store.js";
import { resolveWorkNarrativePgUrl } from "../lib/work-narrative-store.js";

const pgUrl = resolveWorkNarrativePgUrl({ env: process.env });
const skip = !process.env.TIDE_ALLOW_PG_IN_TESTS || !pgUrl ? "TIDE_ALLOW_PG_IN_TESTS=1 + shared PG required" : false;

const T0 = Date.UTC(2026, 11, 26, 10, 0, 0);

function fakeSession() {
  return {
    async turn() { return { text: "ok", stopReason: "end_turn" }; },
    async stop() {},
  };
}

function specEnv(harness, extra = {}) {
  return {
    ...process.env,
    FACET_WORK_ACP_SPEC: JSON.stringify({ command: process.execPath, args: ["-e", ""], harness }),
    FACET_WORK_MEMORY_CONTEXT: "1",
    FACET_WORK_NARRATIVE_MEMORY_RETRIEVAL: "0",
    ...extra,
  };
}

test("work session injects same memory context pack into CDP promptPrefix and ACP systemPrompt", { skip }, async () => {
  const stamp = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
  const tenantId = `wsm${stamp}`;
  const capId = `cap.zzz-work-session-memory-${stamp}`;
  const projectId = "finddata";
  const taskId = `memory-card-${stamp}`;
  const scope = `task:${taskId}`;
  const store = createHarnessLayerStore({ env: process.env, now: () => T0 });
  try {
    await store.upsertCapability({
      id: capId,
      kind: "service",
      name: "work session 记忆注入",
      status: "ready",
      contract: "ACP/CDP 同地址同上下文包",
      sourceRefs: ["facet/cli/work-session.mjs"],
      tests: ["test/harness-work-session-memory.test.mjs"],
    });
    const written = await store.writeMemoryCandidate({
      tenantId,
      projectId,
      scope,
      kind: "decision",
      subject: "cdp-memory-delivery",
      title: "CDP 桥无 MCP，依靠 prompt 记忆包注入",
      body: "CDP 桥丢弃 mcpServers，因此平台在开工前把同一记忆地址的上下文包渲染进 promptPrefix。",
      confidence: 0.93,
      evidenceRefs: ["test/harness-work-session-memory.test.mjs"],
      source: { harness: "doubao-acp", role: "architect", taskId },
    }, { actor: "test", nowMs: T0 });
    assert.equal(written.receipt.status, "accepted");

    let cdpCaptured = null;
    const cdpCard = {
      schema: "run-card/1",
      id: taskId,
      input: { prompt: "continue the work", cwd: os.tmpdir(), tenantId, projectId },
      requires: { kinds: ["harness"], capabilities: [] },
      acceptance: [{ id: "ran", kind: "command-succeeds" }],
      budget: {},
      deadline: { seconds_max: 60 },
      allowed_harnesses: ["doubao-cdp"],
    };
    const cdpOpened = await openWorkHarnessSession({ id: taskId, card: cdpCard }, {
      env: specEnv("doubao-cdp"),
      cwd: os.tmpdir(),
      acp: {
        openAcpSession: async (args) => {
          cdpCaptured = args;
          return { session: fakeSession(), agent: { harness: "doubao-cdp" }, sessionId: "sid-cdp" };
        },
      },
    });
    assert.ok(cdpCaptured, "openAcpSession called");
    assert.equal(cdpCaptured.mcpServers, undefined, "CDP bridge receives no live MCP rows");
    assert.ok(cdpCaptured.systemPrompt.includes("跨 Harness 记忆上下文包"), "CDP gets prompt-injected memory pack");
    assert.ok(cdpCaptured.systemPrompt.includes("CDP 桥无 MCP，依靠 prompt 记忆包注入"));
    assert.ok(cdpCaptured.systemPrompt.includes(`hmem:${tenantId}:${projectId}:${scope}`));
    assert.ok(cdpCaptured.systemPrompt.includes("cdp-bridge-no-mcp"));
    assert.ok(cdpCaptured.systemPrompt.includes("POST /api/harness/memory/candidates"));
    assert.equal(cdpOpened.promptPrefix, cdpCaptured.systemPrompt, "non-ACP-meta harness gets memory pack as promptPrefix too");
    assert.equal(cdpOpened.harnessMemory.address, `hmem:${tenantId}:${projectId}:${scope}`);
    assert.equal(cdpOpened.harnessMemory.harness.liveMcp, false);
    assert.equal(cdpOpened.harnessMemory.harness.reason, "cdp-bridge-no-mcp");
    assert.ok(cdpOpened.harnessMemory.citations.includes(`memory:harness:${tenantId}:${written.entry.entryId}`));
    assert.ok(cdpOpened.harnessMemory.capabilities.length > 0, "context pack carries ready ledger capabilities");
    assert.ok((await store.getCapability(capId))?.status === "ready", "work-session capability registered ready");

    let acpCaptured = null;
    const acpOpened = await openWorkHarnessSession({ id: taskId, card: { ...cdpCard, allowed_harnesses: ["claude"] } }, {
      env: specEnv("claude"),
      cwd: os.tmpdir(),
      acp: {
        openAcpSession: async (args) => {
          acpCaptured = args;
          return { session: fakeSession(), agent: { harness: "claude" }, sessionId: "sid-acp" };
        },
      },
    });
    assert.ok(acpCaptured.systemPrompt.includes("跨 Harness 记忆上下文包"));
    assert.ok(acpCaptured.systemPrompt.includes("CDP 桥无 MCP，依靠 prompt 记忆包注入"));
    assert.equal(acpOpened.promptPrefix, undefined, "claude honors ACP systemPrompt meta");
    assert.equal(acpOpened.harnessMemory.version, cdpOpened.harnessMemory.version, "same address -> same pack version across harnesses");
    assert.deepEqual(acpOpened.harnessMemory.citations, cdpOpened.harnessMemory.citations);
    assert.equal(acpOpened.harnessMemory.harness.liveMcp, true);
    assert.deepEqual(acpOpened.harnessMemory.capabilities, cdpOpened.harnessMemory.capabilities, "same address -> same capability selection across harnesses");
  } finally {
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