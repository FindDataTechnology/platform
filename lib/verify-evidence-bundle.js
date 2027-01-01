// ── Verify Evidence Bundle (verify-evidence-bundle/1) ───────────────────────
//
// The verification gate already persists browser screenshots into
// FACET_EVIDENCE_DIR and surfaces them on the dashboard. This module is the
// next layer: ONE portable bundle per verification run that a verifier hands
// to Tide/Review and that can be re-projected into a customer-safe showcase.
//
// Four rules the shape enforces:
//   1. A bundle is pinned to the thing it proves: commit + environment +
//      verifier + executedAt. No floating screenshots.
//   2. Every scenario states how much of it was real: evidenceMode is
//      real | mock | mixed, and mock/mixed must carry a `note` saying what was
//      faked. A mock screenshot can never be presented as production proof.
//   3. Artifact bytes are pinned by sha256 + bytes; verification re-hashes the
//      files and fails closed on a missing or altered file.
//   4. Customer view is an explicit opt-in projection: only scenarios listed in
//      customerView.scenarioIds and artifacts with visibility="customer" are
//      ever emitted, and the projection is scanned for emails/tokens before it
//      is allowed out.
//
// The module is IO only where it has to be (hash/copy/read files); validation,
// projection and rendering are pure so tests can pin every judgment.

import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { touchesUiFace } from "./verify-evidence.js";

export const VERIFY_EVIDENCE_BUNDLE_SCHEMA = "verify-evidence-bundle/1";
export const VERIFY_EVIDENCE_SPEC_SCHEMA = "verify-evidence-bundle-spec/1";
export const VERIFY_EVIDENCE_CUSTOMER_SCHEMA = "verify-evidence-customer/1";
export const VERIFY_EVIDENCE_MAP_RECEIPT_SCHEMA = "tide-evidence-map-receipt/1";
export const VERIFY_EVIDENCE_LEGACY_IMPORT_RECEIPT_SCHEMA = "tide-evidence-import-receipt/1";
export const VERIFY_EVIDENCE_RAW_IMPORT_RECEIPT_SCHEMA = "ci-evidence-raw-import/1";
export const VERIFY_EVIDENCE_IMPORT_RECEIPT_FILE = "import-receipt.json";
export const VERIFY_EVIDENCE_RAW_RECEIPT_SNAPSHOT = "raw-import-receipt.json";
export const VERIFY_EVIDENCE_MAP_SPEC_SNAPSHOT = "mapping-spec.json";
export const VERIFY_EVIDENCE_MAPPING_SCHEMA = "verify-evidence-map/1";
export const VERIFY_EVIDENCE_MAPPING_RESOLUTION_SCHEMA = "verify-evidence-mapping-resolution/1";
export const VERIFY_EVIDENCE_MAPPING_RESOLUTION_SNAPSHOT = "mapping-resolution.json";

export const BUNDLE_VERDICTS = Object.freeze(["pass", "fail", "blocked"]);
export const SCENARIO_RESULTS = Object.freeze(["pass", "fail", "blocked", "skipped"]);
export const EVIDENCE_MODES = Object.freeze(["real", "mock", "mixed"]);
export const ARTIFACT_KINDS = Object.freeze(["screenshot", "video", "trace", "log", "doc", "other"]);
export const ARTIFACT_VISIBILITIES = Object.freeze(["internal", "customer"]);
export const ENVIRONMENT_KINDS = Object.freeze(["local", "staging", "production", "ci"]);
export const CHECK_STATUSES = Object.freeze(["pass", "fail", "blocked", "skipped"]);

const CUSTOMER_OUTCOME_LABELS = Object.freeze({
  pass: "已通过验收",
  fail: "未通过验收",
  blocked: "验收受阻",
});

const SHA256_RE = /^[0-9a-f]{64}$/i;
const COMMIT_RE = /^[0-9a-f]{7,40}$/i;
const CUSTOMER_UNSAFE_PATTERNS = Object.freeze([
  { name: "email", re: /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i },
  { name: "bearer_token", re: /\bbearer\s+[a-z0-9._~+/-]{8,}/i },
  { name: "openai_key", re: /\bsk-[A-Za-z0-9_-]{8,}/ },
  { name: "jwt", re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./ },
  { name: "github_token", re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{10,}/ },
]);

const isObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const nonEmpty = (v) => typeof v === "string" && v.trim().length > 0;

/** Hash bytes or text as lowercase hex sha256. */
export function sha256Hex(value) {
  return createHash("sha256").update(value).digest("hex");
}

/**
 * A bundle-relative path: forward slashes, no absolute root, no `.`/`..`
 * segments, no backslashes. Keeps every artifact inside its bundle directory.
 */
export function isSafeBundlePath(rel) {
  if (!nonEmpty(rel)) return false;
  if (rel.startsWith("/") || rel.startsWith("\\") || rel.includes("\\")) return false;
  if (/^[A-Za-z]:/.test(rel)) return false;
  const parts = rel.split("/");
  return parts.every((p) => p && p !== "." && p !== "..");
}

/** Resolve a bundle-relative path under root; null when it would escape. */
export function resolveInsideRoot(root, rel) {
  if (!nonEmpty(root) || !isSafeBundlePath(rel)) return null;
  const rootAbs = path.resolve(root);
  const abs = path.resolve(rootAbs, rel);
  if (abs !== rootAbs && !abs.startsWith(rootAbs + path.sep)) return null;
  return abs;
}

/**
 * Parse a scenario's acceptance correspondence into blueprint story/scenario
 * pairs. This is the bridge between CI/verify evidence and story-verdict:
 * a passing bundle scenario only proves a user-story scenario when it says
 * which acceptance scenario it covers.
 *
 * Accepted shape: a string or array of strings. Each string is either
 *   "<storyId>.<scenarioId>" (explicit, works for multi-story bundles)
 *   "<scenarioId>"            (only when the bundle/mapping names storyId)
 *
 * Pure: no IO. Returns errors instead of silently dropping malformed refs.
 */
export function parseAcceptanceRefs(value, { storyId = null } = {}) {
  if (value === undefined || value === null) return { ok: true, refs: [], errors: [] };
  const list = Array.isArray(value) ? value : [value];
  const refs = [];
  const errors = [];
  const seen = new Set();
  const fallbackStory = nonEmpty(storyId) ? storyId.trim() : null;
  for (let i = 0; i < list.length; i += 1) {
    const raw = list[i];
    if (!nonEmpty(raw)) {
      errors.push(`acceptance[${i}]: must be a non-empty "<storyId>.<scenarioId>" string`);
      continue;
    }
    const token = raw.trim();
    const dot = token.indexOf(".");
    let story = fallbackStory;
    let scenario = token;
    if (dot >= 0) {
      story = token.slice(0, dot).trim();
      scenario = token.slice(dot + 1).trim();
    }
    if (!story || !scenario) {
      errors.push(`acceptance[${i}] "${token}": needs "<storyId>.<scenarioId>"${fallbackStory ? "" : " (or bundle.storyId)"}`);
      continue;
    }
    const key = `${story}\u0000${scenario}`;
    if (seen.has(key)) continue;
    seen.add(key);
    refs.push({ storyId: story, scenarioId: scenario });
  }
  return { ok: errors.length === 0, refs, errors };
}

function validateArtifact(a, where, errors) {
  if (!isObject(a)) {
    errors.push(`${where}: must be an object`);
    return;
  }
  if (!nonEmpty(a.id)) errors.push(`${where}.id: required non-empty string`);
  if (!ARTIFACT_KINDS.includes(a.kind)) errors.push(`${where}.kind: must be one of ${ARTIFACT_KINDS.join("|")}`);
  if (!isSafeBundlePath(a.path)) errors.push(`${where}.path: must be a safe bundle-relative path`);
  if (!SHA256_RE.test(String(a.sha256 ?? ""))) errors.push(`${where}.sha256: must be 64 hex chars`);
  if (!Number.isInteger(a.bytes) || a.bytes < 0) errors.push(`${where}.bytes: must be a non-negative integer`);
  if (!nonEmpty(a.caption)) errors.push(`${where}.caption: required`);
  const visibility = a.visibility ?? "internal";
  if (!ARTIFACT_VISIBILITIES.includes(visibility)) {
    errors.push(`${where}.visibility: must be one of ${ARTIFACT_VISIBILITIES.join("|")}`);
  }
  if (a.redacted !== undefined && typeof a.redacted !== "boolean") errors.push(`${where}.redacted: must be boolean`);
}

