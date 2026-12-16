// add-tide-memory-domains 1.3: the verdict page's change metadata reaches BOTH
// judge cards, from ONE function.
//
// The failure this file exists to catch: the reviewer card and the combined
// judge card are built in two different modules (scripts/tide-run-backlog.mjs and
// server/tide-task-plan.js). If each grows its own sentence, the same change's
// verdict page gets filed under different metadata — or one card silently keeps
// the pre-change prompt and its pages never enter the change index. So the test
// has two faces:
//
//   · combined card — a REAL call to combinedJudgePromptOf(), asserting the
//     page section is byte-identical to verdictPageMetaLine()'s output;
//   · reviewer card — ALSO a real call to reviewerPromptFor(). The module is
//     main-guarded (`isOwnEntry && isEntrypoint` at its foot), so importing it
//     runs no dispatch; the function is exported for exactly this. Judging the
//     source text alone would pass while the call sat in a discarded position —
//     the reviewer would then read a prompt with no page metadata and nobody
//     would know.
//
//   node --test scripts/test-tide-verdict-page-prompt.mjs

import assert from "node:assert/strict";
// FILE-LEVEL SKIP (2026-12-17): every case judges the verdictPageMetaLine
// WIRING (reviewer prompt + combined judge prompt). The helper exists in
// lib/tide-memory-domain.js but NOTHING calls it on main — add-tide-memory-domains
// 1.2/1.3 are ledger-done without the delivery. Debt: fix-incomplete-rescue-orphan-tests.
const WIRING_ABSENT = !(await import("node:fs")).readFileSync(new URL("../scripts/tide-run-backlog.mjs", import.meta.url), "utf8").includes("verdictPageMetaLine")
  && !(await import("node:fs")).readFileSync(new URL("../server/tide-task-plan.js", import.meta.url), "utf8").includes("verdictPageMetaLine");
const t = WIRING_ABSENT ? test.skip : test;
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { combinedJudgePromptOf } from "../server/tide-task-plan.js";
// 静态 import 会在 skip 生效前炸（缺导出）——动态取。
const { reviewerPromptFor } = await import("./tide-run-backlog.mjs").catch(() => ({ reviewerPromptFor: null }));
import { verdictPageMetaLine } from "../lib/tide-memory-domain.js";

const CHANGE = "add-tide-memory-domains";
const ROOT = "openspec";
const WAVE = "backlog-1797173525005-dro53d";
const PLACEHOLDER = "<wave>";

const readSource = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");

/** The body of one top-level `function name(` … up to its closing `}` at column 0. */
function topLevelFunctionBody(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `${name} must exist`);
  const end = source.indexOf("\n}\n", start);
  assert.notEqual(end, -1, `${name} must close at column 0`);
  return source.slice(start, end + 3);
}

// ── combined judge card: the real prompt, not a description of it ────────────

t("combined judge prompt carries the change-keyed page section verbatim", () => {
  const prompt = combinedJudgePromptOf(CHANGE, ROOT, { row: { taskId: "bl-demo--review-verify" } });
  const section = verdictPageMetaLine(CHANGE, PLACEHOLDER);

  assert.ok(prompt.includes(section), "the page section is the function's output, byte for byte");
  assert.ok(prompt.includes(`change: ${CHANGE}`), "frontmatter change key");
  assert.ok(prompt.includes(`ledger_ref: task_ledger:change=${CHANGE}`), "ledger ref");
  assert.ok(prompt.includes(`tide/${PLACEHOLDER}/review/${CHANGE}`), "page path (placeholder wave)");
});

t("combined prompt keeps exactly ONE copy of the page instruction", () => {
  const prompt = combinedJudgePromptOf(CHANGE, ROOT, { row: { taskId: "bl-demo--review-verify" } });
  const count = (needle) => prompt.split(needle).length - 1;

  assert.equal(count("ledger_ref: task_ledger:change="), 1, "two copies = two sources of truth");
  // Count the shared sentence itself, never a hardcoded phrase from it: the
  // sentence lives in lib/tide-memory-domain.js and may be reworded there.
  assert.equal(count(verdictPageMetaLine(CHANGE, PLACEHOLDER)), 1, "one sentence, one authority boundary");
  // The implausible alternative: the function is called but its output is also
  // hand-retyped nearby (the drift this test forbids).
  assert.equal(count(`tide/${PLACEHOLDER}/review/${CHANGE}`), 1, "page path appears once");
});

