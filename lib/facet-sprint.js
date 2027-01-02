// facet sprint (facet-sprint/1): live-gap work packets for parallel ACP sessions.
//
// A sprint is not another historical change ledger: it is a planning record built
// from the live gap scanner (blueprint stories + active openspec changes), split
// into independent packets. `facet sprint run` gives each packet its own git
// worktree and persistent ACP session; `facet sprint integrate` merges verified
// branches through one serial integration worktree.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { load as loadYaml } from "js-yaml";
import { quotaContinueConfig, QUOTA_CONTINUE_PROMPT, quotaNoticeOf, quotaNoticeInText } from "../scripts/lib/quota-continue.mjs";
import { methodPromptLines } from "./development-methods.js";
import { effectiveDocuments, packetDocumentContext } from "./development-stage-overrides.js";
import { resolveDocumentPlan, initialGateResults, applyGateDecision } from "./development-gates.js";
import { bindingPromptLines, resolveAbilityBinding, resolveMemoryBinding } from "./development-bindings.js";
import { normalizeConditions } from "./development-conditions.js";
import { DEFAULT_TIDE_CONCURRENCY, resolveSprintCapacityLimit } from "./tide-concurrency.js";
import { deriveSprintEvents } from "./tide-run-events.js";
import { emitTideEvent } from "./tide-telemetry.js";

export const SPRINT_SCHEMA = "facet-sprint/1";

export function sprintStoreDir(env = process.env) {
  const raw = typeof env.FACET_SPRINT_DIR === "string" ? env.FACET_SPRINT_DIR.trim() : "";
  return raw ? path.resolve(raw) : path.join(os.homedir(), ".facet", "sprint");
}

export function sprintRecordPath(sprintId, { dir = null, env = process.env } = {}) {
  const id = String(sprintId ?? "").trim();
  if (!id || /[\\/]/.test(id) || id === "." || id === "..") {
    throw Object.assign(new Error("invalid sprint id: " + sprintId), { code: "SPRINT_ID_INVALID" });
  }
  return path.join(dir ? path.resolve(dir) : sprintStoreDir(env), id + ".json");
}

export function makeSprintId(now = Date.now()) {
  const d = new Date(now);
  const pad = (n) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  return `sprint-${stamp}`;
}

const SPRINT_NAME_MAX_CHARS = 80;

export function normalizeSprintName(raw) {
  const text = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
  if (!text) return "";
  return text.length > SPRINT_NAME_MAX_CHARS ? `${text.slice(0, SPRINT_NAME_MAX_CHARS - 1)}…` : text;
}

function shortSprintLabel(text, max = 28) {
  const value = String(text ?? "").trim();
  if (!value) return "";
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function sprintFallbackTime(createdAt) {
  const ms = Number(createdAt);
  const date = new Date(Number.isFinite(ms) && ms > 0 ? ms : Date.now());
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// Machine identity stays sprintId. This is the human-facing label shown on the
// board/API: an explicit record.name wins, otherwise derive a stable summary
// from the live story groups (with a timestamp fallback for empty/legacy batches).
export function resolveSprintName(record = {}) {
  const explicit = normalizeSprintName(record?.name);
  if (explicit) return { name: explicit, source: "explicit" };
  const groups = Array.isArray(record?.storyGroups) ? record.storyGroups : [];
  const titles = [];
  const seen = new Set();
  for (const group of groups) {
    const raw = typeof group?.title === "string" && group.title.trim()
      ? group.title.trim()
      : (typeof group?.key === "string" ? group.key.trim() : "");
    if (!raw || seen.has(raw)) continue;
    seen.add(raw);
    titles.push(shortSprintLabel(raw));
  }
  if (titles.length) {
    const label = titles.length <= 3
      ? titles.join("、")
      : `${titles[0]}、${titles[1]} 等 ${groups.length} 个分组`;
    return { name: normalizeSprintName(label), source: "auto" };
  }
  const modeName = normalizeSprintName(record?.modePlugin?.name || record?.modeSnapshot?.name || (record?.mode ? String(record.mode) : "Sprint")) || "Sprint";
  return { name: normalizeSprintName(`${modeName} · ${sprintFallbackTime(record?.createdAt)}`), source: "auto" };
}

export function saveSprintRecord(record, { dir = null, env = process.env } = {}) {
  const file = sprintRecordPath(record.sprintId, { dir, env });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let previous = null;
  try {
    const existing = JSON.parse(fs.readFileSync(file, "utf8"));
    if (existing && existing.schema === SPRINT_SCHEMA) previous = existing;
  } catch { /* first write */ }
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(record, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, file);
  // Project the transition into the append-only event ledger. Telemetry is
  // best-effort and must never break the persistence path.
  if (env?.TIDE_TELEMETRY_DISABLE !== "1") {
    for (const event of deriveSprintEvents(previous, record)) emitTideEvent(event, { env });
  }
  return file;
}

export function readSprintRecord(sprintId, { dir = null, env = process.env } = {}) {
  try {
    const file = sprintRecordPath(sprintId, { dir, env });
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed && parsed.schema === SPRINT_SCHEMA ? parsed : null;
  } catch {
    return null;
  }
}

export function readSprintFile(file) {
  const parsed = JSON.parse(fs.readFileSync(path.resolve(file), "utf8"));
  if (!parsed || parsed.schema !== SPRINT_SCHEMA) {
    throw Object.assign(new Error("not a facet-sprint/1 record: " + file), { code: "SPRINT_FILE_INVALID" });
  }
  return parsed;
}

export function listSprintRecords({ dir = null, env = process.env } = {}) {
  const root = dir ? path.resolve(dir) : sprintStoreDir(env);
  let names = [];
  try { names = fs.readdirSync(root).filter((f) => f.endsWith(".json")); } catch { return []; }
  const out = [];
  for (const name of names.sort().reverse()) {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(root, name), "utf8"));
      if (parsed?.schema === SPRINT_SCHEMA) out.push(parsed);
    } catch { /* ignore corrupt/partial files */ }
  }
  return out;
}

