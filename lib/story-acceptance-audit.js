// ── Story acceptance audit & coverage gate (story-acceptance-audit/1) ───────
//
// BDD is a closed loop only when three things line up:
//   1. a blueprint story owns Given/When/Then scenarios;
//   2. every change that claims the story declares ALL of those scenarios in
//      openspec/changes/<id>/acceptance.yaml (the evidence producer contract);
//   3. the resulting evidence is what lifts the story verdict.
//
// This module is the pure half of the audit + open-change gate. Disk loading
// lives in scripts/lib/story-acceptance-repo.js; the dashboard reads the same
// declaration coverage through buildBoard -> boardDocument.scenarioCoverage.
//
// Legacy archived changes are reported as debt by the audit, never turned into
// new reds by the gate — the same grandfather rule as the story relation check.

export const ACCEPTANCE_AUDIT_SCHEMA = "story-acceptance-audit/1";

function asArray(v) {
  return Array.isArray(v) ? v : [];
}

function round3(n) {
  return Math.round(Number(n) * 1000) / 1000;
}

function baseName(file) {
  const s = String(file ?? "");
  const hit = s.match(/([^/]+)\.(?:ya?ml)$/);
  return hit ? hit[1] : s;
}

/** Stable scenario ids in declaration order: authored id, else A1..An. */
export function storyScenarioIds(story) {
  return asArray(story?.acceptance).map((scenario, index) => {
    const authored = typeof scenario?.id === "string" && scenario.id.trim() ? scenario.id.trim() : null;
    return authored ?? `A${index + 1}`;
  });
}

function normalizeBlueprints(blueprints) {
  return asArray(blueprints).map((bp) => {
    const doc = bp?.doc && typeof bp.doc === "object" ? bp.doc : bp;
    const file = bp?.rel ?? bp?.file ?? bp?.sourceFile ?? null;
    const id = String(bp?.id ?? bp?.product ?? doc?.product ?? baseName(file) ?? "").trim() || "unknown";
    return { id, file, doc };
  }).filter((bp) => bp.doc && Array.isArray(bp.doc.user_stories));
}

function storyIndex(blueprints) {
  const map = new Map();
  for (const bp of normalizeBlueprints(blueprints)) {
    for (const story of asArray(bp.doc.user_stories)) {
      const id = String(story?.id ?? "").trim();
      if (id) map.set(id, { story, blueprint: bp.id });
    }
  }
  return map;
}

/**
 * Coverage gate for ONE change.
 *
 * Open change + declared story + missing scenario declaration ⇒ error (blocks
 * strict checks & archiving). Archived history stays a warning so old changes
 * are not retroactively killed; the audit view shows that debt explicitly.
 */
export function acceptanceGateForChange({
  changeId = "",
  archived = false,
  proposalStories = [],
  storyNone = false,
  acceptanceDecl = null,
  blueprints = [],
} = {}) {
  const out = {
    ok: true,
    errors: [],
    warnings: [],
    coverage: { total: 0, declared: 0, ratio: 1, missing: [] },
  };
  if (storyNone) return out;
  const wanted = [...new Set(asArray(proposalStories).map((s) => String(s ?? "").trim()).filter(Boolean))];
  if (wanted.length === 0) return out;
  // Invalid YAML/reference errors are already owned by readAcceptanceDecl /
  // validateAcceptanceDecl; do not double-report them here as missing coverage.
  if (acceptanceDecl && acceptanceDecl.ok === false) return out;

  const declared = new Set();
  for (const sc of asArray(acceptanceDecl?.scenarios)) {
    const story = String(sc?.story ?? "").trim();
    const scenario = String(sc?.scenario ?? "").trim();
    if (story && scenario) declared.add(`${story}\u0000${scenario}`);
  }
  const byId = storyIndex(blueprints);
  for (const storyId of wanted) {
    const found = byId.get(storyId);
    if (!found) continue;
    for (const scenarioId of storyScenarioIds(found.story)) {
      out.coverage.total += 1;
      if (declared.has(`${storyId}\u0000${scenarioId}`)) {
        out.coverage.declared += 1;
        continue;
      }
      out.coverage.missing.push({ story: storyId, scenario: scenarioId });
      const finding = {
        code: "SCENARIO_NOT_DECLARED",
        path: "acceptance.yaml",
        story: storyId,
        scenario: scenarioId,
        message: `change「${changeId}」声明了故事「${storyId}」，但场景「${scenarioId}」未在 acceptance.yaml 声明——覆盖门禁：缺一条场景声明，故事无法 verified`,
      };
      if (archived) out.warnings.push({ ...finding, archived: true, legacy: true });
      else out.errors.push(finding);
    }
  }
  out.coverage.ratio = out.coverage.total ? round3(out.coverage.declared / out.coverage.total) : 1;
  out.ok = out.errors.length === 0;
  return out;
}

