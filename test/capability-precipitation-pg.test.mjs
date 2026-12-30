// Real PG + HTTP + CLI + runtime lifecycle tests for capability precipitation:
// AI-proposed candidates carry runtime evidence, dedupe/merge idempotently,
// recommend reuse-first, and only explicit promotion creates a ready ledger
// capability (with contract/tests/sourceRefs validation).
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
import { resolveCapabilitySet } from "../packages/facet-kernel/src/capability-assembly.js";
import { openWorkHarnessSession } from "../facet/cli/work-session.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const FACET_CLI = path.join(ROOT, "facet", "cli", "facet.js");
const pgUrl = resolveWorkNarrativePgUrl({ env: process.env });
const skip = !process.env.TIDE_ALLOW_PG_IN_TESTS || !pgUrl ? "TIDE_ALLOW_PG_IN_TESTS=1 + shared PG required" : false;
const T0 = Date.UTC(2026, 11, 26, 14, 0, 0);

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

test("capability precipitation PG store: propose/dedupe/reuse/promote/reject/audit", { skip }, async () => {
  const tag = stamp();
  const tenantId = `precip-${tag}`;
  const projectId = `proj-${tag}`;
  const capId = `cap.skill.repo-review-${tag}`;
  const store = createHarnessLayerStore({ env: process.env, now: () => T0 });
  try {
    await store.ensureSchema();
    // Seed one ready capability in this tenant so reuse-first matching can fire.
    await store.upsertCapability({
      id: capId,
      tenantId,
      kind: "skill",
      name: "repo review",
      status: "ready",
      contract: "review repo pull requests for quality",
      owner: "seed",
      sourceRefs: ["skills/repo-review.md"],
      tests: ["test/repo-review.test.mjs"],
      tags: ["review"],
    });
    const first = await store.proposeCapabilityCandidate({
      tenantId,
      projectId,
      kind: "skill",
      name: "repo-review",
      suggestedCapabilityId: capId,
      contract: "review repo pull requests for quality",
      sourceRefs: ["skills/repo-review.md"],
      sourceKind: "runtime-unbound",
      sourceRef: "runtime-assembly:asm:one:pack:skill-a",
      changeId: "change-1",
      evidenceRefs: ["runtime-turn:turn-1", "runtime-assembly:asm:one"],
    });
    assert.equal(first.created, true);
    assert.equal(first.candidate.status, "proposed");
    assert.equal(first.candidate.recommendation, "reuse");
    assert.equal(first.candidate.ledgerMatches[0].id, capId);
    assert.equal(first.candidate.changeId, "change-1");
    // First observation has contract/sourceRefs but no tests yet → promote fails closed.
    await assert.rejects(
      () => store.promoteCapabilityCandidate(first.candidate.candidateId, { contract: "final contract" }),
      (err) => err.code === "CAPABILITY_TESTS_MISSING",
    );

    const second = await store.proposeCapabilityCandidate({
      tenantId,
      projectId,
      kind: "skill",
      name: "repo-review",
      suggestedCapabilityId: capId,
      contract: "review repo pull requests for quality",
      evidenceRefs: ["runtime-turn:turn-2"],
      tests: ["test/repo-review.test.mjs"],
    });
    assert.equal(second.created, false);
    assert.equal(second.duplicate, true);
    assert.equal(second.candidate.candidateId, first.candidate.candidateId);
    assert.deepEqual(second.candidate.evidenceRefs, ["runtime-turn:turn-1", "runtime-assembly:asm:one", "runtime-turn:turn-2"]);
    assert.deepEqual(second.candidate.tests, ["test/repo-review.test.mjs"]);

    // Promote now that tests + sourceRefs are accumulated.
    const promoted = await store.promoteCapabilityCandidate(first.candidate.candidateId, {
      contract: "review repo pull requests for quality",
      tests: ["test/repo-review.test.mjs"],
      sourceRefs: ["skills/repo-review.md"],
      owner: "team",
    });
    assert.equal(promoted.alreadyPromoted, false);
    assert.equal(promoted.candidate.status, "promoted");
    assert.equal(promoted.candidate.promotedCapabilityId, capId);
    assert.equal(promoted.capability.status, "ready");
    assert.equal(promoted.capability.owner, "team");
    assert.deepEqual(promoted.capability.metadata.evidenceRefs, ["runtime-turn:turn-1", "runtime-assembly:asm:one", "runtime-turn:turn-2"]);
    assert.equal(promoted.capability.metadata.candidateId, first.candidate.candidateId);

    const idempotent = await store.promoteCapabilityCandidate(first.candidate.candidateId, {});
    assert.equal(idempotent.alreadyPromoted, true);
    assert.equal(idempotent.capability.id, capId);
    await assert.rejects(
      () => store.rejectCapabilityCandidate(first.candidate.candidateId, { reason: "nope" }),
      (err) => err.code === "CAPABILITY_CANDIDATE_ALREADY_PROMOTED",
    );

    const rejectable = await store.proposeCapabilityCandidate({
      tenantId,
      projectId,
      kind: "tool",
      name: "throwaway helper",
      contract: "one-off helper",
      evidenceRefs: ["manual:one"],
    });
    assert.equal(rejectable.candidate.recommendation, "adopt");
    const rejected = await store.rejectCapabilityCandidate(rejectable.candidate.candidateId, { reason: "duplicate script", actor: "test" });
    assert.equal(rejected.status, "rejected");
    assert.equal(rejected.rejectionReason, "duplicate script");
    await assert.rejects(
      () => store.promoteCapabilityCandidate(rejectable.candidate.candidateId, { contract: "c", tests: ["t"], sourceRefs: ["s"] }),
      (err) => err.code === "CAPABILITY_CANDIDATE_REJECTED",
    );

    const audit = await store.capabilityCandidateAudit({ tenantId, projectId });
    assert.equal(audit.total, 2);
    assert.equal(audit.proposed, 0);
    assert.equal(audit.promoted, 1);
    assert.equal(audit.rejected, 1);
    assert.equal(audit.evidenceCoverage, 1);
    assert.equal(audit.withTests, 1);
    const list = await store.listCapabilityCandidates({ tenantId, projectId });
    assert.equal(list.length, 2);
    // Re-observing a promoted candidate keeps its decision and recommendation=reuse.
    const reobserved = await store.proposeCapabilityCandidate({
      tenantId,
      projectId,
      kind: "skill",
      name: "repo-review",
      suggestedCapabilityId: capId,
      evidenceRefs: ["runtime-turn:turn-3"],
    });
    assert.equal(reobserved.duplicate, true);
    assert.equal(reobserved.candidate.status, "promoted");
    assert.equal(reobserved.candidate.recommendation, "reuse");
    assert.ok(reobserved.candidate.evidenceRefs.includes("runtime-turn:turn-3"));
  } finally {
    await store.close();
  }
});

