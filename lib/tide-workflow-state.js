// Runtime-owned workflow states and evidence transitions.
//
// The LLM may decide *how* to solve a stage, but it may not declare a stage or
// packet complete. Completion is advanced by runtime-observable evidence:
// commits/diffs, document validation, gate results, CI receipts, release
// approvals and landing records.

import fs from "node:fs";
import path from "node:path";

export const STAGE_STATE_SCHEMA = "tide-stage-state/1";
export const PACKET_WORKFLOW_SCHEMA = "tide-packet-workflow/1";

export const PACKET_STATES = Object.freeze([
  "queued",
  "running",
  "interrupted",
  "verify_failed",
  "blocked",
  "failed",
  "no_changes",
  "awaiting_integration",
  "merge_conflict",
  "integrated",
  "ci_failed",
  "ci_passed",
  "awaiting_release",
  "landed",
  "canceled",
]);

export const TERMINAL_PACKET_STATES = new Set(["landed", "canceled"]);

const PACKET_TRANSITIONS = Object.freeze({
  queued: new Set(["running", "blocked", "canceled", "no_changes"]),
  running: new Set(["running", "queued", "interrupted", "verify_failed", "blocked", "failed", "no_changes", "awaiting_integration", "canceled"]),
  interrupted: new Set(["running", "queued", "canceled"]),
  verify_failed: new Set(["running", "queued", "verify_failed", "awaiting_integration", "merge_conflict", "integrated", "blocked", "failed", "canceled"]),
  blocked: new Set(["running", "queued", "awaiting_integration", "canceled"]),
  failed: new Set(["running", "queued", "failed", "canceled"]),
  no_changes: new Set(["running", "queued", "no_changes", "canceled"]),
  awaiting_integration: new Set(["integrated", "merge_conflict", "verify_failed", "awaiting_integration", "running", "canceled"]),
  merge_conflict: new Set(["queued", "running", "merge_conflict", "awaiting_integration", "integrated", "verify_failed", "canceled"]),
  integrated: new Set(["integrated", "ci_failed", "ci_passed", "awaiting_release", "landed", "canceled"]),
  ci_failed: new Set(["running", "queued", "ci_failed", "integrated", "ci_passed", "canceled"]),
  ci_passed: new Set(["ci_passed", "awaiting_release", "ci_failed", "landed", "canceled"]),
  awaiting_release: new Set(["awaiting_release", "ci_passed", "ci_failed", "landed", "canceled"]),
  landed: new Set(),
  canceled: new Set(),
});

const STAGE_TRANSITIONS = Object.freeze({
  pending: new Set(["running", "passed", "failed", "blocked", "skipped", "pending"]),
  running: new Set(["running", "passed", "failed", "blocked", "pending"]),
  passed: new Set(["passed"]),
  failed: new Set(["running", "failed", "passed", "blocked", "pending"]),
  blocked: new Set(["running", "blocked", "passed", "pending"]),
  skipped: new Set(["skipped"]),
});

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

export function workflowStateMachine() {
  const packet = {};
  for (const state of PACKET_STATES) packet[state] = [...PACKET_TRANSITIONS[state]];
  const stage = {};
  for (const state of Object.keys(STAGE_TRANSITIONS)) stage[state] = [...STAGE_TRANSITIONS[state]];
  return { packet: { states: [...PACKET_STATES], transitions: packet }, stage: { states: Object.keys(STAGE_TRANSITIONS), transitions: stage } };
}

export function packetWorkflowState(packet = {}) {
  const state = text(packet.workflowState);
  if (PACKET_STATES.includes(state)) return state;
  const legacy = text(packet.status);
  if (legacy === "landed" || packet.landedAt) return "landed";
  if (PACKET_STATES.includes(legacy)) return legacy;
  return "queued";
}

