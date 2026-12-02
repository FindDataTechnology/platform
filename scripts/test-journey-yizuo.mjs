#!/usr/bin/env node
// Tests for the yizuo journey probe harness (openspec: yizuo-user-journey 1.2/1.3).
// Pure harness only — the ego-browser drive is exercised by a live run, not here.

import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  DEFAULT_ANSWER_MIN_CHARS,
  DEFAULT_EXPECTED_EMAIL,
  JourneyExplanationError,
  JourneyIdentityError,
  answerBodyText,
  buildReport,
  chooseInstallCandidate,
  identityGate,
  isAnswerBody,
  assertIdentity,
  makeStep,
  packRoleOf,
  writeReport,
} from "./journey-yizuo.mjs";

test("identity guard accepts the expected live account, case/whitespace insensitive", () => {
  const gate = identityGate("  AloadTree@Gmail.com ", DEFAULT_EXPECTED_EMAIL);
  assert.equal(gate.ok, true);
  assert.equal(gate.actual, "aloadtree@gmail.com");
  assert.doesNotThrow(() => assertIdentity("aloadtree@gmail.com"));
});

test("identity guard rejects a different account and refuses entry", () => {
  const gate = identityGate("someone-else@example.com", DEFAULT_EXPECTED_EMAIL);
  assert.equal(gate.ok, false);
  assert.equal(gate.reason, "email-mismatch");
  assert.throws(
    () => assertIdentity("someone-else@example.com"),
    (error) =>
      error instanceof JourneyIdentityError &&
      error.code === "JOURNEY_IDENTITY_MISMATCH" &&
      /does not match/.test(error.message),
  );
});

test("identity guard rejects a session with no logged-in email", () => {
  const gate = identityGate(null, DEFAULT_EXPECTED_EMAIL);
  assert.equal(gate.ok, false);
  assert.equal(gate.reason, "no-live-session");
  assert.throws(() => assertIdentity(null), /no logged-in identity/);
});

test("report writer emits parseable JSON and a Markdown summary in the same run dir", () => {
  const outDir = mkdtempSync(path.join(tmpdir(), "journey-report-"));
  const report = buildReport({
    startedAt: "2026-12-02T00:00:00.000Z",
    finishedAt: "2026-12-02T00:00:01.000Z",
    prodUrl: "https://platform.finddatatech.cloud",
    expectedEmail: DEFAULT_EXPECTED_EMAIL,
    actualEmail: "aloadtree@gmail.com",
    steps: [
      makeStep({
        step: "0-entry+identity",
        actions: 2,
        waitMs: 1234,
        errors: [],
        evidencePath: "evidence/step-0-entry.png",
      }),
    ],
  });
  const written = writeReport({ outDir, report });

  assert.ok(existsSync(written.jsonPath), "report.json exists");
  assert.ok(existsSync(written.mdPath), "report.md exists");
  assert.ok(existsSync(written.evidenceDir), "evidence dir exists");

  const parsed = JSON.parse(readFileSync(written.jsonPath, "utf8"));
  assert.equal(parsed.schema, 1);
  assert.equal(parsed.change, "yizuo-user-journey");
  assert.equal(parsed.steps.length, 1);
  assert.deepEqual(Object.keys(parsed.steps[0]).sort(), [
    "actions",
    "blocker",
    "errors",
    "evidencePath",
    "needsExplanation",
    "step",
    "waitMs",
  ]);
  assert.equal(parsed.steps[0].waitMs, 1234);
  assert.equal(parsed.firstBlocker, null);

  const md = readFileSync(written.mdPath, "utf8");
  assert.match(md, /壹座用户旅程探针报告/);
  assert.match(md, /0-entry\+identity/);
  assert.match(md, /无。/);
});

test("empty run (only step 0) still records a blocker and non-empty explanation", () => {
  const outDir = mkdtempSync(path.join(tmpdir(), "journey-empty-"));
  const step = makeStep({
    step: "0-entry+identity",
    actions: 2,
    waitMs: 10,
    errors: ["JourneyIdentityError: no logged-in identity"],
    needsExplanation: "先手动登录后再跑探针。",
    blocker: "no-live-session",
  });
  const report = buildReport({ steps: [step], expectedEmail: DEFAULT_EXPECTED_EMAIL });
  const written = writeReport({ outDir, report });
  const parsed = JSON.parse(readFileSync(written.jsonPath, "utf8"));
  assert.equal(parsed.firstBlocker.blocker, "no-live-session");
  assert.ok(parsed.firstBlocker.needsExplanation);
  assert.match(readFileSync(written.mdPath, "utf8"), /no-live-session/);
});