test("capability candidates HTTP + CLI + overview surface (real PG)", { skip }, async () => {
  const tag = stamp();
  const tenantId = `precipapi${tag}`;
  const projectId = "finddata";
  const httpCapId = `cap.skill.http-precipitation-${tag}`;
  const cliCapId = `cap.tool.cli-promotion-${tag}`;
  const app = await startApp();
  const headers = { "content-type": "application/json", "x-test-user": "precip-test@local", "x-test-tenant": tenantId };
  try {
    assert.equal((await fetch(`${app.base}/api/harness/capability-candidates`)).status, 401);

    const proposeBody = {
      projectId,
      kind: "skill",
      name: "http precipitation skill",
      suggestedCapabilityId: httpCapId,
      contract: "collect evidence and propose candidate",
      sourceRefs: ["skills/http-skill.md"],
      evidenceRefs: ["manual:http-1"],
      changeId: "facet-capability-precipitation",
    };
    const created = await fetch(`${app.base}/api/harness/capability-candidates`, {
      method: "POST", headers, body: JSON.stringify(proposeBody),
    });
    assert.equal(created.status, 201);
    const createdJson = await created.json();
    assert.equal(createdJson.ok, true);
    assert.equal(createdJson.created, true);
    assert.equal(createdJson.candidate.status, "proposed");
    assert.equal(createdJson.candidate.recommendation, "adopt");
    const candidateId = createdJson.candidate.candidateId;

    const duplicate = await fetch(`${app.base}/api/harness/capability-candidates`, {
      method: "POST", headers, body: JSON.stringify({ ...proposeBody, evidenceRefs: ["manual:http-2"] }),
    });
    assert.equal(duplicate.status, 200);
    const duplicateJson = await duplicate.json();
    assert.equal(duplicateJson.duplicate, true);
    assert.equal(duplicateJson.candidate.candidateId, candidateId);
    assert.deepEqual(duplicateJson.candidate.evidenceRefs, ["manual:http-1", "manual:http-2"]);

    const list = await fetch(`${app.base}/api/harness/capability-candidates?projectId=${projectId}&tenantId=${tenantId}`, { headers });
    assert.equal(list.status, 200);
    const listJson = await list.json();
    assert.equal(listJson.candidates.length, 1);
    assert.equal(listJson.audit.proposed, 1);

    const detail = await fetch(`${app.base}/api/harness/capability-candidates/${candidateId}?tenantId=${tenantId}`, { headers });
    assert.equal(detail.status, 200);
    assert.equal((await detail.json()).candidate.candidateId, candidateId);

    // Cross-tenant detail read → 403 fail closed.
    const cross = await fetch(`${app.base}/api/harness/capability-candidates/${candidateId}`, {
      headers: { ...headers, "x-test-tenant": "other-tenant" },
    });
    assert.equal(cross.status, 403);

    // Overview carries candidate counts and recent rows.
    const overview = await (await fetch(`${app.base}/api/harness/overview?projectId=${projectId}&tenantId=${tenantId}`, { headers })).json();
    assert.equal(overview.ok, true);
    assert.equal(overview.capabilityCandidates.total, 1);
    assert.equal(overview.capabilityCandidates.proposed, 1);
    assert.equal(overview.capabilityCandidates.recent[0].candidateId, candidateId);
    assert.equal(overview.capabilityCandidates.audit.schema, "capability-candidate-audit/1");

    // Promote via HTTP (missing tests/sourceRefs → 400 fail closed).
    const badPromote = await fetch(`${app.base}/api/harness/capability-candidates/${candidateId}/promote`, {
      method: "POST", headers, body: JSON.stringify({ tenantId, projectId, contract: "final contract" }),
    });
    assert.equal(badPromote.status, 400);
    const badJson = await badPromote.json();
    assert.equal(badJson.error, "CAPABILITY_TESTS_MISSING");

    const promoted = await fetch(`${app.base}/api/harness/capability-candidates/${candidateId}/promote`, {
      method: "POST", headers, body: JSON.stringify({
        tenantId, projectId,
        capabilityId: httpCapId,
        contract: "collect evidence and propose candidate",
        tests: ["test/capability-precipitation-pg.test.mjs"],
        sourceRefs: ["skills/http-skill.md"],
      }),
    });
    assert.equal(promoted.status, 201);
    const promotedJson = await promoted.json();
    assert.equal(promotedJson.candidate.status, "promoted");
    assert.equal(promotedJson.capability.status, "ready");
    assert.equal(promotedJson.capability.id, httpCapId);

    const replayPromote = await fetch(`${app.base}/api/harness/capability-candidates/${candidateId}/promote`, {
      method: "POST", headers, body: JSON.stringify({ tenantId, projectId }),
    });
    assert.equal(replayPromote.status, 200);
    assert.equal((await replayPromote.json()).alreadyPromoted, true);

    // CLI: propose → candidates → promote → candidate.
    const cliProposed = runSpec([
      "capability", "propose",
      "--tenant", tenantId, "--project", projectId,
      "--kind", "tool", "--name", "cli precipitation tool",
      "--contract", "tool proposed via cli",
      "--evidence", "manual:cli-1", "--source_refs", "scripts/cli-tool.mjs",
    ]);
    assert.equal(cliProposed.ok, true);
    assert.equal(cliProposed.created, true);
    const cliId = cliProposed.candidate.candidateId;

    const cliList = runSpec(["capability", "candidates", "--tenant", tenantId, "--project", projectId]);
    assert.equal(cliList.ok, true);
    assert.ok(cliList.candidates.some((c) => c.candidateId === cliId));
    assert.equal(cliList.audit.promoted, 1);
    assert.equal(cliList.audit.proposed, 1);

    const cliRejected = runSpec(["capability", "reject", "--id", cliId, "--reason", "cli reject test"]);
    assert.equal(cliRejected.candidate.status, "rejected");
    assert.equal(cliRejected.candidate.rejectionReason, "cli reject test");
    const cliDetail = runSpec(["capability", "candidate", "--id", cliId]);
    assert.equal(cliDetail.candidate.status, "rejected");

    const cliProposed2 = runSpec([
      "capability", "propose",
      "--tenant", tenantId, "--project", projectId,
      "--kind", "tool", "--name", "cli promotion tool",
      "--contract", "tool to promote via cli",
      "--evidence", "manual:cli-2", "--source_refs", "scripts/cli-tool-2.mjs",
    ]);
    const cliPromoted = runSpec([
      "capability", "promote", "--id", cliProposed2.candidate.candidateId,
      "--capability_id", cliCapId,
      "--contract", "tool to promote via cli",
      "--tests", "test/capability-precipitation-pg.test.mjs",
      "--source_refs", "scripts/cli-tool-2.mjs",
    ]);
    assert.equal(cliPromoted.candidate.status, "promoted");
    assert.equal(cliPromoted.capability.status, "ready");
    assert.equal(cliPromoted.capability.id, cliCapId);
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
  }
});

