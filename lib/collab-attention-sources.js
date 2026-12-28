// ── Collab attention source collectors (collab-attention/1) ─────────────────
//
// Read-only adapters over the existing authoritative ledgers:
//   · Goal Loop paused goals with a decision packet
//   · Tide changes waiting in `landing` (merge/landing approval)
//   · fleet duty escalations already delivered into agent_messages (form=alert)
//   · proposed standard revisions (collab_standards)
//   · ADM training resource plans waiting for human approval (adm.resource_plan)
// No new ledger is created here; each collector turns one source row into the
// canonical attention item shape and reports its own failures so one flaky
// source never hides the others.

import { buildNarrativeUrl, normalizeAttentionItem } from "./collab-attention.js";

function iso(ms) {
  return Number.isFinite(Number(ms)) ? new Date(Number(ms)).toISOString() : null;
}

function parseMs(value, fallback = null) {
  if (value === null || value === undefined || value === "") return fallback;
  if (typeof value === "number") return Number.isFinite(value) ? Math.trunc(value) : fallback;
  const s = String(value).trim();
  if (/^-?\d+$/.test(s)) return Number(s);
  const d = Date.parse(s);
  return Number.isFinite(d) ? d : fallback;
}

function oneLine(text, max = 300) {
  return String(text ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

export function summarizeChangeIntent(intent) {
  let text = String(intent ?? "");
  text = text.replace(/^---\s*\n[\s\S]*?\n---\s*\n?/, "");
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const heading = lines.find((l) => l.startsWith("#"));
  const para = lines.find((l) => !l.startsWith("#") && !l.startsWith("-") && !l.startsWith("|"));
  const picked = heading ? heading.replace(/^#+\s*/, "") : para || lines[0] || "";
  return oneLine(picked, 320);
}

export function parseFleetDutyFromMessage(msg) {
  const refs = Array.isArray(msg?.refs) ? msg.refs : [];
  for (const ref of refs) {
    const s = String(ref ?? "");
    if (s.startsWith("duty:")) return s.slice("duty:".length).trim() || null;
  }
  const key = String(msg?.dedupeKey ?? "");
  const m = key.match(/^steward-duty:([^:]+):/);
  return m ? m[1] : null;
}

export function isFleetEscalationMessage(msg) {
  if (!msg || typeof msg !== "object") return false;
  if (msg.form !== "alert") return false;
  if (["resolved", "expired"].includes(msg.state)) return false;
  const key = String(msg.dedupeKey ?? "");
  if (key.startsWith("steward-duty:")) return true;
  if (msg.toKind === "agent" && msg.toId === "facet-steward-team/steward") return true;
  return Array.isArray(msg.refs) && msg.refs.some((r) => String(r).startsWith("duty:"));
}

export function attentionItemsFromGoals(goals = []) {
  const out = [];
  for (const goal of Array.isArray(goals) ? goals : []) {
    if (!goal || goal.status !== "paused" || !goal.decision) continue;
    const goalId = String(goal.goalId ?? goal.contract?.goalId ?? "").trim();
    if (!goalId) continue;
    const decision = goal.decision;
    const decisionAt = parseMs(decision.at, parseMs(goal.updatedAt, Date.now()));
    const title = oneLine(decision.title ?? goal.contract?.title ?? goalId, 200);
    const reason = oneLine(decision.reason ?? goal.pauseReason ?? "decision", 120);
    const itemId = `goal:${goalId}:decision:${reason}:${decisionAt}`;
    const narrativeId = `goal:${goalId}`;
    out.push(normalizeAttentionItem({
      itemId,
      kind: "goal_decision",
      title: `目标决策：${title}`,
      summary: oneLine(decision.summary ?? decision.note ?? `Goal ${goalId} 等待拍板`, 600),
      sourceRef: `goal:${goalId}`,
      sourceLink: buildNarrativeUrl(narrativeId),
      narrativeId,
      owner: decision.owner ?? goal.contract?.owner ?? null,
      priority: "high",
      createdAt: decisionAt,
      updatedAt: parseMs(goal.updatedAt, decisionAt),
      metadata: {
        goalId,
        reason,
        decisionAction: decision.action ?? "paused",
        decisionAt: decision.at ?? iso(decisionAt),
        goalStatus: goal.status,
      },
    }, { now: decisionAt }));
  }
  return out;
}

export function attentionItemsFromChanges(changes = []) {
  const out = [];
  for (const change of Array.isArray(changes) ? changes : []) {
    if (!change || change.phase !== "landing") continue;
    const changeId = String(change.change_id ?? change.changeId ?? "").trim();
    if (!changeId) continue;
    const updatedAt = parseMs(change.updated_at ?? change.updatedAt, Date.now());
    const summary = summarizeChangeIntent(change.intent) || `change ${changeId} 等待合并入 main`;
    const narrativeId = `change:${changeId}`;
    out.push(normalizeAttentionItem({
      itemId: `tide:${changeId}:landing`,
      kind: "tide_landing_approval",
      title: `落地审批：${changeId}`,
      summary,
      sourceRef: `tide:change:${changeId}`,
      sourceLink: buildNarrativeUrl(narrativeId),
      narrativeId,
      owner: change.owner ?? null,
      priority: "high",
      createdAt: updatedAt,
      updatedAt,
      metadata: {
        changeId,
        phase: change.phase,
        landedSha: change.landed_sha ?? change.landedSha ?? null,
        blueprintId: change.blueprint_id ?? change.blueprintId ?? null,
      },
    }, { now: updatedAt }));
  }
  return out;
}

export function attentionItemsFromFleetMessages(messages = []) {
  const out = [];
  for (const msg of Array.isArray(messages) ? messages : []) {
    if (!isFleetEscalationMessage(msg)) continue;
    const messageId = String(msg.id ?? "").trim();
    if (!messageId) continue;
    const duty = parseFleetDutyFromMessage(msg) ?? "steward-duty";
    const narrativeId = `fleet:${duty}`;
    const createdAt = parseMs(msg.createdAt ?? msg.created_at, Date.now());
    const dueAt = parseMs(msg.dueAt ?? msg.due_at, null);
    const owner = msg.toKind && msg.toId ? `${msg.toKind}:${msg.toId}` : "agent:facet-steward-team/steward";
    const refs = Array.isArray(msg.refs) ? msg.refs : [];
    out.push(normalizeAttentionItem({
      itemId: `fleet:${messageId}`,
      kind: "fleet_escalation",
      title: oneLine(msg.title, 260) || `值守升级：${duty}`,
      summary: oneLine(msg.body, 700) || `值守 ${duty} 需要拍板`,
      sourceRef: `agent_messages:${messageId}`,
      sourceLink: buildNarrativeUrl(narrativeId),
      narrativeId,
      owner,
      priority: ["low", "normal", "high", "urgent"].includes(msg.priority) ? msg.priority : "high",
      createdAt,
      updatedAt: parseMs(msg.updatedAt ?? msg.updated_at, createdAt),
      deadlineAt: dueAt,
      metadata: {
        agentMessageId: messageId,
        duty,
        dedupeKey: msg.dedupeKey ?? null,
        occurrences: Number(msg.occurrences ?? 1),
        messageState: msg.state ?? "open",
        refs,
      },
    }, { now: createdAt }));
  }
  return out;
}

export function attentionItemsFromRevisions(revisions = [], standardsById = new Map()) {
  const out = [];
  for (const revision of Array.isArray(revisions) ? revisions : []) {
    if (!revision || revision.status !== "proposed") continue;
    const revisionId = String(revision.revisionId ?? "").trim();
    const standardId = String(revision.standardId ?? "").trim();
    if (!revisionId || !standardId) continue;
    const standard = standardsById instanceof Map ? standardsById.get(standardId) : null;
    const submittedAt = parseMs(revision.submittedAt, Date.now());
    const narrativeId = `standard:${standardId}`;
    const versionLine = `${revision.baseVersion ?? "—"} → ${revision.proposedVersion ?? "—"}`;
    const title = revision.title ? `标准修订：${revision.title}` : `标准修订审批：${standardId}`;
    out.push(normalizeAttentionItem({
      itemId: `standard:${standardId}:revision:${revisionId}`,
      kind: "standard_revision",
      title: oneLine(title, 260),
      summary: oneLine(`${standardId} ${versionLine}${revision.reason ? ` · ${revision.reason}` : ""}`, 600),
      sourceRef: `collab_standards:revision:${revisionId}`,
      sourceLink: buildNarrativeUrl(narrativeId),
      narrativeId,
      owner: revision.owner ?? standard?.owner ?? null,
      priority: "normal",
      createdAt: submittedAt,
      updatedAt: parseMs(revision.decidedAt, submittedAt),
      metadata: {
        standardId,
        revisionId,
        baseVersion: revision.baseVersion ?? null,
        proposedVersion: revision.proposedVersion ?? null,
        submittedBy: revision.submittedBy ?? null,
        reason: revision.reason ?? null,
        standardOwner: standard?.owner ?? null,
        standardTitle: standard?.title ?? revision.title ?? null,
      },
    }, { now: submittedAt }));
  }
  return out;
}

/**
 * ADM training resource plans awaiting human approval (resource-plan/1).
 * Only `pending_approval` plans project into the queue; approving/rejecting
 * writes back to the plan ledger (see collab-attention-actions).
 */
export function attentionItemsFromAdmResourcePlans(plans = []) {
  const out = [];
  for (const plan of Array.isArray(plans) ? plans : []) {
    if (!plan || plan.status !== "pending_approval") continue;
    const planId = String(plan.planId ?? "").trim();
    if (!planId) continue;
    const itemId = `adm:plan:${planId}`;
    const narrativeId = `work:attention:${itemId}`;
    const submittedAt = parseMs(plan.submittedAt ?? plan.createdAt, Date.now());
    const dataset = plan.dataset && typeof plan.dataset === "object" ? plan.dataset : {};
    const estimate = plan.estimate && typeof plan.estimate === "object" ? plan.estimate : {};
    const cap = plan.cap && typeof plan.cap === "object" ? plan.cap : {};
    const gateKeys = plan.gate && typeof plan.gate === "object" ? Object.keys(plan.gate) : [];
    const title = plan.title ? `训练资源计划审批：${plan.title}` : `训练资源计划审批：${planId}`;
    const summary = [
      `dataset ${dataset.rows ?? "?"}/${dataset.minRequiredRows ?? "?"} 行`,
      `estimate ${estimate.gpuMinutes ?? "?"} GPU 分钟`,
      `cap ${cap.gpuMinutes ?? "?"} GPU 分钟`,
      `gate ${gateKeys.length ? gateKeys.join("+") : "?"}`,
      ...(estimate.costUsd !== undefined ? [`预估 $${estimate.costUsd}`] : []),
    ].join(" · ");
    out.push(normalizeAttentionItem({
      itemId,
      kind: "adm.resource_plan",
      title: oneLine(title, 260),
      summary: oneLine(summary, 600),
      sourceRef: `adm:resource-plan:${planId}`,
      sourceLink: buildNarrativeUrl(narrativeId),
      narrativeId,
      owner: plan.owner ?? null,
      priority: ["low", "normal", "high", "urgent"].includes(plan.priority) ? plan.priority : "high",
      createdAt: submittedAt,
      updatedAt: parseMs(plan.updatedAt, submittedAt),
      deadlineAt: parseMs(plan.deadlineAt, null),
      metadata: {
        planId,
        status: plan.status,
        owner: plan.owner ?? null,
        estimateGpuMinutes: estimate.gpuMinutes ?? null,
        capGpuMinutes: cap.gpuMinutes ?? null,
        estimateCostUsd: estimate.costUsd ?? null,
        datasetRows: dataset.rows ?? null,
        datasetMinRequiredRows: dataset.minRequiredRows ?? null,
        gate: plan.gate ?? null,
        planDigest: plan.digest ?? null,
      },
    }, { now: submittedAt }));
  }
  return out;
}

/**
 * Collect all derived source items. Dependencies are injected so tests and
 * routes share one implementation; a failing source is recorded in `errors`
 * and never aborts the remaining sources.
 */
export async function collectAttentionSources({
  goalStore = null,
  goalStatus = "paused",
  changes = null,
  standardsStore = null,
  agentMessageStore = null,
  admPlanStore = null,
  now = Date.now,
} = {}) {
  const out = {
    schema: "collab-attention-sources/1",
    items: [],
    errors: [],
    sources: { goal: 0, tide: 0, fleet: 0, standard: 0, adm: 0 },
  };
  if (goalStore && typeof goalStore.listGoals === "function") {
    try {
      const goals = await goalStore.listGoals({ status: goalStatus });
      const items = attentionItemsFromGoals(goals);
      out.sources.goal = items.length;
      out.items.push(...items);
    } catch (err) {
      out.errors.push({ source: "goal", error: String(err?.message ?? err).slice(0, 300) });
    }
  }
  if (changes) {
    try {
      const pending = typeof changes === "function" ? changes() : changes;
      const rows = Array.isArray(pending) ? pending : pending && typeof pending.then === "function" ? await pending : [];
      const items = attentionItemsFromChanges(rows);
      out.sources.tide = items.length;
      out.items.push(...items);
    } catch (err) {
      out.errors.push({ source: "tide", error: String(err?.message ?? err).slice(0, 300) });
    }
  }
  if (agentMessageStore && typeof agentMessageStore.listAll === "function") {
    try {
      const messages = agentMessageStore.listAll({ states: ["open", "acked", "answered"], limit: 500 });
      const items = attentionItemsFromFleetMessages(messages);
      out.sources.fleet = items.length;
      out.items.push(...items);
    } catch (err) {
      out.errors.push({ source: "fleet", error: String(err?.message ?? err).slice(0, 300) });
    }
  }
  if (standardsStore && typeof standardsStore.listRevisions === "function") {
    try {
      const [revisions, standards] = await Promise.all([
        standardsStore.listRevisions({ status: "proposed", limit: 500 }),
        typeof standardsStore.listStandards === "function"
          ? standardsStore.listStandards({ limit: 1000 })
          : Promise.resolve([]),
      ]);
      const map = new Map((Array.isArray(standards) ? standards : []).map((s) => [s.id, s]));
      const items = attentionItemsFromRevisions(revisions, map);
      out.sources.standard = items.length;
      out.items.push(...items);
    } catch (err) {
      out.errors.push({ source: "standard", error: String(err?.message ?? err).slice(0, 300) });
    }
  }
  if (admPlanStore) {
    try {
      const plans = typeof admPlanStore === "function"
        ? await admPlanStore()
        : typeof admPlanStore.listResourcePlans === "function"
          ? await admPlanStore.listResourcePlans({ status: "pending_approval" })
          : Array.isArray(admPlanStore)
            ? admPlanStore
            : [];
      const items = attentionItemsFromAdmResourcePlans(plans);
      out.sources.adm = items.length;
      out.items.push(...items);
    } catch (err) {
      out.errors.push({ source: "adm", error: String(err?.message ?? err).slice(0, 300) });
    }
  }
  return out;
}