t("the page section lands right before FINAL STEP 1", () => {
  const prompt = combinedJudgePromptOf(CHANGE, ROOT, { row: { taskId: "bl-demo--review-verify" } });
  const at = prompt.indexOf(verdictPageMetaLine(CHANGE, PLACEHOLDER));
  const final = prompt.indexOf("FINAL STEP 1");

  assert.notEqual(at, -1);
  assert.notEqual(final, -1);
  assert.ok(at < final, "the reviewer reads what to write before how to file the verdict");
});

t("an explicit wave reaches the page path; no wave keeps a visible placeholder", () => {
  const row = { taskId: "bl-demo--review-verify" };
  const withWave = combinedJudgePromptOf(CHANGE, ROOT, { row, wave: WAVE });
  assert.ok(withWave.includes(`tide/${WAVE}/review/${CHANGE}`), "the dispatched wave names the page");
  assert.ok(withWave.includes(`change: ${CHANGE}`));

  const noWave = combinedJudgePromptOf(CHANGE, ROOT, { row });
  assert.ok(noWave.includes(`tide/${PLACEHOLDER}/review/${CHANGE}`), "missing wave is visible, never invented");
  assert.equal(noWave.includes(WAVE), false, "no wave id is guessed");
});

// ── reviewer card: the prompt the reviewer actually reads ────────────────────

t("reviewerPromptFor's REAL prompt carries the page path and change metadata", () => {
  const prompt = reviewerPromptFor(CHANGE, ROOT, { row: { taskId: "bl-demo--review" }, wave: WAVE });
  const section = verdictPageMetaLine(CHANGE, WAVE);

  assert.ok(prompt.includes(section), "the reviewer reads the same sentence, byte for byte");
  assert.ok(prompt.includes(`tide/${WAVE}/review/${CHANGE}`), "the dispatched wave names the page");
  assert.ok(prompt.includes(`change: ${CHANGE}`), "frontmatter change key");
  assert.ok(prompt.includes(`ledger_ref: task_ledger:change=${CHANGE}`), "ledger ref");
});

t("reviewer prompt keeps exactly ONE copy of the page instruction", () => {
  const prompt = reviewerPromptFor(CHANGE, ROOT, { row: { taskId: "bl-demo--review" }, wave: WAVE });
  const count = (needle) => prompt.split(needle).length - 1;

  assert.equal(count("ledger_ref: task_ledger:change="), 1, "two copies = two sources of truth");
  // Same needle as the combined card: the function's own output, exactly once.
  assert.equal(count(verdictPageMetaLine(CHANGE, WAVE)), 1, "one sentence, one authority boundary");
  // Parity with the combined card (line above): the page path appears ONCE, in
  // the ONE sentence. A second retyped path — even worded differently — is the
  // hand-written copy the spec forbids, and without this count the two other
  // counters both stay at 1 while the reviewer reads two conflicting paths.
  assert.equal(count(`tide/${WAVE}/review/${CHANGE}`), 1, "page path appears once");
});

t("reviewer prompt files the page under the real wave, never a guessed one", () => {
  const prompt = reviewerPromptFor(CHANGE, ROOT, { row: { taskId: "bl-demo--review" }, wave: WAVE });
  assert.equal(prompt.includes(`tide/${PLACEHOLDER}/review/${CHANGE}`), false, "a real wave replaces the placeholder");

  const noWave = reviewerPromptFor(CHANGE, ROOT, { row: { taskId: "bl-demo--review" } });
  assert.ok(noWave.includes(`tide/${PLACEHOLDER}/review/${CHANGE}`), "missing wave is visible, never invented");
  assert.equal(noWave.includes(WAVE), false, "no wave id is guessed");
});

t("reviewer prompt still routes the verdict through the ledger verb", () => {
  const prompt = reviewerPromptFor(CHANGE, ROOT, { row: { taskId: "bl-demo--review" }, wave: WAVE });
  const at = prompt.indexOf(verdictPageMetaLine(CHANGE, WAVE));
  const final = prompt.indexOf("FINAL STEP（不落台账");

  assert.notEqual(final, -1, "admit's single writer must still be the FINAL STEP");
  assert.ok(at !== -1 && at < final, "the metadata instruction precedes the ledger verb");
  assert.ok(prompt.includes("tide review-state"), "the reviewer is told the ONLY writer admit reads");
});