export function loadBlueprintIndex(repoRoot) {
  const root = path.join(path.resolve(repoRoot), "product-blueprints");
  const index = new Map();
  let files = [];
  try { files = fs.readdirSync(root).filter((f) => f.endsWith(".yaml")).sort(); } catch { return index; }
  for (const name of files) {
    const bpId = name.replace(/\.yaml$/, "");
    let doc;
    try { doc = loadYaml(fs.readFileSync(path.join(root, name), "utf8")); } catch { continue; }
    if (!doc || typeof doc !== "object" || doc.schema !== "product-blueprint/v1") continue;
    const stories = new Map();
    for (const story of Array.isArray(doc.user_stories) ? doc.user_stories : []) {
      if (story && typeof story.id === "string") stories.set(story.id, story);
    }
    index.set(bpId, { id: bpId, title: typeof doc.title === "string" ? doc.title : null, file: `product-blueprints/${name}`, stories });
  }
  return index;
}

export function storyForCandidate(candidate, blueprintIndex) {
  const bpId = candidate?.metadata?.blueprint;
  const storyId = candidate?.metadata?.storyId;
  if (!bpId || !storyId) return null;
  return blueprintIndex?.get(bpId)?.stories?.get(storyId) ?? null;
}

export function candidateGroupKey(candidate, groupBy = "blueprint") {
  const meta = candidate?.metadata ?? {};
  if (groupBy === "source") return String(meta.source ?? candidate?.id ?? "other");
  if (groupBy === "change") return String(meta.changeId ?? meta.blueprint ?? candidate?.id ?? "other");
  if (groupBy === "story") return String(meta.storyId ?? meta.blueprint ?? candidate?.id ?? "other");
  if (groupBy === "domain") return String(meta.domain ?? meta.blueprint ?? meta.changeId ?? candidate?.id ?? "other");
  return String(meta.blueprint ?? meta.changeId ?? candidate?.id ?? "other");
}

export function selectSprintCandidates(candidates = [], limit = 18, { selection = "round-robin", groupBy = "blueprint" } = {}) {
  const max = Math.max(0, Number(limit) || 0);
  const list = Array.isArray(candidates) ? candidates : [];
  if (selection === "priority") return list.slice(0, max);
  const groups = new Map();
  for (const candidate of list) {
    const key = candidateGroupKey(candidate, groupBy);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(candidate);
  }
  const keys = [...groups.keys()];
  const queues = keys.map((k) => groups.get(k).slice());
  const out = [];
  let progress = true;
  while (out.length < max && progress) {
    progress = false;
    for (let i = 0; i < queues.length && out.length < max; i += 1) {
      if (queues[i].length) {
        out.push(queues[i].shift());
        progress = true;
      }
    }
  }
  return out;
}

export function summarizeStoryGroups(packets = []) {
  const groups = new Map();
  for (const packet of Array.isArray(packets) ? packets : []) {
    const key = String(packet?.group ?? packet?.blueprint ?? packet?.changeId ?? "other");
    if (!groups.has(key)) {
      groups.set(key, { key, title: packet?.blueprint || packet?.changeId || key, count: 0, storyIds: [], changeIds: [], packetIds: [] });
    }
    const group = groups.get(key);
    group.count += 1;
    if (packet?.storyId && !group.storyIds.includes(packet.storyId)) group.storyIds.push(packet.storyId);
    if (packet?.changeId && !group.changeIds.includes(packet.changeId)) group.changeIds.push(packet.changeId);
    if (packet?.id) group.packetIds.push(packet.id);
  }
  return [...groups.values()];
}

function objectiveOf(candidate, story) {
  if (story) {
    const parts = [];
    if (story.as_a) parts.push(`作为 ${story.as_a}`);
    if (story.i_want) parts.push(`我希望 ${story.i_want}`);
    if (story.so_that) parts.push(`以便 ${story.so_that}`);
    if (parts.length) return parts.join("，") + "。";
  }
  return candidate?.title ?? candidate?.id ?? "";
}

