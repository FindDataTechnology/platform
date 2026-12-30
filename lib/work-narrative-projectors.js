// ── Work Narrative projectors: authoritative ledgers → narrative stream ─────
//
// P0: Goal Loop (declared / candidates / rounds / work execution / local+CI
//     feedback / pause-resume-complete).
// P1: Tide changes + verify-evidence bundle, Facet work tasks + ledger, fleet
//     steward duty reports.
// P2: digests/read cursors are served by the store + routes; every projector
//     is idempotent through deterministic event ids.

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { decideNextAction } from "./goal-loop.js";
import { createGoalLoopStore } from "./goal-loop-store.js";
import { getChange, listChanges } from "./tide-change-store.js";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";
import { isEnvironmentFailureClass } from "../packages/facet-kernel/src/work.js";
import {
  narrativeContextFromGoal,
  narrativeIdFor,
  normalizeNarrative,
} from "./work-narrative.js";
import { createNarrativeTopicSink, syncNarrativeTopic } from "./work-narrative-topic.js";

export const WORK_NARRATIVE_SYNC_SCHEMA = "work-narrative-sync/1";

const TRANSIENT_PROJECTION_DB_ERROR = /Connection terminated due to connection timeout|Connection terminated unexpectedly|ECONNRESET|ETIMEDOUT|timeout expired/i;

export function isTransientProjectionDbError(err) {
  return TRANSIENT_PROJECTION_DB_ERROR.test(String(err?.message ?? err));
}

export async function withProjectionDbRetry(fn, { retries = 1, delayMs = 250 } = {}) {
  let attempt = 0;
  for (;;) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= retries || !isTransientProjectionDbError(err)) throw err;
      attempt += 1;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

function msOf(value, fallback = Date.now()) {
  if (value === null || value === undefined || value === "") return fallback;
  if (typeof value === "number") return Number.isFinite(value) ? Math.trunc(value) : fallback;
  const s = String(value).trim();
  if (/^-?\d+$/.test(s)) return Number(s);
  const parsed = Date.parse(s);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function truncate(text, max = 300) {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  if (s.length <= max) return s;
  return `${s.slice(0, max - 1)}…`;
}

function shortSha(value) {
  return String(value ?? "").trim().slice(0, 12);
}

function msNowOf(now) {
  return typeof now === "function" ? Number(now()) : Number(now);
}

function addEvent(map, ev) {
  if (!ev?.eventId || map.has(ev.eventId)) return;
  map.set(ev.eventId, ev);
}

function evidenceFromVerify(verify, label, kind) {
  if (!verify || typeof verify !== "object") return null;
  const status = verify.status ?? "unknown";
  const exit = verify.exitCode ?? verify.code ?? null;
  return {
    kind,
    label,
    status,
    command: verify.command ?? null,
    value: `status=${status}${exit !== null ? ` exit=${exit}` : ""}`,
    ...(verify.ranAt ? { ranAt: verify.ranAt } : {}),
  };
}

function evidenceText(value, max = 240) {
  if (value === null || value === undefined) return "unknown";
  if (typeof value === "string") return truncate(value, max);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return truncate(JSON.stringify(value), max);
  } catch {
    return truncate(String(value), max);
  }
}

function candidateEvidence(candidate) {
  const list = Array.isArray(candidate?.evidence) ? candidate.evidence : [];
  return list.slice(0, 3).map((item) => ({
    kind: "candidate_evidence",
    label: "候选证据",
    value: typeof item === "string" ? item : JSON.stringify(item),
  }));
}

function projectionFingerprint(payload) {
  return `fp:${crypto.createHash("sha1").update(JSON.stringify(payload)).digest("hex").slice(0, 16)}`;
}

async function applyProjection({ narrativeStore, narrativeInput, events, sink, syncTopic, now }) {
  const eventMap = new Map();
  for (const ev of events) addEvent(eventMap, ev);
  // sourceVersion/fingerprint are deterministic stamps of the authoritative
  // projection input: unchanged sources keep the same values (so re-projecting
  // is idempotent), while any real source change moves both stamps.
  const sourceUpdatedAt =
    narrativeInput?.metadata?.sourceUpdatedAt ??
    narrativeInput?.updatedAt ??
    0;
  const sortedEvents = [...eventMap.values()].sort((a, b) => String(a.eventId).localeCompare(String(b.eventId)));
  const baseFingerprint = projectionFingerprint({
    kind: narrativeInput?.kind ?? null,
    subjectId: narrativeInput?.subjectId ?? null,
    title: narrativeInput?.title ?? null,
    objective: narrativeInput?.objective ?? null,
    status: narrativeInput?.status ?? null,
    phase: narrativeInput?.phase ?? null,
    summary: narrativeInput?.summary ?? null,
    nextAction: narrativeInput?.nextAction ?? null,
    sourceUpdatedAt,
    events: sortedEvents.map((e) => ({
      eventId: e.eventId,
      kind: e.kind,
      severity: e.severity ?? "info",
      title: e.title ?? null,
      occurredAt: e.occurredAt ?? null,
    })),
  });
  const sourceVersion = `${sourceUpdatedAt ? new Date(Number(sourceUpdatedAt)).toISOString() : "unknown"}#${baseFingerprint.slice(3, 11)}`;
  const stampedNarrativeInput = {
    ...narrativeInput,
    metadata: {
      ...(narrativeInput?.metadata && typeof narrativeInput.metadata === "object" ? narrativeInput.metadata : {}),
      sourceVersion,
      fingerprint: baseFingerprint,
    },
  };
  const narrative = normalizeNarrative(stampedNarrativeInput);
  const narrativeId = narrative.narrativeId;
  const prev = await narrativeStore.getNarrative(narrativeId);
  await narrativeStore.upsertNarrative(narrative);
  let eventsAdded = 0;
  for (const ev of eventMap.values()) {
    const eventFingerprint = projectionFingerprint({
      eventId: ev.eventId,
      occurredAt: ev.occurredAt ?? null,
      title: ev.title ?? null,
      body: ev.body ?? "",
    });
    const stamped = {
      ...ev,
      narrativeId,
      meta: {
        ...(ev.meta && typeof ev.meta === "object" ? ev.meta : {}),
        sourceVersion,
        fingerprint: eventFingerprint,
      },
    };
    const res = await narrativeStore.appendEvent(stamped, { now });
    if (res.inserted) eventsAdded += 1;
  }
  let topic = null;
  if (sink && syncTopic) {
    topic = await syncNarrativeTopic({ narrativeStore, sink, narrativeId, now });
  }
  return {
    narrativeId,
    created: !prev,
    eventsAdded,
    eventCount: eventMap.size,
    sourceVersion,
    fingerprint: baseFingerprint,
    topic,
  };
}

