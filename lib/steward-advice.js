// ── Steward advice: system tasks from real ledgers + evidence-bound advice ───
// (openspec: facet-steward-team, task 1.5 / blueprint story us-steward-advice)
//
// Pure function leaf module: touches no database, writes no ledger. The real
// runtime wiring (server routes / MCP) is a later change — this module owns
// the judgeable contract only.
//
// Four exported behaviours:
//   1. listSystemTasks       — turn real ledger reads into the owner-facing
//                              「今天有什么要我做」 list: pending owner decisions
//                              (`decision_items`, read via listDecisions) and
//                              running tasks (`fleet_runs`, status 'open', read
//                              via listRuns / listOpenRuns). Every item carries
//                              `id` + its provenance (ledger#id + fleet/member).
//                              Resolved decisions, deputy-routed decisions and
//                              closed runs are excluded; a row without an id is
//                              refused (never silently dropped). Missing or
//                              failed reads are said honestly ("读不到：原因");
//                              empty ledgers say 「暂无待拍板项 / 暂无运行中任务」.
//   2. buildAdvice           — an advice MUST carry traceable evidence (team /
//                              turn / week / decision / run … identifiers).
//                              Missing, placeholder, malformed or unknown-kind
//                              evidence is refused with 「证据不足以建议」 —
//                              never padded (不凑数). Optional `knownRefs`
//                              checks each ref against refs from the real
//                              ledger (可回查).
//   3. toDecisionProposal    — a change suggestion (add post / install team /
//                              change cadence …) only enters the existing owner
//                              decision queue as a `config-change` item
//                              (agent-fleet-decision-lane / owner-decision-queue,
//                              state 'open', detail.changes = pendingChanges) —
//                              reusing server/fleet-iteration.js's shape. Before
//                              the owner approves: zero changes land
//                              (applied:false, appliedChanges:[]). Option/evidence
//                              validation is delegated to buildDecisionItem
//                              (lib/steward-team-contract.js) so the 2–6 options
//                              + evidence rule is shared with the decision lane.
//   4. guardProposalApply    — gate landing behind the owner's actual decision
//                              (delegates to guardOwnerDecision): no decision /
//                              non-owner / reject / unknown choice → zero
//                              changes; owner approve → the pendingChanges are
//                              released in one action.
//
// Design notes that must survive edits:
//   - Ledger rows are the existing read-face shapes: deserialized decisions
//     {id, fleetId, memberId, question, options, severity, state, route,
//     submittedAt}; deserialized runs {runId, fleetId, rootMemberId,
//     rootSource, startedAt, status, turns} OR raw listOpenRuns rows
//     {run_id, fleet_id, root_member_id, root_source, started_at, turns}.
//   - A decision row with no `state` reads as 'open' and no `route` reads as
//     'owner' (the deserializer defaults); a run row with no `status` reads as
//     open (listOpenRuns hard-filters status='open').
//   - Evidence entries normalize to {kind, ref}; `kind` is optional, but when
//     given it must be one of EVIDENCE_KINDS. Placeholders like "TBD"/"暂无"
//     are not traceable and are refused.

import { buildDecisionItem, guardOwnerDecision } from "./steward-team-contract.js";

export const DECISION_LEDGER = "decision_items";
export const RUN_LEDGER = "fleet_runs";
export const READ_FACES = Object.freeze({
  [DECISION_LEDGER]: "listDecisions",
  [RUN_LEDGER]: "listRuns",
});

export const INSUFFICIENT_EVIDENCE = "证据不足以建议";
export const NO_PENDING_DECISIONS = "暂无待拍板项";
export const NO_RUNNING_TASKS = "暂无运行中任务";

export const EVIDENCE_KINDS = Object.freeze([
  "team",
  "turn",
  "week",
  "decision",
  "run",
  "plan",
  "post",
  "member",
  "report",
]);

export const PROPOSAL_QUEUE = Object.freeze({
  contract: "agent-fleet-decision-lane",
  entry: "owner-decision-queue",
  itemType: "config-change",
  state: "open",
});

