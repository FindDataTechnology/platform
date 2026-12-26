// Managed evidence mapping (verify-evidence-map/1) tests.
// Run: node --test lib/verify-evidence-mapping.test.mjs

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { EvidenceImportError, GITHUB_RAW_EVIDENCE_RECEIPT_SCHEMA } from "./github-evidence-import.js";
import { evaluateVerifyEvidenceGate } from "./verify-evidence-bundle.js";
import {
  canonicalEvidenceMappingPath,
  compileManagedMapping,
  draftManagedMapping,
  globMatches,
  listManagedMappings,
  validateManagedMappingStructure,
  VERIFY_EVIDENCE_MAPPING_SCHEMA,
} from "./verify-evidence-mapping.js";
import {
  inspectEvidenceMapping,
  mapRawEvidenceToBundle,
  resolveRawEvidence,
} from "./verify-evidence-map.js";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const MAP_CLI = path.join(REPO_ROOT, "scripts", "tide-map-evidence.mjs");
const COMMIT = "c".repeat(40);
const RUN_ID = "12345";
const CHANGE = "managed-map-change";
const tmpDirs = [];
process.on("exit", () => {
  for (const dir of tmpDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
});
function mkTmp(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

function makeRawFixture(workspace, { changeId = CHANGE } = {}) {
  const rawDir = path.join(workspace, ".tide", "evidence-raw", changeId, `github-${RUN_ID}-ci-evidence-raw`);
  const filesRoot = path.join(rawDir, "files");
  const files = {
    "e2e/screens/01.png": Buffer.from("fake-png-one"),
    "e2e/screens/02.png": Buffer.from("fake-png-two"),
    "video/demo.mp4": Buffer.from("fake-mp4-demo"),
    "report.json": Buffer.from(JSON.stringify({ ok: true, tests: 4 })),
  };
  const inventory = [];
  for (const [rel, buf] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b))) {
    const abs = path.join(filesRoot, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, buf);
    inventory.push({ path: rel, bytes: buf.length, sha256: sha256(buf) });
  }
  const receipt = {
    schema: GITHUB_RAW_EVIDENCE_RECEIPT_SCHEMA,
    kind: "raw",
    importedAt: "2026-12-26T10:00:00Z",
    changeId,
    commit: COMMIT,
    rawRoot: "files",
    files: inventory,
    source: {
      provider: "github-actions",
      repository: "o/r",
      runId: RUN_ID,
      runUrl: `https://github.com/o/r/actions/runs/${RUN_ID}`,
      workflowName: "E2E Raw Evidence",
      workflowRef: "o/r/.github/workflows/e2e-raw-evidence.yml@refs/heads/main",
      event: "push",
      headSha: COMMIT,
      headBranch: "feature/managed-map",
      runnerOs: "Linux",
      runUpdatedAt: "2026-12-26T09:02:00Z",
      artifact: { id: 456, name: "ci-evidence-raw", sizeInBytes: 1024 },
    },
  };
  fs.writeFileSync(path.join(rawDir, "import-receipt.json"), `${JSON.stringify(receipt, null, 2)}\n`);
  return { rawDir, filesRoot, receipt };
}

function baseMapping(overrides = {}) {
  return {
    schema: VERIFY_EVIDENCE_MAPPING_SCHEMA,
    mappingId: "demo-e2e-map",
    changeId: CHANGE,
    title: "Managed mapping demo",
    environment: { name: "GitHub Actions" },
    verifier: "tide-verifier",
    verdict: "pass",
    summary: "Raw CI materials mapped via managed rules.",
    scenarios: [
      {
        id: "ui-flow",
        title: "UI flow",
        result: "pass",
        evidenceMode: "mock",
        note: "Synthetic raw screenshots/video for the managed mapping pipeline.",
        steps: ["run E2E", "upload raw artifact"],
        expected: "UI flow completes",
        actual: "UI flow evidence captured",
        artifacts: [
          {
            id: "shot",
            match: "e2e/screens/*.png",
            kind: "screenshot",
            caption: "Screen {name}",
            visibility: "customer",
          },
          {
            id: "clip",
            match: "video/*.mp4",
            kind: "video",
            caption: "Demo clip",
            visibility: "customer",
            required: false,
          },
        ],
      },
      {
        id: "ci-report",
        title: "CI report",
        result: "pass",
        evidenceMode: "real",
        steps: ["run tests"],
        expected: "tests pass",
        actual: "report says ok",
        artifacts: [
          { id: "test-log", match: "report.json", kind: "log", caption: "CI report", visibility: "internal" },
        ],
      },
    ],
    customerView: {
      visible: true,
      title: "Managed mapping demo",
      summary: "Rules map raw files to verify artifacts",
      highlights: ["auto-expanded screenshots"],
      scenarioIds: ["ui-flow"],
    },
    repro: { commands: ["node scripts/tide-map-evidence.mjs --raw <raw>"] },
    unmappedPolicy: "error",
    ...overrides,
  };
}

