// lib/blueprint-impact.js — the PURE half of `tide blueprint impact`
// (openspec: tide-blueprint-change-impact 2.2, design D1/D2).
//
// The question this module answers: given two revisions of the same product
// blueprint(s), who moved — and whose change/acceptance declaration is now
// dangling? It only COMPUTES a report: no fs, no git, no writes. The CLI
// (`scripts/tide-blueprint.mjs`) reads the two revisions and renders the
// report; nothing here rewrites a change or a blueprint (D1: 影响面是读面，只算只报).
//
// Rename detection is deliberately CANDIDATES ONLY (D2): a blueprint has no
// stable story id, so an automatic old→new mapping would invent relations on
// real data. A pair is listed only when the two stories share an authored
// acceptance-scenario id (the most stable thing across revisions), or when the
// titles are exactly equal; everything else stays "removed + added" for a human
// to read. `basis` says why a pair exists, and every report repeats that a
// candidate is not a conclusion.
//
// No `node:` imports on purpose: the rule layer stays plain-data so tests run
// on the 8GB lane with no node_modules, and the shared Jaccard lives in
// `blueprint-rules.js` (D3: two implementations of "the same story set" would
// drift exactly where the rewrite gate reads).

import {
  RELATION_LEGAL_EXITS,
  contentFingerprint,
  storyIdJaccard,
  storyIdSet,
} from "./blueprint-rules.js";

export const IMPACT_SCHEMA = "blueprint-impact/v1";

// ── story-set diff ─────────────────────────────────────────────────────────

/** id → story, document order preserved. Stories without an id are skipped. */
function storyMap(doc) {
  const out = new Map();
  for (const story of Array.isArray(doc?.user_stories) ? doc.user_stories : []) {
    const id = typeof story?.id === "string" ? story.id.trim() : "";
    if (id) out.set(id, story);
  }
  return out;
}

/** Key-order-independent serialization: two equal stories compare equal. */
function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (value && typeof value === "object") {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/** One story's judgement fingerprint (any semantic field, not prose order). */
export function storyFingerprint(story) {
  return stableStringify(story);
}

/**
 * Added / removed / changed story ids between two parsed blueprints.
 * An id present on both sides with any field changed lands in `changed`.
 */
export function diffStories(beforeDoc, afterDoc) {
  const before = storyMap(beforeDoc);
  const after = storyMap(afterDoc);
  const added = [];
  const changed = [];
  for (const [id, story] of after) {
    if (!before.has(id)) added.push(id);
    else if (stableStringify(story) !== stableStringify(before.get(id))) changed.push(id);
  }
  const removed = [];
  for (const id of before.keys()) if (!after.has(id)) removed.push(id);
  return { added, removed, changed };
}

/**
 * Jaccard similarity of two story-id sets. Accepts docs, id iterables or Sets;
 * delegates to `storyIdJaccard` so the rewrite gate and the impact face can
 * never disagree about "the same story set" (D3).
 */
export function jaccard(before, after) {
  const asSet = (value) => (value instanceof Set ? value : Array.isArray(value) ? new Set(value) : storyIdSet(value));
  return storyIdJaccard(asSet(before), asSet(after));
}

/** The authored ids of one story's acceptance scenarios (`#N` when unauthored). */
export function acceptanceIds(story) {
  return (Array.isArray(story?.acceptance) ? story.acceptance : [])
    .map((scenario, index) => (typeof scenario?.id === "string" && scenario.id.trim() ? scenario.id.trim() : `#${index + 1}`))
    .filter(Boolean);
}

function sameTitle(a, b) {
  const left = typeof a?.title === "string" ? a.title.trim() : "";
  const right = typeof b?.title === "string" ? b.title.trim() : "";
  return left !== "" && left === right;
}

/**
 * Candidate `removed → added` pairs, one-to-one. Basis:
 *   · `acceptance-id:<ids>` — the two stories share ≥1 authored scenario id;
 *   · `title`               — titles are exactly equal (acceptance ids differ).
 * Nothing else pairs: no fuzzy title, no lexical guess (D2).
 */
export function renameCandidates(beforeDoc, afterDoc, diff = null) {
  const d = diff ?? diffStories(beforeDoc, afterDoc);
  const before = storyMap(beforeDoc);
  const after = storyMap(afterDoc);
  const out = [];
  const used = new Set();
  for (const from of d.removed) {
    const oldStory = before.get(from);
    const oldIds = new Set(acceptanceIds(oldStory));
    let best = null;
    for (const to of d.added) {
      if (used.has(to)) continue;
      const newStory = after.get(to);
      const shared = [...new Set(acceptanceIds(newStory).filter((id) => oldIds.has(id)))].sort();
      const titleHit = sameTitle(oldStory, newStory);
      if (shared.length === 0 && !titleHit) continue;
      const basis = shared.length ? `acceptance-id:${shared.join(",")}` : "title";
      // More shared acceptance ids wins; a title hit breaks ties; then the
      // lexicographically smaller new id keeps the pairing deterministic.
      const score = shared.length * 2 + (titleHit ? 1 : 0);
      if (!best || score > best.score || (score === best.score && to < best.to)) best = { to, basis, score };
    }
    if (!best) continue;
    used.add(best.to);
    out.push({ from, to: best.to, basis: best.basis });
  }
  return out;
}

// ── the report ─────────────────────────────────────────────────────────────

/** Normalize [{product, doc, rev?}] into product → row. */
function normalizeDocs(rows) {
  const out = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row) continue;
    const product = typeof row.product === "string" ? row.product.trim() : "";
    if (!product) continue;
    out.set(product, { product, doc: row.doc ?? null, rev: row.rev ?? null });
  }
  return out;
}

