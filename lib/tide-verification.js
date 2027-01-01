// ── Tide verification evidence loop ─────────────────────────────────────────
//
// The persistent bridge between repository tests and product-blueprint stories:
//
//   verification/verification.yaml (hand-owned)
//       binding: blueprint + story + acceptance scenario -> test selectors
//       + evidenceMode/note + visual requirement
//   CI run
//       node tests -> normalized node-results.json (+ TAP logs)
//       mapped Playwright specs -> Playwright JSON + screenshots/videos
//   sync (CI or Tide-side ingest)
//       verifies every binding against real test results, copies artifacts with
//       sha256/bytes, writes an immutable iteration record + iteration index,
//       emits a customer evidence bundle (verify-evidence-bundle/1) with a CI
//       provenance receipt, and updates the blueprint sidecar evidence only for
//       bindings that passed in THIS iteration.
//
// Fail-closed rules:
//   - unknown blueprint/story/scenario or missing test file => manifest invalid
//   - missing test result / missing visual screenshot or video => not pass
//   - a failed/missing binding removes old tide-verification sidecar evidence
//     for that story/scenario (no stale green)
//   - every copied artifact is pinned by sha256 + bytes and re-checked by the
//     `verify` command; customer-visible bundles must pass the existing
//     verify-evidence-bundle provenance + customer-view safety gates.

import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { load as loadYaml } from "js-yaml";
import { scenarioHash, storyScenarioId } from "./blueprint-rules.js";
import { loadVerificationManifestDocument } from "./tide-verification-manifest.js";
import {
  buildBundleFromSpec,
  buildCustomerView,
  sha256Hex,
  validateCustomerView,
  validateVerifyEvidenceBundle,
  verifyBundleIntegrity,
  verifyEvidenceProvenance,
  VERIFY_EVIDENCE_BUNDLE_SCHEMA,
  VERIFY_EVIDENCE_LEGACY_IMPORT_RECEIPT_SCHEMA,
  VERIFY_EVIDENCE_SPEC_SCHEMA,
} from "./verify-evidence-bundle.js";

export const TIDE_VERIFICATION_MANIFEST_SCHEMA = "tide-verification-manifest/1";
export const TIDE_VERIFICATION_ITERATION_SCHEMA = "tide-verification-iteration/1";
export const TIDE_VERIFICATION_INDEX_SCHEMA = "tide-verification-index/1";
export const TIDE_VERIFICATION_NODE_RESULTS_SCHEMA = "tide-verification-node-results/1";
export const TIDE_VERIFICATION_RESULTS_SCHEMA = "tide-verification-results/1";
export const TIDE_VERIFICATION_DEFAULT_MANIFEST = "verification/verification.yaml";
export const TIDE_NODE_TEST_DEFAULT_TIMEOUT_MS = 600000;
export const TIDE_VERIFICATION_SIDECAR_SOURCE = "tide-verification";

const isObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const nonEmpty = (v) => typeof v === "string" && v.trim().length > 0;
const isSafeRelPath = (rel) => {
  if (!nonEmpty(rel) || rel.startsWith("/") || rel.startsWith("\\") || rel.includes("\\") || /^[A-Za-z]:/.test(rel)) return false;
  const parts = rel.split("/");
  return parts.every((p) => p && p !== "." && p !== "..");
};
const toPosix = (p) => String(p).split(path.sep).join("/");
const normalizeRel = (p) => {
  let s = toPosix(String(p ?? "")).trim();
  while (s.startsWith("./")) s = s.slice(2);
  return s;
};
const slug = (s) => String(s).replace(/[^A-Za-z0-9._-]+/g, "-").replace(/-+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "artifact";
const unique = (list) => [...new Set(list)];

function resolveInside(root, rel) {
  if (!isSafeRelPath(rel)) return null;
  const rootAbs = path.resolve(root);
  const abs = path.resolve(rootAbs, rel);
  if (abs !== rootAbs && !abs.startsWith(rootAbs + path.sep)) return null;
  return abs;
}

function normalizeBlueprintRel(value) {
  const raw = nonEmpty(value) ? value.trim() : "tide";
  if (raw.endsWith(".yaml") || raw.endsWith(".yml")) return normalizeRel(raw);
  return `product-blueprints/${raw}.yaml`;
}

function parseBlueprintFile(workspace, blueprintRel) {
  const abs = resolveInside(workspace, blueprintRel);
  if (!abs) return { ok: false, error: `blueprint path unsafe: ${blueprintRel}` };
  if (!existsSync(abs)) return { ok: false, error: `blueprint missing: ${blueprintRel}` };
  let doc;
  try {
    doc = loadYaml(readFileSync(abs, "utf8"));
  } catch (err) {
    return { ok: false, error: `blueprint unreadable: ${blueprintRel}: ${err?.message ?? err}` };
  }
  if (!isObject(doc) || !Array.isArray(doc.user_stories)) {
    return { ok: false, error: `blueprint has no user_stories[]: ${blueprintRel}` };
  }
  return { ok: true, doc, abs };
}

function findStoryScenario(doc, storyId, scenarioId) {
  const story = (doc?.user_stories ?? []).find((s) => s && s.id === storyId) ?? null;
  if (!story) return { ok: false, error: `unknown story ${storyId}` };
  const acceptance = Array.isArray(story.acceptance) ? story.acceptance : [];
  let found = null;
  for (let i = 0; i < acceptance.length; i += 1) {
    if (storyScenarioId(acceptance[i], i) === scenarioId) {
      found = acceptance[i];
      break;
    }
  }
  if (!found) return { ok: false, error: `unknown scenario ${storyId}.${scenarioId}` };
  return { ok: true, story, scenario: found, criteriaHash: scenarioHash(found) };
}

/**
 * Validate verification/verification.yaml against the actual blueprint and
 * test files. Pure read; returns structured errors instead of throwing.
 */
export function validateManifest({ workspace = process.cwd(), manifestPath = TIDE_VERIFICATION_DEFAULT_MANIFEST } = {}) {
  const ws = path.resolve(workspace);
  const loaded = loadVerificationManifestDocument({ workspace: ws, manifestPath });
  const manifestAbs = loaded.manifestAbs;
  const manifestRel = loaded.manifestRel;
  const errors = [];
  if (!loaded.ok) {
    return { ok: false, errors: loaded.errors, workspace: ws, manifestAbs, manifestRel };
  }
  const raw = loaded.raw;
  if (raw.schema !== TIDE_VERIFICATION_MANIFEST_SCHEMA) {
    errors.push(`schema: must be ${TIDE_VERIFICATION_MANIFEST_SCHEMA}`);
  }
  const bindingRows = Array.isArray(raw.bindings) ? raw.bindings : [];
  if (bindingRows.length === 0) errors.push("bindings: at least one binding required");
  const seenIds = new Set();
  const seenScenarioKeys = new Set();
  const blueprintCache = new Map();
  const bindings = [];

  for (let i = 0; i < bindingRows.length; i += 1) {
    const b = bindingRows[i];
    const where = `bindings[${i}]`;
    if (!isObject(b)) {
      errors.push(`${where}: must be an object`);
      continue;
    }
    const id = nonEmpty(b.id) ? b.id.trim() : "";
    if (!id) errors.push(`${where}.id: required non-empty string`);
    else if (!/^[a-z0-9][a-z0-9-]{1,79}$/.test(id)) errors.push(`${where}.id: must be kebab-case (${id})`);
    else if (seenIds.has(id)) errors.push(`${where}.id: duplicate ${id}`);
    else seenIds.add(id);

    const storyId = nonEmpty(b.story) ? b.story.trim() : "";
    const scenarioId = nonEmpty(b.scenario) ? b.scenario.trim() : "";
    if (!storyId) errors.push(`${where}.story: required`);
    if (!scenarioId) errors.push(`${where}.scenario: required`);
    const blueprintRel = normalizeBlueprintRel(b.blueprint);
    if (!isSafeRelPath(blueprintRel)) errors.push(`${where}.blueprint: unsafe relative path ${blueprintRel}`);

    const evidenceMode = nonEmpty(b.evidenceMode) ? b.evidenceMode.trim() : "mock";
    if (!["real", "mock", "mixed"].includes(evidenceMode)) errors.push(`${where}.evidenceMode: real|mock|mixed required`);
    const note = nonEmpty(b.note) ? b.note.trim() : "";
    if ((evidenceMode === "mock" || evidenceMode === "mixed") && !note) {
      errors.push(`${where}.note: required when evidenceMode is ${evidenceMode}`);
    }
    const visual = b.visual === true;
    if (b.visual !== undefined && typeof b.visual !== "boolean") errors.push(`${where}.visual: must be boolean`);
    const customerVisible = b.customerVisible !== false;
    if (b.customerVisible !== undefined && typeof b.customerVisible !== "boolean") errors.push(`${where}.customerVisible: must be boolean`);

    const testRows = Array.isArray(b.tests) ? b.tests : [];
    if (testRows.length === 0) errors.push(`${where}.tests: at least one test selector required`);
    const tests = [];
    for (let j = 0; j < testRows.length; j += 1) {
      const t = testRows[j];
      const tw = `${where}.tests[${j}]`;
      if (!isObject(t)) {
        errors.push(`${tw}: must be an object`);
        continue;
      }
      const kind = nonEmpty(t.kind) ? t.kind.trim() : "";
      if (!["node", "playwright"].includes(kind)) errors.push(`${tw}.kind: node|playwright required`);
      const file = normalizeRel(t.file);
      if (!isSafeRelPath(file)) errors.push(`${tw}.file: must be a safe workspace-relative path`);
      else if (!existsSync(path.resolve(ws, file))) errors.push(`${tw}.file: test file missing: ${file}`);
      const title = nonEmpty(t.title) ? t.title.trim() : undefined;
      const titleIncludes = nonEmpty(t.titleIncludes) ? t.titleIncludes.trim() : undefined;
      if (t.title !== undefined && title === undefined) errors.push(`${tw}.title: must be non-empty string`);
      if (t.titleIncludes !== undefined && titleIncludes === undefined) errors.push(`${tw}.titleIncludes: must be non-empty string`);
      if (title && titleIncludes) errors.push(`${tw}: use title OR titleIncludes, not both`);
      if (kind === "playwright" && !title && !titleIncludes) {
        errors.push(`${tw}: playwright selector needs title or titleIncludes`);
      }
      tests.push({ kind, file, ...(title ? { title } : {}), ...(titleIncludes ? { titleIncludes } : {}) });
    }

    let scenarioInfo = null;
    if (storyId && scenarioId && isSafeRelPath(blueprintRel)) {
      let parsed = blueprintCache.get(blueprintRel);
      if (!parsed) {
        parsed = parseBlueprintFile(ws, blueprintRel);
        blueprintCache.set(blueprintRel, parsed);
      }
      if (!parsed.ok) errors.push(`${where}.blueprint: ${parsed.error}`);
      else {
        const found = findStoryScenario(parsed.doc, storyId, scenarioId);
        if (!found.ok) errors.push(`${where}: ${found.error}`);
        else scenarioInfo = found;
      }
    }
    if (storyId && scenarioId) {
      const key = `${blueprintRel}\u0000${storyId}\u0000${scenarioId}`;
      if (seenScenarioKeys.has(key)) errors.push(`${where}: duplicate blueprint scenario binding ${storyId}.${scenarioId}`);
      seenScenarioKeys.add(key);
    }
    bindings.push({
      id,
      blueprint: blueprintRel,
      storyId,
      scenarioId,
      title: nonEmpty(b.title) ? b.title.trim() : scenarioInfo?.story?.title ?? id,
      customerTitle: nonEmpty(b.customerTitle) ? b.customerTitle.trim() : undefined,
      evidenceMode,
      note,
      visual,
      customerVisible,
      tests,
      ...(scenarioInfo ? {
        criteriaHash: scenarioInfo.criteriaHash,
        story: scenarioInfo.story,
        scenario: scenarioInfo.scenario,
      } : {}),
    });
  }
  if (errors.length > 0) return { ok: false, errors, bindings, workspace: ws, manifestAbs, manifestRel, raw };
  return {
    ok: true,
    errors: [],
    bindings,
    workspace: ws,
    manifestAbs,
    manifestRel,
    manifestSha256: loaded.manifestSha256,
    raw,
    fragments: loaded.fragments,
  };
}

/** Unique browser spec files declared by Playwright selectors. */
export function browserSpecFiles(validated) {
  const files = [];
  for (const b of validated?.bindings ?? []) {
    for (const t of b.tests) {
      if (t.kind === "playwright") files.push(t.file);
    }
  }
  return unique(files);
}

function inferAttachmentKind({ name = "", contentType = "", ext = "", kind: explicit } = {}) {
  if (explicit && ["screenshot", "video", "trace", "log", "doc", "other"].includes(explicit)) return explicit;
  const text = `${name} ${contentType} ${ext}`.toLowerCase();
  if (text.includes("video") || /\.(webm|mp4|mov|m4v)$/.test(ext)) return "video";
  if (text.includes("screenshot") || text.includes("image/") || /\.(png|jpe?g|webp|gif)$/.test(ext)) return "screenshot";
  if (text.includes("trace") || /\.(zip)$/.test(ext)) return "trace";
  if (text.includes("log") || text.includes("text/plain") || /\.(log|txt)$/.test(ext)) return "log";
  if (text.includes("json")) return "doc";
  return "other";
}

function normalizeAttachmentPath(rawPath, rootDir) {
  if (!nonEmpty(rawPath)) return null;
  if (!path.isAbsolute(rawPath)) return normalizeRel(rawPath);
  const abs = path.resolve(rawPath);
  const root = path.resolve(rootDir);
  if (abs === root || abs.startsWith(root + path.sep)) return normalizeRel(path.relative(root, abs));
  return abs;
}

function mapPlaywrightSpecFile(rawFile, report) {
  const raw = normalizeRel(rawFile);
  if (!raw) return raw;
  const rootDir = report?.config?.rootDir;
  if (!nonEmpty(rootDir)) return raw;
  const configFile = report?.config?.configFile;
  if (nonEmpty(configFile)) {
    const baseRel = normalizeRel(path.relative(path.dirname(configFile), rootDir));
    if (baseRel && !baseRel.startsWith("..") && !path.isAbsolute(baseRel)) {
      return normalizeRel(path.join(baseRel, raw));
    }
  }
  // Playwright reports across machines keep the original absolute rootDir;
  // the conventional repo layout puts specs under <workspace>/e2e.
  if (path.basename(rootDir) === "e2e") return normalizeRel(path.join("e2e", raw));
  return raw;
}

/** Normalize a Playwright JSON reporter document into flat test rows. */
export function normalizePlaywrightReport(report, { reportDir = process.cwd() } = {}) {
  const rows = [];
  const walkSuite = (suite, parents = [], inheritedFile = null) => {
    if (!isObject(suite)) return;
    const file = mapPlaywrightSpecFile(suite.file || inheritedFile || "", report);
    const titles = [...parents, nonEmpty(suite.title) ? suite.title.trim() : ""].filter(Boolean);
    for (const spec of Array.isArray(suite.specs) ? suite.specs : []) {
      if (!isObject(spec)) continue;
      const specFile = spec.file ? mapPlaywrightSpecFile(spec.file, report) : file;
      const tests = Array.isArray(spec.tests) ? spec.tests : [];
      const results = tests.flatMap((t) => (Array.isArray(t?.results) ? t.results : []));
      const lastResults = tests.map((t) => (Array.isArray(t?.results) ? t.results[t.results.length - 1] : null)).filter(Boolean);
      const statuses = lastResults.map((r) => r?.status);
      const allSkipped = statuses.length > 0 && statuses.every((s) => s === "skipped");
      const status = spec.ok === true || (statuses.length > 0 && statuses.every((s) => s === "passed")) ? "passed" : allSkipped ? "skipped" : "failed";
      const attachments = [];
      for (const result of results) {
        for (const att of Array.isArray(result?.attachments) ? result.attachments : []) {
          if (!isObject(att)) continue;
          const p = normalizeAttachmentPath(att.path, reportDir);
          const ext = p ? path.extname(String(p)).toLowerCase() : "";
          const kind = inferAttachmentKind({ name: att.name, contentType: att.contentType, ext });
          attachments.push({
            name: nonEmpty(att.name) ? att.name.trim() : kind,
            kind,
            ...(p ? { path: p } : {}),
            ...(att.contentType ? { contentType: att.contentType } : {}),
          });
        }
      }
      rows.push({
        kind: "playwright",
        file: specFile,
        title: nonEmpty(spec.title) ? spec.title.trim() : "",
        fullTitle: [...titles, nonEmpty(spec.title) ? spec.title.trim() : ""].filter(Boolean).join(" › "),
        status,
        ok: status === "passed",
        retries: Math.max(0, results.length - Math.max(1, tests.length)),
        durationMs: results.reduce((n, r) => n + (Number(r?.duration) || 0), 0),
        attachments,
        ...(spec.ok === false && Array.isArray(spec.tests?.[0]?.results?.[0]?.error?.message)
          ? { error: String(spec.tests[0].results[0].error.message).slice(0, 1000) }
          : {}),
      });
    }
    for (const child of Array.isArray(suite.suites) ? suite.suites : []) walkSuite(child, titles, file);
  };
  for (const suite of Array.isArray(report?.suites) ? report.suites : []) walkSuite(suite, [], "");
  return {
    schema: TIDE_VERIFICATION_RESULTS_SCHEMA,
    kind: "playwright",
    tests: rows,
  };
}

/** Parse TAP lines from `node --test --test-reporter=tap` output. */
export function parseTapTests(tapText) {
  const tests = [];
  for (const rawLine of String(tapText ?? "").split(/\r?\n/)) {
    const line = rawLine.trim();
    const m = /^(ok|not ok)\s+(\d+)\s+-\s+(.+?)(?:\s+#.*)?$/.exec(line);
    if (!m) continue;
    const title = m[3].trim();
    if (!title) continue;
    tests.push({ title, ok: m[1] === "ok", status: m[1] === "ok" ? "passed" : "failed" });
  }
  return tests;
}

export function normalizeNodeResultsDoc(doc, { reportDir = process.cwd() } = {}) {
  if (!isObject(doc) || doc.schema !== TIDE_VERIFICATION_NODE_RESULTS_SCHEMA || !Array.isArray(doc.files)) {
    throw new Error(`node results must have schema ${TIDE_VERIFICATION_NODE_RESULTS_SCHEMA}`);
  }
  const rows = [];
  for (const fileRow of doc.files) {
    if (!isObject(fileRow)) continue;
    const file = normalizeRel(fileRow.file);
    const logs = (Array.isArray(fileRow.logs) ? fileRow.logs : []).map((l) => {
      if (!isObject(l)) return null;
      const p = normalizeAttachmentPath(l.path, reportDir);
      if (!p) return null;
      const ext = path.extname(String(p)).toLowerCase();
      return {
        name: nonEmpty(l.name) ? l.name.trim() : path.basename(p),
        kind: inferAttachmentKind({ name: l.name, ext, kind: l.kind || "log" }),
        path: p,
      };
    }).filter(Boolean);
    const tests = Array.isArray(fileRow.tests) ? fileRow.tests : [];
    if (tests.length === 0) {
      rows.push({
        kind: "node",
        file,
        title: `node test file: ${file}`,
        status: fileRow.ok ? "passed" : "failed",
        ok: fileRow.ok === true,
        fileOk: fileRow.ok === true,
        durationMs: Number(fileRow.durationMs) || 0,
        attachments: logs,
      });
    } else {
      for (const t of tests) {
        if (!isObject(t)) continue;
        const ok = fileRow.ok === true && t.ok !== false && t.status !== "failed";
        rows.push({
          kind: "node",
          file,
          title: nonEmpty(t.title) ? t.title.trim() : "(unnamed node test)",
          status: ok ? "passed" : "failed",
          ok,
          fileOk: fileRow.ok === true,
          durationMs: Number(t.durationMs) || 0,
          attachments: logs,
        });
      }
    }
  }
  return { schema: TIDE_VERIFICATION_RESULTS_SCHEMA, kind: "node", tests: rows };
}

/** Read one result file (Playwright JSON or node-results JSON) into test rows. */
export function loadResultFile(fileAbs) {
  const abs = path.resolve(fileAbs);
  if (!existsSync(abs)) throw new Error(`result file missing: ${abs}`);
  const doc = JSON.parse(readFileSync(abs, "utf8"));
  const dir = path.dirname(abs);
  if (Array.isArray(doc?.suites) || doc?.config || doc?.stats) {
    return normalizePlaywrightReport(doc, { reportDir: dir });
  }
  if (doc?.schema === TIDE_VERIFICATION_NODE_RESULTS_SCHEMA) {
    return normalizeNodeResultsDoc(doc, { reportDir: dir });
  }
  if (doc?.schema === TIDE_VERIFICATION_RESULTS_SCHEMA && Array.isArray(doc.tests)) {
    return {
      schema: TIDE_VERIFICATION_RESULTS_SCHEMA,
      kind: doc.kind ?? "mixed",
      tests: doc.tests.map((t) => ({
        kind: t.kind ?? doc.kind ?? "node",
        file: normalizeRel(t.file),
        title: String(t.title ?? ""),
        status: t.status ?? (t.ok ? "passed" : "failed"),
        ok: t.ok === true || t.status === "passed",
        fileOk: t.fileOk !== false,
        durationMs: Number(t.durationMs) || 0,
        retries: Number(t.retries) || 0,
        attachments: Array.isArray(t.attachments) ? t.attachments : [],
      })),
    };
  }
  throw new Error(`unrecognized result file format: ${abs}`);
}

function attachmentAbsPath(attPath, reportFileAbs) {
  if (!nonEmpty(attPath)) return null;
  if (path.isAbsolute(attPath)) return path.resolve(attPath);
  return path.resolve(path.dirname(reportFileAbs), attPath);
}

function evaluateSelector(selector, rowsByFile, reportFiles) {
  const fileKey = normalizeRel(selector.file);
  const rows = rowsByFile.get(fileKey) ?? [];
  if (rows.length === 0) {
    return { status: "missing", reason: `no matching test result for ${fileKey}`, rows: [], attachments: [] };
  }
  let matched;
  if (selector.kind === "node") {
    if (selector.titleIncludes) {
      matched = rows.filter((r) => r.kind === "node" && r.title.includes(selector.titleIncludes));
    } else {
      matched = rows.filter((r) => r.kind === "node");
    }
  } else {
    if (selector.title) matched = rows.filter((r) => r.kind === "playwright" && r.title === selector.title);
    else if (selector.titleIncludes) matched = rows.filter((r) => r.kind === "playwright" && r.title.includes(selector.titleIncludes));
    else matched = rows.filter((r) => r.kind === "playwright");
  }
  if (matched.length === 0) {
    const label = selector.title ? `"${selector.title}"` : selector.titleIncludes ? `~"${selector.titleIncludes}"` : "(file)";
    return { status: "missing", reason: `no matching test ${label} in ${fileKey}`, rows: [], attachments: [] };
  }
  const failed = matched.find((r) => r.status !== "passed" || (r.kind === "node" && r.fileOk === false));
  const attachments = [];
  const seenAttachments = new Set();
  const reportFile = reportFiles.get(fileKey);
  for (const row of matched) {
    for (const att of row.attachments ?? []) {
      const abs = attachmentAbsPath(att.path, reportFile?.abs ?? path.dirname(reportFile?.abs ?? "x"));
      const dedupeKey = abs || `${att.kind || "other"}:${att.name || ""}:${att.path || ""}`;
      if (seenAttachments.has(dedupeKey)) continue;
      seenAttachments.add(dedupeKey);
      const kind = inferAttachmentKind({ name: att.name, contentType: att.contentType, ext: abs ? path.extname(abs).toLowerCase() : "", kind: att.kind });
      attachments.push({ ...att, kind, abs: abs ?? null, exists: Boolean(abs && existsSync(abs) && statSync(abs).isFile()) });
    }
  }
  if (failed) {
    return {
      status: "failed",
      reason: failed.error ? String(failed.error) : `matching test did not pass (${failed.status})`,
      rows: matched.map(slimRow),
      attachments,
    };
  }
  return { status: "passed", rows: matched.map(slimRow), attachments };
}

function slimRow(row) {
  return {
    kind: row.kind,
    file: row.file,
    title: row.title,
    status: row.status,
    durationMs: row.durationMs ?? 0,
    ...(row.retries ? { retries: row.retries } : {}),
    ...(row.fullTitle ? { fullTitle: row.fullTitle } : {}),
  };
}

function makeArtifactPlan(binding, bindingIndex, attachments) {
  const plan = [];
  const seen = new Set();
  const seenSrc = new Set();
  for (let i = 0; i < attachments.length; i += 1) {
    const att = attachments[i];
    if (!att.abs || !att.exists) continue;
    const srcKey = `${att.kind || "other"}:${att.abs}`;
    if (seenSrc.has(srcKey)) continue;
    seenSrc.add(srcKey);
    const ext = path.extname(att.abs).toLowerCase() || ".bin";
    const rawName = att.name || path.basename(att.abs, ext);
    const rawExt = path.extname(rawName);
    const base = slug(rawExt ? rawName.slice(0, -rawExt.length) : rawName) || slug(path.basename(att.abs, ext));
    let rel = `artifacts/${binding.id}/${String(i + 1).padStart(2, "0")}-${base}${ext}`;
    let n = 2;
    while (seen.has(rel)) {
      rel = `artifacts/${binding.id}/${String(i + 1).padStart(2, "0")}-${base}-${n}${ext}`;
      n += 1;
    }
    seen.add(rel);
    const kind = att.kind;
    const visibility = binding.customerVisible && (kind === "screenshot" || kind === "video") ? "customer" : "internal";
    plan.push({
      id: `a${plan.length + 1}-${base}`,
      kind,
      srcAbs: att.abs,
      path: rel,
      caption: `${binding.title} — ${att.name || kind}`,
      visibility,
      bindingIndex,
    });
  }
  return plan;
}

function writeDiagnosticArtifact(outDir, binding, bindingIndex, text) {
  const rel = `artifacts/${binding.id}/diagnostic.txt`;
  const abs = path.join(outDir, rel);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, text.endsWith("\n") ? text : `${text}\n`);
  return {
    id: `diagnostic-${bindingIndex + 1}`,
    kind: "log",
    srcAbs: abs,
    path: rel,
    caption: `${binding.title} — 诊断信息`,
    visibility: "internal",
    bindingIndex,
  };
}

const TEXT_ARTIFACT_EXTS = new Set([".tap", ".log", ".txt", ".md", ".json", ".out", ".stdout", ".stderr"]);

function scrubWorkspacePaths(text, workspace) {
  if (!workspace) return text;
  const rootAbs = path.resolve(workspace);
  const rootPosix = toPosix(rootAbs);
  return text.split(rootAbs).join("<workspace>").split(rootPosix).join("<workspace>");
}

function copyArtifactIntoOut(outDir, srcAbs, rel, { workspace = null } = {}) {
  const dest = resolveInside(outDir, rel);
  if (!dest) throw new Error(`unsafe artifact destination: ${rel}`);
  mkdirSync(path.dirname(dest), { recursive: true });
  const src = path.resolve(srcAbs);
  if (src !== dest) cpSync(src, dest);
  if (workspace && TEXT_ARTIFACT_EXTS.has(path.extname(dest).toLowerCase())) {
    const raw = readFileSync(dest, "utf8");
    const scrubbed = scrubWorkspacePaths(raw, workspace);
    if (scrubbed !== raw) writeFileSync(dest, scrubbed, "utf8");
  }
  const buf = readFileSync(dest);
  return { path: rel, sha256: sha256Hex(buf), bytes: buf.length };
}

function iterationExecutedAt(value) {
  const raw = value ? new Date(value) : new Date();
  if (Number.isNaN(raw.valueOf())) throw new Error(`invalid executedAt: ${value}`);
  return raw.toISOString();
}

function nextIndexEntries(indexPath, entry) {
  let prior = { schema: TIDE_VERIFICATION_INDEX_SCHEMA, iterations: [] };
  if (existsSync(indexPath)) {
    try {
      const parsed = JSON.parse(readFileSync(indexPath, "utf8"));
      if (isObject(parsed) && Array.isArray(parsed.iterations)) prior = parsed;
    } catch { /* invalid index is replaced below after reporting? fail-closed via verify */ }
  }
  const rest = prior.iterations.filter((x) => x && x.iterationId !== entry.iterationId);
  return {
    schema: TIDE_VERIFICATION_INDEX_SCHEMA,
    updatedAt: entry.executedAt,
    iterations: [entry, ...rest].sort((a, b) => String(b.executedAt).localeCompare(String(a.executedAt)) || String(a.iterationId).localeCompare(String(b.iterationId))),
  };
}

function updateSidecarEvidence({ workspace, validated, iteration, iterationRel, executedAt }) {
  const updated = [];
  const byBlueprint = new Map();
  for (const b of iteration.bindings) {
    if (!byBlueprint.has(b.blueprint)) byBlueprint.set(b.blueprint, []);
    byBlueprint.get(b.blueprint).push(b);
  }
  for (const blueprintRel of byBlueprint.keys()) {
    const sidecarAbs = path.resolve(workspace, blueprintRel.replace(/\.ya?ml$/, ".evidence.json"));
    let prior = {};
    if (existsSync(sidecarAbs)) {
      try {
        const parsed = JSON.parse(readFileSync(sidecarAbs, "utf8"));
        if (isObject(parsed)) prior = parsed;
        else if (Array.isArray(parsed)) prior = { evidence: parsed };
      } catch { prior = {}; }
    }
    const priorEvidence = Array.isArray(prior.evidence) ? prior.evidence : Array.isArray(prior) ? prior : [];
    const keep = priorEvidence.filter((e) => !(isObject(e) && e.source === TIDE_VERIFICATION_SIDECAR_SOURCE));
    const appended = [];
    for (const b of iteration.bindings) {
      if (b.blueprint !== blueprintRel || b.status !== "pass") continue;
      const manifestBinding = validated.bindings.find((x) => x.id === b.id);
      if (!manifestBinding) continue;
      const firstVisual = (b.artifacts ?? []).find((a) => a.visibility === "customer") ?? (b.artifacts ?? [])[0];
      appended.push({
        storyId: b.storyId,
        scenarioId: b.scenarioId,
        kind: iteration.ciRunId ? "ci-verification" : "local-verification",
        source: TIDE_VERIFICATION_SIDECAR_SOURCE,
        iterationId: iteration.iterationId,
        at: executedAt,
        commit: iteration.commit,
        ...(iteration.ciRunId ? { ciRunId: iteration.ciRunId } : {}),
        ...(iteration.runUrl ? { runUrl: iteration.runUrl } : {}),
        path: `${iterationRel}/iteration.json`,
        ...(firstVisual ? { artifact: `${iterationRel}/${firstVisual.path}` } : {}),
        command: manifestBinding.tests.map((t) => `${t.kind}:${t.file}`).join("; "),
        result: `${b.tests.length} test(s) recorded; artifacts=${(b.artifacts ?? []).length}`,
        criteriaHash: manifestBinding.criteriaHash,
      });
    }
    const doc = {
      ...prior,
      schema: prior.schema ?? "blueprint-evidence/v1",
      product: prior.product ?? path.basename(blueprintRel).replace(/\.ya?ml$/, ""),
      generatedAt: executedAt,
      evidence: [...keep, ...appended],
    };
    writeFileSync(sidecarAbs, `${JSON.stringify(doc, null, 2)}\n`);
    updated.push(toPosix(path.relative(workspace, sidecarAbs)));
  }
  return updated;
}

function formatTestSelector(t) {
  const base = `${t.kind}:${t.file}`;
  if (t.title) return `${base}#${t.title}`;
  if (t.titleIncludes) return `${base}#~${t.titleIncludes}`;
  return base;
}

function makeBundleSpec({ iteration, manifest, validated }) {
  const scenarios = iteration.bindings.map((b) => {
    const pass = b.status === "pass";
    const blocked = b.status === "blocked";
    const scenario = manifest.bindings.find((x) => x.id === b.id)?.scenario ?? {};
    const acceptance = [`${b.storyId}.${b.scenarioId}`];
    const artifacts = (b.artifacts ?? []).map((a) => ({
      id: a.id,
      kind: a.kind,
      src: a.path,
      file: a.path,
      caption: a.caption,
      visibility: a.visibility,
      ...(a.visibility === "customer" ? { redacted: true } : {}),
    }));
    return {
      id: b.id,
      title: `${b.storyId}.${b.scenarioId} — ${b.storyTitle}`,
      customerTitle: b.customerTitle || b.storyTitle,
      acceptance,
      result: pass ? "pass" : blocked ? "blocked" : "fail",
      evidenceMode: b.evidenceMode,
      ...(b.note ? { note: b.note } : {}),
      steps: [
        `运行绑定测试：${(Array.isArray(b.selectors) && b.selectors.length ? b.selectors : b.tests).map(formatTestSelector).join(", ")}`,
        `断言场景 ${b.scenarioId}：${String(scenario.given ?? "").slice(0, 120)} → ${String(scenario.when ?? "").slice(0, 120)}`,
        "固化测试结果与附件（sha256/bytes）并写入迭代记录",
      ].map((s) => s.trim()),
      testSelectors: (Array.isArray(b.selectors) ? b.selectors : []).map(formatTestSelector),
      expected: [scenario.given, scenario.when, scenario.then].filter(Boolean).join("；") || `${b.storyId}.${b.scenarioId}`,
      actual: pass
        ? `${b.tests.length} 个测试选择器通过，${(b.artifacts ?? []).length} 个证据附件`
        : b.reason || `状态：${b.status}`,
      artifacts,
    };
  });
  const visibleBindings = iteration.bindings.filter((b) => b.status === "pass" && b.customerVisible !== false);
  const visibleIds = visibleBindings.map((b) => b.id);
  const passed = iteration.bindings.filter((b) => b.status === "pass").length;
  const total = iteration.bindings.length;
  const title = `迭代验证证据 ${iteration.iterationId}`;
  const summary = `${passed}/${total} 个蓝图场景绑定通过；commit ${String(iteration.commit).slice(0, 12)}${iteration.ciRunId ? `；CI run ${iteration.ciRunId}` : ""}`;
  const spec = {
    schema: VERIFY_EVIDENCE_SPEC_SCHEMA,
    bundleId: `tide-iteration-${iteration.iterationId}`,
    changeId: `tide-iteration-${iteration.iterationId}`,
    title,
    commit: iteration.commit,
    ...(iteration.branch ? { branch: iteration.branch } : {}),
    ...(iteration.ciRunId ? { ciRunId: iteration.ciRunId } : {}),
    environment: iteration.environment,
    executedAt: iteration.executedAt,
    verifier: "tide-verification",
    verdict: iteration.verdict === "pass" ? "pass" : iteration.verdict === "blocked" ? "blocked" : "fail",
    summary,
    scenarios,
    checks: iteration.bindings.map((b) => ({
      name: `${b.id} (${b.storyId}.${b.scenarioId})`,
      status: b.status === "pass" ? "pass" : b.status === "blocked" ? "blocked" : "fail",
      command: (Array.isArray(b.selectors) && b.selectors.length ? b.selectors : b.tests)
        .map(formatTestSelector)
        .join("; "),
      ...(b.reason ? { reason: b.reason } : {}),
    })),
    ...(iteration.verdict === "pass" && visibleIds.length > 0 ? {
      customerView: {
        visible: true,
        title,
        summary,
        highlights: visibleBindings.map((b) => `${b.storyTitle}（${b.scenarioId}）`),
        scenarioIds: visibleIds,
      },
    } : { customerView: { visible: false } }),
    repro: {
      commands: [
        `node scripts/tide-verification.mjs verify --iteration-dir verification/iterations/${iteration.iterationId}`,
        ...(validated.raw?.repro?.commands ?? []),
      ],
    },
  };
  return spec;
}

function writeBundleReceipt({ outDir, bundle, iteration, repo, runUrl }) {
  if (!iteration.ciRunId) return null;
  const bundleAbs = path.join(outDir, "bundle.json");
  const sha = sha256Hex(readFileSync(bundleAbs));
  const receipt = {
    schema: VERIFY_EVIDENCE_LEGACY_IMPORT_RECEIPT_SCHEMA,
    kind: "tide-verification-ci-iteration",
    importedAt: iteration.executedAt,
    bundle: {
      bundleId: bundle.bundleId,
      changeId: bundle.changeId,
      title: bundle.title,
      commit: String(bundle.commit).toLowerCase(),
      ciRunId: bundle.ciRunId,
      verdict: bundle.verdict,
      sha256: sha,
    },
    source: {
      provider: "github",
      ...(repo ? { repository: repo } : {}),
      runId: String(iteration.ciRunId),
      ...(runUrl ? { runUrl } : {}),
      workflowName: "ci.yml",
      artifactName: "tide-verification-evidence",
      testedCommits: [String(bundle.commit).toLowerCase()],
    },
  };
  writeFileSync(path.join(outDir, "import-receipt.json"), `${JSON.stringify(receipt, null, 2)}\n`);
  return "import-receipt.json";
}

function renderIterationMarkdown(iteration) {
  const lines = [
    `# Tide 验证迭代记录 — ${iteration.iterationId}`,
    "",
    `- commit: \`${iteration.commit}\``,
    `- run: ${iteration.ciRunId ? `\`${iteration.ciRunId}\`${iteration.runUrl ? ` (${iteration.runUrl})` : ""}` : "local"}`,
    `- executedAt: ${iteration.executedAt}`,
    `- verdict: **${iteration.verdict}**`,
    `- summary: ${iteration.summary.passed}/${iteration.summary.total} bindings passed; ${iteration.summary.stories} stories / ${iteration.summary.scenarios} scenarios`,
    "",
    "| Binding | Story.Scenario | Status | Tests | Artifacts | Note |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const b of iteration.bindings) {
    lines.push(`| ${b.id} | ${b.storyId}.${b.scenarioId} | ${b.status} | ${b.tests.length} | ${(b.artifacts ?? []).map((a) => `${a.kind}:${a.path}`).join("<br>") || "—"} | ${b.reason ?? b.note ?? ""} |`);
  }
  lines.push("");
  lines.push(`Customer bundle: \`${iteration.bundle?.path ?? "bundle.json"}\`${iteration.bundle?.customerVisible ? " (customerVisible=true)" : ""}`);
  lines.push("");
  return `${lines.join("\n")}`;
}