function deactivate(draft) {
  // Drafts are blocked; activate only the semantic fields a human must confirm.
  const authored = structuredClone(draft);
  authored.verdict = "pass";
  authored.summary = "Activated managed mapping after human review of raw materials.";
  for (const scenario of authored.scenarios) {
    scenario.result = "pass";
    if (scenario.id === "ui-flow") {
      scenario.evidenceMode = "mock";
      scenario.note = "Synthetic raw CI media; confirms the managed mapping pipeline.";
      scenario.title = "UI flow";
      for (const rule of scenario.artifacts) {
        rule.visibility = rule.kind === "screenshot" || rule.kind === "video" ? "customer" : "internal";
      }
    } else {
      scenario.evidenceMode = "real";
      delete scenario.note;
      scenario.title = "CI outputs";
      scenario.actual = "CI outputs captured";
      scenario.expected = "CI outputs exist";
    }
  }
  authored.customerView = {
    visible: true,
    title: "Managed mapping demo",
    summary: "CI raw materials mapped through managed canonical mapping",
    highlights: ["Screenshots and video"],
    scenarioIds: ["ui-flow"],
  };
  return authored;
}

function expectCode(fn, code) {
  assert.throws(fn, (err) => {
    assert.ok(err instanceof EvidenceImportError, `expected EvidenceImportError, got ${err}`);
    assert.equal(err.code, code, `expected ${code}, got ${err.code}: ${err.message}`);
    return true;
  });
}

function runCli(args) {
  const out = execFileSync(process.execPath, [MAP_CLI, ...args], { encoding: "utf8" });
  return JSON.parse(out);
}

