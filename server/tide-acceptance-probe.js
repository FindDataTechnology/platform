// ── Tide gate acceptance probe (wire-tide-gate-verdict-into-settle 3.1) ─────
//
// `runTideGate` asks for acceptance verdicts through `probes.acceptance(task)`
// and, until now, tests handed it a fake list. A fake proves the gate's
// aggregation and nothing about whether a task's declared criteria can be
// evaluated at all — "acceptance pass" would mean "a stub said pass".
//
// This module binds the gate to the REAL evaluator (`evaluateAcceptance`), so
// a passing acceptance check means the criteria were read against real files
// and real exit codes. The mapping is deliberately lossy in one direction
// only: `unknown` survives as `unknown` (never folded into pass or fail), and
// a judge criterion stays `unknown` because the gate lane supplies no judge
// (tide-gate.js header: machine checks, never an LLM judgement).

import { evaluateAcceptance } from "../packages/facet-acceptance/src/acceptance.js";
// The exit-code normalization is the gate's own (tide-gate.js 3.2): the
// collector that fills evidence.exitCode and the reader below must agree on
// what "not captured" means, so there is exactly one definition.
import { exitCodeOf } from "./tide-gate.js";
import { METRIC_ASSERTION_KIND } from "../lib/verify-metric-evidence.js";
import { evaluateVerifyAbility } from "../lib/verify-abilities.js";

/**
 * Build the `probes.acceptance` hook for one task run.
 *
 * `task` and `evidence` are bound at build time because the evidence belongs
 * to exactly one execution; the returned hook still accepts the task runTideGate
 * passes it (same object), so the wiring is a drop-in:
 *
 *   runTideGate({ task, evidence, probes: { acceptance: buildAcceptanceProbe(task, evidence), ... } })
 *
 * Returns `[{ id, status, evidence }]` with status ∈ pass | fail | unknown —
 * the gate's contract. A task that declared no criteria returns `[]`, which the
 * gate reports as "no verdicts" (unknown), never as a pass.
 */
export function buildAcceptanceProbe(task, evidence = {}, { browserRunner = null, treeDeclOf = null } = {}) {
  if (!task || typeof task !== "object") throw new Error("TIDE_ACCEPTANCE_PROBE_TASK_REQUIRED");

  return async function acceptanceProbe(hookTask = null) {
    const t = hookTask && typeof hookTask === "object" ? hookTask : task;
    // Card-snapshot criteria (frozen at dispatch) PLUS, when the caller hands
    // in a tree reader, the change's CURRENT declaration (active or archived
    // acceptance.yaml). A declaration added after the card was built otherwise
    // lands in a vacuum: the card keeps only its dispatch-time set and the
    // story scenario never gets its dotted id (measured 2026-12-11:
    // equip-proposer-product-blueprint's ac-pb-1/2, declared 21:05 in
    // cc2e52d8c but frozen out of the 17:49 card). Tree-wins on duplicate ids;
    // tree-only ids are appended, so nothing frozen is silently dropped.
    let declared = declaredAcceptance(t);
    if (typeof treeDeclOf === "function") {
      try {
        const extra = treeDeclOf(t);
        if (Array.isArray(extra) && extra.length > 0) {
          const byId = new Map(declared.map((d) => [d?.id, d]));
          for (const d of extra) if (d?.id != null) byId.set(d.id, d);
          declared = [...byId.values()];
        }
      } catch { /* a broken tree reader never invents criteria */ }
    }
    const facts = evaluatorEvidence(evidence);
    // browser-steps run through the browser capability domain (async, out of
    // process). Pre-resolve them into facts.browserSteps; the sync evaluator
    // reads only that map. No runner = they stay unresolved = unknown.
    if (typeof browserRunner === "function") {
      const { resolveBrowserAssertions } = await import("./browser-steps-probe.js");
      // ONE pass: the two faces (status map + evidence side map) come out of a
      // single broker call per assertion. Two resolves = two browser sessions
      // per step (measured 2026-12-14: same assertion ran twice).
      const { statuses, evidence: browserEvidence } = await resolveBrowserAssertions(declared, browserRunner);
      facts.facts.browserSteps = statuses;
      // Evidence side map (page + screenshot artifact paths) — rides next to the
      // status map so the evaluator contract is untouched but proof is carried.
      facts.facts.browserEvidence = browserEvidence;
    }
    // metric-assertion reads recorded metric evidence (verify-metric-evidence/1)
    // from the workspace: deterministic file/hash re-verification + freshness,
    // no live collector call and no LLM at gate time.
    const metricAssertions = {};
    for (const assertion of declared) {
      if (assertion?.kind !== METRIC_ASSERTION_KIND) continue;
      const key = assertion?.id ?? "(unnamed)";
      // Route through the verify ability registry so acceptance items execute
      // the same ability descriptor as CLI/board callers (no per-kind special
      // case baked into the evaluator).
      const check = evaluateVerifyAbility(METRIC_ASSERTION_KIND, {
        workspace: facts.facts.workspace,
        changeId: t.changeId ?? task.changeId ?? null,
        assertion,
        now: Date.now(),
      });
      metricAssertions[key] = { status: check.status, detail: check.detail, proof: check.proof ?? null, evidenceRel: check.evidenceRel ?? null, code: check.code ?? null };
    }
    if (Object.keys(metricAssertions).length > 0) facts.facts.metricAssertions = metricAssertions;
    // No judge, on purpose. `evaluateAcceptance` defaults `judge` to null, which
    // makes every llm-judged criterion `unknown` — the gate then refuses to
    // merge, which is the fail-closed answer for "nobody read the rubric".
    const result = evaluateAcceptance(declared, facts);
    return orderedVerdicts(declared, result, facts.facts.browserEvidence, facts.facts.metricAssertions);
  };
}

