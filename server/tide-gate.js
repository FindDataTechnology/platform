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
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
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

// ── Lint check (tide-gate-judgment-quality 1.1) ─────────────────────────────
//
// The gate's fifth judgement: a card's CHANGED code files must be error-clean
// under the repo's own lint entry (the same `biome check` the push gate and the
// CI Lint step run). Before this, lint debt only surfaced a full snapshot later
// (`noAssignInExpressions` shipped on mig61-task-flow-reassign) because the
// card's acceptance only judged tests/contracts. Error-level findings block and
// are named `file:line` in the check evidence; warnings stay advisory.
//
// A repo with NO lint entry (python, docs-only…) is recorded as an explicit
// `not_applicable_lint_entry` — never silently dropped and never folded to
// `pass`: "nobody linted" and "lint is clean" are different facts. A declared
// entry that cannot run (biome config without the binary) stays `unknown`,
// which blocks completion instead of pretending to be green.
//
// The check is evaluated ONLY when a lint probe is supplied or the judged
// worktree actually carries a lint entry, so callers that judged without a
// worktree (unit fixtures, worktrees with no lint surface) keep their existing
// check list byte for byte.

export const LINT_CHECK_ID = "lint";
/** The one reason a `not_applicable` lint check carries (acceptance literal). */
export const LINT_NOT_APPLICABLE_REASON = "not_applicable_lint_entry";

const LINTABLE_EXT = /\.(?:js|mjs|cjs|jsx|ts|tsx|mts|cts)$/;

function lintRelPath(raw) {
  const p = String(raw ?? "").trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (!p || p.startsWith("/")) return null;
  if (p.split("/").some((seg) => seg === "..")) return null;
  return p;
}

/** Repo-relative changed paths the lint entry can judge, deduped. */
export function lintableChangedFiles(changedFiles) {
  const out = [];
  for (const raw of Array.isArray(changedFiles) ? changedFiles : []) {
    const p = lintRelPath(raw);
    if (!p || !LINTABLE_EXT.test(p)) continue;
    if (p.split("/").includes("node_modules")) continue;
    if (!out.includes(p)) out.push(p);
  }
  return out;
}

/**
 * Resolve the workspace's own lint entry.
 *
 *   biome     node_modules/.bin/biome exists → run it on the changed files
 *   declared  a lint entry is configured but cannot be run file-scoped here
 *             (biome declared without its binary, or an unsupported lint script)
 *   none      no lint entry at all → `not_applicable_lint_entry`
 *   error     the workspace cannot be read (missing dir, broken package.json)
 */
export function detectLintEntry(workspace, { exists = existsSync, readFile = readFileSync } = {}) {
  if (typeof workspace !== "string" || !workspace.trim()) {
    return { kind: "error", reason: "lint workspace not supplied — cannot judge lint" };
  }
  if (!exists(workspace)) {
    return { kind: "error", reason: `lint workspace missing: ${workspace}` };
  }
  const join = (...rel) => path.join(workspace, ...rel);
  const pkgPath = join("package.json");
  let pkg = null;
  if (exists(pkgPath)) {
    try {
      pkg = JSON.parse(String(readFile(pkgPath, "utf8")));
    } catch {
      return { kind: "error", reason: "lint entry unreadable: package.json is not valid JSON" };
    }
  }
  const biomeJson = exists(join("biome.json")) ? join("biome.json") : exists(join("biome.jsonc")) ? join("biome.jsonc") : null;
  const lintScript = typeof pkg?.scripts?.lint === "string" && pkg.scripts.lint.trim() ? pkg.scripts.lint.trim() : null;
  const biomeBin = join("node_modules", ".bin", "biome");
  if (exists(biomeBin)) return { kind: "biome", bin: biomeBin, configPath: biomeJson };
  const declaresBiome = biomeJson !== null || (lintScript !== null && /\bbiome\b/.test(lintScript));
  if (declaresBiome) {
    return { kind: "declared", reason: "lint_binary_missing: biome is declared but node_modules/.bin/biome is absent" };
  }
  if (lintScript !== null) {
    return { kind: "declared", reason: `lint_script_unrunnable: package.json scripts.lint='${lintScript}' is not a supported file-scoped runner` };
  }
  return { kind: "none", reason: LINT_NOT_APPLICABLE_REASON };
}