/** The `history[]` note(s) of one version, joined — `null` when none exists. */
function historyNotesFor(doc, version) {
  if (!Number.isInteger(version)) return null;
  const entries = (Array.isArray(doc?.history) ? doc.history : []).filter((h) => h && h.version === version);
  if (entries.length === 0) return null;
  return entries.map((h) => (typeof h?.note === "string" ? h.note : "")).join(" ");
}

/**
 * Build the impact report.
 *
 * Inputs (all plain data — D1):
 *   from / to        [{product, doc, rev?}] — the two parsed revisions;
 *   scope            optional product id list: restrict the story diff/version
 *                    sections to these products while orphan/relation
 *                    resolution still sees the WHOLE `to` corpus (a scoped
 *                    report must not call another product's live story
 *                    "orphaned");
 *   relations        the output of `crossCheckRelations` for the TO state
 *                    (a "关系检查结果", computed by the caller);
 *   acceptanceDecls  [{changeId, archived?, scenarios:[{id,story,scenario}]}]
 *                    — one change's `acceptance.yaml` read result;
 *   acceptanceErrors [{changeId, code, message}] — unreadable declarations;
 *   unreadableRepos  [{repo, path?, error}] — declared repos nobody could read;
 *   meta             {from, to} labels (refs) for the caller's render layer.
 *
 * Verdict: `actionable` when anything needs a human decision — removed or
 * changed stories, dangling relations, orphan acceptance declarations, or a
 * repo the run could not read. Additive-only revisions are `clean` (scenario
 * 「只新增故事不算影响」).
 */
