// Deterministic tide gate (tide-v2-task-lease-acp-workers ③/6.1).
//
// The gate is the only lane allowed to turn a task into mergeable evidence. It
// runs machine checks, never an LLM judgement: CI status, acceptance probes,
// the file whitelist and openspec strict. `unknown` is its own verdict — it is
// never folded into `pass`. A conductor (merge authority) may only merge on a
// gate `pass` that names every check.
import { TASK_FIELDS } from "./tide-task-fields.js";

const CHECK_IDS = Object.freeze(["file-whitelist", "ci", "acceptance", "openspec"]);

function check(id, status, reason = null, evidence = null) {
  return { id, status, reason, evidence };
}

/**
 * Run the deterministic gate for one task.
 * probes:
 *   ci(task)            -> { status: "pass"|"fail"|"unknown", runId?, url? }
 *   acceptance(task)    -> [{ id?, status, evidence? }]
 *   openspecValidate(task) -> { status: "pass"|"fail"|"unknown", output? }
 * evidence.changedFiles -> string[] (relative repo paths)
 */
export async function runTideGate({ task, evidence = {}, probes = {} } = {}) {
  if (!task || typeof task !== "object") throw new Error("TIDE_GATE_TASK_REQUIRED");
  const checks = [];

  // 1) File whitelist — computed from the actual changed-file list. The field
  // name comes from tide-task-fields so the gate cannot read a spelling the
  // card/ledger no longer writes.
  const changed = evidence.changedFiles;
  const declared = task[TASK_FIELDS.fileWhitelist];
  const whitelist = Array.isArray(declared) ? declared : [];
  // A task bound to an open spec CHANGE (changeId set) has the change as its
  // scope: an implement-a-change legitimately spans files the change docs never
  // enumerate (types, locales, a deleted old module), so a file outside the
  // derived whitelist is `unknown` (cannot judge against a non-exhaustive list),
  // NOT `fail`. Convergence + CI + openspec judge the delivery; the gate must
  // not false-block real work for touching a file the docs didn't name.
  const changeBound = typeof task[TASK_FIELDS.changeId] === "string" && task[TASK_FIELDS.changeId].trim() !== "";
  if (!Array.isArray(changed)) {
    checks.push(check("file-whitelist", "unknown", "changedFiles not supplied — cannot judge the whitelist"));
  } else if (whitelist.length === 0) {
    checks.push(check("file-whitelist", "unknown", "task carries no file whitelist"));
  } else {
    const outside = changed.filter((f) => !whitelist.includes(f));
    if (outside.length === 0) {
      checks.push(check("file-whitelist", "pass", null, { changed }));
    } else if (changeBound) {
      checks.push(check("file-whitelist", "unknown", `change-bound task touched ${outside.length} path(s) outside the derived scope (not judged)`, { outside }));
    } else {
      checks.push(check("file-whitelist", "fail", `files outside whitelist: ${outside.join(", ")}`, { outside }));
    }
  }

  // 2) CI — a real run verdict, never "committed" or "local green".
  if (typeof probes.ci !== "function") {
    checks.push(check("ci", "unknown", "CI probe not wired"));
  } else {
    const r = await probes.ci(task);
    const status = r?.status === "pass" || r?.status === "fail" ? r.status : "unknown";
    checks.push(check("ci", status, status === "pass" ? null : (r?.reason ?? "CI verdict unavailable"), r ?? null));
  }

  // 3) Acceptance — every criterion must be pass; no probe = unknown.
  if (typeof probes.acceptance !== "function") {
    checks.push(check("acceptance", "unknown", "acceptance probe not wired"));
  } else {
    const items = await probes.acceptance(task);
    if (!Array.isArray(items) || items.length === 0) {
      checks.push(check("acceptance", "unknown", "acceptance probe returned no verdicts"));
    } else {
      const bad = items.filter((i) => i?.status !== "pass");
      const failCount = bad.filter((i) => i?.status === "fail").length;
      checks.push(bad.length === 0
        ? check("acceptance", "pass", null, { items })
        : check("acceptance", failCount > 0 ? "fail" : "unknown",
          `${bad.length} acceptance item(s) not pass: ${bad.map((i) => i?.id ?? "(unnamed)").join(", ")}`, { items }));
    }
  }

  // 4) openspec strict — the change's own contract still validates.
  if (typeof probes.openspecValidate !== "function") {
    checks.push(check("openspec", "unknown", "openspec strict probe not wired"));
  } else {
    const r = await probes.openspecValidate(task);
    const status = r?.status === "pass" || r?.status === "fail" ? r.status : "unknown";
    checks.push(check("openspec", status, status === "pass" ? null : (r?.reason ?? "strict verdict unavailable"), r ?? null));
  }

  const anyFail = checks.some((c) => c.status === "fail");
  const anyUnknown = checks.some((c) => c.status === "unknown");
  const verdict = anyFail ? "block" : anyUnknown ? "unknown" : "pass";
  return {
    ok: verdict === "pass",
    verdict,
    checks,
    missing: checks.filter((c) => c.status !== "pass").map((c) => c.id),
    taskId: task.taskId ?? null,
  };
}