function evidenceSummary(evidence) {
  if (!evidence || typeof evidence !== "object") return null;
  const out = {};
  for (const key of ["commitSha", "branch", "changedFiles", "gateIds", "documentIds", "ciRunId", "ciSha", "releaseId", "landedSha", "reason", "stage", "stageIndex", "reusedStages", "scope", "retryKind", "previousStatus", "fromStatus", "reset", "preflight", "markerAdvisory"]) {
    if (evidence[key] !== undefined && evidence[key] !== null) out[key] = evidence[key];
  }
  return Object.keys(out).length ? out : { ...evidence };
}

export function transitionPacketWorkflow(packet, to, { actor = "runtime", reason = "", evidence = null, force = false } = {}) {
  if (!packet || typeof packet !== "object") throw new Error("packet is required");
  const target = text(to);
  if (!PACKET_STATES.includes(target)) {
    throw Object.assign(new Error(`unknown packet workflow state: ${to}`), { code: "WORKFLOW_INVALID_STATE" });
  }
  const from = packetWorkflowState(packet);
  if (from === target) {
    packet.workflowState = target;
    // Older runners could write `status` and `workflowState` separately (e.g.
    // resetStaleRunningPackets marked `status=interrupted` while leaving
    // `workflowState=running`), so a same-state call must still re-sync the
    // legacy `status` field instead of silently no-oping.
    syncLegacyStatus(packet, target);
    return { from, to: target, changed: false };
  }
  const allowed = PACKET_TRANSITIONS[from];
  if (!allowed || !allowed.has(target)) {
    if (!force) {
      throw Object.assign(new Error(`illegal packet workflow transition: ${from} -> ${target}`), {
        code: "WORKFLOW_INVALID_TRANSITION",
        details: { packetId: packet.id ?? null, from, to: target, reason },
      });
    }
    // Legacy record normalization can still be recorded explicitly, never silently.
    reason = `${reason || "legacy normalization"} (forced)`.trim();
  }
  const at = Date.now();
  const entry = {
    at,
    atIso: new Date(at).toISOString(),
    from,
    to: target,
    actor: text(actor) || "runtime",
    reason: text(reason).slice(0, 700),
    evidence: evidenceSummary(evidence),
    forced: Boolean(force && allowed && !allowed.has(target)),
  };
  packet.workflowState = target;
  packet.stateLog = [...(Array.isArray(packet.stateLog) ? packet.stateLog : []), entry].slice(-200);
  syncLegacyStatus(packet, target);
  return { from, to: target, changed: true, entry };
}

// Keep legacy `status` in sync where the two vocabularies overlap. CI and
// release states stay layered on top of `integrated` so existing readers keep
// working until they migrate to workflowState.
function syncLegacyStatus(packet, target) {
  if (["queued", "running", "interrupted", "verify_failed", "blocked", "failed", "no_changes", "awaiting_integration", "merge_conflict", "integrated", "canceled"].includes(target) && target !== "integrated") {
    if (packet.status !== "integrated" || target === "canceled") packet.status = target;
  } else if (target === "landed" && packet.status === "integrated") {
    packet.status = "integrated";
  } else if (target === "integrated" && !["ci_failed", "ci_passed", "awaiting_release", "landed"].includes(packet.status)) {
    packet.status = "integrated";
  }
}

export function stageWorkflowState(stage = {}) {
  const status = text(stage.status);
  if (["pending", "running", "passed", "failed", "blocked", "skipped"].includes(status)) return status;
  if (stage.marker === "DONE") return "passed";
  if (stage.marker === "BLOCKED") return "blocked";
  return "pending";
}

