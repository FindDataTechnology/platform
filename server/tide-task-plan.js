// ── Tide task plan (tide-task-plan-and-role-stages 1.1/3.1/3.2) ─────────────
//
// The machine-readable plan a `tide`-schema change carries: `tasks.yaml`. It is
// the ONLY dispatch input — the checklist in tasks.md is a human projection and
// MUST NOT decide delivery (that was the "worker ticks a box" hole this change
// closes).
//
// Shape (design D3):
//
//   tasks:
//     - id: 1.1                 # unique inside the plan; maps to tasks.md numbering
//       kind: implement|review|verify
//       role: tide-implementer|tide-reviewer|tide-verifier   # the claim role
//       change: <change-id>
//       repo: <path>            # optional here; the dispatcher fills the run repo
//       files: [<path/glob>...] # the card's file whitelist
//       acceptance: [{id, kind, target?, expect?, ...}]      # platform closed set
//                  # `command:` is accepted as a spelling of `target:` and
//                  # normalized at parse time (see `normalizeAcceptanceEntry`)
//       needs: [<task id>...]   # optional; review/verify are auto-chained
//       cls: codeable|env-gated
//       pack: <packId>          # optional per-card role pack (falls back to --pack)
//       agent: <preset>         # optional per-card pack agent (falls back to --agent)
//
// Two layers live here, both pure:
//   1. `validateTaskPlan` — the structural gate a plan must pass BEFORE dispatch
//      (unique ids, closed kind set, needs resolve, no cycles, acceptance is a
//      non-empty array of platform assertion kinds). Failing it refuses the
//      dispatch and names the task id + field; the D3 validator and the
//      dispatcher must never disagree, so there is exactly one implementation.
//   2. `resolveTaskNeeds` — the role-stage chain (design D4): a review task
//      waits for the change's implement tasks, a verify task waits for its
//      review tasks. A plan may omit `needs` on those rows; the chain is the
//      contract, not an author's memory.
//
// `mergeGateFor` is the merge-admission reading of the same rows: a change is
// mergeable only with three pieces of evidence — the implement task's
// deterministic gate `pass`, a `pass` review verdict, and a verify verdict that
// is `pass` or the explicit `env_gated_pending` tail. It never writes `done`;
// completion stays the gate's (server/tide-gate.js) alone.
//
// Pure by construction: no database, no process state. File reading is the one
// IO seam (`loadTaskPlanFile`) so a caller can feed a fixture string to the
// same validator a real dispatch uses.
import { readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import yaml from "js-yaml";
import { CARD_ASSERTION_KINDS } from "../packages/facet-acceptance/src/acceptance.js";
import { TIDE_GATE_CHECKS } from "./tide-task-fields.js";
import { KNOWN_HARNESSES, KNOWN_HARNESS_MODELS, harnessKnowsModel, canonicalHarness } from "../scripts/lib/harness-models.mjs";
// One definition of "this check satisfies its slot" — the same predicate the
// gate and the ledger use, so `tide admit` cannot disagree with them.
import { gateCheckSatisfied, ENV_GATED_PENDING } from "./tide-gate.js";
import { verifyEvidenceBundleInstructions } from "../lib/verify-evidence-bundle.js";
import { normalizeMetricOp } from "../lib/verify-metric-evidence.js";
// 判词页元信息（change 键 + ledger_ref）唯一来源：add-tide-memory-domains 1.3。
import { verdictPageMetaLine } from "../lib/tide-memory-domain.js";

// The THREE dispatchable kinds. `merge` exists on the ledger (a merge card is a
// task row) but is never authored in tasks.yaml — merging is a stewardship
// step, not a planned unit of work.
export const TASK_PLAN_KINDS = Object.freeze(["implement", "review", "verify"]);
// The ledger's kind vocabulary is wider by exactly `merge` (lib/wave-ledger.js
// imports this list so the two lanes cannot drift).
export const TASK_LEDGER_KINDS = Object.freeze([...TASK_PLAN_KINDS, "merge"]);
export const TASK_PLAN_CLASSES = Object.freeze(["codeable", "env-gated"]);
export const DEFAULT_ROLE_BY_KIND = Object.freeze({
  implement: "tide-implementer",
  review: "tide-reviewer",
  verify: "tide-verifier",
});

// The card-level wire names a plan card carries beside the base tide fields
// (source.tide.kind / .needs / .role). They are NOT in server/tide-task-fields.js
// because they never reach the gate's field vocabulary; the ledger, the
// dispatcher and the card builder all import them from here so a rename cannot
// leave one lane reading an old spelling.
export const TIDE_CARD_KIND_FIELD = "kind";
export const TIDE_CARD_NEEDS_FIELD = "needs";
export const TIDE_CARD_ROLE_FIELD = "role";
// Card-level pack binding (tide-plan-per-card-pack). A plan card may name its
// OWN role pack + pack agent so one wave can carry a blueprint pack's cards and
// an implementation pack's cards together. Both are OPTIONAL: absent means the
// run's `--pack`/`--agent` (the old path, unchanged — no default is written).
export const TIDE_CARD_PACK_FIELD = "pack";
export const TIDE_CARD_AGENT_FIELD = "agent";
export const TIDE_CARD_HARNESS_FIELD = "harness";

const ACCEPTANCE_KIND_SET = new Set(CARD_ASSERTION_KINDS);

/** One refused plan carries every violation, not just the first. */
export class TaskPlanError extends Error {
  constructor(message, errors = []) {
    super(message);
    this.name = "TaskPlanError";
    this.code = "TASK_PLAN_INVALID";
    this.errors = errors;
  }
}

// Plan-level judge batching (add-judge-batching): `review_verify: combined`
// folds the review + verify cards into one. Only that value is legal.
export const COMBINED_REVIEW_VERIFY = "combined";
export const COMBINED_JUDGE_TASK_ID = "review-verify";
export const DOCS_ONLY_AUTO_COMBINED = "docs-only auto-combined";
// tide-plan-judge-synthesis 1.1: the SAME combined card, produced for plans
// that declare no judge rows at all. Measured 2026-12-14 03:40 — 5 in-flight
// plans (add-wave-close-liveness, ledger-repo-repoint, tide-blueprint-change-impact,
// tide-budget-aware-ordering, tide-bundle-coherence-gate) carried implement
// cards and zero review/verify rows, so `tide admit` demanded evidence no card
// could ever file and four merge cards died with the same verbatim refusal.
// The old auto-combine only folded rows that already existed; this widens WHEN
// a combined judge card appears, never WHAT it is.
export const AUTO_SYNTHESIZED_JUDGE = "implement-only auto-synthesized";
export const SYNTHESIZED_JUDGE_ACCEPT_ID = "judge-openspec-strict";

/**
 * Does this plan need a judge card synthesized? True when it declares ≥1
 * implement card, every implement card is fully declared (non-empty file
 * whitelist — an incomplete card has nothing to judge, and synthesizing a
 * judge for it would invent evidence nobody owed), and it declares NO
 * review/verify row to batch.
 *
 * Deliberately does NOT require docs-only files: that whitelist was
 * add-judge-batching's narrow first step, and the dead merge cards above are
 * code plans. Docs-only plans with rows keep folding (DOCS_ONLY_AUTO_COMBINED).
 */
export function judgeSynthesisNeededOf(tasks = []) {
  const rows = Array.isArray(tasks) ? tasks : [];
  const implement = rows.filter((t) => t?.kind === "implement");
  if (implement.length === 0) return false;
  if (!implement.every((t) => Array.isArray(t.files) && t.files.length > 0)) return false;
  return !rows.some((t) => t?.kind === "review" || t?.kind === "verify");
}

/**
 * The acceptance a synthesized judge card carries when the plan authored none.
 *
 * Never return `[]`: a judge card with an empty acceptance list made
 * `buildTideTaskCard` throw on every launch attempt and the pump relaunched it
 * each tick — measured 2026-12-13 20:00, 1,643 crash attempts and 126KB of
 * stack traces for one change. The fallback is the one judgement that is true
 * of every change regardless of its files: the spec artifacts must validate.
 * It fires red on real data (an unknown or malformed change exits 1), so it is
 * a criterion and not a checkbox.
 */
export function synthesizedJudgeAcceptanceOf(change) {
  return [{
    id: SYNTHESIZED_JUDGE_ACCEPT_ID,
    kind: "command-succeeds",
    target: `npx openspec validate ${change} --strict`,
  }];
}

// Exactly the whitelist add-judge-batching allows for silent-ish (still reported)
// auto-combining: no source code, no scripts, no infra.
export function docsOnlyPlanOf(tasks = []) {
  const implement = Array.isArray(tasks) ? tasks.filter((t) => t?.kind === "implement") : [];
  if (implement.length === 0) return false;
  return implement.every((t) => Array.isArray(t.files) && t.files.length > 0 && t.files.every((f) =>
    /^openspec\/.*\.(?:md|yaml)$/.test(f) || /^product-blueprints\/[^/]+\.yaml$/.test(f)));
}

/** One source of truth for whether a plan batches its judge cards, and why. */
export function combinedPlanInfoOf(plan) {
  if (plan?.reviewVerify === COMBINED_REVIEW_VERIFY) {
    return { combined: true, explicit: true, synthesized: false, reason: "review_verify: combined" };
  }
  if (docsOnlyPlanOf(plan?.tasks)) {
    // Folding N judge rows into one card needs rows TO fold. A docs-only plan
    // that declares NO review/verify row used to synthesize a combined card
    // with an empty acceptance list, and buildTideTaskCard threw on every
    // launch attempt — measured 2026-12-13 20:00: tide-blueprint-change-impact
    // crash-looped once per pump tick (1643 launch attempts in the day's log,
    // 126KB of stack traces). No judges = nothing to fold; such a plan now
    // falls through to `judgeSynthesisNeededOf`, whose synthesized card always
    // carries a real, non-empty acceptance (never the crash-loop shape).
    const hasJudges = Array.isArray(plan?.tasks)
      && plan.tasks.some((t) => t?.kind === "review" || t?.kind === "verify");
    if (hasJudges) return { combined: true, explicit: false, synthesized: false, reason: DOCS_ONLY_AUTO_COMBINED };
  }
  if (judgeSynthesisNeededOf(plan?.tasks)) {
    return { combined: true, explicit: false, synthesized: true, reason: AUTO_SYNTHESIZED_JUDGE };
  }
  return { combined: false, explicit: false, synthesized: false, reason: null };
}

/**
 * The combined card owes TWO products in one settle: a reviewer verdict filed
 * via `tide review-state` and a verifier-grade `task.gate` filed via
 * `node scripts/tide-regate.mjs <taskId> --role verifier`. Both must land.
 */
export function combinedJudgePromptOf(
  change,
  openspecRoot,
  { note = null, row = null, dbPath = null, taskId = null, wave = "<wave>" } = {},
) {
  const id = row?.taskId ?? taskId ?? "<本卡任务 id（tide list 里这张卡的 id）>";
  const dbFlag = dbPath ? ` --db ${JSON.stringify(String(dbPath))}` : "";
  const inputs = Array.isArray(row?.inputs) ? row.inputs.filter((x) => typeof x === "string" && x.trim()) : [];
  return [
    `REVIEW + VERIFY OpenSpec change \`${change}\` in this working tree — COMBINED JUDGE card. One card, both products; neither alone counts.`,
    `Read ${openspecRoot}/changes/${change}/{proposal,design,tasks,specs} first — the delta Scenarios are the contract you judge against.`,
    ...(inputs.length ? [`Input evidence to CONSUME, then judge independently (do not just endorse it): ${inputs.map((x) => `\`${x}\``).join(", ")}`] : []),
    ...(note ? [``, `Operator note (constraints for THIS run — obey it):`, note] : []),
    ``,
    `REVIEWER FACE (write the verdict, not the code):`,
    `- 逐条对拍 specs/<capability>/spec.md 的 Requirement/Scenario 与 \`git diff\` 的实际改动；只认 diff 与测试输出，不认口述总结。`,
    `- 跑 tasks.md 声明的单文件测试，失败断言原文贴进 reasons；越界改动点名 文件:行号。`,
    `- ${verdictPageMetaLine(change, wave)}`,
    `- FINAL STEP 1（不落台账 = 判词没交卷）：\`tide review-state ${id} --verdict pass|fail --reasons "..."${dbFlag}\` —— 落成 wave_reviews 行，admit 的 \`:review\` 只认这一行；判不过用 --verdict fail 且 reasons 非空。`,
    ``,
    `VERIFIER FACE (file the verifier-grade gate from the SAME session):`,
    `- 跑验收判据的真实判定命令，报告命令原文与输出；本地绿不等于 CI 绿。`,
    ...verifyEvidenceBundleInstructions(change, openspecRoot, { taskId: row?.taskId ?? taskId ?? null }),
    `- FINAL STEP 2（不落台账 = verify 仍缺）：\`node scripts/tide-regate.mjs ${id} --role verifier${dbFlag}\` —— 重跑 gate 并落成 task.gate 的 byRole=verifier 证据；退出码 0=pass / 1=block / 2=unknown，原样报告。`,
    ``,
    `Hard rules: DO NOT edit feature code, DO NOT tick checkboxes, DO NOT git commit. A notes/ file is the only file you may add. Both ledger writes MUST succeed — a wave_reviews row without a verifier-grade task.gate (or vice versa) is an incomplete batch, not a pass.`,
  ].join("\n");
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function strList(value) {
  if (!Array.isArray(value)) return null;
  if (!value.every((v) => typeof v === "string" && v.trim())) return null;
  return value.map((v) => v.trim());
}

function error(code, taskId, field, message) {
  return { code, taskId: taskId ?? null, field, message };
}

/** Render the validator's errors as the one line a dispatcher refuses with. */
export function formatTaskPlanErrors(errors = []) {
  return errors
    .map((e) => `task ${e.taskId ?? "(plan)"} field ${e.field}: ${e.message}`)
    .join("; ");
}

/**
 * Normalize ONE acceptance entry to the card vocabulary the gate reads.
 *
 * A tasks.yaml card spells `command-succeeds` as `command:` — that is the field
 * card authors write (tpo 15 cards, mig61, pack-dashboard, ledger-repo-repoint),
 * because tasks.md names the command. But the transport into a card keeps
 * exactly `{id, kind, target, expect, rubric}` (server/run-card-bridge.js
 * criterionOf) and the evaluator runs `assertion.target`
 * (the facet-acceptance package's machineAssertionPasses) — so an entry that
 * only spells `command:` loses it at registration and command-succeeds then
 * silently judges the WORKER TURN's exit code instead of running anything
 * (measured 2026-12-12: tpo 1.1 failed two gate rounds on three command cards
 * whose commands all pass when run by hand).
 *
 * The identical normalization already exists on the acceptance.yaml path
 * (lib/story-evidence-decl.js:71-75, whose comment records the same symptom:
 * "measured 2026-12-11: acceptance evidence came back null"); this is the
 * tasks.yaml lane catching up. `command` is dropped after the move so a card
 * never carries two spellings of one thing; when both are present `target`
 * wins, because that is the field the evaluator reads.
 */
export function normalizeAcceptanceEntry(entry) {
  if (!isPlainObject(entry) || entry.command === undefined) return entry;
  const { command, ...rest } = entry;
  if (rest.target === undefined) rest.target = command;
  return rest;
}

/**
 * Find a value the parser swallowed a leading `!` from — by watching the parse.
 *
 * A criterion written `command: ! grep -q 'residue' f` is not a negated shell
 * line: in YAML `!` opens a TAG, so js-yaml consumes it and hands back
 * `grep -q 'residue' f` — the NEGATION IS GONE and the criterion INVERTS (it
 * then passes exactly when the residue is present). Measured 2026-12-12
 * against a correct lib/pack-dashboard-spec.js: unquoted → `fail`, quoted →
 * `pass`, while `sh -c '! grep …'` alone exits 0 — the fault is the YAML
 * spelling, not the shell dialect (openspec/changes/gate-command-shell-dialect/).
 *
 * The evidence exists only DURING parsing, so this asks the parser itself:
 * js-yaml reports every node it resolved to its `listener` hook, and a bare
 * `!` is the NON-SPECIFIC tag — it never survives into the result. Match the
 * observed tag instead of enumerating spellings in the text (two regex rounds
 * did, and each leaked: wrapped/flow, then `&anchor` / `? key`, while also
 * false-firing in comments, block scalars and wrapped quoted values).
 * Observing the parse covers every spelling — same line, wrapped, flow,
 * compact dash, quoted key, space before the colon, anchors, explicit keys,
 * multi-line scalars — and can never fire where no tag exists (a quoted
 * scalar, a block scalar, or a comment line is not a tag).
 *
 * A `!` followed by anything (`!Ref`, `!!str`, `!=`) is a DIFFERENT tag and is
 * not reported as `!`; `!=` is not even valid YAML here, so it keeps its own
 * `yaml_invalid` verdict. If js-yaml ever stops emitting `listener` events the
 * finder goes silent — and the refused-spelling test goes red before a card
 * inverts (that is the pin).
 *
 * @param {string} text raw tasks.yaml (or acceptance.yaml)
 * @returns {{line: number, source: string} | null} first swallowed `!`:
 *   1-based line carrying it and that line's trimmed source
 */
export function findUnquotedBangCommand(text) {
  const source = String(text ?? "");
  const open = [];
  let first = -1; // character offset of the FIRST swallowed `!`
  let fallbackLine = -1; // 0-based, used only if the text scan cannot place the tag
  try {
    yaml.load(source, {
      listener(event, state) {
        if (event === "open") {
          open.push(state.position);
          return;
        }
        const start = open.length > 0 ? open.pop() : -1;
        if (state.tag !== "!") return;
        const at = bangPosition(source, start);
        if (at >= 0 && (first < 0 || at < first)) first = at;
        if (at < 0 && first < 0 && fallbackLine < 0) fallbackLine = state.line;
      },
    });
  } catch {
    // Not valid YAML at all: the caller's own `yaml_invalid` verdict owns it.
    return null;
  }
  const lines = source.split(/\r?\n/);
  if (first >= 0) {
    const line = source.slice(0, first).split(/\r?\n/).length;
    return { line, source: lines[line - 1].trim() };
  }
  // A bare tag was seen but its offset could not be located: still fail closed.
  return fallbackLine >= 0 ? { line: fallbackLine + 1, source: (lines[fallbackLine] ?? "").trim() } : null;
}

/**
 * Position of the bare `!` tag at or after a node's start, skipping the
 * whitespace, comments and `&anchor` that may precede it. Returns -1 when the
 * node did not start with a tag we can locate in the text.
 */
function bangPosition(source, from) {
  let i = from < 0 ? 0 : from;
  while (i < source.length) {
    const c = source[i];
    if (c === " " || c === "\t" || c === "\n" || c === "\r") {
      i += 1;
    } else if (c === "#") {
      while (i < source.length && source[i] !== "\n") i += 1;
    } else if (c === "&") {
      i += 1;
      while (i < source.length && !/[\s,[\]{}]/.test(source[i])) i += 1;
    } else {
      return c === "!" ? i : -1;
    }
  }
  return -1;
}

/**
 * Parse YAML and normalize the raw plan into candidate tasks. Structural
 * violations that prevent normalization at all are raised immediately; the
 * field-level checks are collected by `validateTaskPlan` so a caller sees every
 * problem in one pass.
 */
export function normalizeTaskPlan(raw, { changeId = null } = {}) {
  const errors = [];
  if (!isPlainObject(raw)) {
    throw new TaskPlanError("tasks.yaml is not a mapping with a `tasks` array", [
      error("tasks_missing", null, "tasks", "the document must be a mapping with a non-empty `tasks` array"),
    ]);
  }
  const rawTasks = raw.tasks;
  if (!Array.isArray(rawTasks) || rawTasks.length === 0) {
    throw new TaskPlanError("tasks.yaml has no `tasks` array", [
      error("tasks_missing", null, "tasks", "`tasks` must be a non-empty array"),
    ]);
  }
  const reviewVerify = raw.review_verify ?? null;
  if (reviewVerify !== null && reviewVerify !== COMBINED_REVIEW_VERIFY) {
    errors.push(error("review_verify_invalid", null, "review_verify", "`review_verify`, when present, must be 'combined'"));
  }
  const tasks = rawTasks.map((item, index) => {
    if (!isPlainObject(item)) {
      errors.push(error("task_entry_invalid", null, `tasks[${index}]`, "each task must be a mapping"));
      return null;
    }
    const id = typeof item.id === "string" && item.id.trim() ? item.id.trim() : null;
    const kind = item.kind;
    const role = typeof item.role === "string" && item.role.trim() ? item.role.trim() : null;
    const declaredChange = typeof item.change === "string" && item.change.trim() ? item.change.trim() : null;
    const repo = typeof item.repo === "string" && item.repo.trim() ? item.repo.trim() : null;
    const files = item.files == null ? [] : strList(item.files);
    const acceptance = Array.isArray(item.acceptance) ? item.acceptance.map(normalizeAcceptanceEntry) : null;
    const needs = item.needs == null ? [] : strList(item.needs);
    const cls = item.cls == null ? "codeable" : item.cls;
    // Card-level pack binding: shape-only validation. Whether the pack EXISTS is
    // a runtime question (`facetChatArgs` reports it) — a plan validator must
    // not read the filesystem or the network.
    const pack = item.pack == null ? null : (typeof item.pack === "string" && item.pack.trim() ? item.pack.trim() : null);
    const agent = item.agent == null ? null : (typeof item.agent === "string" && item.agent.trim() ? item.agent.trim() : null);
    // Per-card harness (b7 00:06, tiering): large cards declare their harness.
    const harness = item.harness == null ? null : (typeof item.harness === "string" && item.harness.trim() ? item.harness.trim() : null);
    // Per-card model (user 2026-12-13, role prefs): declared next to the harness
    // so a card can pin the exact model without touching harness.json.
    const model = item.model == null ? null : (typeof item.model === "string" && item.model.trim() ? item.model.trim() : null);
    // Expedite level (user 2026-12-13): >0 expedites, 0 normal, <0 defers.
    // Shape-only: non-numeric is an error, not a silent 0.
    const priority = item.priority == null ? 0 : Number(item.priority);
    // Evidence paths the card MUST read before judging (b7 18:15: product
    // acceptance note consumed by the reviewer/verifier). Whitelisted here or
    // the field is silently dropped before any prompt can carry it.
    const inputs = item.inputs == null ? [] : strList(item.inputs);
    if (inputs === null) errors.push(error("inputs_invalid", id, "inputs", "inputs must be an array of non-empty strings"));
    if (!id) errors.push(error("id_required", null, `tasks[${index}].id`, "a task needs a non-empty string id"));
    if (!TASK_PLAN_KINDS.includes(kind)) {
      errors.push(error("kind_unknown", id, "kind", `'${kind ?? "(none)"}' is not one of ${TASK_PLAN_KINDS.join("|")}`));
    }
    if (files === null) errors.push(error("files_invalid", id, "files", "files must be an array of non-empty strings"));
    if (needs === null) errors.push(error("needs_invalid", id, "needs", "needs must be an array of task ids"));
    if (item.pack != null && pack === null) {
      errors.push(error("pack_invalid", id, "pack", "pack, when present, must be a non-empty string"));
    }
    if (item.agent != null && agent === null) {
      errors.push(error("agent_invalid", id, "agent", "agent, when present, must be a non-empty string"));
    }
    if (!TASK_PLAN_CLASSES.includes(cls)) {
      errors.push(error("cls_unknown", id, "cls", `'${cls}' is not one of ${TASK_PLAN_CLASSES.join("|")}`));
    }
    if (declaredChange && changeId && declaredChange !== changeId) {
      errors.push(error("change_mismatch", id, "change", `task declares change '${declaredChange}', plan is for '${changeId}'`));
    }
    // Five creation-time declarations the 2026-12-13 turn-timeout incident proved
    // are not optional (user: 「强制要求创建的时候带 priority 和难度预估…
    // 如果创建的时候通过 skill 或 md 文档让 acp 知道应该这样操作」):
    //   1. priority must be a number when present (the old comment claimed this
    //      error existed; it did not — NaN silently became a card field);
    //   2. an implement card must name at least one file — an empty whitelist
    //      means the gate has no scope to judge AND the tiering rule (files>=4 →
    //      claude) cannot see the card's real size (4 heavy cards starved there);
    //   3. a declared harness must be one we actually have spawn specs for —
    //      `facet chat --harness codex` with no adapter dies at spawn;
    //   4. a declared model must belong to the declared/pref harness family
    //      (fable-on-doubao = 1s deaths, measured twice this week);
    //   5. priority defaults to 0 explicitly — a missing field is a fact
    //      ("not expedited"), not an error, so old plans keep loading.
    if (item.priority != null && !Number.isFinite(priority)) {
      errors.push(error("priority_invalid", id, "priority", `priority '${item.priority}' is not a number (>0 expedites, 0 normal, <0 defers)`));
    }
    if (kind === "implement" && Array.isArray(files) && files.length === 0) {
      errors.push(error(
        "files_required",
        id,
        "files",
        "an implement card must declare at least one file/glob (empty whitelist = no judgeable scope AND the harness tiering cannot see the card's size — declare `harness:` explicitly if the card truly has no files)",
      ));
    }
    // Friendly spellings the plans already use (harness: claude) canonicalize
    // to their catalog id before the membership check — a rename must not turn
    // every existing plan into a false red (12-13: swapping the hand table for
    // the catalog-derived set did exactly that for one commit).
    if (harness !== null && !KNOWN_HARNESSES.includes(canonicalHarness(harness))) {
      errors.push(error("harness_unknown", id, "harness", `harness '${harness}' is not one of ${KNOWN_HARNESSES.join("|")}`));
    }
    if (harness !== null && model !== null && !harnessKnowsModel(harness, model)) {
      errors.push(error(
        "model_mismatch",
        id,
        "model",
        `model '${model}' is not in harness '${harness}'s known list (${KNOWN_HARNESS_MODELS[harness]?.priority.join("|") ?? "?"}) — a cross-family model name dies at session start`,
      ));
    }
    return {
      id,
      kind,
      role: role ?? (TASK_PLAN_KINDS.includes(kind) ? DEFAULT_ROLE_BY_KIND[kind] : null),
      change: declaredChange ?? changeId,
      repo,
      files: files ?? [],
      acceptance,
      needs: needs ?? [],
      cls,
      // Declared card-level pack binding, or null when the plan did not name
      // one — the dispatcher's fallback reads that null, it never re-defaults.
      pack,
      agent,
      harness,
      model,
      priority,
      inputs: inputs ?? [],
      // The rendered acceptance entries are validated by `validateAcceptance`.
      __index: index,
    };
  });
  const combined = combinedPlanInfoOf({ reviewVerify, tasks });
  return { tasks: tasks.filter(Boolean), errors, reviewVerify, ...combined };
}

/** Collect the acceptance violations for one task (id, non-empty list, kinds, per-entry ids). */
function validateAcceptance(task) {
  const errors = [];
  const list = task.acceptance;
  if (!Array.isArray(list) || list.length === 0) {
    errors.push(error("acceptance_required", task.id, "acceptance", "acceptance must be a non-empty array"));
    return errors;
  }
  const seen = new Set();
  list.forEach((item, i) => {
    if (!isPlainObject(item)) {
      errors.push(error("acceptance_entry_invalid", task.id, `acceptance[${i}]`, "each acceptance entry must be a mapping"));
      return;
    }
    const kind = item.kind;
    if (!ACCEPTANCE_KIND_SET.has(kind)) {
      errors.push(error("acceptance_kind_unknown", task.id, `acceptance[${i}].kind`, `'${kind ?? "(none)"}' is not a platform assertion kind`));
      return;
    }
    if (item.id != null) {
      if (typeof item.id !== "string" || !item.id.trim()) {
        errors.push(error("acceptance_id_invalid", task.id, `acceptance[${i}].id`, "an entry id, when present, must be a non-empty string"));
      } else if (seen.has(item.id)) {
        errors.push(error("acceptance_id_duplicate", task.id, `acceptance[${i}].id`, `duplicate entry id '${item.id}'`));
      } else {
        seen.add(item.id);
      }
    }
    // The evaluator's own preconditions, restated here so a plan cannot pass
    // validation and then read as `unknown` on every gate run.
    if (kind === "file-contains" || kind === "artifact-exists") {
      if (typeof item.target !== "string" || !item.target.trim()) {
        errors.push(error("acceptance_target_required", task.id, `acceptance[${i}].target`, `${kind} needs a target path`));
      }
    }
    // command-succeeds is only honest when it names the command to run. An
    // entry with neither spelling would fall through the evaluator's
    // `runCommand && target` branch onto the worker turn's success flag — the
    // exact "worker ticks a box" hole this plan format exists to close — so
    // the plan is refused at registration instead of passing for the wrong
    // reason later.
    if (kind === "command-succeeds" && (typeof item.target !== "string" || !item.target.trim())) {
      errors.push(error(
        "acceptance_target_required",
        task.id,
        `acceptance[${i}].target`,
        "command-succeeds needs the command to run — write it as `command:` (normalized to target) or `target:`; with neither the gate would judge the worker turn, not a command",
      ));
    }
    // timeoutMs is the only per-assertion budget the evaluator reads (default
    // 120_000). A non-positive / non-numeric value would be silently replaced
    // by the default, so refuse it at registration instead of pretending the
    // author's budget took effect.
    if (item.timeoutMs != null && !(Number.isFinite(Number(item.timeoutMs)) && Number(item.timeoutMs) > 0)) {
      errors.push(error(
        "acceptance_timeout_invalid",
        task.id,
        `acceptance[${i}].timeoutMs`,
        "timeoutMs, when present, must be a positive number of milliseconds",
      ));
    }
    if (kind === "file-contains" || kind === "output-contains") {
      if (typeof item.expect !== "string" || !item.expect.trim()) {
        errors.push(error("acceptance_expect_required", task.id, `acceptance[${i}].expect`, `${kind} needs a non-empty expect string`));
      }
    }
    if (kind === "exit-code" && !Number.isFinite(Number(item.expect))) {
      errors.push(error("acceptance_expect_required", task.id, `acceptance[${i}].expect`, "exit-code needs a numeric expect"));
    }
    if (kind === "browser-steps" && (!Array.isArray(item.steps) || item.steps.length === 0)) {
      errors.push(error("acceptance_steps_required", task.id, `acceptance[${i}].steps`, "browser-steps needs a non-empty steps array"));
    }
    if (kind === "metric-assertion") {
      if (!item.id || typeof item.id !== "string" || !item.id.trim()) {
        errors.push(error("acceptance_id_required", task.id, `acceptance[${i}].id`, "metric-assertion needs an id (the gate keys metric evidence by assertion id)"));
      }
      if (typeof item.metric !== "string" || !item.metric.trim()) {
        errors.push(error("acceptance_metric_required", task.id, `acceptance[${i}].metric`, "metric-assertion needs a metric id"));
      }
      if (!normalizeMetricOp(item.op)) {
        errors.push(error("acceptance_op_invalid", task.id, `acceptance[${i}].op`, "metric-assertion op must be one of gt|gte|lt|lte|eq|neq (or > >= < <= = !=)"));
      }
      if (item.threshold === undefined || item.threshold === null || !Number.isFinite(Number(item.threshold))) {
        errors.push(error("acceptance_threshold_required", task.id, `acceptance[${i}].threshold`, "metric-assertion needs a numeric threshold"));
      }
      if (item.evidence !== undefined && (typeof item.evidence !== "string" || !item.evidence.trim() || path.isAbsolute(item.evidence))) {
        errors.push(error("acceptance_evidence_invalid", task.id, `acceptance[${i}].evidence`, "metric-assertion evidence must be a workspace-relative path"));
      }
      if (item.maxAgeSec !== undefined && item.maxAgeSec !== null && (!Number.isFinite(Number(item.maxAgeSec)) || Number(item.maxAgeSec) <= 0)) {
        errors.push(error("acceptance_max_age_invalid", task.id, `acceptance[${i}].maxAgeSec`, "metric-assertion maxAgeSec must be a positive number of seconds"));
      }
    }
  });
  return errors;
}

/**
 * The role-stage dependency chain (design D4). Explicit `needs` wins; a review
 * task otherwise waits for every implement task of its change, and a verify
 * task waits for the review tasks. Auto-injection is what lets a plan author
 * write only the rows, never the wiring.
 */
export function resolveTaskNeeds(tasks = []) {
  const byKind = { implement: [], review: [], verify: [] };
  for (const t of tasks) {
    if (byKind[t.kind]) byKind[t.kind].push(t.id);
  }
  return tasks.map((t) => {
    if (Array.isArray(t.needs) && t.needs.length > 0) return { ...t, needs: [...t.needs] };
    if (t.kind === "review") return { ...t, needs: [...byKind.implement] };
    if (t.kind === "verify") return { ...t, needs: [...byKind.review] };
    return { ...t, needs: [] };
  });
}

/** DFS cycle detection over the resolved graph; returns the cycle path or null. */
export function findNeedsCycle(tasks = []) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const visited = new Set();
  const stack = [];
  const inStack = new Set();
  const visit = (id) => {
    if (inStack.has(id)) {
      const at = stack.indexOf(id);
      return [...stack.slice(at), id];
    }
    if (visited.has(id)) return null;
    visited.add(id);
    inStack.add(id);
    stack.push(id);
    const needs = byId.get(id)?.needs ?? [];
    for (const next of needs) {
      // A dangling id is reported separately; it cannot be walked.
      if (!byId.has(next)) continue;
      const found = visit(next);
      if (found) return found;
    }
    stack.pop();
    inStack.delete(id);
    return null;
  };
  for (const task of tasks) {
    const found = visit(task.id);
    if (found) return found;
  }
  return null;
}

/**
 * Weak-predicate lint (tide-gate-judgment-quality 2.1): a `file-contains`
 * acceptance whose `expect` ALREADY exists in the base-sha copy of its target
 * has no discriminating power — it was green before the fix, so "revert the
 * fix" would not turn it red (dls 3.1 measured: `expect: "new Set(built.map"`
 * matched 3 places in scripts/tide-run-backlog.mjs, 2 of them pre-existing).
 *
 * WARN, never block: some criteria are deliberately anti-regression guards and
 * a WARN keeps the plan dispatchable. The message names the criterion and
 * carries the 「回退修复它不会红」 hint so the card author / reviewer sees the
 * weak criterion at validation time.
 *
 * Pure: base contents come from the injected `fileContentAtBase(target)`
 * reader (string content, or null when there is no base copy / it cannot be
 * read — "cannot judge" is never a warning).
 */
export function weakCriterionWarningsOf(tasks = [], { fileContentAtBase = null } = {}) {
  const warnings = [];
  if (typeof fileContentAtBase !== "function") return warnings;
  for (const task of Array.isArray(tasks) ? tasks : []) {
    const acceptance = Array.isArray(task?.acceptance) ? task.acceptance : [];
    acceptance.forEach((item, i) => {
      if (!isPlainObject(item) || item.kind !== "file-contains") return;
      const target = typeof item.target === "string" ? item.target.trim() : "";
      const expect = typeof item.expect === "string" ? item.expect : "";
      if (!target || !expect.trim()) return;
      let baseContent;
      try {
        baseContent = fileContentAtBase(target);
      } catch {
        return;
      }
      if (typeof baseContent !== "string" || !baseContent.includes(expect)) return;
      const label = item.id ? `${item.id} (${item.kind})` : item.kind;
      warnings.push(error(
        "weak_criterion",
        task.id ?? null,
        `acceptance[${i}].expect`,
        `acceptance '${label}' expect ${JSON.stringify(expect)} already exists in the base sha copy of ${target} — 回退修复它不会红（弱判据，无区分力）；改用修复前红、修复后绿的判据，或在卡里写明为何留弱判据`,
      ));
    });
  }
  return warnings;
}

/**
 * Validate a parsed plan. Returns `{ ok, tasks, errors }`; `tasks` carry the
 * RESOLVED needs so the caller (dispatcher) writes exactly the graph that was
 * validated. Every failure names the task id and the offending field.
 */
/**
 * 顶层计划元信息（execution-plan/1 的 mergeMode/mergeAcceptance 等）——校验后
 * 必须随 plan 返回，否则 runner 在文件路径派发时读不到 planMeta，会把
 * merge.mode=manual 的计划仍补出 merge 占位卡 / 自动收编。
 */
export function taskPlanMetaOf(parsed) {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const meta = {};
  for (const key of ["source", "goalId", "planId", "objective", "mergeMode", "mergeAfter", "planAcceptance", "mergeAcceptance"]) {
    if (parsed[key] !== undefined && parsed[key] !== null) meta[key] = parsed[key];
  }
  return meta;
}

export function validateTaskPlan(parsed, { changeId = null, repoFileExists = null, baseFileContentOf = null } = {}) {
  const { tasks: candidates, errors, reviewVerify, combined, explicit, synthesized, reason } = normalizeTaskPlan(parsed, { changeId });
  const warnings = [];
  const ids = new Set();
  for (const task of candidates) {
    if (!task.id) continue;
    if (ids.has(task.id)) {
      errors.push(error("id_duplicate", task.id, "id", `duplicate task id '${task.id}'`));
    } else {
      ids.add(task.id);
    }
  }
  for (const task of candidates) {
    errors.push(...validateAcceptance(task));
  }
  const resolved = resolveTaskNeeds(candidates);
  for (const task of resolved) {
    for (const need of task.needs ?? []) {
      if (!ids.has(need)) {
        errors.push(error("needs_dangling", task.id, "needs", `needs references unknown task id '${need}'`));
      }
    }
  }
  const cycle = findNeedsCycle(resolved);
  if (cycle) {
    errors.push(error("needs_cycle", cycle[0], "needs", `dependency cycle: ${cycle.join(" → ")}`));
  }
  // Cross-reference self-consistency (2026-12-14, two real burns in one night:
  // a verify card's command-succeeds pointed at a scripts/ file that NO
  // implement card was ever allowed to create — the judge card could only ever
  // go red; same for a fixture file). A judge card's acceptance command that
  // names a repo-relative path must have that path (or a directory covering
  // it) declared in some implement card's `files`. Only REPO files are
  // checked: `node --test test/x` style commands and absolute/temp paths are
  // out of scope, and a plan with no implement card at all is left alone
  // (nothing to cross-reference).
  try {
    const repoProbe = typeof repoFileExists === "function" ? repoFileExists : null;
    const implementFiles = [];
    for (const t of resolved) {
      if (t.kind !== "implement") continue;
      for (const f of Array.isArray(t.files) ? t.files : []) {
        if (typeof f === "string" && f.trim()) implementFiles.push(f.trim());
      }
    }
    const coveredBy = (p) => implementFiles.some((f) => p === f || p.startsWith(f.endsWith("/") ? f : `${f}/`));
    if (implementFiles.length > 0) {
      for (const t of resolved) {
        if (t.kind !== "verify" && t.kind !== "review") continue;
        for (const a of Array.isArray(t.acceptance) ? t.acceptance : []) {
          const cmd = typeof a?.command === "string" ? a.command : (typeof a?.target === "string" ? a.target : "");
          for (const m of cmd.matchAll(/(?:^|\s)((?:scripts|lib|server|packages|web|facet|e2e|test)\/[A-Za-z0-9_./-]+\.(?:mjs|js|cjs|ts|tsx|py))/g)) {
            const p = m[1];
            if (coveredBy(p)) continue;
            // A file that already exists in the repo needs no implement card
            // to create it (e.g. an older suite the verifier runs).
            if (repoProbe && repoProbe(p)) continue;
            // WARN, not error: refusing the plan would wall every in-flight
            // change whose 1.5-style fix card is one tick away (measured the
            // same night). The defect must be VISIBLE (plan report + dispatch
            // log) without blocking registration.
            warnings.push(error("judge_file_undeclared", t.id, "acceptance", `judge card ${t.id} runs '${p}' but no implement card declares it (and it does not exist in the repo) — the card can only ever go red until one does`));
          }
        }
      }
    }
  } catch { /* malformed plans fall through to their own errors */ }
  // Acceptance-strength lint (tide-gate-judgment-quality 2.1): file-contains
  // expect already present in the base sha copy of the target → WARN naming the
  // criterion. Placed beside the other plan warnings: visible at validation,
  // never blocking dispatch.
  warnings.push(...weakCriterionWarningsOf(resolved, { fileContentAtBase: baseFileContentOf }));
  // A full-tier plan with implement cards but NO review segment can never pass
  // admit: mergeGateFor demands a review row and the merge placeholder does not
  // count (measured 2026-12-16: six story-evidence changes blocked 30+h on
  // `missing: [review]`). WARN so the defect is visible at registration instead
  // of surfacing as an unfixable blocked card later.
  if (!combined && resolved.some((t) => t.kind === "implement") && !resolved.some((t) => t.kind === "review")) {
    warnings.push(error("review_segment_absent", null, "tasks", "plan has implement cards but no review card and no `review_verify: combined` — admit will hold this change at `missing: [review]` forever; add a review card or declare review_verify: combined"));
  }
  return { ok: errors.length === 0, changeId, tasks: resolved, errors, warnings, reviewVerify, combined, explicit, synthesized, combineReason: reason, meta: taskPlanMetaOf(parsed) };
}

/** Parse + validate YAML text. Throws TaskPlanError naming every violation. */
export function loadTaskPlan(text, { changeId = null, repoFileExists = null, baseFileContentOf = null } = {}) {
  const source = String(text ?? "");
  // Refuse BEFORE parsing: the parser deletes the evidence (see the helper).
  // The error shape is a NAMED registration refusal, not a gate-time `unknown`:
  // `unknown` means "cannot judge"; here the criterion would judge the exact
  // inverse of what the author wrote, which is a plan defect the author must
  // fix — and catching it at registration saves a whole dispatch → gate round.
  const bang = findUnquotedBangCommand(source);
  if (bang) {
    throw new TaskPlanError(
      `tasks.yaml line ${bang.line}: a value starts with an unquoted '!' — YAML reads that as a tag and DROPS it, which inverts the criterion`,
      [error("acceptance_bang_unquoted", null, "acceptance.target", `line ${bang.line}: ${bang.source} — quote the whole value: command: "! grep -q …"`)],
    );
  }
  let raw;
  try {
    raw = yaml.load(source);
  } catch (err) {
    throw new TaskPlanError(`tasks.yaml is not valid YAML: ${err?.message ?? err}`, [
      error("yaml_invalid", null, "tasks", String(err?.message ?? err)),
    ]);
  }
  const result = validateTaskPlan(raw, { changeId, repoFileExists, baseFileContentOf });
  if (!result.ok) {
    throw new TaskPlanError(`tasks.yaml refused: ${formatTaskPlanErrors(result.errors)}`, result.errors);
  }
  return result;
}

/** Read one plan file off disk and validate it against its change id. */
export function loadTaskPlanFile(filePath, { changeId = null, repoDir = null, baseRef = null } = {}) {
  let text;
  try {
    text = readFileSync(filePath, "utf8");
  } catch (err) {
    throw new TaskPlanError(`tasks.yaml unreadable: ${filePath}: ${err?.message ?? err}`, [
      error("plan_unreadable", null, "tasks", String(err?.message ?? err)),
    ]);
  }
  // A plan file lives at <repo>/openspec/changes/<change>/tasks.yaml — the repo
  // root is three levels up (the caller may name the worktree explicitly: the
  // plan can be read from the orchestrator tree while the judged repo is a
  // lane worktree, tide-run-backlog). The existence probe lets the
  // cross-reference check distinguish "judge runs a file that already exists"
  // from "judge runs a file nobody was allowed to create".
  const repoRoot = typeof repoDir === "string" && repoDir.trim()
    ? path.resolve(repoDir.trim())
    : path.resolve(path.dirname(filePath), "..", "..", "..");
  // Base-sha content reader for the weak-criterion lint (2.1). `git show
  // <ref>:<path>` reads the COMMITTED base copy, so a dirty working tree cannot
  // mask a pre-existing expect. Any failure (not a git repo, file new in the
  // change, unknown ref) answers null = "cannot judge", never a warning or a
  // refusal.
  const ref = typeof baseRef === "string" && baseRef.trim() ? baseRef.trim() : "HEAD";
  const baseCache = new Map();
  const baseFileContentOf = (rel) => {
    const normalized = String(rel ?? "").trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
    if (!normalized) return null;
    if (baseCache.has(normalized)) return baseCache.get(normalized);
    let content = null;
    try {
      content = execFileSync("git", ["-C", repoRoot, "show", `${ref}:${normalized}`], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        maxBuffer: 16 * 1024 * 1024,
      });
    } catch {
      content = null;
    }
    baseCache.set(normalized, content);
    return content;
  };
  return loadTaskPlan(text, {
    changeId,
    repoFileExists: (rel) => existsSync(path.join(repoRoot, rel)),
    baseFileContentOf,
  });
}

