// lib/blueprint-triage.js — the PURE half of the blueprint change protocol
// (openspec: blueprint-change-protocol 1.1; proposal「分档判据」).
//
// The question this module answers: an `impactReport` (lib/blueprint-impact.js)
// already says WHAT moved between two blueprint revisions. How much moved —
// and what must each carrier change do about it?
//
// Three grades, one formula each (proposal, verbatim):
//   A 增补  removed=0 ∧ changed=0                       → no change-level disposition
//   B 修订  removed=0 ∧ changed>0 ∧ churn<30%            → each carrier: `recheck`
//   C 重写  removed>0 ∨ churn≥30% ∨ jaccard<0.5          → each carrier: `reattach | exempt | retire`
//
// Only C is a hard gate on the blueprint edit itself: `requiresChange` says the
// revision must be carried by an openspec change with an impact report attached
// (proposal「重写硬门」). A and B may land directly; B still owes each carrier a
// re-run of its evidence, because a story edit invalidates `criteriaHash`.
//
// No `node:` imports and no fs on purpose: the rule layer stays plain-data so
// its tests run on the 8GB lane, and the CLI (`tide blueprint triage`) does the
// git reads and the render. Nothing here rewrites a change or a blueprint.
//
// Five decisions a reader will otherwise have to reverse-engineer:
//
// D1  A rename candidate COVERS a removal, it does not confirm it. A pair means
//     "these two might be the same story", so its `from` is not a vanished story
//     and must not fire the removal clause (that would misgrade a one-story
//     rename as a rewrite). It still counts as a *changed* story: the carrier
//     change declares the old id, so its evidence is stale either way.
//
// D2  `churn = effectiveChanged / baseline`, and the baseline is NOT in the
//     report (impactReport carries ids, not totals). The caller passes
//     `options.storyCount` (a number, or {before, after}) — the CLI reads both
//     revisions, so it always has it. Without a baseline churn is `null` and the
//     ratio clause cannot fire: such a delta lands in B (`recheck`), never
//     silently in A. Additions are excluded from the numerator and the baseline
//     is the FROM side, so adding 100 stories cannot dilute or inflate a rewrite
//     signal.
//
// D3  The jaccard floor reads only products present on BOTH sides (both versions
//     known). A brand-new product scores jaccard 0 against nothing — that is an
//     addition, not a rewrite, and must not drag an additive wave into C.
//
// D4  C's three-way choice is a REQUIREMENT, not a default. An undecided
//     carrier is emitted with `action: "reattach"` (the first legal exit),
//     `decided: false` and `candidates: [reattach, exempt, retire]`; only
//     `options.choices` (an explicit human adjudication) can set `decided: true`.
//     That keeps `action` inside the four-value enum while making "not passed"
//     machine-checkable instead of a comment.
//
// D5  Dispositions cover changes that carry a story THIS DELTA moved — plus
//     nothing else. A dangling edge whose story never existed is a pre-existing
//     `changes --strict` red, not this revision's business; it is reported under
//     `residual` so the human face can print it without the grade pretending to
//     own it.

export const TRIAGE_SCHEMA = "blueprint-triage/v1";

/** A 增补 / B 修订 / C 重写. */
export const TRIAGE_GRADES = Object.freeze(["A", "B", "C"]);

/** The four dispositions. `recheck` is B's only default; the last three are C's choice. */
export const TRIAGE_ACTIONS = Object.freeze(["recheck", "reattach", "exempt", "retire"]);

/** C 档的三选一（proposal：「必须显式裁决，不可默认通过」）。 */
export const REWRITE_ACTIONS = Object.freeze(["reattach", "exempt", "retire"]);

/** proposal 的两个数：改动比例阈值与 id 集相似度地板。 */
export const TRIAGE_THRESHOLDS = Object.freeze({ rewriteChurn: 0.3, similarityFloor: 0.5 });

// ── helpers ────────────────────────────────────────────────────────────────

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Non-empty trimmed strings out of an array — ids only, no phantom entries. */
function idSet(values) {
  const out = new Set();
  for (const value of Array.isArray(values) ? values : []) {
    const id = typeof value === "string" ? value.trim() : "";
    if (id) out.add(id);
  }
  return out;
}