test("runtime lifecycle auto-proposes capability candidates from unbound atoms and result proposals", { skip }, async () => {
  const env = { ...process.env, TIDE_ALLOW_PG_IN_TESTS: "1" };
  const store = createHarnessLayerStore({ env });
  await store.ensureSchema();
  const tag = stamp();
  const tenantId = `preciplife-${tag}`;
  const projectId = `proj-${tag}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-precip-life-"));
  const sessionKey = `goal:precip-${tag}`;
  const baseEnv = {
    ...process.env,
    FACET_WORK_ACP_SPEC: JSON.stringify({ command: process.execPath, args: ["-e", "process.exit(0)"], harness: "acp", cwd: dir }),
    FACET_WORK_MEMORY_CONTEXT: "0",
    FACET_WORK_CAPSET_CONTEXT: "0",
    FACET_RUNTIME_AUDIT: "1",
    FACET_SANDBOX_OS: "0",
  };
  delete baseEnv.FACET_NARRATIVE_DATABASE_URL;
  delete baseEnv.TIDE_PG_HOST;
  delete baseEnv.TIDE_PG_URL;
  const atomId = `pack:tool-a-${tag}`;
  const catalog = [{ id: atomId, kind: "tool", ref: "scripts/unbound-tool.mjs", summary: "unbound reusable tool", roles: ["worker"], triggers: ["precip"], permissions: [] }];
  const makeTask = (id, prompt) => ({
    id,
    card: {
      schema: "run-card/1",
      id,
      title: `precip ${id}`,
      input: { prompt, cwd: dir, sessionKey, tenantId, projectId, changeId: "facet-capability-precipitation", harnessRetry: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 5 } },
      capabilitySet: resolveCapabilitySet({ goal: "precipitate reusable capabilities", role: "worker", catalog, permissions: [] }),
      allowed_harnesses: ["acp"],
    },
  });
  let turnCalls = 0;
  const acp = {
    openAcpSession: async ({ sessionId, work }) => {
      assert.equal(work, dir);
      return {
        session: {
          async turn() {
            turnCalls += 1;
            return {
              text: `precip done ${turnCalls}`,
              stopReason: "end_turn",
              resumed: "new",
              capabilityProposals: [
                {
                  kind: "tool",
                  name: "echo runtime tool",
                  contract: "echo input for smoke checks",
                  tests: ["test/echo-tool.test.mjs"],
                  sourceRefs: ["scripts/echo-tool.mjs"],
                },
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
    const task1 = makeTask(`task-${tag}-1`, "precipitate please");
    const opened = await openWorkHarnessSession(task1, { env: baseEnv, cwd: dir, harnessLayerStore: store, acp });
    assert.equal(opened.runtimeAudit.unboundProposals, 1);
    let first;
    try {
      first = await opened.session.turn("precipitate please", { taskId: task1.id });
    } finally {
      await opened.session.stop();
    }
    assert.equal(first.text, "precip done 1");
    assert.equal(first.runtimeAudit.capabilityCandidates.proposed, 2);
    assert.equal(first.runtimeAudit.capabilityCandidates.created, 2);
    assert.equal(first.runtimeAudit.capabilityCandidates.failed, 0);

    let candidates = await store.listCapabilityCandidates({ tenantId, projectId, limit: 50 });
    assert.equal(candidates.length, 2);
    const unbound = candidates.find((c) => c.name === atomId);
    const resultProposal = candidates.find((c) => c.name === "echo runtime tool");
    assert.ok(unbound, "unbound atom auto-proposed");
    assert.ok(resultProposal, "structured turn proposal persisted");
    assert.equal(unbound.kind, "tool");
    assert.equal(unbound.sourceKind, "runtime-unbound");
    assert.equal(unbound.changeId, "facet-capability-precipitation");
    assert.equal(unbound.status, "proposed");
    assert.equal(unbound.recommendation, "adopt");
    assert.ok(unbound.evidenceRefs.includes(`runtime-assembly:${opened.runtimeAssembly.assemblyId}`));
    assert.ok(unbound.evidenceRefs.some((ref) => ref.startsWith("runtime-turn:turn:")));
    assert.equal(resultProposal.sourceKind, "runtime-proposal");
    assert.deepEqual(resultProposal.tests, ["test/echo-tool.test.mjs"]);
    assert.deepEqual(resultProposal.sourceRefs, ["scripts/echo-tool.mjs"]);
    assert.equal(resultProposal.taskId, task1.id);

    // Execution audit carries the candidate summary; checkpoint lists candidate ids.
    const execs = await store.listRuntimeExecutions({ tenantId, projectId, sessionKey });
    assert.equal(execs.length, 1);
    assert.equal(execs[0].metadata.capabilityCandidates.created, 2);
    const ckpts = await store.listRuntimeCheckpoints({ tenantId, projectId, sessionKey });
    assert.equal(ckpts.length, 1);
    assert.equal(ckpts[0].state.capabilityCandidateIds.length, 2);

    // Second turn (different task) merges evidence into the same candidate rows.
    const task2 = makeTask(`task-${tag}-2`, "precipitate again");
    const opened2 = await openWorkHarnessSession(task2, { env: baseEnv, cwd: dir, harnessLayerStore: store, acp });
    let second;
    try {
      second = await opened2.session.turn("precipitate again", { taskId: task2.id });
    } finally {
      await opened2.session.stop();
    }
    assert.equal(second.runtimeAudit.capabilityCandidates.proposed, 2);
    assert.equal(second.runtimeAudit.capabilityCandidates.created, 0);
    assert.equal(second.runtimeAudit.capabilityCandidates.duplicate, 2);
    candidates = await store.listCapabilityCandidates({ tenantId, projectId, limit: 50 });
    assert.equal(candidates.length, 2, "dedupe keeps one row per candidate identity");
    const mergedUnbound = candidates.find((c) => c.name === atomId);
    assert.ok(mergedUnbound.evidenceRefs.filter((ref) => ref.startsWith("runtime-turn:")).length >= 2);

    // Promote through the store with explicit contract/tests/sourceRefs → ready ledger.
    const promoted = await store.promoteCapabilityCandidate(mergedUnbound.candidateId, {
      contract: "unbound reusable tool contract",
      tests: ["test/capability-precipitation-pg.test.mjs"],
      sourceRefs: ["scripts/unbound-tool.mjs"],
    });
    assert.equal(promoted.candidate.status, "promoted");
    assert.equal(promoted.capability.status, "ready");
    assert.equal(promoted.capability.id, `cap.auto.${atomId}`);
    assert.equal(turnCalls, 2);
    assert.equal((await store.listRuntimeLeases({ tenantId })).length, 0);
  } finally {
    await store.close();
  }
});