function acceptanceOf(story) {
  const raw = Array.isArray(story?.acceptance) ? story.acceptance : [];
  return raw.map((item, i) => {
    if (typeof item === "string") return { id: `A${i + 1}`, text: item };
    return {
      id: String(item?.id ?? `A${i + 1}`),
      given: item?.given ?? null,
      when: item?.when ?? null,
      expect: item?.then ?? null,
      ...(item?.text ? { text: item.text } : {}),
    };
  });
}

function candidateAcceptanceOf(candidate, story) {
  const raw = Array.isArray(candidate?.acceptance) ? candidate.acceptance : [];
  if (raw.length) {
    return raw.map((item, i) => (typeof item === "string" ? { id: `A${i + 1}`, text: item } : { id: String(item?.id ?? `A${i + 1}`), text: String(item?.text ?? "") }));
  }
  return acceptanceOf(story);
}

function packetIdFor(index) {
  return `pkt-${String(index + 1).padStart(3, "0")}`;
}

export function buildSprintPlan({
  repoRoot,
  candidates = [],
  blueprintIndex = new Map(),
  limit = 18,
  capacity = DEFAULT_TIDE_CONCURRENCY,
  env = process.env,
  sprintId = makeSprintId(),
  baseSha = null,
  now = Date.now(),
  scanStats = null,
  filters = null,
  worktreeRoot = null,
  modeSnapshot = null,
  name = null,
  priorByCandidate = null,
}) {
  const root = path.resolve(repoRoot);
  const explicitName = normalizeSprintName(name);
  const planning = modeSnapshot?.planning ?? {};
  const selection = planning.selection ?? "round-robin";
  const groupBy = planning.groupBy ?? "blueprint";
  const selected = selectSprintCandidates(candidates, limit, { selection, groupBy });
  const materialRefs = Array.isArray(modeSnapshot?.materials)
    ? modeSnapshot.materials.map((m) => ({ id: m.id, title: m.title, file: m.file ?? null, sha256: m.sha256 ?? null, ...(Array.isArray(m.stages) && m.stages.length ? { stages: [...m.stages] } : {}) }))
    : [];
  const planAbilityBinding = modeSnapshot?.method?.bindings
    ? resolveAbilityBinding(modeSnapshot.method.bindings, { repoRoot: root })
    : null;
  const packets = selected.map((candidate, i) => {
    const bpId = candidate?.metadata?.blueprint ?? null;
    const storyId = candidate?.metadata?.storyId ?? null;
    const story = storyForCandidate(candidate, blueprintIndex);
    const id = packetIdFor(i);
    const changeId = candidate?.metadata?.changeId ?? null;
    const prior = (priorByCandidate && typeof priorByCandidate.get === "function" ? priorByCandidate.get(candidate.id) : null)
      ?? candidate?.prior
      ?? null;
    const docCtx = {
      sprintId,
      packetId: id,
      changeId,
      storyId,
      blueprint: bpId,
      domain: candidate?.metadata?.domain ?? null,
      mode: modeSnapshot?.id ?? null,
    };
    const packetDocuments = resolveDocumentPlan(modeSnapshot?.documents ?? [], docCtx);
    const memoryBinding = modeSnapshot?.method?.bindings
      ? resolveMemoryBinding(modeSnapshot.method.bindings, docCtx)
      : null;
    const abilityBinding = planAbilityBinding;
    const conditions = normalizeConditions(candidate?.metadata?.conditions);
    const initialDocs = packetDocuments.map((d) => ({
      id: d.id,
      title: d.title ?? d.id,
      stage: d.stage ?? null,
      required: Boolean(d.required),
      ...(d.when ? { when: d.when } : {}),
      path: d.path ?? null,
      template: d.template ?? null,
      status: d.when && !conditions.includes(d.when) ? "not_applicable" : "pending",
      detail: "等待执行",
    }));
    return {
      id,
      candidateId: candidate.id,
      title: candidate.title ?? candidate.id,
      source: candidate?.metadata?.source ?? (String(candidate.id).startsWith("change:") ? "active_change" : "blueprint_story"),
      blueprint: bpId,
      storyId,
      changeId,
      group: candidateGroupKey(candidate, groupBy),
      objective: objectiveOf(candidate, story),
      evidence: Array.isArray(candidate.evidence) ? candidate.evidence : [],
      scope: Array.isArray(candidate.scope) ? candidate.scope : [],
      acceptance: candidateAcceptanceOf(candidate, story),
      ...(conditions.length ? { conditions } : {}),
      ...(prior ? { prior } : {}),
      ...(materialRefs.length ? { materials: materialRefs } : {}),
      ...(packetDocuments.length ? { documents: packetDocuments, documentResults: initialDocs } : {}),
      ...(modeSnapshot?.method?.gates?.length ? { gateResults: initialGateResults(modeSnapshot.method) } : {}),
      ...(modeSnapshot?.method?.stageExecution === "serial" ? { stageIndex: 0, stageResults: [] } : {}),
      ...(memoryBinding ? { memoryBinding } : {}),
      ...(abilityBinding ? { abilityBinding } : {}),
      status: "queued",
      attempts: 0,
      sessionId: null,
      branch: `sprint/${sprintId}/${id}`,
      worktree: worktreeRoot ? path.join(worktreeRoot, "workbenches", id) : null,
      commitSha: null,
      changedFiles: [],
      summary: null,
      lastError: null,
      failureKind: null,
      failureRetryable: null,
      resultMarker: null,
      startedAt: null,
      finishedAt: null,
    };
  });
  const capacityLimit = resolveSprintCapacityLimit(env);
  const requestedCapacity = Number(capacity);
  const estimatedCapacity = Math.max(1, Math.min(capacityLimit, Number.isFinite(requestedCapacity) && requestedCapacity >= 1 ? Math.floor(requestedCapacity) : capacityLimit));
  const storyGroups = summarizeStoryGroups(packets);
  return {
    schema: SPRINT_SCHEMA,
    sprintId,
    ...(explicitName ? { name: explicitName } : {}),
    repoRoot: root,
    baseSha,
    createdAt: now,
    updatedAt: now,
    status: packets.length ? "planned" : "empty",
    capacity: estimatedCapacity,
    worktreeRoot,
    filters: filters ?? null,
    scanStats: scanStats ?? null,
    ...(modeSnapshot ? {
      mode: modeSnapshot.id,
      modePlugin: {
        id: modeSnapshot.id,
        name: modeSnapshot.name,
        description: modeSnapshot.description ?? "",
        version: modeSnapshot.version ?? "1",
        manifestPath: modeSnapshot.manifestPath ?? null,
        digest: modeSnapshot.digest ?? null,
        planning: modeSnapshot.planning ?? null,
        execution: modeSnapshot.execution ?? null,
        materials: materialRefs,
        documents: Array.isArray(modeSnapshot.documents) ? modeSnapshot.documents : [],
        method: modeSnapshot.method ?? null,
      },
      modeSnapshot,
    } : {}),
    storyGroups,
    stats: summarizeSprintPackets(packets),
    packets,
  };
}

