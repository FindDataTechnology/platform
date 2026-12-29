// ── Acceptance vocabulary + evaluator (a facet capability) ──────────────────
//
// This is the "task construction + judging" core: the card criteria vocabulary
// (kinds), the normalizers (blueprint + run-card tiers) and the deterministic
// evaluator. It lived inside the platform's server/task-flow.js; tide depends on
// it and tide is built ON facet, so the vocabulary belongs in facet — platform
// re-exports it for compatibility, tide imports it directly, and neither pulls
// the platform's task-engine / fleets-db / credentials graph.
//
// Pure: no I/O beyond reading a card artifact inside a declared workspace, no
// platform model. Same posture as the original: `unknown` is a first-class
// outcome and NEVER a pass.

import { spawn, spawnSync, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// ── shared (blueprint) kinds ────────────────────────────────────────────────
export const MACHINE_ASSERTION_KINDS = ["post-materialized", "first-round-fired", "report-landed", "escalate-bounded"];
export const TRIAL_ASSERTION_KINDS = [...MACHINE_ASSERTION_KINDS, "llm-judged"];
export const JUDGE_ASSERTION_CAP = Number(process.env.BLUEPRINT_JUDGE_MAX || 8);

/** Normalize the shared/blueprint tier: { id, kind, target?, expect?, rubric? }. */
export function normalizeAcceptance(acceptance) {
  const list = Array.isArray(acceptance) ? acceptance : [];
  const assertions = [];
  const errors = [];
  list.forEach((item, i) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      errors.push({ error: `acceptance[${i}] must be an object of { id, kind, target?, expect? }`, entry: `acceptance[${i}]`, code: "acceptance_entry_invalid" });
      return;
    }
    const id = typeof item.id === "string" && item.id.trim() ? item.id : `a${i + 1}`;
    const kind = item.kind;
    if (!TRIAL_ASSERTION_KINDS.includes(kind)) {
      errors.push({ error: `acceptance[${i}] '${id}' declares unsupported assertion kind '${kind ?? "(none)"}' (supported: ${TRIAL_ASSERTION_KINDS.join(", ")})`, entry: `acceptance[${i}].kind`, code: "acceptance_kind_unsupported" });
    }
    if (item.target !== undefined && typeof item.target !== "string") {
      errors.push({ error: `acceptance[${i}] '${id}' target must be a post title when present`, entry: `acceptance[${i}].target`, code: "acceptance_target_invalid" });
    }
    if (kind === "escalate-bounded" && item.expect !== undefined && !Number.isFinite(item.expect)) {
      errors.push({ error: `acceptance[${i}] '${id}' expect must be a number for escalate-bounded`, entry: `acceptance[${i}].expect`, code: "acceptance_expect_invalid" });
    }
    let rubric = null;
    if (kind === "llm-judged") {
      if (typeof item.rubric !== "string" || !item.rubric.trim()) {
        errors.push({ error: `acceptance[${i}] '${id}' llm-judged needs a non-empty rubric (the acceptance text the judge reads)`, entry: `acceptance[${i}].rubric`, code: "acceptance_rubric_required" });
      } else {
        rubric = item.rubric.trim();
      }
    }
    assertions.push({ id, kind, target: item.target ?? null, expect: item.expect ?? null, ...(rubric ? { rubric } : {}) });
  });
  const judged = assertions.filter((a) => a.kind === "llm-judged");
  if (judged.length > JUDGE_ASSERTION_CAP) {
    errors.push({ error: `this blueprint declares ${judged.length} llm-judged assertions, over the cap of ${JUDGE_ASSERTION_CAP} (each one is a model call) — merge or drop some`, entry: "acceptance", code: "acceptance_judge_cap" });
  }
  return { assertions, errors };
}

// ── card / run-card kinds (the wider vocabulary tide cards use) ─────────────
export const CARD_ASSERTION_KINDS = Object.freeze([
  ...TRIAL_ASSERTION_KINDS,
  "artifact-exists",
  "command-succeeds",
  "output-contains",
  "file-contains",
  "exit-code",
  "browser-steps",
  "metric-assertion",
]);