function goalNextAction({ goal, rounds, ctx, now }) {
  if (goal.status === "paused") {
    const steps = goal.decision?.nextSteps;
    if (Array.isArray(steps) && steps.length) return steps.join("；");
    return `处理暂停原因（${goal.pauseReason || "paused"}）后执行 facet goal resume`;
  }
  if (goal.status === "completed") {
    const steps = goal.decision?.nextSteps;
    if (Array.isArray(steps) && steps.length) return steps.join("；");
    return "目标已完成，可归档话题或追加候选继续";
  }
  if (ctx.openRound) {
    if (ctx.openRound.status === "local_converging") return "执行 work 任务并运行本地验证";
    if (ctx.openRound.status === "ci_pending") return "运行 CI 验证并回填事件";
    return "等待 round 推进";
  }
  const decision = decideNextAction({ goal, rounds, now });
  if (decision.action === "start_round") {
    const c = decision.candidate;
    return `开第 ${decision.roundNumber} 轮：${c?.title || c?.id || "候选"}`;
  }
  if (decision.action === "awaiting_candidates") return "补充候选（facet goal scan）";
  if (decision.decision?.nextSteps?.length) return decision.decision.nextSteps.join("；");
  return decision.reason || "推进下一拍（facet goal drive）";
}

export async function projectGoalNarrative({
  narrativeStore,
  goalStore,
  goalId,
  sink = null,
  syncTopic = true,
  now = Date.now,
} = {}) {
  const goal = await goalStore.getGoal(goalId);
  if (!goal) throw Object.assign(new Error(`goal 不存在：${goalId}`), { code: "GOAL_NOT_FOUND" });
  const rounds = await goalStore.listRounds(goalId);
  const ms = msNowOf(now);
  const narrativeId = narrativeIdFor("goal", goal.goalId);
  const prev = await narrativeStore.getNarrative(narrativeId);
  const ctx = narrativeContextFromGoal({ goal, rounds, now: ms });
  const contract = goal.contract ?? {};
  const cur = ctx.openRound ?? ctx.latestRound;
  const execution = cur?.execution ?? {};
  const localVerify = execution.localVerify ?? null;
  const ciVerify = execution.ciVerify ?? null;
  const pauseDecision = goal.decision ?? null;

  const evidence = [];
  if (pauseDecision?.summary) evidence.push({ kind: "decision", label: "停机决策", value: pauseDecision.summary });
  if (cur?.candidate) evidence.push(...candidateEvidence(cur.candidate));
  const localEv = evidenceFromVerify(localVerify, "本地验证", "local_verify");
  if (localEv) evidence.push(localEv);
  const ciEv = evidenceFromVerify(ciVerify, "CI 验证", "ci_verify");
  if (ciEv) evidence.push(ciEv);
  if (!evidence.length && goal.pauseReason) {
    evidence.push({ kind: "pause", label: "暂停原因", value: goal.pauseReason });
  }

  const events = new Map();
  const baseRefs = [`goal:${goal.goalId}`, `space:${goal.space}`];
  addEvent(events, {
    eventId: `${narrativeId}:declared`,
    kind: "goal_declared",
    severity: "info",
    title: `目标声明：${contract.title}`,
    body: [
      contract.objective ? `目标：${contract.objective}` : "",
      Array.isArray(contract.definitionOfDone) && contract.definitionOfDone.length
        ? `完成定义：${contract.definitionOfDone.join("；")}`
        : "",
      Array.isArray(contract.nonGoals) && contract.nonGoals.length ? `非目标：${contract.nonGoals.join("；")}` : "",
    ].filter(Boolean).join("\n"),
    evidence: [
      { kind: "goal", label: "goalId", value: goal.goalId },
      { kind: "budget", label: "预算", value: JSON.stringify(contract.budget ?? {}) },
      { kind: "candidates", label: "候选数", value: String(contract.candidates?.length ?? 0) },
    ],
    refs: baseRefs,
    actor: "facet-goal",
    source: "goal_loop",
    sourceRef: goal.goalId,
    occurredAt: goal.createdAt,
    meta: { space: goal.space },
  });

  for (const c of contract.candidates ?? []) {
    addEvent(events, {
      eventId: `${narrativeId}:candidate:${c.id}`,
      kind: "candidate_added",
      severity: "info",
      title: `候选加入：${c.title || c.id}`,
      body: truncate(c.description || c.scope || "", 300),
      evidence: [
        { kind: "score", label: "价值/风险降低/成本", value: `${c.value ?? "?"}/${c.riskReduction ?? "?"}/${c.cost ?? "?"}` },
        ...candidateEvidence(c),
      ],
      refs: [...baseRefs, `candidate:${c.id}`],
      actor: "facet-goal",
      source: "goal_loop",
      sourceRef: c.id,
      occurredAt: goal.createdAt,
      meta: { candidateId: c.id },
    });
  }

  for (const round of rounds) {
    const rn = round.roundNumber;
    const rbase = `${narrativeId}:r${rn}`;
    const roundRefs = [...baseRefs, `round:${round.roundId}`, `candidate:${round.candidateId}`];
    addEvent(events, {
      eventId: `${rbase}:started`,
      kind: "round_started",
      severity: "info",
      title: `第 ${rn} 轮开始 · ${round.candidate?.title || round.candidateId}`,
      body: truncate(round.candidate?.description || round.candidate?.scope || "", 300),
      evidence: [
        { kind: "round", label: "roundId", value: round.roundId },
        { kind: "candidate", label: "候选", value: round.candidateId },
        ...candidateEvidence(round.candidate),
      ],
      refs: roundRefs,
      actor: "facet-goal",
      source: "goal_loop",
      sourceRef: round.roundId,
      occurredAt: round.createdAt,
      meta: { roundNumber: rn, candidateId: round.candidateId },
    });

    const ex = round.execution ?? {};
    if (ex.workTaskId) {
      const workState = ex.workState ?? "declared";
      const workAt = ex.declaredAt ?? round.updatedAt ?? round.createdAt;
      addEvent(events, {
        eventId: `${rbase}:work:${ex.workTaskId}:${workState}`,
        kind: "work_declared",
        severity: "info",
        title: `派发 work：${ex.workTaskId}`,
        body: `work 状态：${workState}${ex.workStateReason ? `（${ex.workStateReason}）` : ""}`,
        evidence: [
          { kind: "work_task", label: "workTaskId", value: ex.workTaskId },
          { kind: "work_state", label: "workState", value: workState },
          ...(ex.capabilitySetDigest ? [{ kind: "capability_set", label: "能力集摘要", value: ex.capabilitySetDigest }] : []),
        ],
        refs: [...roundRefs, `work:${ex.workTaskId}`],
        actor: "facet-goal-drive",
        source: "goal_loop",
        sourceRef: ex.workTaskId,
        occurredAt: msOf(workAt, round.createdAt),
        meta: { roundNumber: rn, workTaskId: ex.workTaskId, workSpace: ex.workSpace ?? null },
      });
    }

    for (const ev of round.events ?? []) {
      const seq = ev.seq ?? (round.events ?? []).indexOf(ev) + 1;
      const at = msOf(ev.at, round.updatedAt ?? round.createdAt);
      const type = String(ev.type ?? "");
      const base = {
        eventId: `${rbase}:ev${seq}:${type}`,
        refs: roundRefs,
        actor: "facet-goal",
        source: "goal_loop",
        sourceRef: `${round.roundId}#ev${seq}`,
        occurredAt: at,
        meta: { roundNumber: rn, eventSeq: seq, eventType: type, ...(ev.data ? { data: ev.data } : {}) },
      };
      if (type === "local_attempt_failed") {
        addEvent(events, {
          ...base,
          kind: "local_attempt_failed",
          severity: "warn",
          title: `本地验证失败（第 ${rn} 轮）`,
          body: ev.note || `第 ${rn} 轮本地尝试失败`,
          evidence: [localEv, ev.data ? { kind: "event_data", label: "事件数据", value: JSON.stringify(ev.data) } : null].filter(Boolean),
        });
      } else if (type === "local_green") {
        addEvent(events, {
          ...base,
          kind: "local_green",
          severity: "success",
          title: `本地验证通过（第 ${rn} 轮）`,
          body: ev.note || "本地验证通过，进入 CI 验证",
          evidence: [localEv].filter(Boolean),
        });
      } else if (type === "ci_red") {
        addEvent(events, {
          ...base,
          kind: "ci_red",
          severity: "error",
          title: `CI 验证失败（第 ${rn} 轮）`,
          body: ev.note || "CI 验证失败，回到本地收敛",
          evidence: [ciEv, ev.data ? { kind: "event_data", label: "事件数据", value: JSON.stringify(ev.data) } : null].filter(Boolean),
        });
      } else if (type === "ci_green") {
        addEvent(events, {
          ...base,
          kind: "ci_green",
          severity: "success",
          title: `CI 验证通过（第 ${rn} 轮）`,
          body: ev.note || "CI 验证通过",
          evidence: [ciEv].filter(Boolean),
        });
      } else if (type === "abandon") {
        addEvent(events, {
          ...base,
          kind: "round_abandoned",
          severity: "warn",
          title: `放弃候选（第 ${rn} 轮）`,
          body: ev.reason || ev.note || "候选被放弃",
          evidence: ev.data ? [{ kind: "event_data", label: "事件数据", value: JSON.stringify(ev.data) }] : [],
        });
      } else if (type === "pause") {
        addEvent(events, {
          ...base,
          kind: "round_paused",
          severity: "warn",
          title: `轮次暂停（第 ${rn} 轮）`,
          body: ev.reason || ev.note || "轮次暂停",
          evidence: ev.data ? [{ kind: "event_data", label: "事件数据", value: JSON.stringify(ev.data) }] : [],
        });
      }
    }
  }

  const newStatus = ctx.status;
  const statusChanged = !prev || prev.status !== newStatus;
  if (statusChanged && newStatus !== "active") {
    const statusAt = newStatus === "completed" ? goal.completedAt ?? goal.updatedAt : goal.updatedAt;
    const kind = newStatus === "completed" ? "goal_completed" : "goal_paused";
    addEvent(events, {
      eventId: `${narrativeId}:status:${newStatus}:${statusAt}`,
      kind,
      severity: newStatus === "completed" ? "success" : "warn",
      title: newStatus === "completed" ? "目标完成" : `目标暂停：${goal.pauseReason || "paused"}`,
      body: pauseDecision?.summary || pauseDecision?.note || goal.pauseReason || "",
      evidence: [
        pauseDecision?.summary ? { kind: "decision", label: "决策", value: pauseDecision.summary } : null,
        ...(Array.isArray(pauseDecision?.nextSteps) ? pauseDecision.nextSteps.map((s) => ({ kind: "next_step", label: "建议下一步", value: s })) : []),
      ].filter(Boolean),
      refs: [...baseRefs, ...(goal.pauseReason ? [`pause:${goal.pauseReason}`] : [])],
      actor: "facet-goal",
      source: "goal_loop",
      sourceRef: goal.goalId,
      occurredAt: msOf(statusAt, ms),
      meta: { status: newStatus, pauseReason: goal.pauseReason ?? null },
    });
  } else if (prev && prev.status !== "active" && newStatus === "active") {
    addEvent(events, {
      eventId: `${narrativeId}:status:active:${goal.updatedAt}`,
      kind: "goal_resumed",
      severity: "info",
      title: "目标恢复为进行中",
      body: "goal 已从暂停/完成恢复为 active",
      evidence: [{ kind: "status", label: "status", value: "active" }],
      refs: baseRefs,
      actor: "facet-goal",
      source: "goal_loop",
      sourceRef: goal.goalId,
      occurredAt: msOf(goal.updatedAt, ms),
      meta: { status: "active" },
    });
  }

  return applyProjection({
    narrativeStore,
    narrativeInput: {
      kind: "goal",
      subjectId: goal.goalId,
      space: goal.space,
      title: `目标：${contract.title || goal.goalId}`,
      objective: contract.objective || "",
      status: newStatus,
      phase: ctx.phase,
      summary: ctx.summary,
      nextAction: goalNextAction({ goal, rounds, ctx, now: ms }),
      evidence,
      metadata: {
        goalId: goal.goalId,
        space: goal.space,
        status: goal.status,
        pauseReason: goal.pauseReason ?? null,
        currentRound: ctx.currentRound,
        currentCandidateId: ctx.currentCandidateId,
        totalRounds: ctx.totalRounds,
        budget: contract.budget ?? null,
        refs: baseRefs,
        tags: ["goal", goal.space],
        sourceUpdatedAt: goal.updatedAt,
      },
      createdAt: goal.createdAt,
      updatedAt: goal.updatedAt,
    },
    events: [...events.values()],
    sink,
    syncTopic,
    now,
  });
}