/**
 * Map a validated plan to per-task card specs (design D3 → dispatcher contract).
 * A task id becomes `bl-<change>--<task-id>` — deterministic so a re-dispatch
 * reclaims its own row instead of duplicating it.
 *
 * `deliverable`: an implement task hands over files; a review/verify task's
 * deliverable is its verdict, so its card declares `none` and needs no file
 * whitelist (the card builder refuses an empty whitelist for `required`).
 */
export function planCardSpecs({ plan, changeId = null, taskIdPrefix = "bl" } = {}) {
  if (!plan || !Array.isArray(plan.tasks)) throw new Error("TASK_PLAN_REQUIRED");
  const change = changeId ?? plan.changeId;
  if (!change) throw new Error("TASK_PLAN_CHANGE_ID_REQUIRED");
  const prefix = String(taskIdPrefix || "bl");
  const specOf = (t, id = t.id) => ({
    id,
    taskId: `${prefix}-${change}--${id}`,
    kind: t.kind,
    role: t.role ?? DEFAULT_ROLE_BY_KIND[t.kind] ?? null,
    changeId: change,
    repo: t.repo ?? null,
    files: Array.isArray(t.files) ? [...t.files] : [],
    acceptance: Array.isArray(t.acceptance) ? t.acceptance : [],
    needs: Array.isArray(t.needs) ? [...t.needs] : [],
    // Evidence the card MUST read before judging (b7 18:15). Carried so the
    // reviewer/verifier prompts can consume it; absent = undeclared.
    inputs: Array.isArray(t.inputs) ? t.inputs.filter((x) => typeof x === "string" && x.trim()) : [],
    ...(t.inputs !== undefined && !Array.isArray(t.inputs) ? {} : {}),
    cls: t.cls ?? "codeable",
    // Per-card pack binding rides the spec so the dispatcher can stamp it on
    // `card.source.tide`; null means "undeclared, use the run-level flag".
    pack: typeof t.pack === "string" && t.pack.trim() ? t.pack.trim() : null,
    agent: typeof t.agent === "string" && t.agent.trim() ? t.agent.trim() : null,
    // Per-card harness/model/priority ride the spec (2026-12-13). MEASURED
    // BUG this fixes: without these three lines the card builder's
    // `if (spec.harness)` / `if (spec.priority)` branches were dead code —
    // tasks.yaml `harness: claude` NEVER reached the card, every lane read
    // `undefined` and tiered on candidate specs instead, which is exactly how
    // the heavy cards kept dying on doubao's 20-min deadline.
    harness: typeof t.harness === "string" && t.harness.trim() ? t.harness.trim() : null,
    model: typeof t.model === "string" && t.model.trim() ? t.model.trim() : null,
    priority: Number.isFinite(Number(t.priority)) ? Number(t.priority) : 0,
    deliverable: t.kind === "implement" ? "required" : "none",
    // Execution-plan tasks carry their plan-authored prompt in the PG row;
    // keep it on the spec so a re-dispatch does not replace it with the
    // generic OpenSpec prompt.
    prompt: typeof t.prompt === "string" && t.prompt.trim() ? t.prompt : null,
  });
  const info = combinedPlanInfoOf(plan);
  if (!info.combined) return plan.tasks.map((t) => specOf(t));
  // execution-plan/1 的计划卡集合是完整契约：计划只声明 implement 卡（例如
  // plan-run-command-plan 的 c1）时，Tide 不应再凭 OpenSpec 流程自动合成
  // review-verify 卡——合成卡会带 judge-openspec-strict 验收与 evidence bundle
  // 闸，而执行计划没有 specs delta，必然把整条计划卡在 review 阶段
  // （实测 08:30 合成卡 acceptance fail: judge-openspec-strict）。计划若显式
  // 声明 review/verify 卡，仍照常保留（info.synthesized=false）。
  if (plan?.meta?.source === "execution-plan/1" && info.synthesized) {
    return plan.tasks.map((t) => specOf(t));
  }

  const implement = plan.tasks.filter((t) => t.kind === "implement");
  const judges = plan.tasks.filter((t) => t.kind === "review" || t.kind === "verify");
  const review = judges.find((t) => t.kind === "review") ?? judges[0] ?? {};
  const verify = judges.find((t) => t.kind === "verify") ?? {};
  const acceptance = [...(Array.isArray(review.acceptance) ? review.acceptance : []), ...(Array.isArray(verify.acceptance) ? verify.acceptance : [])];
  const card = specOf({
    ...review,
    kind: "review",
    role: "tide-reviewer",
    cls: review.cls ?? "codeable",
    files: [],
    acceptance: acceptance.length > 0 ? acceptance : synthesizedJudgeAcceptanceOf(change),
    inputs: [...(Array.isArray(review.inputs) ? review.inputs : []), ...(Array.isArray(verify.inputs) ? verify.inputs : [])],
    needs: Array.isArray(review.needs) && review.needs.length > 0
      ? review.needs
      : Array.isArray(verify.needs) && verify.needs.length > 0 ? verify.needs : implement.map((t) => t.id),
  }, COMBINED_JUDGE_TASK_ID);
  card.combined = true;
  card.combineReason = info.reason;
  if (info.synthesized) card.synthesized = true;
  card.deliverable = "none";
  return [...implement.map((t) => specOf(t)), card];
}

