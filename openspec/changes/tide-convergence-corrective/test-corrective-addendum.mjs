// tide-convergence-corrective 1.1 — corrective addendum in convergence continuation prompt
//   node --test openspec/changes/tide-convergence-corrective/test-corrective-addendum.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { buildTideTaskCard, readTideTaskCard, buildTideContinuePrompt, buildTidePrompt } from "../../../server/tide-task-card.js";
import { TASK_FIELDS } from "../../../server/tide-task-fields.js";

function makeCard({ whitelist = ["lib/a.js"], deliverable = "required" } = {}) {
  return buildTideTaskCard({
    taskId: "corrective-1",
    prompt: "Implement OpenSpec change `tide-convergence-corrective`.",
    waveId: "w-test",
    repo: "/tmp/repo",
    baseSha: "a".repeat(40),
    branch: "drive/test",
    fileWhitelist: whitelist,
    acceptance: [{ kind: "llm-judged", rubric: "corrective addendum present" }],
    deadlineSeconds: 600,
    deliverable,
  });
}

test("opening_only_no_deliverable → continuation prompt has corrective addendum", () => {
  const card = makeCard({ whitelist: ["lib/a.js", "lib/b.js"] });
  const verdict = {
    verdict: "not_converged",
    reason: "opening_only_no_deliverable",
    stopReason: "end_turn",
    deliverable: { reason: "no_deliverable", files: [], commits: 0 },
  };
  const prompt = buildTideContinuePrompt(card, { round: 2, verdict, priorText: "我先看看仓库…" });

  // The corrective addendum must explain the opening-only pattern
  // It names that the previous round produced an opening line but no file deliverable
  assert.match(prompt, /开场白|开场|没有文件交付|无交付|0 个.*文件/i
    , "explains the opening-only pattern (no file deliverable in previous round)");

  // Must name the whitelisted files
  assert.match(prompt, /lib\/a\.js/, "names at least one whitelisted file");
  assert.match(prompt, /lib\/b\.js/, "names the second whitelisted file");

  // Must require at least one file write this round
  assert.match(prompt, /至少.{0,10}(写|创建|修改|交付|命中)|must.{0,10}(write|create|modify|deliver)/i, "requires a file deliverable this round");
});

test("ended_prematurely → continuation prompt does NOT have corrective addendum", () => {
  const card = makeCard();
  const verdict = {
    verdict: "not_converged",
    reason: "ended_prematurely",
    stopReason: "max_tokens",
    deliverable: { reason: "no_deliverable", files: [], commits: 0 },
  };
  const prompt = buildTideContinuePrompt(card, { round: 2, verdict, priorText: "" });

  // Must NOT contain the opening-only corrective text
  assert.doesNotMatch(prompt, /开场白.*没有文件交付/, "ended_prematurely must not trigger opening-only addendum");
  assert.doesNotMatch(prompt, /上一轮只输出了开场白/, "the specific open-only wording must not appear");
});

test("opening_only with deliverable:none gets corrective addendum pointing to conclusions", () => {
  const card = makeCard({ deliverable: "none" });
  const verdict = {
    verdict: "not_converged",
    reason: "opening_only_no_deliverable",
    stopReason: "end_turn",
    deliverable: { reason: "no_deliverable", files: [], commits: 0 },
  };
  const prompt = buildTideContinuePrompt(card, { round: 2, verdict, priorText: "我先看看仓库…" });

  // Should still flag the opening-only pattern
  assert.match(prompt, /开场白|开场|没有文件交付|无交付|0 个.*文件/i, "opening-only pattern is named");
  // But should reference conclusions/evidence not file writes
  assert.doesNotMatch(prompt, /只允许改这些文件.*lib\/a\.js/, "deliverable:none should not repeat the file whitelist as the action");
  assert.match(prompt, /结论|证据|conclusion|evidence/i, "points to conclusions/evidence for Q&A type");
});

test("corrective addendum appears in round 2 but not in round 1 prompt", () => {
  const card = makeCard();
  // Round 1 prompt (buildTidePrompt, not buildTideContinuePrompt)
  const round1 = buildTidePrompt(card);
  assert.doesNotMatch(round1, /开场白.*没有文件交付/, "round 1 has no corrective addendum");
});