// Card-tier metric assertion ops (mirrors lib/verify-metric-evidence.js; kept
// inline so the facet-acceptance package remains dependency-free).
const METRIC_ASSERTION_OPS = Object.freeze(["gt", "gte", "lt", "lte", "eq", "neq"]);
const METRIC_OP_ALIASES = Object.freeze({
  ">": "gt", ">=": "gte", "≥": "gte", "<": "lt", "<=": "lte", "≤": "lte", "≠": "neq",
  "=": "eq", "==": "eq", "===": "eq", "!=": "neq", "!==": "neq",
  ge: "gte", le: "lte", ne: "neq",
});
function canonicalMetricOp(op) {
  const raw = String(op ?? "").trim().toLowerCase();
  return METRIC_OP_ALIASES[raw] ?? (METRIC_ASSERTION_OPS.includes(raw) ? raw : null);
}

/** Normalize the card/run-card tier, merging the shared tier's validation. */
export function normalizeCardAcceptance(acceptance) {
  const errors = [];
  const list = Array.isArray(acceptance) ? acceptance : [];
  const extension = [];
  const shared = [];
  list.forEach((item, i) => {
    const kind = item?.kind;
    if (!CARD_ASSERTION_KINDS.includes(kind)) {
      errors.push({ error: `acceptance[${i}] declares unsupported assertion kind '${kind ?? "(none)"}' (supported: ${CARD_ASSERTION_KINDS.join(", ")})` });
      return;
    }
    if (TRIAL_ASSERTION_KINDS.includes(kind)) shared.push(item);
    else extension.push(item);
  });
  const normalizedShared = normalizeAcceptance(shared);
  errors.push(...(normalizedShared.errors ?? []));
  const asserted = (normalizedShared.assertions ?? []).map((a) => ({ ...a }));
  for (const item of extension) {
    const id = typeof item.id === "string" && item.id.trim() ? item.id : `a${asserted.length + 1}`;
    if (item.target !== undefined && typeof item.target !== "string") {
      errors.push({ error: `acceptance '${id}' target must be a string when present` });
    }
    if (item.kind === "output-contains" && (typeof item.expect !== "string" || !item.expect.trim())) {
      errors.push({ error: `acceptance '${id}' (output-contains) needs an expect string` });
    }
    if (item.kind === "file-contains" && (typeof item.target !== "string" || !item.target.trim())) {
      errors.push({ error: `acceptance '${id}' (file-contains) needs a target path` });
    }
    if (item.kind === "file-contains" && (typeof item.expect !== "string" || !item.expect.trim())) {
      errors.push({ error: `acceptance '${id}' (file-contains) needs an expect string` });
    }
    if (item.kind === "artifact-exists" && (typeof item.target !== "string" || !item.target.trim())) {
      errors.push({ error: `acceptance '${id}' (artifact-exists) needs a target path` });
    }
    if (item.kind === "exit-code" && !Number.isFinite(Number(item.expect))) {
      errors.push({ error: `acceptance '${id}' (exit-code) needs a numeric expect` });
    }
    if (item.kind === "browser-steps" && (!Array.isArray(item.steps) || item.steps.length === 0)) {
      errors.push({ error: `acceptance '${id}' (browser-steps) needs a non-empty steps array` });
    }
    if (item.kind === "metric-assertion") {
      if (typeof item.metric !== "string" || !item.metric.trim()) {
        errors.push({ error: `acceptance '${id}' (metric-assertion) needs a metric id` });
      }
      if (!canonicalMetricOp(item.op)) {
        errors.push({ error: `acceptance '${id}' (metric-assertion) op must be one of ${METRIC_ASSERTION_OPS.join("|")}` });
      }
      if (item.threshold === undefined || item.threshold === null || !Number.isFinite(Number(item.threshold))) {
        errors.push({ error: `acceptance '${id}' (metric-assertion) needs a numeric threshold` });
      }
      if (item.evidence !== undefined && (typeof item.evidence !== "string" || !item.evidence.trim() || path.isAbsolute(item.evidence))) {
        errors.push({ error: `acceptance '${id}' (metric-assertion) evidence must be a workspace-relative path` });
      }
      if (item.maxAgeSec !== undefined && item.maxAgeSec !== null && (!Number.isFinite(Number(item.maxAgeSec)) || Number(item.maxAgeSec) <= 0)) {
        errors.push({ error: `acceptance '${id}' (metric-assertion) maxAgeSec must be positive` });
      }
    }
    let extra = item.kind === "browser-steps" ? { steps: item.steps ?? null, provider: item.provider ?? null } : {};
    if (item.kind === "metric-assertion") {
      const op = canonicalMetricOp(item.op);
      extra = {
        metric: typeof item.metric === "string" ? item.metric.trim() : null,
        op: op ?? null,
        threshold: item.threshold === undefined || item.threshold === null ? null : Number(item.threshold),
        ...(typeof item.evidence === "string" && item.evidence.trim() ? { evidence: item.evidence.trim() } : {}),
        ...(item.maxAgeSec !== undefined && item.maxAgeSec !== null && Number(item.maxAgeSec) > 0 ? { maxAgeSec: Number(item.maxAgeSec) } : {}),
      };
    }
    // timeoutMs: the evaluator's command-succeeds branch already reads
    // `assertion.timeoutMs` (default 120_000), but this normalizer rebuilt
    // every extension assertion from {id, kind, target, expect} and silently
    // dropped it — so a tasks.yaml `timeoutMs: 1800000` never reached the
    // evaluator and a 16-minute suite was judged fail at the 120s default
    // (measured 2026-12-20: law-bench add-ontology-event-units 1.5). Carry it
    // through when it is a positive number; a bad value is not invented here.
    const timeoutMs = Number(item.timeoutMs) > 0 ? Number(item.timeoutMs) : null;
    asserted.push({ id, kind: item.kind, target: item.target ?? null, expect: item.expect ?? null, ...(timeoutMs ? { timeoutMs } : {}), ...extra });
  }
  const judged = asserted.filter((a) => a.kind === "llm-judged");
  if (judged.length > JUDGE_ASSERTION_CAP) {
    errors.push({ error: `this flow station declares ${judged.length} llm-judged assertions, over the cap of ${JUDGE_ASSERTION_CAP} (each one is a model call) — merge or drop some` });
  }
  return { assertions: asserted, errors };
}