// ── Flow weight tiers (tide-flow-weight-tiers) ──────────────────────────────
//
// A change declares its flow weight in the proposal HEAD (`tier: quick|full`
// frontmatter). Absent = full, byte-for-byte today's four-card flow. `quick`
// is the thin path: ONE implement card whose passing four-check gate settles
// it — no review/verify/merge rows. The trade is scope, machine-checked at
// dispatch (2026-12-15: three direct-commit fixes were right, but a hand edit
// with NO gate corrupted facet-core.yaml — light path still needs a minimum
// gate; the problem was weight, not process).
export const FLOW_TIERS = Object.freeze(["quick", "full"]);
export const DEFAULT_FLOW_TIER = "full";
export const QUICK_MAX_FILES = 3;
export const QUICK_SCOPE_EXCEEDED = "quick_scope_exceeded";
export const QUICK_PATTERN_CHANGE = "quick_pattern_change";
export const QUICK_EXPORT_CHANGE = "quick_export_change";

// The surface a quick change MUST NOT touch (spec: 调度面 / 判据与闸自身 /
// 约束文件). Changing how changes are judged or dispatched can never itself be
// a quick change — it would let the thin path rewrite its own gate.
const QUICK_PATTERN_SURFACES = Object.freeze([
  /^scripts\/tide(?:[.-][^/]*)?\.mjs$/, // dispatch plane, incl. the bare CLI `tide.mjs` and its suite
  /^server\/tide-[^/]*\.(?:js|mjs)$/, // gate / plan / dispatch server face
  /^scripts\/check-[^/]*\.mjs$/, // criteria & gate scripts (check-product-blueprint 等)
  /^scripts\/(?:probe|verify)-[^/]*\.mjs$/, // gate probes & verifiers (probe-tide-gate.mjs 等)
  /^scripts\/test-tide-[^/]*\.mjs$/, // the gate's own test suite (test-tide-gate-settle.mjs 等)
  /^lib\/flow-policy\.(?:js|mjs)$/,
  /^constraints\//,
]);