test("install candidate skips already-installed packs and prefers ones with agents", () => {
  const packs = [
    { id: "installed", name: "already mine", agentCount: 1 },
    { id: "no-agent", name: "skill only", agentCount: 0 },
    { id: "with-agent", name: "fresh pack", agentCount: 2 },
  ];
  assert.equal(chooseInstallCandidate(packs, ["installed"]).id, "with-agent");
  assert.equal(chooseInstallCandidate(packs, ["installed", "with-agent"]).id, "no-agent");
  assert.equal(chooseInstallCandidate([{ id: "installed" }], ["installed"]), null);
  assert.equal(chooseInstallCandidate([], []), null);
});

test("install candidate prefers a zero-MCP pack so a cell at the ceiling can install", () => {
  const packs = [
    { id: "mcp-pack", name: "adds servers", agentCount: 2, mcpCount: 3 },
    { id: "zero-mcp", name: "no servers", agentCount: 1, mcpCount: 0 },
  ];
  assert.equal(chooseInstallCandidate(packs, []).id, "zero-mcp");
  // A pack with an unknown mcpCount is not assumed zero (absent means unknown).
  assert.equal(
    chooseInstallCandidate([{ id: "unknown", agentCount: 1 }], []).id,
    "unknown",
  );
});

test("packRoleOf returns the first declared agent role", () => {
  assert.deepEqual(packRoleOf({ agents: [{ id: "agent-1", name: "走查小助手" }] }), {
    id: "agent-1",
    name: "走查小助手",
  });
  assert.deepEqual(packRoleOf({ agents: [{ id: "agent-1" }] }), { id: "agent-1", name: "agent-1" });
  assert.equal(packRoleOf({ agents: [] }), null);
  assert.equal(packRoleOf(null), null);
});

test("answer body rejects sent/thinking chrome and accepts a real answer", () => {
  assert.equal(answerBodyText("正在思考…\n复制\n"), "");
  assert.equal(isAnswerBody("正在思考…"), false);
  assert.equal(isAnswerBody("已发送"), false);
  const answer = "我可以帮你把研究报告拆成结论、证据、反证与可信度四类结构，并标注来源。";
  assert.ok(answerBodyText(answer).length >= DEFAULT_ANSWER_MIN_CHARS);
  assert.equal(isAnswerBody(`助手\n${answer}\n复制`), true);
});

test("a blocker without a non-empty needsExplanation is rejected (task 2.5)", () => {
  for (const explanation of [undefined, null, "", "   "]) {
    assert.throws(
      () => makeStep({ step: "3-save-plan", blocker: "plan-not-in-list", needsExplanation: explanation }),
      (error) =>
        error instanceof JourneyExplanationError &&
        error.code === "JOURNEY_EXPLANATION_MISSING" &&
        error.step === "3-save-plan" &&
        error.blocker === "plan-not-in-list",
      `blocker with explanation=${JSON.stringify(explanation)} must be rejected`,
    );
  }
  // A step without a blocker is unaffected, and a step with one passes through.
  assert.equal(makeStep({ step: "4-reuse" }).needsExplanation, null);
  const explained = makeStep({
    step: "3-save-plan",
    blocker: "plan-not-in-list",
    needsExplanation: "  用户只能在文档里找到入口，无法继续。  ",
  });
  assert.equal(explained.needsExplanation, "用户只能在文档里找到入口，无法继续。");
});

test("every blocker in a written report carries a non-empty explanation (task 2.5)", () => {
  const outDir = mkdtempSync(path.join(tmpdir(), "journey-explain-"));
  const report = buildReport({
    expectedEmail: DEFAULT_EXPECTED_EMAIL,
    steps: [
      makeStep({ step: "1-install-pack", waitMs: 10 }),
      makeStep({
        step: "2-first-conversation",
        blocker: "no-answer-body",
        needsExplanation: "消息发出但无回答正文，用户只能反复点发送。",
      }),
      makeStep({
        step: "3-save-plan",
        blocker: "plan-not-in-list",
        needsExplanation: "保存后列表看不到方案，用户无法确认是否成功。",
      }),
    ],
  });
  const written = writeReport({ outDir, report });
  const parsed = JSON.parse(readFileSync(written.jsonPath, "utf8"));
  const blockers = parsed.steps.filter((s) => s.blocker);
  assert.equal(blockers.length, 2);
  for (const step of blockers) {
    assert.equal(typeof step.needsExplanation, "string");
    assert.ok(step.needsExplanation.trim().length > 0, `${step.step} explanation must be non-empty`);
  }
  const md = readFileSync(written.mdPath, "utf8");
  assert.match(md, /需人工解释/);
  assert.match(md, /消息发出但无回答正文/);
  assert.match(md, /用户无法确认是否成功/);
});