// ── evaluator ───────────────────────────────────────────────────────────────
export function evaluateAcceptance(acceptance, evidence, { judge = null } = {}) {
  const declared = Array.isArray(acceptance) ? acceptance : [];
  if (declared.length === 0) {
    return { outcome: "no-criteria", machine: [], judged: [], failed: [], unknown: [] };
  }
  const machine = [];
  const judged = [];
  const failed = [];
  const unknown = [];
  for (const a of declared) {
    const id = a?.id ?? "(unnamed)";
    if (a?.kind === "llm-judged") {
      if (typeof judge !== "function") {
        const item = { id, kind: "llm-judged", outcome: "unknown", reason: "no judge supplied" };
        judged.push(item);
        unknown.push(item);
        continue;
      }
      const passed = judge(a.rubric, evidence) === true;
      const item = { id, kind: "llm-judged", outcome: passed ? "pass" : "fail" };
      judged.push(item);
      if (!passed) failed.push(item);
      continue;
    }
    const verdict = machineAssertionPasses(a, evidence);
    const outcome = verdict === null ? "unknown" : verdict ? "pass" : "fail";
    const item = { id, kind: a?.kind ?? "unknown", outcome };
    machine.push(item);
    if (outcome === "fail") failed.push(item);
    if (outcome === "unknown") unknown.push(item);
  }
  return {
    outcome: failed.length > 0 ? "fail" : unknown.length > 0 ? "unknown" : "pass",
    machine,
    judged,
    failed,
    unknown,
  };
}

