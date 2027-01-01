// ── Frontend CI evidence aggregation ─────────────────────────────────────────
//
// Turns the raw GitHub Actions artifacts of the frontend gates into ONE
// reproducible evidence package:
//
//   mobile-gates.yml  → parity report + api-backed viewport audit (light+dark)
//   app-e2e.yml       → android-e2e-evidence + ios-e2e-evidence (screenshots,
//                       recordings, catalog/index with sha256/bytes)
//
// The package is built INSIDE GitHub Actions by scripts/frontend-ci-evidence.mjs
// after the raw lanes finish. It never invents a pass: every run, artifact,
// screenshot, recording and trigger-path reuse is validated fail-closed. Output:
//
//   manifest.json                  machine-readable raw evidence inventory
//   README.md                      generated evidence summary (raw material)
//   tutorial.md                    generated customer-facing walkthrough
//   customer-view.json             customer-safe projection for tutorials/board
//   mobile-gates-<runId>/…         copied json/md reports from the artifacts
//   app-e2e-<runId>/…              copied android/ios index + store listing
//
// It also builds a `verify-evidence-bundle-spec/1` for the same evidence so
// CI can hand Tide a portable verify bundle (screenshots + recordings) without
// any manual copying. All external effects (gh/git) are injectable for tests.

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { scenarioHash } from "./blueprint-rules.js";
import { buildBundleFromSpec, verifyBundleIntegrity } from "./verify-evidence-bundle.js";

export const FRONTEND_CI_EVIDENCE_SCHEMA = "frontend-ci-evidence/1";
export const FRONTEND_CI_EVIDENCE_INDEX_SCHEMA = "frontend-ci-evidence-index/1";
export const FRONTEND_CI_CUSTOMER_VIEW_SCHEMA = "frontend-ci-customer-view/1";
export const FRONTEND_EVIDENCE_WORKFLOW = "frontend-evidence.yml";
export const FRONTEND_EVIDENCE_ARTIFACT = "frontend-ci-evidence";
export const FRONTEND_BUNDLE_ARTIFACT = "verify-evidence-bundle-frontend-ci-evidence";
export const FRONTEND_BUNDLE_CHANGE_ID = "frontend-ci-evidence";
export const FRONTEND_EVIDENCE_REPO = "FindDataTechnology/platform";
export const FRONTEND_EVIDENCE_BLUEPRINT = "product-blueprints/frontend-solution.yaml";
export const FRONTEND_EVIDENCE_STORY = "us-frontend-ci-evidence";
export const FRONTEND_EVIDENCE_SCENARIO = "A1";

export const EXPECTED_ROUTES = Object.freeze([
  "/",
  "/login",
  "/chat",
  "/inbox",
  "/settings",
  "/fleet",
  "/projects",
  "/machines",
  "/abilities",
  "/domains",
  "/tide",
]);
export const EXPECTED_MOBILE_FLOWS = Object.freeze([
  "capture",
  "charts",
  "chat-stream",
  "language-switch",
  "pairing",
  "tabs",
  "zhiyu",
  "zhiyu-attachment",
]);
export const MOBILE_ARTIFACT_NAMES = Object.freeze({
  android: "android-e2e-evidence",
  ios: "ios-e2e-evidence",
});
export const LANE_WORKFLOWS = Object.freeze({
  mobileGates: ".github/workflows/mobile-gates.yml",
  appE2e: ".github/workflows/app-e2e.yml",
});

export class FrontendEvidenceError extends Error {
  constructor(code, message, details = []) {
    super(message);
    this.name = "FrontendEvidenceError";
    this.code = code;
    this.details = Array.isArray(details) ? details.map(String) : [String(details)];
  }
}

function fail(code, message, details = []) {
  throw new FrontendEvidenceError(code, message, details);
}

const isObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const nonEmpty = (v) => typeof v === "string" && v.trim().length > 0;
const toPosix = (p) => String(p).split(path.sep).join("/");

export function sha256File(abs) {
  return createHash("sha256").update(readFileSync(abs)).digest("hex");
}

function normSha(v) {
  const s = String(v ?? "").trim().toLowerCase();
  return /^[0-9a-f]{7,40}$/.test(s) ? s : null;
}

export function commitMatches(a, b) {
  const x = normSha(a);
  const y = normSha(b);
  if (!x || !y) return false;
  const len = Math.min(x.length, y.length);
  return x.slice(0, len) === y.slice(0, len);
}

function isSafeRelPath(p) {
  if (!nonEmpty(p) || p.includes("\\") || p.startsWith("/") || /^[A-Za-z]:/.test(p)) return false;
  return p.split("/").every((part) => part && part !== "." && part !== "..");
}

function resolveInside(root, rel) {
  if (!isSafeRelPath(String(rel ?? "").replace(/\\/g, "/"))) return null;
  const rootAbs = path.resolve(root);
  const abs = path.resolve(rootAbs, rel);
  return abs === rootAbs || abs.startsWith(rootAbs + path.sep) ? abs : null;
}

export function walkFiles(root, { skipDirs = new Set([".git", "node_modules"]) } = {}) {
  const rootAbs = path.resolve(root);
  const out = [];
  if (!existsSync(rootAbs)) return out;
  const walk = (dir) => {
    for (const ent of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (ent.isDirectory()) {
        if (!skipDirs.has(ent.name)) walk(path.join(dir, ent.name));
      } else if (ent.isFile()) {
        out.push(path.join(dir, ent.name));
      }
    }
  };
  walk(rootAbs);
  return out;
}

/** Find files whose basename or relative path satisfies predicate. */
function findFiles(root, name) {
  return walkFiles(root).filter((abs) => path.basename(abs) === name);
}

function readJsonFile(abs, label = abs) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(abs, "utf8"));
  } catch (err) {
    fail("JSON_UNREADABLE", `${label} is not valid JSON: ${err?.message ?? err}`);
  }
  if (!isObject(parsed)) fail("JSON_INVALID", `${label} must be a JSON object`);
  return parsed;
}

// ─── workflow trigger-path parser (zero deps, only the subset workflows use) ──

function stripYamlComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (ch === quote && line[i - 1] !== "\\") quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "#") {
      return line.slice(0, i);
    }
  }
  return line;
}

function parseQuotedList(text) {
  const out = [];
  const re = /"([^"]+)"|'([^']+)'/g;
  for (let m = re.exec(text); m; m = re.exec(text)) out.push(m[1] ?? m[2]);
  return out;
}