export const DEFAULT_PROPOSAL_OPTIONS = Object.freeze([
  Object.freeze({ value: "approve", label: "批准" }),
  Object.freeze({ value: "reject", label: "驳回" }),
]);

export const MAX_ADVICE_CHARS = 2000;

// Refs that look like an identifier but point at nothing traceable.
const PLACEHOLDER_REFS = new Set([
  "",
  "-",
  "—",
  "--",
  "n/a",
  "na",
  "none",
  "null",
  "undefined",
  "tbd",
  "todo",
  "?",
  "？",
  "unknown",
  "待补",
  "待定",
  "暂无",
  "无",
]);

function str(value) {
  return typeof value === "string" ? value.trim() : "";
}

function finiteOrNull(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function errorReason(err) {
  if (typeof err === "string") return err.trim() || "未知原因";
  if (err && typeof err === "object") {
    const msg = str(err.message) || str(err.error) || str(err.reason);
    if (msg) return msg;
  }
  return "未知原因";
}

function emptyCounts() {
  return { pendingDecisions: 0, runningTasks: 0, skippedNotOpen: 0, skippedDelegated: 0, skippedNotRunning: 0 };
}

function unreadable(reason) {
  return {
    ok: true,
    readable: false,
    empty: null,
    answer: `读不到：${reason}`,
    reason,
    pendingDecisions: [],
    runningTasks: [],
    tasks: [],
    counts: emptyCounts(),
    sources: [],
    unread: [],
  };
}

// Accept either a bare rows array or the read face's wrapper object.
function extractRows(raw, keys) {
  if (Array.isArray(raw)) return { rows: raw };
  if (raw && typeof raw === "object") {
    for (const key of keys) {
      if (Array.isArray(raw[key])) return { rows: raw[key] };
    }
  }
  return { error: `expected an array or an object carrying ${keys.join("/")}` };
}

function normalizeDecisionRow(row, idx) {
  if (!row || typeof row !== "object" || Array.isArray(row)) {
    return { error: `decisions[${idx}] must be an object` };
  }
  const id = str(row.id);
  if (!id) {
    return { error: `decisions[${idx}] is missing id — a system task must carry id and provenance` };
  }
  const state = str(row.state) || "open";
  if (state !== "open") return { skipped: "notOpen" };
  const route = str(row.route) || "owner";
  if (route !== "owner") return { skipped: "delegated" };
  const question = str(row.question) || str(row.title);
  if (!question) {
    return { error: `decision "${id}" is missing question` };
  }
  const fleetId = str(row.fleetId) || str(row.fleet_id) || null;
  const memberId = str(row.memberId) || str(row.member_id) || null;
  return {
    item: {
      id,
      kind: "pending-decision",
      label: "待拍板",
      question,
      fleetId,
      memberId,
      severity: str(row.severity) || "normal",
      state: "open",
      route: "owner",
      submittedAt: row.submittedAt ?? row.submitted_at ?? null,
      source: { ledger: DECISION_LEDGER, read: READ_FACES[DECISION_LEDGER], fleetId, memberId },
      provenance: `${DECISION_LEDGER}#${id}`,
      evidence: [{ kind: "decision", ref: id }],
    },
  };
}

function normalizeRunRow(row, idx) {
  if (!row || typeof row !== "object" || Array.isArray(row)) {
    return { error: `runs[${idx}] must be an object` };
  }
  // listOpenRuns returns snake_case rows; listRuns returns deserialized camelCase.
  const id = str(row.runId) || str(row.run_id) || str(row.id);
  if (!id) {
    return { error: `runs[${idx}] is missing id — a system task must carry id and provenance` };
  }
  // listOpenRuns rows never carry `status` (the query hard-filters status='open').
  const status = str(row.status) || "open";
  if (status !== "open") return { skipped: "notRunning" };
  const fleetId = str(row.fleetId) || str(row.fleet_id) || null;
  const memberId = str(row.rootMemberId) || str(row.root_member_id) || str(row.memberId) || str(row.member_id) || null;
  const rootSource = str(row.rootSource) || str(row.root_source) || null;
  const startedAt = row.startedAt ?? row.started_at ?? null;
  const turns = finiteOrNull(row.turns) ?? 0;
  return {
    item: {
      id,
      kind: "running-task",
      label: "运行中任务",
      fleetId,
      memberId,
      rootSource,
      status: "running",
      ledgerState: "open",
      startedAt,
      turns,
      source: { ledger: RUN_LEDGER, read: READ_FACES[RUN_LEDGER], fleetId, memberId },
      provenance: `${RUN_LEDGER}#${id}`,
      evidence: [{ kind: "run", ref: id }],
    },
  };
}

function describeTask(item) {
  if (item.kind === "pending-decision") {
    return `- [${item.id}] ${item.question}（出处：${item.provenance}）`;
  }
  const scope = [item.fleetId, item.memberId].filter(Boolean).join("/") || "未标注团队";
  return `- [${item.id}] 运行中任务：${scope}（出处：${item.provenance}）`;
}

function formatTaskAnswer(pendingDecisions, runningTasks, unread) {
  const lines = [];
  if (pendingDecisions.length === 0) {
    lines.push(NO_PENDING_DECISIONS);
  } else {
    lines.push("待拍板项：");
    for (const item of pendingDecisions) lines.push(describeTask(item));
  }
  if (runningTasks.length === 0) {
    lines.push(NO_RUNNING_TASKS);
  } else {
    lines.push("运行中任务：");
    for (const item of runningTasks) lines.push(describeTask(item));
  }
  if (unread.length > 0) lines.push(`（未读取：${unread.join("、")}）`);
  return lines.join("\n");
}

/**
 * List the real system tasks: pending owner decisions + running tasks.
 *
 * Input: { decisions?, runs?, error? }
 *   decisions — `listDecisions` rows (array) or { decisions|items:[...] }.
 *               Only state 'open' and route 'owner' rows are pending for the
 *               owner; approved/rejected/expired and deputy-routed rows are
 *               skipped and counted.
 *   runs      — `listRuns` / `listOpenRuns` rows (array) or { runs|items:[...] }.
 *               Only status 'open' (or a raw listOpenRuns row with no status)
 *               is an in-flight task; closed runs are skipped and counted.
 *   error     — read failure (string / Error). Answer is 「读不到：<reason>」.
 *
 * Returns:
 *   • readable   → { ok:true, readable:true, empty, answer, pendingDecisions,
 *                    runningTasks, tasks, counts, sources, unread }
 *   • failure    → { ok:true, readable:false, empty:null, answer:"读不到：…",
 *                    reason, pendingDecisions:[], runningTasks:[], tasks:[],
 *                    counts, sources:[], unread:[] }
 *   • malformed  → { ok:false, error }
 */
export function listSystemTasks(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "listSystemTasks input must be an object carrying ledger reads" };
  }
  const errorInput = input.error;
  if (errorInput !== undefined && errorInput !== null && errorInput !== false) {
    return unreadable(errorReason(errorInput) || "台账读取失败");
  }

  const decisionsKeyPresent = input.decisions !== undefined && input.decisions !== null;
  const runsKeyPresent = input.runs !== undefined && input.runs !== null;
  if (!decisionsKeyPresent && !runsKeyPresent) {
    return unreadable("未提供台账读数（decisions / runs）");
  }

  let decisionRows = [];
  if (decisionsKeyPresent) {
    const got = extractRows(input.decisions, ["decisions", "items"]);
    if (got.error) return { ok: false, error: `decisions: ${got.error}` };
    decisionRows = got.rows;
  }
  let runRows = [];
  if (runsKeyPresent) {
    const got = extractRows(input.runs, ["runs", "items", "openRuns"]);
    if (got.error) return { ok: false, error: `runs: ${got.error}` };
    runRows = got.rows;
  }

  const counts = emptyCounts();
  const pendingDecisions = [];
  for (let i = 0; i < decisionRows.length; i += 1) {
    const res = normalizeDecisionRow(decisionRows[i], i);
    if (res.error) return { ok: false, error: res.error };
    if (res.skipped === "notOpen") {
      counts.skippedNotOpen += 1;
      continue;
    }
    if (res.skipped === "delegated") {
      counts.skippedDelegated += 1;
      continue;
    }
    pendingDecisions.push(res.item);
  }

  const runningTasks = [];
  for (let i = 0; i < runRows.length; i += 1) {
    const res = normalizeRunRow(runRows[i], i);
    if (res.error) return { ok: false, error: res.error };
    if (res.skipped === "notRunning") {
      counts.skippedNotRunning += 1;
      continue;
    }
    runningTasks.push(res.item);
  }

  counts.pendingDecisions = pendingDecisions.length;
  counts.runningTasks = runningTasks.length;

  const sources = [];
  const unread = [];
  if (decisionsKeyPresent) sources.push(DECISION_LEDGER);
  else unread.push(DECISION_LEDGER);
  if (runsKeyPresent) sources.push(RUN_LEDGER);
  else unread.push(RUN_LEDGER);

  return {
    ok: true,
    readable: true,
    empty: pendingDecisions.length === 0 && runningTasks.length === 0,
    answer: formatTaskAnswer(pendingDecisions, runningTasks, unread),
    pendingDecisions,
    runningTasks,
    tasks: [...pendingDecisions, ...runningTasks],
    counts,
    sources,
    unread,
  };
}

