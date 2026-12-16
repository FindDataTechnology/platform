// ── story-gap-scan: pure functions for story-level dispatch gaps ─────────────
//
// WHY THIS EXISTS (openspec: add-story-gap-dispatch):
//   A blueprint story with storyVerdict `ready` but no linked change in the
//   pool has no carrier — the story sits ready and nobody is dispatched to it.
//   blueprint-gap-scan covers the DOMAIN level; this module covers the STORY
//   level. The verdict itself is NOT re-implemented: storyVerdict
//   (lib/story-verdict.js) is the one true definition of ready/blocked/draft.
//
// USAGE:
//   import { storyGapScan, claimedStoriesFromPlans } from "./lib/story-gap-scan.mjs";
//   const { gaps, total } = storyGapScan({ stories, changes });

import { readFileSync, readdirSync, existsSync } from "node:fs";
import path from "node:path";
import { load as loadYaml } from "js-yaml";
import { storyVerdict } from "../../lib/story-verdict.js";
import { parseChangeStoryDeclaration } from "../../lib/blueprint-rules.js";

/**
 * Stories that are `ready` with no carrier in the pool (design D2).
 *
 * `ready` comes from storyVerdict; the carrier test is pool PRESENCE, not gate
 * result: a linked change in the pool — pass, fail or unknown — means someone
 * is already handling the story (blocked needs a human, not a new change).
 * Draft and verified stories are filtered by the verdict itself.
 *
 * @param {Object} opts
 * @param {Object[]} opts.stories - [{ id, status, links: { changes: string[] }, ... }]
 * @param {Object[]} opts.changes - pool rows [{ changeId, gateVerdict }]
 * @returns {{ gaps: { storyId: string, linkedChanges: string[], file: string|null }[], total: number }}
 */
export function storyGapScan({ stories, changes } = {}) {
  const list = Array.isArray(stories) ? stories : [];
  const changeRows = Array.isArray(changes) ? changes : [];
  const gaps = [];
  for (const story of list) {
    const id = typeof story?.id === "string" ? story.id.trim() : "";
    if (!id) continue; // malformed entry is not a suggestion
    const verdict = storyVerdict(story, { changes: changeRows });
    if (verdict.verdict !== "ready") continue;
    // Any known carrier — whatever its gate verdict — means the story is taken.
    if (verdict.changes.some((c) => c.known)) continue;
    gaps.push({
      storyId: verdict.storyId,
      linkedChanges: verdict.changes.map((c) => c.changeId),
      file: typeof story.file === "string" ? story.file : null,
    });
  }
  return { gaps, total: list.length };
}

/**
 * Story ids already claimed by in-flight change plans (design D1).
 *
 * Pure: the caller parses plans. `stories` on a plan is the union of the
 * change's proposal `stories:` declaration and the story ids resolved from its
 * tasks.yaml file whitelist (a plan that names product-blueprints/<x>.yaml is
 * authoring that blueprint's stories — `loadInFlightPlans` below does that
 * resolution, since a pure function must not read files).
 *
 * @param {Object} opts
 * @param {Object[]} opts.plans - [{ changeId, files: string[], stories: string[] }]
 * @returns {Set<string>} claimed story ids
 */
export function claimedStoriesFromPlans({ plans } = {}) {
  const claimed = new Set();
  for (const plan of Array.isArray(plans) ? plans : []) {
    for (const id of Array.isArray(plan?.stories) ? plan.stories : []) {
      const storyId = String(id ?? "").trim();
      if (storyId) claimed.add(storyId);
    }
  }
  return claimed;
}

/**
 * Whether drive writes a story_gap event. Pure so the wiring's write/no-write
 * truth table is node --testable (review S1); empty/unchanged must not write.
 */
export function shouldWriteStoryGapEvent({ gapIds, prevGaps } = {}) {
  // Order-insensitive: blueprint files come from readdirSync (no stable order),
  // so a reorder alone is not a changed gap list (spec: 清单未变 SHALL NOT 写入).
  const gaps = Array.isArray(gapIds) ? [...gapIds].sort() : [];
  const prev = Array.isArray(prevGaps) ? [...prevGaps].sort() : [];
  if (gaps.length === 0) return false;
  return gaps.length !== prev.length || gaps.some((g, i) => g !== prev[i]);
}

/**
 * Pool change ids minus the archived ones (design D2: archive does not delete
 * its task_ledger rows, so the pool list must be filtered or the "载体消失"
 * half of the rule can never fire).
 *
 * Whole-id comparison, NOT endsWith(`-${id}`) (review 2.1-r2 S2): archive dirs
 * are `YYYY-MM-DD-<changeId>`, and the repo really holds the pair
 * `facet-work-route` ⊂ `adopt-facet-work-route` — endsWith would drop the live
 * short id along with the archived long one, and its stories would be reported
 * as gaps while their carrier is still in the pool.
 *
 * @param {Object} opts
 * @param {string[]} opts.changeIds - raw task_ledger change_id list
 * @param {string[]} opts.archiveDirNames - names under openspec/changes/archive
 * @returns {string[]} live (non-archived) change ids
 */