/**
 * Structural validation for one manifest (pure; does not read files).
 * @returns {{ok: boolean, errors: string[]}}
 */
export function validateVerifyEvidenceBundle(bundle) {
  const errors = [];
  if (!isObject(bundle)) return { ok: false, errors: ["bundle: must be an object"] };

  if (bundle.schema !== VERIFY_EVIDENCE_BUNDLE_SCHEMA) {
    errors.push(`schema: must be ${VERIFY_EVIDENCE_BUNDLE_SCHEMA}`);
  }
  for (const field of ["bundleId", "changeId", "title", "summary", "verifier"]) {
    if (!nonEmpty(bundle[field])) errors.push(`${field}: required non-empty string`);
  }
  if (bundle.taskId !== undefined && bundle.taskId !== null && typeof bundle.taskId !== "string") {
    errors.push("taskId: must be string or null");
  }
  if (bundle.storyId !== undefined && bundle.storyId !== null && typeof bundle.storyId !== "string") {
    errors.push("storyId: must be string or null");
  }
  if (!COMMIT_RE.test(String(bundle.commit ?? ""))) errors.push("commit: must be a 7-40 char git sha");
  if (bundle.branch !== undefined && bundle.branch !== null && typeof bundle.branch !== "string") {
    errors.push("branch: must be string or null");
  }
  if (bundle.ciRunId !== undefined && bundle.ciRunId !== null && typeof bundle.ciRunId !== "string") {
    errors.push("ciRunId: must be string or null");
  }
  if (!nonEmpty(bundle.executedAt) || Number.isNaN(Date.parse(bundle.executedAt))) {
    errors.push("executedAt: must be an ISO date string");
  }
  if (!BUNDLE_VERDICTS.includes(bundle.verdict)) {
    errors.push(`verdict: must be one of ${BUNDLE_VERDICTS.join("|")}`);
  }

  if (!isObject(bundle.environment)) {
    errors.push("environment: must be an object");
  } else {
    if (!nonEmpty(bundle.environment.name)) errors.push("environment.name: required");
    if (!ENVIRONMENT_KINDS.includes(bundle.environment.kind)) {
      errors.push(`environment.kind: must be one of ${ENVIRONMENT_KINDS.join("|")}`);
    }
  }

  if (!Array.isArray(bundle.scenarios) || bundle.scenarios.length === 0) {
    errors.push("scenarios: at least one scenario is required");
  } else {
    const seenScenarioIds = new Set();
    for (let i = 0; i < bundle.scenarios.length; i += 1) {
      const s = bundle.scenarios[i];
      const where = `scenarios[${i}]`;
      if (!isObject(s)) {
        errors.push(`${where}: must be an object`);
        continue;
      }
      if (!nonEmpty(s.id)) {
        errors.push(`${where}.id: required`);
      } else if (seenScenarioIds.has(s.id)) {
        errors.push(`${where}.id: duplicate scenario id ${s.id}`);
      } else {
        seenScenarioIds.add(s.id);
      }
      if (!nonEmpty(s.title)) errors.push(`${where}.title: required`);
      if (!SCENARIO_RESULTS.includes(s.result)) {
        errors.push(`${where}.result: must be one of ${SCENARIO_RESULTS.join("|")}`);
      }
      if (!EVIDENCE_MODES.includes(s.evidenceMode)) {
        errors.push(`${where}.evidenceMode: must be one of ${EVIDENCE_MODES.join("|")}`);
      }
      if ((s.evidenceMode === "mock" || s.evidenceMode === "mixed") && !nonEmpty(s.note)) {
        errors.push(`${where}.note: required when evidenceMode is ${s.evidenceMode} (say what was mocked)`);
      }
      if (s.note !== undefined && s.note !== null && typeof s.note !== "string") {
        errors.push(`${where}.note: must be a string`);
      }
      if (s.acceptance !== undefined) {
        const parsed = parseAcceptanceRefs(s.acceptance, { storyId: bundle.storyId ?? null });
        for (const err of parsed.errors) errors.push(`${where}.${err}`);
      }
      if (!Array.isArray(s.steps) || s.steps.length === 0 || s.steps.some((x) => !nonEmpty(x))) {
        errors.push(`${where}.steps: non-empty array of strings required`);
      }
      if (!nonEmpty(s.expected)) errors.push(`${where}.expected: required`);
      if (!nonEmpty(s.actual)) errors.push(`${where}.actual: required`);
      if (s.testSelectors !== undefined) {
        if (!Array.isArray(s.testSelectors) || s.testSelectors.some((x) => !nonEmpty(x))) {
          errors.push(`${where}.testSelectors: must be an array of non-empty strings`);
        }
      }
      if (!Array.isArray(s.artifacts)) {
        errors.push(`${where}.artifacts: must be an array`);
      } else {
        if ((s.result === "pass" || s.result === "fail") && s.artifacts.length === 0) {
          errors.push(`${where}.artifacts: a ${s.result} scenario needs at least one artifact`);
        }
        const seenArtifactIds = new Set();
        for (let j = 0; j < s.artifacts.length; j += 1) {
          const a = s.artifacts[j];
          const aw = `${where}.artifacts[${j}]`;
          validateArtifact(a, aw, errors);
          if (isObject(a) && nonEmpty(a.id)) {
            if (seenArtifactIds.has(a.id)) errors.push(`${aw}.id: duplicate artifact id ${a.id}`);
            seenArtifactIds.add(a.id);
          }
        }
      }
    }
  }

  if (bundle.checks !== undefined) {
    if (!Array.isArray(bundle.checks)) {
      errors.push("checks: must be an array");
    } else {
      for (let i = 0; i < bundle.checks.length; i += 1) {
        const c = bundle.checks[i];
        if (!isObject(c)) {
          errors.push(`checks[${i}]: must be an object`);
          continue;
        }
        if (!nonEmpty(c.name)) errors.push(`checks[${i}].name: required`);
        if (!CHECK_STATUSES.includes(c.status)) {
          errors.push(`checks[${i}].status: must be one of ${CHECK_STATUSES.join("|")}`);
        }
      }
    }
  }

  if (!isObject(bundle.repro) || !Array.isArray(bundle.repro.commands) || bundle.repro.commands.length === 0 ||
      bundle.repro.commands.some((c) => !nonEmpty(c))) {
    errors.push("repro.commands: non-empty array of commands required");
  }

  if (bundle.redactions !== undefined) {
    if (!Array.isArray(bundle.redactions) || bundle.redactions.some((r) => !nonEmpty(r))) {
      errors.push("redactions: must be an array of non-empty strings");
    }
  }

  if (bundle.customerView !== undefined) {
    const cv = bundle.customerView;
    if (!isObject(cv)) {
      errors.push("customerView: must be an object");
    } else if (typeof cv.visible !== "boolean") {
      errors.push("customerView.visible: boolean required");
    } else if (cv.visible) {
      if (!nonEmpty(cv.title)) errors.push("customerView.title: required when visible");
      if (!nonEmpty(cv.summary)) errors.push("customerView.summary: required when visible");
      if (!Array.isArray(cv.highlights) || cv.highlights.some((h) => !nonEmpty(h))) {
        errors.push("customerView.highlights: array of strings required when visible");
      }
      if (!Array.isArray(cv.scenarioIds) || cv.scenarioIds.length === 0) {
        errors.push("customerView.scenarioIds: at least one scenario id required when visible");
      } else {
        const byId = new Map((Array.isArray(bundle.scenarios) ? bundle.scenarios : []).map((s) => [s?.id, s]));
        for (const id of cv.scenarioIds) {
          const s = byId.get(id);
          if (!s) {
            errors.push(`customerView.scenarioIds: unknown scenario ${id}`);
            continue;
          }
          if (s.result !== "pass") {
            errors.push(`customerView.scenarioIds: scenario ${id} is ${s.result}; customer view only shows pass scenarios`);
          }
        }
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

/**
 * Re-hash every artifact on disk. Fails closed on missing files, unsafe paths,
 * size mismatches and sha256 mismatches.
 * @returns {{ok: boolean, errors: string[], checked: number}}
 */
export function verifyBundleIntegrity({ bundle, rootDir }) {
  const errors = [];
  let checked = 0;
  if (!isObject(bundle) || !Array.isArray(bundle.scenarios)) {
    return { ok: false, errors: ["bundle: unreadable scenarios"], checked: 0 };
  }
  for (const s of bundle.scenarios) {
    if (!Array.isArray(s?.artifacts)) continue;
    for (const a of s.artifacts) {
      const where = `${s?.id ?? "?"}/${a?.id ?? "?"}`;
      const abs = resolveInsideRoot(rootDir, a?.path);
      if (!abs) {
        errors.push(`${where}: path_escapes_bundle`);
        continue;
      }
      if (!existsSync(abs)) {
        errors.push(`${where}: missing ${a.path}`);
        continue;
      }
      let buf;
      try {
        if (!statSync(abs).isFile()) {
          errors.push(`${where}: not_a_file ${a.path}`);
          continue;
        }
        buf = readFileSync(abs);
      } catch (err) {
        errors.push(`${where}: unreadable ${a.path}: ${err?.message ?? err}`);
        continue;
      }
      checked += 1;
      const digest = sha256Hex(buf);
      if (digest !== String(a.sha256 ?? "").toLowerCase()) {
        errors.push(`${where}: sha256_mismatch ${a.path}`);
      }
      if (Number.isInteger(a.bytes) && buf.length !== a.bytes) {
        errors.push(`${where}: bytes_mismatch ${a.path} (manifest ${a.bytes}, disk ${buf.length})`);
      }
    }
  }
  return { ok: errors.length === 0, errors, checked };
}

/**
 * Customer-safe projection. Only scenarios named in customerView.scenarioIds
 * and artifacts marked visibility="customer" survive; internal traces,
 * commits? (the commit stays internal) and scenario technical steps are dropped.
 */
export function buildCustomerView(bundle, { artifactUrl = (p) => p } = {}) {
  const cv = bundle?.customerView;
  if (!isObject(cv) || cv.visible !== true) return null;
  const byId = new Map((bundle.scenarios ?? []).map((s) => [s.id, s]));
  const scenarios = [];
  for (const id of Array.isArray(cv.scenarioIds) ? cv.scenarioIds : []) {
    const s = byId.get(id);
    if (!s) continue;
    const artifacts = (s.artifacts ?? [])
      .filter((a) => a?.visibility === "customer")
      .map((a) => ({
        id: a.id,
        kind: a.kind,
        caption: a.caption,
        url: artifactUrl(a.path),
        sha256: a.sha256,
        bytes: a.bytes,
      }));
    scenarios.push({
      id: s.id,
      title: s.customerTitle || s.title,
      result: s.result,
      evidenceMode: s.evidenceMode,
      note: s.note || null,
      expected: s.expected,
      actual: s.actual,
      ...(Array.isArray(s.testSelectors) && s.testSelectors.length > 0 ? { testSelectors: [...s.testSelectors] } : {}),
      artifacts,
    });
  }
  return {
    schema: VERIFY_EVIDENCE_CUSTOMER_SCHEMA,
    bundleId: bundle.bundleId,
    title: cv.title,
    outcome: bundle.verdict,
    outcomeLabel: CUSTOMER_OUTCOME_LABELS[bundle.verdict] ?? bundle.verdict,
    summary: cv.summary,
    highlights: Array.isArray(cv.highlights) ? [...cv.highlights] : [],
    verifiedAt: bundle.executedAt,
    environment: bundle.environment?.name ?? null,
    scenarios,
    redactions: Array.isArray(bundle.redactions) ? [...bundle.redactions] : [],
  };
}

function unsafeStrings(value, at = "customerView", out = []) {
  if (typeof value === "string") {
    for (const p of CUSTOMER_UNSAFE_PATTERNS) {
      if (p.re.test(value)) out.push(`${at}: ${p.name}`);
    }
    return out;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) unsafeStrings(value[i], `${at}[${i}]`, out);
    return out;
  }
  if (isObject(value)) {
    for (const [k, v] of Object.entries(value)) unsafeStrings(v, `${at}.${k}`, out);
  }
  return out;
}

/** Validate the customer projection and scan its strings for leaked secrets/PII. */
export function validateCustomerView(view) {
  const errors = [];
  if (!isObject(view)) return { ok: false, errors: ["customerView: must be an object"] };
  if (view.schema !== VERIFY_EVIDENCE_CUSTOMER_SCHEMA) {
    errors.push(`schema: must be ${VERIFY_EVIDENCE_CUSTOMER_SCHEMA}`);
  }
  for (const field of ["bundleId", "title", "summary", "outcome", "outcomeLabel", "verifiedAt"]) {
    if (!nonEmpty(view[field])) errors.push(`${field}: required non-empty string`);
  }
  if (!Array.isArray(view.scenarios) || view.scenarios.length === 0) {
    errors.push("scenarios: at least one customer scenario required");
  }
  for (const hit of unsafeStrings(view, "customerView")) {
    errors.push(`unsafe_customer_string ${hit}`);
  }
  return { ok: errors.length === 0, errors };
}

/** Human-readable bundle notes (committed next to bundle.json as summary.md). */
export function bundleSummaryMarkdown(bundle) {
  const lines = [
    `# Verify Evidence Bundle — ${bundle.title}`,
    "",
    `- bundle: \`${bundle.bundleId}\``,
    `- change: \`${bundle.changeId}\`${bundle.taskId ? ` (task \`${bundle.taskId}\`)` : ""}`,
    `- verdict: **${bundle.verdict}**`,
    `- commit: \`${bundle.commit}\`${bundle.branch ? ` on \`${bundle.branch}\`` : ""}`,
    `- environment: ${bundle.environment?.name ?? "?"} (${bundle.environment?.kind ?? "?"})`,
    `- executedAt: ${bundle.executedAt}`,
    `- verifier: ${bundle.verifier}`,
    "",
    "## Summary",
    "",
    bundle.summary,
    "",
  ];
  if (Array.isArray(bundle.checks) && bundle.checks.length) {
    lines.push("## Checks", "", "| check | status | command | detail |", "| --- | --- | --- | --- |");
    for (const c of bundle.checks) {
      const esc = (s) => String(s ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");
      lines.push(`| ${esc(c.name)} | ${esc(c.status)} | \`${esc(c.command ?? "")}\` | ${esc(c.detail ?? "")} |`);
    }
    lines.push("");
  }
  lines.push("## Scenarios", "");
  for (const s of bundle.scenarios) {
    lines.push(`### ${s.id} — ${s.title}`, "");
    lines.push(`- result: **${s.result}**`);
    lines.push(`- evidenceMode: **${s.evidenceMode}**${s.note ? ` — ${s.note}` : ""}`);
    if (s.acceptance) lines.push(`- acceptance: ${Array.isArray(s.acceptance) ? s.acceptance.join(", ") : s.acceptance}`);
    lines.push(`- expected: ${s.expected}`);
    lines.push(`- actual: ${s.actual}`);
    lines.push("- steps:");
    for (const st of s.steps) lines.push(`  1. ${st}`);
    lines.push("- artifacts:");
    for (const a of s.artifacts) {
      lines.push(`  - \`${a.path}\` (${a.kind}, ${a.bytes} bytes, sha256 \`${a.sha256.slice(0, 12)}…\`, ${a.visibility ?? "internal"}) — ${a.caption}`);
    }
    lines.push("");
  }
  if (bundle.customerView?.visible) {
    lines.push("## Customer view", "");
    lines.push(`- title: ${bundle.customerView.title}`);
    lines.push(`- scenarios: ${bundle.customerView.scenarioIds.join(", ")}`);
    lines.push(`- projection: \`customer-view.json\` / \`customer-view.html\``);
    lines.push("");
  }
  if (Array.isArray(bundle.redactions) && bundle.redactions.length) {
    lines.push("## Redactions", "");
    for (const r of bundle.redactions) lines.push(`- ${r}`);
    lines.push("");
  }
  lines.push("## Reproduce", "", "```sh");
  for (const c of bundle.repro?.commands ?? []) lines.push(c);
  lines.push("```", "");
  if (bundle.repro?.notes) lines.push(bundle.repro.notes, "");
  return lines.join("\n");
}