/** Named refusal so a dispatcher can print the code instead of a bare stack. */
function tierError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

/**
 * Read the flow tier off a proposal's YAML frontmatter (`---\ntier: quick\n---`).
 * No frontmatter, or no `tier` key → `full` (today's behavior, byte-equal). A
 * `tier` key with an empty value (`tier:`, `tier: ~`, `tier: null`) is a
 * malformed declaration, REFUSED like an unknown value — it must not silently
 * buy four lane rounds as if it had said `full`. An unknown value is REFUSED,
 * never rounded down to full.
 */
export function parseTierOf(proposalText) {
  const source = String(proposalText ?? "");
  const front = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(source);
  if (!front) return DEFAULT_FLOW_TIER;
  let head;
  try {
    head = yaml.load(front[1]);
  } catch (err) {
    throw tierError("proposal_head_invalid", `proposal frontmatter 不是合法 YAML: ${err?.message ?? err}`);
  }
  const declared = head?.tier;
  if (declared == null) {
    if (head && typeof head === "object" && Object.hasOwn(head, "tier")) {
      throw tierError("tier_invalid", `proposal tier 声明为空——写 ${FLOW_TIERS.join("|")} 或删掉该行（缺省即 full）`);
    }
    return DEFAULT_FLOW_TIER;
  }
  const tier = typeof declared === "string" ? declared.trim() : declared;
  if (!FLOW_TIERS.includes(tier)) {
    throw tierError("tier_invalid", `proposal tier '${String(declared)}' 不是 ${FLOW_TIERS.join("|")}（缺省即 full）`);
  }
  return tier;
}