/** Extract `on.push.paths` from a GitHub workflow file (multiline or inline). */
export function extractPushPaths(text, label = "workflow") {
  const lines = String(text ?? "").split(/\r?\n/);
  const onIdx = lines.findIndex((l) => /^on:\s*(?:#.*)?$/.test(l));
  if (onIdx < 0) fail("WORKFLOW_TRIGGER_MISSING", `${label}: no top-level on:`);
  let pushIdx = -1;
  let onIndent = 0;
  for (let i = onIdx + 1; i < lines.length; i += 1) {
    const raw = stripYamlComment(lines[i]).replace(/\s+$/, "");
    if (!raw.trim()) continue;
    const indent = raw.length - raw.trimStart().length;
    if (indent === 0) break;
    if (/^\s*push:\s*$/.test(raw)) {
      pushIdx = i;
      onIndent = indent;
      break;
    }
    if (/^\s*push:\s*\{/.test(raw)) pushIdx = i;
    if (/^\s*push:\s*\S/.test(raw) && !/^\s*push:\s*$/.test(raw)) {
      // inline mapping like `push: { branches: [main] }` has no paths — not supported fail-closed
      pushIdx = i;
    }
  }
  if (pushIdx < 0) fail("WORKFLOW_TRIGGER_MISSING", `${label}: no on.push trigger`);
  const paths = [];
  // Inline forms: push: { ... paths: [...] } or push: { branches... }
  const pushLine = stripYamlComment(lines[pushIdx]);
  if (/^\s*push:\s*\{/.test(pushLine)) {
    const m = /paths:\s*\[([^\]]*)\]/.exec(pushLine);
    if (!m) fail("WORKFLOW_TRIGGER_MISSING", `${label}: inline push trigger has no paths[]`);
    paths.push(...parseQuotedList(m[1]));
    if (paths.length === 0) fail("WORKFLOW_TRIGGER_MISSING", `${label}: inline paths[] is empty`);
    return paths;
  }
  for (let i = pushIdx + 1; i < lines.length; i += 1) {
    const raw = stripYamlComment(lines[i]).replace(/\s+$/, "");
    if (!raw.trim()) continue;
    const indent = raw.length - raw.trimStart().length;
    if (indent <= onIndent) break;
    const trimmed = raw.trim();
    if (/^paths:\s*\[/.test(trimmed)) {
      const m = /^paths:\s*\[([^\]]*)\]/.exec(trimmed);
      if (m) paths.push(...parseQuotedList(m[1]));
      continue;
    }
    if (/^paths:\s*$/.test(trimmed)) {
      for (let j = i + 1; j < lines.length; j += 1) {
        const sub = stripYamlComment(lines[j]).replace(/\s+$/, "");
        if (!sub.trim()) continue;
        const subIndent = sub.length - sub.trimStart().length;
        if (subIndent <= indent) break;
        const sm = /^\s*-\s*("([^"]+)"|'([^']+)'|([^\s"'][^#]*?))\s*$/.exec(sub);
        if (sm) paths.push((sm[2] ?? sm[3] ?? sm[4] ?? "").trim());
      }
      break;
    }
  }
  if (paths.length === 0) fail("WORKFLOW_TRIGGER_MISSING", `${label}: on.push.paths missing or empty`);
  return paths;
}

export function globToRegExp(glob) {
  let re = "^";
  for (let i = 0; i < glob.length; i += 1) {
    const ch = glob[i];
    if (ch === "*") {
      if (glob[i + 1] === "*") {
        if (glob[i + 2] === "/") {
          re += "(?:.*/)?";
          i += 2;
        } else {
          re += ".*";
          i += 1;
        }
      } else {
        re += "[^/]*";
      }
    } else if (ch === "?") {
      re += "[^/]";
    } else {
      re += ch.replace(/[|\\{}()[\]^$+*?.]/g, "\\$&");
    }
  }
  return new RegExp(`${re}$`);
}

export function pathMatchesAny(patterns, file) {
  const rel = toPosix(String(file ?? "").replace(/^\.\//, ""));
  return (Array.isArray(patterns) ? patterns : []).some((p) => {
    try {
      return globToRegExp(String(p)).test(rel);
    } catch {
      return false;
    }
  });
}

export function loadLaneTriggerPaths({ workspace, workflowFile = null, workflowText = null, lane = null } = {}) {
  const rel = workflowFile ?? (lane ? LANE_WORKFLOWS[lane] : null);
  if (!rel) fail("WORKFLOW_TRIGGER_MISSING", "workflowFile or lane is required");
  const text = workflowText ?? readFileSync(path.resolve(workspace, rel), "utf8");
  return extractPushPaths(text, rel);
}

// ─── blueprint scenario extraction (G/W/T only, no YAML dependency) ──────────

function unquoteYamlScalar(value) {
  let s = String(value ?? "").trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1);
  }
  return s;
}

/**
 * Extract one acceptance scenario's given/when/then from a blueprint's YAML
 * text so we can recompute the same criteriaHash as lib/tide-verification.js.
 * Fail-closed when the story or scenario is missing.
 */
export function extractAcceptanceScenario(text, storyId, scenarioId) {
  const lines = String(text ?? "").split(/\r?\n/);
  const storyRe = new RegExp(`^\\s*-\\s+id:\\s*["']?${storyId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']?\\s*(?:#.*)?$`);
  const storyIdx = lines.findIndex((l) => storyRe.test(l));
  if (storyIdx < 0) fail("BLUEPRINT_STORY_MISSING", `story ${storyId} not found`);
  const storyIndent = lines[storyIdx].length - lines[storyIdx].trimStart().length;
  let accIdx = -1;
  for (let i = storyIdx + 1; i < lines.length; i += 1) {
    const raw = lines[i].replace(/\s+$/, "");
    if (!raw.trim()) continue;
    const indent = raw.length - raw.trimStart().length;
    if (indent < storyIndent) break;
    if (indent === storyIndent && /^\s*-\s+id:/.test(raw)) break;
    if (/^\s*acceptance:\s*$/.test(raw)) {
      accIdx = i;
      break;
    }
  }
  if (accIdx < 0) fail("BLUEPRINT_ACCEPTANCE_MISSING", `story ${storyId} has no acceptance[]`);
  const accIndent = lines[accIdx].length - lines[accIdx].trimStart().length;
  const scRe = new RegExp(`^\\s*-\\s+id:\\s*["']?${scenarioId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']?\\s*(?:#.*)?$`);
  let scIdx = -1;
  let itemIndent = -1;
  for (let i = accIdx + 1; i < lines.length; i += 1) {
    const raw = lines[i].replace(/\s+$/, "");
    if (!raw.trim()) continue;
    const indent = raw.length - raw.trimStart().length;
    if (indent <= accIndent && !/^\s*-\s/.test(raw)) break;
    if (/^\s*-\s+id:/.test(raw)) {
      if (scRe.test(raw)) {
        scIdx = i;
        itemIndent = indent;
        break;
      }
    }
  }
  if (scIdx < 0) fail("BLUEPRINT_SCENARIO_MISSING", `scenario ${storyId}.${scenarioId} not found`);
  const fields = new Map([
    ["given", ""],
    ["when", ""],
    ["then", ""],
  ]);
  let current = null;
  let currentIndent = 0;
  for (let i = scIdx + 1; i < lines.length; i += 1) {
    const raw = lines[i].replace(/\s+$/, "");
    if (!raw.trim()) continue;
    const indent = raw.length - raw.trimStart().length;
    if (indent < itemIndent) break;
    if (indent === itemIndent && /^\s*-\s/.test(raw)) break;
    const keyMatch = /^\s*(given|when|then):\s*(.*)$/.exec(raw);
    if (keyMatch && indent > itemIndent) {
      current = keyMatch[1];
      currentIndent = indent;
      fields.set(current, unquoteYamlScalar(keyMatch[2]));
      continue;
    }
    if (current && indent > currentIndent) {
      fields.set(current, `${fields.get(current)} ${raw.trim()}`.trim());
    }
  }
  const given = fields.get("given");
  const when = fields.get("when");
  const thenText = fields.get("then");
  if (!given || !when || !thenText) {
    fail("BLUEPRINT_SCENARIO_INVALID", `scenario ${storyId}.${scenarioId} is missing given/when/then`);
  }
  const scenario = { id: scenarioId, given, when };
  // biome-ignore lint/suspicious/noThenProperty: blueprint acceptance criterion field is literally named then
  Object.defineProperty(scenario, "then", { value: thenText, enumerable: true, writable: true, configurable: true });
  return scenario;
}

export function frontendCriteria(workspace, blueprintRel = FRONTEND_EVIDENCE_BLUEPRINT) {
  const abs = path.resolve(workspace, blueprintRel);
  if (!existsSync(abs)) fail("BLUEPRINT_MISSING", `blueprint missing: ${blueprintRel}`);
  const scenario = extractAcceptanceScenario(readFileSync(abs, "utf8"), FRONTEND_EVIDENCE_STORY, FRONTEND_EVIDENCE_SCENARIO);
  return { blueprint: blueprintRel, storyId: FRONTEND_EVIDENCE_STORY, scenarioId: FRONTEND_EVIDENCE_SCENARIO, criteriaHash: scenarioHash(scenario) };
}

// ─── lane validity: reuse only when no trigger path changed since the run ────

function defaultGit(args, { cwd, env = process.env } = {}) {
  const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", env });
  return { ok: r.status === 0 && !r.error, status: r.status ?? null, stdout: String(r.stdout ?? ""), stderr: String(r.stderr ?? r.error ?? "") };
}

export function assessLaneValidity({
  workspace,
  lane,
  run,
  sourceCommit,
  workflowFile = null,
  triggerPaths = null,
  git = defaultGit,
  env = process.env,
} = {}) {
  const laneSha = normSha(run?.headSha ?? run?.head_sha);
  const src = normSha(sourceCommit);
  if (!laneSha) fail("LANE_SHA_INVALID", `${lane}: run has no valid headSha`);
  if (!src) fail("SOURCE_COMMIT_INVALID", "sourceCommit is not a valid git sha");
  const rel = workflowFile ?? LANE_WORKFLOWS[lane];
  const patterns = triggerPaths ?? loadLaneTriggerPaths({ workspace, workflowFile: rel });
  if (commitMatches(laneSha, src)) {
    return { lane, mode: "fresh", laneHeadSha: laneSha, sourceCommit: src, workflowFile: rel, triggerPaths: patterns, changedPaths: [], matchedStalePaths: [] };
  }
  const res = git(["diff", "--name-only", `${laneSha}..${src}`], { cwd: workspace, env });
  if (!res.ok) {
    fail("LANE_DIFF_FAILED", `${lane}: cannot compare ${laneSha.slice(0, 10)}..${src.slice(0, 10)}: ${(res.stderr || res.stdout || "").trim().slice(0, 400)}`);
  }
  const changedPaths = String(res.stdout ?? "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const matchedStalePaths = changedPaths.filter((p) => pathMatchesAny(patterns, p));
  if (matchedStalePaths.length > 0) {
    fail(
      "LANE_STALE",
      `${lane}: evidence from ${laneSha.slice(0, 10)} is stale for ${src.slice(0, 10)} (trigger paths changed: ${matchedStalePaths.slice(0, 3).join(", ")})`,
      matchedStalePaths,
    );
  }
  return {
    lane,
    mode: "reused",
    reason: "no-trigger-paths-changed",
    laneHeadSha: laneSha,
    sourceCommit: src,
    workflowFile: rel,
    triggerPaths: patterns,
    changedPaths,
    matchedStalePaths: [],
  };
}

// ─── viewport / parity / mobile artifact validators ──────────────────────────

function requireEqual(errors, where, actual, expected) {
  if (actual !== expected) errors.push(`${where}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual ?? null)}`);
}

function requireZero(errors, where, value) {
  if (Number(value) !== 0) errors.push(`${where}: expected 0, got ${JSON.stringify(value ?? null)}`);
}

export function validateParityReport(report, { laneSha }) {
  const errors = [];
  if (!isObject(report)) fail("PARITY_INVALID", "parity-report.json must be an object");
  requireEqual(errors, "parity.schema", report.schema, "mobile-parity-report/1");
  requireEqual(errors, "parity.verdict", report.verdict, "pass");
  if (laneSha && report.sourceCommit && !commitMatches(report.sourceCommit, laneSha)) {
    errors.push(`parity.sourceCommit ${report.sourceCommit} does not match lane head ${laneSha}`);
  }
  const counts = isObject(report.counts) ? report.counts : {};
  const inputs = isObject(report.inputs) ? report.inputs : {};
  if (!(Number(counts.webPageRoutes) > 0)) errors.push("parity.counts.webPageRoutes must be > 0");
  requireEqual(errors, "parity.counts.unclassified", counts.unclassified, 0);
  requireEqual(errors, "parity.counts.agedPlanned", counts.agedPlanned, 0);
  requireEqual(errors, "parity.counts.candidates", counts.candidates, 0);
  if (Number(counts.classified) !== Number(counts.webPageRoutes)) {
    errors.push(`parity.counts.classified=${counts.classified} != webPageRoutes=${counts.webPageRoutes}`);
  }
  if (Array.isArray(report.problems) && report.problems.length > 0) errors.push(`parity.problems: ${report.problems.length} problem(s)`);
  if (Array.isArray(report.unclassified) && report.unclassified.length > 0) errors.push(`parity.unclassified: ${report.unclassified.length}`);
  if (Array.isArray(report.candidates) && report.candidates.length > 0) errors.push(`parity.candidates: ${report.candidates.length}`);
  if (errors.length > 0) fail("PARITY_GATE_FAILED", `parity report checks failed: ${errors.slice(0, 6).join("; ")}`, errors);
  return {
    verdict: report.verdict,
    counts: counts,
    inputs: { web: inputs.web ?? null, miniapp: inputs.miniapp ?? null, app: inputs.app ?? null },
    problems: Array.isArray(report.problems) ? report.problems : [],
    candidates: Array.isArray(report.candidates) ? report.candidates : [],
  };
}

export function validateViewportReport(report, { scheme, dir, laneSha, expectedRoutes = EXPECTED_ROUTES }) {
  const errors = [];
  const where = `viewport-${scheme}`;
  if (!isObject(report)) fail("VIEWPORT_INVALID", `${where} report must be an object`);
  requireEqual(errors, `${where}.schema`, report.schema, "mobile-viewport-audit/1");
  requireEqual(errors, `${where}.scheme`, report.scheme, scheme);
  requireEqual(errors, `${where}.verdict`, report.verdict, "pass");
  if (laneSha && report.sourceCommit && !commitMatches(report.sourceCommit, laneSha)) {
    errors.push(`${where}.sourceCommit ${report.sourceCommit} does not match lane head ${laneSha}`);
  }
  const summary = isObject(report.summary) ? report.summary : {};
  requireEqual(errors, `${where}.summary.pages`, summary.pages, expectedRoutes.length);
  requireEqual(errors, `${where}.summary.passed`, summary.passed, expectedRoutes.length);
  requireZero(errors, `${where}.summary.failed`, summary.failed);
  requireZero(errors, `${where}.summary.overflowPages`, summary.overflowPages);
  requireZero(errors, `${where}.summary.worstOverflowPx`, summary.worstOverflowPx);
  requireZero(errors, `${where}.summary.smallTargetPages`, summary.smallTargetPages);
  requireZero(errors, `${where}.summary.totalSmallTargets`, summary.totalSmallTargets);
  requireZero(errors, `${where}.summary.totalViolations`, summary.totalViolations);
  requireZero(errors, `${where}.summary.consoleViolationPages`, summary.consoleViolationPages);
  requireZero(errors, `${where}.summary.stillLoadingPages`, summary.stillLoadingPages);
  requireZero(errors, `${where}.summary.pageErrorStatePages`, summary.pageErrorStatePages);
  requireZero(errors, `${where}.summary.errorStateExemptedPages`, summary.errorStateExemptedPages);
  requireZero(errors, `${where}.summary.unmarkedPageStatePages`, summary.unmarkedPageStatePages);
  requireZero(errors, `${where}.summary.lcpBudgetExceededPages`, summary.lcpBudgetExceededPages);
  requireZero(errors, `${where}.summary.jsBudgetExceededPages`, summary.jsBudgetExceededPages);
  requireZero(errors, `${where}.summary.ratchetExceededPages`, summary.ratchetExceededPages);

  const allow = isObject(report.consoleAllowlist) ? report.consoleAllowlist : {};
  if (Array.isArray(allow.entries) && allow.entries.length > 0) errors.push(`${where}.consoleAllowlist.entries must be empty (got ${allow.entries.length})`);
  if (Array.isArray(allow.used) && allow.used.length > 0) errors.push(`${where}.consoleAllowlist.used must be empty (got ${allow.used.length})`);

  const pages = Array.isArray(report.pages) ? report.pages : [];
  if (pages.length !== expectedRoutes.length) errors.push(`${where}.pages.length=${pages.length} expected ${expectedRoutes.length}`);
  const seenPaths = new Set();
  const routeSummaries = [];
  for (const p of pages) {
    if (!isObject(p)) {
      errors.push(`${where}.pages contains non-object`);
      continue;
    }
    const route = String(p.path ?? "");
    seenPaths.add(route);
    const rw = `${where}:${route || "?"}`;
    if (p.ok !== true) errors.push(`${rw}.ok is not true`);
    if (Array.isArray(p.violations) && p.violations.length > 0) errors.push(`${rw}.violations=${p.violations.length}`);
    const m = isObject(p.metrics) ? p.metrics : {};
    if (m.pageState !== "ready") errors.push(`${rw}.pageState=${JSON.stringify(m.pageState ?? null)}`);
    if (m.pageStateExempted !== false) errors.push(`${rw}.pageStateExempted must be false`);
    requireZero(errors, `${rw}.overflowPx`, m.overflowPx);
    requireZero(errors, `${rw}.smallTargetCount`, m.smallTargetCount);
    if (m.offenderCount !== undefined) requireZero(errors, `${rw}.offenderCount`, m.offenderCount);
    if (typeof m.scrollWidth === "number" && typeof m.viewportWidth === "number" && m.scrollWidth > m.viewportWidth) {
      errors.push(`${rw}.scrollWidth ${m.scrollWidth} > viewportWidth ${m.viewportWidth}`);
    }
    const exempted = Array.isArray(p.console?.exempted) ? p.console.exempted : [];
    const badRules = exempted.filter((x) => x?.rule !== "echo-of-blocked-external");
    if (badRules.length > 0) errors.push(`${rw}.console.exempted has non-echo rule(s): ${badRules.map((x) => x?.rule).join(",")}`);
    let screenshotMeta = null;
    if (p.screenshot) {
      const abs = resolveInside(dir, p.screenshot);
      if (!abs || !existsSync(abs) || !statSync(abs).isFile()) {
        errors.push(`${rw}.screenshot missing: ${p.screenshot}`);
      } else {
        screenshotMeta = { file: toPosix(p.screenshot), bytes: statSync(abs).size, sha256: sha256File(abs) };
      }
    } else if (!errors.some((e) => e.startsWith(`${rw}.screenshot`))) {
      errors.push(`${rw}.screenshot missing`);
    }
    routeSummaries.push({
      path: route,
      ok: p.ok === true,
      httpStatus: p.status ?? null,
      pageState: m.pageState ?? null,
      pageStateExempted: m.pageStateExempted === true,
      overflowPx: m.overflowPx ?? null,
      smallTargetCount: m.smallTargetCount ?? null,
      interactiveCount: m.interactiveCount ?? null,
      lcpMs: m.lcpMs ?? null,
      initialJsBytes: m.initialJsBytes ?? null,
      violations: Array.isArray(p.violations) ? p.violations : [],
      screenshot: p.screenshot ?? null,
      screenshotSha256: screenshotMeta?.sha256 ?? null,
      screenshotBytes: screenshotMeta?.bytes ?? null,
    });
  }
  const expectedSet = new Set(expectedRoutes);
  const missing = expectedRoutes.filter((r) => !seenPaths.has(r));
  const extra = [...seenPaths].filter((r) => !expectedSet.has(r));
  if (missing.length > 0) errors.push(`${where}: missing routes ${missing.join(", ")}`);
  if (extra.length > 0) errors.push(`${where}: unexpected routes ${extra.join(", ")}`);
  if (errors.length > 0) fail("VIEWPORT_GATE_FAILED", `${where} failed: ${errors.slice(0, 8).join("; ")}`, errors);
  return {
    verdict: report.verdict,
    summary: summary,
    consoleAllowlist: {
      entries: Array.isArray(allow.entries) ? allow.entries : [],
      used: Array.isArray(allow.used) ? allow.used : [],
      echoExempted: isObject(allow.echoExempted) ? allow.echoExempted : {},
    },
    blockedExternalRequests: Array.isArray(report.blockedExternalRequests) ? report.blockedExternalRequests : [],
    device: report.device ?? null,
    pages: routeSummaries,
  };
}

export function validateMobileEvidenceIndex({ index, platform, dir, laneSha, runId = null }) {
  const errors = [];
  const where = `app-e2e:${platform}`;
  if (!isObject(index)) fail("MOBILE_INDEX_INVALID", `${where} index must be an object`);
  requireEqual(errors, `${where}.schema`, index.schema, "mobile-e2e-evidence-index/1");
  requireEqual(errors, `${where}.platform`, index.platform, platform);
  if (laneSha && !commitMatches(index.sourceCommit, laneSha)) {
    errors.push(`${where}.sourceCommit ${index.sourceCommit} does not match lane head ${laneSha}`);
  }
  if (runId && String(index.run?.runId ?? "") !== String(runId)) {
    errors.push(`${where}.run.runId ${index.run?.runId} does not match ${runId}`);
  }
  const catalog = isObject(index.checkpointCatalog) ? index.checkpointCatalog : {};
  if (catalog.ok !== true) errors.push(`${where}.checkpointCatalog.ok is not true`);
  if (Array.isArray(catalog.validationErrors) && catalog.validationErrors.length > 0) {
    errors.push(`${where}.checkpointCatalog.validationErrors: ${catalog.validationErrors.slice(0, 3).join("; ")}`);
  }
  if (catalog.recordingsOk !== true) errors.push(`${where}.checkpointCatalog.recordingsOk is not true`);
  const flows = Array.isArray(index.flows) ? index.flows.map(String) : [];
  for (const f of EXPECTED_MOBILE_FLOWS) {
    if (!flows.includes(f)) errors.push(`${where}: missing flow ${f}`);
  }
  const checkpoints = Array.isArray(index.checkpoints) ? index.checkpoints : [];
  const recordings = Array.isArray(index.recordings) ? index.recordings : [];
  const files = Array.isArray(index.files) ? index.files : [];
  if (checkpoints.length === 0) errors.push(`${where}: no checkpoints`);
  if (recordings.length === 0) errors.push(`${where}: no recordings`);
  if (files.length === 0) errors.push(`${where}: index.files is empty`);

  const verifyFileRef = (entry, label) => {
    if (!isObject(entry) || !nonEmpty(entry.path)) {
      errors.push(`${label}.path missing`);
      return false;
    }
    const rel = String(entry.path);
    if (!isSafeRelPath(rel)) {
      errors.push(`${label}.path unsafe: ${rel}`);
      return false;
    }
    const abs = path.resolve(dir, rel);
    const base = path.resolve(dir);
    if (abs !== base && !abs.startsWith(base + path.sep)) {
      errors.push(`${label}.path escapes evidence dir: ${rel}`);
      return false;
    }
    if (!existsSync(abs) || !statSync(abs).isFile()) {
      errors.push(`${label}.file missing: ${rel}`);
      return false;
    }
    const size = statSync(abs).size;
    if (Number.isInteger(entry.bytes) && size !== entry.bytes) errors.push(`${label}.bytes mismatch for ${rel}`);
    if (nonEmpty(entry.sha256)) {
      const digest = sha256File(abs);
      if (digest !== String(entry.sha256).toLowerCase()) errors.push(`${label}.sha256 mismatch for ${rel}`);
    }
    return true;
  };

  for (let i = 0; i < checkpoints.length; i += 1) verifyFileRef(checkpoints[i], `${where}.checkpoints[${i}]`);
  for (let i = 0; i < recordings.length; i += 1) verifyFileRef(recordings[i], `${where}.recordings[${i}]`);
  for (let i = 0; i < files.length; i += 1) verifyFileRef(files[i], `${where}.files[${i}]`);

  const shotsByFlow = new Map();
  for (const cp of checkpoints) {
    const flow = String(cp.flow ?? "");
    if (!shotsByFlow.has(flow)) shotsByFlow.set(flow, []);
    shotsByFlow.get(flow).push(cp);
  }
  const recByFlow = new Map();
  for (const rec of recordings) {
    const flow = String(rec.flow ?? "");
    if (!recByFlow.has(flow)) recByFlow.set(flow, []);
    recByFlow.get(flow).push(rec);
  }
  for (const flow of EXPECTED_MOBILE_FLOWS) {
    if (!(shotsByFlow.get(flow)?.length > 0)) errors.push(`${where}: flow ${flow} has no checkpoint screenshots`);
    if (!(recByFlow.get(flow)?.length > 0)) errors.push(`${where}: flow ${flow} has no walkthrough recording`);
  }
  if (errors.length > 0) fail("MOBILE_EVIDENCE_FAILED", `${where} validation failed: ${errors.slice(0, 8).join("; ")}`, errors);

  return {
    schema: index.schema,
    platform,
    sourceCommit: index.sourceCommit,
    generatedAt: index.generatedAt ?? null,
    runId: String(index.run?.runId ?? ""),
    runUrl: index.run?.runUrl ?? null,
    job: index.run?.job ?? null,
    flows,
    counts: {
      flows: flows.length,
      checkpoints: checkpoints.length,
      screenshots: checkpoints.filter((c) => /\.(png|jpe?g|webp)$/i.test(String(c.path ?? ""))).length,
      recordings: recordings.length,
      files: files.length,
    },
    screenshotSchemes: [...new Set(checkpoints.map((c) => c.scheme).filter(Boolean))].sort(),
    languages: [...new Set(checkpoints.map((c) => c.language).filter(Boolean))].sort(),
    capabilities: [...new Set(checkpoints.map((c) => c.capability).filter(Boolean))].sort(),
    bytes: {
      screenshots: checkpoints.reduce((n, c) => n + (Number(c.bytes) || 0), 0),
      recordings: recordings.reduce((n, r) => n + (Number(r.bytes) || 0), 0),
    },
    checkpointCatalog: {
      schema: catalog.schema,
      version: catalog.version,
      validationErrors: Array.isArray(catalog.validationErrors) ? catalog.validationErrors : [],
      ok: catalog.ok === true,
      recordingsOk: catalog.recordingsOk === true,
      missingFlows: Array.isArray(catalog.missingFlows) ? catalog.missingFlows : [],
      missingCheckpoints: Array.isArray(catalog.missingCheckpoints) ? catalog.missingCheckpoints : [],
      unexpectedCheckpoints: Array.isArray(catalog.unexpectedCheckpoints) ? catalog.unexpectedCheckpoints : [],
    },
  };
}

// ─── package rendering ───────────────────────────────────────────────────────

function artifactMeta(a) {
  return {
    id: a.id,
    name: a.name,
    sizeInBytes: a.size_in_bytes ?? a.sizeInBytes ?? null,
    digest: a.digest ?? null,
    expiresAt: a.expires_at ?? a.expiresAt ?? null,
  };
}

function formatBytes(n) {
  const x = Number(n) || 0;
  if (x >= 1024 * 1024) return `${(x / 1024 / 1024).toFixed(1)} MB`;
  if (x >= 1024) return `${(x / 1024).toFixed(1)} KB`;
  return `${x} B`;
}

function routeTable(manifest) {
  const light = manifest.lightPages;
  const dark = manifest.darkPages;
  const rows = light.map((lp, i) => {
    const dp = dark[i] ?? {};
    return `| \`${lp.path}\` | ${lp.ok ? "pass" : "fail"} / ${lp.overflowPx}px / ${lp.smallTargetCount} / ${lp.pageState} | ${dp.ok ? "pass" : "fail"} / ${dp.overflowPx}px / ${dp.smallTargetCount} / ${dp.pageState} |`;
  });
  return ["| 路由 | 浅色（结果 / 溢出 / 过小控件 / 页面态） | 深色（结果 / 溢出 / 过小控件 / 页面态） |", "| --- | --- | --- |", ...rows].join("\n");
}

function schemeLine(name, m) {
  const s = m.schemes?.[name]?.summary ?? {};
  return `${name}: ${s.passed}/${s.pages} 页通过，横向溢出页=${s.overflowPages}（最坏 ${s.worstOverflowPx}px），过小控件页=${s.smallTargetPages}（${s.totalSmallTargets} 个），页面态未 ready=${s.stillLoadingPages + s.pageErrorStatePages + s.unmarkedPageStatePages}，控制台违规页=${s.consoleViolationPages}`;
}

export function renderFrontendEvidenceReadme(manifest) {
  const mg = manifest.runs.mobileGates;
  const ae = manifest.runs.appE2e;
  const lines = [
    "# 前端 CI 证据索引（frontend-ci-evidence/1）",
    "",
    "> 自动生成，勿手改。由 `.github/workflows/frontend-evidence.yml` 在 GitHub Actions 中运行 `scripts/frontend-ci-evidence.mjs`，从真实 GitHub Actions artifacts 校验并生成；随后 `scripts/frontend-ci-evidence-ingest.mjs` 将它回写到仓库、蓝图证据 sidecar 与看板证据根。",
    "",
    "## 本次证据",
    "",
    `- 生成时间：\`${manifest.generatedAt}\``,
    `- 对应公开快照提交：\`${manifest.sourceMainCommit}\``,
    `- 契约：\`${manifest.blueprint}\` → story \`${manifest.verification.storyId}\` / 场景 \`${manifest.verification.scenarioId}\`（criteriaHash \`${manifest.verification.criteriaHash}\`）`,
    `- 证据判定：**${manifest.verdict}**`,
    manifest.evidenceWorkflowRun ? `- 汇总工作流运行：${manifest.evidenceWorkflowRun.runUrl}` : "- 汇总工作流运行：本地/离线构建（尚未绑定 workflow run）",
    "",
    `- \`mobile-gates\`：run [${mg.runId}](${mg.runUrl})（#${mg.runNumber}，${mg.conclusion}，head \`${mg.headSha}\`，event ${mg.event}）`,
    `- \`app-e2e\`：run [${ae.runId}](${ae.runUrl})（#${ae.runNumber}，${ae.conclusion}，head \`${ae.headSha}\`，event ${ae.event}）`,
    "",
    "### 证据为何对当前快照有效",
    "",
    "`evidenceValidity` 记录了两条 lane 各自的触发路径与 `git diff --name-only <laneHead>..<sourceMainCommit>` 的实际变更文件：复用旧 run 时，只有变更完全不命中该 lane 的触发路径才接受，否则生成直接 fail-closed（`LANE_STALE`）。",
    "",
    `- mobile-gates：${mg.validity.mode === "fresh" ? "fresh（laneHead == sourceMainCommit）" : `reused（无触发路径变更；比对 ${mg.validity.changedPaths.length} 个文件）`}`,
    `- app-e2e：${ae.validity.mode === "fresh" ? "fresh（laneHead == sourceMainCommit）" : `reused（无触发路径变更；比对 ${ae.validity.changedPaths.length} 个文件）`}`,
    `- 自证据 commit 以来的全部变更路径：${manifest.evidenceValidity.changedPathsSinceEvidence.length === 0 ? "（无）" : manifest.evidenceValidity.changedPathsSinceEvidence.map((p) => `\`${p}\``).join("、")}`,
    "",
    "## 1. 三端路由对账门（mobile-gates）",
    "",
    `- verdict：**${mg.parity.verdict}**`,
    `- 分类：${mg.parity.counts.classified}/${mg.parity.counts.webPageRoutes} 个 web 页面路由；未分类 ${mg.parity.counts.unclassified}；计划中老化 ${mg.parity.counts.agedPlanned}；候选 ${mg.parity.counts.candidates}`,
    `- 状态分布：已有 ${mg.parity.counts.statusCounts?.["已有"] ?? 0} / 计划中 ${mg.parity.counts.statusCounts?.["计划中"] ?? 0} / 明确不做 ${mg.parity.counts.statusCounts?.["明确不做"] ?? 0}`,
    "",
    "## 2. 真视口门 —— 11 条手机路由 × 浅色/深色",
    "",
    `- ${schemeLine("light", mg)}`,
    `- ${schemeLine("dark", mg)}`,
    `- 控制台豁免白名单：entries=${JSON.stringify(mg.schemes.light.consoleAllowlist.entries)}，used=${JSON.stringify(mg.schemes.light.consoleAllowlist.used)}；` +
      `consoleExemptedPages=${mg.schemes.light.summary.consoleExemptedPages}/${mg.schemes.dark.summary.consoleExemptedPages} 仅来自门主动阻断并回显的外链请求 ${JSON.stringify(mg.schemes.light.blockedExternalRequests)}（rule=echo-of-blocked-external），不是白名单豁免。`,
    "",
    routeTable(manifest),
    "",
    "逐路由的完整 json/md 与 22 张截图在 mobile-gates artifacts 中；索引副本在本目录的 `mobile-gates-" + mg.runId + "/`。",
    "",
    "## 3. 模拟器证据（app-e2e）",
    "",
    "| 平台 | flows | 检查点截图 | 录屏 | 文件数 | 校验 | artifact |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...["android", "ios"].map((p) => {
      const x = ae.platforms[p];
      return `| ${p} | ${x.flows.length} | ${x.counts.screenshots} | ${x.counts.recordings} | ${x.counts.files} | validationErrors=${JSON.stringify(x.checkpointCatalog.validationErrors)} / ok=${x.checkpointCatalog.ok} / recordingsOk=${x.checkpointCatalog.recordingsOk} | \`${x.artifact.name}\` (${formatBytes(x.artifact.sizeInBytes)}) |`;
    }),
    "",
    `- Android 能力覆盖：${ae.platforms.android.capabilities.join("、")}`,
    `- iOS 能力覆盖：${ae.platforms.ios.capabilities.join("、")}`,
    `- 两端索引与商店上架材料副本：\`app-e2e-${ae.runId}/android/\`、\`app-e2e-${ae.runId}/ios/\``,
    "",
    "## 4. 原始 artifacts 与复跑",
    "",
    "| lane | artifact | id | 大小 | digest | 保留至 |",
    "| --- | --- | --- | --- | --- | --- |",
    `| mobile-gates | \`${mg.artifact.name}\` | ${mg.artifact.id} | ${formatBytes(mg.artifact.sizeInBytes)} | \`${mg.artifact.digest}\` | ${mg.artifact.expiresAt} |`,
    `| mobile-gates | \`${mg.parityArtifact.name}\` | ${mg.parityArtifact.id} | ${formatBytes(mg.parityArtifact.sizeInBytes)} | \`${mg.parityArtifact.digest}\` | ${mg.parityArtifact.expiresAt} |`,
    ...["android", "ios"].map((p) => {
      const a = ae.platforms[p].artifact;
      return `| app-e2e | \`${a.name}\` | ${a.id} | ${formatBytes(a.sizeInBytes)} | \`${a.digest}\` | ${a.expiresAt} |`;
    }),
    "",
    "```bash",
    `# 下载原始产物（GitHub CLI）`,
    `gh run download ${mg.runId} -R ${manifest.repository} -n ${mg.artifact.name} -D /tmp/ev-mobile`,
    `gh run download ${mg.runId} -R ${manifest.repository} -n ${mg.parityArtifact.name} -D /tmp/ev-parity`,
    `gh run download ${ae.runId} -R ${manifest.repository} -n ${ae.platforms.android.artifact.name} -D /tmp/ev-android`,
    `gh run download ${ae.runId} -R ${manifest.repository} -n ${ae.platforms.ios.artifact.name} -D /tmp/ev-ios`,
    `# 重新生成/刷新证据包（CI 同款入口）`,
    `gh workflow run frontend-evidence.yml -R ${manifest.repository} --ref main`,
    "```",
    "",
    "> 注：iOS 原始证据解压约 300MB；仓库只提交从 artifact 原样提取的 json/md 清单，不提交截图/录屏二进制。逐文件 sha256/bytes 在 manifest 与各 index.json 中。",
    "",
    "## 5. 与 verify / 看板 / 教程的关联",
    "",
    `- manifest.verification 指向 \`${manifest.blueprint}\` 的 \`${manifest.verification.storyId}.${manifest.verification.scenarioId}\`，带 \`criteriaHash=${manifest.verification.criteriaHash}\`；Tide 侧 ingest 会把它写入 \`product-blueprints/frontend-solution.evidence.json\`。`,
    `- 同一份证据还会打包成 \`${manifest.bundle?.artifactId ?? FRONTEND_BUNDLE_ARTIFACT}\`（verify-evidence-bundle/1，含 22 张视口截图 + 两端 58 张检查点截图 + 16 段录屏），由 Tide 侧导入证据根后进入看板客户证据页。`,
    "- 面向客户的逐步讲解见 `tutorial.md`；机器可读的客户投影见 `customer-view.json`。",
    "",
  ];
  return `${lines.join("\n")}\n`;
}