/**
 * One-to-one `removed → added` pairs the impact report already flagged, keeping
 * only the ones whose `from` is really gone AND whose `to` is really new. A
 * candidate whose target was never added cannot cover a removal — accepting it
 * would downgrade a real deletion from C to B. Pairing is enforced on BOTH
 * sides: duplicate rows for the same `from` count once, and two candidates
 * racing for the same `to` cover only the first `from` (the second removed id
 * stays a real removal → C). Determinism comes from the report's row order,
 * which the producer emits product-sorted (D1).
 */
function coveredRenames(stories, removed, added) {
  const byFrom = new Map();
  const usedTo = new Set();
  for (const row of Array.isArray(stories?.renamedCandidates) ? stories.renamedCandidates : []) {
    const from = typeof row?.from === "string" ? row.from.trim() : "";
    const to = typeof row?.to === "string" ? row.to.trim() : "";
    if (!from || !to || !removed.has(from) || !added.has(to) || byFrom.has(from) || usedTo.has(to)) continue;
    byFrom.set(from, { from, to, basis: typeof row?.basis === "string" ? row.basis : "" });
    usedTo.add(to);
  }
  return [...byFrom.values()];
}

/**
 * Worst id-set similarity across products that exist on both sides (D3).
 * `null` when the report has no two-sided product to read.
 */
function similarityFloor(report) {
  let worst = null;
  for (const row of Array.isArray(report?.versions) ? report.versions : []) {
    if (!isPlainObject(row)) continue;
    // A missing version on either side means the product is one-sided (added or
    // dropped whole) or the doc is malformed — either way not a rewrite axis.
    if (!Number.isInteger(row.from?.version) || !Number.isInteger(row.to?.version)) continue;
    const value = typeof row.jaccard === "number" && Number.isFinite(row.jaccard) ? row.jaccard : null;
    if (value === null) continue;
    if (worst === null || value < worst) worst = value;
  }
  return worst;
}

/**
 * The FROM-side story total, or `null` when the caller did not supply one (D2).
 * A `{before, after}` object is accepted, but `after` is NEVER the denominator:
 * a to-side total is not a baseline, and substituting it would let an
 * unknown-baseline delta cross the 30% gate by accident.
 */
function baselineCount(storyCount) {
  if (typeof storyCount === "number" && Number.isFinite(storyCount) && storyCount > 0) return storyCount;
  if (!isPlainObject(storyCount)) return null;
  const before = storyCount.before;
  if (typeof before === "number" && Number.isFinite(before) && before > 0) return before;
  return null;
}

/**
 * changeId → declared story ids, merged from every source that can name a
 * relation: the caller's `carriers` (a change's `stories:` frontmatter), its
 * `acceptanceDecls` (acceptance.yaml), and the report's own dangling/orphan rows
 * (both are declarations that no longer resolve — they still name the edge).
 */
function carrierIndex(report, options) {
  const out = new Map();
  const add = (changeId, storyId) => {
    const id = typeof changeId === "string" ? changeId.trim() : "";
    if (!id) return;
    if (!out.has(id)) out.set(id, new Set());
    if (storyId) out.get(id).add(storyId);
  };
  for (const row of Array.isArray(options.carriers) ? options.carriers : []) {
    if (!isPlainObject(row)) continue;
    add(row.changeId, null);
    for (const storyId of Array.isArray(row.storyIds) ? row.storyIds : []) {
      add(row.changeId, typeof storyId === "string" ? storyId.trim() : "");
    }
  }
  for (const row of Array.isArray(options.acceptanceDecls) ? options.acceptanceDecls : []) {
    if (!isPlainObject(row)) continue;
    add(row.changeId, null);
    for (const entry of Array.isArray(row.scenarios) ? row.scenarios : []) {
      add(row.changeId, typeof entry?.story === "string" ? entry.story.trim() : "");
    }
  }
  for (const row of Array.isArray(report?.changes?.dangling) ? report.changes.dangling : []) {
    if (isPlainObject(row)) add(row.changeId, typeof row.storyId === "string" ? row.storyId.trim() : "");
  }
  for (const row of Array.isArray(report?.changes?.orphans) ? report.changes.orphans : []) {
    if (isPlainObject(row)) add(row.changeId, typeof row.story === "string" ? row.story.trim() : "");
  }
  return out;
}