/**
 * Public export names of a module — the same extraction as
 * scripts/check-export-surface.mjs, so a quick-change judge and the repo-wide
 * export gate cannot disagree about what "an export" is.
 */
export function exportNamesOf(content) {
  const names = new Set();
  for (const line of String(content ?? "").split("\n")) {
    const m = line.match(
      /^export\s+(?:async\s+)?(?:abstract\s+)?(?:function|const|class|let|type|interface)\s+([A-Za-z_$][A-Za-z0-9_$]*)/,
    );
    if (m) names.add(m[1]);
  }
  return [...names].sort();
}

/**
 * Judge a quick change's scope: unique paths ≤ QUICK_MAX_FILES and none on the
 * pattern surface. `files` is the declared whitelist; `diffTargets` the real
 * diff when a caller judges after the fact — the SAME predicate both times, so
 * a gate-time judgment cannot disagree with the dispatch-time one.
 *
 * `exportSurface` — when the caller knows the real before/after export names
 * per file (a dispatch that has seen the lane's work) — refuses any added or
 * removed public export: quick changes must not grow or shrink the public
 * interface the full flow's reviewer would otherwise audit.
 */
export function validateQuickScope({ files = [], diffTargets = [], exportSurface = null } = {}) {
  // Judge the NORMALIZED path: the gate's whitelist matcher strips a leading
  // `./` (entryPath, server/tide-convergence.js), so `./scripts/tide-x.mjs`
  // matches the real dispatch-plane file at gate time while a raw regex on the
  // entry would not — and a change-bound card's whitelist check is
  // non-blocking, so this predicate is the only refusal. Case is no barrier
  // either: lanes run on APFS (case-insensitive), so `Server/tide-x.js` opens
  // the real dispatch file — match the lowercased path.
  const paths = [...files, ...diffTargets]
    .filter((p) => typeof p === "string" && p.trim())
    .map((p) => path.posix.normalize(p.trim().replace(/\\/g, "/")).replace(/^\/+/, ""));
  const scope = [...new Set(paths)];
  const pattern = scope.filter((p) => QUICK_PATTERN_SURFACES.some((re) => re.test(p.toLowerCase())));
  if (pattern.length > 0) {
    return {
      ok: false,
      code: QUICK_PATTERN_CHANGE,
      paths: pattern,
      message: `quick 不能触碰调度/判据模式面: ${pattern.join(", ")} — 升级为 tier: full`,
    };
  }
  if (scope.length > QUICK_MAX_FILES) {
    return {
      ok: false,
      code: QUICK_SCOPE_EXCEEDED,
      paths: scope,
      message: `quick 白名单最多 ${QUICK_MAX_FILES} 个文件，实际 ${scope.length} 个: ${scope.join(", ")} — 升级为 tier: full`,
    };
  }
  if (exportSurface && typeof exportSurface === "object") {
    const changes = [];
    for (const [file, surface] of Object.entries(exportSurface)) {
      const before = new Set(surface?.before ?? []);
      const after = new Set(surface?.after ?? []);
      const added = [...after].filter((n) => !before.has(n));
      const removed = [...before].filter((n) => !after.has(n));
      if (added.length > 0 || removed.length > 0) changes.push({ file, added, removed });
    }
    if (changes.length > 0) {
      return {
        ok: false,
        code: QUICK_EXPORT_CHANGE,
        paths: changes.map((c) => c.file),
        exportChanges: changes,
        message: `quick 不能增删公开导出接口: ${changes
          .map((c) => `${c.file} 增 [${c.added.join(", ")}] 删 [${c.removed.join(", ")}]`)
          .join("; ")} — 升级为 tier: full`,
      };
    }
  }
  return { ok: true, code: null, paths: scope, message: null };
}