export function summarizeSprintPackets(packets = []) {
  const byStatus = {};
  for (const p of Array.isArray(packets) ? packets : []) {
    const s = String(p?.status ?? "unknown");
    byStatus[s] = (byStatus[s] || 0) + 1;
  }
  return { total: Array.isArray(packets) ? packets.length : 0, byStatus };
}

export function refreshSprintStats(sprint) {
  sprint.stats = summarizeSprintPackets(sprint.packets);
  sprint.updatedAt = Date.now();
  return sprint;
}

/**
 * Apply a manual/judge gate decision to a sprint record (the single mutation
 * path shared by `facet sprint approve` and the local board approve endpoint).
 * Mutates the record in place; callers persist it with saveSprintRecord.
 */
export function decideSprintGate(sprint, { packetId, gateId, approved, by = "operator", note = "", now = Date.now() } = {}) {
  const id = String(packetId ?? "").trim();
  const gate = String(gateId ?? "").trim();
  if (!id || !gate) {
    throw Object.assign(new Error("approve requires packetId and gateId"), { code: "USAGE" });
  }
  const packet = (sprint?.packets ?? []).find((p) => p.id === id);
  if (!packet) {
    throw Object.assign(new Error("packet not found: " + id), { code: "PACKET_NOT_FOUND", details: { packetId: id } });
  }
  const method = sprint?.modeSnapshot?.method ?? sprint?.modePlugin?.method ?? null;
  if (!Array.isArray(method?.gates) || !method.gates.length) {
    throw Object.assign(new Error("sprint has no method gates to approve"), { code: "GATE_NOT_FOUND", details: { packetId: id } });
  }
  const decision = applyGateDecision({
    packet,
    method,
    gateId: gate,
    approved: Boolean(approved),
    by,
    note,
    now,
  });
  refreshSprintStats(sprint);
  if (decision.statusChanged && packet.status === "awaiting_integration" && sprint.status !== "partially_integrated") {
    sprint.status = "partially_integrated";
  }
  return { ...decision, packetId: id };
}

/** Effective packet documents after runtime stage overrides (paths resolved). */
export function packetEffectiveDocuments(packet, { sprint = null, modeSnapshot = null } = {}) {
  const mode = modeSnapshot ?? sprint?.modeSnapshot ?? null;
  const base = Array.isArray(packet?.documents) && packet.documents.length
    ? packet.documents
    : (Array.isArray(mode?.documents) ? mode.documents : []);
  return effectiveDocuments(base, packet?.stageOverrides, {
    ctx: packetDocumentContext(packet ?? {}, { sprint, mode }),
  });
}