// A tide card carries its criteria at the top level (readTideTaskCard hoists
// them); a flow-stamped card carries them under `flow`. Read the one the card
// actually has rather than inventing a merge of the two.
function declaredAcceptance(task) {
  if (Array.isArray(task?.acceptance)) return task.acceptance;
  if (Array.isArray(task?.flow?.acceptance)) return task.flow.acceptance;
  return [];
}

// Normalize the gate's evidence ({changedFiles, output, exitCode, workspace})
// into the shape `evaluateAcceptance` reads. Its machine kinds read
// `facts.workspace` / `facts.exitCode`, `output`, `artifacts` and `success`;
// `changedFiles` rides along in facts so a future kind can read the same
// evidence without a second plumbing path.
function evaluatorEvidence(evidence) {
  const ev = evidence && typeof evidence === "object" ? evidence : {};
  const nestedFacts = ev.facts && typeof ev.facts === "object" ? ev.facts : {};
  // tide cards are the surface where `command-succeeds.target` is a REAL shell
  // command (story scenario declarations). Mark it here so the evaluator runs
  // it instead of reading the turn flag (task-flow keeps its action-name
  // meaning — see the facet-acceptance package's runCommand gate).
  const facts = { runCommand: true, ...nestedFacts };
  if (typeof ev.workspace === "string" && ev.workspace) facts.workspace = ev.workspace;
  const exitCode = exitCodeOf(ev.exitCode);
  if (exitCode !== null) facts.exitCode = exitCode;
  if (Array.isArray(ev.changedFiles)) facts.changedFiles = ev.changedFiles;

  return {
    artifacts: Array.isArray(ev.artifacts) ? ev.artifacts : [],
    // `command-succeeds` reads `success`, not an exit code. The gate's evidence
    // carries a real exit code, so a captured 0 IS the success signal here;
    // an explicit boolean always wins. No exit code = false, which is the
    // evaluator's existing "the turn did not end successfully" answer.
    success: typeof ev.success === "boolean" ? ev.success : exitCode !== null && exitCode === 0,
    state: typeof ev.state === "string" ? ev.state : null,
    output: typeof ev.output === "string" ? ev.output : "",
    facts,
  };
}