/**
 * Evaluate a validation manifest against result files, write an immutable
 * iteration directory + bundle, and optionally update the workspace sidecar
 * and iteration index.
 */
export function syncVerificationIteration({
  workspace = process.cwd(),
  manifestPath = TIDE_VERIFICATION_DEFAULT_MANIFEST,
  resultFiles = [],
  outDir = null,
  iterationId = null,
  commit = null,
  branch = null,
  runId = null,
  repo = null,
  runUrl = null,
  executedAt = null,
  force = false,
  updateWorkspace = false,
  evidenceRoot = null,
} = {}) {
  const validated = validateManifest({ workspace, manifestPath });
  if (!validated.ok) {
    const err = new Error(`verification manifest invalid:\n- ${validated.errors.join("\n- ")}`);
    err.code = "MANIFEST_INVALID";
    err.errors = validated.errors;
    throw err;
  }
  const ws = validated.workspace;
  const commitSha = String(commit || "").trim();
  if (!/^[0-9a-f]{7,40}$/i.test(commitSha)) {
    throw new Error(`commit must be a 7-40 char git sha (got ${JSON.stringify(commit)})`);
  }
  const id = iterationId || (runId ? `ci-${runId}` : `local-${Date.now()}`);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/.test(id)) throw new Error(`iterationId invalid: ${JSON.stringify(id)}`);
  const execAt = iterationExecutedAt(executedAt);
  const resultAbsList = (Array.isArray(resultFiles) ? resultFiles : [resultFiles]).filter(Boolean).map((f) => (path.isAbsolute(f) ? f : path.resolve(ws, f)));
  const rowsByFile = new Map();
  const reportFiles = new Map();
  for (const fileAbs of resultAbsList) {
    const loaded = loadResultFile(fileAbs);
    for (const row of loaded.tests) {
      const key = normalizeRel(row.file);
      if (!rowsByFile.has(key)) rowsByFile.set(key, []);
      rowsByFile.get(key).push(row);
      if (!reportFiles.has(key)) reportFiles.set(key, { abs: fileAbs });
    }
  }

  const outAbs = path.resolve(outDir || path.join(ws, "verification", "iterations", id));
  if (existsSync(outAbs)) {
    const nonEmpty = readdirSync(outAbs).length > 0;
    if (nonEmpty && !force) throw new Error(`iteration output already exists: ${outAbs} (pass force=true/--force to replace)`);
    if (force) rmSync(outAbs, { recursive: true, force: true });
  }
  mkdirSync(outAbs, { recursive: true });

  const bindings = [];
  const bundleArtifactPlan = [];
  for (let i = 0; i < validated.bindings.length; i += 1) {
    const b = validated.bindings[i];
    const selectorResults = b.tests.map((sel) => ({ selector: sel, result: evaluateSelector(sel, rowsByFile, reportFiles) }));
    const failures = selectorResults.filter((x) => x.result.status === "failed");
    const missing = selectorResults.filter((x) => x.result.status === "missing");
    let status = failures.length > 0 ? "fail" : missing.length > 0 ? "blocked" : "pass";
    let reason = failures[0]?.result.reason ?? missing[0]?.result.reason ?? null;
    const attachments = selectorResults.flatMap((x) => x.result.attachments ?? []);
    const missingFiles = attachments.filter((a) => !a.exists);
    if (status === "pass" && missingFiles.length > 0) {
      status = "fail";
      reason = `evidence attachment missing on disk: ${missingFiles.map((a) => a.name || a.path).join(", ")}`;
    }
    if (status === "pass" && b.visual) {
      const hasShot = attachments.some((a) => a.kind === "screenshot" && a.exists);
      const hasVideo = attachments.some((a) => a.kind === "video" && a.exists);
      if (!hasShot || !hasVideo) {
        status = "fail";
        reason = `visual binding requires passing screenshot + video artifacts (screenshot=${hasShot}, video=${hasVideo})`;
      }
    }
    const plans = attachments.length > 0 ? makeArtifactPlan(b, i, attachments) : [];
    if (status !== "pass" && plans.length === 0) {
      plans.push(writeDiagnosticArtifact(outAbs, b, i, reason || `binding ${b.id} status=${status}`));
    }
    const artifacts = [];
    for (const plan of plans) {
      const copied = copyArtifactIntoOut(outAbs, plan.srcAbs, plan.path, { workspace: ws });
      const artifact = {
        id: plan.id,
        kind: plan.kind,
        path: copied.path,
        sha256: copied.sha256,
        bytes: copied.bytes,
        caption: plan.caption,
        visibility: plan.visibility,
      };
      artifacts.push(artifact);
      bundleArtifactPlan.push({ ...plan, ...artifact });
    }
    bindings.push({
      id: b.id,
      blueprint: b.blueprint,
      storyId: b.storyId,
      scenarioId: b.scenarioId,
      storyTitle: b.story?.title ?? b.title,
      customerTitle: b.customerTitle,
      evidenceMode: b.evidenceMode,
      note: b.note,
      visual: b.visual,
      customerVisible: b.customerVisible,
      status,
      ...(reason ? { reason } : {}),
      tests: selectorResults.flatMap((x) => x.result.rows ?? []),
      selectors: b.tests.map((t) => ({
        kind: t.kind,
        file: t.file,
        ...(t.title ? { title: t.title } : {}),
        ...(t.titleIncludes ? { titleIncludes: t.titleIncludes } : {}),
      })),
      artifacts,
    });
  }

  const passed = bindings.filter((b) => b.status === "pass").length;
  const failed = bindings.filter((b) => b.status === "fail").length;
  const blocked = bindings.filter((b) => b.status === "blocked").length;
  const verdict = failed > 0 ? "fail" : blocked > 0 ? "blocked" : "pass";
  const stories = unique(bindings.map((b) => b.storyId));
  const scenarios = unique(bindings.map((b) => `${b.storyId}.${b.scenarioId}`));
  const environment = runId
    ? { name: "GitHub Actions ubuntu-latest", kind: "ci", ci: { provider: "github", runId: String(runId), ...(repo ? { repository: repo } : {}) } }
    : { name: "local verification", kind: "local" };
  const iteration = {
    schema: TIDE_VERIFICATION_ITERATION_SCHEMA,
    iterationId: id,
    executedAt: execAt,
    commit: commitSha,
    branch: branch || null,
    ciRunId: runId ? String(runId) : null,
    repo: repo || null,
    runUrl: runUrl || null,
    manifestPath: validated.manifestRel,
    manifestSha256: validated.manifestSha256,
    environment,
    verdict,
    summary: {
      total: bindings.length,
      passed,
      failed,
      blocked,
      stories: stories.length,
      scenarios: scenarios.length,
    },
    bindings,
    bundle: {
      bundleId: `tide-iteration-${id}`,
      path: "bundle.json",
      receipt: null,
      customerVisible: false,
    },
    repro: {
      commands: [`node scripts/tide-verification.mjs verify --iteration-dir ${toPosix(path.relative(ws, outAbs) || outAbs)}`],
    },
  };

  const spec = makeBundleSpec({ iteration, manifest: validated, outDir: outAbs, validated });
  const specPath = path.join(outAbs, "bundle-spec.json");
  writeFileSync(specPath, `${JSON.stringify(spec, null, 2)}\n`);
  const built = buildBundleFromSpec({ specPath, outDir: outAbs });
  const receipt = writeBundleReceipt({ outDir: outAbs, bundle: built.bundle, iteration, repo, runUrl });
  iteration.bundle.receipt = receipt;
  iteration.bundle.customerVisible = built.bundle.customerView?.visible === true;
  writeFileSync(path.join(outAbs, "iteration.json"), `${JSON.stringify(iteration, null, 2)}\n`);
  writeFileSync(path.join(outAbs, "iteration.md"), renderIterationMarkdown(iteration));

  let sidecarFiles = [];
  let indexFile = null;
  if (updateWorkspace) {
    const outRel = toPosix(path.relative(ws, outAbs));
    if (outRel.startsWith("..") || path.isAbsolute(outRel)) {
      throw new Error(`updateWorkspace requires iteration outDir inside workspace (got ${outAbs})`);
    }
    sidecarFiles = updateSidecarEvidence({ workspace: ws, validated, iteration, iterationRel: outRel, executedAt: execAt });
    indexFile = path.join(ws, "verification", "iterations", "index.json");
    mkdirSync(path.dirname(indexFile), { recursive: true });
    const entry = {
      iterationId: id,
      commit: commitSha,
      ciRunId: iteration.ciRunId,
      executedAt: execAt,
      verdict,
      summary: iteration.summary,
      path: `${outRel}/iteration.json`,
      bundle: `${outRel}/bundle.json`,
      customerVisible: iteration.bundle.customerVisible,
    };
    writeFileSync(indexFile, `${JSON.stringify(nextIndexEntries(indexFile, entry), null, 2)}\n`);
  }

  let evidenceCopyDir = null;
  if (evidenceRoot) {
    evidenceCopyDir = path.resolve(evidenceRoot, `tide-verification-${id}`);
    if (existsSync(evidenceCopyDir)) rmSync(evidenceCopyDir, { recursive: true, force: true });
    mkdirSync(path.dirname(evidenceCopyDir), { recursive: true });
    cpSync(outAbs, evidenceCopyDir, { recursive: true });
  }

  const verification = verifyIterationDir({ iterationDir: outAbs, workspace: updateWorkspace ? ws : null });
  if (!verification.ok) {
    const err = new Error(`sync generated an invalid iteration:\n- ${verification.errors.join("\n- ")}`);
    err.code = "ITERATION_INVALID";
    err.iteration = iteration;
    throw err;
  }
  return {
    ok: verdict === "pass",
    verdict,
    iteration,
    iterationDir: outAbs,
    bundle: built.bundle,
    customerView: built.customerView,
    sidecarFiles,
    indexFile,
    evidenceCopyDir,
    verification,
  };
}

