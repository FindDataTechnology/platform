// ── Tide-side mapper: raw CI evidence → verify-evidence-bundle/1 ─────────────
//
// Decoupling contract:
//   · CI (GitHub Actions) only produces RAW materials (screenshots/videos/logs/
//     test reports + run metadata) via scripts/tide-import-raw-evidence.mjs;
//   · this module owns the Tide-side mapping: it reads the raw import receipt,
//     re-verifies every raw file's sha256/bytes, resolves a Tide-owned mapping
//     spec (schema verify-evidence-bundle-spec/1, artifact `src` relative to
//     the raw root), pins commit/ciRunId/environment.ci from the raw receipt,
//     builds verify-evidence-bundle/1, and installs it atomically to the gate
//     path + FACET evidence root.
//
// The mapping spec is authored/owned by the verify side — CI never needs to
// know Tide's verify schema, verdict or customer-view semantics.

import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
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
import {
  EvidenceImportError,
  GITHUB_RAW_EVIDENCE_RECEIPT_SCHEMA,
  installEvidenceTree,
  safeEvidenceDirName,
} from "./github-evidence-import.js";
import {
  buildBundleFromSpec,
  isSafeBundlePath,
  sha256Hex,
  VERIFY_EVIDENCE_MAP_RECEIPT_SCHEMA,
  VERIFY_EVIDENCE_MAP_SPEC_SNAPSHOT,
  VERIFY_EVIDENCE_MAPPING_RESOLUTION_SNAPSHOT,
  VERIFY_EVIDENCE_MAPPING_SCHEMA,
  VERIFY_EVIDENCE_RAW_RECEIPT_SNAPSHOT,
  VERIFY_EVIDENCE_SPEC_SCHEMA,
} from "./verify-evidence-bundle.js";
import { canonicalEvidenceMappingPath, compileManagedMapping } from "./verify-evidence-mapping.js";

export { VERIFY_EVIDENCE_MAP_RECEIPT_SCHEMA, VERIFY_EVIDENCE_MAPPING_SCHEMA };
export const VERIFY_EVIDENCE_MAP_SPEC_SCHEMA = VERIFY_EVIDENCE_SPEC_SCHEMA;

function fail(code, message, details = []) {
  throw new EvidenceImportError(code, message, details);
}

const isObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const nonEmpty = (v) => typeof v === "string" && v.trim().length > 0;

function normSha(v) {
  const s = String(v ?? "").trim().toLowerCase();
  return /^[0-9a-f]{7,40}$/.test(s) ? s : null;
}

function commitMatches(pinned, candidate) {
  const p = String(pinned ?? "").trim().toLowerCase();
  const c = String(candidate ?? "").trim().toLowerCase();
  if (!p || !c) return false;
  return c === p || c.startsWith(p) || p.startsWith(c);
}

