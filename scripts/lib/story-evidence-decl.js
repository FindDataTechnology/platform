// scripts/lib/story-evidence-decl.js — the COVERAGE-GATE half of the story
// evidence declaration (openspec: story-verification-mechanism 1.1).
//
// The producer/reader (readAcceptanceDecl / validateAcceptanceDecl) lives in
// lib/story-evidence-decl.js; this module adds the two checks the verification
// chain was missing (proposal Why §1/§2):
//
//   1. 全场景覆盖律 — a story's acceptance scenarios are its verdict contract
//      (lib/story-verdict.js: every scenario needs un-stale evidence), so a
//      change that declares a story MUST declare every one of its scenarios.
//      Missing ones are named here as warnings — warn-level, not blocking, the
//      same calibration as the gate's judge-file-undeclared note. A story whose
//      scenario has no declaration can never reach `verified`; this is where
//      that debt becomes visible at filing time instead of by manual audit.
//   2. 叙述漂移 — proposal.md frontmatter `stories:` and acceptance.yaml's
//      `scenarios[].story` are two registrations of the same fact. When the
//      declaration grows but the narrative does not (or vice versa), reviewers
//      had to diff them by hand (measured 2026-12-14, tide-blueprint-evidence).
//      A proposal-declared story absent from acceptance.yaml is the drift.
//
// Both functions are pure over { proposalStories, acceptanceDecl, blueprints } —
// no file I/O here, so the unit lane pins them without a repo checkout.

export {
  ACCEPTANCE_DECL_FILE,
  readAcceptanceDecl,
  validateAcceptanceDecl,
} from "../../lib/story-evidence-decl.js";

/** Blueprint story lookup by id — the shape loadBlueprints() feeds the callers. */
function storyIndex(blueprints = []) {
  const byId = new Map();
  for (const bp of Array.isArray(blueprints) ? blueprints : []) {
    for (const story of bp?.doc?.user_stories ?? []) {
      if (typeof story?.id === "string") byId.set(story.id.trim(), story);
    }
  }
  return byId;
}

/**
 * Every scenario of every proposal-declared story must be declared in
 * acceptance.yaml. Returns { ok, warnings: [{code, path, message, story, scenario}] }.
 * A story absent from the blueprints is skipped here — validateAcceptanceDecl
 * already owns "unknown story" and two reports for one bad input is noise.
 */
export function checkScenarioCoverage({ changeId, proposalStories, acceptanceDecl, blueprints } = {}) {
  const warnings = [];
  if (acceptanceDecl && acceptanceDecl.ok === false) {
    return {
      ok: false,
      warnings: [{ code: "DECL_INVALID", path: "acceptance.yaml", message: `change「${changeId}」的 acceptance.yaml 无效，覆盖检查无对象` }],
    };
  }
  const declaredByStory = new Map();
  for (const entry of acceptanceDecl?.scenarios ?? []) {
    if (!declaredByStory.has(entry.story)) declaredByStory.set(entry.story, new Set());
    declaredByStory.get(entry.story).add(entry.scenario);
  }
  const byId = storyIndex(blueprints);
  for (const storyId of proposalStories ?? []) {
    const story = byId.get(storyId);
    if (!story) continue;
    const declared = declaredByStory.get(storyId) ?? new Set();
    for (const [i, scenario] of (story.acceptance ?? []).entries()) {
      const scenarioId = String(scenario?.id ?? `A${i + 1}`).trim();
      if (declared.has(scenarioId)) continue;
      warnings.push({
        code: "SCENARIO_NOT_DECLARED",
        path: "acceptance.yaml",
        message: `change「${changeId}」声明了故事「${storyId}」，但场景「${scenarioId}」未在 acceptance.yaml 声明——全场景覆盖律：缺一条证据，故事永远 verified 不了（warn，不阻塞派发）`,
        story: storyId,
        scenario: scenarioId,
      });
    }
  }
  return { ok: warnings.length === 0, warnings };
}

/**
 * Narrative drift: a story the proposal registers must also be registered in
 * acceptance.yaml. Drift is proposal→declaration only — a declaration for a
 * story the narrative forgot is already caught by validateAcceptanceDecl's
 * two-sided relation check; warning twice for it would bury the real drift.
 *
 * `storyNone` (proposal `story: none`) exempts the change: there is no story
 * narrative to drift from.
 */
export function checkNarrativeDrift({ changeId, proposalStories, acceptanceDecl, storyNone = false } = {}) {
  if (storyNone) return { ok: true, warnings: [] };
  const acceptanceStories = new Set((acceptanceDecl?.scenarios ?? []).map((entry) => entry.story));
  const warnings = [];
  for (const storyId of proposalStories ?? []) {
    if (acceptanceStories.has(storyId)) continue;
    warnings.push({
      code: "NARRATIVE_DRIFT",
      path: "proposal.md",
      message: `change「${changeId}」的 proposal.md stories 含「${storyId}」，但 acceptance.yaml 没有该故事的场景声明——声明与叙述双源漂移（warn，不阻塞派发）`,
      story: storyId,
    });
  }
  return { ok: warnings.length === 0, warnings };
}