function insufficient(reason) {
  return {
    ok: false,
    status: "insufficient-evidence",
    message: INSUFFICIENT_EVIDENCE,
    error: INSUFFICIENT_EVIDENCE,
    reason,
    advice: null,
    evidence: [],
  };
}

function normalizeAdviceEvidence(evidence) {
  if (evidence === undefined || evidence === null) {
    return { error: "evidence is required — 建议必带可回查证据" };
  }
  const raw = Array.isArray(evidence) ? evidence : [evidence];
  if (raw.length === 0) {
    return { error: "evidence is required — 建议必带可回查证据" };
  }
  const out = [];
  for (let i = 0; i < raw.length; i += 1) {
    const entry = raw[i];
    let ref = "";
    let kind = null;
    if (typeof entry === "string") {
      ref = entry.trim();
    } else if (entry && typeof entry === "object" && !Array.isArray(entry)) {
      ref = str(entry.ref);
      if (entry.kind !== undefined && entry.kind !== null) {
        const k = str(entry.kind).toLowerCase();
        if (!k || !EVIDENCE_KINDS.includes(k)) {
          return { error: `evidence[${i}].kind must be one of ${EVIDENCE_KINDS.join(", ")} (got ${JSON.stringify(entry.kind)})` };
        }
        kind = k;
      }
    } else {
      return { error: `evidence[${i}] must be a non-empty string or { kind?, ref }` };
    }
    if (!ref) {
      return { error: `evidence[${i}] needs a non-empty ref` };
    }
    if (PLACEHOLDER_REFS.has(ref.toLowerCase())) {
      return { error: `evidence[${i}].ref is not traceable: ${JSON.stringify(ref)}` };
    }
    out.push({ kind, ref });
  }
  return { evidence: out };
}