function handoffDocumentSummary(packet, mode, stageId, sprint = null) {
  const docs = packetEffectiveDocuments(packet, { sprint, modeSnapshot: mode })
    .filter((d) => d && d.stage === stageId);
  const results = Array.isArray(packet.documentResults) ? packet.documentResults : [];
  return docs.map((d) => {
    const result = results.find((r) => r && r.id === d.id);
    const status = result?.status ?? "unknown";
    const docPath = result?.path ?? d.path ?? "";
    return `${d.id}(${status}${docPath ? `: ${docPath}` : ""})`;
  });
}

function serialStageHandoffLines(packet, mode, stageId, sprint = null) {
  const stages = Array.isArray(mode?.method?.stages) ? mode.method.stages : [];
  if (!stageId || !stages.length) return [];
  const idx = stages.findIndex((s) => s && s.id === stageId);
  if (idx < 0) return [];
  const results = Array.isArray(packet.stageResults) ? packet.stageResults : [];
  const lines = [];
  const completed = [];
  for (let i = 0; i < idx; i += 1) {
    const res = results[i];
    if (res) completed.push({ index: i, stage: stages[i], res });
  }
  if (completed.length) {
    lines.push("");
    lines.push("已完成阶段交接（来自串行阶段结果；在这些产物与证据基础上继续，不要重做已完成阶段）：");
    for (const { index, stage: s, res: r } of completed) {
      const summary = String(r.summary ?? r.detail ?? "").slice(0, 300);
      const docs = handoffDocumentSummary(packet, mode, s.id, sprint);
      const gates = Array.isArray(r.gateBlocking) && r.gateBlocking.length ? `，阻断门禁=${r.gateBlocking.join("、")}` : "";
      lines.push(`- ${index + 1}. ${s.id} · ${s.title ?? s.id}：status=${r.status ?? "?"}，marker=${r.marker ?? "-"}${r.commitSha ? `，commit=${r.commitSha}` : ""}；摘要：${summary || "-"}；文档：${docs.length ? docs.join("，") : "无"}${gates}`);
    }
  }
  const history = Array.isArray(packet.stageHistory) ? packet.stageHistory : [];
  const reopenEntry = [...history].reverse().find((h) => h && h.stageId === stageId);
  if (reopenEntry) {
    lines.push("");
    lines.push(`本阶段曾被阶段回退（${reopenEntry.at ?? "-"}，by ${reopenEntry.by ?? "operator"}）：${reopenEntry.note || "无说明"}；请基于交接与本次回退原因重新产出，不要照搬旧结果。`);
  }
  const current = results[idx];
  if (current && (current.status === "blocked" || current.status === "failed")) {
    lines.push("");
    lines.push(`本阶段上次尝试（status=${current.status}${current.marker ? `，marker=${current.marker}` : ""}）：`);
    if (current.summary) lines.push(`- 上次摘要：${String(current.summary).slice(0, 300)}`);
    if (current.detail) lines.push(`- 上次阻断/错误：${String(current.detail).slice(0, 500)}`);
    if (Array.isArray(current.gateBlocking) && current.gateBlocking.length) lines.push(`- 上次阻断门禁：${current.gateBlocking.join("、")}`);
    lines.push("继续修复上述阻断；保留之前已通过阶段的成果，不要重做或丢弃它们。");
  }
  return lines;
}