export function livePoolChangeIds({ changeIds, archiveDirNames } = {}) {
  const archived = new Set(
    (Array.isArray(archiveDirNames) ? archiveDirNames : [])
      .map((dir) => String(dir ?? "").replace(/^\d{4}-\d{2}-\d{2}-/, ""))
      .filter(Boolean),
  );
  return (Array.isArray(changeIds) ? changeIds : [])
    .map((id) => String(id ?? "").trim())
    .filter((id) => id && !archived.has(id));
}

// ── loaders (the IO face; the functions above stay side-effect free) ────────

/** Every user_stories[] entry of product-blueprints/*.yaml, tagged with its file. */
export function loadBlueprintStories({ repoRoot }) {
  const bpDir = path.join(repoRoot, "product-blueprints");
  if (!existsSync(bpDir)) return [];
  const stories = [];
  for (const name of readdirSync(bpDir).filter((f) => f.endsWith(".yaml"))) {
    const rel = `product-blueprints/${name}`;
    try {
      const doc = loadYaml(readFileSync(path.join(bpDir, name), "utf8"));
      for (const story of Array.isArray(doc?.user_stories) ? doc.user_stories : []) {
        if (!story || typeof story !== "object") continue;
        stories.push({ ...story, file: rel });
      }
    } catch (e) {
      // Risk row in design.md: unreadable is not "no carrier" — skip and warn.
      console.warn(`[story-gap-scan] Failed to parse ${rel}: ${e.message}`);
    }
  }
  return stories;
}

/**
 * In-flight change plans: tasks.yaml file whitelists + proposal story declarations.
 * Archived changes are skipped (delivered, not in flight).
 */
export function loadInFlightPlans({ repoRoot, stories = [] }) {
  const changesDir = path.join(repoRoot, "openspec", "changes");
  if (!existsSync(changesDir)) return [];
  const storyIdsByFile = new Map();
  for (const story of Array.isArray(stories) ? stories : []) {
    const file = typeof story?.file === "string" ? story.file : "";
    const id = typeof story?.id === "string" ? story.id.trim() : "";
    if (!file || !id) continue;
    if (!storyIdsByFile.has(file)) storyIdsByFile.set(file, []);
    storyIdsByFile.get(file).push(id);
  }
  const plans = [];
  for (const entry of readdirSync(changesDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === "archive") continue;
    const changeDir = path.join(changesDir, entry.name);
    const files = [];
    const storiesSet = new Set();
    const tasksPath = path.join(changeDir, "tasks.yaml");
    if (existsSync(tasksPath)) {
      try {
        const doc = loadYaml(readFileSync(tasksPath, "utf8"));
        const tasks = Array.isArray(doc?.tasks) ? doc.tasks : Array.isArray(doc?.task) ? doc.task : [];
        for (const task of tasks) {
          for (const f of Array.isArray(task?.files) ? task.files : []) {
            const file = String(f ?? "").trim();
            if (file) files.push(file);
          }
        }
      } catch (e) {
        console.warn(`[story-gap-scan] Failed to read ${tasksPath}: ${e.message}`);
      }
    }
    // Exact path only — a glob in a whitelist does not name one blueprint.
    for (const file of files) for (const id of storyIdsByFile.get(file) ?? []) storiesSet.add(id);
    const proposalPath = path.join(changeDir, "proposal.md");
    if (existsSync(proposalPath)) {
      try {
        const decl = parseChangeStoryDeclaration(readFileSync(proposalPath, "utf8"));
        for (const id of Array.isArray(decl.stories) ? decl.stories : []) {
          const storyId = String(id ?? "").trim();
          if (storyId) storiesSet.add(storyId);
        }
      } catch (e) {
        console.warn(`[story-gap-scan] Failed to read ${proposalPath}: ${e.message}`);
      }
    }
    plans.push({ changeId: entry.name, files, stories: [...storiesSet] });
  }
  return plans;
}

/**
 * End-to-end scan for drive: blueprint stories minus pool carriers minus
 * in-flight claims. `changeIds` is the pool's change_id list (task_ledger);
 * gate results are irrelevant to the carrier test (D2).
 */
export function runStoryGapScan({ repoRoot, changeIds = [] }) {
  const stories = loadBlueprintStories({ repoRoot });
  const plans = loadInFlightPlans({ repoRoot, stories });
  const claimed = claimedStoriesFromPlans({ plans });
  const changes = (Array.isArray(changeIds) ? changeIds : [])
    .map((id) => ({ changeId: String(id ?? "").trim() }))
    .filter((c) => c.changeId);
  const scan = storyGapScan({ stories, changes });
  // shortcut: cross-repo links.repos are judged against THIS repo's pool only;
  // upgrade when drive reads sibling-repo ledgers.
  return {
    gaps: scan.gaps.filter((g) => !claimed.has(g.storyId)),
    total: scan.total,
    claimed: [...claimed].sort(),
  };
}

export default {
  storyGapScan,
  claimedStoriesFromPlans,
  shouldWriteStoryGapEvent,
  livePoolChangeIds,
  loadBlueprintStories,
  loadInFlightPlans,
  runStoryGapScan,
};
