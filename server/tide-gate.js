// Deterministic tide gate (tide-v2-task-lease-acp-workers ③/6.1).
//
// The gate is the only lane allowed to turn a task into mergeable evidence. It
// runs machine checks, never an LLM judgement: CI status, acceptance probes,
// the file whitelist and openspec strict. `unknown` is its own verdict — it is
// never folded into `pass`. A conductor (merge authority) may only merge on a
// gate `pass` that names every check.
//
// ENFORCED vs [advisory] — the boundary, stated on both sides (wire-tide-gate
// 5.3). Three checks here are ENFORCED for every card: `ci`, `acceptance` and
// `openspec` — a non-pass fails the task, and `completeTask` in
// lib/wave-ledger.js will not write `done` without all four. `file-whitelist`
// is ENFORCED for a plain card (no changeId: outside paths fail), but ADVISORY
// for a change-bound card: outside paths are recorded in evidence.outside with
// a pass-with-note, never blocked. Measured 2026-12-11 (b5) over 34 gate
// evaluations: ci was unknown 34/34 (no bridge to the public mirror) and the
// change-bound whitelist was non-pass 33/34 — the implementation surface of a
// change cannot be pre-enumerated, so the four checks + convergence + tasks.md
// + tasks.md ticks judge delivery instead. The "交付纪律" paragraph in
// `buildTidePrompt` (server/tide-task-card.js) is [advisory] for BOTH cases: a
// worker may ignore it and the gate will not fail it. If a rule must bind the
// worker, it belongs in an ENFORCED check here — not in prompt prose; if it is
// only advice, it belongs in the prompt, not in a check.
//
// tide-dispatch-gaps D2 adds a FOURTH verdict: `env_gated_pending`. A card's
// tasks split into "machine-codeable" (this round can judge) and
// "environment-gated" (needs a real device / GitHub CI / a separate repo / real
// events). When every judgeable check passes and only that tail is unverified,
// the gate says `env_gated_pending`: NOT pass (the tail was never verified),
// NOT fail (nothing judged failed), NOT unknown (it did judge — it knows exactly
// what is left). The envelope stays open: codeable may advance, the tail stays
// unticked for the device round.
import { fileURLToPath } from "node:url";
import { TASK_FIELDS, TIDE_GATE_CHECKS } from "./tide-task-fields.js";
import { fileInWhitelist } from "./tide-convergence.js";
import { TASK_CLASS_KEYS, taskClassOf } from "./tide-task-card.js";

const CHECK_IDS = TIDE_GATE_CHECKS;

// A check status that SATISFIES its slot. `pass` is the ordinary word.
// `not_applicable` (tide-runtime-truth 1.1) is satisfied in exactly the same
// sense: for a remote-less repo the judge cannot exist, so "nobody judged" is
// not a missing verdict. It is deliberately NOT rewritten to `pass` on the
// wire — a reader must be able to tell the three words apart — and `unknown`
// never satisfies, so an unwired probe still holds the card back.
//
// One definition, three consumers: the gate's own verdict arithmetic, the
// ledger's ready→done admission (lib/wave-ledger.js) and the verifier evidence
// reader (server/tide-task-plan.js). They must not restate the rule.
export function gateCheckSatisfied(check) {
  return check?.status === "pass" || check?.status === "not_applicable";
}

// The complete verdict vocabulary. `env_gated_pending` is deliberately not
// "pass": the ledger's completeTask only accepts pass|fail|unknown, so a
// pending card cannot be written to `done` by construction.
export const TIDE_GATE_VERDICTS = Object.freeze(["pass", "block", "unknown", "env_gated_pending"]);
export const ENV_GATED_PENDING = "env_gated_pending";
// The one reason a cross-repo card may carry when only one side landed.
export const UNPAIRED_CROSS_REPO = "unpaired_cross_repo";