export function renderFrontendEvidenceTutorial(manifest) {
  const mg = manifest.runs.mobileGates;
  const ae = manifest.runs.appE2e;
  const lines = [
    "# 教程：一次前端提交怎样变成可验收的截图与录屏",
    "",
    `> 本文由 CI 根据真实证据自动生成（${manifest.generatedAt}），对应提交 \`${manifest.sourceMainCommit}\`。不是手写说明；查看原始数据请读同目录 \`manifest.json\`。`,
    "",
    "## 1. 这次 CI 证明了什么",
    "",
    `GitHub Actions 在提交 \`${manifest.sourceMainCommit}\` 上汇总了两条真实运行 lane：`,
    "",
    `- **mobile-gates**（run ${mg.runId}，${mg.conclusion}）：在真 Chromium 的 390×844 手机视口里，用浅色与深色分别打开 ${manifest.lightPages.length} 条路由，检查横向溢出、控件点击尺寸、首屏预算与页面是否真正加载就绪；同时跑三端路由对账门。`,
    `- **app-e2e**（run ${ae.runId}，${ae.conclusion}）：在 Android 模拟器与 iOS 模拟器里分别跑 Maestro 流程，留下每个检查点的截图与每段流程的录屏。`,
    "",
    `证据结论：**${manifest.verdict}**；手机两种配色各 ${mg.schemes.light.summary.passed}/${mg.schemes.light.summary.pages} 与 ${mg.schemes.dark.summary.passed}/${mg.schemes.dark.summary.pages} 路由通过；Android ${ae.platforms.android.counts.screenshots} 张截图 + ${ae.platforms.android.counts.recordings} 段录屏；iOS ${ae.platforms.ios.counts.screenshots} 张截图 + ${ae.platforms.ios.counts.recordings} 段录屏。`,
    "",
    "## 2. 怎么读手机视口结果",
    "",
    "对账门先保证 web 的每个可达页面在三端分类表里有明确归属：",
    "",
    `- 48 条中的 ${mg.parity.counts.classified} 条已分类，未分类 ${mg.parity.counts.unclassified}，计划中老化候选 ${mg.parity.counts.candidates}。`,
    `- 浅色：${schemeLine("light", mg)}`,
    `- 深色：${schemeLine("dark", mg)}`,
    "",
    routeTable(manifest),
    "",
    `> 控制台里出现的 ${mg.schemes.light.summary.consoleExemptedPages} 页豁免不是白名单豁免：门主动阻断了第三方外链 ${JSON.stringify(mg.schemes.light.blockedExternalRequests)}，浏览器回显的阻断错误按 \`echo-of-blocked-external\` 记录；白名单 entries/used 都是空的。`,
    "",
    "## 3. 怎么读模拟器截图与录屏",
    "",
    "Android 模拟器（`android-e2e-evidence`）与 iOS 模拟器（`ios-e2e-evidence`）各自带一份 `index.json`，列出每个流程、检查点及 sha256/bytes；两端的检查点目录对账都通过：",
    "",
    "| 平台 | 流程数 | 检查点截图 | 录屏 | 目录校验 |",
    "| --- | --- | --- | --- | --- |",
    `| Android | ${ae.platforms.android.flows.length} | ${ae.platforms.android.counts.screenshots} | ${ae.platforms.android.counts.recordings} | ok=${ae.platforms.android.checkpointCatalog.ok}，recordingsOk=${ae.platforms.android.checkpointCatalog.recordingsOk}，validationErrors=${ae.platforms.android.checkpointCatalog.validationErrors.length} |`,
    `| iOS | ${ae.platforms.ios.flows.length} | ${ae.platforms.ios.counts.screenshots} | ${ae.platforms.ios.counts.recordings} | ok=${ae.platforms.ios.checkpointCatalog.ok}，recordingsOk=${ae.platforms.ios.checkpointCatalog.recordingsOk}，validationErrors=${ae.platforms.ios.checkpointCatalog.validationErrors.length} |`,
    "",
    `覆盖流程：${ae.platforms.android.flows.map((f) => `\`${f}\``).join("、")}。`,
    "",
    "注意口径：模拟器流程在本地测试服务/mock 上游上运行（配对、智语、聊天流等由本地 mock 提供数据），证明的是客户端真实渲染与交互流程，不是生产环境数据。每个检查点在 `index.json` 里有自己的说明。",
    "",
    "## 4. 自己下载与复跑",
    "",
    "打开下面两个真实运行页面即可看到日志、产物与截图预览：",
    "",
    `- mobile-gates：${mg.runUrl}`,
    `- app-e2e：${ae.runUrl}`,
    `- 汇总工作流：${manifest.evidenceWorkflowRun?.runUrl ?? "（本次为离线/本地构建，无 workflow run）"}`,
    "",
    "命令行下载原始产物：",
    "",
    "```bash",
    `gh run download ${mg.runId} -R ${manifest.repository} -n ${mg.artifact.name} -D /tmp/ev-mobile`,
    `gh run download ${mg.runId} -R ${manifest.repository} -n ${mg.parityArtifact.name} -D /tmp/ev-parity`,
    `gh run download ${ae.runId} -R ${manifest.repository} -n ${ae.platforms.android.artifact.name} -D /tmp/ev-android`,
    `gh run download ${ae.runId} -R ${manifest.repository} -n ${ae.platforms.ios.artifact.name} -D /tmp/ev-ios`,
    "```",
    "",
    "手工重新触发汇总证据包（通常不需要，mobile-gates / app-e2e 完成后会自动触发）：",
    "",
    "```bash",
    `gh workflow run frontend-evidence.yml -R ${manifest.repository} --ref main`,
    "```",
    "",
    "## 5. 这些证据如何进入 verify、看板与后续教程",
    "",
    `1. manifest.verification 把这份证据绑定到蓝图 \`${manifest.blueprint}\` 的 \`${manifest.verification.storyId}.${manifest.verification.scenarioId}\`（criteriaHash \`${manifest.verification.criteriaHash}\`）。`,
    "2. Tide 侧 `scripts/frontend-ci-evidence-ingest.mjs` 自动下载本次汇总 artifact，刷新 `docs/verification/frontend-ci/`、写入 `product-blueprints/frontend-solution.evidence.json`，并把验证包安装到证据根供看板读取。",
    "3. 同一份 `tutorial.md` 与 `customer-view.json` 随证据一起更新；以后做客户教程、验收看板时直接引用它们，不再手工搬运行。",
    "",
  ];
  return `${lines.join("\n")}\n`;
}

