// ── Managed evidence mappings (verify-evidence-map/1) ────────────────────────
//
// A managed mapping is the Tide-owned, reviewable declaration of HOW raw CI
// materials map to a verify-evidence-bundle:
//   · stored canonically at openspec/changes/<change>/notes/verify-evidence-map.json
//     (frontend/openspec source of truth, not an ad-hoc /tmp file);
//   · maps raw files via glob rules (`match`) to scenarios/artifacts instead of
//     repeating every raw path, so mapping relationships are reusable and
//     reviewable;
//   · must explicitly cover every raw file (`unmapped` globs or
//     `unmappedPolicy:"ignore"`), so silently dropped evidence fails closed;
//   · is compiled deterministically into verify-evidence-bundle-spec/1 plus a
//     resolution report that is snapshotted with the bundle for provenance.
//
// The compiled spec's artifact `src` values stay relative to the raw root; the
// mapper (verify-evidence-map.js) resolves them and pins commit/ciRunId.

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { EvidenceImportError } from "./github-evidence-import.js";
import {
  ARTIFACT_KINDS,
  ARTIFACT_VISIBILITIES,
  BUNDLE_VERDICTS,
  EVIDENCE_MODES,
  isSafeBundlePath,
  parseAcceptanceRefs,
  SCENARIO_RESULTS,
  VERIFY_EVIDENCE_MAPPING_RESOLUTION_SCHEMA,
  VERIFY_EVIDENCE_MAPPING_SCHEMA,
  VERIFY_EVIDENCE_SPEC_SCHEMA,
} from "./verify-evidence-bundle.js";

export { VERIFY_EVIDENCE_MAPPING_SCHEMA };

const isObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const nonEmpty = (v) => typeof v === "string" && v.trim().length > 0;
const sha256Hex = (buf) => createHash("sha256").update(buf).digest("hex");
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const PLACEHOLDER_RE = /\{(name|base|ext|index)\}/g;
const KNOWN_PLACEHOLDER_RE = /\{(?:name|base|ext|index)\}/;

function fail(code, message, details = []) {
  throw new EvidenceImportError(code, message, details);
}

/** Canonical workspace-relative path for a change's managed mapping. */
export function canonicalEvidenceMappingRelPath(changeId) {
  const change = String(changeId ?? "").trim();
  if (!change || change.includes("/") || !isSafeBundlePath(change)) {
    fail("CHANGE_INVALID", `invalid changeId for evidence mapping: ${JSON.stringify(changeId)}`);
  }
  return `openspec/changes/${change}/notes/verify-evidence-map.json`;
}

/** Absolute canonical mapping path for a change inside a Tide worktree. */
export function canonicalEvidenceMappingPath(workspace, changeId) {
  return path.join(path.resolve(workspace), canonicalEvidenceMappingRelPath(changeId));
}

/** Validate a raw-root-relative glob pattern (supports `*`, `**`, `?`). */
export function validateGlobPattern(pattern) {
  if (!nonEmpty(pattern)) return { ok: false, error: "glob pattern must be a non-empty string" };
  if (pattern.startsWith("/") || pattern.includes("\\") || /^[A-Za-z]:/.test(pattern)) {
    return { ok: false, error: `glob pattern must be relative with forward slashes: ${pattern}` };
  }
  const parts = pattern.split("/");
  if (parts.some((p) => p === "" || p === "." || p === "..")) {
    return { ok: false, error: `glob pattern contains unsafe segment: ${pattern}` };
  }
  return { ok: true };
}

/** Compile a raw-root-relative glob to a RegExp matching `relPath` strings. */
export function globToRegExp(pattern) {
  const valid = validateGlobPattern(pattern);
  if (!valid.ok) fail("MAP_GLOB_INVALID", valid.error);
  const segs = pattern.split("/");
  let re = "^";
  for (let i = 0; i < segs.length; i += 1) {
    const seg = segs[i];
    if (seg === "**") {
      if (i === segs.length - 1) re += ".*";
      else re += "(?:.*/)?";
    } else {
      let part = "";
      for (const ch of seg) {
        if (ch === "*") part += "[^/]*";
        else if (ch === "?") part += "[^/]";
        else if ("\\^$+?.()|{}[]".includes(ch)) part += `\\${ch}`;
        else part += ch;
      }
      re += part;
      if (i < segs.length - 1) re += "/";
    }
  }
  re += "$";
  return new RegExp(re);
}