/**
 * Merge admission: only the conductor lane, only a full gate pass. Everything
 * else names the missing evidence instead of silently merging.
 */
export function assertMergeAllowed({ gate, runtimePreset = "conductor" } = {}) {
  if (runtimePreset !== "conductor") {
    return { ok: false, code: "MERGE_REQUIRES_CONDUCTOR", error: `runtime preset '${runtimePreset}' cannot merge; conductor is the only merge gate` };
  }
  if (!gate || gate.verdict !== "pass") {
    return {
      ok: false,
      code: "MERGE_GATE_NOT_PASS",
      error: `merge requires a full gate pass (verdict=${gate?.verdict ?? "missing"})`,
      missing: gate?.missing ?? CHECK_IDS,
    };
  }
  if (Array.isArray(gate.checks) && gate.checks.some((c) => c.status !== "pass")) {
    return { ok: false, code: "MERGE_GATE_NOT_PASS", error: "gate carries a non-pass check", missing: gate.missing };
  }
  return { ok: true };
}

export { CHECK_IDS as TIDE_GATE_CHECKS };

/**
 * The only merge entry the conductor lane may call. It refuses before touching
 * the merge function when the lane or the gate is wrong, so a blocked gate
 * cannot be bypassed by calling merge directly.
 */
export async function mergeTideTask({ task, gate, runtimePreset = "conductor", merge } = {}) {
  const admission = assertMergeAllowed({ gate, runtimePreset });
  if (!admission.ok) return { merged: false, ...admission };
  if (typeof merge !== "function") throw new Error("TIDE_MERGE_FN_REQUIRED");
  const result = await merge(task);
  return { merged: true, code: "MERGED", result, gate };
}

/**
 * Review/verify must be a separate attempt on the gate lane. An implementation
 * session can never write its own review verdict.
 */
export function assertReviewAttempt({ implementationAttempt, reviewAttempt, runtimePreset = "gate" } = {}) {
  if (runtimePreset !== "gate") {
    return { ok: false, code: "REVIEW_REQUIRES_GATE_LANE", error: `runtime preset '${runtimePreset}' cannot write review verdicts` };
  }
  const impl = Number(implementationAttempt);
  const review = Number(reviewAttempt);
  if (!Number.isInteger(impl) || impl <= 0 || !Number.isInteger(review) || review <= 0) {
    return { ok: false, code: "REVIEW_ATTEMPT_REQUIRED", error: "both implementationAttempt and reviewAttempt must be positive integers" };
  }
  if (impl === review) {
    return {
      ok: false,
      code: "REVIEW_REQUIRES_SEPARATE_ATTEMPT",
      error: `review attempt ${review} is the implementation attempt; review must be its own attempt`,
    };
  }
  return { ok: true, implementationAttempt: impl, reviewAttempt: review };
}
