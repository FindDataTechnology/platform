// Disk/YAML edge for the story acceptance audit + open-change coverage gate.
// Pure rules live in ../../lib/story-acceptance-audit.js.

import fs from "node:fs";
import path from "node:path";
import { loadBlueprints, loadChanges } from "../check-product-blueprint.mjs";
import { readAcceptanceDecl } from "../../lib/story-evidence-decl.js";
import { parseChangeStoryDeclaration } from "../../lib/blueprint-rules.js";
import { acceptanceGateForChange, buildAcceptanceAudit } from "../../lib/story-acceptance-audit.js";

function blueprintList(root) {
  return loadBlueprints(root).map((bp) => {
    const m = String(bp.rel ?? "").match(/([^/]+)\.(?:ya?ml)$/);
    return { id: m ? m[1] : bp.rel, file: bp.rel, doc: bp.doc, parseError: bp.parseError ?? null };
  });
}

function normalizeChanges(root) {
  return loadChanges(root).map((row) => {
    const parsed = parseChangeStoryDeclaration(row.proposalText || "");
    return {
      changeId: row.changeId,
      archived: row.archived === true,
      created: row.created ?? null,
      dir: row.dir,
      stories: parsed.stories ?? [],
      storyNone: parsed.storyNone === true,
      acceptanceDecl: readAcceptanceDecl(row.dir),
    };
  });
}

/** Load repo blueprints + change rows + acceptance declarations once. */
export function loadAcceptanceRepoState(root) {
  return { blueprints: blueprintList(root), changes: normalizeChanges(root) };
}

/** Repo-wide audit (pure aggregation over loaded blueprints + changes). */
export function auditAcceptanceRepo(root, { blueprintId = null } = {}) {
  const state = loadAcceptanceRepoState(root);
  let blueprints = state.blueprints;
  if (blueprintId) {
    blueprints = state.blueprints.filter((bp) => bp.id === blueprintId);
    if (blueprints.length === 0) throw new Error(`blueprint not found: ${blueprintId}`);
  }
  return buildAcceptanceAudit({ blueprints, changes: state.changes, blueprintId });
}

/**
 * Coverage gate for one change directory. `blueprints` can be preloaded when
 * looping over many candidates (archive sweep); otherwise loaded from root.
 */
export function evaluateChangeAcceptanceGate(root, { changeId, dir, archived = false, blueprints = null } = {}) {
  const bps = blueprints ?? blueprintList(root);
  const proposalPath = path.join(dir, "proposal.md");
  const proposalText = fs.existsSync(proposalPath) ? fs.readFileSync(proposalPath, "utf8") : "";
  const parsed = parseChangeStoryDeclaration(proposalText);
  const decl = readAcceptanceDecl(dir);
  return acceptanceGateForChange({
    changeId,
    archived,
    proposalStories: parsed.stories ?? [],
    storyNone: parsed.storyNone === true,
    acceptanceDecl: decl,
    blueprints: bps,
  });
}

export function loadAcceptanceBlueprints(root) {
  return blueprintList(root);
}