function findFiles(root, name, depth = 0, out = []) {
  if (depth > 6 || out.length > 20) return out;
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    const abs = path.join(root, ent.name);
    if (ent.isDirectory()) findFiles(abs, name, depth + 1, out);
    else if (ent.isFile() && ent.name === name) out.push(abs);
  }
  return out;
}

/** Download the tide-verification-evidence GitHub Actions artifact with `gh`. */
export function defaultDownloadArtifact({ repo, runId, artifact = "tide-verification-evidence", dest, env = process.env }) {
  const args = ["run", "download", String(runId), "-R", repo, "-n", artifact, "-D", dest];
  const r = spawnSync("gh", args, { encoding: "utf8", env });
  if (r.status !== 0) {
    return { ok: false, error: String(r.stderr || r.stdout || r.error || "gh run download failed").trim().slice(0, 1200) };
  }
  const nodeResults = findFiles(dest, "node-results.json")[0] ?? null;
  const playwrightReport = findFiles(dest, "playwright.json")[0] ?? null;
  return { ok: true, nodeResults, playwrightReport };
}

function gitHeadOf(workspace) {
  const r = spawnSync("git", ["-C", workspace, "rev-parse", "HEAD"], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git rev-parse HEAD failed: ${String(r.stderr || r.error || "").trim()}`);
  return r.stdout.trim();
}

/**
 * Download a CI run's verification artifact and sync it into a workspace.
 * `updateWorkspace=false` keeps index/sidecar untouched (central verify uses a
 * temporary outDir) and copies only the customer evidence package to
 * `evidenceRoot` when provided.
 */
export function ingestVerificationRun({
  repo,
  runId,
  commit = null,
  workspace = process.cwd(),
  manifestPath = TIDE_VERIFICATION_DEFAULT_MANIFEST,
  outDir = null,
  iterationId = null,
  evidenceRoot = null,
  force = true,
  runUrl = null,
  branch = null,
  updateWorkspace = true,
  download = defaultDownloadArtifact,
  log = () => {},
} = {}) {
  if (!repo) throw new Error("ingest requires --repo owner/name");
  if (!runId) throw new Error("ingest requires --run-id");
  const ws = path.resolve(workspace);
  const sha = commit || gitHeadOf(ws);
  const id = iterationId || `ci-${runId}`;
  const tmp = mkdtempSync(path.join(os.tmpdir(), "tide-verification-ingest-"));
  let tempOutDir = null;
  try {
    const dl = download({ repo, runId: String(runId), dest: tmp });
    if (!dl?.ok) throw new Error(`download failed: ${dl?.error || "unknown"}`);
    const resultFiles = [dl.nodeResults, dl.playwrightReport].filter(Boolean);
    if (resultFiles.length === 0) throw new Error("artifact contained neither node-results.json nor playwright.json");
    log(`downloaded artifact: ${resultFiles.join(", ")}`);
    let targetOutDir = outDir;
    if (!targetOutDir) {
      if (updateWorkspace) {
        targetOutDir = path.join(ws, "verification", "iterations", id);
      } else {
        tempOutDir = mkdtempSync(path.join(os.tmpdir(), "tide-verification-out-"));
        targetOutDir = tempOutDir;
      }
    }
    const res = syncVerificationIteration({
      workspace: ws,
      manifestPath,
      resultFiles,
      outDir: targetOutDir,
      iterationId: id,
      commit: sha,
      branch,
      runId: String(runId),
      repo,
      runUrl: runUrl || `https://github.com/${repo}/actions/runs/${runId}`,
      force,
      updateWorkspace,
      evidenceRoot,
    });
    return tempOutDir ? { ...res, iterationDir: null, ephemeralIterationDir: res.iterationDir } : res;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
    if (tempOutDir) rmSync(tempOutDir, { recursive: true, force: true });
  }
}