export function renderFrontendEvidenceCustomerView(manifest) {
  return {
    schema: FRONTEND_CI_CUSTOMER_VIEW_SCHEMA,
    title: "前端 CI 验收证据 · 手机视口与模拟器流程",
    summary: `${manifest.lightPages.length} 条手机路由在浅色/深色下零溢出、零过小控件且页面就绪；Android 与 iOS 模拟器各 ${manifest.runs.appE2e.platforms.android.flows.length} 个流程通过，截图与录屏随 CI 自动留存。`,
    highlights: [
      `浅色 ${manifest.runs.mobileGates.schemes.light.summary.passed}/${manifest.runs.mobileGates.schemes.light.summary.pages} 路由通过，深色 ${manifest.runs.mobileGates.schemes.dark.summary.passed}/${manifest.runs.mobileGates.schemes.dark.summary.pages} 路由通过`,
      `Android 模拟器：${manifest.runs.appE2e.platforms.android.counts.screenshots} 张检查点截图 + ${manifest.runs.appE2e.platforms.android.counts.recordings} 段录屏`,
      `iOS 模拟器：${manifest.runs.appE2e.platforms.ios.counts.screenshots} 张检查点截图 + ${manifest.runs.appE2e.platforms.ios.counts.recordings} 段录屏`,
      `三端路由对账 ${manifest.runs.mobileGates.parity.counts.classified}/${manifest.runs.mobileGates.parity.counts.webPageRoutes} 已分类，未分类 0`,
      `证据来自 GitHub Actions runs ${manifest.runs.mobileGates.runId} (mobile-gates) 与 ${manifest.runs.appE2e.runId} (app-e2e)`,
    ],
    blueprint: manifest.verification,
    runs: {
      mobileGates: { runId: manifest.runs.mobileGates.runId, runUrl: manifest.runs.mobileGates.runUrl, headSha: manifest.runs.mobileGates.headSha },
      appE2e: { runId: manifest.runs.appE2e.runId, runUrl: manifest.runs.appE2e.runUrl, headSha: manifest.runs.appE2e.headSha },
    },
    schemes: {
      light: manifest.runs.mobileGates.schemes.light.summary,
      dark: manifest.runs.mobileGates.schemes.dark.summary,
    },
    routes: manifest.lightPages.map((lp, i) => ({
      path: lp.path,
      light: { ok: lp.ok, overflowPx: lp.overflowPx, smallTargetCount: lp.smallTargetCount, pageState: lp.pageState },
      dark: { ok: manifest.darkPages[i]?.ok, overflowPx: manifest.darkPages[i]?.overflowPx, smallTargetCount: manifest.darkPages[i]?.smallTargetCount, pageState: manifest.darkPages[i]?.pageState },
    })),
    platforms: {
      android: manifest.runs.appE2e.platforms.android,
      ios: manifest.runs.appE2e.platforms.ios,
    },
    tutorial: "tutorial.md",
    rawEvidence: "manifest.json",
  };
}