function machineAssertionPasses(assertion, evidence) {
  const ev = evidence ?? {};
  const facts = ev.facts ?? {};
  switch (assertion?.kind) {
    case "artifact-exists": {
      const p = assertion.target;
      const artifacts = Array.isArray(ev.artifacts) ? ev.artifacts : [];
      return artifacts.some((a) => a?.path === p && (a?.bytes ?? 0) > 0);
    }
    case "command-succeeds": {
      // Two call surfaces, two meanings — disambiguated by the CALLER, never
      // by guessing from `target` (a task-flow target is an ACTION NAME like
      // `list_library`, not a shell line; running it as a shell command broke
      // those tests on 67b73d9e1 shard 6):
      //  · facts.runCommand === true (tide card / story-scenario declarations)
      //    → RUN `target` in the workspace and judge its exit code. The
      //    worker's turn exit code says nothing about whether `node --test x`
      //    passes.
      //  · otherwise → the turn's success flag (task-flow's original meaning).
      // Refusals: no workspace / spawn error = null (unknown), never a silent
      // pass.
      // Spellings: the plan normalizer rewrites `command:` to `target:`, but a
      // card registered by an OLDER lane still carries the raw `command` key
      // (measured 12-13: 3.1's `command-succeeds` never executed → judged fail
      // against a real pass). Accept both spellings; `target` wins.
      const cmd = typeof assertion.target === "string" && assertion.target.trim()
        ? assertion.target
        : typeof assertion.command === "string" && assertion.command.trim() ? assertion.command : null;
      if (facts.runCommand === true && cmd) {
        const root = typeof facts.workspace === "string" && facts.workspace ? facts.workspace : null;
        if (!root) return null;
        const res = runProcessTreeSync("sh", ["-c", cmd], {
          cwd: root,
          timeoutMs: Number(assertion.timeoutMs) > 0 ? Number(assertion.timeoutMs) : 120_000,
        });
        // A command that ran and failed (or timed out) is a judged FAIL; a
        // command that could not run at all (ENOENT of the shell) is unknown.
        if (res.error === "ENOENT" && res.status === null) return null;
        return res.error ? false : res.status === 0 && !res.timedOut;
      }
      return ev.success === true;
    }
    case "output-contains": {
      const needle = assertion.expect;
      if (typeof needle !== "string") return null;
      // 2026-12-21: 声明了 command 的 output-contains 在 regate 路径上永远判红——
      // 本 evaluator 只读回合文本 ev.output，从不对该 kind 执行命令，而 regate
      // 的 ev.output 是空串。带 command 的判据（如 "openspec validate ... --strict"
      // 的 verdict 行）先执行命令再在输出里找子串；没有 command 的保持原语义。
      const cmd = typeof assertion.target === "string" && assertion.target.trim()
        ? assertion.target
        : typeof assertion.command === "string" && assertion.command.trim() ? assertion.command : null;
      if (cmd && facts.runCommand === true) {
        const root = typeof facts.workspace === "string" && facts.workspace ? facts.workspace : null;
        if (!root) return null;
        const res = runProcessTreeSync("sh", ["-c", cmd], {
          cwd: root,
          timeoutMs: Number(assertion.timeoutMs) > 0 ? Number(assertion.timeoutMs) : 120_000,
        });
        if (res.error === "ENOENT" && res.status === null) return null;
        // 超时输出不算数：避免挂起的命令在缓冲里留下半句 verdict 被误判 pass。
        if (res.timedOut) return false;
        if (res.error) return false;
        if (res.status === 0) return String(res.stdout ?? "").includes(needle);
        // 命令跑了但失败：把它的输出也拿来判（有些判据允许非零退出但仍打印 verdict）
        const out = String(res.stdout ?? "");
        if (out) return out.includes(needle);
        return false;
      }
      if (typeof ev.output !== "string") return null;
      return ev.output.includes(needle);
    }
    case "file-contains": {
      const root = typeof facts.workspace === "string" && facts.workspace ? facts.workspace : process.cwd();
      const text = readInside(root, assertion.target);
      if (text === null) return null;
      return typeof assertion.expect === "string" && text.includes(assertion.expect);
    }
    case "exit-code": {
      if (!Number.isFinite(Number(facts.exitCode))) return null;
      return Number(facts.exitCode) === Number(assertion.expect);
    }
    case "browser-steps": {
      const map = facts.browserSteps && typeof facts.browserSteps === "object" ? facts.browserSteps : {};
      const v = map[assertion.id];
      if (v === "pass") return true;
      if (v === "fail") return false;
      return null;
    }
    case "metric-assertion": {
      // Resolved by server/tide-acceptance-probe.js from recorded metric
      // evidence (verify-metric-evidence/1) — never from worker assertions.
      // Accept {status, detail, proof} or a bare status string.
      const map = facts.metricAssertions && typeof facts.metricAssertions === "object" ? facts.metricAssertions : {};
      const v = map[assertion.id];
      const status = typeof v === "string" ? v : v?.status;
      if (status === "pass") return true;
      if (status === "fail") return false;
      return null;
    }
    case "post-materialized":
      return facts.postMaterialized === true;
    case "first-round-fired":
      return facts.firstRoundFired === true;
    case "report-landed":
      return facts.reportLanded === true;
    case "escalate-bounded":
      return Number.isFinite(facts.escalations) && facts.escalations <= Number(assertion.expect);
    default:
      return null;
  }
}