/**
 * Re-check an iteration directory: schema, artifact sha256/bytes, bundle
 * structural/integrity/provenance/customer-view gates, and (when a workspace
 * is supplied) sidecar criteriaHash freshness against the current blueprint.
 */
export function verifyIterationDir({ iterationDir, workspace = null } = {}) {
  const errors = [];
  const dir = path.resolve(iterationDir || "");
  const recPath = path.join(dir, "iteration.json");
  if (!existsSync(recPath)) return { ok: false, errors: [`iteration.json missing: ${recPath}`] };
  let rec;
  try {
    rec = JSON.parse(readFileSync(recPath, "utf8"));
  } catch (err) {
    return { ok: false, errors: [`iteration.json unreadable: ${err?.message ?? err}`] };
  }
  if (!isObject(rec) || rec.schema !== TIDE_VERIFICATION_ITERATION_SCHEMA) {
    errors.push(`iteration.schema: must be ${TIDE_VERIFICATION_ITERATION_SCHEMA}`);
    return { ok: false, errors };
  }
  if (!["pass", "fail", "blocked"].includes(rec.verdict)) errors.push("iteration.verdict invalid");
  if (!Array.isArray(rec.bindings) || rec.bindings.length === 0) errors.push("iteration.bindings: non-empty array required");
  const checkedArtifacts = new Set();
  for (const b of Array.isArray(rec.bindings) ? rec.bindings : []) {
    for (const a of Array.isArray(b?.artifacts) ? b.artifacts : []) {
      const key = `${b.id}/${a.path}`;
      if (checkedArtifacts.has(key)) continue;
      checkedArtifacts.add(key);
      const abs = resolveInside(dir, a.path);
      if (!abs) {
        errors.push(`${key}: unsafe artifact path`);
        continue;
      }
      if (!existsSync(abs) || !statSync(abs).isFile()) {
        errors.push(`${key}: missing artifact ${a.path}`);
        continue;
      }
      const buf = readFileSync(abs);
      if (sha256Hex(buf) !== String(a.sha256 ?? "").toLowerCase()) errors.push(`${key}: sha256 mismatch`);
      if (Number(a.bytes) !== buf.length) errors.push(`${key}: bytes mismatch`);
    }
  }
  const bundleRel = rec.bundle?.path ?? "bundle.json";
  const bundleAbs = resolveInside(dir, bundleRel);
  if (!bundleAbs || !existsSync(bundleAbs)) {
    errors.push(`bundle missing: ${bundleRel}`);
  } else {
    let bundle;
    try {
      bundle = JSON.parse(readFileSync(bundleAbs, "utf8"));
    } catch (err) {
      errors.push(`bundle unreadable: ${err?.message ?? err}`);
    }
    if (bundle) {
      const structural = validateVerifyEvidenceBundle(bundle);
      if (!structural.ok) errors.push(...structural.errors.map((e) => `bundle: ${e}`));
      const integrity = verifyBundleIntegrity({ bundle, rootDir: dir });
      if (!integrity.ok) errors.push(...integrity.errors.map((e) => `bundle integrity: ${e}`));
      const provenance = verifyEvidenceProvenance({ bundle, bundleAbs });
      if (!provenance.ok) errors.push(...provenance.errors.map((e) => `bundle provenance: ${e}`));
      if (bundle.customerView?.visible === true) {
        const view = buildCustomerView(bundle);
        const safe = validateCustomerView(view);
        if (!safe.ok) errors.push(...safe.errors.map((e) => `customerView: ${e}`));
      }
      if (bundle.schema !== VERIFY_EVIDENCE_BUNDLE_SCHEMA) errors.push("bundle schema mismatch");
    }
  }
  if (workspace) {
    const ws = path.resolve(workspace);
    const sidecarByBlueprint = new Map();
    for (const b of rec.bindings ?? []) {
      if (!sidecarByBlueprint.has(b.blueprint)) {
        const sidecarAbs = path.resolve(ws, String(b.blueprint ?? "").replace(/\.ya?ml$/, ".evidence.json"));
        let evidence = [];
        if (existsSync(sidecarAbs)) {
          try {
            const parsed = JSON.parse(readFileSync(sidecarAbs, "utf8"));
            evidence = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.evidence) ? parsed.evidence : [];
          } catch { evidence = []; }
        }
        sidecarByBlueprint.set(b.blueprint, { sidecarAbs, evidence });
      }
      const { evidence } = sidecarByBlueprint.get(b.blueprint);
      const matching = evidence.filter((e) => isObject(e) && e.source === TIDE_VERIFICATION_SIDECAR_SOURCE && e.storyId === b.storyId && e.scenarioId === b.scenarioId);
      if (b.status === "pass") {
        if (matching.length === 0) errors.push(`sidecar missing evidence for ${b.storyId}.${b.scenarioId}`);
        const bp = parseBlueprintFile(ws, b.blueprint);
        if (bp.ok) {
          const found = findStoryScenario(bp.doc, b.storyId, b.scenarioId);
          if (!found.ok) errors.push(`blueprint scenario missing: ${found.error}`);
          else if (!matching.some((e) => e.criteriaHash === found.criteriaHash)) errors.push(`sidecar criteriaHash stale for ${b.storyId}.${b.scenarioId}`);
        }
      } else if (matching.length > 0) {
        errors.push(`sidecar still carries pass evidence for ${b.storyId}.${b.scenarioId} while iteration status=${b.status}`);
      }
    }
  }
  return { ok: errors.length === 0, errors, iteration: rec };
}