test("managed globs, compilation, optional rules, coverage and collision guards", () => {
  const workspace = mkTmp("tide-mapmgt-ws-");
  makeRawFixture(workspace);
  const rawInfo = resolveRawEvidence(path.join(workspace, ".tide", "evidence-raw", CHANGE, `github-${RUN_ID}-ci-evidence-raw`));

  assert.equal(globMatches("e2e/screens/*.png", "e2e/screens/01.png"), true);
  assert.equal(globMatches("e2e/**/*.png", "e2e/screens/deep/01.png"), true);
  assert.equal(globMatches("e2e/**/*.png", "e2e/01.png"), true);
  assert.equal(globMatches("**/*.png", "01.png"), true);
  assert.equal(globMatches("e2e/*.png", "e2e/screens/01.png"), false);

  const mapping = baseMapping();
  assert.deepEqual(validateManagedMappingStructure(mapping), { ok: true, errors: [] });
  const compiled = compileManagedMapping({ mapping, rawInfo });
  assert.equal(compiled.spec.schema, "verify-evidence-bundle-spec/1");
  const ui = compiled.spec.scenarios.find((s) => s.id === "ui-flow");
  assert.deepEqual(
    ui.artifacts.map((a) => [a.id, a.src, a.file, a.caption, a.visibility]),
    [
      ["shot-01", "e2e/screens/01.png", "shots/shot-01.png", "Screen 01", "customer"],
      ["shot-02", "e2e/screens/02.png", "shots/shot-02.png", "Screen 02", "customer"],
      ["clip", "video/demo.mp4", "clips/clip.mp4", "Demo clip", "customer"],
    ],
  );
  const report = compiled.spec.scenarios.find((s) => s.id === "ci-report");
  assert.deepEqual(report.artifacts.map((a) => [a.id, a.src, a.file]), [["test-log", "report.json", "traces/test-log.json"]]);
  assert.equal(compiled.resolution.schema, "verify-evidence-mapping-resolution/1");
  assert.equal(compiled.resolution.rawFiles.length, 4);
  assert.equal(compiled.resolution.rules.length, 3);
  assert.deepEqual(compiled.resolution.ignored, []);

  // Optional rule with zero matches is skipped; required one fails.
  const optional = structuredClone(mapping);
  optional.scenarios[0].artifacts.push({
    id: "opt",
    match: "missing/*.png",
    kind: "screenshot",
    caption: "optional",
    required: false,
  });
  const optionalCompiled = compileManagedMapping({ mapping: optional, rawInfo });
  assert.equal(optionalCompiled.resolution.rules.find((r) => r.ruleId === "opt").skipped, true);
  const requiredMissing = structuredClone(mapping);
  requiredMissing.scenarios[0].artifacts.push({
    id: "req",
    match: "missing/*.png",
    kind: "screenshot",
    caption: "required",
  });
  expectCode(() => compileManagedMapping({ mapping: requiredMissing, rawInfo }), "MAP_MATCH_EMPTY");

  // Unmapped raw files fail closed unless explicitly listed or policy relaxed.
  const partial = baseMapping();
  partial.scenarios = [partial.scenarios[0]];
  partial.customerView.scenarioIds = ["ui-flow"];
  expectCode(() => compileManagedMapping({ mapping: partial, rawInfo }), "MAP_UNMAPPED_RAW_FILES");
  const ignored = structuredClone(partial);
  ignored.unmapped = ["report.json"];
  const ignoredCompiled = compileManagedMapping({ mapping: ignored, rawInfo });
  assert.deepEqual(ignoredCompiled.resolution.ignored, ["report.json"]);
  const relaxed = structuredClone(partial);
  relaxed.unmappedPolicy = "ignore";
  assert.deepEqual(compileManagedMapping({ mapping: relaxed, rawInfo }).resolution.ignored, ["report.json"]);

  // Reusing the same raw file in two rules fails closed.
  const reused = baseMapping();
  reused.scenarios[0].artifacts.push({
    id: "shot-again",
    match: "e2e/screens/01.png",
    kind: "screenshot",
    caption: "duplicate",
  });
  expectCode(() => compileManagedMapping({ mapping: reused, rawInfo }), "MAP_RAW_FILE_REUSED");

  // Multi-match file template without a placeholder is ambiguous.
  const ambiguous = baseMapping();
  ambiguous.scenarios[0].artifacts[0].file = "shots/all.png";
  expectCode(() => compileManagedMapping({ mapping: ambiguous, rawInfo }), "MAP_FILE_TEMPLATE_AMBIGUOUS");
  const templated = baseMapping();
  templated.scenarios[0].artifacts[0].file = "shots/{name}.png";
  const templatedCompiled = compileManagedMapping({ mapping: templated, rawInfo });
  assert.deepEqual(
    templatedCompiled.spec.scenarios[0].artifacts.slice(0, 2).map((a) => a.file),
    ["shots/01.png", "shots/02.png"],
  );
});