export function buildPacketPrompt(packet, { sprint = null, modeSnapshot = null, stage = null } = {}) {
  const mode = modeSnapshot ?? sprint?.modeSnapshot ?? null;
  const stageId = stage?.id ? String(stage.id) : null;
  const lines = [];
  const role = mode?.prompt?.role
    ? String(mode.prompt.role).replaceAll("{packetId}", packet.id)
    : `你是 Tide Fast Sprint 的一个执行会话，负责工作包 ${packet.id}。`;
  lines.push(role);
  if (mode) lines.push(`开发模式：${mode.name}（${mode.id} v${mode.version ?? "1"}）${mode.extends ? ` · 继承自 ${mode.extends}` : ""}`);
  const effectiveDocs = packetEffectiveDocuments(packet, { sprint, modeSnapshot: mode });
  if (mode) lines.push(...methodPromptLines(mode.method, { documents: effectiveDocs, ...(stageId ? { stage: stageId } : {}), ...(packet.stageOverrides ? { overrides: packet.stageOverrides } : {}) }));
  if (stageId) {
    lines.push(`阶段断点：本次只执行阶段 ${stageId} · ${stage.title ?? stageId}；完成后输出 SPRINT_RESULT: DONE 表示当前阶段完成，系统评估阶段门禁后再进入下一阶段；不要提前执行后续阶段。`);
    lines.push(...serialStageHandoffLines(packet, mode, stageId, sprint));
  }
  const bindingCtx = {
    sprintId: sprint?.sprintId ?? null,
    packetId: packet.id,
    changeId: packet.changeId ?? null,
    storyId: packet.storyId ?? null,
    blueprint: packet.blueprint ?? null,
    mode: mode?.id ?? null,
  };
  lines.push(...bindingPromptLines(mode?.method?.bindings, bindingCtx));
  if (packet.abilityBinding?.missingPacks?.length || packet.abilityBinding?.missingSkills?.length) {
    const missing = [
      packet.abilityBinding.missingPacks?.length ? `packs=${packet.abilityBinding.missingPacks.join("、")}` : "",
      packet.abilityBinding.missingSkills?.length ? `skills=${packet.abilityBinding.missingSkills.join("、")}` : "",
    ].filter(Boolean).join("；");
    lines.push(`能力装配缺失提示（计划期检查）：${missing}。执行时若仍找不到对应 pack/skill，请在结果中明确报告，不要假设其能力可用。`);
  }
  lines.push("");
  lines.push(`目标：${packet.title}`);
  if (packet.objective && packet.objective !== packet.title) lines.push(`用户故事：${packet.objective}`);
  if (packet.group) lines.push(`Sprint 分组：${packet.group}`);
  if (sprint?.baseSha) lines.push(`仓库基线：${sprint.baseSha}`);
  if (packet.prior?.landFailed) {
    lines.push("");
    lines.push("历史上下文：该候选上一次虽然进了集成分支，但自动落地 main 失败，代码并未真正进入 main。本次请基于当前 main 重新完成，并避免与最新 main 冲突；不要把未落地的旧改动当成已完成。");
    if (packet.prior?.landError) lines.push(`上次 land 失败摘要：${String(packet.prior.landError).slice(-300)}`);
  }
  if (packet.prior?.failedRetry) {
    lines.push("");
    lines.push(`历史上下文：该候选上次执行失败，失败分类为可重试类型（${packet.prior.failureKind ?? "unknown"}），本次为有界自动重试。请先确认上次失败原因是否仍存在，再继续完成目标，避免重复无效操作。`);
    if (packet.prior?.lastError) lines.push(`上次失败摘要：${String(packet.prior.lastError).slice(-300)}`);
  }
  if (packet.prior?.closure) {
    lines.push("");
    lines.push(`收口/验收模式（此前状态 ${packet.prior.status ?? "integrated"}，候选仍在实时缺口扫描中）：`);
    if (packet.prior.kind === "change") {
      lines.push("- 该 change 的代码可能已部分/全部落地，但活跃 change 目录仍未收口。优先核对 tasks.yaml/tasks.md 与 acceptance.yaml：补齐未完成项，运行验收探针；满足收口条件后按仓库规范完成归档（openspec archive），不要伪造未验证的完成。");
      lines.push("- 如果只是缺归档且任务与验收已完成，可直接完成归档；如果确有未实现项，再补齐实现。无法完成时如实 BLOCKED 并说明缺口。");
    } else {
      lines.push("- 该故事已有实现落地记录，但蓝图故事仍被实时扫描判定为缺口。不要重复大规模实现：对照验收场景核验当前行为，补齐可执行测试/探针与 story-evidence change，并按仓库规范把该 change 登记到故事的 links.changes 中。");
      lines.push("- 只允许为真实通过的验收场景建立证据；禁止为了过关把蓝图 story 的 status 手改成 verified，禁止伪造未运行的探针或假归档。无法验证或缺少环境时如实 BLOCKED 并说明。");
    }
  }
  lines.push("");
  lines.push("来源证据：");
  for (const e of packet.evidence ?? []) lines.push(`- ${e}`);
  if ((packet.acceptance ?? []).length) {
    lines.push("");
    lines.push("验收场景（来自蓝图）：");
    for (const a of packet.acceptance) {
      const parts = [];
      if (a.given) parts.push(`Given ${a.given}`);
      if (a.when) parts.push(`When ${a.when}`);
      if (a.expect) parts.push(`Then ${a.expect}`);
      lines.push(`- ${a.id}: ${parts.length ? parts.join("；") : (a.text ?? "")}`);
    }
  }
  const allPacketDocs = effectiveDocs;
  const packetDocs = stageId ? allPacketDocs.filter((d) => d.stage === stageId) : allPacketDocs;
  if (packetDocs.length) {
    lines.push("");
    lines.push(stageId ? `当前阶段（${stageId}）文档交付物（按固定模板产出；必选文档缺失或校验失败会被阶段门禁阻断）：` : "本工作包文档交付物（按固定模板产出；必选文档缺失或校验失败会被运行时门禁阻断）：");
    for (const d of packetDocs) {
      const template = d.template ?? {};
      const objectFormat = d.format === "object";
      const parts = [
        `${d.required ? "必选" : "可选"}`,
        `${d.id} · ${d.title ?? d.id}`,
        `格式：${d.format ?? "file"}`,
        `产出路径：${d.path ?? "（未声明路径）"}${objectFormat && d.path ? "/instance.json" : ""}`,
        ...(d.when ? [`when=${d.when}`] : []),
        ...(template.id ? [`template=${template.id}@${template.version ?? "?"}`] : []),
        ...(objectFormat ? ["交付物是 object-template 对象实例，补全 Tide 已初始化的 instance.json 并把 status 设为 review/approved；不要只写 Markdown"] : []),
      ];
      lines.push(`- ${parts.join("；")}`);
    }
  }
  lines.push("");
  lines.push("工作约束：");
  const constraints = Array.isArray(mode?.prompt?.constraints) && mode.prompt.constraints.length
    ? mode.prompt.constraints
    : [
      "只修改当前工作树中的代码与必要测试；不要 git push，不要切分支，不要合并。",
      "不要为了过关修改 product-blueprints/*.yaml 或历史归档来把故事标成 verified。",
      "先读相关实现/测试，做最小必要修改，并运行能跑的相关测试。",
      "如果缺少外部环境、凭据或真实依赖而无法完成，不要伪造完成；如实说明阻塞。",
    ];
  for (const item of constraints) lines.push(`- ${item}`);
  const allMaterials = Array.isArray(mode?.materials) ? mode.materials : [];
  const scopedMaterials = stageId
    ? allMaterials.filter((m) => !Array.isArray(m.stages) || m.stages.length === 0 || m.stages.includes(stageId))
    : allMaterials;
  if (scopedMaterials.length) {
    lines.push("");
    lines.push(`模式辅助材料（由开发模式注入，执行前先阅读${stageId ? `；当前阶段 ${stageId}` : ""}）：`);
    for (const material of scopedMaterials) {
      lines.push("");
      lines.push(`### ${material.title}（${material.id}${material.file ? ` · ${material.file}` : ""}）`);
      lines.push(String(material.content ?? "").trim());
    }
  }
  lines.push("");
  if (stageId) {
    lines.push(`阶段完成标记：本次只需完成阶段 ${stageId} 的工作；结束时写 SPRINT_RESULT: DONE 表示当前阶段完成，若无法完成写 SPRINT_RESULT: BLOCKED 并说明阻塞。后续阶段由系统在阶段门禁通过后调度。`);
  }
  const resultMarker = mode?.prompt?.resultMarker || "结束时在文本末尾单独写一行：`SPRINT_RESULT: DONE` 或 `SPRINT_RESULT: BLOCKED`，并给出改动摘要与跑过的验证命令。";
  lines.push(resultMarker);
  return lines.join("\n");
}