function toKnownSet(knownRefs) {
  if (knownRefs === undefined || knownRefs === null) return null;
  const out = new Set();
  const add = (v) => {
    const s = str(v);
    if (s) out.add(s);
  };
  if (knownRefs instanceof Set) {
    for (const v of knownRefs) add(v);
    return out;
  }
  if (Array.isArray(knownRefs)) {
    for (const v of knownRefs) add(v);
    return out;
  }
  if (typeof knownRefs === "object") {
    for (const v of Object.values(knownRefs)) {
      if (Array.isArray(v)) for (const x of v) add(x);
      else add(v);
    }
    return out;
  }
  return null;
}

/**
 * Build an advice that MUST carry traceable evidence.
 *
 * Input: { topic?, text, evidence, knownRefs? }
 *   text       — non-empty string (alias: advice / suggestion / statement /
 *                summary), ≤2000 chars.
 *   evidence   — REQUIRED: non-empty string, { kind?, ref }, or a non-empty
 *                array of either. Every entry must be traceable: non-empty,
 *                not a placeholder ("TBD" / "暂无" / "?" …), and when `kind` is
 *                given it must be one of EVIDENCE_KINDS.
 *   knownRefs  — optional ledger refs (array/Set/object of arrays). When given,
 *                each evidence ref must be found in it (or as "kind:ref") —
 *                the 「可回查」 check.
 *
 * Returns:
 *   • advised  → { ok:true, status:"advised", traceable:true, advice:{topic?,
 *                  text, evidence:[{kind, ref}]}, evidence }
 *   • insufficient evidence → { ok:false, status:"insufficient-evidence",
 *                  message:"证据不足以建议", error:"证据不足以建议", reason,
 *                  advice:null, evidence:[] }
 *   • malformed input (not an object / missing text) → { ok:false,
 *                  status:"invalid-input", error }
 */