/** Same four buckets, as counts — a red outside this delta's scope stays visible. */
function residualOf(report) {
  const changes = isPlainObject(report?.changes) ? report.changes : {};
  const size = (value) => (Array.isArray(value) ? value.length : 0);
  return {
    dangling: size(changes.dangling),
    orphans: size(changes.orphans),
    acceptanceErrors: size(changes.acceptanceErrors),
    unreadableRepos: size(changes.unreadableRepos),
  };
}

function pendingTotal(residual) {
  return residual.dangling + residual.orphans + residual.acceptanceErrors + residual.unreadableRepos;
}

/**
 * Resolve the adjudication for one C-grade carrier (D4). A choice that is not
 * one of the three exits throws: silently falling back would turn "must be
 * explicit" into "passed by default", which is the one thing this protocol
 * exists to prevent.
 */
function resolveRewriteAction(changeId, choices) {
  if (!isPlainObject(choices) || !Object.hasOwn(choices, changeId)) {
    return { action: "reattach", decided: false, candidates: [...REWRITE_ACTIONS] };
  }
  const chosen = choices[changeId];
  if (!REWRITE_ACTIONS.includes(chosen)) {
    throw new TypeError(
      `blueprintTriage: choices["${changeId}"] = ${JSON.stringify(chosen)} is not one of ${REWRITE_ACTIONS.join("|")}`
      + " — a C-grade carrier must be adjudicated explicitly, it cannot default through",
    );
  }
  return { action: chosen, decided: true };
}

// ── the triage ─────────────────────────────────────────────────────────────

/**
 * Grade an impact report and emit one disposition per affected carrier change.
 *
 * @param {object} report   the `impactReport(...)` output (plain data)
 * @param {object} [options]
 * @param {Array<{changeId: string, storyIds?: string[]}>} [options.carriers]
 *        changeId → stories it declares (a change's `stories:` frontmatter)
 * @param {Array<{changeId: string, scenarios?: Array<{story: string}>}>} [options.acceptanceDecls]
 *        what the impact command already read; the carrier index reads `story`
 * @param {object} [options.choices]  changeId → reattach|exempt|retire (C only)
 * @param {number|{before?: number, after?: number}} [options.storyCount]
 *        FROM-side story total, so churn can be computed (D2); `after` is
 *        accepted in the `{before, after}` shape but never used as baseline
 * @returns {{
 *   schema: string, grade: "A"|"B"|"C", requiresChange: boolean, reasons: string[],
 *   totals: object, dispositions: object[], pending: number, residual: object, notes: string[]
 * }}
 */
