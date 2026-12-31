// biome-ignore-all lint/suspicious/noThenProperty: blueprint acceptance fixtures use given/when/then
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  applyVerifyEvidenceGateCheck,
  buildBundleFromSpec,
  evaluateVerifyEvidenceGate,
  parseAcceptanceRefs,
  validateVerifyEvidenceBundle,
} from "./verify-evidence-bundle.js";
import { evidenceFromGate, storyVerdict } from "./story-verdict.js";

const HEAD = "a".repeat(40);
const AT = "2026-12-29T08:00:00.000Z";

function makeBundle(ws, { storyId = "us-alpha", acceptance = ["us-alpha.A1"], scenarioId = "ci-flow" } = {}) {
  const raw = path.join(ws, "raw.log");
  writeFileSync(raw, "ci log line\n");
  const specPath = path.join(ws, "spec.json");
  const spec = {
    schema: "verify-evidence-bundle-spec/1",
    bundleId: "ci-evidence-test",
    changeId: "change-ci",
    ...(storyId ? { storyId } : {}),
    title: "CI evidence test",
    commit: HEAD,
    environment: { kind: "local", name: "ci-mapping-fixture", runner: "github-actions" },
    executedAt: AT,
    verifier: "github-actions/ci",
    verdict: "pass",
    summary: "mapped CI scenario",
    scenarios: [{
      id: scenarioId,
      title: "CI flow",
      ...(acceptance !== undefined ? { acceptance } : {}),
      result: "pass",
      evidenceMode: "real",
      steps: ["run flow"],
      expected: "flow passes",
      actual: "flow passed",
      artifacts: [{ id: "log", kind: "log", src: "raw.log", caption: "CI log", visibility: "internal" }],
    }],
    repro: { commands: ["echo rerun"] },
  };
  writeFileSync(specPath, JSON.stringify(spec, null, 2));
  const outDir = path.join(ws, "bundle");
  buildBundleFromSpec({ specPath, outDir });
  return { spec, outDir, specPath };
}

test("parseAcceptanceRefs supports explicit and storyId-relative refs", () => {
  const explicit = parseAcceptanceRefs(["us-alpha.A1", "us-beta.A2"]);
  assert.equal(explicit.ok, true);
  assert.deepEqual(explicit.refs, [{ storyId: "us-alpha", scenarioId: "A1" }, { storyId: "us-beta", scenarioId: "A2" }]);
  const relative = parseAcceptanceRefs("A1", { storyId: "us-alpha" });
  assert.equal(relative.ok, true);
  assert.deepEqual(relative.refs, [{ storyId: "us-alpha", scenarioId: "A1" }]);
  assert.equal(parseAcceptanceRefs("A1").ok, false);
  assert.equal(parseAcceptanceRefs([""]).ok, false);
});

test("bundle validation rejects malformed acceptance refs instead of silently ignoring them", () => {
  {
    const validation = validateVerifyEvidenceBundle({
      schema: "verify-evidence-bundle/1",
      bundleId: "bad",
      changeId: "change-ci",
      title: "bad",
      commit: HEAD,
      environment: { kind: "local", name: "test-env" },
      executedAt: AT,
      verifier: "github-actions/ci",
      verdict: "pass",
      summary: "x",
      scenarios: [{
        id: "ci-flow", title: "CI flow", acceptance: ["A1"], result: "pass", evidenceMode: "real",
        steps: ["s"], expected: "e", actual: "a",
        artifacts: [{ id: "log", kind: "log", path: "raw.log", sha256: "0".repeat(64), bytes: 1 }],
      }],
      repro: { commands: ["echo rerun"] },
    });
    assert.equal(validation.ok, false);
    assert.ok(validation.errors.some((e) => e.includes("acceptance[0]")));
  }
});

test("passing CI bundle scenarios become story evidence and can verify a story", () => {
  const ws = mkdtempSync(path.join(tmpdir(), "tide-ci-bundle-"));
  try {
    const { outDir } = makeBundle(ws, { acceptance: ["us-alpha.A1"] });
    const bundlePath = path.join(outDir, "bundle.json");
    const evaluation = evaluateVerifyEvidenceGate({
      workspace: ws,
      changeId: "change-ci",
      headSha: HEAD,
      changedFiles: ["lib/x.js"], // non-UI: no customer view requirement
      bundlePath,
    });
    assert.equal(evaluation.ok, true, evaluation.detail);
    assert.deepEqual(evaluation.storyEvidence, [{
      storyId: "us-alpha",
      scenarioId: "A1",
      bundleScenarioId: "ci-flow",
      path: path.relative(ws, bundlePath),
      at: AT,
    }]);
    const gate = applyVerifyEvidenceGateCheck({
      ok: true, verdict: "pass", settledAt: AT,
      checks: [
        { id: "file-whitelist", status: "pass" },
        { id: "ci", status: "pass" },
        { id: "acceptance", status: "pass" },
        { id: "openspec", status: "pass" },
      ],
      missing: [],
    }, evaluation);
    assert.equal(gate.verdict, "pass");
    assert.equal(gate.checks.find((c) => c.id === "verify-evidence-bundle").evidence.storyEvidence.length, 1);

    const evidence = evidenceFromGate("change-ci", gate);
    assert.equal(evidence.length, 1);
    assert.equal(evidence[0].storyId, "us-alpha");
    assert.equal(evidence[0].scenarioId, "A1");
    assert.equal(evidence[0].kind, "verify-evidence-bundle");
    assert.equal(evidence[0].at, AT);

    const story = {
      id: "us-alpha",
      status: "ready",
      links: { changes: ["change-ci"] },
      acceptance: [{ id: "A1", given: "g", when: "w", then: "t" }],
    };
    const verdict = storyVerdict(story, {
      changes: [{ changeId: "change-ci", gate, reviewVerdict: "pass" }],
      evidence,
      criteriaUpdatedAt: "2026-12-01",
    });
    assert.equal(verdict.verdict, "verified", JSON.stringify(verdict.reasons));
  } finally { rmSync(ws, { recursive: true, force: true }); }
});

test("a bundle scenario without acceptance coverage produces no story evidence", () => {
  const ws = mkdtempSync(path.join(tmpdir(), "tide-ci-bundle-unmapped-"));
  try {
    const { outDir: built } = makeBundle(ws, { acceptance: [] });
    const evaluation = evaluateVerifyEvidenceGate({
      workspace: ws,
      changeId: "change-ci",
      headSha: HEAD,
      changedFiles: ["lib/x.js"],
      bundlePath: path.join(built, "bundle.json"),
    });
    assert.equal(evaluation.ok, true, evaluation.detail);
    assert.deepEqual(evaluation.storyEvidence, []);
  } finally { rmSync(ws, { recursive: true, force: true }); }
});