export function buildAdvice(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, status: "invalid-input", error: "advice input must be an object" };
  }
  const text = str(input.text) || str(input.advice) || str(input.suggestion) || str(input.statement) || str(input.summary);
  if (!text) {
    return { ok: false, status: "invalid-input", error: "advice text is required" };
  }
  if (text.length > MAX_ADVICE_CHARS) {
    return { ok: false, status: "invalid-input", error: `advice text exceeds ${MAX_ADVICE_CHARS} characters` };
  }

  const ev = normalizeAdviceEvidence(input.evidence);
  if (ev.error) return insufficient(ev.error);

  const known = toKnownSet(input.knownRefs !== undefined ? input.knownRefs : input.known);
  if (known) {
    for (const entry of ev.evidence) {
      const keyed = entry.kind ? `${entry.kind}:${entry.ref}` : null;
      if (!known.has(entry.ref) && !(keyed && known.has(keyed))) {
        return insufficient(`evidence ref not found in known ledger refs: ${entry.ref}`);
      }
    }
  }

  const topic = str(input.topic) || null;
  return {
    ok: true,
    status: "advised",
    message: "建议已附可回查证据",
    traceable: true,
    advice: {
      ...(topic ? { topic } : {}),
      text,
      evidence: ev.evidence,
    },
    evidence: ev.evidence,
  };
}

function nonEmptyChanges(changes) {
  if (Array.isArray(changes)) return changes.length > 0 ? changes : null;
  if (changes && typeof changes === "object") {
    return Object.keys(changes).length > 0 ? changes : null;
  }
  return null;
}

/**
 * Turn a change suggestion into an owner decision-queue proposal — ONLY.
 *
 * Input: { id?, fleetId?, target?, summary?, question?, changes, options?,
 *          evidence, severity?, recommendation?, proposedBy? }
 *   changes  — REQUIRED: non-empty object or array naming what would change
 *              (add post / install team / change cadence …).
 *   evidence — REQUIRED and traceable (same rule as buildAdvice).
 *   options  — optional; default approve/reject. When given, 2–6 structured
 *              { value, label } options (validated by buildDecisionItem).
 *   question — optional if summary is given; defaults to 「改动提议 · <summary>」.
 *
 * Returns:
 *   • queued → { ok:true, queued:true, applied:false, appliedChanges:[],
 *                pendingChanges, awaitsOwnerDecision:true, queue, decision,
 *                message } — the decision item has itemType 'config-change',
 *                state 'open', detail.changes = pendingChanges (the existing
 *                fleet-iteration shape). Nothing lands before approval.
 *   • insufficient evidence → { ok:false, status:"insufficient-evidence",
 *                message:"证据不足以建议", … }
 *   • invalid input / options / evidence → { ok:false, error }
 */