export function transitionStageWorkflow(packet, stageIndex, to, { actor = "runtime", reason = "", evidence = null } = {}) {
  const target = text(to);
  if (!["pending", "running", "passed", "failed", "blocked", "skipped"].includes(target)) {
    throw Object.assign(new Error(`unknown stage workflow state: ${to}`), { code: "WORKFLOW_INVALID_STATE" });
  }
  const results = Array.isArray(packet.stageResults) ? packet.stageResults.slice() : [];
  const current = results[stageIndex] ?? {};
  const from = stageWorkflowState(current);
  if (from !== target) {
    const allowed = STAGE_TRANSITIONS[from];
    if (!allowed || !allowed.has(target)) {
      throw Object.assign(new Error(`illegal stage workflow transition at ${stageIndex}: ${from} -> ${target}`), {
        code: "WORKFLOW_INVALID_TRANSITION",
        details: { packetId: packet.id ?? null, stageIndex, from, to: target, reason },
      });
    }
  }
  const at = Date.now();
  const entry = {
    at,
    atIso: new Date(at).toISOString(),
    stageIndex,
    stage: current.stage ?? null,
    from,
    to: target,
    actor: text(actor) || "runtime",
    reason: text(reason).slice(0, 700),
    evidence: evidenceSummary(evidence),
  };
  results[stageIndex] = { ...current, status: target };
  packet.stageResults = results;
  packet.stageStateLog = [...(Array.isArray(packet.stageStateLog) ? packet.stageStateLog : []), entry].slice(-400);
  return { from, to: target, changed: from !== target, entry };
}

/**
 * Runtime evidence contract for a completed stage. A DONE marker is never
 * sufficient on its own; missing evidence keeps the stage incomplete.
 */
export function stageCompletionEvidence(packet = {}, { stage = null, commit = null, stageEval = null } = {}) {
  const evidence = {
    commitSha: commit?.commitSha ?? packet.commitSha ?? null,
    changedFiles: Array.isArray(commit?.changedFiles) ? commit.changedFiles.length : (packet.changedFiles?.length ?? 0),
    gateIds: Array.isArray(stageEval?.gateResults) ? stageEval.gateResults.filter((g) => g.status === "passed").map((g) => g.id) : [],
    documentIds: Array.isArray(stageEval?.documentResults) ? stageEval.documentResults.filter((d) => d.status === "present").map((d) => d.id) : [],
  };
  const issues = [];
  if (commit && commit.ok === false) issues.push("commit failed");
  const didCommit = commit?.changed === true;
  const didDocs = Array.isArray(stageEval?.documentResults) && stageEval.documentResults.some((d) => d.required && d.stage === stage && d.status === "present");
  const didGate = Array.isArray(stageEval?.gateResults) && stageEval.gateResults.some((g) => g.stage === stage && g.status === "passed");
  if (stage && !didCommit && !didDocs && !didGate) {
    issues.push(`stage ${stage} produced no commit, required document, or passed gate evidence`);
  }
  if (stageEval && stageEval.ok === false) issues.push("stage gates blocked");
  return { ok: issues.length === 0, evidence, issues };
}

/**
 * Evidence check for packet completion. Accepts the legacy marker only as an
 * advisory field; all required structural evidence must exist.
 */
export function packetCompletionEvidence(packet = {}, { method = null, gateEval = null, commit = null, stage = null } = {}) {
  const issues = [];
  const stages = Array.isArray(method?.stages) ? method.stages : [];
  const serial = method?.stageExecution === "serial" && stages.length > 0;
  if (serial) {
    const currentIdx = stage ? stages.findIndex((s) => (typeof s === "string" ? s : s.id) === stage) : -1;
    const limit = currentIdx >= 0 ? currentIdx : stages.length;
    for (let i = 0; i < limit; i += 1) {
      const st = Array.isArray(packet.stageResults) ? packet.stageResults[i] : null;
      if (!st || st.status !== "passed") issues.push(`stage ${typeof stages[i] === "string" ? stages[i] : stages[i].id} not passed`);
    }
  }
  if (commit && commit.ok === false) issues.push("commit failed");
  const hasChanges = Boolean(commit?.changed ?? (packet.changedFiles?.length || packet.commitSha));
  if (!hasChanges) issues.push("no committed changes");
  if (packet.resultMarker === "BLOCKED") issues.push("packet reported BLOCKED");
  if (gateEval && gateEval.ok === false) {
    for (const g of gateEval.blocking ?? []) issues.push(`gate ${g.id} blocking`);
  }
  const evidence = {
    commitSha: commit?.commitSha ?? packet.commitSha ?? null,
    branch: packet.branch ?? null,
    changedFiles: commit?.changedFiles?.length ?? packet.changedFiles?.length ?? 0,
    stageCount: serial ? stages.length : null,
    ...(stage ? { stage } : {}),
    gateIds: Array.isArray(gateEval?.gateResults) ? gateEval.gateResults.filter((g) => g.status === "passed").map((g) => g.id) : [],
    documentIds: Array.isArray(gateEval?.documentResults) ? gateEval.documentResults.filter((d) => d.status === "present").map((d) => d.id) : [],
  };
  return { ok: issues.length === 0, issues, evidence };
}