export async function projectGoalNarratives({
  narrativeStore,
  goalStore,
  space = null,
  status = null,
  goalId = null,
  sink = null,
  syncTopic = true,
  now = Date.now,
} = {}) {
  const ids = goalId ? [goalId] : (await goalStore.listGoals({ space, status })).map((g) => g.goalId);
  const results = [];
  const errors = [];
  for (const id of ids) {
    try {
      results.push(await projectGoalNarrative({ narrativeStore, goalStore, goalId: id, sink, syncTopic, now }));
    } catch (err) {
      errors.push({ goalId: id, error: String(err?.message ?? err) });
    }
  }
  return { count: results.length, results, errors };
}

// ── Tide change projector ───────────────────────────────────────────────────

export function proposalTitle(changeId, intent) {
  const text = String(intent ?? "");
  const m = text.match(/^\s*#\s+(.+?)\s*$/m);
  if (m && m[1]) return m[1].replace(/^变更[:：]\s*/, "").trim();
  const first = text.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
  if (first) return truncate(first.replace(/^#+\s*/, ""), 90);
  return changeId;
}

function changeStatus(phase) {
  if (phase === "archived" || phase === "cancelled") return "archived";
  if (phase === "landed") return "completed";
  return "active";
}

function changeNextAction(phase) {
  switch (phase) {
    case "draft": return "补齐 proposal / tasks / acceptance 并进入 planned";
    case "planned": return "等待调度或实施（facet tide / tide 泵）";
    case "executing": return "继续实施并提交到本簇分支";
    case "verifying": return "运行真实可见面验证并生成 verify-evidence bundle";
    case "landing": return "等待主理人合并入 main";
    case "landed": return "已完成合并，归档 change 并写 PG 台账";
    case "archived": return "已归档，无下一步";
    case "cancelled": return "已取消，无下一步";
    default: return "检查 change 状态";
  }
}

function archiveDirFor(repoRoot, changeId) {
  const archiveRoot = path.join(repoRoot, "openspec", "changes", "archive");
  try {
    const name = fs.readdirSync(archiveRoot).find((n) => n === changeId || n.endsWith(`-${changeId}`));
    return name ? path.join(archiveRoot, name) : null;
  } catch {
    return null;
  }
}

function readTasksMdCounts(repoRoot, changeId) {
  const dirs = [path.join(repoRoot, "openspec", "changes", changeId), archiveDirFor(repoRoot, changeId)].filter(Boolean);
  for (const dir of dirs) {
    try {
      const file = path.join(dir, "tasks.md");
      const text = fs.readFileSync(file, "utf8");
      const boxes = [...text.matchAll(/^\s*-\s*\[([ xX])\]/gm)];
      if (!boxes.length) continue;
      const checked = boxes.filter((m) => m[1].toLowerCase() === "x").length;
      return { total: boxes.length, checked, pending: boxes.length - checked, path: path.relative(repoRoot, file) };
    } catch { /* next candidate */ }
  }
  return null;
}

function readVerifyBundle(repoRoot, changeId) {
  const dirs = [path.join(repoRoot, "openspec", "changes", changeId), archiveDirFor(repoRoot, changeId)].filter(Boolean);
  for (const dir of dirs) {
    for (const rel of [
      path.join("notes", "verify-evidence", "bundle.json"),
      path.join("notes", "verify-evidence", `${changeId}.json`),
    ]) {
      const file = path.join(dir, rel);
      try {
        const raw = fs.readFileSync(file, "utf8");
        const bundle = JSON.parse(raw);
        if (bundle && typeof bundle === "object") return { file: path.relative(repoRoot, file), bundle };
      } catch { /* next candidate */ }
    }
  }
  return null;
}

export async function projectChangeNarrative({
  narrativeStore,
  change,
  repoRoot = process.cwd(),
  sink = null,
  syncTopic = true,
  now = Date.now,
} = {}) {
  if (!change?.change_id) throw new Error("projectChangeNarrative requires change.change_id");
  const changeId = String(change.change_id);
  const narrativeId = narrativeIdFor("change", changeId);
  const ms = msNowOf(now);
  const phase = String(change.phase ?? "draft");
  const status = changeStatus(phase);
  const title = proposalTitle(changeId, change.intent);
  const acceptance = change.acceptance && typeof change.acceptance === "object" ? change.acceptance : {};
  const tasks = Array.isArray(acceptance.tasks) ? acceptance.tasks : [];
  const scenarios = Array.isArray(acceptance.scenarios) ? acceptance.scenarios : [];
  const mdCounts = readTasksMdCounts(repoRoot, changeId);
  const verify = readVerifyBundle(repoRoot, changeId);
  const refs = [`change:${changeId}`, ...(change.blueprint_id ? [`blueprint:${change.blueprint_id}`] : [])];

  const evidence = [];
  if (change.blueprint_id) evidence.push({ kind: "blueprint", label: "蓝图", value: change.blueprint_id });
  evidence.push({ kind: "phase", label: "阶段", value: phase });
  if (mdCounts) {
    evidence.push({ kind: "tasks", label: "任务进度", value: `${mdCounts.checked}/${mdCounts.total}（未勾 ${mdCounts.pending}）` });
  } else if (tasks.length) {
    evidence.push({ kind: "tasks", label: "任务数", value: String(tasks.length) });
  }
  if (scenarios.length) evidence.push({ kind: "scenarios", label: "验收场景", value: String(scenarios.length) });
  if (change.landed_sha) evidence.push({ kind: "landed_sha", label: "landed_sha", value: change.landed_sha });
  if (verify) {
    const b = verify.bundle;
    evidence.push({
      kind: "verify_bundle",
      label: `验证证据包（${verify.file}）`,
      value: `${b.schema || "bundle"} · ${b.verdict ?? "unknown"} · ${Array.isArray(b.scenarios) ? b.scenarios.length : 0} 场景${b.commit ? ` · commit ${shortSha(b.commit)}` : ""}`,
      ...(b.summary ? { outputTail: truncate(b.summary, 320) } : {}),
    });
  }

  const parts = [`阶段 ${phase}`];
  if (change.blueprint_id) parts.push(`蓝图 ${change.blueprint_id}`);
  if (mdCounts) parts.push(`任务 ${mdCounts.checked}/${mdCounts.total}`);
  else if (tasks.length) parts.push(`任务 ${tasks.length}`);
  if (verify) parts.push("已有验证证据包");
  if (change.landed_sha) parts.push(`landed ${shortSha(change.landed_sha)}`);

  const events = new Map();
  addEvent(events, {
    eventId: `${narrativeId}:phase:${phase}`,
    kind: phase === "landed" ? "change_landed" : phase === "archived" ? "change_archived" : "change_phase",
    severity: phase === "landed" || phase === "archived" ? "success" : phase === "cancelled" ? "warn" : "info",
    title:
      phase === "landed"
        ? `Change 已合并 main：${changeId}`
        : phase === "archived"
          ? `Change 已归档：${changeId}`
          : `Change 阶段：${phase}`,
    body: `${title}${change.blueprint_id ? ` · 蓝图 ${change.blueprint_id}` : ""}`,
    evidence: [
      { kind: "phase", label: "phase", value: phase },
      ...(change.landed_sha ? [{ kind: "landed_sha", label: "landed_sha", value: change.landed_sha }] : []),
      ...(mdCounts ? [{ kind: "tasks", label: "任务进度", value: `${mdCounts.checked}/${mdCounts.total}` }] : []),
    ],
    refs,
    actor: "tide",
    source: "tide_change",
    sourceRef: changeId,
    occurredAt: msOf(change.updated_at, ms),
    meta: { changeId, phase, blueprintId: change.blueprint_id ?? null },
  });
  if (verify) {
    const b = verify.bundle;
    const vid = b.bundleId || b.commit || b.executedAt || verify.file;
    addEvent(events, {
      eventId: `${narrativeId}:verify:${vid}`,
      kind: "verify_evidence",
      severity: b.verdict === "fail" ? "error" : "success",
      title: "验证证据包已生成",
      body: b.summary ? truncate(b.summary, 400) : "verify-evidence bundle recorded",
      evidence: [
        { kind: "verify_bundle", label: "bundle", value: verify.file },
        { kind: "schema", label: "schema", value: b.schema ?? "unknown" },
        { kind: "commit", label: "commit", value: b.commit ?? b.commitSha ?? "unknown" },
        { kind: "scenarios", label: "scenarios", value: String(Array.isArray(b.scenarios) ? b.scenarios.length : 0) },
      ],
      refs: [...refs, `bundle:${verify.file}`],
      actor: "tide-verifier",
      source: "tide_change",
      sourceRef: `${changeId}:verify`,
      occurredAt: msOf(b.executedAt ?? b.generatedAt ?? change.updated_at, ms),
      meta: { changeId, bundle: verify.file, bundleId: b.bundleId ?? null },
    });
  }

  return applyProjection({
    narrativeStore,
    narrativeInput: {
      kind: "change",
      subjectId: changeId,
      space: null,
      title: `变更：${title}`,
      objective: truncate(change.intent || `Tide change ${changeId}`, 800),
      status,
      phase,
      summary: parts.join(" · "),
      nextAction: changeNextAction(phase),
      evidence,
      metadata: {
        changeId,
        blueprintId: change.blueprint_id ?? null,
        phase,
        landedSha: change.landed_sha ?? null,
        refs,
        tags: ["tide", "change", ...(change.blueprint_id ? [change.blueprint_id] : [])],
        hasVerifyBundle: Boolean(verify),
        sourceUpdatedAt: change.updated_at ?? null,
      },
      createdAt: change.created_at ?? ms,
      updatedAt: change.updated_at ?? ms,
    },
    events: [...events.values()],
    sink,
    syncTopic,
    now,
  });
}

// ── Facet work projector ────────────────────────────────────────────────────

function workStatus(task) {
  if (task.paused) return "paused";
  switch (task.state) {
    case "committed": return "completed";
    case "predicate_failed":
    case "abandoned":
    case "not_executed": return "blocked";
    default: return "active";
  }
}

function workNextAction(task) {
  if (task.paused) return "已暂停，确认后可 resume";
  switch (task.state) {
    case "pending": return "等待执行者领取";
    case "leased": return "已被领取，等待开始执行";
    case "working": return "执行中";
    case "produced": return "等待验收判定";
    case "committed": return "已完成";
    case "predicate_failed":
      // 环境失败（harness 没起来 / 额度墙 / 被取消 / worker 死掉）这轮根本没出验收结论，
      // 说成"验收未通过"会让人以为内容做出来被打回。状态词不变，话要说对。
      if (isEnvironmentFailureClass(task.stateReason) || isEnvironmentFailureClass(task.failureClass)) {
        return `执行环境失败（${task.failureClass || task.stateReason}），这轮没有验收结论，重排重试即可`;
      }
      return `验收未通过${task.stateReason ? `（${task.stateReason}）` : ""}，检查证据后重试或取消`;
    case "not_executed": return `未执行${task.stateReason ? `（${task.stateReason}）` : ""}，检查执行器或时间窗口`;
    case "abandoned": return "已取消";
    default: return "检查任务状态";
  }
}

export async function projectWorkNarrative({
  narrativeStore,
  task,
  records = null,
  sink = null,
  syncTopic = true,
  now = Date.now,
} = {}) {
  if (!task?.id) throw new Error("projectWorkNarrative requires task.id");
  const taskId = String(task.id);
  const narrativeId = narrativeIdFor("work", taskId);
  const ms = msNowOf(now);
  const title = String(task.card?.title || task.card?.id || taskId);
  const state = String(task.state ?? "pending");
  const status = workStatus(task);
  const createdAt = msOf(task.createdAt, ms);
  const updatedAt = msOf(task.updatedAt, createdAt);
  const runRecords = Array.isArray(records?.run) ? records.run : [];
  const settlementRecords = Array.isArray(records?.settlement) ? records.settlement : [];
  const goalLoop = task.card?.input?.goalLoop ?? null;
  const refs = [`work:${taskId}`, ...(goalLoop ? [`goal:${goalLoop.goalId}`] : [])];
  const lastRunAt = msOf(task.lastRunAt, null);

  const evidence = [];
  if (task.stateReason) evidence.push({ kind: "state_reason", label: "状态原因", value: task.stateReason });
  evidence.push({ kind: "work_state", label: "状态", value: `${state}${task.paused ? "（paused）" : ""}` });
  evidence.push({ kind: "runs", label: "运行次数", value: String(task.runs ?? 0) });
  if (task.card?.capabilitySet?.digest) {
    evidence.push({ kind: "capability_set", label: "能力集摘要", value: task.card.capabilitySet.digest });
  }
  if (task.evidence?.verdict) {
    evidence.push({ kind: "verdict", label: "验收结论", value: evidenceText(task.evidence.verdict) });
  }
  if (task.lastRunState) evidence.push({ kind: "last_run", label: "上次运行结果", value: task.lastRunState });

  const events = new Map();
  addEvent(events, {
    eventId: `${narrativeId}:declared`,
    kind: "work_declared",
    severity: "info",
    title: `工作声明：${title}`,
    body: truncate(goalLoop?.prompt || task.card?.input?.goal || task.card?.input?.prompt || "", 360),
    evidence: [
      { kind: "work_task", label: "taskId", value: taskId },
      { kind: "space", label: "space", value: task.space ?? "local" },
      { kind: "state", label: "state", value: state },
    ],
    refs,
    actor: "facet-work",
    source: "facet_work",
    sourceRef: taskId,
    occurredAt: createdAt,
    meta: { taskId, space: task.space ?? "local", goalLoop: goalLoop ? { goalId: goalLoop.goalId, round: goalLoop.round } : null },
  });
  addEvent(events, {
    eventId: `${narrativeId}:state:${state}:${task.stateReason || ""}:${updatedAt}`,
    kind: state === "committed" ? "work_committed" : state === "predicate_failed" ? (isEnvironmentFailureClass(task.stateReason) || isEnvironmentFailureClass(task.failureClass) ? "work_infra_failed" : "work_predicate_failed") : "work_state",
    severity: state === "committed" ? "success" : state === "predicate_failed" || state === "not_executed" || state === "abandoned" ? "warn" : "info",
    title: `工作状态：${state}${task.stateReason ? `（${task.stateReason}）` : ""}`,
    body: workNextAction(task),
    evidence: [
      { kind: "work_task", label: "taskId", value: taskId },
      { kind: "work_state", label: "state", value: state },
      { kind: "runs", label: "runs", value: String(task.runs ?? 0) },
      ...(task.lastRunState ? [{ kind: "last_run", label: "lastRunState", value: task.lastRunState }] : []),
      ...(task.evidence?.verdict ? [{ kind: "verdict", label: "verdict", value: evidenceText(task.evidence.verdict) }] : []),
    ],
    refs,
    actor: "facet-work",
    source: "facet_work",
    sourceRef: taskId,
    occurredAt: updatedAt,
    meta: { taskId, state, stateReason: task.stateReason ?? null, paused: Boolean(task.paused) },
  });
  for (const rec of runRecords) {
    const at = msOf(rec.at, updatedAt);
    addEvent(events, {
      eventId: `${narrativeId}:run:${rec.seq ?? at}`,
      kind: "work_run",
      severity: rec.state === "committed" || rec.verdict === "pass" ? "success" : "warn",
      title: `工作运行：${rec.state || rec.verdict || "unknown"}`,
      body: `executor=${rec.executor ?? "unknown"} verdict=${rec.verdict ?? "unknown"}`,
      evidence: [
        { kind: "work_run", label: "executor", value: rec.executor ?? "unknown" },
        { kind: "verdict", label: "verdict", value: evidenceText(rec.verdict ?? "unknown") },
      ],
      refs,
      actor: "facet-work",
      source: "facet_work",
      sourceRef: `${taskId}:run:${rec.seq ?? at}`,
      occurredAt: at,
      meta: { taskId, record: "run" },
    });
  }
  for (const rec of settlementRecords) {
    const at = msOf(rec.at, updatedAt);
    addEvent(events, {
      eventId: `${narrativeId}:settle:${rec.seq ?? at}`,
      kind: "work_settlement",
      severity: rec.state === "committed" ? "success" : "info",
      title: `工作结算：${rec.state || "unknown"}`,
      body: rec.reason ? `reason=${rec.reason}` : "",
      evidence: [
        { kind: "work_settlement", label: "state", value: rec.state ?? "unknown" },
        { kind: "reason", label: "reason", value: rec.reason ?? "—" },
      ],
      refs,
      actor: "facet-work",
      source: "facet_work",
      sourceRef: `${taskId}:settlement:${rec.seq ?? at}`,
      occurredAt: at,
      meta: { taskId, record: "settlement" },
    });
  }

  const summaryParts = [`状态 ${state}${task.paused ? "（暂停）" : ""}`];
  if (task.stateReason) summaryParts.push(`原因 ${task.stateReason}`);
  summaryParts.push(`运行 ${task.runs ?? 0} 次`);
  if (task.lastRunState) summaryParts.push(`上次 ${task.lastRunState}`);
  if (lastRunAt) summaryParts.push(`最近运行 ${new Date(lastRunAt).toISOString()}`);

  return applyProjection({
    narrativeStore,
    narrativeInput: {
      kind: "work",
      subjectId: taskId,
      space: task.space ?? null,
      title: `工作：${title}`,
      objective: truncate(goalLoop?.prompt || task.card?.input?.goal || task.card?.input?.prompt || "Facet work 任务", 800),
      status,
      phase: state,
      summary: summaryParts.join(" · "),
      nextAction: workNextAction(task),
      evidence,
      metadata: {
        taskId,
        state,
        stateReason: task.stateReason ?? null,
        runs: task.runs ?? 0,
        goalId: goalLoop?.goalId ?? null,
        goalRound: goalLoop?.round ?? null,
        refs,
        tags: ["facet-work", task.space ?? "local"],
        sourceUpdatedAt: updatedAt,
      },
      createdAt,
      updatedAt,
    },
    events: [...events.values()],
    sink,
    syncTopic,
    now,
  });
}

export async function projectWorkNarratives({
  narrativeStore,
  workStore,
  space = null,
  sinceMs = null,
  limit = 50,
  includeGoalTasks = false,
  sink = null,
  syncTopic = true,
  now = Date.now,
} = {}) {
  if (!workStore) return { count: 0, skipped: "work_store_unconfigured", results: [], errors: [] };
  const spaces = [];
  if (space) spaces.push(space);
  else {
    for (const sp of [process.env.FACET_WORK_SPACE || "local", "fleet", "local"]) {
      if (sp && !spaces.includes(sp)) spaces.push(sp);
    }
  }
  const all = [];
  const seen = new Set();
  for (const sp of spaces) {
    try {
      for (const task of workStore.listTasks(sp) ?? []) {
        if (!task?.id || seen.has(task.id)) continue;
        seen.add(task.id);
        all.push(task);
      }
    } catch (err) {
      return { count: 0, results: [], errors: [{ space: sp, error: String(err?.message ?? err) }] };
    }
  }
  const filtered = all
    .filter((t) => includeGoalTasks || !t?.card?.input?.goalLoop)
    .filter((t) => sinceMs === null || msOf(t.updatedAt, 0) >= sinceMs)
    .sort((a, b) => msOf(b.updatedAt, 0) - msOf(a.updatedAt, 0));
  const chosen = limit > 0 ? filtered.slice(0, limit) : filtered;
  const results = [];
  const errors = [];
  for (const task of chosen) {
    try {
      let records = null;
      if (typeof workStore.listRecords === "function") {
        try {
          records = {
            run: workStore.listRecords("run", { taskId: task.id }) ?? [],
            settlement: workStore.listRecords("settlement", { taskId: task.id }) ?? [],
          };
        } catch { /* records are best-effort */ }
      }
      results.push(await projectWorkNarrative({ narrativeStore, task, records, sink, syncTopic, now }));
    } catch (err) {
      errors.push({ taskId: task?.id ?? null, error: String(err?.message ?? err) });
    }
  }
  return { count: results.length, scanned: all.length, results, errors };
}

// ── Fleet steward duty projector ────────────────────────────────────────────

export function readFleetDutyReports({ reportsDir, limit = 40 } = {}) {
  if (!reportsDir) return [];
  let names = [];
  try {
    names = fs.readdirSync(reportsDir).filter((n) => n.endsWith(".json")).sort();
  } catch {
    return [];
  }
  const chosen = limit > 0 ? names.slice(-limit) : names;
  const out = [];
  for (const name of chosen) {
    try {
      const raw = fs.readFileSync(path.join(reportsDir, name), "utf8");
      const report = JSON.parse(raw);
      if (report?.schema !== "steward-duty-report/1" || !report.duty) continue;
      out.push({ name, report });
    } catch { /* skip unreadable report */ }
  }
  return out;
}

function fleetReportStatus(report) {
  const s = report?.verdict?.status;
  if (s === "healthy") return "healthy";
  if (s === "issue") return "issue";
  return "unknown";
}

export async function projectFleetDutyNarratives({
  narrativeStore,
  reportsDir = null,
  limit = 40,
  sink = null,
  syncTopic = true,
  now = Date.now,
} = {}) {
  const dir =
    reportsDir ||
    process.env.FACET_STEWARD_DUTY_REPORTS_DIR ||
    path.join(os.homedir(), ".facet", "data", "steward-duty", "reports");
  const reports = readFleetDutyReports({ reportsDir: dir, limit });
  if (!reports.length) return { count: 0, results: [], errors: [], reportsDir: dir };
  const byDuty = new Map();
  for (const item of reports) {
    const duty = String(item.report.duty);
    if (!byDuty.has(duty)) byDuty.set(duty, []);
    byDuty.get(duty).push(item);
  }
  const results = [];
  const errors = [];
  for (const [duty, items] of byDuty) {
    try {
      items.sort((a, b) => msOf(a.report.runAt, 0) - msOf(b.report.runAt, 0));
      const latest = items[items.length - 1];
      const lr = latest.report;
      const latestStatus = fleetReportStatus(lr);
      const output = lr.verdict?.output ?? null;
      const narrativeId = narrativeIdFor("fleet_duty", duty);
      const status = latestStatus === "healthy" ? "active" : latestStatus === "issue" ? "blocked" : "unknown";
      const evidence = [
        { kind: "duty_report", label: "最近报告", value: latest.name },
        { kind: "duty_status", label: "值守状态", value: latestStatus },
      ];
      if (output?.summary) evidence.push({ kind: "summary", label: "结论", value: truncate(output.summary, 300) });
      for (const e of (Array.isArray(output?.evidence) ? output.evidence : []).slice(0, 3)) {
        evidence.push({
          kind: "duty_evidence",
          label: String(e.command ?? "evidence").slice(0, 80),
          value: truncate(String(e.result ?? ""), 220),
        });
      }
      if (output?.needsUserDecision) evidence.push({ kind: "decision", label: "需要用户拍板", value: "true" });
      if (output?.escalate?.reason) evidence.push({ kind: "escalation", label: "升级原因", value: truncate(output.escalate.reason, 240) });

      const events = new Map();
      for (const item of items) {
        const r = item.report;
        const st = fleetReportStatus(r);
        const out = r.verdict?.output ?? null;
        const at = msOf(r.runAt, msNowOf(now));
        addEvent(events, {
          eventId: `${narrativeId}:report:${r.runAt || item.name}`,
          kind: "fleet_duty",
          severity: st === "healthy" ? "success" : st === "issue" ? "error" : "warn",
          title: `值守结果：${st}`,
          body: out?.summary ? truncate(out.summary, 500) : (r.verdict?.errors?.join("；") || "无有效值守结论"),
          evidence: [
            { kind: "duty_report", label: "report", value: item.name },
            ...(Array.isArray(out?.evidence) ? out.evidence.slice(0, 4).map((e) => ({
              kind: "duty_evidence",
              label: String(e.command ?? "evidence").slice(0, 80),
              value: truncate(String(e.result ?? ""), 240),
            })) : []),
            ...(out?.needsUserDecision ? [{ kind: "decision", label: "需要用户拍板", value: "true" }] : []),
            ...(out?.escalate?.reason ? [{ kind: "escalation", label: "升级原因", value: truncate(out.escalate.reason, 240) }] : []),
          ],
          refs: [`duty:${duty}`, `report:${item.name}`],
          actor: r.harness ? `steward:${r.harness}` : "steward-duty",
          source: "fleet_duty",
          sourceRef: item.name,
          occurredAt: at,
          meta: { duty, report: item.name, status: st, needsUserDecision: Boolean(out?.needsUserDecision) },
        });
      }

      const latestAt = msOf(lr.runAt, msNowOf(now));
      const needsDecision = Boolean(output?.needsUserDecision);
      const nextAction = needsDecision
        ? `需要用户拍板：${output?.escalate?.reason || output?.summary || "查看值守报告"}`
        : latestStatus === "issue"
          ? "处理值守 issue 并复跑一轮"
          : latestStatus === "unknown"
            ? "读取失败证据并复跑值守"
            : "按节奏继续值守";
      results.push(await applyProjection({
        narrativeStore,
        narrativeInput: {
          kind: "fleet_duty",
          subjectId: duty,
          space: "fleet",
          title: `值守：${lr.planned?.title || duty}`,
          objective: `Facet 主理人团队定时值守（${duty}），最近一轮 ${latest.name}`,
          status,
          phase: latestStatus,
          summary: `最近值守 ${lr.runAt || latest.name} · ${latestStatus}${output?.summary ? ` · ${truncate(output.summary, 240)}` : ""}`,
          nextAction,
          evidence,
          metadata: {
            duty,
            latestRunAt: lr.runAt ?? null,
            latestReport: latest.name,
            reportCount: items.length,
            needsUserDecision: needsDecision,
            ownerTeam: lr.planned?.ownerTeam ?? null,
            assignee: lr.planned?.assignee ?? null,
            refs: [`duty:${duty}`, `report:${latest.name}`],
            tags: ["fleet-duty", duty],
            sourceUpdatedAt: latestAt,
          },
          createdAt: msOf(items[0].report.runAt, latestAt),
          updatedAt: latestAt,
        },
        events: [...events.values()],
        sink,
        syncTopic,
        now,
      }));
    } catch (err) {
      errors.push({ duty, error: String(err?.message ?? err) });
    }
  }
  return { count: results.length, results, errors, reportsDir: dir };
}

// ── Combined sync entrypoint ────────────────────────────────────────────────

function topicAllowed(topics, kind) {
  if (topics === false || topics === null || topics === undefined) return false;
  if (Array.isArray(topics)) return topics.includes(kind);
  return true;
}

/**
 * Project authoritative sources into narratives and (when a Zhiyu sink is
 * reachable) sync each narrative to its long-lived topic. Every source is
 * optional; failures are reported per source instead of aborting the rest.
 */
export async function syncWorkNarratives({
  narrativeStore,
  goalStore = null,
  workStore = null,
  sink = null,
  env = process.env,
  now = Date.now,
  goals = true,
  changes = true,
  work = true,
  fleet = true,
  topics = true,
  goalId = null,
  goalSpace = null,
  goalStatus = null,
  changeIds = null,
  changePhases = null,
  includeArchivedChanges = false,
  changeLimit = 50,
  repoRoot = process.cwd(),
  workUrl = null,
  workSpace = null,
  workLimit = 50,
  workSinceMs = null,
  fleetDir = null,
  fleetLimit = 40,
  limit = null,
} = {}) {
  const started = Date.now();
  const out = {
    schema: WORK_NARRATIVE_SYNC_SCHEMA,
    goals: { count: 0, results: [], errors: [] },
    changes: { count: 0, results: [], errors: [] },
    work: { count: 0, results: [], errors: [] },
    fleet: { count: 0, results: [], errors: [] },
    topics: { enabled: topics !== false, linked: 0, errors: [], error: null },
    errors: [],
  };
  if (!narrativeStore) throw new Error("syncWorkNarratives requires narrativeStore");

  let sinkRef = sink;
  let ownSink = false;
  if (topics !== false && !sinkRef) {
    try {
      sinkRef = createNarrativeTopicSink({ env, now });
      ownSink = true;
    } catch (err) {
      out.topics.error = String(err?.message ?? err);
    }
  }

  const applyTopic = (kind) => topicAllowed(topics, kind) && Boolean(sinkRef);

  try {
    if (goals) {
      try {
        const runGoalSync = async () => {
          const gs = goalStore ?? createGoalLoopStore({ env });
          try {
            return await projectGoalNarratives({
              narrativeStore,
              goalStore: gs,
              space: goalSpace,
              status: goalStatus,
              goalId,
              sink: applyTopic("goal") ? sinkRef : null,
              syncTopic: applyTopic("goal"),
              now,
            });
          } finally {
            if (!goalStore) await gs.close?.();
          }
        };
        out.goals = await withProjectionDbRetry(runGoalSync);
      } catch (err) {
        out.goals.errors.push({ error: String(err?.message ?? err) });
      }
    }

    if (changes) {
      try {
        const loadChangeRows = async () => {
          const db = changes && typeof changes === "object" && !Array.isArray(changes) ? changes.db : undefined;
          let rows;
          if (Array.isArray(changes)) {
            rows = changes;
          } else if (Array.isArray(changes?.rows)) {
            rows = changes.rows;
          } else if (Array.isArray(changeIds) && changeIds.length) {
            rows = [];
            for (const id of changeIds) {
              const row = await getChange(id, { db });
              if (row) rows.push(row);
            }
          } else {
            const phases = Array.isArray(changePhases)
              ? changePhases
              : includeArchivedChanges
                ? null
                : ["draft", "planned", "executing", "verifying", "landing", "landed"];
            rows = await listChanges({ phases, db });
            rows.sort((a, b) => Number(b.updated_at ?? 0) - Number(a.updated_at ?? 0));
            const lim = Number(limit ?? changeLimit ?? 50);
            if (lim > 0) rows = rows.slice(0, lim);
          }
          return rows;
        };
        const rows = await withProjectionDbRetry(loadChangeRows);
        const results = [];
        const errors = [];
        for (const row of rows) {
          try {
            results.push(await projectChangeNarrative({
              narrativeStore,
              change: row,
              repoRoot,
              sink: applyTopic("change") ? sinkRef : null,
              syncTopic: applyTopic("change"),
              now,
            }));
          } catch (err) {
            errors.push({ changeId: row?.change_id ?? null, error: String(err?.message ?? err) });
          }
        }
        out.changes = { count: results.length, results, errors };
      } catch (err) {
        out.changes.errors.push({ error: String(err?.message ?? err) });
      }
    }

    if (work) {
      try {
        const url = workUrl || env.FACET_WORK_STORE_URL || null;
        const ws = workStore ?? (url ? createWorkStore({ url, backend: "postgres" }) : null);
        if (ws) {
          try {
            const res = await projectWorkNarratives({
              narrativeStore,
              workStore: ws,
              space: workSpace || env.FACET_WORK_SPACE || null,
              sinceMs: workSinceMs,
              limit: workLimit,
              sink: applyTopic("work") ? sinkRef : null,
              syncTopic: applyTopic("work"),
              now,
            });
            out.work = res;
          } finally {
            if (!workStore) ws.close?.();
          }
        } else {
          out.work = { count: 0, skipped: "work_store_unconfigured", results: [], errors: [] };
        }
      } catch (err) {
        out.work.errors.push({ error: String(err?.message ?? err) });
      }
    }

    if (fleet) {
      try {
        const res = await projectFleetDutyNarratives({
          narrativeStore,
          reportsDir: fleetDir || env.FACET_STEWARD_DUTY_REPORTS_DIR || null,
          limit: fleetLimit,
          sink: applyTopic("fleet_duty") ? sinkRef : null,
          syncTopic: applyTopic("fleet_duty"),
          now,
        });
        out.fleet = res;
      } catch (err) {
        out.fleet.errors.push({ error: String(err?.message ?? err) });
      }
    }
  } finally {
    if (ownSink && sinkRef) {
      try {
        await sinkRef.close?.();
      } catch { /* best-effort */ }
    }
  }

  for (const bucket of [out.goals, out.changes, out.work, out.fleet]) {
    for (const r of bucket.results ?? []) {
      if (r?.topic?.ok) out.topics.linked += 1;
      if (r?.topic && r.topic.ok === false) out.topics.errors.push({ narrativeId: r.narrativeId, error: r.topic.error });
    }
  }
  out.durationMs = Date.now() - started;
  return out;
}