test("draft → canonical mapping → editor activates → map without --map → gate/provenance", () => {
  const workspace = mkTmp("tide-mapmgt-ws-");
  const { rawDir } = makeRawFixture(workspace);
  const rawInfo = resolveRawEvidence(rawDir);
  const draft = draftManagedMapping({ rawInfo, changeId: CHANGE });
  assert.equal(draft.schema, VERIFY_EVIDENCE_MAPPING_SCHEMA);
  assert.equal(draft.verdict, "blocked");
  assert.equal(draft.customerView.visible, false);
  assert.equal(validateManagedMappingStructure(draft).ok, true);
  assert.equal(draft.scenarios.length, 2);
  assert.equal(draft.scenarios.reduce((n, s) => n + s.artifacts.length, 0), 4);
  assert.ok(draft.scenarios.every((s) => s.artifacts.every((r) => r.visibility === "internal")));

  const canonical = canonicalEvidenceMappingPath(workspace, CHANGE);
  fs.mkdirSync(path.dirname(canonical), { recursive: true });
  fs.writeFileSync(canonical, `${JSON.stringify(draft, null, 2)}\n`);

  // Draft compiles and can be mapped, but cannot pass the gate.
  const draftMapped = mapRawEvidenceToBundle({ raw: rawDir, workspace, expectedCommit: COMMIT });
  assert.equal(draftMapped.mappingSchema, VERIFY_EVIDENCE_MAPPING_SCHEMA);
  assert.equal(draftMapped.verdict, "blocked");
  assert.equal(draftMapped.mapPath, canonical);
  const blocked = evaluateVerifyEvidenceGate({
    workspace,
    changeId: CHANGE,
    headSha: COMMIT,
    acceptableCommits: [COMMIT],
    changedFiles: ["web/src/page.tsx"],
  });
  assert.equal(blocked.ok, false);

  // Human reviews raw files, edits the canonical mapping and activates it.
  const authored = deactivate(draft);
  fs.writeFileSync(canonical, `${JSON.stringify(authored, null, 2)}\n`);
  const checked = inspectEvidenceMapping({ raw: rawDir, workspace });
  assert.equal(checked.ok, true);
  assert.equal(checked.mode, "check");
  assert.equal(checked.mappingSchema, VERIFY_EVIDENCE_MAPPING_SCHEMA);
  assert.equal(checked.mappingId, draft.mappingId);
  assert.equal(checked.rules.length, 4);
  assert.equal(checked.scenarios.length, 2);
  assert.equal(checked.specPreview.verdict, "pass");

  const mapped = mapRawEvidenceToBundle({
    raw: rawDir,
    workspace,
    expectedCommit: COMMIT,
    replace: true,
    now: () => new Date("2026-12-26T10:30:00Z"),
  });
  assert.equal(mapped.ok, true);
  assert.equal(mapped.mappingSchema, VERIFY_EVIDENCE_MAPPING_SCHEMA);
  assert.equal(mapped.mappingId, draft.mappingId);
  assert.equal(mapped.verdict, "pass");
  assert.equal(mapped.artifacts.total, 4);
  assert.equal(mapped.bundleId, `${CHANGE}-ci-${RUN_ID}`);
  const gateDir = mapped.gatePath;
  const savedMapping = JSON.parse(fs.readFileSync(path.join(gateDir, "mapping-spec.json"), "utf8"));
  assert.equal(savedMapping.schema, VERIFY_EVIDENCE_MAPPING_SCHEMA);
  const resolution = JSON.parse(fs.readFileSync(path.join(gateDir, "mapping-resolution.json"), "utf8"));
  assert.equal(resolution.schema, "verify-evidence-mapping-resolution/1");
  assert.equal(resolution.rules.length, 4);
  assert.equal(resolution.scenarios[0].artifacts.length, 3);
  const receipt = JSON.parse(fs.readFileSync(path.join(gateDir, "import-receipt.json"), "utf8"));
  assert.equal(receipt.map.schema, VERIFY_EVIDENCE_MAPPING_SCHEMA);
  assert.equal(receipt.map.mappingId, draft.mappingId);
  assert.equal(receipt.map.resolutionSnapshot, "mapping-resolution.json");
  assert.equal(receipt.map.resolutionSha256.length, 64);
  assert.equal(receipt.mappedArtifacts.length, 4);

  const gate = evaluateVerifyEvidenceGate({
    workspace,
    changeId: CHANGE,
    headSha: COMMIT,
    acceptableCommits: [COMMIT],
    changedFiles: ["web/src/page.tsx"],
  });
  assert.equal(gate.ok, true, gate.detail);
  assert.equal(gate.status, "pass");
  assert.equal(gate.provenance, "mapped-from-raw");

  // Management read surface sees the canonical mapping + mapped bundle state.
  const listed = listManagedMappings(workspace);
  assert.equal(listed.count, 1);
  assert.equal(listed.mappings[0].pathRel, `openspec/changes/${CHANGE}/notes/verify-evidence-map.json`);
  assert.equal(listed.mappings[0].valid, true);
  assert.equal(listed.mappings[0].mapped, true);
  assert.equal(listed.mappings[0].lifecycle, "mapped");
  assert.equal(listed.mappings[0].stale, false);
  assert.equal(listed.mappings[0].mappingId, draft.mappingId);
  assert.equal(listed.mappings[0].scenarioCount, 2);
  assert.equal(listed.mappings[0].ruleCount, 4);

  // Tampering with the resolution snapshot fails provenance closed.
  fs.appendFileSync(path.join(gateDir, "mapping-resolution.json"), "\n");
  const tampered = evaluateVerifyEvidenceGate({
    workspace,
    changeId: CHANGE,
    headSha: COMMIT,
    acceptableCommits: [COMMIT],
    changedFiles: ["web/src/page.tsx"],
  });
  assert.equal(tampered.ok, false);
  assert.match(tampered.detail, /evidence provenance failed/);
  assert.ok(tampered.errors.some((e) => /mapping resolution snapshot sha256 mismatch/.test(e)));
});