// ── Gate evidence contract (wire-tide-gate-verdict-into-settle 3.2) ────────
//
// ONE definition of what a gate run is fed. Three lanes used to carry their
// own copy of this mapping (dispatch, the acceptance probe, the chain probe),
// so "which files did the worktree show" could drift between the settle path
// and the probe that watches it. The collectors below are pure: the real git
// read is `probeDeliverable` (server/tide-convergence.js); these turn its
// result plus the turn result into the gate's evidence object.
//
// The shape (read by runTideGate and server/tide-acceptance-probe.js):
//   changedFiles  probeDeliverable().anyFiles — a REAL base-diff + untracked
//                 read, or null when the worktree was not read. null is not
//                 []: an unread worktree is "cannot judge", never "zero files".
//   workspace     the worktree root acceptance reads real files in
//   exitCode      the turn's real exit code, or null when not captured
//   output        the turn's text
//   artifacts     runner-reported artifacts
//   success       runner-reported success boolean, when it gave one

// Reasons that mean the worktree was actually read by probeDeliverable. A
// probe that never reached git ("no_cwd", "cwd_missing", "not_a_git_worktree",
// or a thrown error) must leave changedFiles absent.
export const WORKTREE_READ_REASONS = Object.freeze(["deliverable_observed", "no_deliverable", "base_unreadable"]);

/**
 * Changed paths (whitelist-UNfiltered) from a probeDeliverable() result, or
 * null when the worktree was not read. The gate compares every path against
 * the whitelist, so it needs `anyFiles`; `files` is already whitelist-filtered
 * and would make the check pass by construction.
 */
export function changedFilesFromDeliverable(deliverable) {
  if (!deliverable || typeof deliverable !== "object") return null;
  if (!WORKTREE_READ_REASONS.includes(String(deliverable.reason ?? ""))) return null;
  return Array.isArray(deliverable.anyFiles) ? deliverable.anyFiles.slice(0, 200) : null;
}

// Numeric exit codes only. `Number(null)` is 0 and `Number("")` is 0 — reading
// either as a clean exit would turn "not captured" into "passed".
export function exitCodeOf(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return null;
}

/**
 * Assemble the evidence object for one gate run. `result` is the runner's turn
 * result ({ text, exitCode, artifacts?, success? }); `deliverable` is the
 * probeDeliverable() observation for the same worktree; `cwd` is that worktree.
 */
export function collectGateEvidence({ result = null, deliverable = null, cwd = null } = {}) {
  const evidence = {
    changedFiles: changedFilesFromDeliverable(deliverable),
    workspace: typeof cwd === "string" && cwd ? cwd : null,
    exitCode: exitCodeOf(result?.exitCode),
    output: typeof result?.text === "string" ? result.text : "",
    artifacts: Array.isArray(result?.artifacts) ? result.artifacts : [],
  };
  // A runner that reports its own success boolean outranks a derived exit
  // code; omitting the field lets buildAcceptanceProbe derive it.
  if (typeof result?.success === "boolean") evidence.success = result.success;
  return evidence;
}

function check(id, status, reason = null, evidence = null) {
  return { id, status, reason, evidence };
}

/**
 * Split the acceptance verdicts by task class (D2: "acceptance 只验 codeable
 * 那部分"). An item whose id is a declared env-gated task id is evidence about
 * the DEVICE round, not about this round's codeable work:
 *
 *   · a `pass` on it means that tail happened to be verified after all;
 *   · anything else (fail / unknown / no verdict) leaves it `pending` — it must
 *     not fail the card, because the card never asked the worker to run it.
 *
 * Ids never named by the acceptance probe stay pending too: "no evidence" is
 * the definition of pending here, not "verified".
 */