/** Kill the whole detached child tree left behind when node --test times out. */
function killChildTree(pid, { platform = process.platform } = {}) {
  if (!pid || pid === process.pid) return;
  if (platform === "win32") {
    spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
    return;
  } catch {}
  try { process.kill(pid, "SIGKILL"); } catch {}
}

/** Run all mapped node test files with TAP output; write node-results.json. */
export function runNodeVerification({
  workspace = process.cwd(),
  manifestPath = TIDE_VERIFICATION_DEFAULT_MANIFEST,
  outDir = null,
  timeoutMs = TIDE_NODE_TEST_DEFAULT_TIMEOUT_MS,
  nodeBin = process.execPath,
} = {}) {
  const validated = validateManifest({ workspace, manifestPath });
  if (!validated.ok) throw new Error(`verification manifest invalid:\n- ${validated.errors.join("\n- ")}`);
  const ws = validated.workspace;
  const outAbs = path.resolve(outDir || path.join(ws, "verification-artifacts", "node"));
  if (existsSync(outAbs)) rmSync(outAbs, { recursive: true, force: true });
  const logsDir = path.join(outAbs, "logs");
  mkdirSync(logsDir, { recursive: true });
  const files = unique(validated.bindings.flatMap((b) => b.tests.filter((t) => t.kind === "node").map((t) => t.file)));
  const results = [];
  for (const file of files) {
    const fileAbs = path.resolve(ws, file);
    if (!existsSync(fileAbs)) throw new Error(`mapped node test missing: ${file}`);
    const started = Date.now();
    // Node's test runner sets NODE_TEST_CONTEXT in its worker processes; clear
    // it so the child `node --test` emits a normal TAP report instead of
    // inheriting the parent runner channel.
    const cleanEnv = { ...process.env };
    delete cleanEnv.NODE_TEST_CONTEXT;
    // POSIX 下放进独立进程组：超时后连同 node --test worker 与测试启动的 Chrome/子进程一起回收，
    // 否则 spawnSync 只杀直接子进程，handler 退出后 worker 仍挂着，孤儿进程会占端口/CPU。
    const detached = process.platform !== "win32";
    const run = spawnSync(nodeBin, ["--test", "--test-reporter=tap", file], {
      cwd: ws,
      env: cleanEnv,
      encoding: "utf8",
      timeout: timeoutMs,
      killSignal: "SIGTERM",
      detached,
      maxBuffer: 32 * 1024 * 1024,
    });
    if (run.error && run.pid) killChildTree(run.pid);
    const durationMs = Date.now() - started;
    const base = slug(file.replace(/[\\/]/g, "-").replace(/\.mjs$|\.js$/, ""));
    const tapRel = `logs/${base}.tap`;
    const stderrRel = `logs/${base}.stderr.log`;
    const stdout = String(run.stdout ?? "");
    const stderr = String(run.stderr ?? "");
    writeFileSync(path.join(outAbs, tapRel), stdout);
    const logs = [{ name: `${base}.tap`, kind: "log", path: tapRel }];
    if (stderr.trim()) {
      writeFileSync(path.join(outAbs, stderrRel), stderr);
      logs.push({ name: `${base}.stderr.log`, kind: "log", path: stderrRel });
    }
    const parsed = parseTapTests(stdout);
    const ok = run.status === 0 && !run.error && parsed.every((t) => t.ok);
    results.push({
      file,
      ok,
      exitCode: run.status ?? null,
      durationMs,
      ...(run.error ? { error: String(run.error?.message ?? run.error) } : {}),
      tests: parsed.map((t) => ({ title: t.title, status: t.status, ok: t.ok })),
      logs,
    });
  }
  const doc = {
    schema: TIDE_VERIFICATION_NODE_RESULTS_SCHEMA,
    generatedAt: new Date().toISOString(),
    files: results,
  };
  const outFile = path.join(outAbs, "node-results.json");
  writeFileSync(outFile, `${JSON.stringify(doc, null, 2)}\n`);
  return {
    ok: results.every((r) => r.ok),
    outDir: outAbs,
    resultsFile: outFile,
    files: results,
  };
}