export function toDecisionProposal(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "proposal input must be an object" };
  }
  const summary = str(input.summary);
  const questionRaw = str(input.question);
  const question = (questionRaw || (summary ? `改动提议 · ${summary}` : "")).slice(0, 500);
  if (!question) {
    return { ok: false, error: "question (or summary) is required" };
  }

  const changes = nonEmptyChanges(input.changes);
  if (!changes) {
    return { ok: false, error: "changes must be a non-empty object or array — a change proposal must name what would change" };
  }

  const ev = normalizeAdviceEvidence(input.evidence);
  if (ev.error) return insufficient(ev.error);

  const options =
    input.options === undefined || input.options === null
      ? DEFAULT_PROPOSAL_OPTIONS.map((o) => ({ ...o }))
      : input.options;

  const built = buildDecisionItem({
    ...(str(input.id) ? { id: str(input.id) } : {}),
    question,
    options,
    evidence: ev.evidence,
    severity: input.severity,
    recommendation: input.recommendation,
  });
  if (!built.ok) return { ok: false, error: built.error };

  const decision = {
    ...built.item,
    itemType: PROPOSAL_QUEUE.itemType,
    state: PROPOSAL_QUEUE.state,
    queue: { contract: PROPOSAL_QUEUE.contract, entry: PROPOSAL_QUEUE.entry },
    detail: {
      summary: summary || question,
      changes,
      evidence: ev.evidence,
      kind: "steward-change-proposal",
      ...(str(input.proposedBy) ? { proposedBy: str(input.proposedBy) } : {}),
      ...(input.target !== undefined && input.target !== null ? { target: input.target } : {}),
    },
  };

  return {
    ok: true,
    queued: true,
    applied: false,
    appliedChanges: [],
    pendingChanges: changes,
    awaitsOwnerDecision: true,
    queue: { ...PROPOSAL_QUEUE },
    decision,
    message: "改动建议已入拍板队列；未获批准前团队配置与安装记录零变化",
  };
}

/**
 * Gate landing a queued change proposal behind the owner's actual decision.
 *
 * Input:
 *   proposal — the result of toDecisionProposal (or its `decision` item).
 *   decision — the owner's reply ({ by:"owner", kind:"approve"|"reject",
 *              choice?, note? }) or null/undefined when no decision exists.
 *
 * Returns:
 *   • no decision / owner reject / non-owner / unknown choice / invalid
 *     proposal → { ok:true|false, allowed:false, applied:false,
 *                  appliedChanges:[], actions:[], pendingChanges } — ZERO
 *                  changes land before an owner approval.
 *   • owner approve with a valid choice → { ok:true, decided:true,
 *                  allowed:true, applied:true, appliedChanges: pendingChanges,
 *                  pendingChanges:[], actions:[{ type:"apply-approved-change",
 *                  choice, changes }] }.
 */
export function guardProposalApply(proposal, decision) {
  const decisionItem =
    proposal && typeof proposal === "object" && !Array.isArray(proposal)
      ? (proposal.decision && typeof proposal.decision === "object" ? proposal.decision : proposal)
      : null;
  if (!decisionItem) {
    return {
      ok: false,
      decided: false,
      allowed: false,
      applied: false,
      appliedChanges: [],
      pendingChanges: [],
      actions: [],
      error: "proposal must carry a decision item",
    };
  }
  const pendingChanges = nonEmptyChanges(proposal.pendingChanges ?? decisionItem.detail?.changes) ?? [];
  const gated = guardOwnerDecision(decisionItem, decision);
  if (!gated.ok) {
    return { ...gated, applied: false, appliedChanges: [], pendingChanges };
  }
  if (!gated.allowed) {
    return { ...gated, applied: false, appliedChanges: [], pendingChanges };
  }
  return {
    ...gated,
    applied: true,
    appliedChanges: pendingChanges,
    pendingChanges: [],
    actions: [
      {
        type: "apply-approved-change",
        ...(gated.choice ? { choice: gated.choice } : {}),
        changes: pendingChanges,
      },
    ],
  };
}