// ─── build the package from validated inputs ─────────────────────────────────

function copyNamedFiles(srcDir, destDir, names, { required = true } = {}) {
  mkdirSync(destDir, { recursive: true });
  for (const name of names) {
    const src = path.resolve(srcDir, name);
    if (!existsSync(src)) {
      if (required) fail("EVIDENCE_FILE_MISSING", `required evidence file missing: ${src}`);
      continue;
    }
    copyFileSync(src, path.join(destDir, name));
  }
}

function artifactInventory(dir) {
  return walkFiles(dir).map((abs) => ({
    path: toPosix(path.relative(dir, abs)),
    bytes: statSync(abs).size,
    sha256: sha256File(abs),
  }));
}

function runJobSummary(jobs, matcher) {
  const list = Array.isArray(jobs) ? jobs : [];
  const job = list.find((j) => typeof j?.name === "string" && matcher.test(j.name));
  if (!job) return null;
  return {
    id: job.id,
    name: job.name,
    conclusion: job.conclusion ?? null,
    htmlUrl: job.html_url ?? job.htmlUrl ?? null,
  };
}

function platformSummary(idx, meta) {
  return {
    schema: idx.schema,
    platform: idx.platform,
    sourceCommit: idx.sourceCommit,
    generatedAt: idx.generatedAt,
    runId: idx.runId,
    runUrl: idx.runUrl,
    job: idx.job,
    flows: idx.flows,
    counts: idx.counts,
    screenshotSchemes: idx.screenshotSchemes,
    languages: idx.languages,
    capabilities: idx.capabilities,
    bytes: idx.bytes,
    checkpointCatalog: idx.checkpointCatalog,
    artifact: meta,
  };
}

/**
 * Validate extracted artifacts and write the deterministic evidence package.
 * Inputs carry run metadata + directories already downloaded from GitHub.
 */