/**
 * Repo-wide acceptance audit (declaration coverage, independent of gate
 * execution). Pure over blueprints + normalized change rows.
 *
 * changes[]: { changeId, archived, stories[], storyNone, acceptanceDecl:{ok,scenarios} }
 */
export function buildAcceptanceAudit({ blueprints = [], changes = [], blueprintId = null } = {}) {
  const bpList = normalizeBlueprints(blueprints).filter((bp) => !blueprintId || bp.id === blueprintId);
  const allBpList = normalizeBlueprints(blueprints);
  const scopedStories = new Set();
  for (const bp of bpList) {
    for (const story of asArray(bp.doc.user_stories)) {
      const id = String(story?.id ?? "").trim();
      if (id) scopedStories.add(id);
    }
  }

  const byStory = new Map();
  for (const change of asArray(changes)) {
    const decl = change?.acceptanceDecl ?? change?.acceptance ?? { ok: true, scenarios: [] };
    if (!decl || decl.ok === false) continue;
    for (const sc of asArray(decl.scenarios)) {
      const storyId = String(sc?.story ?? "").trim();
      const scenarioId = String(sc?.scenario ?? "").trim();
      if (!storyId || !scenarioId) continue;
      if (!byStory.has(storyId)) byStory.set(storyId, new Map());
      const byChange = byStory.get(storyId);
      if (!byChange.has(scenarioId)) byChange.set(scenarioId, new Set());
      byChange.get(scenarioId).add(String(change?.changeId ?? ""));
    }
  }

  const stories = [];
  const byStatus = {};
  const byBlueprintMap = new Map();
  for (const bp of bpList) {
    const bucket = { blueprint: bp.id, file: bp.file, stories: 0, scenarios: 0, declared: 0, missing: 0, coverageRatio: 0, storiesFullyDeclared: 0, missingStories: 0 };
    for (const story of asArray(bp.doc.user_stories)) {
      const storyId = String(story?.id ?? "").trim();
      if (!storyId) continue;
      const ids = storyScenarioIds(story);
      const declaredMap = byStory.get(storyId) ?? new Map();
      const declaredIds = ids.filter((id) => declaredMap.has(id));
      const missingScenarios = ids.filter((id) => !declaredMap.has(id));
      const declaredByChanges = [...new Set(ids.flatMap((id) => [...(declaredMap.get(id) ?? [])]).filter(Boolean))].sort();
      const status = typeof story?.status === "string" ? story.status : null;
      if (status) byStatus[status] = (byStatus[status] ?? 0) + 1;
      const row = {
        blueprint: bp.id,
        file: bp.file,
        storyId,
        title: typeof story?.title === "string" ? story.title : null,
        declaredStatus: status,
        scenarioTotal: ids.length,
        scenarioDeclared: declaredIds.length,
        missingScenarios,
        fullyDeclared: ids.length > 0 && missingScenarios.length === 0,
        linkedChanges: asArray(story?.links?.changes).map(String).filter(Boolean),
        declaredByChanges,
      };
      stories.push(row);
      bucket.stories += 1;
      bucket.scenarios += ids.length;
      bucket.declared += declaredIds.length;
      bucket.missing += missingScenarios.length;
      if (row.fullyDeclared) bucket.storiesFullyDeclared += 1;
      if (missingScenarios.length > 0) bucket.missingStories += 1;
    }
    bucket.coverageRatio = bucket.scenarios ? round3(bucket.declared / bucket.scenarios) : 0;
    byBlueprintMap.set(bp.id, bucket);
  }

  const changeSummary = {
    total: asArray(changes).length,
    withDeclarations: 0,
    withoutDeclarations: 0,
    declarationInvalid: 0,
    open: 0,
    openMissingDeclarations: 0,
    openGateFailures: 0,
    archived: 0,
    archivedWithStoriesMissingDeclarations: 0,
  };
  for (const change of asArray(changes)) {
    const decl = change?.acceptanceDecl ?? change?.acceptance ?? { ok: true, scenarios: [] };
    const has = decl && decl.ok !== false && asArray(decl.scenarios).length > 0;
    if (decl && decl.ok === false) changeSummary.declarationInvalid += 1;
    if (has) changeSummary.withDeclarations += 1;
    else changeSummary.withoutDeclarations += 1;
    const archived = change?.archived === true;
    if (archived) {
      changeSummary.archived += 1;
      if (!has && asArray(change?.stories).length > 0) changeSummary.archivedWithStoriesMissingDeclarations += 1;
    } else {
      changeSummary.open += 1;
      if (!has) changeSummary.openMissingDeclarations += 1;
      const gate = acceptanceGateForChange({
        changeId: change?.changeId ?? "",
        archived: false,
        proposalStories: change?.stories ?? [],
        storyNone: change?.storyNone === true,
        acceptanceDecl: decl,
        blueprints: allBpList,
      });
      if (!gate.ok) changeSummary.openGateFailures += 1;
    }
  }

  const scenariosTotal = stories.reduce((n, s) => n + s.scenarioTotal, 0);
  const scenariosDeclared = stories.reduce((n, s) => n + s.scenarioDeclared, 0);
  const storiesFullyDeclared = stories.filter((s) => s.fullyDeclared).length;
  const storiesWithMissing = stories.filter((s) => s.missingScenarios.length > 0).length;
  const summary = {
    blueprints: bpList.length,
    stories: stories.length,
    scenarios: scenariosTotal,
    declared: scenariosDeclared,
    missing: scenariosTotal - scenariosDeclared,
    coverageRatio: scenariosTotal ? round3(scenariosDeclared / scenariosTotal) : 0,
    storiesFullyDeclared,
    storiesWithMissing,
    byDeclaredStatus: byStatus,
    changes: changeSummary,
  };

  const byBlueprint = [...byBlueprintMap.values()].sort((a, b) => a.blueprint.localeCompare(b.blueprint));
  const missingStories = stories
    .filter((s) => s.missingScenarios.length > 0)
    .slice()
    .sort((a, b) => (b.missingScenarios.length - a.missingScenarios.length) || a.blueprint.localeCompare(b.blueprint) || a.storyId.localeCompare(b.storyId));

  return {
    schema: ACCEPTANCE_AUDIT_SCHEMA,
    blueprintFilter: blueprintId || null,
    summary,
    byBlueprint,
    stories,
    missingStories,
  };
}

/**
 * Aggregate declaration coverage attached by boardDocument/story panorama.
 * Returns available:false when no story carries scenarioCoverage so callers
 * show "unknown" instead of a fake 0%.
 */
export function summarizeBoardAcceptance(stories) {
  const out = {
    available: false,
    stories: 0,
    scenarios: 0,
    declared: 0,
    missing: 0,
    storiesFullyDeclared: 0,
    coverageRatio: 0,
  };
  for (const story of asArray(stories)) {
    const cov = story?.scenarioCoverage;
    if (!cov || typeof cov !== "object") continue;
    out.available = true;
    out.stories += 1;
    const total = Number(cov.total) || 0;
    const declared = Number(cov.declared) || 0;
    const missing = asArray(cov.missing).length || Math.max(0, total - declared);
    out.scenarios += total;
    out.declared += declared;
    out.missing += missing;
    if (total > 0 && declared >= total) out.storiesFullyDeclared += 1;
  }
  if (out.available) out.coverageRatio = out.scenarios ? round3(out.declared / out.scenarios) : 0;
  return out;
}