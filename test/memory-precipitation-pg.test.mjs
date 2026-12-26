// Real PG + HTTP + CLI + runtime lifecycle tests for memory precipitation:
// runtime turns auto-propose PENDING memory candidates with runtime evidence,
// dedupe/merge idempotently, reuse existing active entries, only explicit accept
// writes active memory + writeback receipt, and injected memory produces
// idempotent reuse receipts (used_count increments once per entry+turn).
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
import { openWorkHarnessSession } from "../facet/cli/work-session.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const FACET_CLI = path.join(ROOT, "facet", "cli", "facet.js");
const pgUrl = resolveWorkNarrativePgUrl({ env: process.env });
const skip = !process.env.TIDE_ALLOW_PG_IN_TESTS || !pgUrl ? "TIDE_ALLOW_PG_IN_TESTS=1 + shared PG required" : false;
const T0 = Date.UTC(2026, 11, 26, 16, 0, 0);

function stamp() {
  return `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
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
    now: () => T0 + 60_000,
  });
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

function proposal({ subject, title, body, kind = "decision", tags = [], evidenceRefs = ["runtime:proposal"] }) {
  return { kind, subject, title, body, confidence: 0.8, tags, evidenceRefs };
}

test("memory precipitation PG store: propose/reuse/merge/supersede/reject + usage receipts + audit", { skip }, async () => {
  const tag = stamp();
  const tenantId = `memprecip-${tag}`;
  const projectId = `proj-${tag}`;
  const scope = `task:mem-${tag}`;
  let clock = T0;
  const store = createHarnessLayerStore({ env: process.env, now: () => clock });
  try {
    await store.ensureSchema();
    // Seed one active entry E0 (explicit writeback autoAccept).
    const seeded = await store.writeMemoryCandidate({
      tenantId, projectId, scope,
      kind: "decision",
      subject: "memory-reuse",
      title: "Reuse injected memory rather than duplicating",
      body: "Record reuse receipts for injected memories on successful turns.",
      confidence: 0.8,
      evidenceRefs: ["seed:e0"],
      tags: ["memory"],
    }, { autoAccept: true, actor: "test", nowMs: T0 + 1 });
    const e0 = seeded.entry;
    assert.equal(e0.status, "active");

    // New subject → pending adopt, never auto-accepted.
    clock = T0 + 10;
    const p1Raw = {
      tenantId, projectId, scope,
      ...proposal({
        kind: "risk",
        subject: "safe-memory-reuse",
        title: "Reuse receipts must be idempotent",
        body: "Same entry + same turn must never double count used_count.",
        evidenceRefs: ["runtime-turn:t1"],
      }),
    };
    const first = await store.proposeMemoryCandidate(p1Raw, { actor: "runtime:test", nowMs: clock });
    assert.equal(first.created, true);
    assert.equal(first.duplicate, false);
    assert.equal(first.candidate.status, "pending");
    assert.equal(first.candidate.recommendation, "adopt");
    assert.equal(first.candidate.tenantId, tenantId);
    assert.equal(first.candidate.projectId, projectId);
    assert.equal(first.candidate.scope, scope);
    assert.equal(first.entry, null);
    assert.equal((await store.listMemoryEntries({ tenantId, status: "active" })).length, 1, "propose never auto-accepts");

    // Same candidate again → merge pending, accumulate evidence.
    clock = T0 + 20;
    const second = await store.proposeMemoryCandidate({ ...p1Raw, evidenceRefs: ["runtime-turn:t2"], tags: ["risk"] }, { nowMs: clock });
    assert.equal(second.created, false);
    assert.equal(second.duplicate, true);
    assert.equal(second.candidate.candidateId, first.candidate.candidateId);
    assert.equal(second.candidate.status, "pending");
    assert.equal(second.candidate.recommendation, "merge");
    assert.deepEqual(second.candidate.evidenceRefs, ["runtime-turn:t1", "runtime-turn:t2"]);
    assert.deepEqual(second.candidate.tags, ["risk"]);

    // Exact active content → reuse existing entry (no new candidate row) and merge evidence.
    clock = T0 + 30;
    const reused = await store.proposeMemoryCandidate({
      tenantId, projectId, scope,
      kind: "decision",
      subject: "memory-reuse",
      title: "Reuse injected memory rather than duplicating",
      body: "Record reuse receipts for injected memories on successful turns.",
      confidence: 0.8,
      evidenceRefs: ["runtime-turn:t3"],
    }, { nowMs: clock });
    assert.equal(reused.created, false);
    assert.equal(reused.duplicate, true);
    assert.equal(reused.reused, true);
    assert.equal(reused.recommendation, "reuse");
    assert.equal(reused.entry.entryId, e0.entryId);
    assert.ok(reused.entry.evidenceRefs.includes("runtime-turn:t3"));
    assert.equal((await store.listMemoryCandidates({ tenantId, projectId, status: "pending" })).length, 1, "reuse created no candidate row");

    // Explicit accept P1 → active entry E1 + receipt; re-observing reuses E1 and accumulates evidence.
    clock = T0 + 40;
    const accepted = await store.acceptMemoryCandidate(first.candidate.candidateId, { actor: "reviewer", nowMs: clock });
    assert.equal(accepted.candidate.status, "accepted");
    assert.equal(accepted.entry.status, "active");
    const e1 = accepted.entry;
    const reobservedAccepted = await store.proposeMemoryCandidate({ ...p1Raw, evidenceRefs: ["runtime-turn:t4"] }, { nowMs: clock + 1 });
    assert.equal(reobservedAccepted.created, false);
    assert.equal(reobservedAccepted.reused, true);
    assert.equal(reobservedAccepted.entry.entryId, e1.entryId);
    assert.equal(reobservedAccepted.recommendation, "reuse");
    assert.ok(reobservedAccepted.candidate.evidenceRefs.includes("runtime-turn:t4"));
    assert.ok(reobservedAccepted.entry.evidenceRefs.includes("runtime-turn:t4"));
    assert.equal((await store.getMemoryCandidate(first.candidate.candidateId)).status, "accepted");

    // Same subject different content → pending candidate recommending supersede; only accept supersedes E0.
    clock = T0 + 50;
    const supersedeRaw = {
      tenantId, projectId, scope,
      kind: "decision",
      subject: "memory-reuse",
      title: "Reuse injected memory and keep one active entry per subject",
      body: "A newer decision supersedes the older active memory on accept.",
      confidence: 0.9,
      evidenceRefs: ["runtime-turn:t5"],
    };
    const supersede = await store.proposeMemoryCandidate(supersedeRaw, { nowMs: clock });
    assert.equal(supersede.created, true);
    assert.equal(supersede.candidate.status, "pending");
    assert.equal(supersede.candidate.recommendation, "supersede");
    assert.equal(supersede.candidate.matches[0].entryId, e0.entryId);
    assert.equal((await store.getMemoryEntry(e0.entryId)).status, "active", "supersede waits for explicit accept");
    const superseded = await store.acceptMemoryCandidate(supersede.candidate.candidateId, { actor: "reviewer", nowMs: clock + 1 });
    assert.equal(superseded.entry.status, "active");
    assert.equal((await store.getMemoryEntry(e0.entryId)).status, "superseded");
    const e2 = superseded.entry;

    // Rejected candidates never auto-revive; repeat observations merge evidence only.
    clock = T0 + 60;
    const rejectRaw = {
      tenantId, projectId, scope,
      kind: "open_question",
      subject: "discard-this",
      title: "Should we keep ephemeral debug note?",
      body: "Debug note that reviewers reject.",
      evidenceRefs: ["runtime-turn:t6"],
    };
    const rejectCand = await store.proposeMemoryCandidate(rejectRaw, { nowMs: clock });
    assert.equal(rejectCand.created, true);
    const rejected = await store.rejectMemoryCandidate(rejectCand.candidate.candidateId, { reason: "one-off note", actor: "reviewer", nowMs: clock + 1 });
    assert.equal(rejected.candidate.status, "rejected");
    const reRejected = await store.proposeMemoryCandidate({ ...rejectRaw, evidenceRefs: ["runtime-turn:t7"] }, { nowMs: clock + 2 });
    assert.equal(reRejected.created, false);
    assert.equal(reRejected.candidate.status, "rejected");
    assert.equal(reRejected.recommendation, "rejected");
    assert.deepEqual(reRejected.candidate.evidenceRefs, ["runtime-turn:t6", "runtime-turn:t7"]);
    assert.equal((await store.listMemoryEntries({ tenantId, scope, status: "active" })).length, 2, "only E1 and E2 active");

    // Reuse receipts: deterministic per (entryId, turnKey), cross-tenant skipped, used_count once per turn.
    const otherTenantEntry = (await store.writeMemoryCandidate({
      tenantId: `${tenantId}-other`, projectId, scope,
      kind: "fact", subject: "foreign", title: "Foreign tenant memory", body: "Must never be counted for another tenant.",
      evidenceRefs: ["seed:foreign"],
    }, { autoAccept: true, nowMs: clock + 3 })).entry;
    const usage1 = await store.recordMemoryUsage({
      entryIds: [e1.entryId, e2.entryId, "me:does-not-exist", otherTenantEntry.entryId],
      tenantId, projectId, harness: "doubao-acp", turnKey: "turn:u1", assemblyId: "asm:u1", nowMs: clock + 4,
    });
    assert.equal(usage1.schema, "memory-reuse-receipt/1");
    assert.equal(usage1.requested, 4);
    assert.equal(usage1.recorded, 2);
    assert.equal(usage1.duplicate, 0);
    assert.equal(usage1.skipped, 2);
    assert.equal((await store.getMemoryEntry(e1.entryId)).usedCount, 1);
    assert.equal((await store.getMemoryEntry(e2.entryId)).usedCount, 1);
    assert.equal((await store.getMemoryEntry(otherTenantEntry.entryId)).usedCount, 0);
    assert.ok(usage1.events.filter((e) => e.recorded).every((e) => e.evidenceRef === "runtime-turn:turn:u1"));
    const usageReplay = await store.recordMemoryUsage({
      entryIds: [e1.entryId, e2.entryId, "me:does-not-exist", otherTenantEntry.entryId],
      tenantId, projectId, harness: "doubao-cdp", turnKey: "turn:u1", assemblyId: "asm:u1", nowMs: clock + 5,
    });
    assert.equal(usageReplay.recorded, 0);
    assert.equal(usageReplay.duplicate, 2);
    assert.equal(usageReplay.skipped, 2);
    assert.equal((await store.getMemoryEntry(e1.entryId)).usedCount, 1, "same turn never double counts");
    const usage2 = await store.recordMemoryUsage({ entryIds: [e1.entryId], tenantId, projectId, harness: "doubao-acp", turnKey: "turn:u2", nowMs: clock + 6 });
    assert.equal(usage2.recorded, 1);
    assert.equal((await store.getMemoryEntry(e1.entryId)).usedCount, 2);
    const events = await store.listMemoryUsageEvents({ tenantId, entryId: e1.entryId, limit: 20 });
    assert.equal(events.length, 2);
    assert.ok(events.every((e) => e.eventId.startsWith("mue:")));

    const audit = await store.memoryPrecipitationAudit({ tenantId, projectId });
    assert.equal(audit.schema, "memory-precipitation-audit/1");
    assert.equal(audit.total, 4);
    assert.equal(audit.pending, 0);
    assert.equal(audit.accepted, 3);
    assert.equal(audit.rejected, 1);
    assert.equal(audit.usageReceipts.total, 3);
    assert.equal(audit.usageReceipts.entries, 2);
    assert.equal(audit.entries.active, 2);
    assert.equal(audit.entries.reused, 2);
    assert.equal(audit.entries.usedCount, 3);
    const filtered = await store.listMemoryCandidates({ tenantId, projectId, recommendation: "supersede" });
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].candidateId, supersede.candidate.candidateId);
  } finally {
    await store.close();
  }
});

test("memory candidates HTTP + CLI + overview surface (real PG)", { skip }, async () => {
  const tag = stamp();
  const tenantId = `memprecipapi${tag}`;
  const projectId = "finddata";
  const scope = `task:memapi-${tag}`;
  const app = await startApp();
  const headers = { "content-type": "application/json", "x-test-user": "mem-precip-test@local", "x-test-tenant": tenantId };
  try {
    assert.equal((await fetch(`${app.base}/api/harness/memory/candidates`)).status, 401);

    const pendingBody = {
      projectId, scope, autoAccept: false,
      kind: "decision", subject: "http-pending", title: "HTTP pending memory", body: "Await explicit accept over HTTP.",
      evidenceRefs: ["manual:http-1"],
    };
    const created = await fetch(`${app.base}/api/harness/memory/candidates`, { method: "POST", headers, body: JSON.stringify(pendingBody) });
    assert.equal(created.status, 201);
    const createdJson = await created.json();
    assert.equal(createdJson.ok, true);
    assert.equal(createdJson.candidate.status, "pending");
    const pendingId = createdJson.candidate.candidateId;

    const duplicate = await fetch(`${app.base}/api/harness/memory/candidates`, { method: "POST", headers, body: JSON.stringify(pendingBody) });
    assert.equal(duplicate.status, 200);
    assert.equal((await duplicate.json()).duplicate, true);

    let list = await (await fetch(`${app.base}/api/harness/memory/candidates?projectId=${projectId}&tenantId=${tenantId}`, { headers })).json();
    assert.equal(list.candidates.length, 1);
    assert.equal(list.candidates[0].candidateId, pendingId);
    assert.equal(list.candidates[0].status, "pending");

    let overview = await (await fetch(`${app.base}/api/harness/overview?projectId=${projectId}&tenantId=${tenantId}`, { headers })).json();
    assert.equal(overview.ok, true);
    assert.equal(overview.memory.candidates.total, 1);
    assert.equal(overview.memory.candidates.pending, 1);
    assert.equal(overview.memory.candidates.accepted, 0);
    assert.equal(overview.memory.candidates.recent[0].candidateId, pendingId);
    assert.equal(overview.memory.candidates.audit.schema, "memory-precipitation-audit/1");

    const accepted = await fetch(`${app.base}/api/harness/memory/candidates/${pendingId}/accept`, {
      method: "POST", headers, body: JSON.stringify({ tenantId, projectId, actor: "reviewer" }),
    });
    assert.equal(accepted.status, 200);
    const acceptedJson = await accepted.json();
    assert.equal(acceptedJson.candidate.status, "accepted");
    assert.equal(acceptedJson.entry.status, "active");
    assert.equal(acceptedJson.receipt.status, "accepted");
    const replayAccept = await fetch(`${app.base}/api/harness/memory/candidates/${pendingId}/accept`, {
      method: "POST", headers, body: JSON.stringify({ tenantId, projectId }),
    });
    assert.equal(replayAccept.status, 200);
    assert.equal((await replayAccept.json()).duplicate, true);

    const rejectBody = {
      projectId, scope, autoAccept: false,
      kind: "risk", subject: "http-reject", title: "HTTP rejectable memory", body: "Should be rejected via HTTP.",
      evidenceRefs: ["manual:http-2"],
    };
    const second = await (await fetch(`${app.base}/api/harness/memory/candidates`, { method: "POST", headers, body: JSON.stringify(rejectBody) })).json();
    const rejected = await fetch(`${app.base}/api/harness/memory/candidates/${second.candidate.candidateId}/reject`, {
      method: "POST", headers, body: JSON.stringify({ tenantId, projectId, reason: "not durable" }),
    });
    assert.equal(rejected.status, 200);
    assert.equal((await rejected.json()).candidate.status, "rejected");

    overview = await (await fetch(`${app.base}/api/harness/overview?projectId=${projectId}&tenantId=${tenantId}`, { headers })).json();
    assert.equal(overview.memory.candidates.total, 2);
    assert.equal(overview.memory.candidates.pending, 0);
    assert.equal(overview.memory.candidates.accepted, 1);
    assert.equal(overview.memory.candidates.rejected, 1);
    assert.equal(overview.memory.candidates.audit.entries.active, 1);
    assert.equal(overview.memory.candidates.audit.usageReceipts.total, 0);

    const rejectedList = await (await fetch(`${app.base}/api/harness/memory/candidates?projectId=${projectId}&tenantId=${tenantId}&status=rejected`, { headers })).json();
    assert.equal(rejectedList.candidates.length, 1);
    assert.equal(rejectedList.candidates[0].candidateId, second.candidate.candidateId);

    const cliList = runSpec(["memory", "candidates", "--tenant", tenantId, "--project", projectId]);
    assert.equal(cliList.ok, true);
    assert.equal(cliList.candidates.length, 2);
    const cliPending = runSpec(["memory", "candidates", "--tenant", tenantId, "--project", projectId, "--status", "accepted"]);
    assert.equal(cliPending.candidates.length, 1);
    assert.equal(cliPending.candidates[0].candidateId, pendingId);
    const cliAudit = runSpec(["memory", "audit", "--tenant", tenantId, "--project", projectId]);
    assert.equal(cliAudit.ok, true);
    assert.equal(cliAudit.audit.total, 2);
    assert.equal(cliAudit.audit.accepted, 1);
    assert.equal(cliAudit.audit.rejected, 1);
    assert.equal(cliAudit.audit.entries.active, 1);
    const cliUsage = runSpec(["memory", "usage", "--tenant", tenantId]);
    assert.equal(cliUsage.ok, true);
    assert.deepEqual(cliUsage.events, []);
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
  }
});

test("runtime lifecycle auto-precipitates pending memories and records idempotent reuse receipts for injected memory", { skip }, async () => {
  const env = { ...process.env, TIDE_ALLOW_PG_IN_TESTS: "1" };
  const store = createHarnessLayerStore({ env });
  await store.ensureSchema();
  const tag = stamp();
  const tenantId = `mempreciplife-${tag}`;
  const projectId = `proj-${tag}`;
  const scope = `task:mem-${tag}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-mem-precip-life-"));
  const sessionKey = `goal:mem-${tag}`;
  const baseEnv = {
    ...process.env,
    FACET_WORK_ACP_SPEC: JSON.stringify({ command: process.execPath, args: ["-e", "process.exit(0)"], harness: "acp", cwd: dir }),
    FACET_WORK_MEMORY_CONTEXT: "1",
    FACET_WORK_CAPSET_CONTEXT: "0",
    FACET_RUNTIME_AUDIT: "1",
    FACET_SANDBOX_OS: "0",
  };
  delete baseEnv.FACET_NARRATIVE_DATABASE_URL;
  delete baseEnv.TIDE_PG_HOST;
  delete baseEnv.TIDE_PG_URL;
  const makeTask = (id, prompt) => ({
    id,
    card: {
      schema: "run-card/1",
      id,
      title: `memory ${id}`,
      input: { prompt, cwd: dir, sessionKey, tenantId, projectId, memoryScope: scope, changeId: "facet-memory-precipitation", harnessRetry: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 5 } },
      allowed_harnesses: ["acp"],
    },
  });
  let turnCalls = 0;
  let lastSystemPrompt = "";
  const acp = {
    openAcpSession: async ({ sessionId, work, systemPrompt }) => {
      assert.equal(work, dir);
      if (systemPrompt) lastSystemPrompt = systemPrompt;
      return {
        session: {
          async turn(prompt) {
            turnCalls += 1;
            if (String(prompt).includes("FAIL")) throw new Error("acp boom");
            return {
              text: `memory turn done ${turnCalls}`,
              stopReason: "end_turn",
              resumed: "new",
              memoryProposals: [
                proposal({
                  kind: "decision",
                  subject: "runtime-memory-decision",
                  title: "Runtime turns propose durable memory",
                  body: "Successful turns propose pending memories with runtime evidence.",
                  tags: ["runtime"],
                  evidenceRefs: ["runtime:proposal-1"],
                }),
                proposal({
                  kind: "risk",
                  subject: "runtime-memory-risk",
                  title: "Memory proposals stay pending until accepted",
                  body: "Never auto-accept runtime memory proposals.",
                  tags: ["risk"],
                  evidenceRefs: ["runtime:proposal-2"],
                }),
              ],
            };
          },
          async stop() {},
        },
        agent: { harness: "acp" },
        sessionId,
        sandboxEnforcement: { backend: "test-policy", workspaceWrites: "process-cwd", hostWrites: "policy-only", secrets: "env-allowlist", network: "declared-allowlist-audit-only" },
      };
    },
  };
  try {
    // Seed active memory E0 at the task scope; runtime pack injects it.
    const seeded = await store.writeMemoryCandidate({
      tenantId, projectId, scope,
      kind: "decision",
      subject: "injected-memory",
      title: "Inject active memory into runtime context",
      body: "The runtime memory context pack carries all active memories for the task scope.",
      confidence: 0.9,
      evidenceRefs: ["seed:e0"],
    }, { autoAccept: true, actor: "test" });
    const e0 = seeded.entry;

    // Turn 1: E0 injected and counted once; two proposals land pending adopt.
    const task1 = makeTask(`task-${tag}-1`, "remember turn 1");
    const opened1 = await openWorkHarnessSession(task1, { env: baseEnv, cwd: dir, harnessLayerStore: store, acp });
    let first;
    try {
      first = await opened1.session.turn("remember turn 1", { taskId: task1.id });
    } finally {
      await opened1.session.stop();
    }
    assert.equal(first.text, "memory turn done 1");
    assert.equal(opened1.runtimeAudit.memoryEntries, 1);
    assert.ok(lastSystemPrompt.includes("Inject active memory into runtime context"), "memory pack reached the harness session systemPrompt");
    assert.equal(first.runtimeAudit.memoryCandidates.proposed, 2);
    assert.equal(first.runtimeAudit.memoryCandidates.created, 2);
    assert.equal(first.runtimeAudit.memoryCandidates.failed, 0);
    assert.equal(first.runtimeAudit.memoryReuse.requested, 1);
    assert.equal(first.runtimeAudit.memoryReuse.recorded, 1);
    assert.equal(first.runtimeAudit.memoryReuse.events[0].entryId, e0.entryId);
    assert.equal((await store.getMemoryEntry(e0.entryId)).usedCount, 1);

    let candidates = await store.listMemoryCandidates({ tenantId, projectId, limit: 50 });
    assert.equal(candidates.length, 3, "seed accepted candidate + two runtime pending candidates");
    let pendingCandidates = candidates.filter((c) => c.status === "pending");
    assert.equal(pendingCandidates.length, 2);
    assert.ok(pendingCandidates.every((c) => c.recommendation === "adopt"));
    assert.ok(candidates.every((c) => c.scope === scope && c.tenantId === tenantId && c.projectId === projectId));
    assert.ok(pendingCandidates.every((c) => c.source?.harness === "acp"));
    assert.ok(pendingCandidates.every((c) => c.evidenceRefs.some((ref) => ref.startsWith("runtime-turn:turn:"))));
    const p1 = pendingCandidates.find((c) => c.subject === "runtime-memory-decision");
    const p2 = pendingCandidates.find((c) => c.subject === "runtime-memory-risk");
    assert.equal(p1.source.taskId, task1.id);
    assert.equal(p1.source.changeId, "facet-memory-precipitation");

    const execs1 = await store.listRuntimeExecutions({ tenantId, projectId, sessionKey });
    assert.equal(execs1.length, 1);
    assert.equal(execs1[0].metadata.memoryCandidates.created, 2);
    assert.equal(execs1[0].metadata.memoryReuse.recorded, 1);
    const ckpts1 = await store.listRuntimeCheckpoints({ tenantId, projectId, sessionKey });
    assert.equal(ckpts1.length, 1);
    assert.equal(ckpts1[0].state.memoryCandidateIds.length, 2);
    assert.deepEqual(ckpts1[0].state.memoryReusedEntryIds, [e0.entryId]);
    assert.equal((await store.listMemoryEntries({ tenantId, projectId, scope, status: "active" })).length, 1, "auto precipitation never accepts");

    // Turn 2 (new task): E0 counted again; proposals merge pending rows without duplicating.
    const task2 = makeTask(`task-${tag}-2`, "remember turn 2");
    const opened2 = await openWorkHarnessSession(task2, { env: baseEnv, cwd: dir, harnessLayerStore: store, acp });
    let second;
    try {
      second = await opened2.session.turn("remember turn 2", { taskId: task2.id });
    } finally {
      await opened2.session.stop();
    }
    assert.equal(second.runtimeAudit.memoryCandidates.proposed, 2);
    assert.equal(second.runtimeAudit.memoryCandidates.created, 0);
    assert.equal(second.runtimeAudit.memoryCandidates.duplicate, 2);
    assert.equal(second.runtimeAudit.memoryReuse.recorded, 1);
    assert.equal((await store.getMemoryEntry(e0.entryId)).usedCount, 2);
    candidates = await store.listMemoryCandidates({ tenantId, projectId, limit: 50 });
    pendingCandidates = candidates.filter((c) => c.status === "pending");
    assert.equal(pendingCandidates.length, 2, "dedupe keeps two pending rows");
    assert.ok(pendingCandidates.every((c) => c.recommendation === "merge"));
    assert.ok(pendingCandidates.every((c) => c.evidenceRefs.filter((ref) => ref.startsWith("runtime-turn:")).length >= 2));

    // Explicit accept P1 → E1 active; next turn injects E0+E1 and counts both.
    const accepted = await store.acceptMemoryCandidate(p1.candidateId, { actor: "reviewer" });
    assert.equal(accepted.entry.status, "active");
    const e1 = accepted.entry;
    const task3 = makeTask(`task-${tag}-3`, "remember turn 3");
    const opened3 = await openWorkHarnessSession(task3, { env: baseEnv, cwd: dir, harnessLayerStore: store, acp });
    let third;
    let replay;
    try {
      third = await opened3.session.turn("remember turn 3", { taskId: task3.id });
      replay = await opened3.session.turn("remember turn 3", { taskId: task3.id });
    } finally {
      await opened3.session.stop();
    }
    assert.equal(opened3.runtimeAudit.memoryEntries, 2);
    assert.equal(third.runtimeAudit.memoryCandidates.proposed, 2);
    assert.equal(third.runtimeAudit.memoryCandidates.created, 0);
    assert.equal(third.runtimeAudit.memoryCandidates.duplicate, 2);
    assert.equal(third.runtimeAudit.memoryCandidates.reused, 1, "accepted P1 proposal reuses active entry");
    assert.equal(third.runtimeAudit.memoryReuse.requested, 2);
    assert.equal(third.runtimeAudit.memoryReuse.recorded, 2);
    assert.deepEqual(third.runtimeAudit.memoryReuse.events.filter((e) => e.recorded).map((e) => e.entryId).sort(), [e0.entryId, e1.entryId].sort());
    assert.equal((await store.getMemoryEntry(e0.entryId)).usedCount, 3);
    assert.equal((await store.getMemoryEntry(e1.entryId)).usedCount, 1);
    const p1After = await store.getMemoryCandidate(p1.candidateId);
    assert.equal(p1After.status, "accepted");
    assert.equal(p1After.recommendation, "reuse");
    assert.ok(p1After.evidenceRefs.filter((ref) => ref.startsWith("runtime-turn:")).length >= 3);
    const e1After = await store.getMemoryEntry(e1.entryId);
    assert.ok(e1After.evidenceRefs.filter((ref) => ref.startsWith("runtime-turn:")).length >= 2);
    const p2After = await store.getMemoryCandidate(p2.candidateId);
    assert.equal(p2After.status, "pending");
    assert.equal(p2After.recommendation, "merge");

    // Idempotent replay (same task + prompt) returns prior result without re-running or re-counting.
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.runtimeAudit.idempotentReplay, true);
    assert.equal(turnCalls, 3);
    assert.equal((await store.getMemoryEntry(e0.entryId)).usedCount, 3);
    assert.equal((await store.getMemoryEntry(e1.entryId)).usedCount, 1);
    assert.equal((await store.listMemoryUsageEvents({ tenantId, limit: 100 })).length, 4, "1 + 1 + 2 receipts only");

    // Failed turn: no memory precipitation, no reuse receipts, no used_count change.
    const task4 = makeTask(`task-${tag}-4`, "FAIL please");
    const opened4 = await openWorkHarnessSession(task4, { env: baseEnv, cwd: dir, harnessLayerStore: store, acp });
    let failed = null;
    try {
      await opened4.session.turn("FAIL please", { taskId: task4.id });
    } catch (err) {
      failed = err;
    } finally {
      await opened4.session.stop();
    }
    assert.ok(failed, "turn failure propagates");
    assert.equal(failed.runtimeAudit.memoryCandidates, null);
    assert.equal(failed.runtimeAudit.memoryReuse, null);
    assert.equal((await store.getMemoryEntry(e0.entryId)).usedCount, 3);
    assert.equal((await store.getMemoryEntry(e1.entryId)).usedCount, 1);
    const unchanged = await store.listMemoryCandidates({ tenantId, projectId, limit: 50 });
    assert.equal(unchanged.length, 3);
    assert.ok(unchanged.every((c) => c.evidenceRefs.every((ref) => !ref.includes("FAIL"))));

    const audit = await store.memoryPrecipitationAudit({ tenantId, projectId });
    assert.equal(audit.total, 3);
    assert.equal(audit.accepted, 2);
    assert.equal(audit.pending, 1);
    assert.equal(audit.usageReceipts.total, 4);
    assert.equal(audit.usageReceipts.entries, 2);
    assert.equal(audit.entries.active, 2);
    assert.equal(audit.entries.reused, 2);
    assert.equal((await store.listRuntimeLeases({ tenantId })).length, 0);
  } finally {
    await store.close();
  }
});