// `evaluateAcceptance` splits verdicts into machine[] and judged[]; this
// replays the same branch per declared criterion to put the verdicts back in
// declaration order, which is the order the task author reads them in.
function orderedVerdicts(declared, result, browserEvidence = null, metricAssertions = null) {
  const machine = Array.isArray(result?.machine) ? result.machine : [];
  const judged = Array.isArray(result?.judged) ? result.judged : [];
  let m = 0;
  let j = 0;
  return declared.map((assertion) => {
    const verdict = assertion?.kind === "llm-judged" ? judged[j++] : machine[m++];
    const item = toItem(assertion, verdict);
    // Attach the browser proof (page + screenshot paths) to its item.
    const proof = browserEvidence?.[item.id];
    if (proof?.evidence) item.evidence = { ...(item.evidence && typeof item.evidence === "object" ? item.evidence : {}), browser: proof.evidence };
    // Attach metric evidence proof (at/path/value/snapshot hash) so story-verdict
    // and the verify board can bind the scenario to a real, dated record.
    const metric = metricAssertions?.[item.id];
    if (metric) {
      const base = item.evidence && typeof item.evidence === "object" ? item.evidence : {};
      item.evidence = {
        ...base,
        ...(metric.proof ?? {}),
        ...(metric.proof?.path ? {} : metric.evidenceRel ? { path: metric.evidenceRel } : {}),
        detail: metric.detail ?? null,
        ...(typeof item.evidence === "string" ? { summary: item.evidence } : {}),
      };
    }
    return item;
  });
}

function toItem(assertion, verdict) {
  const outcome = verdict?.outcome;
  return {
    id: verdict?.id ?? assertion?.id ?? "(unnamed)",
    // Anything other than an explicit pass/fail is unknown: an unrun or
    // unrecognized check is never agreement.
    status: outcome === "pass" || outcome === "fail" ? outcome : "unknown",
    evidence: describe(assertion, outcome === "pass" || outcome === "fail" ? outcome : "unknown", verdict),
  };
}

// Human-readable "how this was verified" — what a reader needs to tell a real
// file read from a pass that came out of nowhere.
function describe(assertion, status, verdict) {
  const kind = typeof assertion?.kind === "string" ? assertion.kind : "unknown";
  const what = assertionText(kind, assertion);
  const suffix = status === "pass" ? "" : status === "fail" ? failReason(kind) : unknownReason(kind, verdict);
  return suffix ? `${what} (${suffix})` : what;
}

function assertionText(kind, assertion) {
  switch (kind) {
    case "file-contains":
      return `${kind} ${assertion?.target} contains ${JSON.stringify(assertion?.expect)}`;
    case "output-contains":
      return `${kind} ${JSON.stringify(assertion?.expect)}`;
    case "exit-code":
      return `${kind} expects ${JSON.stringify(assertion?.expect)}`;
    case "artifact-exists":
      return `${kind} ${assertion?.target}`;
    case "llm-judged":
      return `${kind} ${JSON.stringify(String(assertion?.rubric ?? ""))}`;
    case "browser-steps": {
      const n = Array.isArray(assertion?.steps) ? assertion.steps.length : 0;
      return `${kind} (${n} step${n === 1 ? "" : "s"}${assertion?.provider ? `, ${assertion.provider}` : ""})`;
    }
    case "metric-assertion":
      return `${kind} ${assertion?.metric} ${assertion?.op} ${assertion?.threshold}`;
    default:
      return kind;
  }
}

function failReason(kind) {
  switch (kind) {
    case "file-contains":
    case "output-contains":
      return "substring not found";
    case "exit-code":
      return "exit code differs";
    case "artifact-exists":
      return "artifact missing or empty";
    case "llm-judged":
      return "judge said no";
    case "browser-steps":
      return "a step failed or the page did not meet the assertion";
    case "metric-assertion":
      return "metric assertion failed or metric evidence is invalid/stale";
    default:
      return "";
  }
}

function unknownReason(kind, verdict) {
  switch (kind) {
    case "file-contains":
      return "not evaluated: file missing, unreadable, or outside workspace";
    case "exit-code":
      return "not evaluated: no exit code captured";
    case "llm-judged":
      // The evaluator's own reason ("no judge supplied") — the gate lane's
      // fail-closed path must say WHY it did not pass.
      return verdict?.reason ?? "not evaluated";
    case "browser-steps":
      return "not evaluated: no browser runner wired (broker unreachable or unconfigured)";
    case "metric-assertion":
      return "not evaluated: metric evidence missing or metric assertion invalid";
    default:
      return "not evaluated: unsupported assertion kind";
  }
}