/** True when a raw-root-relative path matches a glob pattern. */
export function globMatches(pattern, relPath) {
  return globToRegExp(pattern).test(String(relPath ?? ""));
}

function isSafeFileTemplate(template) {
  if (!nonEmpty(template)) return false;
  const probe = String(template).replace(PLACEHOLDER_RE, "x");
  if (probe.includes("{") || probe.includes("}")) return false;
  if (probe.endsWith("/")) return false;
  return isSafeBundlePath(probe);
}

/**
 * Structural validation for a managed mapping (no raw inventory needed).
 * @returns {{ok: boolean, errors: string[]}}
 */
export function validateManagedMappingStructure(mapping) {
  const errors = [];
  if (!isObject(mapping)) return { ok: false, errors: ["mapping: must be an object"] };
  if (mapping.schema !== VERIFY_EVIDENCE_MAPPING_SCHEMA) {
    errors.push(`schema: must be ${VERIFY_EVIDENCE_MAPPING_SCHEMA}`);
  }
  if (!nonEmpty(mapping.mappingId) || !ID_RE.test(mapping.mappingId)) {
    errors.push("mappingId: required safe identifier ([A-Za-z0-9][A-Za-z0-9._-]*)");
  }
  if (!nonEmpty(mapping.changeId) || mapping.changeId.includes("/") || !isSafeBundlePath(mapping.changeId)) {
    errors.push("changeId: required safe change id");
  }
  if (!nonEmpty(mapping.title)) errors.push("title: required");
  if (!nonEmpty(mapping.summary)) errors.push("summary: required");
  if (!nonEmpty(mapping.verifier)) errors.push("verifier: required");
  if (!BUNDLE_VERDICTS.includes(mapping.verdict)) {
    errors.push(`verdict: must be one of ${BUNDLE_VERDICTS.join("|")}`);
  }
  if (mapping.bundleId !== undefined && !nonEmpty(mapping.bundleId)) errors.push("bundleId: non-empty string when present");
  if (mapping.environment !== undefined) {
    if (!isObject(mapping.environment)) errors.push("environment: must be an object when present");
    else if (mapping.environment.name !== undefined && !nonEmpty(mapping.environment.name)) {
      errors.push("environment.name: non-empty string when present");
    }
  }
  if (!isObject(mapping.repro) || !Array.isArray(mapping.repro.commands) || mapping.repro.commands.length === 0 ||
      mapping.repro.commands.some((c) => !nonEmpty(c))) {
    errors.push("repro.commands: non-empty array of commands required");
  }
  if (mapping.customerView !== undefined) {
    const cv = mapping.customerView;
    if (!isObject(cv)) errors.push("customerView: must be an object");
    else if (typeof cv.visible !== "boolean") errors.push("customerView.visible: boolean required");
    else if (cv.visible) {
      if (!nonEmpty(cv.title)) errors.push("customerView.title: required when visible");
      if (!nonEmpty(cv.summary)) errors.push("customerView.summary: required when visible");
      if (!Array.isArray(cv.highlights) || cv.highlights.some((h) => !nonEmpty(h))) {
        errors.push("customerView.highlights: array of strings required when visible");
      }
      if (!Array.isArray(cv.scenarioIds) || cv.scenarioIds.length === 0) {
        errors.push("customerView.scenarioIds: at least one scenario id required when visible");
      }
    }
  }
  if (mapping.unmapped !== undefined) {
    if (!Array.isArray(mapping.unmapped)) errors.push("unmapped: must be an array of glob patterns");
    else {
      for (const pattern of mapping.unmapped) {
        const valid = validateGlobPattern(pattern);
        if (!valid.ok) errors.push(`unmapped: ${valid.error}`);
      }
    }
  }
  if (mapping.unmappedPolicy !== undefined && !["error", "ignore"].includes(mapping.unmappedPolicy)) {
    errors.push('unmappedPolicy: must be "error" or "ignore"');
  }
  if (!Array.isArray(mapping.scenarios) || mapping.scenarios.length === 0) {
    errors.push("scenarios: non-empty array required");
    return { ok: false, errors };
  }
  const scenarioIds = new Set();
  for (let i = 0; i < mapping.scenarios.length; i += 1) {
    const scenario = mapping.scenarios[i];
    const where = `scenarios[${i}]`;
    if (!isObject(scenario)) {
      errors.push(`${where}: must be an object`);
      continue;
    }
    if (!nonEmpty(scenario.id) || !ID_RE.test(scenario.id)) {
      errors.push(`${where}.id: required safe identifier`);
    } else if (scenarioIds.has(scenario.id)) {
      errors.push(`${where}.id: duplicate scenario id ${scenario.id}`);
    } else {
      scenarioIds.add(scenario.id);
    }
    if (!nonEmpty(scenario.title)) errors.push(`${where}.title: required`);
    if (!SCENARIO_RESULTS.includes(scenario.result)) {
      errors.push(`${where}.result: must be one of ${SCENARIO_RESULTS.join("|")}`);
    }
    if (!EVIDENCE_MODES.includes(scenario.evidenceMode)) {
      errors.push(`${where}.evidenceMode: must be one of ${EVIDENCE_MODES.join("|")}`);
    }
    if ((scenario.evidenceMode === "mock" || scenario.evidenceMode === "mixed") && !nonEmpty(scenario.note)) {
      errors.push(`${where}.note: required when evidenceMode is mock|mixed`);
    }
    if (!Array.isArray(scenario.steps) || scenario.steps.length === 0 || scenario.steps.some((s) => !nonEmpty(s))) {
      errors.push(`${where}.steps: non-empty array of strings required`);
    }
    if (!nonEmpty(scenario.expected)) errors.push(`${where}.expected: required`);
    if (!nonEmpty(scenario.actual)) errors.push(`${where}.actual: required`);
    if (scenario.acceptance !== undefined) {
      const parsed = parseAcceptanceRefs(scenario.acceptance, { storyId: mapping.storyId ?? null });
      for (const err of parsed.errors) errors.push(`${where}.${err}`);
    }
    if (!Array.isArray(scenario.artifacts)) {
      errors.push(`${where}.artifacts: array of mapping rules required`);
      continue;
    }
    const ruleIds = new Set();
    for (let j = 0; j < scenario.artifacts.length; j += 1) {
      const rule = scenario.artifacts[j];
      const rw = `${where}.artifacts[${j}]`;
      if (!isObject(rule)) {
        errors.push(`${rw}: must be an object`);
        continue;
      }
      if (rule.src !== undefined) errors.push(`${rw}.src: not allowed in managed mappings; use match`);
      if (!nonEmpty(rule.id) || !ID_RE.test(rule.id)) {
        errors.push(`${rw}.id: required safe identifier`);
      } else if (ruleIds.has(rule.id)) {
        errors.push(`${rw}.id: duplicate rule id ${rule.id}`);
      } else {
        ruleIds.add(rule.id);
      }
      const glob = validateGlobPattern(rule.match);
      if (!glob.ok) errors.push(`${rw}.match: ${glob.error}`);
      if (!ARTIFACT_KINDS.includes(rule.kind)) errors.push(`${rw}.kind: must be one of ${ARTIFACT_KINDS.join("|")}`);
      if (!nonEmpty(rule.caption)) errors.push(`${rw}.caption: required`);
      if (rule.visibility !== undefined && !ARTIFACT_VISIBILITIES.includes(rule.visibility)) {
        errors.push(`${rw}.visibility: must be one of ${ARTIFACT_VISIBILITIES.join("|")}`);
      }
      if (rule.required !== undefined && typeof rule.required !== "boolean") {
        errors.push(`${rw}.required: boolean when present`);
      }
      if (rule.redacted !== undefined && typeof rule.redacted !== "boolean") {
        errors.push(`${rw}.redacted: boolean when present`);
      }
      if (rule.file !== undefined && !isSafeFileTemplate(rule.file)) {
        errors.push(`${rw}.file: unsafe or invalid destination template`);
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

function expandTemplate(template, vars) {
  return String(template).replace(PLACEHOLDER_RE, (_m, key) => vars[key] ?? "");
}

/**
 * Compile a managed mapping against the validated raw inventory into:
 *   · spec: verify-evidence-bundle-spec/1 (artifact src relative to raw root)
 *   · resolution: deterministic report of rules → files → artifacts, stored
 *     next to the bundle for provenance/audit.
 */
export function compileManagedMapping({ mapping, rawInfo, mappingPath = null, expectedChangeId = null }) {
  const structure = validateManagedMappingStructure(mapping);
  if (!structure.ok) {
    fail("MAP_INVALID", "managed evidence mapping is invalid", structure.errors);
  }
  const receipt = rawInfo?.receipt;
  const rawChange = String(receipt?.changeId ?? "").trim();
  if (!rawChange || mapping.changeId !== rawChange) {
    fail(
      "MAP_CHANGE_MISMATCH",
      `mapping changeId=${JSON.stringify(mapping.changeId)} does not match raw change ${JSON.stringify(rawChange)}`,
    );
  }
  if (nonEmpty(expectedChangeId) && String(expectedChangeId).trim() !== mapping.changeId) {
    fail("CHANGE_MISMATCH", `raw evidence belongs to change ${rawChange}, not ${expectedChangeId}`);
  }
  const rawFiles = (Array.isArray(receipt?.files) ? receipt.files : [])
    .map((f) => ({
      path: String(f?.path ?? ""),
      sha256: String(f?.sha256 ?? "").toLowerCase(),
      bytes: Number(f?.bytes),
    }))
    .sort((a, b) => a.path.localeCompare(b.path));
  const rawPaths = rawFiles.map((f) => f.path);
  const rawByPath = new Map(rawFiles.map((f) => [f.path, f]));
  const consumed = new Map();
  const destinations = new Set();
  const rulesReport = [];
  const compiledScenarios = [];
  const resolutionScenarios = [];

  for (const scenario of mapping.scenarios) {
    const scenarioIds = new Set();
    const compiledArtifacts = [];
    const resolutionArtifacts = [];
    for (const rule of scenario.artifacts) {
      const matches = rawPaths.filter((rel) => globMatches(rule.match, rel));
      if (matches.length === 0) {
        if (rule.required === false) {
          rulesReport.push({
            scenarioId: scenario.id,
            ruleId: rule.id,
            match: rule.match,
            matches: [],
            artifacts: [],
            skipped: true,
          });
          continue;
        }
        fail(
          "MAP_MATCH_EMPTY",
          `${scenario.id}/${rule.id}: match ${JSON.stringify(rule.match)} matched no raw files`,
          rawPaths,
        );
      }
      const generatedIds = [];
      for (let k = 0; k < matches.length; k += 1) {
        const rawPath = matches[k];
        const idx = k + 1;
        const multi = matches.length > 1;
        if (consumed.has(rawPath)) {
          fail(
            "MAP_RAW_FILE_REUSED",
            `${scenario.id}/${rule.id}: raw file ${rawPath} is already mapped by ${consumed.get(rawPath)}`,
          );
        }
        const base = path.posix.basename(rawPath);
        const ext = path.posix.extname(base);
        const stem = ext ? base.slice(0, base.length - ext.length) : base;
        const artifactId = multi ? `${rule.id}-${String(idx).padStart(2, "0")}` : rule.id;
        if (scenarioIds.has(artifactId)) {
          fail("MAP_ARTIFACT_ID_CONFLICT", `${scenario.id}/${rule.id}: generated artifact id conflict ${artifactId}`);
        }
        const vars = { name: stem, base, ext, index: String(idx) };
        let destRel;
        if (rule.file !== undefined) {
          if (multi && !KNOWN_PLACEHOLDER_RE.test(rule.file)) {
            fail(
              "MAP_FILE_TEMPLATE_AMBIGUOUS",
              `${scenario.id}/${rule.id}: rule matches ${matches.length} files; file template must use {name}/{base}/{index}`,
            );
          }
          destRel = expandTemplate(rule.file, vars);
        } else {
          const dir = rule.kind === "screenshot" ? "shots" : rule.kind === "video" ? "clips" : "traces";
          destRel = `${dir}/${artifactId}${ext}`;
        }
        if (!isSafeBundlePath(destRel)) {
          fail("MAP_PATH_UNSAFE", `${scenario.id}/${rule.id}: unsafe destination path ${JSON.stringify(destRel)}`);
        }
        if (destinations.has(destRel)) {
          fail("MAP_DEST_CONFLICT", `${scenario.id}/${rule.id}: duplicate destination path ${destRel}`);
        }
        const caption = expandTemplate(rule.caption, vars);
        const artifact = {
          id: artifactId,
          kind: rule.kind,
          src: rawPath,
          file: destRel,
          caption: nonEmpty(caption) ? caption : rule.caption,
          visibility: rule.visibility ?? "internal",
          ...(rule.redacted === true ? { redacted: true } : {}),
        };
        const rawMeta = rawByPath.get(rawPath);
        compiledArtifacts.push(artifact);
        resolutionArtifacts.push({
          id: artifactId,
          rawPath,
          src: rawPath,
          file: destRel,
          kind: rule.kind,
          visibility: artifact.visibility,
          caption: artifact.caption,
          sha256: rawMeta.sha256,
          bytes: rawMeta.bytes,
        });
        scenarioIds.add(artifactId);
        generatedIds.push(artifactId);
        destinations.add(destRel);
        consumed.set(rawPath, `${scenario.id}/${rule.id}`);
      }
      rulesReport.push({
        scenarioId: scenario.id,
        ruleId: rule.id,
        match: rule.match,
        matches,
        artifacts: generatedIds,
        skipped: false,
      });
    }
    if ((scenario.result === "pass" || scenario.result === "fail") && compiledArtifacts.length === 0) {
      fail("MAP_SCENARIO_NO_ARTIFACTS", `${scenario.id}: scenario result ${scenario.result} requires at least one artifact`);
    }
    compiledScenarios.push({
      id: scenario.id,
      title: scenario.title,
      ...(nonEmpty(scenario.customerTitle) ? { customerTitle: scenario.customerTitle } : {}),
      ...(scenario.acceptance !== undefined ? { acceptance: scenario.acceptance } : {}),
      result: scenario.result,
      evidenceMode: scenario.evidenceMode,
      ...(nonEmpty(scenario.note) ? { note: scenario.note } : {}),
      steps: scenario.steps,
      expected: scenario.expected,
      actual: scenario.actual,
      artifacts: compiledArtifacts,
    });
    resolutionScenarios.push({
      id: scenario.id,
      result: scenario.result,
      evidenceMode: scenario.evidenceMode,
      artifacts: resolutionArtifacts,
    });
  }

  const explicitUnmapped = Array.isArray(mapping.unmapped) ? mapping.unmapped : [];
  const ignored = rawPaths.filter(
    (rel) => !consumed.has(rel) && explicitUnmapped.some((pattern) => globMatches(pattern, rel)),
  );
  const ignoredSet = new Set(ignored);
  const leftovers = rawPaths.filter((rel) => !consumed.has(rel) && !ignoredSet.has(rel));
  const unmappedPolicy = mapping.unmappedPolicy ?? "error";
  if (leftovers.length > 0 && unmappedPolicy !== "ignore") {
    fail(
      "MAP_UNMAPPED_RAW_FILES",
      `${leftovers.length} raw file(s) are not mapped; add mapping rules or list them in unmapped`,
      leftovers,
    );
  }
  const ignoredFiles = unmappedPolicy === "ignore" ? rawPaths.filter((rel) => !consumed.has(rel)) : ignored;

  const spec = {
    schema: VERIFY_EVIDENCE_SPEC_SCHEMA,
    changeId: mapping.changeId,
    ...(nonEmpty(mapping.bundleId) ? { bundleId: mapping.bundleId } : {}),
    ...(mapping.taskId !== undefined ? { taskId: mapping.taskId } : {}),
    ...(mapping.storyId !== undefined ? { storyId: mapping.storyId } : {}),
    title: mapping.title,
    ...(isObject(mapping.environment) ? { environment: mapping.environment } : {}),
    ...(mapping.executedAt !== undefined ? { executedAt: mapping.executedAt } : {}),
    verifier: mapping.verifier,
    verdict: mapping.verdict,
    summary: mapping.summary,
    ...(Array.isArray(mapping.checks) ? { checks: mapping.checks } : {}),
    scenarios: compiledScenarios,
    ...(Array.isArray(mapping.redactions) ? { redactions: mapping.redactions } : {}),
    ...(mapping.customerView !== undefined ? { customerView: mapping.customerView } : {}),
    repro: mapping.repro,
  };
  const resolution = {
    schema: VERIFY_EVIDENCE_MAPPING_RESOLUTION_SCHEMA,
    mappingId: mapping.mappingId,
    changeId: mapping.changeId,
    ...(nonEmpty(mappingPath) ? { mappingFile: path.basename(mappingPath) } : {}),
    verdict: mapping.verdict,
    rawFiles: rawPaths,
    rules: rulesReport,
    scenarios: resolutionScenarios,
    ignored: ignoredFiles,
    unmappedPolicy,
  };
  return { spec, resolution };
}

function classifyRawFile(rawPath) {
  const ext = path.posix.extname(rawPath).toLowerCase();
  if ([".png", ".jpg", ".jpeg", ".webp", ".gif"].includes(ext)) return "screenshot";
  if (ext === ".mp4") return "video";
  if ([".json", ".log", ".txt", ".md", ".csv"].includes(ext)) return "log";
  return "other";
}

/**
 * Generate a DRAFT managed mapping covering every raw file in the receipt.
 * Drafts are deliberately verdict=blocked / customerView.visible=false /
 * evidenceMode=mock so they cannot pass the gate until a human edits the
 * scenario semantics and flips verdict=pass.
 */
export function draftManagedMapping({ rawInfo, changeId = null, title = null } = {}) {
  const receipt = rawInfo?.receipt;
  const rawChange = String(receipt?.changeId ?? "").trim();
  if (!rawChange || rawChange.includes("/") || !isSafeBundlePath(rawChange)) {
    fail("RAW_RECEIPT_INVALID", "raw import receipt has an invalid changeId");
  }
  if (nonEmpty(changeId) && String(changeId).trim() !== rawChange) {
    fail("CHANGE_MISMATCH", `raw evidence belongs to change ${rawChange}, not ${changeId}`);
  }
  const change = rawChange;
  const rawPaths = (Array.isArray(receipt.files) ? receipt.files : []).map((f) => String(f?.path ?? "")).sort();
  if (rawPaths.length === 0) fail("RAW_RECEIPT_INVALID", "raw import receipt has no files inventory");
  const usedIds = new Set();
  const makeRule = (rawPath) => {
    const base = path.posix.basename(rawPath);
    const ext = path.posix.extname(base);
    const stem = ext ? base.slice(0, base.length - ext.length) : base;
    let root = stem.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[-._]+|[-._]+$/g, "").slice(0, 40);
    if (!root) root = "file";
    if (!/^[A-Za-z0-9]/.test(root)) root = `f-${root}`;
    let id = root;
    let n = 2;
    while (usedIds.has(id)) {
      id = `${root}-${n}`;
      n += 1;
    }
    usedIds.add(id);
    return {
      id,
      match: rawPath,
      kind: classifyRawFile(rawPath),
      caption: `${base} (draft caption)`,
      visibility: "internal",
    };
  };
  const visual = rawPaths.filter((p) => ["screenshot", "video"].includes(classifyRawFile(p)));
  const nonVisual = rawPaths.filter((p) => !["screenshot", "video"].includes(classifyRawFile(p)));
  const scenarios = [];
  if (visual.length > 0) {
    scenarios.push({
      id: "ui-flow",
      title: "UI flow evidence (draft)",
      result: "blocked",
      evidenceMode: "mock",
      note: "DRAFT: confirm the scenario semantics, evidenceMode (real/mock/mixed) and what was mocked before setting result=pass.",
      steps: ["Run the E2E scenario in CI", "Upload raw materials via the e2e-raw-evidence workflow"],
      expected: "Describe the expected user-visible behavior",
      actual: "Describe the observed behavior",
      artifacts: visual.map(makeRule),
    });
  }
  if (nonVisual.length > 0) {
    scenarios.push({
      id: "ci-outputs",
      title: "CI outputs (draft)",
      result: "blocked",
      evidenceMode: "mock",
      note: "DRAFT: confirm these CI outputs support the change before setting result=pass.",
      steps: ["Run CI checks producing reports/logs", "Upload raw materials via the e2e-raw-evidence workflow"],
      expected: "Describe the expected CI check results",
      actual: "Describe the observed CI check results",
      artifacts: nonVisual.map(makeRule),
    });
  }
  const source = isObject(receipt.source) ? receipt.source : {};
  const slug = change.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[-._]+|[-._]+$/g, "") || "change";
  return {
    schema: VERIFY_EVIDENCE_MAPPING_SCHEMA,
    mappingId: `${slug.slice(0, 48)}-ci-raw`,
    changeId: change,
    title: nonEmpty(title) ? title.trim() : `CI evidence mapping for ${change}`,
    environment: { name: "GitHub Actions" },
    verifier: "tide-verifier",
    verdict: "blocked",
    summary:
      "DRAFT mapping generated from the raw CI inventory. Edit scenarios/captions/evidenceMode/visibility/customerView, then set verdict=pass.",
    scenarios,
    customerView: { visible: false },
    repro: {
      commands: [`gh run view ${source.runId ?? "<run-id>"} --repo ${source.repository ?? "<owner/repo>"}`],
    },
    unmappedPolicy: "error",
  };
}

/**
 * List canonical managed mappings across changes in a Tide worktree, with
 * structural validity and whether a mapped bundle currently sits at the gate
 * path. This is the management read surface behind `--list-mappings`.
 */
export function listManagedMappings(workspace) {
  const wsAbs = path.resolve(workspace);
  if (!existsSync(wsAbs) || !statSync(wsAbs).isDirectory()) {
    fail("WORKSPACE_MISSING", `workspace does not exist or is not a directory: ${wsAbs}`);
  }
  const changesDir = path.join(wsAbs, "openspec", "changes");
  let names = [];
  try {
    names = readdirSync(changesDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
  } catch {
    names = [];
  }
  const mappings = [];
  for (const name of names) {
    const mapFile = path.join(changesDir, name, "notes", "verify-evidence-map.json");
    if (!existsSync(mapFile) || !statSync(mapFile).isFile()) continue;
    let doc = null;
    let parseError = null;
    let mapSha256 = null;
    try {
      const mapBytes = readFileSync(mapFile);
      mapSha256 = sha256Hex(mapBytes);
      doc = JSON.parse(mapBytes.toString("utf8"));
    } catch (err) {
      parseError = `not valid JSON: ${err?.message ?? err}`;
    }
    const structure = doc === null ? { ok: false, errors: [parseError] } : validateManagedMappingStructure(doc);
    const errors = [...structure.errors];
    if (doc && structure.ok && doc.changeId !== name) {
      errors.push(`changeId ${JSON.stringify(doc.changeId)} does not match change directory ${JSON.stringify(name)}`);
    }
    const bundleDir = path.join(changesDir, name, "notes", "verify-evidence");
    const bundleFile = path.join(bundleDir, "bundle.json");
    const mapped = existsSync(bundleFile) && statSync(bundleFile).isFile();
    const scenarios = Array.isArray(doc?.scenarios) ? doc.scenarios : [];
    const resolutionFile = path.join(bundleDir, "mapping-resolution.json");
    let resolution = null;
    if (existsSync(resolutionFile) && statSync(resolutionFile).isFile()) {
      try {
        const resDoc = JSON.parse(readFileSync(resolutionFile, "utf8"));
        if (isObject(resDoc) && resDoc.schema === VERIFY_EVIDENCE_MAPPING_RESOLUTION_SCHEMA && resDoc.changeId === name) {
          const rules = Array.isArray(resDoc.rules) ? resDoc.rules : [];
          const resolvedArtifacts = Array.isArray(resDoc.scenarios)
            ? resDoc.scenarios.reduce((n, s) => n + (Array.isArray(s?.artifacts) ? s.artifacts.length : 0), 0)
            : 0;
          resolution = {
            schema: resDoc.schema,
            mappingId: resDoc.mappingId ?? null,
            rawFiles: Array.isArray(resDoc.rawFiles) ? resDoc.rawFiles.length : 0,
            ruleCount: rules.length,
            resolvedArtifacts,
            ignored: Array.isArray(resDoc.ignored) ? resDoc.ignored.length : 0,
          };
        }
      } catch {
        resolution = null;
      }
    }
    const ruleSummaries = scenarios.map((s) => ({
      id: s?.id ?? null,
      title: s?.title ?? null,
      result: s?.result ?? null,
      evidenceMode: s?.evidenceMode ?? null,
      rules: (Array.isArray(s?.artifacts) ? s.artifacts : []).map((r) => ({
        id: r?.id ?? null,
        match: r?.match ?? null,
        kind: r?.kind ?? null,
        visibility: r?.visibility ?? "internal",
        required: r?.required !== false,
        caption: r?.caption ?? null,
      })),
    }));
    const lifecycleBase = errors.length > 0
      ? "invalid"
      : doc?.verdict === "blocked"
        ? "draft"
        : !mapped
          ? "unmapped"
          : !resolution
            ? "missing_resolution"
            : "mapped";
    // A mapping that was edited after its bundle was built (or whose bundle
    // carries no/other mapping snapshot) is stale: the bundle no longer proves
    // the current mapping. Gate/provenance already reject the mismatch; the
    // board must not label it simply "mapped".
    let stale = false;
    let staleReason = null;
    if (lifecycleBase === "mapped" && mapSha256) {
      const snapshotFile = path.join(bundleDir, "mapping-spec.json");
      if (!existsSync(snapshotFile) || !statSync(snapshotFile).isFile()) {
        stale = true;
        staleReason = "mapping_snapshot_missing";
      } else {
        try {
          if (sha256Hex(readFileSync(snapshotFile)) !== mapSha256) {
            stale = true;
            staleReason = "mapping_changed_after_map";
          }
        } catch {
          stale = true;
          staleReason = "mapping_snapshot_unreadable";
        }
      }
      if (!stale && resolution?.mappingId && doc?.mappingId && resolution.mappingId !== doc.mappingId) {
        stale = true;
        staleReason = "mapping_id_mismatch";
      }
    }
    const lifecycle = stale ? "stale" : lifecycleBase;
    mappings.push({
      path: mapFile,
      pathRel: path.relative(wsAbs, mapFile).split(path.sep).join("/"),
      schema: doc?.schema ?? null,
      mappingId: doc?.mappingId ?? null,
      changeId: doc?.changeId ?? null,
      title: doc?.title ?? null,
      verdict: doc?.verdict ?? null,
      valid: errors.length === 0,
      errors,
      lifecycle,
      customerVisible: doc?.customerView?.visible === true,
      scenarioCount: scenarios.length,
      ruleCount: scenarios.reduce((n, s) => n + (Array.isArray(s?.artifacts) ? s.artifacts.length : 0), 0),
      scenarios: ruleSummaries,
      mapped,
      resolution,
      stale,
      ...(staleReason ? { staleReason } : {}),
      ...(mapped
        ? { bundleRel: path.relative(wsAbs, bundleFile).split(path.sep).join("/") }
        : {}),
    });
  }
  return { count: mappings.length, mappings };
}

/** Validate a managed mapping document and compile it; convenience for callers. */
export function validateManagedMapping(mapping) {
  return validateManagedMappingStructure(mapping);
}