const escHtml = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

/** Static, self-contained customer showcase HTML (images video traces via url). */
export function renderCustomerViewHtml(view, { artifactUrl = (u) => u } = {}) {
  const cards = view.scenarios.map((s) => {
    const media = s.artifacts.map((a) => {
      const url = artifactUrl(a.url);
      const cap = `<figcaption>${escHtml(a.caption)}</figcaption>`;
      if (a.kind === "screenshot") {
        return `<figure class="shot"><img src="${escHtml(url)}" alt="${escHtml(a.caption)}" loading="lazy">${cap}</figure>`;
      }
      if (a.kind === "video") {
        return `<figure class="shot"><video src="${escHtml(url)}" controls playsinline></video>${cap}</figure>`;
      }
      return `<p class="file"><a href="${escHtml(url)}">${escHtml(a.caption)}</a></p>`;
    }).join("\n");
    return `
      <section class="card scenario">
        <div class="scenario-head">
          <h3>${escHtml(s.title)}</h3>
          <span class="pill ${escHtml(s.result)}">${escHtml(view.outcomeLabel)}</span>
        </div>
        <p class="lead">${escHtml(s.actual)}</p>
        <p class="meta">验证方式：${escHtml(s.evidenceMode)}${s.note ? ` · ${escHtml(s.note)}` : ""}</p>
        ${Array.isArray(s.testSelectors) && s.testSelectors.length ? `<p class="meta selectors">测试选择器：${s.testSelectors.map(escHtml).join("；")}</p>` : ""}
        <div class="shots">${media}</div>
      </section>`;
  }).join("\n");

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escHtml(view.title)} · 验收证据</title>
<style>
  :root { color-scheme: light; --ink:#172033; --muted:#64748b; --line:#e2e8f0; --bg:#f6f8fb; --card:#fff; --brand:#2563eb; --ok:#0f766e; --okbg:#e7f6f3; }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--ink); font: 15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif; }
  main { max-width: 920px; margin: 0 auto; padding: 28px 18px 56px; }
  header { background: linear-gradient(135deg,#0f172a,#1d4ed8); color:#fff; border-radius: 18px; padding: 26px 24px; }
  header .eyebrow { font-size: 12px; letter-spacing: .08em; text-transform: uppercase; opacity: .78; }
  header h1 { margin: 8px 0 10px; font-size: 24px; line-height: 1.3; }
  header p { margin: 0; opacity: .92; }
  .badges { display:flex; flex-wrap:wrap; gap:8px; margin-top:14px; }
  .badge { display:inline-flex; align-items:center; gap:6px; padding:4px 10px; border-radius:999px; font-size:12px; background:rgba(255,255,255,.16); }
  .summary { background:var(--card); border:1px solid var(--line); border-radius:16px; padding:18px 20px; margin-top:16px; }
  .summary h2 { margin:0 0 8px; font-size:16px; }
  .summary ul { margin:8px 0 0; padding-left:20px; }
  .scenario { background:var(--card); border:1px solid var(--line); border-radius:16px; padding:18px 20px; margin-top:16px; }
  .scenario-head { display:flex; align-items:flex-start; justify-content:space-between; gap:12px; }
  .scenario-head h3 { margin:0; font-size:17px; }
  .pill { flex:0 0 auto; font-size:12px; padding:3px 10px; border-radius:999px; background:var(--okbg); color:var(--ok); font-weight:600; }
  .pill.fail { background:#fee2e2; color:#b91c1c; } .pill.blocked { background:#fef3c7; color:#92400e; }
  .lead { margin:10px 0 4px; }
  .meta { margin:0 0 12px; color:var(--muted); font-size:13px; }
  .shots { display:grid; grid-template-columns:repeat(auto-fit,minmax(280px,1fr)); gap:14px; }
  figure.shot { margin:0; background:#f8fafc; border:1px solid var(--line); border-radius:12px; overflow:hidden; }
  figure.shot img, figure.shot video { display:block; width:100%; height:auto; background:#eef2f7; }
  figcaption { padding:8px 10px; font-size:12.5px; color:var(--muted); }
  .file a { color:var(--brand); }
  footer { margin-top:22px; color:var(--muted); font-size:12px; text-align:center; }
</style>
</head>
<body>
<main>
  <header>
    <div class="eyebrow">Verify Evidence Bundle</div>
    <h1>${escHtml(view.title)}</h1>
    <p>${escHtml(view.summary)}</p>
    <div class="badges">
      <span class="badge">${escHtml(view.outcomeLabel)}</span>
      <span class="badge">${escHtml(view.verifiedAt)}</span>
      ${view.environment ? `<span class="badge">${escHtml(view.environment)}</span>` : ""}
    </div>
  </header>
  <section class="summary">
    <h2>验收要点</h2>
    <ul>${(view.highlights ?? []).map((h) => `<li>${escHtml(h)}</li>`).join("")}</ul>
  </section>
  ${cards}
  <footer>bundle ${escHtml(view.bundleId)} · 客户展示视图（仅含显式标记为 customer 的证据）</footer>
</main>
</body>
</html>`;
}

function defaultArtifactFile(a) {
  const srcExt = path.extname(String(a.src ?? "")).toLowerCase() || ".bin";
  const dir = a.kind === "screenshot" ? "shots" : a.kind === "video" ? "clips" : "traces";
  return `${dir}/${a.id}${srcExt}`;
}

/**
 * Build a bundle directory from an authoring spec:
 *   - copies each artifact's `src` (relative to spec dir unless absolute) to
 *     its bundle path (`file`, or shots|clips|traces/<id><ext>),
 *   - hashes bytes, writes bundle.json + summary.md,
 *   - writes customer-view.json + customer-view.html when visible,
 *   - validates structure/integrity/customer safety first, throwing on error.
 */
export function buildBundleFromSpec({ specPath, outDir }) {
  if (!nonEmpty(specPath) || !nonEmpty(outDir)) {
    throw new Error("buildBundleFromSpec: specPath and outDir are required");
  }
  const specAbs = path.resolve(specPath);
  const specDir = path.dirname(specAbs);
  const spec = JSON.parse(readFileSync(specAbs, "utf8"));
  if (spec?.schema !== VERIFY_EVIDENCE_SPEC_SCHEMA) {
    throw new Error(`spec.schema: must be ${VERIFY_EVIDENCE_SPEC_SCHEMA}`);
  }
  const outAbs = path.resolve(outDir);
  mkdirSync(outAbs, { recursive: true });

  const scenarios = [];
  for (const s of Array.isArray(spec.scenarios) ? spec.scenarios : []) {
    const artifacts = [];
    for (const a of Array.isArray(s.artifacts) ? s.artifacts : []) {
      const destRel = a.file || defaultArtifactFile(a);
      if (!isSafeBundlePath(destRel)) {
        throw new Error(`artifact ${s?.id}/${a?.id}: unsafe destination path ${destRel}`);
      }
      if (!nonEmpty(a.src)) throw new Error(`artifact ${s?.id}/${a?.id}: src is required`);
      const srcAbs = path.isAbsolute(a.src) ? a.src : path.resolve(specDir, a.src);
      if (!existsSync(srcAbs)) throw new Error(`artifact ${s?.id}/${a?.id}: source missing ${srcAbs}`);
      const destAbs = path.resolve(outAbs, destRel);
      if (destAbs !== outAbs && !destAbs.startsWith(outAbs + path.sep)) {
        throw new Error(`artifact ${s?.id}/${a?.id}: destination escapes bundle dir`);
      }
      mkdirSync(path.dirname(destAbs), { recursive: true });
      if (path.resolve(srcAbs) !== destAbs) copyFileSync(srcAbs, destAbs);
      const buf = readFileSync(destAbs);
      artifacts.push({
        id: a.id,
        kind: a.kind,
        path: destRel,
        sha256: sha256Hex(buf),
        bytes: buf.length,
        caption: a.caption,
        visibility: a.visibility ?? "internal",
        ...(a.redacted === true ? { redacted: true } : {}),
      });
    }
    scenarios.push({
      id: s.id,
      title: s.title,
      ...(s.customerTitle ? { customerTitle: s.customerTitle } : {}),
      ...(s.acceptance !== undefined ? { acceptance: s.acceptance } : {}),
      result: s.result,
      evidenceMode: s.evidenceMode,
      ...(s.note ? { note: s.note } : {}),
      steps: s.steps,
      expected: s.expected,
      actual: s.actual,
      ...(Array.isArray(s.testSelectors) && s.testSelectors.length > 0 ? { testSelectors: [...s.testSelectors] } : {}),
      artifacts,
    });
  }

  const bundle = {
    schema: VERIFY_EVIDENCE_BUNDLE_SCHEMA,
    bundleId: spec.bundleId,
    changeId: spec.changeId,
    ...(spec.taskId !== undefined ? { taskId: spec.taskId } : {}),
    ...(spec.storyId !== undefined ? { storyId: spec.storyId } : {}),
    title: spec.title,
    commit: spec.commit,
    ...(spec.branch !== undefined ? { branch: spec.branch } : {}),
    ...(spec.ciRunId !== undefined ? { ciRunId: spec.ciRunId } : {}),
    environment: spec.environment,
    executedAt: spec.executedAt,
    verifier: spec.verifier,
    verdict: spec.verdict,
    summary: spec.summary,
    ...(Array.isArray(spec.checks) ? { checks: spec.checks } : {}),
    scenarios,
    ...(Array.isArray(spec.redactions) ? { redactions: spec.redactions } : {}),
    ...(spec.customerView ? { customerView: spec.customerView } : {}),
    repro: spec.repro,
  };

  const validation = validateVerifyEvidenceBundle(bundle);
  if (!validation.ok) {
    throw new Error(`verify-evidence-bundle invalid:\n- ${validation.errors.join("\n- ")}`);
  }
  const integrity = verifyBundleIntegrity({ bundle, rootDir: outAbs });
  if (!integrity.ok) {
    throw new Error(`verify-evidence-bundle integrity failed:\n- ${integrity.errors.join("\n- ")}`);
  }

  const written = ["bundle.json", "summary.md"];
  writeFileSync(path.join(outAbs, "bundle.json"), `${JSON.stringify(bundle, null, 2)}\n`);
  writeFileSync(path.join(outAbs, "summary.md"), bundleSummaryMarkdown(bundle));

  let customerView = null;
  if (bundle.customerView?.visible) {
    customerView = buildCustomerView(bundle, { artifactUrl: (p) => p });
    const customerCheck = validateCustomerView(customerView);
    if (!customerCheck.ok) {
      throw new Error(`customer view is not safe to publish:\n- ${customerCheck.errors.join("\n- ")}`);
    }
    writeFileSync(path.join(outAbs, "customer-view.json"), `${JSON.stringify(customerView, null, 2)}\n`);
    writeFileSync(path.join(outAbs, "customer-view.html"), renderCustomerViewHtml(customerView));
    written.push("customer-view.json", "customer-view.html");
  }
  return { bundle, validation, integrity, customerView, outDir: outAbs, files: written };
}
// ── Gate integration (tide-regate + verifier prompt) ────────────────────────
//
// The bundle is only a formality unless the verify gate reads it. These helpers
// are the ONE path between a verifier's evidence and the deterministic gate:
// the prompt names the location, the gate evaluates the same location, and a
// pure function folds the result into the gate verdict.

/** Gate check id emitted by tide-regate for a verify/combined card. */
export const VERIFY_EVIDENCE_GATE_CHECK_ID = "verify-evidence-bundle";

/** Bundle directory relative to the judged worktree root. */
export function verifyEvidenceBundleDirRel(changeId) {
  const change = String(changeId ?? "").trim();
  if (!change || change.includes("/") || change.includes("\\") || change === "." || change === "..") {
    throw new Error(`verifyEvidenceBundleDirRel: invalid changeId ${JSON.stringify(changeId)}`);
  }
  return `openspec/changes/${change}/notes/verify-evidence`;
}

/** Manifest location relative to the judged worktree root. */
export function verifyEvidenceBundleRelPath(changeId) {
  return `${verifyEvidenceBundleDirRel(changeId)}/bundle.json`;
}

/**
 * Prompt instructions shared by the verifier card and the combined judge card,
 * so the two workers cannot be told two different locations or rules.
 */
export function verifyEvidenceBundleInstructions(change, openspecRoot = "openspec", { taskId = null } = {}) {
  verifyEvidenceBundleDirRel(change); // validates changeId
  const root = String(openspecRoot ?? "openspec").replace(/\/+$/, "") || "openspec";
  const changeDir = root === "openspec" ? `openspec/changes/${change}` : `${root}/changes/${change}`;
  const bundleDir = `${changeDir}/notes/verify-evidence`;
  const specPath = `${bundleDir}/spec.json`;
  const bundlePath = `${bundleDir}/bundle.json`;
  return [
    `- Evidence bundle (MANDATORY; tide-regate blocks this card without it). CI/GitHub Actions evidence: use the managed mapping path below (raw artifact → \`openspec/changes/${change}/notes/verify-evidence-map.json\` → mapper builds \`${bundlePath}\`). Local/manual evidence with no CI run: write \`${specPath}\` (schema \`verify-evidence-bundle-spec/1\`), copy every screenshot/video/log you rely on into \`${bundleDir}/\` (shots/ clips/ traces/), then run \`node scripts/verify-evidence-bundle.mjs build --spec ${specPath} --out ${bundleDir}\` and \`node scripts/verify-evidence-bundle.mjs validate ${bundlePath}\`.`,
    `- Bundle rules: \`changeId\` = \`${change}\`${taskId ? ` (optional \`taskId\` = \`${taskId}\`)` : ""}; \`commit\` = current \`git rev-parse HEAD\`; \`evidenceMode\` real|mock|mixed and mock/mixed MUST carry a \`note\` saying what was faked; every pass/fail scenario needs at least one artifact with real sha256/bytes; \`customerView.visible=true\` only for pass scenarios with at least one \`visibility="customer"\` artifact. If the diff touches \`web/**\`, \`facet/web/**\` or \`edge/routes/**\`, a customer-visible scenario with at least one customer screenshot/video is REQUIRED. Redact emails/tokens/absolute paths before marking anything customer-visible.`,
    `- \`tide-regate\` re-validates \`${bundlePath}\` as the \`verify-evidence-bundle\` gate check (missing / invalid / tampered / commit mismatch = block). Keep the bundle files uncommitted inside \`openspec/changes/${change}/\` — tide commits that directory for you.`,
    `- Managed CI mapping (canonical, human-owned): CI only uploads raw materials; import them with \`node scripts/tide-import-raw-evidence.mjs --repo <owner/repo> --run-id <run-id> --change ${change} --workspace <worktree>\`. The mapping lives at \`openspec/changes/${change}/notes/verify-evidence-map.json\` (schema \`verify-evidence-map/1\`: glob \`match\` rules mapping raw files to scenario artifacts, coverage fail-closed via rules or \`unmapped\`). Generate a DRAFT with \`node scripts/tide-map-evidence.mjs --raw <raw-dir> --init-map openspec/changes/${change}/notes/verify-evidence-map.json\` (verdict=blocked, customerView.visible=false, media internal), then deliberately edit evidenceMode/note/visibility/customerView and set verdict=pass. Dry-run with \`node scripts/tide-map-evidence.mjs --raw <raw-dir> --workspace <worktree> --check\`, then build with \`node scripts/tide-map-evidence.mjs --raw <raw-dir> --workspace <worktree> [--evidence-root $FACET_EVIDENCE_DIR]\` (canonical mapping auto-discovered; \`--replace\` only on explicit intent). The mapper pins commit/ciRunId/environment.ci from the raw receipt and writes \`import-receipt.json\`, \`mapping-spec.json\` and \`mapping-resolution.json\`; never hand-edit those snapshots after mapping (provenance/gate/board reject tampering). \`--list-mappings --workspace <worktree>\` lists canonical mappings and their validity; the Tide board maps tab \`#/tide?view=mappings\` shows lifecycle/rules/errors, and \`#/tide?view=evidence\` shows customer evidence. DRAFT, blocked verdict, or a mapping with unresolved/unmapped raw files MUST NOT be treated as pass. Legacy explicit \`--map <verify-evidence-bundle-spec/1>\` and prebuilt \`verify-evidence-bundle-${change}\` via \`tide-import-evidence.mjs\` remain accepted for old flows, but new CI evidence MUST use the managed mapping path. Never fabricate ciRunId or label CI mock/mixed evidence as real.`,
  ];
}

function provenanceFail(errors) {
  const list = Array.isArray(errors) && errors.length > 0 ? errors : ["evidence provenance check failed"];
  return { ok: false, kind: null, errors: list };
}

/**
 * Verify that an imported/mapped CI evidence bundle still matches the import
 * receipt stored next to it. Local manually-authored bundles (environment.kind
 * != "ci" and no ciRunId) without a receipt stay valid; any bundle claiming CI
 * provenance must carry an import-receipt.json that pins the exact bundle bytes
 * and source metadata, and mapped-from-raw bundles also carry snapshots of the
 * raw import receipt + Tide mapping spec whose hashes are checked here.
 */
export function verifyEvidenceProvenance({ bundle, bundleAbs = null, bundleDir = null } = {}) {
  if (!isObject(bundle)) return provenanceFail(["bundle must be an object"]);
  const dir = bundleDir ? path.resolve(bundleDir) : bundleAbs ? path.dirname(path.resolve(bundleAbs)) : null;
  if (!dir) return provenanceFail(["bundle directory missing — cannot verify evidence provenance"]);
  const bundleFile = bundleAbs ? path.resolve(bundleAbs) : path.join(dir, "bundle.json");
  const receiptPath = path.join(dir, VERIFY_EVIDENCE_IMPORT_RECEIPT_FILE);
  const claimsCi = bundle.environment?.kind === "ci" || nonEmpty(bundle.ciRunId);
  if (!existsSync(receiptPath)) {
    if (claimsCi) return provenanceFail([`CI evidence bundle is missing ${VERIFY_EVIDENCE_IMPORT_RECEIPT_FILE}`]);
    return { ok: true, kind: "none", errors: [] };
  }
  if (!statSync(receiptPath).isFile()) return provenanceFail([`${VERIFY_EVIDENCE_IMPORT_RECEIPT_FILE} is not a file`]);
  let receipt;
  try {
    receipt = JSON.parse(readFileSync(receiptPath, "utf8"));
  } catch (err) {
    return provenanceFail([`unreadable ${VERIFY_EVIDENCE_IMPORT_RECEIPT_FILE}: ${err?.message ?? err}`]);
  }
  if (!isObject(receipt)) return provenanceFail([`${VERIFY_EVIDENCE_IMPORT_RECEIPT_FILE} must be an object`]);
  let bundleBytes;
  try {
    bundleBytes = readFileSync(bundleFile);
  } catch (err) {
    return provenanceFail([`unreadable bundle.json for provenance: ${err?.message ?? err}`]);
  }
  const actualSha = sha256Hex(bundleBytes);
  const receiptBundle = isObject(receipt.bundle) ? receipt.bundle : {};
  const errors = [];
  const isMapped = receipt.schema === VERIFY_EVIDENCE_MAP_RECEIPT_SCHEMA;
  const isLegacy = receipt.schema === VERIFY_EVIDENCE_LEGACY_IMPORT_RECEIPT_SCHEMA;
  if (isMapped || isLegacy) {
    if (!SHA256_RE.test(String(receiptBundle.sha256 ?? ""))) {
      errors.push("receipt.bundle.sha256 missing; cannot prove bundle.json was not modified after import/mapping");
    } else if (String(receiptBundle.sha256).toLowerCase() !== actualSha) {
      errors.push(
        `bundle.json sha256 mismatch: receipt=${String(receiptBundle.sha256).slice(0, 12)}… actual=${actualSha.slice(0, 12)}…`,
      );
    }
    const expectSame = (field, actual, expected) => {
      if (String(actual ?? "") !== String(expected ?? "")) {
        errors.push(`receipt.bundle.${field} mismatch: receipt=${JSON.stringify(expected ?? null)} bundle=${JSON.stringify(actual ?? null)}`);
      }
    };
    expectSame("bundleId", bundle.bundleId, receiptBundle.bundleId);
    expectSame("changeId", bundle.changeId, receiptBundle.changeId);
    expectSame("title", bundle.title, receiptBundle.title);
    expectSame("commit", String(bundle.commit ?? "").toLowerCase(), String(receiptBundle.commit ?? "").toLowerCase());
    expectSame("ciRunId", bundle.ciRunId, receiptBundle.ciRunId);
    expectSame("verdict", bundle.verdict, receiptBundle.verdict);
    if (bundle.environment?.kind !== "ci") errors.push("CI import receipt requires bundle.environment.kind=ci");
    const source = isObject(receipt.source) ? receipt.source : {};
    const runId = String(source.runId ?? "");
    if (!runId) errors.push("receipt.source.runId missing");
    if (String(bundle.ciRunId ?? "") !== runId) errors.push(`bundle.ciRunId mismatch with receipt.source.runId (${runId})`);
    const envCi = isObject(bundle.environment?.ci) ? bundle.environment.ci : {};
    if (String(envCi.runId ?? "") !== runId) errors.push("bundle.environment.ci.runId mismatch with receipt.source.runId");
    if (nonEmpty(source.repository) && nonEmpty(envCi.repository) && String(envCi.repository) !== String(source.repository)) {
      errors.push("bundle.environment.ci.repository mismatch with receipt.source.repository");
    }
    if (nonEmpty(envCi.provider) && String(envCi.provider) !== "github") errors.push("bundle.environment.ci.provider must be github");
    if (isMapped) {
      if (receipt.kind !== "verify-evidence-mapped-from-raw") {
        errors.push(`receipt.kind must be verify-evidence-mapped-from-raw (got ${JSON.stringify(receipt.kind ?? null)})`);
      }
      const sourceRaw = isObject(source.raw) ? source.raw : {};
      const sourceMap = isObject(receipt.map) ? receipt.map : {};
      const rawSnapRel = nonEmpty(sourceRaw.snapshot) ? sourceRaw.snapshot : VERIFY_EVIDENCE_RAW_RECEIPT_SNAPSHOT;
      if (!isSafeBundlePath(rawSnapRel)) {
        errors.push(`receipt.source.raw.snapshot is unsafe: ${rawSnapRel}`);
      } else {
        const rawSnapAbs = resolveInsideRoot(dir, rawSnapRel);
        if (!rawSnapAbs || !existsSync(rawSnapAbs) || !statSync(rawSnapAbs).isFile()) {
          errors.push(`raw import receipt snapshot missing: ${rawSnapRel}`);
        } else {
          const rawBuf = readFileSync(rawSnapAbs);
          if (!SHA256_RE.test(String(sourceRaw.receiptSha256 ?? "")) || sha256Hex(rawBuf) !== String(sourceRaw.receiptSha256).toLowerCase()) {
            errors.push("raw import receipt snapshot sha256 mismatch");
          }
          let rawReceipt = null;
          try {
            rawReceipt = JSON.parse(rawBuf.toString("utf8"));
          } catch {
            errors.push("raw import receipt snapshot is not valid JSON");
          }
          if (isObject(rawReceipt)) {
            if (rawReceipt.schema !== VERIFY_EVIDENCE_RAW_IMPORT_RECEIPT_SCHEMA) {
              errors.push(`raw import receipt snapshot schema must be ${VERIFY_EVIDENCE_RAW_IMPORT_RECEIPT_SCHEMA}`);
            }
            if (String(rawReceipt.changeId ?? "") !== String(bundle.changeId ?? "")) errors.push("raw import receipt changeId mismatch");
            if (String(rawReceipt.commit ?? "").toLowerCase() !== String(bundle.commit ?? "").toLowerCase()) {
              errors.push("raw import receipt commit mismatch");
            }
            const rawSource = isObject(rawReceipt.source) ? rawReceipt.source : {};
            if (String(rawSource.runId ?? "") !== String(bundle.ciRunId ?? "")) errors.push("raw import receipt runId mismatch");
            const inventory = new Map(
              (Array.isArray(rawReceipt.files) ? rawReceipt.files : []).map((f) => [String(f?.path ?? ""), f]),
            );
            const mapped = Array.isArray(receipt.mappedArtifacts) ? receipt.mappedArtifacts : [];
            if (mapped.length === 0) errors.push("receipt.mappedArtifacts missing");
            const mappedByKey = new Map(mapped.map((m) => [`${m?.scenarioId}/${m?.artifactId}`, m]));
            let seenArtifacts = 0;
            for (const scenario of Array.isArray(bundle.scenarios) ? bundle.scenarios : []) {
              for (const artifact of Array.isArray(scenario?.artifacts) ? scenario.artifacts : []) {
                seenArtifacts += 1;
                const key = `${scenario.id}/${artifact.id}`;
                const m = mappedByKey.get(key);
                if (!isObject(m)) {
                  errors.push(`mappedArtifacts missing ${key}`);
                  continue;
                }
                if (m.bundlePath !== artifact.path) errors.push(`mappedArtifacts ${key} bundlePath mismatch`);
                if (String(m.sha256 ?? "").toLowerCase() !== String(artifact.sha256 ?? "").toLowerCase()) {
                  errors.push(`mappedArtifacts ${key} sha256 mismatch`);
                }
                if (Number(m.bytes) !== Number(artifact.bytes)) errors.push(`mappedArtifacts ${key} bytes mismatch`);
                const rawPath = String(m.rawPath ?? "");
                if (!isSafeBundlePath(rawPath)) {
                  errors.push(`mappedArtifacts ${key} rawPath unsafe: ${rawPath}`);
                  continue;
                }
                const f = inventory.get(rawPath);
                if (!f) {
                  errors.push(`mappedArtifacts ${key} rawPath not in raw receipt inventory: ${rawPath}`);
                  continue;
                }
                if (String(f.sha256 ?? "").toLowerCase() !== String(artifact.sha256 ?? "").toLowerCase()) {
                  errors.push(`raw inventory sha256 mismatch for ${rawPath}`);
                }
                if (Number(f.bytes) !== Number(artifact.bytes)) errors.push(`raw inventory bytes mismatch for ${rawPath}`);
              }
            }
            if (mapped.length !== seenArtifacts) errors.push("receipt.mappedArtifacts count differs from bundle artifacts");
          }
        }
      }
      const mapSnapRel = nonEmpty(sourceMap.snapshot) ? sourceMap.snapshot : VERIFY_EVIDENCE_MAP_SPEC_SNAPSHOT;
      if (!isSafeBundlePath(mapSnapRel)) {
        errors.push(`receipt.map.snapshot is unsafe: ${mapSnapRel}`);
      } else {
        const mapSnapAbs = resolveInsideRoot(dir, mapSnapRel);
        if (!mapSnapAbs || !existsSync(mapSnapAbs) || !statSync(mapSnapAbs).isFile()) {
          errors.push(`mapping spec snapshot missing: ${mapSnapRel}`);
        } else {
          const mapBuf = readFileSync(mapSnapAbs);
          if (!SHA256_RE.test(String(sourceMap.sha256 ?? "")) || sha256Hex(mapBuf) !== String(sourceMap.sha256).toLowerCase()) {
            errors.push("mapping spec snapshot sha256 mismatch");
          }
          let mapSpec = null;
          try {
            mapSpec = JSON.parse(mapBuf.toString("utf8"));
          } catch {
            errors.push("mapping spec snapshot is not valid JSON");
          }
          if (isObject(mapSpec)) {
            if (nonEmpty(sourceMap.schema) && sourceMap.schema !== mapSpec.schema) {
              errors.push(`receipt.map.schema mismatch: receipt=${sourceMap.schema} snapshot=${mapSpec.schema}`);
            }
            if (mapSpec.schema !== VERIFY_EVIDENCE_SPEC_SCHEMA && mapSpec.schema !== VERIFY_EVIDENCE_MAPPING_SCHEMA) {
              errors.push(
                `mapping spec snapshot schema must be ${VERIFY_EVIDENCE_SPEC_SCHEMA} or ${VERIFY_EVIDENCE_MAPPING_SCHEMA}`,
              );
            }
            if (String(mapSpec.changeId ?? "") !== String(bundle.changeId ?? "")) errors.push("mapping spec snapshot changeId mismatch");
            if (mapSpec.schema === VERIFY_EVIDENCE_MAPPING_SCHEMA) {
              const resRel = nonEmpty(sourceMap.resolutionSnapshot)
                ? sourceMap.resolutionSnapshot
                : VERIFY_EVIDENCE_MAPPING_RESOLUTION_SNAPSHOT;
              if (!isSafeBundlePath(resRel)) {
                errors.push(`receipt.map.resolutionSnapshot is unsafe: ${resRel}`);
              } else {
                const resAbs = resolveInsideRoot(dir, resRel);
                if (!resAbs || !existsSync(resAbs) || !statSync(resAbs).isFile()) {
                  errors.push(`mapping resolution snapshot missing: ${resRel}`);
                } else {
                  const resBuf = readFileSync(resAbs);
                  if (
                    !SHA256_RE.test(String(sourceMap.resolutionSha256 ?? "")) ||
                    sha256Hex(resBuf) !== String(sourceMap.resolutionSha256).toLowerCase()
                  ) {
                    errors.push("mapping resolution snapshot sha256 mismatch");
                  }
                  let resDoc = null;
                  try {
                    resDoc = JSON.parse(resBuf.toString("utf8"));
                  } catch {
                    errors.push("mapping resolution snapshot is not valid JSON");
                  }
                  if (isObject(resDoc)) {
                    if (resDoc.schema !== VERIFY_EVIDENCE_MAPPING_RESOLUTION_SCHEMA) {
                      errors.push(`mapping resolution snapshot schema must be ${VERIFY_EVIDENCE_MAPPING_RESOLUTION_SCHEMA}`);
                    }
                    if (String(resDoc.changeId ?? "") !== String(bundle.changeId ?? "")) {
                      errors.push("mapping resolution snapshot changeId mismatch");
                    }
                    const resArtifacts = new Map();
                    for (const sc of Array.isArray(resDoc.scenarios) ? resDoc.scenarios : []) {
                      for (const a of Array.isArray(sc?.artifacts) ? sc.artifacts : []) {
                        resArtifacts.set(`${sc?.id}/${a?.id}`, a);
                      }
                    }
                    const mapped = Array.isArray(receipt.mappedArtifacts) ? receipt.mappedArtifacts : [];
                    for (const m of mapped) {
                      const key = `${m?.scenarioId}/${m?.artifactId}`;
                      const r = resArtifacts.get(key);
                      if (!isObject(r)) {
                        errors.push(`mapping resolution missing ${key}`);
                        continue;
                      }
                      if (String(r.rawPath ?? "") !== String(m?.rawPath ?? "")) {
                        errors.push(`mapping resolution rawPath mismatch for ${key}`);
                      }
                      if (String(r.file ?? "") !== String(m?.bundlePath ?? "")) {
                        errors.push(`mapping resolution bundlePath mismatch for ${key}`);
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    } else {
      // Legacy CI bundle import receipt (tide-evidence-import-receipt/1).
      const tested = Array.isArray(source.testedCommits) ? source.testedCommits : [];
      const commit = String(bundle.commit ?? "").toLowerCase();
      const commitOk = tested.length === 0 || tested.some((c) => {
        const x = String(c ?? "").toLowerCase();
        return Boolean(x) && (commit === x || x.startsWith(commit) || commit.startsWith(x));
      });
      if (!commitOk) errors.push("bundle.commit not in receipt.source.testedCommits");
    }
  } else {
    errors.push(`unrecognized ${VERIFY_EVIDENCE_IMPORT_RECEIPT_FILE} schema: ${JSON.stringify(receipt.schema ?? null)}`);
  }
  if (errors.length > 0) return provenanceFail(errors);
  return { ok: true, kind: isMapped ? "mapped-from-raw" : "legacy-ci-import", errors: [] };
}

function gateFail(detail, errors = []) {
  return { ok: false, status: "fail", detail, errors: errors.length ? errors : [detail] };
}

/**
 * Evaluate the verify evidence bundle for a gate run. Pure read of the judged
 * worktree; never mutates the bundle or the ledger.
 *
 * @param {object} p
 * @param {string} p.workspace  judged worktree root (lane worktree, not the script repo)
 * @param {string} p.changeId   change the card belongs to
 * @param {string|null} [p.headSha]  current HEAD of the judged worktree; when set,
 *                                   the bundle must pin this commit
 * @param {string[]} [p.acceptableCommits]  additional commits that represent the
 *                                   same judged code state (tide's notes-only
 *                                   delivery commit sits on top of the commit
 *                                   the verifier pinned; the pinned sha is
 *                                   matched as a prefix of any candidate)
 * @param {string[]} [p.changedFiles]  changed files of the change (UI detection)
 * @param {string|null} [p.bundlePath] explicit override (relative to workspace or absolute)
 * @returns {{ok: boolean, status: "pass"|"fail"|"unknown", detail: string, errors: string[], bundleRel?: string, bundle?: object|null, customerVisible?: boolean}}
 */
export function evaluateVerifyEvidenceGate({
  workspace = null,
  changeId = null,
  headSha = null,
  acceptableCommits = [],
  changedFiles = [],
  bundlePath = null,
} = {}) {
  if (!nonEmpty(workspace)) return gateFail("workspace missing — cannot locate verify evidence bundle");
  if (!nonEmpty(changeId)) return gateFail("changeId missing — verify card is not bound to a change");
  const wsAbs = path.resolve(workspace);
  let rel;
  let abs;
  if (nonEmpty(bundlePath)) {
    if (path.isAbsolute(bundlePath)) {
      abs = path.resolve(bundlePath);
      rel = path.relative(wsAbs, abs).split(path.sep).join("/") || ".";
    } else {
      if (!isSafeBundlePath(bundlePath)) return gateFail(`bundle_path_unsafe: ${bundlePath}`);
      rel = bundlePath;
      abs = resolveInsideRoot(wsAbs, rel);
      if (!abs) return gateFail(`bundle_path_escapes_workspace: ${bundlePath}`);
    }
  } else {
    rel = verifyEvidenceBundleRelPath(changeId);
    abs = resolveInsideRoot(wsAbs, rel);
    if (!abs) return gateFail(`bundle_path_escapes_workspace: ${rel}`);
  }
  if (!existsSync(abs)) {
    return gateFail(
      `missing ${rel} — verifier must build verify-evidence-bundle (node scripts/verify-evidence-bundle.mjs build --spec <dir>/spec.json --out <dir>)`,
    );
  }
  let bundle;
  try {
    if (!statSync(abs).isFile()) return gateFail(`${rel} is not a file`);
    bundle = JSON.parse(readFileSync(abs, "utf8"));
  } catch (err) {
    return gateFail(`unreadable ${rel}: ${err?.message ?? err}`);
  }
  const structure = validateVerifyEvidenceBundle(bundle);
  if (!structure.ok) {
    return gateFail(`invalid bundle: ${structure.errors.slice(0, 4).join("; ")}`, structure.errors);
  }
  if (bundle.changeId !== changeId) {
    return gateFail(`bundle changeId mismatch: bundle=${bundle.changeId} card=${changeId}`, [`bundle changeId mismatch`]);
  }
  if (bundle.verdict !== "pass") {
    return gateFail(`bundle verdict is ${bundle.verdict} (gate can only pass on bundle verdict=pass)`, [`bundle verdict ${bundle.verdict}`]);
  }
  const commitCandidates = [...new Set([
    ...(headSha ? [headSha] : []),
    ...(Array.isArray(acceptableCommits) ? acceptableCommits : []),
  ].map((s) => String(s ?? "").trim().toLowerCase()).filter(Boolean))];
  if (commitCandidates.length > 0) {
    const pinned = String(bundle.commit).toLowerCase();
    if (!commitCandidates.some((candidate) => candidate.startsWith(pinned))) {
      return gateFail(
        `bundle commit mismatch: bundle=${bundle.commit} judged HEAD=${String(commitCandidates[0]).slice(0, 12)}`,
        ["bundle commit does not pin the judged HEAD"],
      );
    }
  }
  const integrity = verifyBundleIntegrity({ bundle, rootDir: path.dirname(abs) });
  if (!integrity.ok) {
    return gateFail(`bundle integrity failed: ${integrity.errors.slice(0, 4).join("; ")}`, integrity.errors);
  }
  const provenance = verifyEvidenceProvenance({ bundle, bundleAbs: abs });
  if (!provenance.ok) {
    return gateFail(`evidence provenance failed: ${provenance.errors.slice(0, 4).join("; ")}`, provenance.errors);
  }
  let customerVisible = false;
  if (bundle.customerView?.visible === true) {
    const view = buildCustomerView(bundle);
    const safe = validateCustomerView(view);
    if (!safe.ok) {
      return gateFail(`customer view unsafe: ${safe.errors.slice(0, 4).join("; ")}`, safe.errors);
    }
    customerVisible = true;
  }
  const uiFiles = (Array.isArray(changedFiles) ? changedFiles : []).filter((f) => typeof f === "string" && touchesUiFace([f]));
  if (uiFiles.length > 0 && !customerVisible) {
    return gateFail(
      `UI change (${uiFiles.slice(0, 3).join(", ")}${uiFiles.length > 3 ? " …" : ""}) requires customerView.visible=true with at least one visibility="customer" screenshot/video`,
      ["UI change missing customer-visible evidence scenario"],
    );
  }
  if (uiFiles.length > 0) {
    const view = buildCustomerView(bundle);
    const visual = (view?.scenarios ?? []).some((s) =>
      (s.artifacts ?? []).some((a) => a.kind === "screenshot" || a.kind === "video"));
    if (!visual) {
      return gateFail(
        "UI change requires at least one customer-visible screenshot or video artifact in customerView",
        ["UI change missing customer-visible screenshot/video"],
      );
    }
  }
  const scenarioCount = bundle.scenarios.length;
  const artifactCount = bundle.scenarios.reduce((n, s) => n + (Array.isArray(s.artifacts) ? s.artifacts.length : 0), 0);
  // Only PASSING scenarios that explicitly name their acceptance coverage
  // become story evidence. A green bundle with unrelated scenario names must
  // not accidentally satisfy a blueprint scenario.
  const storyEvidence = [];
  const seenEvidence = new Set();
  for (const scenario of bundle.scenarios) {
    if (scenario?.result !== "pass" || scenario?.acceptance === undefined) continue;
    const parsed = parseAcceptanceRefs(scenario.acceptance, { storyId: bundle.storyId ?? null });
    if (!parsed.ok) continue;
    for (const ref of parsed.refs) {
      const key = `${ref.storyId}\u0000${ref.scenarioId}`;
      if (seenEvidence.has(key)) continue;
      seenEvidence.add(key);
      storyEvidence.push({
        storyId: ref.storyId,
        scenarioId: ref.scenarioId,
        bundleScenarioId: scenario.id ?? null,
        path: rel,
        at: bundle.executedAt ?? null,
      });
    }
  }
  return {
    ok: true,
    status: "pass",
    detail: `bundle=${rel} verdict=pass scenarios=${scenarioCount} artifacts=${artifactCount} customerView=${customerVisible ? "visible" : "internal"} provenance=${provenance.kind}`,
    errors: [],
    bundleRel: rel,
    bundle,
    customerVisible,
    provenance: provenance.kind,
    storyEvidence,
  };
}

/**
 * Fold a bundle evaluation into a gate result WITHOUT changing the four
 * required check ids (server/tide-task-fields.TIDE_GATE_CHECKS). A failed
 * bundle is appended as an extra `verify-evidence-bundle` check and turns the
 * verdict into `block` (never `unknown`, never silently pass).
 */
export function applyVerifyEvidenceGateCheck(gate, evaluation) {
  const base = gate && typeof gate === "object" ? gate : { ok: false, verdict: "unknown", checks: [], missing: [] };
  const check = {
    id: VERIFY_EVIDENCE_GATE_CHECK_ID,
    status: evaluation?.ok ? "pass" : "fail",
    reason: evaluation?.detail ?? null,
    evidence: evaluation?.ok
      ? {
          bundleRel: evaluation.bundleRel ?? null,
          customerVisible: evaluation.customerVisible === true,
          provenance: evaluation.provenance ?? null,
          executedAt: evaluation.bundle?.executedAt ?? null,
          storyEvidence: Array.isArray(evaluation.storyEvidence) ? evaluation.storyEvidence : [],
        }
      : { errors: Array.isArray(evaluation?.errors) ? evaluation.errors.slice(0, 8) : [] },
  };
  const checks = [...(Array.isArray(base.checks) ? base.checks : []).filter((c) => c?.id !== VERIFY_EVIDENCE_GATE_CHECK_ID), check];
  if (evaluation?.ok) return { ...base, checks };
  const missing = [...new Set([...(Array.isArray(base.missing) ? base.missing : []), VERIFY_EVIDENCE_GATE_CHECK_ID])];
  return { ...base, ok: false, verdict: "block", checks, missing };
}