test("CLI: --init-map, --check, canonical map without --map, --list-mappings", () => {
  const workspace = mkTmp("tide-mapmgt-cli-ws-");
  const { rawDir } = makeRawFixture(workspace);
  const canonical = canonicalEvidenceMappingPath(workspace, CHANGE);

  const init = runCli(["--raw", rawDir, "--init-map", canonical, "--change", CHANGE, "--title", "CLI draft"]);
  assert.equal(init.ok, true);
  assert.equal(init.mode, "init-map");
  assert.equal(init.draft, true);
  assert.equal(init.verdict, "blocked");
  assert.equal(init.rules.length, 4);
  assert.ok(fs.existsSync(canonical));

  // Overwrite protection unless --replace.
  let existsErr = null;
  try {
    runCli(["--raw", rawDir, "--init-map", canonical]);
  } catch (err) {
    existsErr = JSON.parse(String(err.stdout));
  }
  assert.equal(existsErr.ok, false);
  assert.equal(existsErr.error.code, "MAP_EXISTS");

  const checked = runCli(["--raw", rawDir, "--workspace", workspace, "--check"]);
  assert.equal(checked.ok, true);
  assert.equal(checked.mappingSchema, VERIFY_EVIDENCE_MAPPING_SCHEMA);
  assert.equal(checked.verdict, "blocked");
  assert.equal(checked.rules.length, 4);

  const draft = JSON.parse(fs.readFileSync(canonical, "utf8"));
  fs.writeFileSync(canonical, `${JSON.stringify(deactivate(draft), null, 2)}\n`);

  const mapped = runCli([
    "--raw",
    rawDir,
    "--workspace",
    workspace,
    "--expected-commit",
    COMMIT,
    "--replace",
    "--no-evidence-root",
  ]);
  assert.equal(mapped.ok, true);
  assert.equal(mapped.mode, "mapped");
  assert.equal(mapped.mappingSchema, VERIFY_EVIDENCE_MAPPING_SCHEMA);
  assert.equal(mapped.verdict, "pass");
  assert.equal(mapped.mapPath, canonical);
  assert.equal(mapped.artifacts.total, 4);

  const listed = runCli(["--list-mappings", "--workspace", workspace]);
  assert.equal(listed.ok, true);
  assert.equal(listed.mode, "list-mappings");
  assert.equal(listed.count, 1);
  assert.equal(listed.mappings[0].valid, true);
  assert.equal(listed.mappings[0].mapped, true);
  assert.equal(listed.mappings[0].lifecycle, "mapped");
  assert.equal(listed.mappings[0].stale, false);

  // Editing the canonical mapping after mapping makes the persisted bundle
  // stale until it is mapped again (the board must not call this "mapped").
  const edited = JSON.parse(fs.readFileSync(canonical, "utf8"));
  edited.summary = `${edited.summary} (edited after mapping)`;
  fs.writeFileSync(canonical, `${JSON.stringify(edited, null, 2)}\n`);
  const stale = runCli(["--list-mappings", "--workspace", workspace]);
  assert.equal(stale.ok, true);
  assert.equal(stale.mappings[0].lifecycle, "stale");
  assert.equal(stale.mappings[0].stale, true);
  assert.equal(stale.mappings[0].staleReason, "mapping_changed_after_map");
  assert.equal(stale.mappings[0].mapped, true);

  const remapped = runCli([
    "--raw",
    rawDir,
    "--workspace",
    workspace,
    "--expected-commit",
    COMMIT,
    "--replace",
    "--no-evidence-root",
  ]);
  assert.equal(remapped.ok, true);
  const freshListed = runCli(["--list-mappings", "--workspace", workspace]);
  assert.equal(freshListed.mappings[0].lifecycle, "mapped");
  assert.equal(freshListed.mappings[0].stale, false);
});