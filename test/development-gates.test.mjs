import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadDevModeSnapshot, listDevModes, validateDevModeManifest } from "../lib/development-modes.js";
import {
  evaluatePacketGates,
  applyIntegrationGateResults,
  deriveStageProgress,
  deriveStageResponsibility,
  summarizeGateResults,
  summarizeDocumentResults,
  gateApprovalInfo,
  hasBlockingGateFailures,
  applyGateDecision,
} from "../lib/development-gates.js";
import { flushA2APending, notifyPacketA2A } from "../lib/development-a2a.js";
import {
  normalizeBindings,
  resolveMemoryBinding,
  bindingPromptLines,
  maybeNotifyA2A,
} from "../lib/development-bindings.js";
import { recommendDevModes } from "../lib/development-mode-recommend.js";
import {
  scaffoldObjectDocuments,
  validateModeDocumentTemplates,
  validateObjectDocument,
} from "../lib/development-doc-objects.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("fast-sprint gates block a DONE packet whose required document is missing", () => {
  const wt = tmpDir("facet-gate-wt-");
  try {
    const snapshot = loadDevModeSnapshot("fast-sprint", { repoRoot: REPO_ROOT });
    const packet = {
      id: "pkt-001",
      resultMarker: "DONE",
      commitSha: "abc123",
      changedFiles: ["src/app.js"],
      lastError: null,
      documents: [
        {
          id: "change-summary",
          title: "变更摘要",
          stage: "land",
          required: true,
          path: "docs/tide/sprints/s1/pkt-001-change-summary.md",
          template: { id: "doc-change-summary", version: "1.0.0" },
        },
        {
          id: "architecture-impact",
          title: "架构规格更新",
          stage: "land",
          required: false,
          when: "architecture_changed",
          path: "docs/tide/sprints/s1/pkt-001-architecture-impact.md",
          template: { id: "doc-architecture-spec", version: "1.1.0" },
        },
      ],
    };
    let evaluated = evaluatePacketGates({ method: snapshot.method, documents: packet.documents, packet, worktree: wt });
    assert.equal(evaluated.ok, false);
    assert.deepEqual(evaluated.blocking.map((g) => g.id), ["delivery-docs"]);
    assert.equal(evaluated.documentResults[0].status, "missing");
    assert.equal(evaluated.documentResults[1].status, "not_applicable");
    assert.equal(evaluated.gateResults.find((g) => g.id === "acceptance").status, "passed");
    assert.equal(evaluated.gateResults.find((g) => g.id === "integration").status, "pending");
    assert.equal(evaluated.gateResults.find((g) => g.id === "integration").blocking, false);
    assert.equal(summarizeDocumentResults(evaluated.documentResults).requiredMissing, 1);

    const docPath = path.join(wt, packet.documents[0].path);
    fs.mkdirSync(path.dirname(docPath), { recursive: true });
    fs.writeFileSync(docPath, "# 变更摘要\n");
    evaluated = evaluatePacketGates({ method: snapshot.method, documents: packet.documents, packet, worktree: wt });
    assert.equal(evaluated.ok, true);
    assert.equal(evaluated.documentResults[0].status, "present");
    assert.equal(evaluated.gateResults.find((g) => g.id === "delivery-docs").status, "passed");

    const updated = applyIntegrationGateResults({ method: snapshot.method, packet: { gateResults: evaluated.gateResults }, passed: true, detail: "merged" });
    const integration = updated.find((g) => g.id === "integration");
    assert.equal(integration.status, "passed");
    assert.equal(integration.blocking, false);
    assert.equal(summarizeGateResults(updated).requiredFailed, 0);
  } finally {
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test("gate evaluator runs custom commands, verify-command, and blocks required judge gates until approved", () => {
  const wt = tmpDir("facet-gate-cmd-");
  try {
    const method = {
      stages: [{ id: "verify", title: "Verify" }, { id: "land", title: "Land" }],
      gates: [
        { id: "file-exists", stage: "verify", title: "file exists", type: "auto", required: true, command: "test -f ok.txt" },
        { id: "verify-command", stage: "verify", title: "verify", type: "auto", required: true, check: "verify-command" },
        { id: "review", stage: "land", title: "review", type: "judge", required: true },
        { id: "integration", stage: "land", title: "integration", type: "auto", required: true, check: "integration-verify" },
      ],
    };
    const packet = { id: "pkt-001", resultMarker: "DONE" };
    let evaluated = evaluatePacketGates({
      method,
      packet,
      worktree: wt,
      verifyCommand: "npm test",
      executeCommand: (cmd) => (cmd.includes("ok.txt") ? { status: 0, stdout: "ok", stderr: "" } : { status: 1, stdout: "", stderr: "tests failed" }),
    });
    assert.equal(evaluated.ok, false);
    assert.equal(evaluated.gateResults.find((g) => g.id === "file-exists").status, "passed");
    assert.equal(evaluated.gateResults.find((g) => g.id === "verify-command").status, "failed");
    assert.equal(evaluated.gateResults.find((g) => g.id === "review").status, "pending");
    assert.deepEqual(evaluated.blocking.map((g) => g.id).sort(), ["review", "verify-command"]);

    const approved = evaluatePacketGates({
      method,
      packet: { ...packet, gateApprovals: { review: true } },
      worktree: wt,
      verifyCommand: "npm test",
      executeCommand: () => ({ status: 0, stdout: "ok", stderr: "" }),
    });
    assert.equal(approved.ok, true);
    assert.equal(approved.gateResults.find((g) => g.id === "review").status, "passed");
    assert.equal(approved.gateResults.find((g) => g.id === "review").blocking, false);
  } finally {
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test("documents-stage gates check required docs bound to the gate stage and attribute the blocked stage", () => {
  const wt = tmpDir("facet-stage-docs-wt-");
  try {
    fs.mkdirSync(path.join(wt, "docs"), { recursive: true });
    fs.writeFileSync(path.join(wt, "docs", "model.md"), "domain model\n");
    fs.writeFileSync(path.join(wt, "docs", "summary.md"), "change summary\n");
    const method = {
      stages: [
        { id: "discover", title: "Discover", intent: "探索" },
        { id: "model", title: "Model", intent: "建模" },
        { id: "land", title: "Land", intent: "交付" },
      ],
      gates: [
        { id: "discover-docs", stage: "discover", title: "探索文档", type: "auto", required: true, check: "documents-stage" },
        { id: "model-docs", stage: "model", title: "模型文档", type: "auto", required: true, check: "documents-stage" },
        { id: "delivery-docs", stage: "land", title: "摘要文档", type: "auto", required: true, check: "documents-stage" },
        { id: "optional-docs", stage: "land", title: "可选跳过", type: "auto", required: false, check: "documents-stage" },
      ],
    };
    const documents = [
      { id: "discovery-brief", stage: "discover", required: true, path: "docs/discovery.md" },
      { id: "domain-model", stage: "model", required: true, path: "docs/model.md" },
      { id: "change-summary", stage: "land", required: true, path: "docs/summary.md" },
    ];
    const evaluated = evaluatePacketGates({
      method,
      documents,
      packet: { id: "pkt-001", resultMarker: "DONE" },
      worktree: wt,
    });
    const byId = Object.fromEntries(evaluated.gateResults.map((g) => [g.id, g]));
    assert.equal(byId["discover-docs"].status, "failed");
    assert.equal(byId["discover-docs"].blocking, true);
    assert.match(byId["discover-docs"].detail, /阶段 discover 缺少必选文档：discovery-brief/);
    assert.equal(byId["model-docs"].status, "passed");
    assert.equal(byId["delivery-docs"].status, "passed");
    assert.equal(evaluated.ok, false);

    const progress = deriveStageProgress(method, { status: "verify_failed", gateResults: evaluated.gateResults });
    assert.deepEqual(progress.map((s) => s.status), ["blocked", "pending", "pending"]);
  } finally {
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test("stage progress is derived from packet status and failed gate stage", () => {
  const snapshot = loadDevModeSnapshot("fast-sprint", { repoRoot: REPO_ROOT });
  const method = snapshot.method;
  assert.deepEqual(
    deriveStageProgress(method, { status: "queued" }).map((s) => s.status),
    ["current", "pending", "pending", "pending"],
  );
  assert.deepEqual(
    deriveStageProgress(method, { status: "queued" }).map((s) => s.role),
    ["worker", "worker", "worker", "integrator"],
  );
  const queuedResponsibility = deriveStageResponsibility(method, { status: "queued" });
  assert.equal(queuedResponsibility.stage, "plan");
  assert.equal(queuedResponsibility.role, "worker");
  assert.equal(queuedResponsibility.roleTitle, "工作包执行会话");
  assert.match(queuedResponsibility.responsibility, /独立 worktree/);
  const failedResponsibility = deriveStageResponsibility(method, {
    status: "verify_failed",
    gateResults: [{ id: "acceptance", stage: "verify", type: "auto", required: true, blocking: true, status: "failed" }],
  });
  assert.equal(failedResponsibility.stage, "verify");
  assert.equal(failedResponsibility.stageStatus, "blocked");
  assert.equal(failedResponsibility.role, "worker");
  assert.equal(deriveStageResponsibility(method, { status: "integrated" }), null);
  assert.deepEqual(
    deriveStageProgress(method, { status: "running" }).map((s) => s.status),
    ["done", "current", "pending", "pending"],
  );
  assert.deepEqual(
    deriveStageProgress(method, { status: "awaiting_integration" }).map((s) => s.status),
    ["done", "done", "done", "current"],
  );
  assert.deepEqual(
    deriveStageProgress(method, { status: "integrated" }).map((s) => s.status),
    ["done", "done", "done", "done"],
  );
  const blocked = deriveStageProgress(method, {
    status: "verify_failed",
    gateResults: [{ id: "acceptance", stage: "verify", status: "failed", required: true, blocking: true }],
  });
  assert.deepEqual(blocked.map((s) => s.status), ["done", "done", "blocked", "pending"]);
  assert.ok(blocked.every((s) => s.method), "stage progress should expose stage-level method labels");
});

test("recommendation prefers hybrid for cross-stage method-composition goals", () => {
  const modes = listDevModes({ repoRoot: REPO_ROOT }).modes;
  const result = recommendDevModes({
    goal: "用混合方法组合 Discovery、DDD、BDD、TDD 的跨阶段全流程",
    modes,
  });
  assert.equal(result.recommended.id, "hybrid");
  assert.ok(result.recommended.score > result.candidates[1].score);
});

test("bindings normalize, resolve a packet memory coordinate, and inject prompt lines", () => {
  const errors = [];
  const bad = normalizeBindings({ memory: { keyBy: "nope" }, a2a: { channel: "bad channel", notifyOn: ["bogus"], roleEndpoints: { worker: "not-a-url" } } }, { errors });
  assert.ok(errors.some((e) => /keyBy must be one of/.test(e)));
  assert.ok(errors.some((e) => /channel must match/.test(e)));
  assert.ok(errors.some((e) => /notifyOn\[0\] must be one of/.test(e)));
  assert.ok(errors.some((e) => /roleEndpoints\.worker must be an http\(s\) URL/.test(e)));
  assert.equal(bad.memory.keyBy, "nope", "normalization reports errors without throwing for mode validation");

  const badRoleMap = normalizeBindings({ a2a: { roleEndpoints: "nope" } }, { errors });
  assert.ok(errors.some((e) => /roleEndpoints must be an object mapping role id/.test(e)));
  assert.equal(badRoleMap.a2a.roleEndpoints, undefined);

  const bindings = normalizeBindings({
    memory: { keyBy: "change", scope: "{sprintId}/{packetId}" },
    a2a: { channel: "tide.sprint", notifyOn: ["verify_failed"], roleEndpoints: { worker: "http://role-worker.local:1111" } },
  });
  const memory = resolveMemoryBinding(bindings, { sprintId: "sprint-1", packetId: "pkt-002", changeId: "change-x" });
  assert.deepEqual({ keyBy: memory.keyBy, keyValue: memory.keyValue, scope: memory.scope }, {
    keyBy: "change",
    keyValue: "change-x",
    scope: "sprint-1/pkt-002",
  });
  const lines = bindingPromptLines(bindings, { sprintId: "sprint-1", packetId: "pkt-002", changeId: "change-x" });
  assert.equal(lines.length, 2);
  assert.match(lines[0], /scope=sprint-1\/pkt-002/);
  assert.match(lines[0], /key_by=change \/ 值=change-x/);
  assert.match(lines[1], /channel=tide\.sprint/);
  assert.match(lines[1], /责任角色路由：worker/);
});

test("A2A event notification is non-fatal, skips without endpoint, and posts message/send when configured", async () => {
  const bindings = normalizeBindings({
    a2a: { channel: "tide.sprint", notifyOn: ["verify_failed"] },
  });
  const skipped = await maybeNotifyA2A({ bindings, event: "verify_failed", payload: {}, env: {} });
  assert.equal(skipped.skipped, true);
  assert.equal(skipped.reason, "no_endpoint");
  const unsubscribed = await maybeNotifyA2A({ bindings, event: "packet_blocked", payload: {}, env: { FACET_A2A_ENDPOINT: "http://127.0.0.1:9" } });
  assert.equal(unsubscribed.skipped, true);
  assert.equal(unsubscribed.reason, "event_not_subscribed");

  let captured = null;
  const ok = await maybeNotifyA2A({
    bindings,
    event: "verify_failed",
    payload: { packetId: "pkt-001", error: "missing doc" },
    env: { FACET_A2A_ENDPOINT: "http://a2a.local:9999" },
    fetchImpl: async (url, init) => {
      captured = { url, init, body: JSON.parse(init.body) };
      return { ok: true, status: 200, text: async () => JSON.stringify({ jsonrpc: "2.0", result: { parts: [{ text: "received" }] } }) };
    },
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.reply, "received");
  assert.equal(captured.url, "http://a2a.local:9999/");
  assert.equal(captured.body.method, "message/send");
  const sent = JSON.parse(captured.body.params.message.parts[0].text);
  assert.equal(sent.channel, "tide.sprint");
  assert.equal(sent.event, "verify_failed");
  assert.equal(sent.packetId, "pkt-001");

  const failed = await maybeNotifyA2A({
    bindings,
    event: "verify_failed",
    payload: {},
    env: { FACET_A2A_ENDPOINT: "http://a2a.local:9999" },
    fetchImpl: async () => ({ ok: false, status: 503, text: async () => "unavailable" }),
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.status, 503);
});

test("A2A delivery retries retryable failures with backoff and does not retry 4xx responses", async () => {
  const bindings = normalizeBindings({
    a2a: { channel: "tide.sprint", notifyOn: ["verify_failed"] },
  });
  let calls = 0;
  const delays = [];
  const flaky = await maybeNotifyA2A({
    bindings,
    event: "verify_failed",
    payload: { packetId: "pkt-retry" },
    env: { FACET_A2A_ENDPOINT: "http://a2a.local:9999" },
    retries: 2,
    retryDelayMs: 25,
    sleepImpl: async (ms) => { delays.push(ms); },
    fetchImpl: async () => {
      calls += 1;
      if (calls < 3) return { ok: false, status: 503, text: async () => "busy" };
      return { ok: true, status: 200, text: async () => JSON.stringify({ result: { parts: [{ text: "ok" }] } }) };
    },
  });
  assert.equal(flaky.ok, true);
  assert.equal(flaky.transportAttempts, 3);
  assert.equal(calls, 3);
  assert.deepEqual(delays, [25, 50]);

  calls = 0;
  const badRequest = await maybeNotifyA2A({
    bindings,
    event: "verify_failed",
    payload: {},
    env: { FACET_A2A_ENDPOINT: "http://a2a.local:9999" },
    retries: 2,
    retryDelayMs: 10,
    sleepImpl: async () => { calls += 100; },
    fetchImpl: async () => {
      calls += 1;
      return { ok: false, status: 400, text: async () => "bad request" };
    },
  });
  assert.equal(badRequest.ok, false);
  assert.equal(badRequest.status, 400);
  assert.equal(badRequest.transportAttempts, 1);
  assert.equal(calls, 1, "4xx must not be retried");
});

test("A2A event notification routes by stage role endpoint and records routing metadata", async () => {
  const bindings = normalizeBindings({
    a2a: {
      channel: "tide.sprint",
      notifyOn: ["verify_failed", "packet_blocked"],
      endpoint: "http://binding.local:2222",
      roleEndpoints: {
        worker: "http://role-worker.local:1111",
        integrator: "http://role-integrator.local:3333",
      },
    },
  });
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return { ok: true, status: 200, text: async () => JSON.stringify({ result: { parts: [{ text: "ack" }] } }) };
  };
  const worker = await maybeNotifyA2A({
    bindings,
    event: "verify_failed",
    role: "worker",
    payload: { stageRole: "worker", packetId: "pkt-1" },
    env: { FACET_A2A_ENDPOINT: "http://env.local:9999" },
    fetchImpl,
  });
  assert.equal(worker.ok, true);
  assert.equal(worker.endpoint, "http://role-worker.local:1111");
  assert.equal(worker.routedBy, "role");
  assert.equal(worker.roleId, "worker");
  assert.equal(calls[0].url, "http://role-worker.local:1111/");
  assert.equal(JSON.parse(calls[0].body.params.message.parts[0].text).stageRole, "worker");

  const inferred = await maybeNotifyA2A({
    bindings,
    event: "packet_blocked",
    payload: { stageRole: "integrator" },
    fetchImpl,
  });
  assert.equal(inferred.endpoint, "http://role-integrator.local:3333");
  assert.equal(inferred.routedBy, "role");
  assert.equal(inferred.roleId, "integrator");

  const fallback = await maybeNotifyA2A({
    bindings,
    event: "verify_failed",
    role: "reviewer",
    payload: {},
    env: { FACET_A2A_ENDPOINT: "http://env.local:9999" },
    fetchImpl,
  });
  assert.equal(fallback.endpoint, "http://binding.local:2222");
  assert.equal(fallback.routedBy, "binding");
  assert.equal(fallback.roleId, "reviewer");

  const roleOnly = normalizeBindings({
    a2a: {
      channel: "tide.sprint",
      notifyOn: ["verify_failed"],
      roleEndpoints: { worker: "http://role-worker.local:1111" },
    },
  });
  const noRoute = await maybeNotifyA2A({
    bindings: roleOnly,
    event: "verify_failed",
    role: "reviewer",
    payload: {},
    env: { FACET_A2A_ENDPOINT: "http://env.local:9999" },
    fetchImpl,
  });
  assert.equal(noRoute.endpoint, "http://env.local:9999");
  assert.equal(noRoute.routedBy, "env:default");
});

test("A2A event notification routes to human owner endpoint first and records owner metadata", async () => {
  const errors = [];
  const badOwnerMap = normalizeBindings({ a2a: { ownerEndpoints: "nope" } }, { errors });
  assert.ok(errors.some((e) => /ownerEndpoints must be an object mapping owner id/.test(e)));
  assert.equal(badOwnerMap.a2a.ownerEndpoints, undefined);
  const badOwnerEntries = normalizeBindings({
    a2a: { ownerEndpoints: { "bad owner": "http://bad.local", alice: "not-a-url" } },
  }, { errors });
  assert.ok(errors.some((e) => /ownerEndpoints key must be a non-empty owner id without whitespace/.test(e)));
  assert.ok(errors.some((e) => /ownerEndpoints\.alice must be an http\(s\) URL/.test(e)));
  assert.equal(badOwnerEntries.a2a.ownerEndpoints, undefined);

  const bindings = normalizeBindings({
    a2a: {
      channel: "tide.sprint",
      notifyOn: ["verify_failed", "packet_blocked"],
      endpoint: "http://binding.local:2222",
      roleEndpoints: { worker: "http://role-worker.local:1111" },
      ownerEndpoints: { "Alice@Example.com": "http://owner-alice.local:4444" },
    },
  });
  assert.deepEqual(bindings.a2a.ownerEndpoints, { "alice@example.com": "http://owner-alice.local:4444" });
  const lines = bindingPromptLines(bindings);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /人工负责人路由：alice@example\.com/);
  assert.match(lines[0], /责任角色路由：worker/);

  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return { ok: true, status: 200, text: async () => JSON.stringify({ result: { parts: [{ text: "ack" }] } }) };
  };
  const owned = await maybeNotifyA2A({
    bindings,
    event: "verify_failed",
    owner: "Alice@Example.com",
    role: "worker",
    payload: { stageRole: "worker", packetId: "pkt-1" },
    env: { FACET_A2A_ENDPOINT: "http://env.local:9999" },
    fetchImpl,
  });
  assert.equal(owned.ok, true);
  assert.equal(owned.endpoint, "http://owner-alice.local:4444");
  assert.equal(owned.routedBy, "owner");
  assert.equal(owned.owner, "alice@example.com");
  assert.equal(owned.roleId, "worker");
  assert.equal(calls[0].url, "http://owner-alice.local:4444/");
  assert.equal(JSON.parse(calls[0].body.params.message.parts[0].text).owner, "alice@example.com");

  const fromOwnershipPayload = await maybeNotifyA2A({
    bindings,
    event: "packet_blocked",
    payload: { stageRole: "worker", ownership: { assignee: "ALICE@example.com" } },
    fetchImpl,
  });
  assert.equal(fromOwnershipPayload.endpoint, "http://owner-alice.local:4444");
  assert.equal(fromOwnershipPayload.routedBy, "owner");
  assert.equal(fromOwnershipPayload.owner, "alice@example.com");

  const unmappedOwner = await maybeNotifyA2A({
    bindings,
    event: "verify_failed",
    owner: "Bob@Example.com",
    role: "worker",
    payload: {},
    fetchImpl,
  });
  assert.equal(unmappedOwner.endpoint, "http://role-worker.local:1111");
  assert.equal(unmappedOwner.routedBy, "role");
  assert.equal(unmappedOwner.owner, "bob@example.com");
  assert.equal(unmappedOwner.roleId, "worker");

  const ownerNoRole = await maybeNotifyA2A({
    bindings,
    event: "verify_failed",
    owner: "Bob@Example.com",
    payload: {},
    fetchImpl,
  });
  assert.equal(ownerNoRole.endpoint, "http://binding.local:2222");
  assert.equal(ownerNoRole.routedBy, "binding");
  assert.equal(ownerNoRole.owner, "bob@example.com");
});

test("mode recommendation ranks real modes by goal and defaults to fast-sprint", () => {
  const modes = listDevModes({ repoRoot: REPO_ROOT }).modes;
  const pick = (goal) => recommendDevModes({ goal, modes }).recommended?.id;
  assert.equal(pick("我们要做领域建模、限界上下文和聚合设计"), "ddd");
  assert.equal(pick("先探索调研新机会，形成证据与决策建议"), "discovery");
  assert.equal(pick("先写规格和接口契约，再按规范实现"), "spec-driven");
  assert.equal(pick("用 Given/When/Then 行为场景和验收标准驱动"), "bdd");
  assert.equal(pick("先写失败单元测试，再实现并重构"), "tdd");
  assert.equal(pick(""), "fast-sprint");
  const ranked = recommendDevModes({ goal: "做领域建模", modes });
  assert.ok(ranked.candidates.length >= 6);
  assert.ok(ranked.recommended.score > 0);
  assert.match(ranked.recommended.reason, /领域/);
});
test("object-format documents scaffold draft instances, validate template pins, and block unreviewed objects", () => {
  const wt = tmpDir("facet-object-doc-");
  try {
    fs.cpSync(path.join(REPO_ROOT, "objects", "registry"), path.join(wt, "objects", "registry"), { recursive: true });
    fs.cpSync(path.join(REPO_ROOT, "objects", "templates"), path.join(wt, "objects", "templates"), { recursive: true });
    const doc = {
      id: "change-summary",
      title: "变更摘要",
      stage: "land",
      required: true,
      format: "object",
      path: "docs/tide/sprints/s1/pkt-001-change-summary",
      template: {
        id: "doc-change-summary",
        version: "1.0.0",
        digest: "sha256:95e0fec7433b391bb86f76ae330ecdbb23b91725dfa56634fc3db7f5049bb5e7",
      },
    };
    const method = {
      stages: [{ id: "land", title: "Land" }],
      gates: [{ id: "delivery-docs", stage: "land", title: "docs", type: "auto", required: true, check: "documents-required" }],
    };
    const packet = { id: "pkt-001", resultMarker: "DONE", conditions: [], documents: [doc] };
    const scaffold = scaffoldObjectDocuments({ worktree: wt, packet });
    assert.equal(scaffold.initialized.length, 1, JSON.stringify(scaffold));
    assert.equal(scaffold.initialized[0].path, doc.path);
    const instanceFile = path.join(wt, doc.path, "instance.json");
    assert.equal(fs.existsSync(instanceFile), true);

    let evaluated = evaluatePacketGates({ method, documents: [doc], packet, worktree: wt });
    assert.equal(evaluated.ok, false);
    assert.equal(evaluated.documentResults[0].status, "invalid");
    assert.equal(evaluated.documentResults[0].object.status, "draft");
    assert.ok(evaluated.documentResults[0].object.errors.length >= 1);
    assert.equal(summarizeDocumentResults(evaluated.documentResults).invalid, 1);

    const data = JSON.parse(fs.readFileSync(instanceFile, "utf8"));
    data.blocks = {
      summary: "实现对象文档门禁并通过结构化模板校验。",
      changes: [{ area: "lib/development-doc-objects.js", description: "新增对象文档实例校验" }],
      verification: [{ command: "node --test", result: "tests passed", status: "passed" }],
    };
    data.changelog = [...(data.changelog ?? []), { version: data.version, change: "补全 blocks" }];
    fs.writeFileSync(instanceFile, JSON.stringify(data, null, 2));
    evaluated = evaluatePacketGates({ method, documents: [doc], packet, worktree: wt });
    assert.equal(evaluated.ok, false, "draft status must not satisfy the documents gate");
    assert.match(evaluated.documentResults[0].detail, /status|review/i);

    data.status = "review";
    fs.writeFileSync(instanceFile, JSON.stringify(data, null, 2));
    evaluated = evaluatePacketGates({ method, documents: [doc], packet, worktree: wt });
    assert.equal(evaluated.ok, true, JSON.stringify(evaluated));
    assert.equal(evaluated.documentResults[0].status, "present");
    assert.equal(evaluated.documentResults[0].object.status, "review");
    assert.equal(validateObjectDocument({ worktree: wt, doc }).status, "present");

    const tampered = { ...data, template: { ...data.template, digest: "sha256:" + "0".repeat(64) } };
    fs.writeFileSync(instanceFile, JSON.stringify(tampered, null, 2));
    evaluated = evaluatePacketGates({ method, documents: [doc], packet, worktree: wt });
    assert.equal(evaluated.ok, false);
    assert.equal(evaluated.documentResults[0].status, "invalid");
    assert.ok(evaluated.documentResults[0].object.errors.some((e) => e.code === "DOCUMENT_TEMPLATE_PIN_MISMATCH"));

    const base = {
      schema: "tide-development-mode/1",
      id: "doc-mode",
      name: "Doc Mode",
      version: "1",
      planning: { sources: ["blueprints"], capacity: 18, limit: 18 },
      documents: [doc],
    };
    const badPin = validateDevModeManifest(
      { ...base, documents: [{ ...doc, template: { ...doc.template, digest: "sha256:" + "0".repeat(64) } }] },
      { expectedId: "doc-mode", modeDir: wt, repoRoot: REPO_ROOT },
    );
    assert.equal(badPin.ok, false);
    assert.match(badPin.errors.join("\n"), /digest mismatch|not resolvable/);
    const deprecated = validateDevModeManifest(
      {
        ...base,
        documents: [{
          ...doc,
          template: {
            id: "doc-architecture-spec",
            version: "1.0.0",
            digest: "sha256:659684bf028208116eba9d560ada4a2c22cc74ad640f74818a0e32c49fbcbf7a",
          },
        }],
      },
      { expectedId: "doc-mode", modeDir: wt, repoRoot: REPO_ROOT },
    );
    assert.equal(deprecated.ok, false);
    assert.match(deprecated.errors.join("\n"), /deprecated/);
    const emptyRepo = tmpDir("facet-object-doc-empty-");
    try {
      const noObjects = validateDevModeManifest(base, { expectedId: "doc-mode", modeDir: emptyRepo, repoRoot: emptyRepo });
      assert.equal(noObjects.ok, false);
      assert.match(noObjects.errors.join("\n"), /requires objects\/registry\/index.json/);
    } finally {
      fs.rmSync(emptyRepo, { recursive: true, force: true });
    }
    const direct = validateModeDocumentTemplates([{ ...doc, template: { ...doc.template, version: "9.9.9" } }], { repoRoot: REPO_ROOT });
    assert.ok(direct.some((e) => /not resolvable/.test(e)));
  } finally {
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test("manual/judge gate decisions update gate results, approval audit log, and packet status transitions", () => {
  const method = {
    stages: [{ id: "verify", title: "Verify" }, { id: "land", title: "Land" }],
    gates: [
      { id: "acceptance", stage: "verify", title: "验收", type: "auto", required: true, check: "result-done" },
      { id: "review", stage: "land", title: "人工评审", type: "judge", required: true },
      { id: "integration", stage: "land", title: "集成验证", type: "auto", required: true, check: "integration-verify" },
    ],
  };
  const packet = {
    id: "pkt-001",
    status: "verify_failed",
    resultMarker: "DONE",
    lastError: "method gate failed: review (pending)",
    gateResults: [
      { id: "acceptance", stage: "verify", title: "验收", type: "auto", required: true, status: "passed", blocking: false, detail: "ok" },
      { id: "review", stage: "land", title: "人工评审", type: "judge", required: true, status: "pending", blocking: true, detail: "需要 judge 裁决" },
      { id: "integration", stage: "land", title: "集成验证", type: "auto", required: true, status: "pending", blocking: false, detail: "deferred" },
    ],
  };
  const approved = applyGateDecision({
    packet,
    method,
    gateId: "review",
    approved: true,
    by: "alice",
    note: "场景与证据已复核",
    now: 1_700_000_000_000,
  });
  assert.equal(approved.ok, true);
  assert.equal(approved.statusChanged, true);
  assert.equal(approved.packetStatus, "awaiting_integration");
  assert.equal(packet.status, "awaiting_integration");
  assert.equal(packet.lastError, null);
  assert.equal(packet.gateResults.find((g) => g.id === "review").status, "passed");
  assert.equal(packet.gateResults.find((g) => g.id === "review").blocking, false);
  assert.match(packet.gateResults.find((g) => g.id === "review").detail, /alice.*场景与证据已复核/);
  assert.equal(packet.gateApprovals.review.approved, true);
  assert.equal(packet.gateApprovals.review.by, "alice");
  assert.equal(packet.gateApprovalLog.length, 1);
  assert.equal(gateApprovalInfo(packet, "review").approved, true);

  const revoked = applyGateDecision({
    packet,
    method,
    gateId: "review",
    approved: false,
    by: "bob",
    note: "发现证据不足",
    now: 1_700_000_100_000,
  });
  assert.equal(revoked.statusChanged, true);
  assert.equal(packet.status, "verify_failed");
  assert.match(packet.lastError, /method gate failed: review/);
  assert.equal(packet.gateResults.find((g) => g.id === "review").status, "pending");
  assert.equal(packet.gateResults.find((g) => g.id === "review").blocking, true);
  assert.equal(packet.gateApprovals.review.approved, false);
  assert.equal(packet.gateApprovals.review.by, "bob");
  assert.equal(packet.gateApprovalLog.length, 2);

  assert.throws(
    () => applyGateDecision({ packet, method, gateId: "acceptance", approved: true }),
    (err) => err?.code === "GATE_NOT_APPROVABLE",
  );
  assert.throws(
    () => applyGateDecision({ packet, method, gateId: "missing", approved: true }),
    (err) => err?.code === "GATE_NOT_FOUND",
  );
  packet.status = "integrated";
  assert.throws(
    () => applyGateDecision({ packet, method, gateId: "review", approved: true }),
    (err) => err?.code === "PACKET_ALREADY_INTEGRATED",
  );

  const legacyApproved = evaluatePacketGates({
    method: { stages: [{ id: "land", title: "Land" }], gates: [{ id: "review", stage: "land", title: "评审", type: "judge", required: true }] },
    packet: { id: "pkt-002", resultMarker: "DONE", gateApprovals: { review: true } },
    worktree: null,
  });
  assert.equal(legacyApproved.ok, true);
  assert.equal(legacyApproved.gateResults[0].status, "passed");
  assert.equal(legacyApproved.gateResults[0].blocking, false);

  assert.equal(hasBlockingGateFailures({ gateResults: [{ id: "integration", required: true, status: "failed", blocking: true }] }), false);
  assert.equal(hasBlockingGateFailures({ gateResults: [{ id: "delivery-docs", required: true, status: "failed", blocking: true }] }), true);
  assert.equal(hasBlockingGateFailures({ gateResults: [{ id: "review", required: true, status: "pending", blocking: true }] }), true);
  assert.equal(hasBlockingGateFailures({ gateResults: [{ id: "review", required: false, status: "failed", blocking: false }] }), false);
});

test("serial stage execution evaluates only current-stage gates and advances the stage cursor on approval", () => {
  const method = {
    stageExecution: "serial",
    stages: [{ id: "discover", title: "Discover" }, { id: "land", title: "Land" }],
    gates: [
      { id: "discover-review", stage: "discover", title: "探索评审", type: "judge", required: true },
      { id: "land-review", stage: "land", title: "交付评审", type: "judge", required: true },
    ],
  };
  const packet = {
    id: "pkt-serial",
    status: "running",
    resultMarker: "DONE",
    stageIndex: 0,
    stageResults: [],
    gateResults: [],
  };
  const discover = evaluatePacketGates({ method, packet, stage: "discover" });
  assert.equal(discover.stage, "discover");
  assert.deepEqual(discover.gateResults.map((g) => g.id), ["discover-review"]);
  assert.equal(discover.ok, false);
  assert.equal(discover.blocking[0].id, "discover-review");
  packet.gateResults = discover.gateResults;
  packet.status = "verify_failed";
  packet.stageResults = [{ stage: "discover", index: 0, marker: "DONE", status: "blocked" }];

  const progressBlocked = deriveStageProgress(method, packet);
  assert.deepEqual(progressBlocked.map((s) => s.status), ["blocked", "pending"]);

  const midApproved = applyGateDecision({ packet, method, gateId: "discover-review", approved: true, by: "alice" });
  assert.equal(midApproved.packetStatus, "queued");
  assert.equal(packet.stageIndex, 0, "intermediate approval should resume rather than skip the next stage");
  assert.equal(packet.status, "queued");

  // Simulate next stage completing and blocking on the final gate.
  packet.stageIndex = 1;
  packet.status = "verify_failed";
  packet.resultMarker = "DONE";
  packet.stageResults[1] = { stage: "land", index: 1, marker: "DONE", status: "blocked" };
  const land = evaluatePacketGates({ method, packet, stage: "land" });
  assert.deepEqual(land.gateResults.map((g) => g.id), ["land-review"]);
  const merged = packet.gateResults.map((g) => land.gateResults.find((n) => n.id === g.id) ?? g);
  packet.gateResults = merged.some((g) => g.id === "land-review") ? merged : [...merged, ...land.gateResults];
  const finalApproved = applyGateDecision({ packet, method, gateId: "land-review", approved: true, by: "bob" });
  assert.equal(finalApproved.packetStatus, "awaiting_integration");
  assert.equal(packet.stageIndex, 2, "final approval should mark all serial stages complete");
  assert.equal(packet.stageResults[1].status, "passed");
});

test("architecture_changed is derived from changedFiles when the packet has no explicit conditions", () => {
  const wt = tmpDir("facet-gate-arch-");
  try {
    const snapshot = loadDevModeSnapshot("fast-sprint", { repoRoot: REPO_ROOT });
    const packet = {
      id: "pkt-arch",
      resultMarker: "DONE",
      lastError: null,
      documents: [
        {
          id: "architecture-impact",
          title: "架构规格更新",
          stage: "land",
          required: false,
          when: "architecture_changed",
          path: "docs/tide/sprints/s1/pkt-arch-architecture-impact.md",
          template: { id: "doc-architecture-spec", version: "1.1.0" },
        },
      ],
    };
    let evaluated = evaluatePacketGates({ method: snapshot.method, documents: packet.documents, packet, worktree: wt });
    assert.equal(evaluated.documentResults[0].status, "not_applicable");

    evaluated = evaluatePacketGates({
      method: snapshot.method,
      documents: packet.documents,
      packet: { ...packet, changedFiles: ["lib/development-gates.js"] },
      worktree: wt,
    });
    assert.notEqual(evaluated.documentResults[0].status, "not_applicable");
    assert.equal(evaluated.documentResults[0].applicable, true);
    assert.equal(evaluated.ok, true, "architecture-impact is optional and must not block");

    evaluated = evaluatePacketGates({
      method: snapshot.method,
      documents: packet.documents,
      packet: { ...packet, changedFiles: ["app/src/lib/foo.ts"] },
      worktree: wt,
    });
    assert.equal(evaluated.documentResults[0].status, "not_applicable");
  } finally {
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test("conditional required document blocks when condition hits and is not_applicable when it misses", () => {
  const snapshot = loadDevModeSnapshot("fast-sprint", { repoRoot: REPO_ROOT });
  const documents = [{
    id: "architecture-impact",
    title: "架构规格更新",
    stage: "land",
    scope: "packet",
    required: true,
    when: "architecture_changed",
    path: "docs/tide/sprints/s1/pkt-cond-architecture-impact.md",
    template: { id: "doc-architecture-spec", version: "1.1.0" },
  }];
  const missed = evaluatePacketGates({
    method: snapshot.method,
    documents,
    packet: { id: "pkt-cond", resultMarker: "DONE", lastError: null, changedFiles: ["app/src/lib/foo.ts"] },
    worktree: null,
  });
  assert.equal(missed.documentResults[0].status, "not_applicable");
  assert.equal(missed.ok, true, "未命中条件时不阻断");

  const hit = evaluatePacketGates({
    method: snapshot.method,
    documents,
    packet: { id: "pkt-cond", resultMarker: "DONE", lastError: null, changedFiles: ["lib/development-gates.js"] },
    worktree: null,
  });
  assert.equal(hit.documentResults[0].applicable, true);
  assert.equal(hit.documentResults[0].status, "missing");
  assert.equal(hit.documentResults[0].required, true);
  assert.equal(hit.ok, false, "条件命中且缺文档时阻断");
});

test("explicit conditions propagate to conditional gate documents", async () => {
  const { resolvePacketConditions, isArchitecturePath } = await import("../lib/development-conditions.js");
  assert.deepEqual(resolvePacketConditions({ conditions: ["architecture_changed"] }), ["architecture_changed"]);
  assert.deepEqual(resolvePacketConditions({ metadata: { conditions: ["architecture_changed"] } }), ["architecture_changed"]);
  assert.deepEqual(resolvePacketConditions({ changedFiles: ["docs/adr/0001.md"] }), ["architecture_changed"]);
  assert.deepEqual(resolvePacketConditions({ changedFiles: ["README.md"] }), []);
  assert.equal(isArchitecturePath("modes/fast-sprint/mode.json"), true);
  assert.equal(isArchitecturePath("app/src/foo.ts"), false);

  const snapshot = loadDevModeSnapshot("fast-sprint", { repoRoot: REPO_ROOT });
  const docs = [
    {
      id: "architecture-impact",
      title: "架构规格更新",
      stage: "land",
      required: false,
      when: "architecture_changed",
      path: "docs/tide/sprints/s1/pkt-explicit-architecture-impact.md",
      template: { id: "doc-architecture-spec", version: "1.1.0" },
    },
  ];
  const evaluated = evaluatePacketGates({
    method: snapshot.method,
    documents: docs,
    packet: { id: "pkt-explicit", conditions: ["architecture_changed"] },
    worktree: null,
  });
  assert.equal(evaluated.documentResults[0].applicable, true);
  assert.equal(evaluated.documentResults[0].status, "missing");
});


test("A2A outbox retries up to the configured limit, marks dead, and manual success clears it", async () => {
  const bindings = normalizeBindings({
    a2a: { channel: "tide.sprint", notifyOn: ["packet_ready"], endpoint: "http://a2a.local:9" },
  });
  const sprint = { sprintId: "s1", modeSnapshot: { method: { bindings } }, packets: [] };
  const packet = { id: "p1", title: "pkt", status: "verify_failed", attempts: 1, gateResults: [] };
  sprint.packets.push(packet);
  const env = {
    FACET_A2A_RETRY_ATTEMPTS: "0",
    FACET_A2A_RETRY_DELAY_MS: "0",
    FACET_A2A_OUTBOX_MAX_ATTEMPTS: "2",
    FACET_A2A_OUTBOX_MAX_PER_CYCLE: "5",
  };
  let fail = true;
  const fetchImpl = async () => {
    if (fail) return { ok: false, status: 503, text: async () => "busy" };
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        result: { parts: [{ text: JSON.stringify({ schema: "tide-a2a-receipt/1", ackId: "ack-outbox", status: "done" }) }] },
      }),
    };
  };
  const first = await notifyPacketA2A({ sprint, packet, event: "packet_ready", env, fetchImpl });
  assert.equal(first.ok, false);
  assert.equal(packet.a2aOutbox.length, 1);
  assert.equal(packet.a2aOutbox[0].attempts, 1);

  const run1 = await flushA2APending({ sprint, env, fetchImpl });
  assert.equal(run1.flushed, 1);
  assert.equal(run1.failed, 1);
  assert.equal(run1.dead, 1);
  assert.equal(packet.a2aOutbox[0].status, "dead");
  assert.equal(packet.a2aOutbox[0].attempts, 2);
  assert.equal(packet.a2aLog.at(-1).source, "outbox");

  const run2 = await flushA2APending({ sprint, env, fetchImpl });
  assert.equal(run2.flushed, 0, "dead outbox entries are not retried automatically");

  fail = false;
  const manual = await notifyPacketA2A({ sprint, packet, event: "packet_ready", env, fetchImpl });
  assert.equal(manual.ok, true);
  assert.equal(manual.receipt.status, "done");
  assert.equal(packet.a2aOutbox.length, 0, "manual success resolves the dead outbox entry");
});
