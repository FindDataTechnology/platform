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

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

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
]);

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
    const extra = item.kind === "browser-steps" ? { steps: item.steps ?? null, provider: item.provider ?? null } : {};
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
        try {
          execFileSync("sh", ["-c", cmd], {
            cwd: root,
            stdio: "pipe",
            timeout: Number(assertion.timeoutMs) > 0 ? Number(assertion.timeoutMs) : 120_000,
          });
          return true;
        } catch (err) {
          // A command that ran and failed is a judged FAIL; a command that
          // could not run at all (ENOENT of the shell itself) is unknown.
          if (err?.code === "ENOENT" && !err?.status) return null;
          return false;
        }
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
        try {
          const out = execFileSync("sh", ["-c", cmd], {
            cwd: root,
            stdio: "pipe",
            timeout: Number(assertion.timeoutMs) > 0 ? Number(assertion.timeoutMs) : 120_000,
          });
          return String(out ?? "").includes(needle);
        } catch (err) {
          if (err?.code === "ENOENT" && !err?.status) return null;
          // 命令跑了但失败：把它的输出也拿来判（有些判据允许非零退出但仍打印 verdict）
          const out = String(err?.stdout ?? "");
          if (out) return out.includes(needle);
          return false;
        }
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