function splitAcceptanceByClass(items, envGatedIds) {
  const envSet = new Set(envGatedIds);
  const codeable = [];
  const envItems = [];
  for (const item of items) {
    const id = item?.id == null ? "" : String(item.id);
    if (envSet.has(id)) envItems.push(item);
    else codeable.push(item);
  }
  const verified = envItems.filter((i) => i?.status === "pass").map((i) => String(i.id));
  const pending = envGatedIds.filter((id) => !verified.includes(id));
  return { codeable, envItems, verified, pending };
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
  // The card's own classification (D1 output). Absent = a plain single-scope
  // card: zero env-gated ids, so this gate behaves exactly as before.
  const cls = taskClassOf(task);
  const envGatedIds = cls && Array.isArray(cls[TASK_CLASS_KEYS.envGated]) ? cls[TASK_CLASS_KEYS.envGated] : [];

  // 1) File whitelist — computed from the actual changed-file list. The field
  // name comes from tide-task-fields so the gate cannot read a spelling the
  // card/ledger no longer writes.
  const changed = evidence.changedFiles;
  const declared = task[TASK_FIELDS.fileWhitelist];
  const whitelist = Array.isArray(declared) ? declared : [];
  // A task bound to an open spec CHANGE (changeId set) has the change as its
  // scope: an implement-a-change legitimately spans files the change docs never
  // enumerate (types, locales, a deleted old module). Measured 2026-12-11 (b5):
  // 33/34 change-bound evaluations were non-pass on this check alone, so a path
  // outside the derived whitelist is now a PASS with a note — evidence, not a
  // verdict. Convergence + CI + openspec judge the delivery. Plain cards keep
  // the exhaustive-whitelist rule (an outside path is a hard fail).
  const changeBound = typeof task[TASK_FIELDS.changeId] === "string" && task[TASK_FIELDS.changeId].trim() !== "";
  if (!Array.isArray(changed)) {
    checks.push(check("file-whitelist", "unknown", "changedFiles not supplied — cannot judge the whitelist"));
  } else if (whitelist.length === 0) {
    checks.push(check("file-whitelist", "unknown", "task carries no file whitelist"));
  } else {
    // Same matcher the convergence probe uses: a directory/`./` scope entry
    // covers its subtree. Plain `includes` treated `./` as matching only the
    // literal string './', so every real file read as outside the scope
    // (tide-turn-convergence 5.5, the false negative this fixes).
    const outside = changed.filter((f) => !fileInWhitelist(f, whitelist));
    if (outside.length === 0) {
      checks.push(check("file-whitelist", "pass", null, { changed }));
    } else if (changeBound) {
      checks.push(check("file-whitelist", "pass", `${outside.length} path(s) outside derived scope — recorded, not blocking`, { outside }));
    } else {
      checks.push(check("file-whitelist", "fail", `files outside whitelist: ${outside.join(", ")}`, { outside }));
    }
  }

  // 2) CI — a real run verdict, never "committed" or "local green".
  // `not_applicable` is a third answer the probe may hand back for a repo that
  // has no CI predicate source at all (tide-runtime-truth 1.1). Keep the word
  // by name: rewriting it to pass would fabricate a green, rewriting it to
  // unknown would pin a remote-less card forever.
  if (typeof probes.ci !== "function") {
    checks.push(check("ci", "unknown", "CI probe not wired"));
  } else {
    const r = await probes.ci(task);
    const status = r?.status === "pass" || r?.status === "fail" || r?.status === "not_applicable" ? r.status : "unknown";
    checks.push(check("ci", status, status === "pass" ? null : (r?.reason ?? "CI verdict unavailable"), r ?? null));
  }

  // 3) Acceptance — every CODEABLE criterion must be pass; no probe = unknown.
  // Env-gated criteria are excluded from this round's judgement (D2), so a
  // device-tail item cannot fail a card that was never asked to run it.
  if (typeof probes.acceptance !== "function") {
    checks.push(check("acceptance", "unknown", "acceptance probe not wired"));
  } else {
    const items = await probes.acceptance(task);
    const split = splitAcceptanceByClass(Array.isArray(items) ? items : [], envGatedIds);
    if (!Array.isArray(items) || items.length === 0) {
      checks.push(check("acceptance", "unknown", "acceptance probe returned no verdicts"));
    } else if (split.codeable.length === 0 && envGatedIds.length > 0) {
      // Only device-tail verdicts: nothing this round can judge is a pass, and
      // pretending "all codeable criteria passed" would be an empty green.
      checks.push(check("acceptance", "unknown",
        "acceptance carries only environment-gated criteria — nothing codeable to judge this round", { items, pending: split.pending }));
    } else {
      const bad = split.codeable.filter((i) => i?.status !== "pass");
      const failCount = bad.filter((i) => i?.status === "fail").length;
      checks.push(bad.length === 0
        ? check("acceptance", "pass", null, { items, codeable: split.codeable.map((i) => i?.id ?? null), pending: split.pending })
        : check("acceptance", failCount > 0 ? "fail" : "unknown",
          `${bad.length} acceptance item(s) not pass: ${bad.map((i) => i?.id ?? "(unnamed)").join(", ")}`, { items, codeable: split.codeable, pending: split.pending }));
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
  // not_applicable is judged-and-not-blocking: it neither fails nor muddies the
  // aggregate (only `unknown` does — "could not judge").
  let verdict = anyFail ? "block" : anyUnknown ? "unknown" : "pass";

  // D2: everything judgeable passed, but a device tail is still unverified.
  // The check results are untouched (all pass); the verdict is downgraded from
  // `pass` so no consumer can read this card as verified.
  let envGatedPending = null;
  if (envGatedIds.length > 0) {
    const acceptance = checks.find((c) => c.id === "acceptance");
    const pending = Array.isArray(acceptance?.evidence?.pending) ? acceptance.evidence.pending : [];
    const items = Array.isArray(acceptance?.evidence?.items) ? acceptance.evidence.items : [];
    envGatedPending = {
      taskIds: pending,
      count: pending.length,
      // Device-tail tasks that DID get a pass verdict (a real CI/device probe
      // ran them). Named so a reader can tell "verified elsewhere" from
      // "still owed a device round".
      verified: items.filter((i) => envGatedIds.includes(String(i?.id ?? "")) && i?.status === "pass").map((i) => String(i.id)),
    };
    if (verdict === "pass" && pending.length > 0) verdict = ENV_GATED_PENDING;
  }

  return {
    // `ok` is deliberately true only on `pass`: an env-gated tail is work the
    // gate did not verify, so it must never read as an unqualified success.
    ok: verdict === "pass",
    verdict,
    checks,
    // Satisfied checks are not missing. `not_applicable` is satisfied, but it
    // is named again in `inapplicable` instead of disappearing: "ci passed"
    // and "this repo has no ci to pass" are different facts, and a consumer
    // that needs the second one must not have to infer it from a shorter list.
    missing: checks.filter((c) => !gateCheckSatisfied(c)).map((c) => c.id),
    inapplicable: checks.filter((c) => c.status === "not_applicable").map((c) => c.id),
    envGatedPending,
    // What the codeable half earned this round (the exact thing a consumer may
    // advance on). False whenever any judged check did not pass.
    codeableVerified: verdict === "pass" || verdict === ENV_GATED_PENDING,
    taskId: task.taskId ?? null,
  };
}

/**
 * The one definition of "this verdict carries complete gate evidence": the
 * verdict is `pass` AND every required check id is present with a SATISFIED
 * status (`pass`, or `not_applicable` when the judge cannot exist — see
 * gateCheckSatisfied).
 *
 * Both lanes that may move a task forward ask this question — merge admission
 * here, and `completeTask` in lib/wave-ledger.js (which imports the same
 * TIDE_GATE_CHECKS ids). A `{verdict:"pass"}` object with no checks, or with
 * three of four, is NOT evidence: it is a claim that skipped the gate, and both
 * lanes must refuse it.
 */
export function gateEvidenceComplete(gate) {
  if (!gate || typeof gate !== "object") return false;
  if (gate.verdict !== "pass") return false;
  if (!Array.isArray(gate.checks) || gate.checks.length === 0) return false;
  const statusById = new Map();
  for (const c of gate.checks) {
    const id = typeof c?.id === "string" ? c.id : null;
    if (!id) return false;
    // A duplicate id is a conflict, and a conflict is never evidence: mark it
    // unknown so neither "last one wins" nor "first one wins" can manufacture a
    // pass out of two disagreeing verdicts.
    if (statusById.has(id)) statusById.set(id, "unknown");
    else statusById.set(id, c?.status ?? "unknown");
  }
  return CHECK_IDS.every((id) => gateCheckSatisfied({ status: statusById.get(id) }));
}

/**
 * Merge admission: only the conductor lane, only a full gate pass. Everything
 * else names the missing evidence instead of silently merging.
 *
 * `allowEnvGatedPending` (default OFF) is the conductor's explicit "advance the
 * codeable half, leave the device tail unticked" opt-in. Even then every CHECK
 * must still be pass — the only thing unverified is the env-gated task list, and
 * the admission names it. It never turns an env-gated task into a pass.
 */
export function assertMergeAllowed({ gate, runtimePreset = "conductor", allowEnvGatedPending = false } = {}) {
  if (runtimePreset !== "conductor") {
    return { ok: false, code: "MERGE_REQUIRES_CONDUCTOR", error: `runtime preset '${runtimePreset}' cannot merge; conductor is the only merge gate` };
  }
  const envPending = gate?.verdict === ENV_GATED_PENDING;
  if (envPending) {
    if (!allowEnvGatedPending) {
      return {
        ok: false,
        code: "MERGE_GATE_ENV_GATED_PENDING",
        error: `merge requires a full gate pass (verdict=${ENV_GATED_PENDING}: codeable verified, ${gate?.envGatedPending?.count ?? 0} environment-gated task(s) NOT verified)`,
        missing: gate?.envGatedPending?.taskIds ?? [],
        pending: gate?.envGatedPending?.taskIds ?? [],
      };
    }
    // env_gated_pending is never `pass`, so it cannot satisfy
    // gateEvidenceComplete — the "every check satisfied" half is checked here
    // directly (satisfied = pass | not_applicable, one definition).
    if (!Array.isArray(gate.checks) || gate.checks.length === 0 || gate.checks.some((c) => !gateCheckSatisfied(c))) {
      return { ok: false, code: "MERGE_GATE_NOT_PASS", error: "env_gated_pending but a check is not satisfied — codeable is not actually verified", missing: gate?.missing ?? [] };
    }
    return {
      ok: true,
      code: "MERGE_ALLOWED_ENV_GATED_PENDING",
      envGatedPending: gate?.envGatedPending?.taskIds ?? [],
      warning: "codeable verified; environment-gated tasks stay unticked for the device round — merging does not tick them",
    };
  }
  if (!gateEvidenceComplete(gate)) {
    return {
      ok: false,
      code: "MERGE_GATE_NOT_PASS",
      error: `merge requires a full gate pass naming all four checks (verdict=${gate?.verdict ?? "missing"})`,
      // Missing evidence is named by check id, not "something was wrong".
      missing: Array.isArray(gate?.checks) && gate.checks.length > 0
        ? CHECK_IDS.filter((id) => !gate.checks.some((c) => c?.id === id && gateCheckSatisfied(c)))
        : [...CHECK_IDS],
    };
  }
  return { ok: true };
}

export { CHECK_IDS as TIDE_GATE_CHECKS };

// ── Runtime truth: which code tree judged this card (tide-runtime-truth 1.2) ─
//
// G12 (2026-12-12): `tide` — the global shim — runs the INSTALLED esbuild
// bundle (dist/facet.js), where this module is inlined and a source-tree fix
// stays invisible until the package is rebuilt. `node scripts/tide.mjs …` and
// `node scripts/tide-run-backlog.mjs …` import the real modules under server/.
// The module URL is the one signal that survives the in-process path (argv[1]
// is tide.mjs there, so argv cannot tell which tree is answering). Pure on the
// URL so the predicate is pinned by tests; every foreign/unreadable URL reads
// `bundle` — the conservative answer that never claims source fixes are live.

export function codeOriginOf(moduleUrl) {
  if (typeof moduleUrl !== "string" || !moduleUrl.startsWith("file:")) return "bundle";
  let file;
  try {
    file = fileURLToPath(moduleUrl);
  } catch {
    return "bundle";
  }
  return /[/\\](?:server|scripts)[/\\][^/\\]+\.(?:js|mjs)$/.test(file) ? "source" : "bundle";
}

/** This module's own answer — the default `codeOrigin` of a gate event. */
export const TIDE_CODE_ORIGIN = codeOriginOf(import.meta.url);

function compactCheck(check) {
  const out = { id: check?.id ?? null, status: check?.status ?? "unknown", reason: check?.reason ?? null };
  // Keep machine evidence (acceptance items, browser artifact PATHS) so the
  // dashboard can show the verifier's proof shot; a base64 screenshot payload
  // must never enter the ledger, so `data` is dropped by compactEvidence.
  if (check?.evidence && typeof check.evidence === "object") out.evidence = compactEvidence(check.evidence);
  return out;
}

function compactEvidence(ev, depth = 0) {
  if (ev == null) return null;
  if (depth > 8) return null;
  // Arrays are containers, not nesting levels ({items:[{evidence:{browser:{artifacts:[…]}}}]}
  // needs 5 object levels before the artifact's own fields).
  if (Array.isArray(ev)) return ev.slice(0, 20).map((x) => compactEvidence(x, depth));
  if (typeof ev === "object") {
    const out = {};
    for (const [k, v] of Object.entries(ev)) {
      if (k === "data") continue; // base64 artifact payload — path/bytes survive
      out[k] = compactEvidence(v, depth + 1);
    }
    return out;
  }
  if (typeof ev === "string") return ev.length > 400 ? ev.slice(0, 400) : ev;
  return ev;
}

/**
 * What the gate judged, written to the append-only `task.gate` event.
 * `completeTask` overwrites evidence_ref with its gate summary, so this is the
 * only surviving copy of the evidence the gate actually saw. `codeOrigin`
 * names the tree that produced the verdict (`source` | `bundle`) so an audit
 * can tell a source-tree gate from the installed bundle (G12).
 */
export function gateEventDetail(gate, evidence = {}, byRole = "implementer", codeOrigin = TIDE_CODE_ORIGIN) {
  return {
    byRole,
    codeOrigin,
    verdict: gate.verdict,
    missing: gate.missing ?? [],
    checks: gate.checks.map(compactCheck),
    evidence: {
      changedFiles: Array.isArray(evidence.changedFiles) ? evidence.changedFiles.slice(0, 50) : null,
      exitCode: evidence.exitCode,
      workspace: evidence.workspace,
      output: typeof evidence.output === "string" ? evidence.output.slice(0, 300) : null,
    },
  };
}

// ── Cross-repo pairing (tide-dispatch-gaps D3 / 4.2) ────────────────────────
//
// A cross-repo change ("the pack lives in fleet-packs, the reader in paas-tide")
// is dispatched as one child card per repo sharing a `pairId`. Landing one side
// only MUST NOT read as completion: the other side is still missing, and a
// change that requires both to be in place would leave a temporarily red tree.
// So the parent is judged by a pairing gate, not by "some child passed".

function landedFlag(value) {
  if (value === true) return true;
  if (value === false || value == null) return false;
  if (typeof value === "object") {
    if (value.landed === true || value.pushed === true || value.merged === true) return true;
    const status = String(value.status ?? value.verdict ?? "").toLowerCase();
    return ["done", "pass", "pushed", "merged", "landed"].includes(status);
  }
  return false;
}

/**
 * Judge one cross-repo parent from its per-repo landing map.
 *
 *   repos:  [{ id, ... }]         the declared repos (D3)
 *   landed: { <repoId>: boolean | {status} }   what each child actually landed
 *
 *   -> { ok, verdict, reason, repos:[ids], landed:[ids], missing:[ids] }
 *
 * verdicts: `single_repo` (<=1 repo — the old behaviour, unchanged),
 * `paired` (every side landed), `pending` (nothing landed yet),
 * `blocked` (unpaired_cross_repo: some landed, some did not).
 */
export function evaluateCrossRepoPairing({ repos = [], landed = {} } = {}) {
  const ids = (Array.isArray(repos) ? repos : [])
    .map((r) => (typeof r === "string" ? r : r?.id))
    .filter((id) => typeof id === "string" && id.trim())
    .map((id) => id.trim());
  if (ids.length <= 1) {
    return { ok: true, verdict: "single_repo", reason: null, repos: ids, landed: ids, missing: [] };
  }
  const map = landed && typeof landed === "object" ? landed : {};
  const done = ids.filter((id) => landedFlag(map[id]));
  const missing = ids.filter((id) => !done.includes(id));
  if (missing.length === 0) {
    return { ok: true, verdict: "paired", reason: null, repos: ids, landed: done, missing: [] };
  }
  if (done.length === 0) {
    return { ok: false, verdict: "pending", reason: "no_repo_landed", repos: ids, landed: [], missing };
  }
  return {
    ok: false,
    verdict: "blocked",
    reason: UNPAIRED_CROSS_REPO,
    error: `${UNPAIRED_CROSS_REPO}: ${done.join(", ")} landed but ${missing.join(", ")} did not — a cross-repo change must land as a pair`,
    repos: ids,
    landed: done,
    missing,
  };
}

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