export function parseSprintResult(text) {
  const raw = String(text ?? "");
  const m = raw.match(/SPRINT_RESULT:\s*(DONE|BLOCKED)\b/i);
  const marker = m ? m[1].toUpperCase() : null;
  const summary = raw.replace(/\s+/g, " ").trim().slice(-600);
  return { marker, summary };
}

// Failure classification for packet `failed` status. Only retryable classes are
// released automatically by the planner, and always bounded by
// FACET_SPRINT_FAILED_REPLAN_RETRIES; candidate/unknown failures stay terminal.
export const RETRYABLE_FAILURE_KINDS = new Set(["infra", "systemic", "transient"]);

export function classifySprintFailure(errorText) {
  const raw = String(errorText ?? "");
  if (/ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|Cannot find (?:package|module)/i.test(raw)) {
    return { kind: "infra", retryable: true };
  }
  if (/index\.lock|Unable to create .*\.lock|another git process seems to be running|missing but locked worktree|worktree add failed|already checked out|already registered in worktree/i.test(raw)) {
    return { kind: "infra", retryable: true };
  }
  if (/No space left on device|ENOSPC|disk quota exceeded/i.test(raw)) {
    return { kind: "infra", retryable: true };
  }
  if (/ENOENT|EACCES|EPERM|permission denied/i.test(raw)) {
    return { kind: "infra", retryable: true };
  }
  if (/ACP session\/new|ACP initialize|permission mode.*(?:unavailable|不可用)|所选权限模式不可用|ACP_MCP_START_FAILED|ACP "invalid argument"|MCP servers did not become ready in time|ACP Internal error|ACP session\/[a-z]+\s+Internal error|Execution could not be confirmed stopped|session is history-only/i.test(raw)) {
    return { kind: "systemic", retryable: true };
  }
  if (/ACP agent exited \(code \d+|ACP agent exited \(signal/i.test(raw)) {
    // The local ACP child process died mid-turn (crash / killed / quota-side
    // disconnect). That is a runtime failure of the harness, not a judgment
    // that the packet's task is bad — release it for another attempt.
    return { kind: "transient", retryable: true };
  }
  if (/ACP turn stalled\b/i.test(raw)) {
    // ACP 会话长时间没有任何进展（agent-runner/harness/acp.js 的 stall 看门狗，
    // 例：`facet: ACP turn stalled (stall; silent 302330ms, last update
    // tool_call_update)`）。和 60 分钟 session 超时被标成 interrupted 是同一类
    // 情况：harness 那一侧卡住，不是对包内任务的判断。2027-01-02 08:40–08:45Z
    // 的 3 个包（pkt-017/024/031）因此被落成 candidate 终态，auto-retry 接不住。
    return { kind: "transient", retryable: true };
  }
  if (/查询执行环境状态超时/.test(raw)) {
    // doubao CLI 的 session/prompt 偶发「查询执行环境状态超时。」（2027-01-02
    // 10:28Z pkt-022 因此被落成 candidate 终态）。这是 CLI 侧查执行环境状态
    // 超时，不是对包内任务的判断 → 归 transient 可重试（通用兜底层；harness
    // 画像未命中时用它，并让 failureInfoOfPacket 能把历史 candidate 升级回来）。
    return { kind: "transient", retryable: true };
  }
  if (/ECONNRESET|ECONNREFUSED|EPIPE|ETIMEDOUT|socket hang up|fetch failed|rate limit|too many requests|\b429\b|overloaded|temporarily unavailable|\b50[234]\b|Local execution is unavailable|SSE open failed/i.test(raw)) {
    return { kind: "transient", retryable: true };
  }
  if (/^commit failed:/i.test(raw.trim())) {
    return { kind: "infra", retryable: true };
  }
  // chat 进程没留下任何 stdout/stderr 就退出了（sprint-commands 的 defaultTurn
  // 把这种静默退出兜底写成 "facet chat failed[ (exit code N|signal X)]"）。
  // 没有任何 agent 输出说明不是对包内任务的判断，而是 harness/进程层面的死法
  // （被杀、崩溃、启动即退），按运行时可重试处理。真实案例：2027-01-01 22:29Z
  // ACP 风暴期 6 个包（pkt-006/008–012）以一句 "facet chat failed" 被落成
  // candidate 终态，loop 的 auto-retry（FACET_SPRINT_FAILED_AUTO_RETRY）接不住。
  if (/^facet chat failed\b/i.test(raw.trim())) {
    return { kind: "transient", retryable: true };
  }
  return { kind: "candidate", retryable: false };
}

export function failureInfoOfPacket(packet = {}) {
  const stored = String(packet?.failureKind ?? "").trim();
  if (stored === "infra" || stored === "systemic" || stored === "transient") {
    return { kind: stored, retryable: true };
  }
  // Historical records may have been stored as `candidate` by an older
  // classifier that did not recognize runtime/ACP failures. Re-read the error
  // text and only upgrade candidate -> retryable; a genuine candidate stays
  // terminal, and stored retryable kinds above are never downgraded.
  const classified = classifySprintFailure(packet?.lastError);
  if (classified.kind !== "candidate") return classified;
  if (stored === "candidate") return { kind: "candidate", retryable: false };
  return classified;
}

function quotaOfTurn(out) {
  if (!out) return null;
  if (out.result && typeof out.result === "object" && out.result.ok !== false) return quotaNoticeOf(out.result);
  return quotaNoticeInText([out.stderr, out.stdout, out.result?.text].filter(Boolean).join("\n"));
}

/**
 * Run one packet session, re-sending "继续" in the SAME ACP session when a quota
 * notice is returned. Pure-ish: turn/sleep/log are injectable for tests.
 */
export async function runSessionWithQuotaContinue({
  turn,
  prompt,
  sessionId = null,
  config = quotaContinueConfig(process.env),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log = () => {},
} = {}) {
  if (typeof turn !== "function") throw new Error("turn function is required");
  let sid = sessionId || null;
  let continues = 0;
  let out = await turn(prompt, { resume: sid });
  sid = out?.result?.sessionId || sid;
  let notice = quotaOfTurn(out);
  while (notice && continues < (Number(config?.max) || 0)) {
    if (Number(config?.delayMs) > 0) await sleep(Number(config.delayMs));
    continues += 1;
    log(`quota notice (${notice}) → same-session continue ${continues}/${config.max}`);
    out = await turn(QUOTA_CONTINUE_PROMPT, { resume: sid });
    sid = out?.result?.sessionId || sid;
    notice = quotaOfTurn(out);
  }
  return { ...out, sessionId: sid, quotaContinues: continues, quotaExhausted: Boolean(notice), quotaNotice: notice };
}

export function sprintBranchOf(sprintId, packetId) {
  return `sprint/${sprintId}/${packetId}`;
}

export function sprintIntegrationBranch(sprintId) {
  return `sprint/${sprintId}/integration`;
}

export function shortHash(text, len = 6) {
  return createHash("sha1").update(String(text ?? "")).digest("hex").slice(0, len);
}

export default {
  SPRINT_SCHEMA,
  buildSprintPlan,
  resolveSprintName,
  normalizeSprintName,
  buildPacketPrompt,
  parseSprintResult,
  classifySprintFailure,
  failureInfoOfPacket,
  RETRYABLE_FAILURE_KINDS,
  runSessionWithQuotaContinue,
  selectSprintCandidates,
  loadBlueprintIndex,
  readSprintRecord,
  saveSprintRecord,
  listSprintRecords,
  summarizeSprintPackets,
};
