// Disk/YAML edge for Spec-Driven Harness contracts + capability preflight.
// Pure rules live in ../../lib/harness-contract.js.

import fs from "node:fs";
import path from "node:path";
import { load as loadYaml } from "js-yaml";
import { loadBlueprints, loadChanges } from "../check-product-blueprint.mjs";
import { parseChangeStoryDeclaration } from "../../lib/blueprint-rules.js";
import {
  HARNESS_CONTRACT_FILE,
  validateChangeContractFile,
  evaluateHarnessContract,
  buildContractAudit,
} from "../../lib/harness-contract.js";

function blueprintList(root) {
  return loadBlueprints(root).map((bp) => {
    const m = String(bp.rel ?? "").match(/([^/]+)\.(?:ya?ml)$/);
    return { id: m ? m[1] : bp.rel, file: bp.rel, doc: bp.doc, parseError: bp.parseError ?? null };
  });
}

/** Read one change's harness-contract.yaml. Missing is ok (null contract). */
export function readChangeHarnessContract(changeDir) {
  const file = path.join(changeDir, HARNESS_CONTRACT_FILE);
  if (!fs.existsSync(file)) return { present: false, ok: true, contract: null, errors: [] };
  let raw;
  try {
    raw = loadYaml(fs.readFileSync(file, "utf8"));
  } catch (err) {
    return {
      present: true,
      ok: false,
      contract: null,
      errors: [{ code: "HARNESS_CONTRACT_YAML_INVALID", path: HARNESS_CONTRACT_FILE, message: `YAML 解析失败：${err?.message ?? err}` }],
    };
  }
  const validated = validateChangeContractFile(raw);
  return { present: true, ok: validated.ok, contract: validated.contract ?? null, errors: validated.errors ?? [] };
}

function normalizeChanges(root) {
  return loadChanges(root).map((row) => {
    const parsed = parseChangeStoryDeclaration(row.proposalText || "");
    const read = readChangeHarnessContract(row.dir);
    return {
      changeId: row.changeId,
      archived: row.archived === true,
      created: row.created ?? null,
      dir: row.dir,
      proposalStories: parsed.stories ?? [],
      storyNone: parsed.storyNone === true,
      contract: read.contract,
      contractPresent: read.present,
      contractOk: read.ok,
      contractErrors: read.errors,
    };
  });
}

export function loadContractRepoState(root) {
  return { blueprints: blueprintList(root), changes: normalizeChanges(root) };
}

export function auditContractRepo(root, { blueprintId = null, capabilities = null } = {}) {
  const state = loadContractRepoState(root);
  let blueprints = state.blueprints;
  let changes = state.changes;
  if (blueprintId) {
    blueprints = state.blueprints.filter((bp) => bp.id === blueprintId);
    if (blueprints.length === 0) throw new Error(`blueprint not found: ${blueprintId}`);
    const storyIds = new Set();
    for (const bp of blueprints) for (const s of bp.doc?.user_stories ?? []) if (s?.id) storyIds.add(s.id);
    changes = state.changes.filter((ch) => ch.storyNone || (ch.proposalStories ?? []).some((id) => storyIds.has(id)));
  }
  // Invalid contract files are reported as open failures; missing contracts are
  // handled by evaluateHarnessContract (only required when a story declares one).
  for (const ch of changes) {
    if (!ch.contractOk && ch.contractErrors?.length) {
      ch.contract = null;
    }
  }
  const audit = buildContractAudit({ blueprints, changes, capabilities });
  // Fold contract YAML validation errors into openFailures as well.
  for (const ch of changes) {
    if (ch.archived || ch.contractOk || !ch.contractErrors?.length) continue;
    const existing = audit.openFailures.find((f) => f.changeId === ch.changeId);
    if (existing) existing.errors.push(...ch.contractErrors);
    else audit.openFailures.push({ changeId: ch.changeId, errors: [...ch.contractErrors] });
    audit.summary.openGateFailures = audit.openFailures.length;
  }
  return audit;
}

export function loadContractBlueprints(root) {
  return blueprintList(root);
}

export function evaluateChangeHarnessContractGate(
  root,
  { changeId = "", dir = "", archived = false, storyNone = false, proposalStories = null, blueprints = null, capabilities = null } = {},
) {
  const bps = blueprints ?? blueprintList(root);
  let stories = proposalStories;
  if (!Array.isArray(stories)) {
    const proposalPath = dir ? path.join(dir, "proposal.md") : null;
    const proposalText = proposalPath && fs.existsSync(proposalPath) ? fs.readFileSync(proposalPath, "utf8") : "";
    const parsed = parseChangeStoryDeclaration(proposalText);
    stories = parsed.stories ?? [];
    if (storyNone === false && parsed.storyNone === true) storyNone = true;
  }
  const read = dir ? readChangeHarnessContract(dir) : { present: false, ok: true, contract: null, errors: [] };
  const result = evaluateHarnessContract({
    changeId,
    archived,
    proposalStories: stories,
    storyNone,
    changeContract: read.contract,
    blueprints: bps,
    capabilities,
  });
  if (read.errors?.length) {
    result.errors.push(...read.errors.map((e) => ({ ...e, changeId })));
    result.ok = false;
  }
  return result;
}