function fillPath(template, { sprintId = "", packetId = "", blueprint = "" } = {}) {
  return String(template ?? "")
    .replace(/\{sprintId\}/g, sprintId || "-")
    .replace(/\{packetId\}/g, packetId || "-")
    .replace(/\{blueprint\}/g, blueprint || "-");
}

/**
 * Preflight document/evidence check. Runs before implementation and fails
 * closed when declared source documents are missing or the packet lacks story
 * alignment/acceptance evidence.
 */
export function evaluatePreflight({ sprint = {}, packet = {}, worktree = null, governance = null } = {}) {
  const policy = governance?.preflight ?? {};
  if (policy.enabled === false) return { ok: true, issues: [], checked: [] };
  const issues = [];
  const checked = [];
  const root = path.resolve(worktree || sprint.repoRoot || process.cwd());
  const blueprint = text(packet.blueprint);
  const story = text(packet.storyId) || text(packet.story) || text(packet.storyRef);
  const changeId = text(packet.changeId);
  const isChangePacket = Boolean(changeId) || packet.source === "active_change" || String(packet.candidateId ?? "").startsWith("change:");
  const isBlueprintPacket = Boolean(blueprint && story);
  // Domain-pattern rollout packets come from `domain-pattern-rollout audit`
  // gaps in an adopted project repo: their source document is the project's
  // domain-pattern.yaml pin (not a product blueprint story).
  const isDomainPatternPacket = packet.source === "domain_pattern" || String(packet.candidateId ?? "").startsWith("domain-pattern:");
  // Changes and blueprint stories have different source documents. Preflight is
  // fail-closed for whichever source the packet declares, without demanding a
  // blueprint story reference from a legitimate active-change packet.
  if (isChangePacket) {
    checked.push("change-source-documents");
    const relBases = [`openspec/changes/${changeId}`, `changes/${changeId}`, `openspec/active/${changeId}`].filter((p) => !p.includes(".."));
    const names = ["tasks.md", "tasks.yaml", "acceptance.yaml", "proposal.md", "change.yaml", "change.md"];
    let found = false;
    for (const relBase of relBases) {
      for (const name of names) {
        const abs = path.resolve(root, relBase, name);
        if (!abs.startsWith(root + path.sep)) continue;
        try {
          const st = fs.statSync(abs);
          if (st.isFile() && st.size > 0) { found = true; break; }
        } catch { /* keep looking */ }
      }
      if (found) break;
    }
    if (!found && changeId) {
      // A packet whose remaining work is to archive the change moves
      // openspec/changes/<id> to openspec/changes/archive/<date>-<id>. The
      // archived copy is still the change's source document set, so a resumed
      // turn that just finished archiving must not be blocked by preflight.
      for (const archiveRoot of ["openspec/changes/archive", "changes/archive"]) {
        let entries = [];
        try { entries = fs.readdirSync(path.resolve(root, archiveRoot), { withFileTypes: true }); } catch { continue; }
        for (const entry of entries) {
          if (!entry.isDirectory()) continue;
          const entryName = String(entry.name ?? "");
          if (entryName !== changeId && !entryName.endsWith(`-${changeId}`)) continue;
          for (const name of names) {
            const abs = path.resolve(root, archiveRoot, entryName, name);
            if (!abs.startsWith(root + path.sep)) continue;
            try {
              const st = fs.statSync(abs);
              if (st.isFile() && st.size > 0) { found = true; break; }
            } catch { /* keep looking */ }
          }
          if (found) break;
        }
        if (found) break;
      }
    }
    if (!found) issues.push(`active change source documents missing for change ${changeId || "(unknown)"} (tasks.md/tasks.yaml/acceptance.yaml)`);
  } else if (isBlueprintPacket) {
    checked.push("blueprint-source-document");
    const blueprintRel = blueprint.endsWith(".yaml") || blueprint.endsWith(".yml")
      ? blueprint
      : `product-blueprints/${blueprint}.yaml`;
    const abs = path.resolve(root, blueprintRel);
    if (!abs.startsWith(root + path.sep)) issues.push(`blueprint document escapes root: ${blueprintRel}`);
    else {
      try {
        const st = fs.statSync(abs);
        if (!st.isFile() || st.size <= 0) issues.push(`blueprint source document missing or empty: ${blueprintRel}`);
      } catch {
        issues.push(`blueprint source document missing: ${blueprintRel}`);
      }
    }
  } else if (isDomainPatternPacket) {
    checked.push("domain-pattern-source");
    const manifest = path.resolve(root, "domain-pattern.yaml");
    if (!manifest.startsWith(root + path.sep)) issues.push("domain-pattern manifest escapes root: domain-pattern.yaml");
    else {
      try {
        const st = fs.statSync(manifest);
        if (!st.isFile() || st.size <= 0) issues.push("domain-pattern source manifest missing or empty: domain-pattern.yaml");
      } catch {
        issues.push("domain-pattern source manifest missing: domain-pattern.yaml");
      }
    }
  }
  if (policy.requireBlueprintStory) {
    checked.push("blueprint-story");
    if (!isChangePacket && !isBlueprintPacket && !isDomainPatternPacket) issues.push("packet is missing blueprint/story reference required by preflight");
  }
  if (policy.requireAcceptance && !isChangePacket) {
    checked.push("acceptance");
    const acceptance = Array.isArray(packet.acceptance) ? packet.acceptance.filter(Boolean) : [];
    if (!acceptance.length) issues.push("packet has no acceptance criteria required by preflight");
  }
  const requiredDocs = Array.isArray(policy.requiredDocuments) ? policy.requiredDocuments : [];
  if (requiredDocs.length) checked.push("required-documents");
  for (const rawDoc of requiredDocs) {
    const rel = fillPath(rawDoc, { sprintId: sprint.sprintId, packetId: packet.id, blueprint: packet.blueprint });
    if (rel.includes("-") && rawDoc.includes("{blueprint}") && !packet.blueprint) {
      issues.push(`preflight document requires blueprint but packet has none: ${rawDoc}`);
      continue;
    }
    const abs = path.resolve(root, rel);
    if (!abs.startsWith(root + path.sep) && abs !== root) {
      issues.push(`preflight document escapes root: ${rel}`);
      continue;
    }
    try {
      const stat = fs.statSync(abs);
      if (!stat.isFile() || stat.size <= 0) issues.push(`preflight document missing or empty: ${rel}`);
    } catch {
      issues.push(`preflight document missing: ${rel}`);
    }
  }
  return { ok: issues.length === 0, issues, checked };
}

export default {
  STAGE_STATE_SCHEMA,
  PACKET_WORKFLOW_SCHEMA,
  PACKET_STATES,
  workflowStateMachine,
  TERMINAL_PACKET_STATES,
  packetWorkflowState,
  transitionPacketWorkflow,
  stageWorkflowState,
  transitionStageWorkflow,
  stageCompletionEvidence,
  packetCompletionEvidence,
  evaluatePreflight,
};