export function blueprintTriage(report, options = {}) {
  const opts = isPlainObject(options) ? options : {};
  const stories = isPlainObject(report?.stories) ? report.stories : {};

  // Validate every recorded adjudication up front, including keys that name no
  // affected carrier: a typo must fail loud, never sit in a ledger pretending to
  // be a decision. (A key that names nothing is harmless — the carrier stays
  // `decided: false`, so it still cannot pass.)
  if (isPlainObject(opts.choices)) {
    for (const [changeId, action] of Object.entries(opts.choices)) {
      if (!REWRITE_ACTIONS.includes(action)) {
        throw new TypeError(
          `blueprintTriage: choices["${changeId}"] = ${JSON.stringify(action)} is not one of ${REWRITE_ACTIONS.join("|")}`
          + " — a C-grade carrier must be adjudicated explicitly, it cannot default through",
        );
      }
    }
  }

  const added = idSet(stories.added);
  const removed = idSet(stories.removed);
  const changed = idSet(stories.changed);
  const renames = coveredRenames(stories, removed, added);
  const renameCovered = new Set(renames.map((pair) => pair.from));
  const survivingRemovals = [...removed].filter((id) => !renameCovered.has(id)).sort();
  // A covered rename is one revised story, not one deleted + one added (D1).
  const effectiveChanged = changed.size + renames.length;

  const baseline = baselineCount(opts.storyCount);
  const churn = baseline === null ? null : effectiveChanged / baseline;
  const similarity = similarityFloor(report);

  const reasons = [];
  let grade;
  if (removed.size === 0 && changed.size === 0) {
    grade = "A";
    reasons.push("additive-only");
  } else if (survivingRemovals.length > 0) {
    grade = "C";
    reasons.push(`removed:${survivingRemovals.join(",")}`);
  } else if (churn !== null && churn >= TRIAGE_THRESHOLDS.rewriteChurn) {
    grade = "C";
    reasons.push(`churn:${churn.toFixed(2)}>=${TRIAGE_THRESHOLDS.rewriteChurn.toFixed(2)}`);
  } else if (removed.size > 0 && similarity !== null && similarity < TRIAGE_THRESHOLDS.similarityFloor) {
    grade = "C";
    reasons.push(`jaccard:${similarity.toFixed(2)}<${TRIAGE_THRESHOLDS.similarityFloor.toFixed(2)}`);
  } else {
    grade = "B";
    reasons.push(churn === null ? "changed:churn-unknown" : `changed:${churn.toFixed(2)}<${TRIAGE_THRESHOLDS.rewriteChurn.toFixed(2)}`);
  }

  // Everything this delta moved. Rename pairs contribute BOTH ids: the carrier
  // may still point at the old one, or a fast mover already re-pointed it.
  const touched = new Set([...changed, ...survivingRemovals]);
  for (const pair of renames) {
    touched.add(pair.from);
    touched.add(pair.to);
  }

  const dispositions = [];
  if (grade !== "A") {
    const carriers = carrierIndex(report, opts);
    for (const changeId of [...carriers.keys()].sort()) {
      const hit = [...carriers.get(changeId)].filter((id) => touched.has(id)).sort();
      if (hit.length === 0) continue;
      if (grade === "B") {
        dispositions.push({ changeId, action: "recheck", storyIds: hit, decided: true });
        continue;
      }
      const resolved = resolveRewriteAction(changeId, opts.choices);
      dispositions.push({ changeId, storyIds: hit, ...resolved });
    }
  }

  const residual = residualOf(report);
  const pending = dispositions.filter((row) => row.decided === false).length;

  const notes = [
    "本命令只产出处置要求，不改任何 change / 蓝图；执行仍走 tide 的 implement / review 卡片",
    grade === "C"
      ? "C 档三选一必须显式裁决（reattach | exempt | retire）：未裁决的条目 decided=false，不得当作通过"
      : grade === "B"
        ? "B 档把每个受影响载体标 recheck：复判=重跑它的 verify，不是把旧证据再读一遍"
        : "A 档只增不减不改：无需 change 级处置，新故事由 storyGaps 泵接手",
  ];
  if (grade !== "A" && churn === null && changed.size > 0) {
    notes.push("未提供 storyCount → 改动比例算不出，按 B 档处理（需要复判，绝不静默判 A）");
  }
  if (pendingTotal(residual) > 0) {
    notes.push("报告另有本档之外的既有红（悬空关系 / 孤儿声明 / 读不到的声明或仓位）：归 changes --strict 管，这里只计数不接管");
  }
  if (renames.length > 0) {
    notes.push("重命名候选只是候选：它把一条删除算作修订（D1），确认后要 rehang，否掉就是真的删除——那是 C 档");
  }

  return {
    schema: TRIAGE_SCHEMA,
    grade,
    requiresChange: grade === "C",
    reasons,
    totals: {
      added: added.size,
      changed: changed.size,
      removed: removed.size,
      renameCovered: renameCovered.size,
      effectiveChanged,
      effectiveRemoved: survivingRemovals.length,
      baseline,
      churn,
      similarity,
    },
    dispositions,
    pending,
    residual,
    notes,
  };
}