function readInside(root, rel) {
  if (typeof rel !== "string" || !rel) return null;
  const base = path.resolve(root);
  const read = (spec) => {
    const absolute = path.resolve(base, spec);
    if (absolute !== base && !absolute.startsWith(base + path.sep)) return null;
    try {
      return fs.readFileSync(absolute, "utf8");
    } catch {
      return null;
    }
  };
  const direct = read(rel);
  if (direct !== null) return direct;
  // An ARCHIVED change moved to openspec/changes/archive/<date>-<id>/; a card
  // whose acceptance names openspec/changes/<id>/... would otherwise judge
  // unknown forever after archival — the archival IS the success state
  // (2026-12-11: bench-contract-parity, 14/14 ticks in the archived copy).
  const m = /^((?:\.\/)?openspec\/changes\/)([^/]+)(\/.*)$/.exec(rel);
  if (m) {
    const archiveDir = path.join(base, m[1].replace(/^\.\//, ""), "archive");
    try {
      for (const entry of fs.readdirSync(archiveDir)) {
        if (!entry.endsWith(`-${m[2]}`)) continue;
        const archived = read(path.posix.join(`${m[1].replace(/^\.\//, "")}archive/${entry}`, m[3]));
        if (archived !== null) return archived;
      }
    } catch { /* no archive dir: honest miss */ }
  }
  return null;
}

// ── Synchronous process-tree executor (self-contained: node: builtins only) ──
const HELPER_FLAG = "--facet-process-tree-helper";
const IS_WIN = process.platform === "win32";

function pidAlive(pid) {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code !== "ESRCH";
  }
}

function processTable() {
  try {
    return execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8", timeout: 5000 });
  } catch {
    return "";
  }
}

function descendantsOf(rootPid, psOut) {
  const root = Number(rootPid);
  if (!Number.isFinite(root) || root <= 0) return [];
  const byParent = new Map();
  for (const line of String(psOut ?? "").split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
    if (!m) continue;
    const pid = Number(m[1]);
    const ppid = Number(m[2]);
    if (!Number.isFinite(pid) || !Number.isFinite(ppid)) continue;
    if (!byParent.has(ppid)) byParent.set(ppid, []);
    byParent.get(ppid).push(pid);
  }
  const out = [];
  const seen = new Set([root]);
  const stack = [root];
  while (stack.length) {
    const cur = stack.pop();
    for (const pid of byParent.get(cur) ?? []) {
      if (seen.has(pid)) continue;
      seen.add(pid);
      out.push(pid);
      stack.push(pid);
    }
  }
  return out;
}

async function runHelper() {
  let payload;
  try {
    payload = JSON.parse(fs.readFileSync(0, "utf8"));
  } catch (err) {
    process.stdout.write(JSON.stringify({ status: null, signal: null, timedOut: false, stdout: "", stderr: "", error: `bad-helper-input: ${err?.message ?? err}` }));
    return;
  }
  const command = payload?.command;
  const args = Array.isArray(payload?.args) ? payload.args : [];
  const opts = payload?.opts ?? {};
  const maxBuffer = Number(opts.maxBuffer) > 0 ? Number(opts.maxBuffer) : 64 * 1024 * 1024;
  const killGraceMs = Math.max(0, Number(opts.killGraceMs ?? 1000) || 0);
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 0;
  const parentPid = process.ppid;
  const tracked = new Set();
  let child;
  try {
    child = spawn(command, args, {
      cwd: opts.cwd || undefined,
      env: opts.env || process.env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: !IS_WIN,
      windowsHide: true,
    });
  } catch (err) {
    process.stdout.write(JSON.stringify({ status: null, signal: null, timedOut: false, stdout: "", stderr: "", error: err?.code ?? String(err?.message ?? err) }));
    return;
  }
  if (Number.isFinite(child.pid)) tracked.add(child.pid);

  let stdout = "";
  let stderr = "";
  let outBytes = 0;
  let childClosed = false;
  let childCode = null;
  let childSignal = null;
  let triggered = null;
  let finished = false;
  let graceTimer = null;
  let deadlineTimer = null;
  let ppidTimer = null;
  let pollTimer = null;
  let hardTimer = null;

  const finish = () => {
    if (finished) return;
    finished = true;
    if (deadlineTimer) clearTimeout(deadlineTimer);
    if (graceTimer) clearTimeout(graceTimer);
    if (ppidTimer) clearInterval(ppidTimer);
    if (pollTimer) clearInterval(pollTimer);
    if (hardTimer) clearTimeout(hardTimer);
    const timedOut = Boolean(triggered);
    const result = {
      status: timedOut ? null : childCode,
      signal: timedOut ? (childSignal || "SIGKILL") : childSignal,
      timedOut,
      stdout,
      stderr,
      error: null,
      reason: triggered || undefined,
    };
    try { process.stdout.write(JSON.stringify(result)); } catch { /* parent gone */ }
    process.exit(0);
  };

  const snapshotTree = () => {
    if (IS_WIN || !Number.isFinite(child.pid)) return;
    for (const pid of descendantsOf(child.pid, processTable())) tracked.add(pid);
  };
  const signalTree = (sig) => {
    if (IS_WIN) {
      try { child.kill(sig); } catch { /* gone */ }
      return;
    }
    if (Number.isFinite(child.pid)) {
      try { process.kill(-child.pid, sig); } catch { /* already gone */ }
    }
    for (const pid of tracked) {
      try { process.kill(pid, sig); } catch { /* already gone */ }
    }
  };
  const treeDead = () => {
    if (!childClosed) return false;
    if (!IS_WIN && Number.isFinite(child.pid)) {
      try {
        process.kill(-child.pid, 0);
        return false;
      } catch (err) {
        if (err?.code !== "ESRCH") return false;
      }
    }
    for (const pid of tracked) if (pidAlive(pid)) return false;
    return true;
  };

  const trigger = (reason) => {
    if (triggered || finished) return;
    triggered = reason;
    // Snapshot BEFORE signalling: once the direct child dies its descendants
    // get reparented to PID 1 and the PPID tree is lost.
    snapshotTree();
    signalTree("SIGTERM");
    graceTimer = setTimeout(() => {
      snapshotTree();
      signalTree("SIGKILL");
      const deadline = Date.now() + 3000;
      pollTimer = setInterval(() => {
        if (treeDead() || Date.now() >= deadline) {
          // One last sweep of the group before reporting.
          signalTree("SIGKILL");
          finish();
        }
      }, 40);
      hardTimer = setTimeout(() => { signalTree("SIGKILL"); finish(); }, 3500);
    }, killGraceMs);
    // The grace timer must keep the helper alive.
    graceTimer.ref?.();
  };

  if (!IS_WIN && Number.isFinite(child.pid)) {
    // Parent (the caller blocked in spawnSync) death detection.
    ppidTimer = setInterval(() => {
      if (process.ppid !== parentPid || !pidAlive(parentPid)) trigger("parent_gone");
    }, 100);
  }
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) {
    process.on(sig, () => trigger(`signal:${sig}`));
  }
  if (timeoutMs > 0) {
    deadlineTimer = setTimeout(() => trigger("timeout"), timeoutMs);
  }

  child.stdout?.on("data", (buf) => {
    const chunk = Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf));
    outBytes += chunk.length;
    if (outBytes > maxBuffer) {
      trigger("stdout_overflow");
      return;
    }
    stdout += chunk.toString("utf8");
  });
  child.stderr?.on("data", (buf) => {
    stderr += Buffer.isBuffer(buf) ? buf.toString("utf8") : String(buf);
    if (stderr.length > maxBuffer) stderr = stderr.slice(0, maxBuffer);
  });
  child.on("error", (err) => {
    const code = err?.code ?? String(err?.message ?? err);
    if (finished) return;
    if (!triggered) {
      finished = true;
      if (deadlineTimer) clearTimeout(deadlineTimer);
      if (ppidTimer) clearInterval(ppidTimer);
      process.stdout.write(JSON.stringify({ status: null, signal: null, timedOut: false, stdout, stderr, error: code }));
      process.exit(0);
    }
  });
  child.on("close", (code, signal) => {
    childClosed = true;
    childCode = code;
    childSignal = signal;
    if (triggered) return; // forced cleanup path finishes after grace + SIGKILL
    finish();
  });
}