export function buildFrontendCiEvidencePackage({
  workspace,
  outDir,
  repo = FRONTEND_EVIDENCE_REPO,
  sourceCommit,
  generatedAt = new Date().toISOString(),
  evidenceWorkflowRun = null,
  mobileGates,
  appE2e,
} = {}) {
  const ws = path.resolve(workspace);
  const outAbs = path.resolve(outDir);
  const mgRun = mobileGates.run;
  const aeRun = appE2e.run;
  if (!mgRun || mgRun.conclusion !== "success" || mgRun.status !== "completed") fail("MG_RUN_NOT_SUCCESS", "mobile-gates run is not completed+successful");
  if (!aeRun || aeRun.conclusion !== "success" || aeRun.status !== "completed") fail("AE_RUN_NOT_SUCCESS", "app-e2e run is not completed+successful");
  const mgSha = normSha(mgRun.head_sha ?? mgRun.headSha);
  const aeSha = normSha(aeRun.head_sha ?? aeRun.headSha);
  const src = normSha(sourceCommit);
  if (!mgSha || !aeSha || !src) fail("SHA_INVALID", "run/source commit sha is invalid");

  const mgValidity = assessLaneValidity({ workspace: ws, lane: "mobileGates", run: mgRun, sourceCommit: src });
  const aeValidity = assessLaneValidity({ workspace: ws, lane: "appE2e", run: aeRun, sourceCommit: src });

  // locate core files inside the extracted artifacts
  const ciLaneFiles = findFiles(mobileGates.viewportDir, "ci-lane.json");
  if (ciLaneFiles.length !== 1) fail("CI_LANE_MISSING", `expected exactly one ci-lane.json, found ${ciLaneFiles.length}`);
  const viewportRoot = path.dirname(ciLaneFiles[0]);
  const parityFiles = findFiles(mobileGates.parityDir, "parity-report.json");
  if (parityFiles.length !== 1) fail("PARITY_MISSING", `expected exactly one parity-report.json, found ${parityFiles.length}`);
  const parityDir = path.dirname(parityFiles[0]);

  const ciLane = readJsonFile(ciLaneFiles[0], "ci-lane.json");
  if (ciLane.schema !== "mobile-viewport-ci-lane/1") fail("CI_LANE_INVALID", `unexpected ci-lane schema ${ciLane.schema}`);
  if (ciLane.verdict !== "pass") fail("CI_LANE_NOT_PASS", `ci-lane verdict=${ciLane.verdict}`);
  const laneRoutes = Array.isArray(ciLane.routes) ? ciLane.routes : [];
  if (laneRoutes.length !== EXPECTED_ROUTES.length || EXPECTED_ROUTES.some((r) => !laneRoutes.includes(r))) {
    fail("CI_LANE_ROUTES_MISMATCH", `ci-lane routes do not match expected ${EXPECTED_ROUTES.length} routes`);
  }
  for (const scheme of ["light", "dark"]) {
    const s = ciLane[scheme];
    if (!s || s.exitCode !== 0 || s.verdict !== "pass" || s.pages !== EXPECTED_ROUTES.length || s.passed !== EXPECTED_ROUTES.length || s.failed !== 0) {
      fail("CI_LANE_SCHEME_FAILED", `ci-lane.${scheme} is not pass (${JSON.stringify(s ?? null)})`);
    }
  }
  if (ciLane.sourceCommit && !commitMatches(ciLane.sourceCommit, mgSha)) fail("CI_LANE_COMMIT_MISMATCH", "ci-lane sourceCommit does not match mobile-gates head");

  const light = readJsonFile(path.join(viewportRoot, "viewport-audit-light.json"), "viewport-audit-light.json");
  const dark = readJsonFile(path.join(viewportRoot, "viewport-audit-dark.json"), "viewport-audit-dark.json");
  const lightSummary = validateViewportReport(light, { scheme: "light", dir: viewportRoot, laneSha: mgSha });
  const darkSummary = validateViewportReport(dark, { scheme: "dark", dir: viewportRoot, laneSha: mgSha });

  const parity = readJsonFile(parityFiles[0], "parity-report.json");
  const paritySummary = validateParityReport(parity, { laneSha: mgSha });
  const candidatesPath = path.join(parityDir, "parity-candidates.json");
  let candidateCount = 0;
  let candidates = [];
  if (existsSync(candidatesPath)) {
    const c = readJsonFile(candidatesPath, "parity-candidates.json");
    candidateCount = Number(c.count ?? (Array.isArray(c.candidates) ? c.candidates.length : 0));
    candidates = Array.isArray(c.candidates) ? c.candidates : [];
    if (candidateCount !== paritySummary.counts.candidates) {
      fail("PARITY_CANDIDATES_MISMATCH", `parity-candidates count=${candidateCount} != report ${paritySummary.counts.candidates}`);
    }
  }

  // mobile indexes
  const androidIndexFile = findMobileIndex(appE2e.androidDir, "android");
  const iosIndexFile = findMobileIndex(appE2e.iosDir, "ios");
  const androidIndexRaw = readJsonFile(androidIndexFile);
  const iosIndexRaw = readJsonFile(iosIndexFile);
  const android = validateMobileEvidenceIndex({
    index: androidIndexRaw,
    platform: "android",
    dir: path.dirname(androidIndexFile),
    laneSha: aeSha,
    runId: aeRun.id ?? aeRun.databaseId,
  });
  const ios = validateMobileEvidenceIndex({
    index: iosIndexRaw,
    platform: "ios",
    dir: path.dirname(iosIndexFile),
    laneSha: aeSha,
    runId: aeRun.id ?? aeRun.databaseId,
  });

  const mgArtifacts = Array.isArray(mobileGates.artifacts) ? mobileGates.artifacts : [];
  const viewportArtifact = mobileGates.viewportArtifact ?? mgArtifacts.find((a) => String(a?.name ?? "").startsWith("mobile-viewport-evidence-ci-"));
  const parityArtifact = mobileGates.parityArtifact ?? mgArtifacts.find((a) => a?.name === "mobile-gate-evidence");
  if (!viewportArtifact) fail("MG_ARTIFACT_MISSING", "mobile-gates viewport artifact metadata missing");
  if (!parityArtifact) fail("MG_ARTIFACT_MISSING", "mobile-gates parity artifact metadata missing");
  const aeArtifacts = Array.isArray(appE2e.artifacts) ? appE2e.artifacts : [];
  const androidArtifact = aeArtifacts.find((a) => a?.name === MOBILE_ARTIFACT_NAMES.android);
  const iosArtifact = aeArtifacts.find((a) => a?.name === MOBILE_ARTIFACT_NAMES.ios);
  if (!androidArtifact || !iosArtifact) fail("AE_ARTIFACT_MISSING", "app-e2e android/ios artifact metadata missing");

  const criteria = frontendCriteria(ws);
  const mgMeta = {
    id: `mobile-gates-${mgRun.id ?? mgRun.databaseId}`,
    workflow: mgRun.name ?? "mobile-gates",
    runId: String(mgRun.id ?? mgRun.databaseId),
    runNumber: mgRun.run_number ?? mgRun.runNumber ?? null,
    runUrl: mgRun.html_url ?? mgRun.url,
    event: mgRun.event ?? null,
    conclusion: mgRun.conclusion,
    headSha: mgSha,
    createdAt: mgRun.created_at ?? mgRun.createdAt ?? null,
    completedAt: mgRun.updated_at ?? mgRun.updatedAt ?? null,
    job: runJobSummary(mobileGates.jobs, /^parity/i),
    artifact: artifactMeta(viewportArtifact),
    parityArtifact: artifactMeta(parityArtifact),
    verdict: ciLane.verdict,
    routes: laneRoutes,
    parity: {
      verdict: paritySummary.verdict,
      counts: paritySummary.counts,
      candidateCount,
      candidates,
    },
    schemes: {
      light: {
        verdict: lightSummary.verdict,
        summary: lightSummary.summary,
        consoleAllowlist: lightSummary.consoleAllowlist,
        blockedExternalRequests: lightSummary.blockedExternalRequests,
        device: lightSummary.device,
        pages: lightSummary.pages,
      },
      dark: {
        verdict: darkSummary.verdict,
        summary: darkSummary.summary,
        consoleAllowlist: darkSummary.consoleAllowlist,
        blockedExternalRequests: darkSummary.blockedExternalRequests,
        device: darkSummary.device,
        pages: darkSummary.pages,
      },
    },
    validity: mgValidity,
  };
  const aeMeta = {
    id: `app-e2e-${aeRun.id ?? aeRun.databaseId}`,
    workflow: aeRun.name ?? "app-e2e",
    runId: String(aeRun.id ?? aeRun.databaseId),
    runNumber: aeRun.run_number ?? aeRun.runNumber ?? null,
    runUrl: aeRun.html_url ?? aeRun.url,
    event: aeRun.event ?? null,
    conclusion: aeRun.conclusion,
    headSha: aeSha,
    createdAt: aeRun.created_at ?? aeRun.createdAt ?? null,
    completedAt: aeRun.updated_at ?? aeRun.updatedAt ?? null,
    jobs: (Array.isArray(appE2e.jobs) ? appE2e.jobs : []).map((j) => ({
      id: j.id,
      name: j.name,
      status: j.status ?? null,
      conclusion: j.conclusion ?? null,
      htmlUrl: j.html_url ?? j.htmlUrl ?? null,
    })),
    artifacts: [artifactMeta(androidArtifact), artifactMeta(iosArtifact)],
    platforms: {
      android: platformSummary(android, artifactMeta(androidArtifact)),
      ios: platformSummary(ios, artifactMeta(iosArtifact)),
    },
    validity: aeValidity,
  };

  const manifest = {
    schema: FRONTEND_CI_EVIDENCE_SCHEMA,
    generatedAt,
    blueprint: `${FRONTEND_EVIDENCE_BLUEPRINT}#${FRONTEND_EVIDENCE_STORY}`,
    repository: repo,
    sourceMainCommit: src,
    verdict: "pass",
    evidenceWorkflowRun: evidenceWorkflowRun ?? null,
    evidenceValidity: {
      note: "Records real GitHub Actions artifacts from the latest successful frontend lanes. A lane reused from an earlier commit is accepted only when git diff shows no trigger-path changes since that lane's headSha; otherwise generation fails closed.",
      sourceMainCommit: src,
      mobileGatesSourceCommit: mgSha,
      appE2eSourceCommit: aeSha,
      changedPathsSinceEvidence: [...new Set([...mgValidity.changedPaths, ...aeValidity.changedPaths])].sort(),
      mobileGatesTriggerPaths: mgValidity.triggerPaths,
      appE2eTriggerPaths: aeValidity.triggerPaths,
    },
    verification: {
      ...criteria,
      source: "frontend-ci",
      kind: "ci-verification",
      evidenceMode: "mixed",
      note: "真实 GitHub Actions 视口与模拟器运行；页面/模拟器服务的 API 与上游数据由本地测试服务/mock 提供，非生产环境。",
      verdict: "pass",
    },
    bundle: {
      artifactName: FRONTEND_BUNDLE_ARTIFACT,
      changeId: FRONTEND_BUNDLE_CHANGE_ID,
      bundleId: null,
      verdict: null,
    },
    runs: { mobileGates: mgMeta, appE2e: aeMeta },
    lightPages: lightSummary.pages,
    darkPages: darkSummary.pages,
  };

  // Build the verify-evidence-bundle-spec for the same raw materials (if caller wants a bundle).
  // Written outside the package to avoid copying the whole bundle into docs.
  const context = {
    manifest,
    viewportDir: viewportRoot,
    parityDir,
    androidDir: path.dirname(androidIndexFile),
    iosDir: path.dirname(iosIndexFile),
    androidIndex: androidIndexRaw,
    iosIndex: iosIndexRaw,
    light,
    dark,
    ciLane,
    parity,
  };

  // write package documents
  rmSync(outAbs, { recursive: true, force: true });
  mkdirSync(outAbs, { recursive: true });
  const mgOut = path.join(outAbs, `mobile-gates-${mgMeta.runId}`);
  const aeOut = path.join(outAbs, `app-e2e-${aeMeta.runId}`);
  copyNamedFiles(viewportRoot, mgOut, [
    "ci-lane.json",
    "viewport-audit-light.json",
    "viewport-audit-dark.json",
    "viewport-audit-light.md",
    "viewport-audit-dark.md",
  ], { required: false });
  copyNamedFiles(parityDir, mgOut, ["parity-report.md", "parity-report.json", "parity-candidates.json"], { required: false });
  writeFileSync(
    path.join(mgOut, "artifact-files.json"),
    `${JSON.stringify({
      artifactId: viewportArtifact.id ?? null,
      artifactName: viewportArtifact.name ?? null,
      rootInsideArtifact: path.relative(mobileGates.viewportDir, viewportRoot).split(path.sep).join("/") || ".",
      files: artifactInventory(viewportRoot),
    }, null, 2)}\n`,
  );
  for (const [platform, indexDir] of [["android", path.dirname(androidIndexFile)], ["ios", path.dirname(iosIndexFile)]]) {
    const dest = path.join(aeOut, platform);
    mkdirSync(dest, { recursive: true });
    copyNamedFiles(indexDir, dest, ["index.json", "store-listing.md"], { required: true });
  }
  writeFileSync(path.join(outAbs, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  writeFileSync(path.join(outAbs, "README.md"), renderFrontendEvidenceReadme(manifest));
  writeFileSync(path.join(outAbs, "tutorial.md"), renderFrontendEvidenceTutorial(manifest));
  writeFileSync(path.join(outAbs, "customer-view.json"), `${JSON.stringify(renderFrontendEvidenceCustomerView(manifest), null, 2)}\n`);

  return { manifest, context, outDir: outAbs, files: walkFiles(outAbs).map((p) => toPosix(path.relative(outAbs, p))) };
}

function findMobileIndex(root, platform) {
  const candidates = findFiles(root, "index.json").filter((abs) => {
    try {
      const doc = JSON.parse(readFileSync(abs, "utf8"));
      return doc?.schema === "mobile-e2e-evidence-index/1" && doc?.platform === platform;
    } catch {
      return false;
    }
  });
  if (candidates.length === 0) fail("MOBILE_INDEX_MISSING", `no mobile-e2e-evidence-index/1 for ${platform} under ${root}`);
  if (candidates.length > 1) fail("MOBILE_INDEX_AMBIGUOUS", `multiple ${platform} evidence indexes under ${root}`);
  return candidates[0];
}

// ─── verify-evidence-bundle spec builder ─────────────────────────────────────

const FLOW_NOTES = {
  pairing: "模拟器真实运行；配对目标为本地 mock 服务（非生产环境）。",
  tabs: "模拟器真实运行；工作台数据来自本地 mock 服务（非生产环境）。",
  "language-switch": "模拟器真实运行；语言切换为真实本地 UI 状态，无后端依赖。",
  "chat-stream": "模拟器真实运行；LLM 上游为 dead-LLM mock，用于验证错误展示与 composer 可用性。",
  charts: "模拟器真实运行与原生 ChartView 渲染；助手响应由 mock 网关提供（chart 模式），非真实模型。",
  zhiyu: "模拟器真实运行；壹座 mock 服务在本地运行，非生产环境。",
  "zhiyu-attachment": "模拟器真实运行；附件经 E2E fixture 注入并由本地服务接收，非生产环境。",
  capture: "模拟器真实运行 + 本地 server.js + 本地 mock 上游（ASR/AI 纪要 stub），非生产环境。",
};

export function buildFrontendVerifyBundleSpec({ context, runId, repo = FRONTEND_EVIDENCE_REPO, branch = "main" } = {}) {
  if (!context || !runId) fail("BUNDLE_SPEC_INPUT_MISSING", "context and runId are required");
  const { manifest, viewportDir, androidDir, iosDir, androidIndex, iosIndex } = context;
  const sourceCommit = manifest.sourceMainCommit;
  const runUrl = `https://github.com/${repo}/actions/runs/${runId}`;
  const scenarios = [];

  for (const scheme of ["light", "dark"]) {
    const meta = manifest.runs.mobileGates.schemes[scheme];
    const n = meta.pages.length;
    const label = scheme === "light" ? "浅色" : "深色";
    scenarios.push({
      id: `viewport-${scheme}`,
      title: `手机视口（${label}）：${n} 条路由零溢出、零过小控件、页面态 ready`,
      customerTitle: `${label}模式 · ${n} 条手机页面真视口验收`,
      acceptance: [`${FRONTEND_EVIDENCE_STORY}.${FRONTEND_EVIDENCE_SCENARIO}`],
      result: "pass",
      evidenceMode: "mixed",
      note: "真实 Chromium 390×844 手机视口跑真实构建页面；API 由本机 FACET/server 测试服务与夹具数据提供，非生产环境。",
      steps: [
        `在 GitHub Actions mobile-gates 的 api-backed lane 中构建 web 并启动本地测试服务`,
        `以 ${label}主题在 390×844 真视口逐条打开 ${n} 条手机路由`,
        "检查横向溢出、交互控件尺寸、首屏预算、页面就绪态与控制台违规",
      ],
      expected: `${n} 条路由在${label}主题下全部 ok，横向溢出 0、过小控件 0、页面态全部 ready`,
      actual: `${meta.summary.passed}/${meta.summary.pages} 通过；溢出页=${meta.summary.overflowPages}，过小控件=${meta.summary.totalSmallTargets}，控制台违规页=${meta.summary.consoleViolationPages}；截图 ${n} 张（sha256 固化）`,
      artifacts: meta.pages.map((p, idx) => ({
        id: `shot-${String(idx + 1).padStart(2, "0")}`,
        kind: "screenshot",
        src: path.resolve(viewportDir, p.screenshot),
        file: `viewport-${scheme}/${p.screenshot}`,
        caption: `${p.path} · ${label} · 溢出 ${p.overflowPx}px · 过小控件 ${p.smallTargetCount} · 页面态 ${p.pageState}`,
        visibility: "customer",
        redacted: true,
      })),
    });
  }

  for (const [platform, index, dir] of [["android", androidIndex, androidDir], ["ios", iosIndex, iosDir]]) {
    const shots = Array.isArray(index.checkpoints) ? index.checkpoints : [];
    const recs = Array.isArray(index.recordings) ? index.recordings : [];
    for (const flow of EXPECTED_MOBILE_FLOWS) {
      const flowShots = shots.filter((c) => String(c.flow) === flow);
      const flowRecs = recs.filter((r) => String(r.flow) === flow);
      if (flowShots.length === 0 || flowRecs.length === 0) {
        fail("BUNDLE_FLOW_INCOMPLETE", `${platform} flow ${flow} lacks screenshots or recording`);
      }
      const rec = flowRecs[0];
      const platformLabel = platform === "android" ? "Android 模拟器" : "iOS 模拟器";
      const flowTitle = String(rec.flowTitle ?? flow);
      scenarios.push({
        id: `${platform}-${flow}`,
        title: `${platformLabel} · ${flowTitle}`,
        customerTitle: `${platformLabel} · ${flowTitle}`,
        acceptance: [`${FRONTEND_EVIDENCE_STORY}.${FRONTEND_EVIDENCE_SCENARIO}`],
        result: "pass",
        evidenceMode: "mixed",
        note: FLOW_NOTES[flow] ?? `${platformLabel}真实运行；后端数据来自本地 mock 服务，非生产环境。`,
        steps: [
          `${platformLabel}安装 CI 构建的应用并发起本地测试服务`,
          `运行 Maestro 流程 ${flow}，逐检查点截图并录制走查视频`,
          "将检查点与录屏按 catalog 对账并校验 sha256/bytes",
        ],
        expected: `流程 ${flow} 的所有检查点出现、录屏存在且证据目录校验通过`,
        actual: `${flowShots.length} 张检查点截图 + ${flowRecs.length} 段录屏；sourceCommit=${String(index.sourceCommit ?? "").slice(0, 10)}`,
        artifacts: [
          ...flowShots.map((cp, idx) => ({
            id: `shot-${String(idx + 1).padStart(2, "0")}`,
            kind: "screenshot",
            src: path.resolve(dir, cp.path),
            file: `${platform}/${flow}/${path.basename(cp.path)}`,
            caption: `${cp.title ?? cp.id}${cp.description ? `：${cp.description}` : ""}`,
            visibility: "customer",
            redacted: true,
          })),
          ...flowRecs.map((r) => ({
            id: `rec-${path.basename(r.path).replace(/\.[^.]+$/, "")}`,
            kind: "video",
            src: path.resolve(dir, r.path),
            file: `${platform}/${flow}/${path.basename(r.path)}`,
            caption: `${platformLabel} · ${flowTitle} 走查录屏`,
            visibility: "customer",
            redacted: true,
          })),
        ],
      });
    }
  }

  const scenarioIds = scenarios.map((s) => s.id);
  const mg = manifest.runs.mobileGates;
  const ae = manifest.runs.appE2e;
  const spec = {
    schema: "verify-evidence-bundle-spec/1",
    bundleId: `${FRONTEND_BUNDLE_CHANGE_ID}-${runId}`,
    changeId: FRONTEND_BUNDLE_CHANGE_ID,
    storyId: FRONTEND_EVIDENCE_STORY,
    title: "前端 CI 验收证据 · 手机视口与模拟器流程",
    commit: sourceCommit,
    branch,
    ciRunId: String(runId),
    executedAt: manifest.generatedAt,
    verifier: "github-actions:frontend-evidence",
    verdict: "pass",
    summary: `${manifest.lightPages.length} 条手机路由在浅色/深色下零溢出零过小控件；Android 与 iOS 模拟器各 ${ae.platforms.android.flows.length} 个 Maestro 流程通过，截图与录屏随 CI 留存。`,
    environment: {
      name: "GitHub Actions · mobile-gates + app-e2e",
      kind: "ci",
      platform: "ubuntu-latest + Android 模拟器 + iOS 模拟器",
      ci: {
        provider: "github",
        repository: repo,
        workflow: "frontend-evidence",
        workflowRef: `${repo}/.github/workflows/${FRONTEND_EVIDENCE_WORKFLOW}@refs/heads/${branch}`,
        event: "workflow_run",
        runId: String(runId),
        runUrl,
        artifactName: FRONTEND_BUNDLE_ARTIFACT,
        headSha: sourceCommit,
        testedSha: sourceCommit,
      },
    },
    checks: [
      { name: "三端路由对账门", status: "pass", command: `gh run view ${mg.runId} -R ${repo}`, detail: `verdict=pass, ${mg.parity.counts.classified}/${mg.parity.counts.webPageRoutes} classified, unclassified=${mg.parity.counts.unclassified}` },
      { name: "手机视口浅色", status: "pass", command: `gh run view ${mg.runId} -R ${repo}`, detail: `${mg.schemes.light.summary.passed}/${mg.schemes.light.summary.pages} pass, overflow=0, smallTargets=0` },
      { name: "手机视口深色", status: "pass", command: `gh run view ${mg.runId} -R ${repo}`, detail: `${mg.schemes.dark.summary.passed}/${mg.schemes.dark.summary.pages} pass, overflow=0, smallTargets=0` },
      { name: "Android 模拟器 Maestro", status: "pass", command: `gh run view ${ae.runId} -R ${repo}`, detail: `${ae.platforms.android.counts.screenshots} screenshots + ${ae.platforms.android.counts.recordings} recordings` },
      { name: "iOS 模拟器 Maestro", status: "pass", command: `gh run view ${ae.runId} -R ${repo}`, detail: `${ae.platforms.ios.counts.screenshots} screenshots + ${ae.platforms.ios.counts.recordings} recordings` },
    ],
    scenarios,
    customerView: {
      visible: true,
      title: "前端 CI 验收证据 · 手机视口与模拟器流程",
      summary: `${manifest.lightPages.length} 条手机路由在浅色/深色下零溢出、零过小控件且页面就绪；Android 与 iOS 模拟器各 ${ae.platforms.android.flows.length} 个流程通过，截图与录屏随 CI 自动留存。`,
      highlights: [
        `浅色 ${mg.schemes.light.summary.passed}/${mg.schemes.light.summary.pages} 路由通过，深色 ${mg.schemes.dark.summary.passed}/${mg.schemes.dark.summary.pages} 路由通过`,
        `Android 模拟器：${ae.platforms.android.counts.screenshots} 张检查点截图 + ${ae.platforms.android.counts.recordings} 段录屏`,
        `iOS 模拟器：${ae.platforms.ios.counts.screenshots} 张检查点截图 + ${ae.platforms.ios.counts.recordings} 段录屏`,
        `三端路由对账 ${mg.parity.counts.classified}/${mg.parity.counts.webPageRoutes} 已分类，未分类 0`,
      ],
      scenarioIds,
    },
    repro: {
      commands: [
        `gh run view ${mg.runId} -R ${repo}`,
        `gh run view ${ae.runId} -R ${repo}`,
        `gh workflow run ${FRONTEND_EVIDENCE_WORKFLOW} -R ${repo} --ref main`,
      ],
    },
  };
  return spec;
}

// ─── GitHub Actions orchestration ────────────────────────────────────────────

function defaultGh(args, { env = process.env } = {}) {
  const r = spawnSync("gh", args, { encoding: "utf8", env });
  return { ok: r.status === 0 && !r.error, status: r.status ?? null, stdout: String(r.stdout ?? ""), stderr: String(r.stderr ?? r.error ?? "") };
}

function ghJson(gh, args, label, { env } = {}) {
  const res = gh(args, { env });
  if (!res?.ok) fail("GH_COMMAND_FAILED", `${label}: ${(res?.stderr || res?.stdout || "gh failed").trim().slice(0, 600)}`);
  try {
    return JSON.parse(res.stdout || "null");
  } catch (err) {
    fail("GH_JSON_INVALID", `${label}: ${err?.message ?? err}`);
  }
}

export function listWorkflowRuns({ repo, workflow, branch = "main", limit = 20, gh = defaultGh, env = process.env }) {
  const rows = ghJson(gh, [
    "run", "list", "-R", repo, "--workflow", workflow, "--branch", branch,
    "--limit", String(limit),
    "--json", "databaseId,headSha,headBranch,status,conclusion,url,createdAt,updatedAt,workflowName,event,attempt,displayTitle",
  ], `list runs ${workflow}`, { env });
  return (Array.isArray(rows) ? rows : []).filter((r) => r && typeof r === "object");
}

export function selectLatestSuccessfulRun(runs, { branch = "main" } = {}) {
  const ok = (Array.isArray(runs) ? runs : []).filter(
    (r) => r && r.status === "completed" && r.conclusion === "success" && (!branch || !r.headBranch || r.headBranch === branch),
  );
  ok.sort((a, b) => {
    const at = String(a.updatedAt ?? a.createdAt ?? "");
    const bt = String(b.updatedAt ?? b.createdAt ?? "");
    if (at !== bt) return bt.localeCompare(at);
    return Number(b.databaseId) - Number(a.databaseId);
  });
  return ok[0] ?? null;
}

function fetchRunMeta({ repo, runId, gh = defaultGh, env = process.env }) {
  const id = String(runId ?? "").trim();
  if (!/^\d+$/.test(id)) fail("RUN_ID_INVALID", `invalid GitHub run id ${JSON.stringify(runId)}`);
  const run = ghJson(gh, ["api", `repos/${repo}/actions/runs/${id}`], `run ${id}`, { env });
  const jobs = ghJson(gh, ["api", `repos/${repo}/actions/runs/${id}/jobs?per_page=100`], `jobs ${id}`, { env });
  const artifacts = ghJson(gh, ["api", `repos/${repo}/actions/runs/${id}/artifacts?per_page=100`], `artifacts ${id}`, { env });
  return {
    run,
    jobs: Array.isArray(jobs?.jobs) ? jobs.jobs : [],
    artifacts: Array.isArray(artifacts?.artifacts) ? artifacts.artifacts : [],
  };
}

export function downloadRunArtifact({ repo, runId, name, dest, gh = defaultGh, env = process.env }) {
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  const res = gh(["run", "download", String(runId), "-R", repo, "-n", name, "-D", dest], { env });
  if (!res?.ok) fail("ARTIFACT_DOWNLOAD_FAILED", `download ${name} from run ${runId}: ${(res?.stderr || res?.stdout || "gh failed").trim().slice(0, 600)}`);
  if (walkFiles(dest).length === 0) fail("ARTIFACT_EMPTY", `artifact ${name} from run ${runId} is empty`);
  return dest;
}

function artifactByName(artifacts, predicate, label) {
  const matches = (Array.isArray(artifacts) ? artifacts : []).filter((a) => predicate(String(a?.name ?? "")));
  if (matches.length === 0) fail("ARTIFACT_MISSING", `${label}: required artifact not found in run`);
  if (matches.length > 1) fail("ARTIFACT_AMBIGUOUS", `${label}: multiple artifacts match (${matches.map((a) => a.name).join(", ")})`);
  return matches[0];
}

function assertArtifactFresh(art, generatedAt, label) {
  if (art?.expires_at) {
    const expires = Date.parse(art.expires_at);
    const now = Date.parse(generatedAt);
    if (Number.isFinite(expires) && Number.isFinite(now) && expires <= now) {
      fail("ARTIFACT_EXPIRED", `${label}: artifact ${art.name} expired at ${art.expires_at}`);
    }
  }
}

/**
 * Full CI-side orchestration: discover the latest successful mobile-gates and
 * app-e2e runs on main (or use explicit run ids), download their artifacts via
 * gh, validate fail-closed, write the evidence package and (when runId +
 * bundleOut are given) build the verify-evidence-bundle from the same files.
 */
export async function syncFrontendCiEvidence({
  workspace = process.cwd(),
  outDir,
  bundleOut = null,
  repo = FRONTEND_EVIDENCE_REPO,
  branch = "main",
  sourceCommit = null,
  mobileGatesRunId = null,
  appE2eRunId = null,
  runId = null,
  generatedAt = new Date().toISOString(),
  gh = defaultGh,
  env = process.env,
} = {}) {
  if (!outDir) fail("OUT_DIR_REQUIRED", "--out <dir> is required");
  const ws = path.resolve(workspace);
  let src = normSha(sourceCommit);
  if (!src) {
    const head = defaultGit(["rev-parse", "HEAD"], { cwd: ws, env });
    if (!head.ok) fail("SOURCE_COMMIT_UNAVAILABLE", "cannot resolve workspace HEAD; pass --source-commit");
    src = normSha(head.stdout);
  }

  const resolveLaneRun = (workflowFile, explicitId, label) => {
    if (explicitId) {
      const meta = fetchRunMeta({ repo, runId: explicitId, gh, env });
      if (meta.run.status !== "completed" || meta.run.conclusion !== "success") {
        fail("RUN_NOT_SUCCESS", `${label} run ${explicitId} is ${meta.run.status}/${meta.run.conclusion}`);
      }
      return meta;
    }
    const runs = listWorkflowRuns({ repo, workflow: workflowFile, branch, limit: 30, gh, env });
    const picked = selectLatestSuccessfulRun(runs, { branch });
    if (!picked) fail("NO_SUCCESSFUL_RUN", `${label}: no completed successful run on branch ${branch}`);
    return fetchRunMeta({ repo, runId: picked.databaseId, gh, env });
  };

  const mgMeta = resolveLaneRun(LANE_WORKFLOWS.mobileGates, mobileGatesRunId, "mobile-gates");
  const aeMeta = resolveLaneRun(LANE_WORKFLOWS.appE2e, appE2eRunId, "app-e2e");

  // fail-closed: validate lane freshness BEFORE downloading large artifacts
  assessLaneValidity({ workspace: ws, lane: "mobileGates", run: mgMeta.run, sourceCommit: src, env });
  assessLaneValidity({ workspace: ws, lane: "appE2e", run: aeMeta.run, sourceCommit: src, env });

  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "frontend-ci-evidence-"));
  try {
    const parityArt = artifactByName(mgMeta.artifacts, (n) => n === "mobile-gate-evidence", "mobile-gates");
    const viewportEvidenceArt = artifactByName(mgMeta.artifacts, (n) => n.startsWith("mobile-viewport-evidence-ci-"), "mobile-gates");
    for (const [art, label] of [[viewportEvidenceArt, "mobile-gates viewport"], [parityArt, "mobile-gates parity"]]) {
      assertArtifactFresh(art, generatedAt, label);
    }
    const androidArt = artifactByName(aeMeta.artifacts, (n) => n === MOBILE_ARTIFACT_NAMES.android, "app-e2e");
    const iosArt = artifactByName(aeMeta.artifacts, (n) => n === MOBILE_ARTIFACT_NAMES.ios, "app-e2e");
    for (const [art, label] of [[androidArt, "app-e2e android"], [iosArt, "app-e2e ios"]]) assertArtifactFresh(art, generatedAt, label);

    const viewportDir = path.join(tempRoot, "mg-viewport");
    const parityDir = path.join(tempRoot, "mg-parity");
    const androidDir = path.join(tempRoot, "ae-android");
    const iosDir = path.join(tempRoot, "ae-ios");
    downloadRunArtifact({ repo, runId: mgMeta.run.id, name: viewportEvidenceArt.name, dest: viewportDir, gh, env });
    downloadRunArtifact({ repo, runId: mgMeta.run.id, name: parityArt.name, dest: parityDir, gh, env });
    downloadRunArtifact({ repo, runId: aeMeta.run.id, name: androidArt.name, dest: androidDir, gh, env });
    downloadRunArtifact({ repo, runId: aeMeta.run.id, name: iosArt.name, dest: iosDir, gh, env });

    const built = buildFrontendCiEvidencePackage({
      workspace: ws,
      outDir,
      repo,
      sourceCommit: src,
      generatedAt,
      evidenceWorkflowRun: runId ? { runId: String(runId), runUrl: `https://github.com/${repo}/actions/runs/${runId}` } : null,
      mobileGates: {
        run: mgMeta.run,
        jobs: mgMeta.jobs,
        artifacts: mgMeta.artifacts,
        viewportArtifact: viewportEvidenceArt,
        parityArtifact: parityArt,
        viewportDir,
        parityDir,
      },
      appE2e: {
        run: aeMeta.run,
        jobs: aeMeta.jobs,
        artifacts: aeMeta.artifacts,
        androidDir,
        iosDir,
      },
    });

    let bundle = null;
    if (bundleOut && runId) {
      const spec = buildFrontendVerifyBundleSpec({ context: built.context, runId: String(runId), repo, branch });
      const specPath = path.join(tempRoot, "verify-evidence-spec.json");
      writeFileSync(specPath, `${JSON.stringify(spec, null, 2)}\n`);
      const bundleAbs = path.resolve(bundleOut);
      rmSync(bundleAbs, { recursive: true, force: true });
      const builtBundle = buildBundleFromSpec({ specPath, outDir: bundleAbs });
      const integrity = verifyBundleIntegrity({ bundle: builtBundle.bundle, rootDir: bundleAbs });
      if (!integrity.ok) fail("BUNDLE_INTEGRITY_FAILED", `built bundle integrity failed: ${integrity.errors.slice(0, 4).join("; ")}`, integrity.errors);
      bundle = {
        outDir: bundleAbs,
        bundleId: builtBundle.bundle.bundleId,
        verdict: builtBundle.bundle.verdict,
        artifactCount: builtBundle.bundle.scenarios.reduce((n, s) => n + s.artifacts.length, 0),
        scenarioCount: builtBundle.bundle.scenarios.length,
        files: builtBundle.files,
      };
      // keep manifest's bundle metadata honest after the bundle exists
      built.manifest.bundle = {
        artifactName: FRONTEND_BUNDLE_ARTIFACT,
        changeId: FRONTEND_BUNDLE_CHANGE_ID,
        bundleId: builtBundle.bundle.bundleId,
        verdict: builtBundle.bundle.verdict,
        scenarioCount: bundle.scenarioCount,
        artifactCount: bundle.artifactCount,
      };
      // README/tutorial/customer-view were written before bundle info; refresh them
      writeFileSync(path.join(outAbsPath(outDir), "manifest.json"), `${JSON.stringify(built.manifest, null, 2)}\n`);
      writeFileSync(path.join(outAbsPath(outDir), "README.md"), renderFrontendEvidenceReadme(built.manifest));
      writeFileSync(path.join(outAbsPath(outDir), "tutorial.md"), renderFrontendEvidenceTutorial(built.manifest));
      writeFileSync(path.join(outAbsPath(outDir), "customer-view.json"), `${JSON.stringify(renderFrontendEvidenceCustomerView(built.manifest), null, 2)}\n`);
    }

    return {
      ok: true,
      outDir: path.resolve(outDir),
      bundleOut: bundle?.outDir ?? null,
      bundle: bundle ? { bundleId: bundle.bundleId, verdict: bundle.verdict, scenarioCount: bundle.scenarioCount, artifactCount: bundle.artifactCount } : null,
      sourceMainCommit: src,
      generatedAt,
      verdict: built.manifest.verdict,
      mobileGatesRunId: String(mgMeta.run.id),
      appE2eRunId: String(aeMeta.run.id),
      evidenceWorkflowRunId: runId ? String(runId) : null,
      routes: built.manifest.lightPages.length,
      androidFlows: built.manifest.runs.appE2e.platforms.android.flows.length,
      iosFlows: built.manifest.runs.appE2e.platforms.ios.flows.length,
      manifest: built.manifest,
    };
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

function outAbsPath(p) {
  return path.resolve(p);
}

export const __test__ = {
  artifactByName,
  findFiles,
  platformSummary,
  selectLatestSuccessfulRun,
  walkFiles,
};