/**
 * The cards a change registers, by flow tier (`planTasksFor(proposalText)`:
 * pure, proposal text in → card list out).
 *
 *   full  → today's shape, untouched: the plan's cards + one merge placeholder
 *           (four cards for the standard three-row plan);
 *   quick → ONLY its single implement card. Review/verify rows are dropped and
 *           the merge placeholder is not generated; a quick plan that does not
 *           hold exactly one implement card is refused (registering one of two
 *           would silently lose work, registering two breaks the thin path).
 */
export function planTasksFor(proposalText, { planSpecs = [], mergeSpec = null } = {}) {
  const tier = parseTierOf(proposalText);
  const specs = Array.isArray(planSpecs) ? planSpecs : [];
  if (tier === "quick") {
    const implement = specs.filter((s) => s?.kind === "implement");
    if (implement.length !== 1) {
      throw tierError(
        "quick_plan_not_single",
        `tier=quick 只允许一张 implement 卡，计划里是 ${implement.length} 张 — 升级为 tier: full`,
      );
    }
    return { tier, specs: implement };
  }
  return { tier, specs: mergeSpec ? [...specs, mergeSpec] : [...specs] };
}

/** Read one `source.tide` field off a task row (`.card`) or a card itself. */
function tideCardFieldOf(cardOrTask, field) {
  const tide = cardOrTask?.card?.source?.tide ?? cardOrTask?.source?.tide ?? null;
  const value = tide?.[field];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * The pack a card is bound to (tide-plan-per-card-pack). `null` means the card
 * declares none — the dispatcher then uses the run-level `--pack`. One reader
 * for the card builder, the dispatch loop and the tests, so a rename cannot
 * leave one lane reading an old spelling.
 */
export function taskCardPackOf(cardOrTask) {
  return tideCardFieldOf(cardOrTask, TIDE_CARD_PACK_FIELD);
}

/** The pack agent a card is bound to; `null` = fall back to the run default. */
export function taskCardAgentOf(cardOrTask) {
  return tideCardFieldOf(cardOrTask, TIDE_CARD_AGENT_FIELD);
}

// ── Merge admission (design D4; spec tide-role-stages 合并准入三证据) ────────
//
// Three evidences, all read from rows the ledger already keeps:
//   1. every implement task of the change is `done` with a gate `pass`;
//   2. a review task exists and its LATEST verdict is `pass`;
//   3. a verify task exists and its latest verdict is `pass`, or its gate
//      verdict is `env_gated_pending` (the codeable half verified; the device
//      tail named). A missing stage is named, never assumed.
// The function is pure: it judges the rows it is handed and, when a
// `recordEvent` sink is given, writes ONE `task.merge_admission` event so the
// refusal is auditable (spec: 每次合并准入判定 MUST 写入 task_events).

function gateVerdictOf(task) {
  const ev = task?.evidenceRef ?? null;
  if (!ev || typeof ev !== "object") return null;
  return ev.gateVerdict ?? ev.verdict ?? null;
}

/**
 * `task.gate` event detail → the gate verdict record, whatever wrote it.
 *
 * Two writers persist this event and they disagree on shape:
 *   · the dispatcher writes the verdict FLAT — {byRole, verdict, checks, …}
 *     (server/tide-dispatch.js gateEventDetail);
 *   · `tide regate` wraps it — {attempt, detail: {verdict, byRole, checks, …}}
 *     (scripts/tide-regate.mjs).
 * A reader that only knows one shape answers "未判" for cards the other wrote,
 * which is the same "judged but silently unreadable" failure the gate read-face
 * already fixed once (`gateView`). One unwrap, here, beside its only consumer.
 * Returns null when there is no verdict to read — "no evidence", never "pass".
 */
export function normalizeGateDetail(detail) {
  if (!detail || typeof detail !== "object") return null;
  const inner = detail.detail && typeof detail.detail === "object" ? detail.detail : null;
  if (inner && typeof inner.verdict === "string") return inner;
  if (typeof detail.verdict === "string") return detail;
  return null;
}

/**
 * Is one `task.gate` detail verifier-grade evidence? (merge-steward-lane 1.1,
 * design 决策 1/3 — the 止血 judgment.)
 *
 * Judged exactly the way `probe-role-dispatch-compliance` judges the same
 * detail (scripts/probe-role-dispatch-compliance.mjs judgeTask): the verdict is
 * only a verifier's when `byRole === "verifier"`. On top of provenance this
 * requires the FOUR machine checks to all be satisfied (pass, or
 * not_applicable where no judge can exist) — a `pass` naming three of four is
 * the same claim `completeTask` refuses — or the explicit
 * `env_gated_pending` tail (codeable half verified, device tail named).
 *
 * Pure: it judges the detail it is handed and returns why when it refuses, so
 * `tide admit` can print the reason instead of a bare "missing verify".
 */
export function verifierGateEvidenceOf(taskId, gateDetail = null, requiredChecks = TIDE_GATE_CHECKS) {
  const base = {
    kind: "implement-gate-detail",
    sourceTaskId: taskId ?? null,
    ok: false,
    byRole: null,
    verdict: null,
    checks: 0,
    failing: [],
    envGatedPending: false,
    tail: [],
    reason: null,
  };
  const detail = normalizeGateDetail(gateDetail);
  if (!detail) return { ...base, reason: "该卡没有可读的 task.gate 事件" };
  const byRole = typeof detail.byRole === "string" && detail.byRole ? detail.byRole : null;
  const verdict = typeof detail.verdict === "string" ? detail.verdict : null;
  const checks = Array.isArray(detail.checks) ? detail.checks : [];
  const required = Array.isArray(requiredChecks) && requiredChecks.length > 0 ? requiredChecks : [...TIDE_GATE_CHECKS];
  const byId = new Map(checks.map((c) => [c?.id, c]));
  const failing = [];
  for (const id of required) {
    const c = byId.get(id);
    if (!c || !gateCheckSatisfied(c)) failing.push(id);
  }
  // Extra checks (a caller's own required set, e.g. cross-repo-pairing) must
  // be satisfied too — "four of my five" is not evidence either.
  for (const c of checks) {
    if (!required.includes(c?.id) && !gateCheckSatisfied(c)) failing.push(c?.id ?? "?");
  }
  const allChecksPass = failing.length === 0;
  const envGatedPending = verdict === "env_gated_pending";
  const tail = Array.isArray(detail?.envGatedPending?.taskIds) ? detail.envGatedPending.taskIds.filter(Boolean) : [];
  const ok = byRole === "verifier" && (allChecksPass || envGatedPending);
  const reason = ok
    ? null
    : byRole !== "verifier"
      ? `最新 task.gate 的 byRole=${byRole ?? "unknown"}（不是 verifier，不能自证）`
      : !allChecksPass
        ? `四检未全满足：缺/未过 ${failing.join(", ")}`
        : null;
  return { ...base, ok, byRole, verdict, checks: checks.length, failing, envGatedPending, tail, reason };
}

/**
 * Is one implement card held back by CI COVERAGE ALONE? (F11,
 * tide-merge-gate-ci-pending 1.1)
 *
 * The lane branch is not on the gitee/main snapshot chain, so no workflow run
 * ever names its commit: the gate's ci probe answers `unknown` while every
 * other check passed, the aggregate verdict stays `unknown`, and `completeTask`
 * leaves the card in `ready` (it never writes `done` without all four checks
 * satisfied). Admission used to require `done ∧ gate=pass`, so such a change
 * was refused FOREVER — and the only workaround was a coordinator hand-merging
 * before regating, exactly the move the lane forbids.
 *
 * This judges whether the gap is exactly that one: verdict `unknown`, no check
 * unsatisfied except `ci`, and that `ci` is `unknown` (never `fail` — a red CI
 * is a judgement, not an environment gap). It answers for the CARD only;
 * `mergeGateFor` decides whether it is also the only thing the change owes.
 *
 * Pure: it judges the row plus the caller's latest `task.gate` detail (when one
 * is wired) and says why when it refuses, so the evidence can carry the reason
 * instead of a silent 放行.
 */
export function ciOnlyGatePendingOf(taskId, task = null, detail = null, requiredChecks = TIDE_GATE_CHECKS) {
  const status = typeof task?.status === "string" ? task.status : null;
  const normalized = normalizeGateDetail(detail);
  const rowVerdict = gateVerdictOf(task);
  const verdict = typeof normalized?.verdict === "string" ? normalized.verdict : rowVerdict;
  const base = {
    kind: "implement-gate-ci-pending",
    taskId: taskId ?? null,
    pending: false,
    status,
    verdict,
    checks: 0,
    failing: [],
    ciReason: null,
    reason: null,
  };
  const refused = (why, over = {}) => ({ ...base, ...over, reason: why });
  // Only a SETTLED, judged card is a candidate. In-flight cards have no gate to
  // read; a blocked one carries a real failure.
  if (!["ready", "done"].includes(String(status ?? ""))) {
    return refused(`card status=${status ?? "unknown"} 不是已判（ready/done），不做 ci 降级`);
  }
  if (verdict !== "unknown") {
    return refused(`gate verdict=${verdict ?? "未判"} 不是 unknown（pass 走原路，block/fail 不放行）`);
  }
  const checks = Array.isArray(normalized?.checks)
    ? normalized.checks
    : Array.isArray(task?.evidenceRef?.checks)
      ? task.evidenceRef.checks
      : [];
  if (checks.length === 0) return refused("没有可读的 checks：无从证明「除 ci 外全 pass」");
  const required = Array.isArray(requiredChecks) && requiredChecks.length > 0 ? requiredChecks : [...TIDE_GATE_CHECKS];
  const byId = new Map(checks.map((c) => [c?.id, c]));
  const unnamed = required.filter((id) => !byId.has(id));
  if (unnamed.length > 0) {
    return refused(`四检未全点名：缺 ${unnamed.join(", ")}`, { checks: checks.length });
  }
  const failing = checks.filter((c) => !gateCheckSatisfied(c)).map((c) => String(c?.id ?? "?"));
  if (failing.length !== 1 || failing[0] !== "ci") {
    return refused(`未满足的检查不止 ci：${failing.join(", ") || "（无）"}`, { checks: checks.length, failing });
  }
  const ci = byId.get("ci");
  if (ci?.status !== "unknown") {
    return refused(`ci 状态=${String(ci?.status)}：只有 unknown（无覆盖）才降级，fail 是判过的红`, { checks: checks.length, failing });
  }
  // The gate's own `missing` names every unsatisfied check (tide-gate.js verdict
  // aggregation). Anything but a bare ["ci"] is a judgement this branch must
  // not launder — the detail and the checks must agree on the same single gap.
  const gateMissing = Array.isArray(normalized?.missing)
    ? normalized.missing
    : Array.isArray(task?.evidenceRef?.missing)
      ? task.evidenceRef.missing
      : null;
  if (Array.isArray(gateMissing) && gateMissing.length > 0) {
    const ids = gateMissing.map(String).sort();
    if (ids.length !== 1 || ids[0] !== "ci") {
      return refused(`gate 自己的 missing=${ids.join(", ")}，不是只有 ci`, { checks: checks.length, failing });
    }
  }
  const ciReason = typeof ci?.reason === "string" && ci.reason.trim() ? ci.reason.trim() : "lane branch outside snapshot chain";
  return {
    ...base,
    pending: true,
    checks: checks.length,
    failing,
    ciReason,
    // The durable evidence line: WHY a merge is admitted without a CI verdict.
    reason: `ci-not-covered: ${ciReason}`,
  };
}

function latestReviewFor(reviews, taskId) {
  let latest = null;
  for (const r of reviews) {
    if (r?.taskId !== taskId) continue;
    if (!latest || Number(r.round ?? 0) >= Number(latest.round ?? 0)) latest = r;
  }
  return latest;
}

/**
 * Judge one change's merge admission from its ledger tasks + review rows.
 *
 *   mergeGateFor({ changeId, tasks, reviews, recordEvent?, gateDetailOf? })
 *     -> { ok, changeId, missing: [...], evidence, envGatedPending, verifySource, … }
 *
 * `missing` entries are `<taskId>:<gate|review|verify>` (or the bare stage when
 * no task row of that kind exists) so the refusal names exactly what is owed.
 *
 * `gateDetailOf(taskId)` is the 止血 seam (merge-steward-lane 1.1): a legacy
 * change carries only an implement card, so there is no verify ROW to read. The
 * caller hands in a reader for the card's latest `task.gate` detail and the
 * SAME verifier judgment the role-dispatch probe makes (`byRole=verifier` ∧
 * four checks pass ∨ env_gated_pending) stands in for the row. Without the
 * reader the old answer is unchanged, byte for byte — existing callers keep
 * their behavior, and a change with a verify row never consults the fallback.
 * `verifySource` names which channel was accepted: `verify-row` |
 * `combined-judge-card` | `implement-gate-detail` | `missing`.
 */
export function mergeGateFor({
  changeId,
  tasks = [],
  reviews = [],
  recordEvent = null,
  gateDetailOf = null,
  verifyOnlyPlan = false,
  // A7 硬闸（tide-commitment-chain-gate）：loadCommitmentGate(changeId) 的五段链
  // lint 结果。null = 该 change 没声明 commitment.json（存量判据原样）。
  commitment = null,
  now = Date.now(),
} = {}) {
  if (!changeId || typeof changeId !== "string") throw new Error("MERGE_GATE_CHANGE_ID_REQUIRED");
  // Cancelled cards are not evidence: a superseded/duplicate segment card
  // (measured 12-13 03:05: two legacy umbrella review/verify cards queued
  // since 18:46 kept admit demanding rows nobody would ever file) must drop
  // out of every segment instead of holding the gate hostage.
  const isEnvRoundTask = (t) => typeof t?.taskId === "string" && t.taskId.startsWith("er-");
  const scoped = tasks.filter((t) => (!t?.changeId || t.changeId === changeId) && t?.status !== "cancelled" && !isEnvRoundTask(t));
  const implement = scoped.filter((t) => (t.kind ?? "implement") === "implement");
  // The MERGE placeholder is kind=review but it is the closing card, not a
  // judgement row: counting it in the review segment made admit wait for the
  // merge card's OWN verdict — a circular dependency that only changes with no
  // review/verify rows ever hit (measured 2026-12-14: three changes stuck at
  // `missing: [review]` forever while their implement gates were fully pass).
  const isMergePlaceholder = (t) => typeof t?.taskId === "string" && t.taskId.endsWith("--merge");
  let review = scoped.filter((t) => t.kind === "review" && !isMergePlaceholder(t));
  let verify = scoped.filter((t) => t.kind === "verify" && !isMergePlaceholder(t));
  // Combined judge card supersede (2026-12-24, add-domain-blueprints-lex): a
  // combined plan collapses its separate review/verify rows into ONE
  // `--review-verify` card (planCardSpecs; drive hides the old rows via
  // supersededCombinedJudgeIds). When that card's row exists, legacy separate
  // rows are stale bookkeeping no round can reach — reading them here made
  // admit demand `--2.1:review` / `--3.1:verify` forever while the combined
  // card had already passed. Read the same way drive does: ignore them.
  const isCombinedJudge = (t) => t?.combined === true || (typeof t?.taskId === "string" && t.taskId.endsWith(`--${COMBINED_JUDGE_TASK_ID}`));
  if (review.some(isCombinedJudge)) {
    review = review.filter(isCombinedJudge);
    verify = verify.filter(isCombinedJudge);
  }
  const missing = [];
  const evidence = { implement: [], review: [], verify: [] };
  const envGatedPending = [];
  let verifySource = "missing";

  // 2026-12-21: verify-only plans are legitimate (tide-harness-doubao-cdp /
  // tide-harness-three-lane-routing — the implementation predates the plan and
  // the plan declares only its verifier card). Demanding an implement row on
  // such a change makes admit unsatisfiable forever. The caller decides: a
  // `verifyOnlyPlan: true` option opts out; everything else keeps the old
  // answer byte for byte.
  if (implement.length === 0 && verifyOnlyPlan !== true) missing.push("implement");
  const ciPending = [];
  for (const t of implement) {
    const gate = gateVerdictOf(t);
    const ok = t.status === "done" && gate === "pass";
    const row = { taskId: t.taskId, status: t.status ?? null, gate };
    evidence.implement.push(row);
    if (ok) continue;
    // The debt is recorded FIRST and removed only when the downgrade below is
    // actually admitted — a candidate that never clears the whole-change test
    // must still refuse, never vanish from `missing`.
    missing.push(`${t.taskId}:gate`);
    // F11 candidate: the card's gate is `unknown` and the ONLY unsatisfied
    // check is `ci` (no run covers this lane branch). Judged per card here;
    // whether it may be admitted is decided below, because "missing 只剩它的
    // gate" is a statement about the whole change, not this row.
    const pending = ciOnlyGatePendingOf(t.taskId, t, typeof gateDetailOf === "function" ? gateDetailOf(t.taskId) : null);
    if (pending.pending) {
      row.ciOnlyUnknown = true;
      ciPending.push(pending);
    }
  }

  if (review.length === 0) missing.push("review");
  for (const t of review) {
    const row = latestReviewFor(reviews, t.taskId);
    const verdict = row?.verdict ?? null;
    // reasons 截断到审计摘要（每条 ≤160 字符）：全文已在 wave_reviews 行里，
    // 而 drive 每拍对每个 change 跑 admit——不裁就是 65MB/天的事件膨胀
    // （2026-12-14 实测 66k 条、单条最大 5.7KB）。spec 要求事件「含 missing
    // 与 evidence」，taskId+verdict+摘要满足留痕；全文不丢，去 wave_reviews 读。
    evidence.review.push({
      taskId: t.taskId,
      verdict,
      reasons: (row?.reasons ?? []).map((r) => (typeof r === "string" && r.length > 160 ? `${r.slice(0, 160)}…` : r)),
    });
    if (verdict !== "pass") missing.push(`${t.taskId}:review`);
  }

  if (verify.length === 0) {
    // add-judge-batching: a combined judge card files the verifier-grade gate
    // on its own row, so it is the first channel admitted. A plain review row
    // without a verifier `task.gate` never counts, and the legacy implement
    // scan stays as the fallback.
    const combinedCard = review.find((t) => t.combined === true || t.taskId?.endsWith(`--${COMBINED_JUDGE_TASK_ID}`));
    const combinedJudged = combinedCard && typeof gateDetailOf === "function"
      ? verifierGateEvidenceOf(combinedCard.taskId, gateDetailOf(combinedCard.taskId))
      : null;
    if (combinedJudged?.ok) {
      verifySource = "combined-judge-card";
      evidence.verify.push({
        taskId: combinedCard.taskId,
        kind: "combined-judge-card",
        byRole: combinedJudged.byRole,
        verdict: combinedJudged.verdict,
        gate: combinedJudged.verdict,
        checks: combinedJudged.checks,
        failing: combinedJudged.failing,
        envGatedPending: combinedJudged.envGatedPending,
        reason: null,
      });
      if (combinedJudged.envGatedPending) envGatedPending.push(...combinedJudged.tail);
    } else {
      const fallback = typeof gateDetailOf === "function"
        ? implement
          .map((t) => ({ task: t, judged: verifierGateEvidenceOf(t.taskId, gateDetailOf(t.taskId)) }))
          .find((c) => c.judged.ok) ?? null
        : null;
      if (fallback) {
        verifySource = "implement-gate-detail";
        evidence.verify.push({
          taskId: fallback.task.taskId,
          kind: "implement-gate-detail",
          byRole: fallback.judged.byRole,
          verdict: fallback.judged.verdict,
          gate: fallback.judged.verdict,
          checks: fallback.judged.checks,
          failing: fallback.judged.failing,
          envGatedPending: fallback.judged.envGatedPending,
          reason: null,
        });
        if (fallback.judged.envGatedPending) envGatedPending.push(...fallback.judged.tail);
      } else {
        // No row and no verifier-grade detail: the stage is owed, and a change
        // must never read "mergeable" because a card happens to be done.
        missing.push("verify");
      }
    }
  } else {
    verifySource = "verify-row";
    for (const t of verify) {
      const row = latestReviewFor(reviews, t.taskId);
      const gate = gateVerdictOf(t);
      const verdict = row?.verdict ?? null;
      const pending = gate === "env_gated_pending";
      evidence.verify.push({ taskId: t.taskId, verdict, gate, envGatedPending: pending });
      if (pending) envGatedPending.push(...(t?.evidenceRef?.envGatedPending?.taskIds ?? []));
      if (verdict !== "pass" && !pending) missing.push(`${t.taskId}:verify`);
    }
  }

  // ── A7 硬闸（tide-commitment-chain-gate）：声明了 commitment.json 的 change ──
// 五段链 lint ok 才可准入；commitment 为 null 的存量 change 判据原样。
// 挡在 F11 降级之前：ci-only 降级不得替它兜底。
if (commitment && commitment.ok !== true) {
  missing.push("commitment-chain");
}

// ── F11 (tide-merge-gate-ci-pending): a ci-only gap is an environment gate ─
  //
  // When EVERYTHING the change still owes is a ci-only-unknown implement gate,
  // admit it as `env_gated_pending`: not pass (ci was never judged), not fail
  // (nothing failed) — the same class as a device tail. The gate judgement
  // itself is untouched (server/tide-gate.js stays the criterion source); once
  // a snapshot covers the branch, ci turns pass, the card reaches `done`, and
  // this branch simply stops firing with zero human action. Any other segment
  // in `missing` (a review verdict, a verify stage, a non-ci gap) refuses the
  // whole change — the downgrade never covers for a second debt.
  const gateDowngrades = [];
  if (ciPending.length > 0 && missing.length > 0) {
    const candidateIds = new Set(ciPending.map((c) => c.taskId));
    const onlyCiGateGaps = missing.every((seg) => {
      const m = /^(.+):gate$/.exec(seg);
      return Boolean(m) && candidateIds.has(m[1]);
    });
    if (onlyCiGateGaps) {
      for (const c of ciPending) {
        const row = evidence.implement.find((e) => e.taskId === c.taskId);
        if (row) {
          row.envGatedPending = true;
          // `gate` stays the real word ("unknown") — a downgrade is never
          // rewritten to `pass`, or a reader could not tell the two apart.
          row.downgrade = { verdict: ENV_GATED_PENDING, check: "ci", reason: c.reason };
        }
        gateDowngrades.push({ taskId: c.taskId, check: "ci", reason: c.reason });
      }
      missing.length = 0;
    }
  }

  const ok = missing.length === 0;
  // ── merge-steward-lane 5.2: name the next action for a placeholder card ───
  //
  // A legacy change now carries review/verify ROWS (5.1), but a row that no
  // lane ever picked up is only half the fix: `missing` would say
  // `bl-x--review:review` with no clue which lane files it. For a card that is
  // registered and NOT yet dispatched (`queued` / `offered`) say both moves —
  // the dispatch that runs the lane and the command that files its conclusion.
  // A card that WAS dispatched (ready/done/…) gets no hint: its operator
  // already knows the lane ran, and what is owed is the verdict itself.
  const NOT_DISPATCHED = new Set(["queued", "offered"]);
  const nextActions = [];
  for (const t of review) {
    if (latestReviewFor(reviews, t.taskId)?.verdict === "pass") continue;
    if (!NOT_DISPATCHED.has(String(t.status ?? ""))) continue;
    nextActions.push({
      taskId: t.taskId,
      stage: "review",
      role: "tide-reviewer",
      status: t.status ?? null,
      action: `tide dispatch --changes ${changeId} --role reviewer`,
      filing: `tide review-state ${t.taskId} --verdict pass|fail --reasons "..."`,
    });
  }
  for (const t of verify) {
    const pending = gateVerdictOf(t) === "env_gated_pending";
    if (latestReviewFor(reviews, t.taskId)?.verdict === "pass" || pending) continue;
    if (!NOT_DISPATCHED.has(String(t.status ?? ""))) continue;
    nextActions.push({
      taskId: t.taskId,
      stage: "verify",
      role: "tide-verifier",
      status: t.status ?? null,
      action: `tide dispatch --changes ${changeId} --role verifier`,
      filing: `node scripts/tide-regate.mjs ${t.taskId} --role verifier`,
    });
  }

  const detail = { changeId, ok, missing, evidence, envGatedPending: [...new Set(envGatedPending)], verifySource, nextActions, gateDowngrades };
  let eventWritten = false;
  if (typeof recordEvent === "function") {
    // The merge target is the first implement task; a change with no implement
    // row has no task to attach the refusal to, and the caller must surface the
    // missing stage itself (it is already in `missing`).
    const target = implement[0]?.taskId ?? review[0]?.taskId ?? verify[0]?.taskId ?? null;
    if (target) {
      recordEvent(target, "task.merge_admission", { detail, now });
      eventWritten = true;
    }
  }
  return { ok, changeId, missing, evidence, envGatedPending: detail.envGatedPending, verifySource, nextActions, gateDowngrades, detail, eventWritten };
}