/** Spawn `command` (sync) and clean its whole tree on timeout/cancel/parent death. */
export function runProcessTreeSync(command, args = [], opts = {}) {
  let argv = Array.isArray(args) ? args : [];
  let cmd = command;
  if (Array.isArray(command)) {
    cmd = command[0];
    argv = command.slice(1);
  }
  if (typeof cmd !== "string" || !cmd) {
    return { ok: false, status: null, signal: null, timedOut: false, stdout: "", stderr: "", error: "ENOENT" };
  }
  const timeoutMs = Number(opts.timeoutMs ?? opts.timeout ?? 0) > 0 ? Number(opts.timeoutMs ?? opts.timeout) : 0;
  const maxBuffer = Number(opts.maxBuffer) > 0 ? Number(opts.maxBuffer) : 64 * 1024 * 1024;
  const payload = {
    command: cmd,
    args: argv,
    opts: {
      cwd: opts.cwd ?? null,
      env: opts.env ?? process.env,
      timeoutMs,
      killGraceMs: opts.killGraceMs ?? 1000,
      maxBuffer,
    },
  };
  const helper = path.resolve(fileURLToPath(import.meta.url));
  const r = spawnSync(process.execPath, [helper, HELPER_FLAG], {
    input: JSON.stringify(payload),
    encoding: "utf8",
    maxBuffer: maxBuffer + 4 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let parsed = null;
  try { parsed = JSON.parse(String(r.stdout ?? "")); } catch { /* fall through */ }
  if (!parsed || typeof parsed !== "object") {
    return {
      ok: false,
      status: null,
      signal: r.signal ?? null,
      timedOut: false,
      stdout: "",
      stderr: String(r.stderr ?? ""),
      error: r.error ? (r.error.code ?? String(r.error.message ?? r.error)) : "helper_failed",
    };
  }
  const status = parsed.status ?? null;
  const timedOut = parsed.timedOut === true;
  const error = parsed.error ?? null;
  return {
    ok: !error && !timedOut && status === 0,
    status,
    signal: parsed.signal ?? null,
    timedOut,
    stdout: String(parsed.stdout ?? ""),
    stderr: String(parsed.stderr ?? ""),
    error,
    ...(parsed.reason ? { reason: parsed.reason } : {}),
  };
}

if (process.argv[2] === HELPER_FLAG) {
  runHelper().catch((err) => {
    try {
      process.stdout.write(JSON.stringify({ status: null, signal: null, timedOut: false, stdout: "", stderr: "", error: String(err?.message ?? err) }));
    } catch { /* ignore */ }
    process.exit(0);
  });
}