function gitHeadOf(workspace) {
  try {
    const out = execFileSync("git", ["-C", workspace, "rev-parse", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim().toLowerCase();
    return /^[0-9a-f]{40}$/.test(out) ? out : null;
  } catch {
    return null;
  }
}

function walkRawFiles(dir) {
  const rootAbs = path.resolve(dir);
  const out = [];
  const walk = (cur) => {
    const names = readdirSync(cur).sort();
    for (const name of names) {
      const abs = path.join(cur, name);
      const st = lstatSync(abs);
      if (st.isSymbolicLink()) fail("RAW_FILES_UNSAFE", `raw evidence contains symlink ${abs}`);
      if (st.isDirectory()) walk(abs);
      else if (st.isFile()) out.push({ abs, rel: path.relative(rootAbs, abs).split(path.sep).join("/") });
    }
  };
  walk(rootAbs);
  return out;
}

export function resolveRawEvidence(rawInput) {
  if (!nonEmpty(rawInput)) fail("RAW_REQUIRED", "--raw <raw-dir-or-receipt.json> is required");
  const abs = path.resolve(rawInput);
  if (!existsSync(abs)) fail("RAW_NOT_FOUND", `raw evidence path not found: ${abs}`);
  const isDir = statSync(abs).isDirectory();
  let rawDir = isDir ? abs : path.dirname(abs);
  let receiptPath = isDir ? path.join(abs, "import-receipt.json") : abs;
  if (!existsSync(receiptPath) || !statSync(receiptPath).isFile()) {
    // Also accept the raw files root (e.g. <rawDir>/files) by looking for the
    // receipt in its parent import directory.
    const parentReceipt = isDir ? path.join(path.dirname(abs), "import-receipt.json") : null;
    if (parentReceipt && existsSync(parentReceipt) && statSync(parentReceipt).isFile()) {
      rawDir = path.dirname(abs);
      receiptPath = parentReceipt;
    } else {
      fail("RAW_RECEIPT_NOT_FOUND", `raw import receipt not found: ${receiptPath}`);
    }
  }
  let receipt;
  try {
    receipt = JSON.parse(readFileSync(receiptPath, "utf8"));
  } catch (err) {
    fail("RAW_RECEIPT_INVALID", `raw import receipt is not valid JSON: ${err?.message ?? err}`);
  }
  if (receipt?.schema !== GITHUB_RAW_EVIDENCE_RECEIPT_SCHEMA) {
    fail(
      "RAW_RECEIPT_INVALID",
      `raw import receipt schema must be ${GITHUB_RAW_EVIDENCE_RECEIPT_SCHEMA} (got ${JSON.stringify(receipt?.schema ?? null)})`,
    );
  }
  const rawRootRel = String(receipt.rawRoot ?? "files");
  if (!isSafeBundlePath(rawRootRel) || path.isAbsolute(rawRootRel)) {
    fail("RAW_RECEIPT_INVALID", `raw receipt has unsafe rawRoot ${JSON.stringify(rawRootRel)}`);
  }
  const rawRoot = path.resolve(rawDir, rawRootRel);
  if (rawRoot !== rawDir && !rawRoot.startsWith(rawDir + path.sep)) {
    fail("RAW_RECEIPT_INVALID", `raw root escapes import directory: ${rawRootRel}`);
  }
  if (!existsSync(rawRoot) || !statSync(rawRoot).isDirectory()) {
    fail("RAW_NOT_FOUND", `raw evidence files directory missing: ${rawRoot}`);
  }
  const listed = Array.isArray(receipt.files) ? receipt.files : [];
  if (listed.length === 0) fail("RAW_RECEIPT_INVALID", "raw import receipt has no files inventory");
  const actual = walkRawFiles(rawRoot);
  const actualMap = new Map(actual.map((f) => [f.rel, f]));
  if (actual.length !== listed.length) {
    fail("RAW_FILES_MISMATCH", `raw files changed after import (receipt=${listed.length}, disk=${actual.length})`);
  }
  const errors = [];
  for (const entry of listed) {
    const rel = String(entry?.path ?? "");
    if (!nonEmpty(rel) || !isSafeBundlePath(rel)) {
      fail("RAW_RECEIPT_INVALID", `raw receipt has unsafe file path ${JSON.stringify(rel)}`);
    }
    const file = actualMap.get(rel);
    if (!file) {
      errors.push(`missing ${rel}`);
      continue;
    }
    const buf = readFileSync(file.abs);
    if (Number.isInteger(entry.bytes) && buf.length !== entry.bytes) {
      errors.push(`${rel}: bytes changed (receipt ${entry.bytes}, disk ${buf.length})`);
    }
    if (sha256Hex(buf) !== String(entry.sha256 ?? "").toLowerCase()) {
      errors.push(`${rel}: sha256 mismatch`);
    }
    actualMap.delete(rel);
  }
  if (actualMap.size > 0) errors.push(`unlisted raw files: ${[...actualMap.keys()].join(", ")}`);
  if (errors.length > 0) {
    fail("RAW_INTEGRITY_FAILED", "raw evidence files do not match the import receipt inventory", errors);
  }
  return {
    rawDir,
    rawRoot,
    receiptPath,
    receipt,
    receiptSha256: sha256Hex(readFileSync(receiptPath)),
  };
}

function resolveMapPath(rawRoot, rawPath, where) {
  const src = String(rawPath ?? "").trim();
  if (!src || path.isAbsolute(src) || !isSafeBundlePath(src)) {
    fail("MAP_PATH_UNSAFE", `${where}: artifact src must be a safe path relative to the raw root (got ${JSON.stringify(src)})`);
  }
  const abs = path.resolve(rawRoot, src);
  if (abs !== rawRoot && !abs.startsWith(rawRoot + path.sep)) {
    fail("MAP_PATH_UNSAFE", `${where}: artifact src escapes the raw root: ${src}`);
  }
  if (!existsSync(abs) || !statSync(abs).isFile()) {
    fail("MAP_ARTIFACT_MISSING", `${where}: raw artifact not found: ${src}`);
  }
  return abs;
}

function summarizeBundleArtifacts(bundle) {
  const counts = { screenshot: 0, video: 0, trace: 0, log: 0, doc: 0, other: 0, total: 0 };
  for (const scenario of Array.isArray(bundle.scenarios) ? bundle.scenarios : []) {
    for (const artifact of Array.isArray(scenario?.artifacts) ? scenario.artifacts : []) {
      if (Object.hasOwn(counts, artifact?.kind)) counts[artifact.kind] += 1;
      else counts.other += 1;
      counts.total += 1;
    }
  }
  return counts;
}

/**
 * Map imported raw GitHub materials to verify-evidence-bundle/1 and install
 * the result at the Tide gate path (+ optional FACET evidence root).
 */
export function mapRawEvidenceToBundle({
  raw,
  mapPath = null,
  workspace,
  evidenceRoot = null,
  changeId = null,
  bundleId = null,
  taskId = null,
  expectedCommit = null,
  replace = false,
  now = () => new Date(),
} = {}) {
  if (!nonEmpty(workspace)) fail("WORKSPACE_REQUIRED", "--workspace <dir> is required");
  const workspaceAbs = path.resolve(workspace);
  if (!existsSync(workspaceAbs) || !statSync(workspaceAbs).isDirectory()) {
    fail("WORKSPACE_MISSING", `workspace does not exist or is not a directory: ${workspaceAbs}`);
  }
  const rawInfo = resolveRawEvidence(raw);
  const { receipt, rawRoot } = rawInfo;
  const rawChange = String(receipt.changeId ?? "").trim();
  if (!rawChange || rawChange.includes("/") || !isSafeBundlePath(rawChange)) {
    fail("RAW_RECEIPT_INVALID", "raw import receipt has an invalid changeId");
  }
  if (nonEmpty(changeId) && String(changeId).trim() !== rawChange) {
    fail("CHANGE_MISMATCH", `raw evidence belongs to change ${rawChange}, not ${changeId}`);
  }
  const change = rawChange;
  const source = isObject(receipt.source) ? receipt.source : {};
  const runId = String(source.runId ?? "").trim();
  if (!/^\d+$/.test(runId)) fail("RAW_RECEIPT_INVALID", "raw import receipt has an invalid GitHub run id");
  const commit = normSha(receipt.commit);
  if (!commit) fail("RAW_RECEIPT_INVALID", "raw import receipt has no pinned commit");
  const tested = Array.isArray(source.testedCommits) ? source.testedCommits : [];
  if (tested.length > 0 && !tested.some((c) => commitMatches(commit, c))) {
    fail("RAW_RECEIPT_INVALID", `raw receipt commit ${commit} is not among tested commits`);
  }
  const expected = normSha(expectedCommit) || gitHeadOf(workspaceAbs);
  if (!expected) {
    fail("EXPECTED_COMMIT_REQUIRED", "cannot determine workspace HEAD; pass --expected-commit or use a git worktree");
  }
  if (!commitMatches(commit, expected)) {
    fail(
      "WORKSPACE_COMMIT_MISMATCH",
      `raw evidence commit=${commit} does not match expected workspace commit ${expected}`,
      ["checkout the tested commit in the Tide worktree or pass --expected-commit explicitly"],
    );
  }

  let resolvedMapPath = mapPath;
  if (!nonEmpty(resolvedMapPath)) {
    const canonical = canonicalEvidenceMappingPath(workspaceAbs, change);
    if (existsSync(canonical) && statSync(canonical).isFile()) {
      resolvedMapPath = canonical;
    } else {
      fail(
        "MAP_REQUIRED",
        `--map <mapping.json> is required (no canonical managed mapping at ${path.relative(workspaceAbs, canonical)})`,
      );
    }
  }
  const mapAbs = path.resolve(resolvedMapPath);
  if (!existsSync(mapAbs) || !statSync(mapAbs).isFile()) {
    fail("MAP_NOT_FOUND", `mapping spec not found: ${mapAbs}`);
  }
  let mapDoc;
  try {
    mapDoc = JSON.parse(readFileSync(mapAbs, "utf8"));
  } catch (err) {
    fail("MAP_INVALID", `mapping spec is not valid JSON: ${err?.message ?? err}`);
  }
  let map = mapDoc;
  let resolution = null;
  if (mapDoc?.schema === VERIFY_EVIDENCE_MAPPING_SCHEMA) {
    if (mapDoc.changeId !== change) {
      fail("MAP_CHANGE_MISMATCH", `mapping changeId=${JSON.stringify(mapDoc.changeId)} does not match raw change ${change}`);
    }
    const compiled = compileManagedMapping({ mapping: mapDoc, rawInfo, mappingPath: mapAbs, expectedChangeId: change });
    map = compiled.spec;
    resolution = compiled.resolution;
  } else if (mapDoc?.schema !== VERIFY_EVIDENCE_MAP_SPEC_SCHEMA) {
    fail(
      "MAP_INVALID",
      `mapping schema must be ${VERIFY_EVIDENCE_MAP_SPEC_SCHEMA} or ${VERIFY_EVIDENCE_MAPPING_SCHEMA} (got ${JSON.stringify(mapDoc?.schema ?? null)})`,
    );
  }
  if (map.changeId !== change) {
    fail("MAP_CHANGE_MISMATCH", `mapping spec changeId=${JSON.stringify(map.changeId)} does not match raw change ${change}`);
  }
  const rawInventory = new Map(
    (Array.isArray(receipt.files) ? receipt.files : []).map((f) => [String(f?.path ?? ""), f]),
  );
  const rawArtifactByKey = new Map();
  const scenarios = (Array.isArray(map.scenarios) ? map.scenarios : []).map((scenario) => ({
    ...scenario,
    artifacts: (Array.isArray(scenario?.artifacts) ? scenario.artifacts : []).map((artifact) => {
      const where = `${scenario?.id ?? "?"}/${artifact?.id ?? "?"}`;
      const srcAbs = resolveMapPath(rawRoot, artifact?.src, where);
      const rawRel = path.relative(rawRoot, srcAbs).split(path.sep).join("/");
      if (!isSafeBundlePath(rawRel)) fail("MAP_PATH_UNSAFE", `${where}: raw path is unsafe: ${rawRel}`);
      const inv = rawInventory.get(rawRel);
      if (!inv) fail("RAW_ARTIFACT_MISMATCH", `${where}: raw receipt inventory missing ${rawRel}`);
      rawArtifactByKey.set(`${scenario?.id}/${artifact?.id}`, {
        rawPath: rawRel,
        sha256: String(inv.sha256 ?? "").toLowerCase(),
        bytes: Number(inv.bytes),
      });
      return { ...artifact, src: srcAbs };
    }),
  }));
  const mapEnv = isObject(map.environment) ? map.environment : {};
  const environment = {
    ...mapEnv,
    name: nonEmpty(mapEnv.name) ? mapEnv.name : "GitHub Actions",
    kind: "ci",
    platform: mapEnv.platform !== undefined ? mapEnv.platform : (source.runnerOs ?? null),
    ci: {
      provider: "github",
      repository: source.repository ?? null,
      workflow: source.workflowName ?? null,
      workflowRef: source.workflowRef ?? null,
      event: source.event ?? null,
      runId,
      runUrl: source.runUrl ?? null,
      artifactName: source.artifact?.name ?? null,
      headSha: source.headSha ?? null,
      testedSha: commit,
    },
  };
  const finalBundleId = nonEmpty(bundleId)
    ? bundleId
    : nonEmpty(map.bundleId)
      ? map.bundleId
      : `${change}-ci-${runId}`;
  safeEvidenceDirName(finalBundleId); // fail early on unsafe bundle ids
  const finalTaskId = nonEmpty(taskId) ? taskId : map.taskId;
  const executedAt =
    nonEmpty(map.executedAt)
      ? map.executedAt
      : nonEmpty(source.runUpdatedAt)
        ? source.runUpdatedAt
        : nonEmpty(source.runStartedAt)
          ? source.runStartedAt
          : receipt.importedAt || now().toISOString();
  const enriched = {
    ...map,
    schema: VERIFY_EVIDENCE_MAP_SPEC_SCHEMA,
    bundleId: finalBundleId,
    changeId: change,
    ...(nonEmpty(finalTaskId) ? { taskId: finalTaskId } : {}),
    commit,
    branch: nonEmpty(source.headBranch) ? source.headBranch : (map.branch ?? null),
    ciRunId: runId,
    executedAt,
    verifier: nonEmpty(map.verifier) ? map.verifier : "tide-evidence-mapper",
    environment,
    scenarios,
  };

  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "tide-evidence-map-"));
  try {
    const specPath = path.join(tempRoot, "spec.json");
    fsWrite(specPath, `${JSON.stringify(enriched, null, 2)}\n`);
    const stage = path.join(tempRoot, "bundle");
    let built;
    try {
      built = buildBundleFromSpec({ specPath, outDir: stage });
    } catch (err) {
      fail("BUNDLE_BUILD_FAILED", `failed to build verify bundle from raw materials: ${err?.message ?? err}`);
    }
    const bundle = built.bundle;
    const mappedArtifacts = [];
    for (const scenario of bundle.scenarios) {
      for (const artifact of scenario.artifacts ?? []) {
        const key = `${scenario.id}/${artifact.id}`;
        const rawMeta = rawArtifactByKey.get(key);
        if (!rawMeta) fail("BUNDLE_BUILD_FAILED", `mapped artifact ${key} has no raw provenance entry`);
        if (rawMeta.sha256 !== String(artifact.sha256).toLowerCase() || rawMeta.bytes !== Number(artifact.bytes)) {
          fail("RAW_ARTIFACT_MISMATCH", `mapped artifact ${key} does not match raw receipt inventory bytes`);
        }
        mappedArtifacts.push({
          scenarioId: scenario.id,
          artifactId: artifact.id,
          bundlePath: artifact.path,
          rawPath: rawMeta.rawPath,
          sha256: artifact.sha256,
          bytes: artifact.bytes,
        });
      }
    }
    const rawReceiptBytes = readFileSync(rawInfo.receiptPath);
    const rawReceiptSha256 = sha256Hex(rawReceiptBytes);
    if (rawInfo.receiptSha256 && rawInfo.receiptSha256 !== rawReceiptSha256) {
      fail("RAW_INTEGRITY_FAILED", "raw import receipt changed while mapping");
    }
    const mapBytes = readFileSync(mapAbs);
    const mapSha256 = sha256Hex(mapBytes);
    writeFileSync(path.join(stage, VERIFY_EVIDENCE_RAW_RECEIPT_SNAPSHOT), rawReceiptBytes);
    writeFileSync(path.join(stage, VERIFY_EVIDENCE_MAP_SPEC_SNAPSHOT), mapBytes);
    let resolutionSha256 = null;
    if (resolution) {
      const resolutionBytes = Buffer.from(`${JSON.stringify(resolution, null, 2)}\n`);
      resolutionSha256 = sha256Hex(resolutionBytes);
      writeFileSync(path.join(stage, VERIFY_EVIDENCE_MAPPING_RESOLUTION_SNAPSHOT), resolutionBytes);
    }
    const bundleSha256 = sha256Hex(readFileSync(path.join(stage, "bundle.json")));
    const mappedAt = now().toISOString();
    const gateDir = path.join(workspaceAbs, "openspec", "changes", change, "notes", "verify-evidence");
    const dests = [{ label: "gate", dir: gateDir }];
    let evidenceDir = null;
    if (nonEmpty(evidenceRoot)) {
      const rootAbs = path.resolve(evidenceRoot);
      evidenceDir = path.join(rootAbs, safeEvidenceDirName(bundle.bundleId));
      if (path.resolve(evidenceDir) !== path.resolve(gateDir)) {
        dests.push({ label: "evidence", dir: evidenceDir });
      }
    }
    const receiptBase = {
      schema: VERIFY_EVIDENCE_MAP_RECEIPT_SCHEMA,
      kind: "verify-evidence-mapped-from-raw",
      mappedAt,
      source: {
        provider: "github-actions",
        repository: source.repository ?? null,
        runId,
        runUrl: source.runUrl ?? null,
        workflowName: source.workflowName ?? null,
        workflowPath: source.workflowPath ?? null,
        event: source.event ?? null,
        headSha: source.headSha ?? null,
        headBranch: source.headBranch ?? null,
        testedCommits: tested,
        artifact: source.artifact ?? null,
        raw: {
          rawDir: rawInfo.rawDir,
          receiptPath: rawInfo.receiptPath,
          receiptSha256: rawReceiptSha256,
          snapshot: VERIFY_EVIDENCE_RAW_RECEIPT_SNAPSHOT,
          files: Array.isArray(receipt.files) ? receipt.files.length : 0,
        },
      },
      map: {
        path: mapAbs,
        sha256: mapSha256,
        snapshot: VERIFY_EVIDENCE_MAP_SPEC_SNAPSHOT,
        schema: mapDoc.schema,
        ...(nonEmpty(mapDoc.mappingId) ? { mappingId: mapDoc.mappingId } : {}),
        ...(resolution
          ? { resolutionSnapshot: VERIFY_EVIDENCE_MAPPING_RESOLUTION_SNAPSHOT, resolutionSha256 }
          : {}),
      },
      bundle: {
        bundleId: bundle.bundleId,
        changeId: bundle.changeId,
        title: bundle.title,
        commit: bundle.commit,
        ciRunId: bundle.ciRunId,
        verdict: bundle.verdict,
        sha256: bundleSha256,
      },
      mappedArtifacts,
      tool: "tide-map-evidence",
    };
    const installed = installEvidenceTree({
      sourceDir: stage,
      dests,
      replace: replace === true,
      makeReceipt: (items) => ({
        ...receiptBase,
        destinations: items.map((item) => ({ label: item.label, path: item.dir })),
      }),
    });
    const gatePlan = installed.find((p) => p.label === "gate");
    const evidencePlan = installed.find((p) => p.label === "evidence");
    return {
      ok: true,
      mode: "mapped",
      bundleId: bundle.bundleId,
      changeId: bundle.changeId,
      title: bundle.title,
      commit: bundle.commit,
      ciRunId: bundle.ciRunId,
      verdict: bundle.verdict,
      source: {
        repository: source.repository ?? null,
        runId,
        runUrl: source.runUrl ?? null,
        workflowName: source.workflowName ?? null,
        artifactName: source.artifact?.name ?? null,
      },
      rawDir: rawInfo.rawDir,
      mapPath: mapAbs,
      mappingSchema: mapDoc.schema,
      ...(nonEmpty(mapDoc.mappingId) ? { mappingId: mapDoc.mappingId } : {}),
      gatePath: gatePlan?.dir ?? gateDir,
      evidencePath: evidenceDir,
      reused: {
        gate: gatePlan?.reused === true,
        evidence: evidencePlan ? evidencePlan.reused === true : Boolean(evidenceDir && gatePlan?.reused === true),
      },
      artifacts: summarizeBundleArtifacts(bundle),
      mappedAt,
    };
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

function fsWrite(file, content) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

/**
 * Dry-run a mapping against raw materials without building/writing a bundle.
 * Supports both managed mappings (verify-evidence-map/1) and legacy explicit
 * specs (verify-evidence-bundle-spec/1).
 */
export function inspectEvidenceMapping({ raw, mapPath = null, workspace = null, changeId = null } = {}) {
  const rawInfo = resolveRawEvidence(raw);
  const { receipt, rawRoot } = rawInfo;
  const rawChange = String(receipt.changeId ?? "").trim();
  if (!rawChange || rawChange.includes("/") || !isSafeBundlePath(rawChange)) {
    fail("RAW_RECEIPT_INVALID", "raw import receipt has an invalid changeId");
  }
  if (nonEmpty(changeId) && String(changeId).trim() !== rawChange) {
    fail("CHANGE_MISMATCH", `raw evidence belongs to change ${rawChange}, not ${changeId}`);
  }
  const change = rawChange;
  let resolved = mapPath;
  if (!nonEmpty(resolved)) {
    if (!nonEmpty(workspace)) {
      fail("MAP_REQUIRED", "--map <mapping.json> is required when --workspace is not provided");
    }
    resolved = canonicalEvidenceMappingPath(workspace, change);
  }
  const mapAbs = path.resolve(resolved);
  if (!existsSync(mapAbs) || !statSync(mapAbs).isFile()) {
    fail("MAP_NOT_FOUND", `mapping spec not found: ${mapAbs}`);
  }
  let doc;
  try {
    doc = JSON.parse(readFileSync(mapAbs, "utf8"));
  } catch (err) {
    fail("MAP_INVALID", `mapping spec is not valid JSON: ${err?.message ?? err}`);
  }
  const rawFiles = (Array.isArray(receipt.files) ? receipt.files : []).map((f) => String(f?.path ?? "")).sort();
  if (doc?.schema === VERIFY_EVIDENCE_MAPPING_SCHEMA) {
    if (doc.changeId !== change) {
      fail("MAP_CHANGE_MISMATCH", `mapping changeId=${JSON.stringify(doc.changeId)} does not match raw change ${change}`);
    }
    const compiled = compileManagedMapping({ mapping: doc, rawInfo, mappingPath: mapAbs, expectedChangeId: change });
    return {
      ok: true,
      mode: "check",
      mappingPath: mapAbs,
      mappingSchema: doc.schema,
      mappingId: doc.mappingId,
      changeId: doc.changeId,
      verdict: doc.verdict,
      rawFiles: rawFiles.length,
      rules: compiled.resolution.rules,
      ignored: compiled.resolution.ignored,
      scenarios: compiled.resolution.scenarios,
      specPreview: compiled.spec,
    };
  }
  if (doc?.schema === VERIFY_EVIDENCE_MAP_SPEC_SCHEMA) {
    if (doc.changeId !== change) {
      fail("MAP_CHANGE_MISMATCH", `mapping spec changeId=${JSON.stringify(doc.changeId)} does not match raw change ${change}`);
    }
    const mappedRaw = [];
    const scenarios = Array.isArray(doc.scenarios) ? doc.scenarios : [];
    for (const scenario of scenarios) {
      for (const artifact of Array.isArray(scenario?.artifacts) ? scenario.artifacts : []) {
        const where = `${scenario?.id ?? "?"}/${artifact?.id ?? "?"}`;
        const srcAbs = resolveMapPath(rawRoot, artifact?.src, where);
        mappedRaw.push(path.relative(rawRoot, srcAbs).split(path.sep).join("/"));
      }
    }
    const mappedSet = new Set(mappedRaw);
    return {
      ok: true,
      mode: "check",
      mappingPath: mapAbs,
      mappingSchema: doc.schema,
      mappingId: null,
      changeId: doc.changeId,
      verdict: doc.verdict,
      rawFiles: rawFiles.length,
      artifacts: mappedRaw.length,
      unreferencedRawFiles: rawFiles.filter((rel) => !mappedSet.has(rel)),
      note: "legacy explicit verify-evidence-bundle-spec/1 mapping; use map mode to produce a bundle",
    };
  }
  fail(
    "MAP_INVALID",
    `mapping schema must be ${VERIFY_EVIDENCE_MAPPING_SCHEMA} or ${VERIFY_EVIDENCE_MAP_SPEC_SCHEMA} (got ${JSON.stringify(doc?.schema ?? null)})`,
  );
}