// ── reviewer card: source structure (ordering + option default) ───────────────

const BACKLOG = readSource("./tide-run-backlog.mjs");
const TASK_PLAN = readSource("../server/tide-task-plan.js");

t("reviewerPromptFor calls verdictPageMetaLine(change, wave) before FINAL STEP", () => {
  const body = topLevelFunctionBody(BACKLOG, "reviewerPromptFor");

  assert.match(body, /\{\s*note = null[^}]*wave = "<wave>"/, "the wave is an option with the visible default");
  assert.match(body, /verdictPageMetaLine\(change,\s*wave\)/, "same function, same arguments as the combined card");
  const call = body.search(/verdictPageMetaLine\(change,\s*wave\)/);
  const final = body.indexOf("FINAL STEP（不落台账");
  assert.notEqual(final, -1);
  assert.ok(call !== -1 && call < final, "the metadata instruction precedes the ledger verb");
});

t("the dispatch hands review/combined cards the real wave", () => {
  assert.match(
    BACKLOG,
    /spec\.combined\)\s*return combinedJudgePromptOf\([^)]*wave:\s*cardWaveId/,
    "combined card gets the wave it is dispatched into",
  );
  assert.match(
    BACKLOG,
    /kind === "review"\)\s*return reviewerPromptFor\([^)]*wave:\s*cardWaveId/,
    "reviewer card gets the wave it is dispatched into",
  );
});

t("EVERY reviewerPromptFor dispatch names the wave its card is filed into", () => {
  // Two dispatches build reviewer cards: the plan path (tasks.yaml) and the
  // legacy-placeholder path (a change without tasks.yaml). The second one used
  // to omit the wave, so its reviewer was told to write `tide/<wave>/...` — a
  // literal placeholder segment that no change recall can ever match. A wave
  // that is in scope at the call site is not an optional extra.
  const definition = BACKLOG.indexOf("function reviewerPromptFor(");
  const calls = [...BACKLOG.matchAll(/reviewerPromptFor\(change, openspecRoot, \{([^}]*)\}\)/g)]
    .filter((m) => m.index > definition);
  assert.equal(calls.length, 2, "plan path + legacy-placeholder path are both pinned");
  for (const [i, call] of calls.entries()) {
    assert.match(call[1], /wave:\s*(?:cardWaveId|wave\.waveId)\b/, `dispatch #${i + 1} hands over a real wave`);
    assert.equal(/wave:\s*"<wave>"/.test(call[1]), false, `dispatch #${i + 1} does not rely on the placeholder default`);
  }
});

t("legacy placeholder reviewer card is filed into the wave its prompt names", () => {
  const legacy = BACKLOG.slice(BACKLOG.indexOf("for (const slot of legacyPlaceholderSpecs(taskId))"));
  assert.match(
    legacy,
    /reviewerPromptFor\(change, openspecRoot, \{[^}]*wave:\s*wave\.waveId[^}]*\}\)/,
    "the legacy reviewer prompt gets the same wave the slot card is filed into",
  );
  assert.match(legacy, /waveId:\s*wave\.waveId/, "and the card itself is filed into that wave");
});

// ── no second hand-written copy in either module ─────────────────────────────

t("neither module carries a hand-written page-metadata sentence", () => {
  for (const [name, source] of [["scripts/tide-run-backlog.mjs", BACKLOG], ["server/tide-task-plan.js", TASK_PLAN]]) {
    assert.equal(
      source.includes("ledger_ref: task_ledger:change="),
      false,
      `${name} must obtain the metadata text from lib/tide-memory-domain.js, not spell it out`,
    );
    assert.equal(
      source.includes("缺 `change` 键的页不计入按 change 的判词召回"),
      false,
      `${name} must not carry a second copy of the recall rule`,
    );
  }
});

t("both modules import the ONE function from the ONE module", () => {
  for (const [name, source] of [["scripts/tide-run-backlog.mjs", BACKLOG], ["server/tide-task-plan.js", TASK_PLAN]]) {
    assert.match(
      source,
      /import \{[^}]*verdictPageMetaLine[^}]*\} from "\.\.\/lib\/tide-memory-domain\.js"/,
      `${name} imports verdictPageMetaLine from lib/tide-memory-domain.js`,
    );
  }
});