/**
 * Rewrite absolute attachment paths in a Playwright JSON report to paths
 * relative to `root`, so the uploaded CI artifact is portable across jobs.
 */
export function rewriteReportPaths(reportFile, root) {
  const fileAbs = path.resolve(reportFile);
  const rootAbs = path.resolve(root);
  if (!existsSync(fileAbs)) throw new Error(`report missing: ${fileAbs}`);
  const report = JSON.parse(readFileSync(fileAbs, "utf8"));
  let rewritten = 0;
  const walkSuite = (suite) => {
    if (!isObject(suite)) return;
    for (const spec of Array.isArray(suite.specs) ? suite.specs : []) {
      for (const t of Array.isArray(spec?.tests) ? spec.tests : []) {
        for (const result of Array.isArray(t?.results) ? t.results : []) {
          for (const att of Array.isArray(result?.attachments) ? result.attachments : []) {
            if (!nonEmpty(att?.path) || !path.isAbsolute(att.path)) continue;
            const abs = path.resolve(att.path);
            if (abs === rootAbs || abs.startsWith(rootAbs + path.sep)) {
              att.path = normalizeRel(path.relative(rootAbs, abs));
              rewritten += 1;
            }
          }
        }
      }
    }
    for (const child of Array.isArray(suite.suites) ? suite.suites : []) walkSuite(child);
  };
  for (const suite of Array.isArray(report?.suites) ? report.suites : []) walkSuite(suite);
  writeFileSync(fileAbs, `${JSON.stringify(report, null, 2)}\n`);
  return { rewritten, reportFile: fileAbs };
}

export const __test__ = {
  findStoryScenario,
  parseBlueprintFile,
  slug,
};