export function impactReport({
  from = [],
  to = [],
  scope = null,
  relations = null,
  acceptanceDecls = [],
  acceptanceErrors = [],
  unreadableRepos = [],
  meta = {},
} = {}) {
  const fromDocs = normalizeDocs(from);
  const toDocs = normalizeDocs(to);
  const scopeSet = Array.isArray(scope) && scope.length > 0 ? new Set(scope.map(String)) : null;
  const products = [...new Set([...fromDocs.keys(), ...toDocs.keys()])].filter((p) => !scopeSet || scopeSet.has(p)).sort();

  const stories = { added: [], removed: [], changed: [], renamedCandidates: [] };
  const versions = [];
  for (const product of products) {
    const before = fromDocs.get(product) ?? null;
    const after = toDocs.get(product) ?? null;
    const beforeDoc = before?.doc ?? null;
    const afterDoc = after?.doc ?? null;
    const diff = diffStories(beforeDoc, afterDoc);
    stories.added.push(...diff.added);
    stories.removed.push(...diff.removed);
    stories.changed.push(...diff.changed);
    for (const pair of renameCandidates(beforeDoc, afterDoc, diff)) stories.renamedCandidates.push({ product, ...pair });

    const fromVersion = Number.isInteger(beforeDoc?.version) ? beforeDoc.version : null;
    const toVersion = Number.isInteger(afterDoc?.version) ? afterDoc.version : null;
    const notes = historyNotesFor(afterDoc, toVersion);
    versions.push({
      product,
      from: { version: fromVersion, rev: before?.rev ?? null },
      to: { version: toVersion, rev: after?.rev ?? null },
      bumped: fromVersion !== null && toVersion !== null ? toVersion > fromVersion : null,
      // Content (not version/updated/history) moved — same fingerprint the
      // version-monotonic gate reads, so the two faces cannot disagree.
      contentChanged: Boolean(beforeDoc && afterDoc) ? contentFingerprint(beforeDoc) !== contentFingerprint(afterDoc) : Boolean(beforeDoc || afterDoc),
      jaccard: jaccard(beforeDoc, afterDoc),
      historyEntry: notes === null ? null : { declaredRewrite: /重写|rewrite/i.test(notes), note: notes },
    });
  }

  const toStoryById = new Map();
  for (const row of toDocs.values()) for (const [id, story] of storyMap(row.doc)) toStoryById.set(id, story);

  // Dangling relations: change → story that no blueprint in the TO state
  // carries. Local is an error, foreign a warning (D5) — both are listed here,
  // because "not ours to judge" is not "not worth seeing".
  const dangling = [];
  for (const row of Array.isArray(relations?.errors) ? relations.errors : []) {
    if (row?.code !== "RELATION_STORY_UNKNOWN") continue;
    dangling.push({ changeId: row.changeId ?? null, storyId: row.storyId ?? null, repo: null, code: row.code, message: row.message ?? "" });
  }
  for (const row of Array.isArray(relations?.warnings) ? relations.warnings : []) {
    if (row?.code !== "RELATION_STORY_UNKNOWN_FOREIGN") continue;
    dangling.push({ changeId: row.changeId ?? null, storyId: row.storyId ?? null, repo: row.repo ?? null, code: row.code, message: row.message ?? "" });
  }

  // Orphan acceptance declarations: a `acceptance.yaml` entry whose story or
  // scenario no longer exists in the TO state — it points at nothing, so the
  // change's evidence contract has to be re-hung or waived.
  const orphans = [];
  for (const decl of Array.isArray(acceptanceDecls) ? acceptanceDecls : []) {
    for (const entry of Array.isArray(decl?.scenarios) ? decl.scenarios : []) {
      const storyId = String(entry?.story ?? "");
      const scenarioId = String(entry?.scenario ?? "");
      const story = toStoryById.get(storyId);
      const base = { changeId: decl?.changeId ?? null, archived: decl?.archived === true, id: entry?.id ?? null, story: storyId, scenario: scenarioId };
      if (!story) {
        orphans.push({ ...base, reason: "story-missing" });
        continue;
      }
      if (!acceptanceIds(story).includes(scenarioId)) orphans.push({ ...base, reason: "scenario-missing" });
    }
  }

  const errors = (Array.isArray(acceptanceErrors) ? acceptanceErrors : []).map((e) => ({
    changeId: e?.changeId ?? null,
    code: e?.code ?? "ACCEPTANCE_DECL_UNREADABLE",
    message: e?.message ?? "",
  }));
  const unreadable = (Array.isArray(unreadableRepos) ? unreadableRepos : []).map((e) => ({
    repo: e?.repo ?? null,
    path: e?.path ?? null,
    error: e?.error ?? "",
  }));

  const actionable = stories.removed.length > 0
    || stories.changed.length > 0
    || dangling.length > 0
    || orphans.length > 0
    || errors.length > 0
    || unreadable.length > 0;

  return {
    schema: IMPACT_SCHEMA,
    from: meta.from ?? null,
    to: meta.to ?? null,
    verdict: actionable ? "actionable" : "clean",
    stories,
    versions,
    changes: {
      dangling,
      orphans,
      acceptanceErrors: errors,
      unreadableRepos: unreadable,
      // The two legal exits a dangling `(change, story)` edge may take (D4).
      // Rehang lives on the change's `stories:` + the successor story's
      // `links.changes`; waive on `story: none` + a machine-checkable reason.
      legalExits: [...RELATION_LEGAL_EXITS],
    },
    notes: [
      "重命名候选不是结论——必须人工确认；本命令只读，不自动改写任何文件",
      "悬空关系的两条合法出口：rehang（stories: 改后继 id 且后继故事 links.changes 含该 change）/ waive（story: none + story_exempt_reason 以 superseded-by:<changeId> 或 retired-at:<product>@<version> 开头）",
    ],
  };
}