/** Parse biome's `--reporter=json` stdout into error-level findings. */
export function parseBiomeReport(stdout) {
  const text = String(stdout ?? "").trim();
  if (!text) return null;
  let doc = null;
  try {
    doc = JSON.parse(text);
  } catch {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start === -1 || end <= start) return null;
    try {
      doc = JSON.parse(text.slice(start, end + 1));
    } catch {
      return null;
    }
  }
  const diagnostics = Array.isArray(doc?.diagnostics) ? doc.diagnostics : [];
  const errors = diagnostics
    .filter((d) => String(d?.severity ?? "").toLowerCase() === "error")
    .map((d) => ({
      file: String(d?.location?.path ?? "").replace(/\\/g, "/"),
      line: Number(d?.location?.start?.line ?? 0),
      column: Number(d?.location?.start?.column ?? 0),
      rule: String(d?.category ?? ""),
      message: String(d?.message ?? ""),
    }));
  const warnings = diagnostics.filter((d) => String(d?.severity ?? "").toLowerCase() === "warning").length;
  return { errors, warnings };
}

function stripWorkspacePrefix(file, root) {
  const f = String(file ?? "").replace(/\\/g, "/");
  const r = String(root ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
  return r && f.startsWith(`${r}/`) ? f.slice(r.length + 1) : f;
}

/**
 * Judge the changed files of one workspace by its lint entry. Pure enough to
 * pin with an injected `exec` (tests); the real call spawns the workspace's
 * biome synchronously with a bounded timeout.
 */
export function judgeLint({
  workspace = null,
  changedFiles = null,
  exists = existsSync,
  readFile = readFileSync,
  exec = execFileSync,
  timeout = 60_000,
} = {}) {
  const entry = detectLintEntry(workspace, { exists, readFile });
  if (entry.kind === "none") {
    return { status: "not_applicable", reason: LINT_NOT_APPLICABLE_REASON, evidence: { workspace, entry: null } };
  }
  if (entry.kind === "error" || entry.kind === "declared") {
    return { status: "unknown", reason: entry.reason, evidence: { workspace } };
  }
  if (!Array.isArray(changedFiles)) {
    return { status: "unknown", reason: "changedFiles not supplied — cannot judge lint", evidence: { workspace } };
  }
  const files = lintableChangedFiles(changedFiles).filter((f) => exists(path.join(workspace, f)));
  if (files.length === 0) {
    return { status: "pass", reason: null, evidence: { workspace, files: [], errors: [], warnings: 0 } };
  }
  const args = ["check", "--reporter=json", ...files];
  let stdout = "";
  let stderr = "";
  let code = 0;
  try {
    stdout = String(exec(entry.bin, args, {
      cwd: workspace,
      encoding: "utf8",
      timeout,
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 16 * 1024 * 1024,
    }) ?? "");
  } catch (err) {
    code = typeof err?.status === "number" ? err.status : 1;
    stdout = String(err?.stdout ?? "");
    stderr = String(err?.stderr ?? "");
    if (err?.code === "ENOENT" || err?.code === "ETIMEDOUT" || err?.signal) {
      return {
        status: "unknown",
        reason: `lint runner failed to execute: ${String(err?.message ?? err)}`,
        evidence: { workspace, files },
      };
    }
  }
  const report = parseBiomeReport(stdout);
  if (!report) {
    const tailText = (stdout || stderr || "").trim().slice(-300);
    return {
      status: "unknown",
      reason: `lint output unparseable: ${tailText || "empty"}`,
      evidence: { workspace, files },
    };
  }
  const errors = report.errors.map((e) => ({ ...e, file: stripWorkspacePrefix(e.file, workspace) }));
  if (errors.length > 0) {
    const named = errors.slice(0, 5).map((e) => `${e.file}:${e.line}`).join(", ");
    const more = errors.length > 5 ? ` (+${errors.length - 5} more)` : "";
    return {
      status: "fail",
      reason: `lint error(s) in changed files: ${named}${more}`,
      evidence: { workspace, files, errors, warnings: report.warnings },
    };
  }
  if (code !== 0) {
    if (/no files were processed/iu.test(stderr)) {
      return {
        status: "not_applicable",
        reason: "lint_entry_ignores_changed_files",
        evidence: { workspace, files },
      };
    }
    return {
      status: "unknown",
      reason: `lint exited ${code} without error-level diagnostics`,
      evidence: { workspace, files, warnings: report.warnings },
    };
  }
  return { status: "pass", reason: null, evidence: { workspace, files, errors: [], warnings: report.warnings } };
}

/**
 * Build the `probes.lint` hook for one card's repo. The probe always answers:
 * a repo with no lint entry gets the explicit `not_applicable_lint_entry`
 * verdict rather than the check silently disappearing. `evidence` is threaded
 * by runTideGate so the probe judges the card's real changed-file list and the
 * worktree that was actually observed.
 */
export function buildLintProbe({ repoLoc = null, ...deps } = {}) {
  return async (task, evidence = {}) => judgeLint({
    workspace: evidence?.workspace ?? repoLoc ?? task?.[TASK_FIELDS.repo] ?? null,
    changedFiles: evidence?.changedFiles ?? null,
    ...deps,
  });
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
// ── eval-delta：tide-* 自优化 change 的合入闸门（tide-eval/v2 P2）───────────────
//
// 只有 `tide-*` 自优化 change 的 merge 卡（`bl-<change>--merge`）被要求带一段
// `eval delta`（设计文档 docs/tide-eval-observability-v2.md §4）：合入说明里写清
// 这次改动前后指标怎么动（done_cards_aligned / gate_pass_code /
// slot_hours_per_card / replay 至少两项）。缺 → gate 判 unknown（挡住 merge），
// 除非显式豁免（env TIDE_WAIVE_EVAL=1 或卡上 source.tide.waiveEvalDelta）。
export const EVAL_DELTA_CHECK_ID = "eval-delta";
export const EVAL_DELTA_KEYS = Object.freeze(["done_cards_aligned", "gate_pass_code", "slot_hours_per_card", "replay"]);
export function changeOfMergeTask(taskId) {
  return String(taskId ?? "").replace(/^bl-/, "").replace(/--merge$/, "");
}
export function isTideSelfOptMergeTask(task, taskId = null) {
  const id = String(taskId ?? task?.taskId ?? task?.[TASK_FIELDS.taskId] ?? "");
  if (!/--merge$/.test(id)) return false;
  const tide = task?.card?.source?.tide ?? {};
  return /^tide-/.test(changeOfMergeTask(id)) || tide.evalDeltaRequired === true;
}
export function evalDeltaWaiverSource(task) {
  if (String(process.env.TIDE_WAIVE_EVAL ?? "") === "1") return "env:TIDE_WAIVE_EVAL";
  const tide = task?.card?.source?.tide ?? {};
  if (tide.waiveEvalDelta === true) return "card:waiveEvalDelta";
  return null;
}
/** 从一段文本里抽 `eval delta` 段（标题/行内均可，向后 1200 字符内找 key: value）。 */
export function parseEvalDelta(text) {
  const src = String(text ?? "");
  const m0 = src.match(/eval[\s_-]?delta/i);
  if (!m0 || m0.index == null) return null;
  const tail = src.slice(m0.index, m0.index + 1200);
  const found = {};
  for (const k of EVAL_DELTA_KEYS) {
    const m = tail.match(new RegExp(`${k}\\s*[:：]\\s*([^\\n]+)`));
    if (m && m[1].trim()) found[k] = m[1].trim();
  }
  return Object.keys(found).length >= 2 ? found : null;
}
/** 先看回合输出（steward 的合并报告），再看 worktree 里改到的 .md/.txt/.yml 文件。 */
export function evalDeltaFromEvidence(evidence = {}) {
  for (const t of [evidence?.output, evidence?.text]) {
    const d = parseEvalDelta(t);
    if (d) return { delta: d, source: "turn-output" };
  }
  const ws = typeof evidence?.workspace === "string" && evidence.workspace ? evidence.workspace : null;
  const files = Array.isArray(evidence?.changedFiles) ? evidence.changedFiles : [];
  if (ws) {
    for (const raw of files.slice(0, 60)) {
      const rel = String(raw ?? "").trim().replace(/\\/g, "/").replace(/^\.\//, "");
      if (!rel || rel.startsWith("/") || rel.split("/").includes("..")) continue;
      if (!/\.(md|txt|ya?ml)$/i.test(rel)) continue;
      try {
        const body = readFileSync(path.join(ws, rel), "utf8").slice(0, 60_000);
        const d = parseEvalDelta(body);
        if (d) return { delta: d, source: `file:${rel}` };
      } catch { /* 文件读不到就跳过 */ }
    }
  }
  return null;
}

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
      // 2026-12-19 泵停摆根因（第五层 / 台账膨胀）：这里曾把**全部**越界路径塞进
      // evidence.outside。实测一个 merge 卡单行 detail 445KB / 5661 条路径，而这条
      // 检查的判词是「recorded, not blocking」——它不是判据，是备注。后果：该
      // task 的 80 行事件 = 31MB；`tide admit` 在 inspect 里按 change 逐个读轨迹，
      // 主线程 100% 停在 sqlite 溢出页读（vdbecolumnFromOverflow → pread）。
      // 现在 outside 只保留前 20 条具名样本 + outsideTotal 记真实总数：诊断信息
      // 足够（能看出是哪些目录），体积恒定在 KB 级，且**键名不变**——既有读者
      // 与测试（test-tide-stories / test-tide-task-fields / tide-gate.test）里
      // `Array.isArray(evidence.outside)` 与单条样本的 deepEqual 都继续成立。
      const SAMPLE = 20;
      checks.push(check(
        "file-whitelist",
        "pass",
        `${outside.length} path(s) outside derived scope — recorded, not blocking`,
        { outside: outside.slice(0, SAMPLE), outsideTotal: outside.length, outsideTruncated: outside.length > SAMPLE },
      ));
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
  let envGatedOnlyPending = false;
  if (typeof probes.acceptance !== "function") {
    checks.push(check("acceptance", "unknown", "acceptance probe not wired"));
  } else {
    const items = await probes.acceptance(task);
    const split = splitAcceptanceByClass(Array.isArray(items) ? items : [], envGatedIds);
    if (!Array.isArray(items) || items.length === 0) {
      checks.push(check("acceptance", "unknown", "acceptance probe returned no verdicts"));
    } else if (split.codeable.length === 0 && envGatedIds.length > 0 && split.pending.length === 0) {
      // 2026-12-24: every declared criterion is environment-gated AND every
      // one of them came back `pass` from the probe (verified elsewhere) —
      // nothing is owed, so acceptance is genuinely met. Before this, the
      // branch below ran unconditionally and returned `unknown` forever:
      // platform-single-node-unpin--1.1 / platform-data-migration-cheap5--1.1
      // sat blocked with all items pass and pending=[] (no tail to env-round).
      checks.push(check("acceptance", "pass",
        "all criteria are environment-gated and verified", { items, pending: [], envGatedOnly: true }));
    } else if (split.codeable.length === 0 && envGatedIds.length > 0) {
      // Only device-tail verdicts, at least one still pending: nothing this
      // round can judge is a pass, and pretending "all codeable criteria
      // passed" would be an empty green. The aggregate below turns this exact
      // shape into `env_gated_pending` (never `unknown`): unknown means
      // "could not judge", but here every judgeable check passed and a named
      // device tail is owed — which is what `tide env-round` requires.
      envGatedOnlyPending = true;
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
    // openspec 与 ci/lint 同口径：执行计划卡不是 OpenSpec change，探针可返回
    // not_applicable（由调用方按 execution-plan/1 显式判定），不能被吞成 unknown。
    const status = r?.status === "pass" || r?.status === "fail" || r?.status === "not_applicable" ? r.status : "unknown";
    checks.push(check("openspec", status, status === "pass" ? null : (r?.reason ?? "strict verdict unavailable"), r ?? null));
  }

  // 5) Lint — the card's changed code files judged by the repo's lint entry
  // (tide-gate-judgment-quality 1.1). Only evaluated when a lint probe is
  // wired OR the observed worktree carries a lint entry: unit fixtures that
  // pass no workspace keep the historical four-id check list untouched, while
  // any real repo with a lint entry (and every backlog dispatch, which injects
  // the probe so an entry-less repo is explicitly `not_applicable`) is judged.
  const lintWorkspace = typeof evidence.workspace === "string" && evidence.workspace ? evidence.workspace : null;
  const lintProbe = typeof probes.lint === "function"
    ? probes.lint
    : lintWorkspace && detectLintEntry(lintWorkspace).kind !== "none"
      ? buildLintProbe({ repoLoc: lintWorkspace })
      : null;
  if (lintProbe) {
    let r = null;
    try {
      r = await lintProbe(task, evidence);
    } catch (err) {
      r = { status: "unknown", reason: `lint probe failed: ${String(err?.message ?? err)}` };
    }
    const status = r?.status === "pass" || r?.status === "fail" || r?.status === "unknown" || r?.status === "not_applicable"
      ? r.status
      : "unknown";
    const reason = status === "pass" ? (r?.reason ?? null) : (r?.reason ?? "lint verdict unavailable");
    checks.push(check(LINT_CHECK_ID, status, reason, r ?? null));
  }

  // 6) eval-delta — 仅 tide-* 自优化 change 的 merge 卡（其余卡检查列表不变）。
  if (isTideSelfOptMergeTask(task)) {
    const waiveSrc = evalDeltaWaiverSource(task);
    const hit = waiveSrc ? null : evalDeltaFromEvidence(evidence);
    if (waiveSrc) {
      checks.push(check(EVAL_DELTA_CHECK_ID, "pass", `waived (${waiveSrc})`, { waived: true, source: waiveSrc }));
    } else if (hit) {
      checks.push(check(EVAL_DELTA_CHECK_ID, "pass", null, { delta: hit.delta, source: hit.source }));
    } else {
      checks.push(check(EVAL_DELTA_CHECK_ID, "unknown",
        "eval delta missing — merge 报告需带 `eval delta` 段（done_cards_aligned / gate_pass_code / slot_hours_per_card / replay 至少两项），或显式豁免（TIDE_WAIVE_EVAL=1 / card waiveEvalDelta）"));
    }
  }

  const anyFail = checks.some((c) => c.status === "fail");
  const anyUnknown = checks.some((c) => c.status === "unknown");
  // not_applicable is judged-and-not-blocking: it neither fails nor muddies the
  // aggregate (only `unknown` does — "could not judge").
  let verdict = anyFail ? "block" : anyUnknown ? "unknown" : "pass";
  // Env-gated-only cards (2026-12-24): the ONLY non-pass check is acceptance
  // and every criterion is a device tail. When other checks are all satisfied
  // that is the fourth verdict, not `unknown` — otherwise env-round refuses
  // ("只有 gate=env_gated_pending 的任务才有环境门尾巴可补") and the card can
  // never leave blocked.
  if (envGatedOnlyPending && verdict === "unknown"
    && !checks.some((c) => c.id !== "acceptance" && c.status === "unknown")) {
    verdict = ENV_GATED_PENDING;
  }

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
    missing: checks.filter((c) => !gateCheckSatisfied(c)
      // Env-gated-only pending: acceptance is not an unmet debt but the tail
      // itself (envGatedPending names it); same shape as a pass + pending tail.
      && !(envGatedOnlyPending && verdict === ENV_GATED_PENDING && c.id === "acceptance")).map((c) => c.id),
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
