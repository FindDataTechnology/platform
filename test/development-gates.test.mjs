import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadDevModeSnapshot, listDevModes } from "../lib/development-modes.js";
import {
  evaluatePacketGates,
  applyIntegrationGateResults,
  deriveStageProgress,
  summarizeGateResults,
  summarizeDocumentResults,
} from "../lib/development-gates.js";
import {
  normalizeBindings,
  resolveMemoryBinding,
  bindingPromptLines,
  maybeNotifyA2A,
} from "../lib/development-bindings.js";
import { recommendDevModes } from "../lib/development-mode-recommend.js";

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

test("stage progress is derived from packet status and failed gate stage", () => {
  const snapshot = loadDevModeSnapshot("fast-sprint", { repoRoot: REPO_ROOT });
  const method = snapshot.method;
  assert.deepEqual(
    deriveStageProgress(method, { status: "queued" }).map((s) => s.status),
    ["current", "pending", "pending", "pending"],
  );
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
});

test("bindings normalize, resolve a packet memory coordinate, and inject prompt lines", () => {
  const errors = [];
  const bad = normalizeBindings({ memory: { keyBy: "nope" }, a2a: { channel: "bad channel", notifyOn: ["bogus"] } }, { errors });
  assert.ok(errors.some((e) => /keyBy must be one of/.test(e)));
  assert.ok(errors.some((e) => /channel must match/.test(e)));
  assert.ok(errors.some((e) => /notifyOn\[0\] must be one of/.test(e)));
  assert.equal(bad.memory.keyBy, "nope", "normalization reports errors without throwing for mode validation");

  const bindings = normalizeBindings({
    memory: { keyBy: "change", scope: "{sprintId}/{packetId}" },
    a2a: { channel: "tide.sprint", notifyOn: ["verify_failed"] },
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