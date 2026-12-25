// ── Goal Loop gap scanner (goal-loop-gaps/1) ─────────────────────────────────
//
// Evidence-backed candidate discovery for a goal-driven self-iteration loop.
// Two repository-native sources, both read-only and deterministic:
//
//   1. openspec/changes/<id>/ (active, not archive) — unchecked tasks or
//      closeout-pending changes become `change:<id>` candidates;
//   2. product-blueprints/*.yaml user stories — a non-verified story with no
//      active carrier change (or an orphan links.changes id) becomes a
//      `story:<blueprint>:<storyId>` candidate.
//
// The scanner never invents evidence: every candidate lists the file path and
// the exact counts/lines it was derived from, and all candidates normalize via
// lib/goal-loop.js `normalizeCandidate` before they can be inserted into a goal.

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { load as loadYaml } from "js-yaml";
import { GoalLoopError, normalizeCandidate, rankCandidates } from "./goal-loop.js";

export const GOAL_GAP_SCAN_SCHEMA = "goal-loop-gaps/1";

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function readText(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function clampCost(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return 1;
  return Math.max(1, Math.min(8, Math.ceil(v)));
}

function shortenLine(line, max = 140) {
  const s = String(line ?? "").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** Candidate ids are capped at 80 chars by goal-loop/1; keep them readable + stable. */
function boundedCandidateId(raw) {
  let id = String(raw ?? "")
    .trim()
    .replace(/[^A-Za-z0-9._:-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!id) id = "gap";
  if (!/^[A-Za-z0-9]/.test(id)) id = `g-${id}`;
  if (id.length <= 80) return id;
  const hash = createHash("sha1").update(id).digest("hex").slice(0, 6);
  return `${id.slice(0, 73)}-${hash}`;
}

function parseUncheckedTasks(tasksText) {
  const lines = String(tasksText ?? "").split(/\r?\n/);
  const unchecked = [];
  let done = 0;
  for (const line of lines) {
    const m = /^\s*[-*]\s*\[\s*\]\s+(.*)$/.exec(line);
    if (m) {
      unchecked.push(shortenLine(m[1]));
      continue;
    }
    if (/^\s*[-*]\s*\[[xX]\]\s+/.test(line)) done += 1;
  }
  return { unchecked, done };
}

function listArchiveChangeIds(repoRoot) {
  const archiveRoot = path.join(repoRoot, "openspec", "changes", "archive");
  const ids = new Set();
  if (!isDir(archiveRoot)) return ids;
  for (const entry of fs.readdirSync(archiveRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const id = entry.name.replace(/^\d{4}-\d{2}-\d{2}-/, "");
    if (id) ids.add(id);
  }
  return ids;
}

function listActiveChanges(repoRoot) {
  const changesRoot = path.join(repoRoot, "openspec", "changes");
  const out = [];
  if (!isDir(changesRoot)) return out;
  for (const entry of fs.readdirSync(changesRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === "archive") continue;
    const dir = path.join(changesRoot, entry.name);
    const tasksMd = readText(path.join(dir, "tasks.md"));
    const tasksYaml = readText(path.join(dir, "tasks.yaml"));
    const proposal = readText(path.join(dir, "proposal.md"));
    if (tasksMd == null && tasksYaml == null && proposal == null) continue;
    const parsed = parseUncheckedTasks(tasksMd ?? "");
    out.push({
      changeId: entry.name,
      dir,
      tasksMd,
      tasksYaml,
      proposal,
      unchecked: parsed.unchecked,
      checked: parsed.done,
    });
  }
  return out.sort((a, b) => a.changeId.localeCompare(b.changeId));
}

function storyLinks(story) {
  const raw = story?.links?.changes;
  if (Array.isArray(raw)) return [...new Set(raw.map((c) => String(c ?? "").trim()).filter(Boolean))];
  return [];
}

function loadBlueprintFiles(repoRoot) {
  const blueprintsRoot = path.join(repoRoot, "product-blueprints");
  if (!isDir(blueprintsRoot)) return [];
  const out = [];
  for (const name of fs.readdirSync(blueprintsRoot).filter((f) => f.endsWith(".yaml")).sort()) {
    const file = path.join(blueprintsRoot, name);
    let doc;
    try {
      doc = loadYaml(fs.readFileSync(file, "utf8"));
    } catch {
      continue;
    }
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) continue;
    if (doc.schema !== "product-blueprint/v1") continue;
    out.push({
      id: name.replace(/\.yaml$/, ""),
      file: `product-blueprints/${name}`,
      title: typeof doc.title === "string" ? doc.title : null,
      domains: Array.isArray(doc.uses?.domains) ? doc.uses.domains.map(String) : [],
      userStories: Array.isArray(doc.user_stories) ? doc.user_stories : [],
    });
  }
  return out;
}

function changeCandidate(change) {
  const uncheckedCount = change.unchecked.length;
  const evidence = [];
  if (change.tasksMd != null) {
    evidence.push(`openspec/changes/${change.changeId}/tasks.md: ${uncheckedCount} 个未勾选任务（${change.checked} 项已勾）`);
    for (const line of change.unchecked.slice(0, 3)) evidence.push(`未完成：${line}`);
    if (uncheckedCount === 0) evidence.push(`openspec/changes/${change.changeId}/ 仍在活跃区，收尾/归档尚未完成`);
  } else {
    evidence.push(`openspec/changes/${change.changeId}/tasks.yaml 存在但 tasks.md 缺失`);
    evidence.push(`openspec/changes/${change.changeId}/tasks.yaml: 缺少可核对的勾选清单`);
  }
  evidence.push(`scope: openspec/changes/${change.changeId}/`);
  return normalizeCandidate({
    id: boundedCandidateId(`change:${change.changeId}`),
    title: `完成 change：${change.changeId}${uncheckedCount ? `（剩 ${uncheckedCount} 项）` : "（收尾归档）"}`,
    evidence,
    value: uncheckedCount > 0 ? 8 : 3,
    riskReduction: uncheckedCount > 0 ? 5 : 2,
    cost: uncheckedCount > 0 ? clampCost(1 + uncheckedCount / 6) : 1,
    changeId: change.changeId,
    scope: [`openspec/changes/${change.changeId}/`],
    metadata: {
      source: "active_change",
      changeId: change.changeId,
      uncheckedTasks: uncheckedCount,
      checkedTasks: change.checked,
    },
  });
}

function storyCandidate({ blueprint, story, reason, activeChangeIds, archivedChangeIds }) {
  const storyId = String(story?.id ?? "").trim();
  const status = typeof story?.status === "string" ? story.status : "draft";
  const linked = storyLinks(story);
  const acceptance = Array.isArray(story?.acceptance) ? story.acceptance.length : 0;
  const evidence = [
    `${blueprint.file}: story ${storyId} status=${status}`,
    `linked changes: ${linked.length ? linked.join(", ") : "(none)"}`,
  ];
  if (reason === "orphan-link") {
    const missing = linked.filter((c) => !activeChangeIds.has(c) && !archivedChangeIds.has(c));
    evidence.push(`links.changes 指向不存在的 change：${missing.join(", ")}`);
  } else {
    evidence.push(`无活跃/已归档载体 change（acceptance ${acceptance} 条）`);
  }
  if (acceptance > 0) evidence.push(`acceptance: ${acceptance} 条 Given/When/Then 场景`);
  const baseValue = status === "ready" ? 4 : status === "blocked" ? 5 : 2;
  const baseRisk = status === "ready" ? 2 : status === "blocked" ? 4 : 1;
  return normalizeCandidate({
    id: boundedCandidateId(`story:${blueprint.id}:${storyId}`),
    title: `补全故事：${shortenLine(story.title || storyId, 80)}`,
    evidence,
    value: baseValue,
    riskReduction: baseRisk,
    cost: clampCost(1 + acceptance / 2),
    ...(linked.length ? { changeId: linked[0] } : {}),
    scope: [blueprint.file],
    metadata: {
      source: "blueprint_story",
      blueprint: blueprint.id,
      storyId,
      status,
      reason,
      linkedChanges: linked,
      acceptanceCount: acceptance,
    },
  });
}

/**
 * Scan a repository for evidence-backed goal gaps.
 *
 * @param {object} opts
 * @param {string} opts.repoRoot repository root (must exist)
 * @param {string|null} [opts.blueprint] blueprint id (filename without .yaml)
 * @param {string|null} [opts.domain] blueprint uses.domains filter
 * @param {string[]} [opts.includeChanges] active change ids to keep (null/undefined = all)
 * @param {boolean} [opts.scanBlueprints=true]
 * @param {boolean} [opts.scanChanges=true]
 * @param {string[]} [opts.excludeIds] candidate ids already present on the goal
 * @param {number} [opts.limit=20] maximum candidates returned (0 = unlimited)
 */
export function scanRepoGaps({
  repoRoot,
  blueprint = null,
  domain = null,
  includeChanges = null,
  scanBlueprints = true,
  scanChanges = true,
  excludeIds = [],
  limit = 20,
} = {}) {
  const root = path.resolve(String(repoRoot ?? "").trim() || ".");
  if (!isDir(root)) {
    throw new GoalLoopError("GOAL_SCAN_REPO_NOT_FOUND", `扫描根目录不存在：${root}`, { repoRoot: root });
  }
  const max = Number.isInteger(Number(limit)) && Number(limit) >= 0 ? Number(limit) : 20;
  if (max > 200) throw new GoalLoopError("GOAL_SCAN_INVALID", "limit 不能超过 200", { limit: max });
  const blueprintFilter = typeof blueprint === "string" && blueprint.trim() ? blueprint.trim().replace(/\.yaml$/, "") : null;
  const domainFilter = typeof domain === "string" && domain.trim() ? domain.trim() : null;
  const changeFilter = Array.isArray(includeChanges) && includeChanges.length
    ? new Set(includeChanges.map((c) => String(c).trim()).filter(Boolean))
    : null;
  const excluded = new Set((Array.isArray(excludeIds) ? excludeIds : []).map(String));

  const activeChanges = listActiveChanges(root);
  const activeIds = new Set(activeChanges.map((c) => c.changeId));
  const archivedIds = listArchiveChangeIds(root);
  const blueprints = scanBlueprints ? loadBlueprintFiles(root) : [];
  const filteredBlueprints = blueprints.filter((bp) => {
    if (blueprintFilter && bp.id !== blueprintFilter) return false;
    if (domainFilter && !bp.domains.includes(domainFilter)) return false;
    return true;
  });

  const candidates = [];
  let changeGaps = 0;
  let storyGaps = 0;

  if (scanChanges) {
    for (const change of activeChanges) {
      if (changeFilter && !changeFilter.has(change.changeId)) continue;
      candidates.push(changeCandidate(change));
      changeGaps += 1;
    }
  }

  if (scanBlueprints) {
    for (const bp of filteredBlueprints) {
      for (const story of bp.userStories) {
        const storyId = typeof story?.id === "string" ? story.id.trim() : "";
        if (!storyId) continue;
        const status = typeof story?.status === "string" ? story.status : "draft";
        if (status === "verified") continue;
        const linked = storyLinks(story);
        const hasActiveCarrier = linked.some((c) => activeIds.has(c));
        if (hasActiveCarrier) continue; // the active change candidate already covers this work
        const hasUnknownLink = linked.some((c) => !activeIds.has(c) && !archivedIds.has(c));
        let reason = null;
        if (hasUnknownLink) reason = "orphan-link";
        else if (!linked.length) reason = "no-carrier";
        // linked changes all archived: landed, not a gap.
        if (!reason) continue;
        candidates.push(storyCandidate({ blueprint: bp, story: { ...story, status }, reason, activeChangeIds: activeIds, archivedChangeIds: archivedIds }));
        storyGaps += 1;
      }
    }
  }

  const ranked = rankCandidates(candidates).map((r) => r.candidate);
  const fresh = ranked.filter((c) => !excluded.has(c.id));
  const skippedExisting = ranked.length - fresh.length;
  const limited = max === 0 ? fresh : fresh.slice(0, max);
  return {
    schema: GOAL_GAP_SCAN_SCHEMA,
    repoRoot: root,
    filters: {
      blueprint: blueprintFilter,
      domain: domainFilter,
      changes: changeFilter ? [...changeFilter] : null,
      scanBlueprints,
      scanChanges,
      limit: max,
    },
    candidates: limited,
    stats: {
      blueprintsScanned: filteredBlueprints.length,
      activeChangesScanned: activeChanges.length,
      changeGaps,
      storyGaps,
      total: ranked.length,
      skippedExisting,
      returned: limited.length,
    },
  };
}

export default { GOAL_GAP_SCAN_SCHEMA, scanRepoGaps };