// Unit tests for the verifiability policy gate (scripts/check-verifiability.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { evaluateVerifiability, isUiSurfaceFile, isSourceFile, isTestFile, loadBindings } from "./check-verifiability.mjs";

const future = new Date(Date.now() + 86400_000).toISOString();
const past = new Date(Date.now() - 86400_000).toISOString();

test("classifies UI surfaces, source files, and tests", () => {
  assert.equal(isUiSurfaceFile("web/src/pages/PackWorkbenchPage.tsx"), true);
  assert.equal(isUiSurfaceFile("packages/core/src/shared/components/workbench/PackWorkbenchView.tsx"), true);
  assert.equal(isUiSurfaceFile("e2e/pack-workbench.spec.js"), false);
  assert.equal(isSourceFile("server/routes/packs.js"), true);
  assert.equal(isSourceFile("docs/tide/development-philosophy.md"), false);
  assert.equal(isTestFile("scripts/test-verifiability-gate.mjs"), true);
  assert.equal(isTestFile("e2e/pack-workbench.spec.js"), true);
});

test("UI change without a changed visual Playwright binding fails", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "verifiability-ui-"));
  fs.mkdirSync(path.join(root, "e2e"), { recursive: true });
  fs.writeFileSync(path.join(root, "e2e/knowledge.spec.js"), "// test\n");
  const bindings = [
    {
      id: "some-visual",
      visual: true,
      tests: [{ kind: "playwright", file: "e2e/other.spec.js" }],
    },
  ];
  const result = evaluateVerifiability({
    changedFiles: ["web/src/pages/KnowledgePage.tsx"],
    bindings,
    root,
  });
  assert.equal(result.ok, false);
  assert.ok(result.violations.some((v) => v.code === "UI_CHANGE_WITHOUT_VISUAL_EVIDENCE_BINDING"));
});

test("UI change passes when a visual Playwright binding test is changed too", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "verifiability-ui-ok-"));
  fs.mkdirSync(path.join(root, "e2e"), { recursive: true });
  fs.writeFileSync(path.join(root, "e2e/pack-workbench.spec.js"), "// test\n");
  const bindings = [
    {
      id: "pack-workbench-visual",
      visual: true,
      tests: [{ kind: "playwright", file: "e2e/pack-workbench.spec.js" }],
    },
  ];
  const result = evaluateVerifiability({
    changedFiles: [
      "web/src/pages/PackWorkbenchPage.tsx",
      "e2e/pack-workbench.spec.js",
    ],
    bindings,
    root,
  });
  assert.equal(result.ok, true, JSON.stringify(result.violations));
});

test("source change requires a changed bound test", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "verifiability-src-"));
  fs.mkdirSync(path.join(root, "scripts"), { recursive: true });
  fs.writeFileSync(path.join(root, "scripts/test-other.mjs"), "// test\n");
  const bindings = [
    {
      id: "other",
      tests: [{ kind: "node", file: "scripts/test-other.mjs" }],
    },
  ];
  const result = evaluateVerifiability({
    changedFiles: ["server/routes/packs.js"],
    bindings,
    root,
  });
  assert.equal(result.ok, false);
  assert.ok(result.violations.some((v) => v.code === "SOURCE_CHANGE_WITHOUT_BOUND_TEST"));
});

test("changed unbound test is flagged", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "verifiability-test-"));
  fs.mkdirSync(path.join(root, "scripts"), { recursive: true });
  fs.writeFileSync(path.join(root, "scripts/test-unbound.mjs"), "// test\n");
  const result = evaluateVerifiability({
    changedFiles: ["scripts/test-unbound.mjs"],
    bindings: [],
    root,
  });
  assert.equal(result.ok, false);
  assert.ok(result.violations.some((v) => v.code === "CHANGED_TEST_NOT_BOUND_TO_BLUEPRINT"));
});

test("valid waiver suppresses a violation; expired waiver is invalid", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "verifiability-waive-"));
  fs.mkdirSync(path.join(root, "e2e"), { recursive: true });
  fs.writeFileSync(path.join(root, "e2e/x.spec.js"), "// test\n");
  const bindings = [{ id: "x", visual: true, tests: [{ kind: "playwright", file: "e2e/x.spec.js" }] }];
  const valid = evaluateVerifiability({
    changedFiles: ["web/src/pages/X.tsx"],
    bindings,
    waivers: [{ files: ["web/src/pages/X.tsx"], reason: "copy-only change", owner: "owner@local", expires: future }],
    root,
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.waived.length, 1);

  const expired = evaluateVerifiability({
    changedFiles: ["web/src/pages/X.tsx"],
    bindings,
    waivers: [{ files: ["web/src/pages/X.tsx"], reason: "copy-only change", owner: "owner@local", expires: past }],
    root,
  });
  assert.equal(expired.ok, false);
  assert.ok(expired.violations.some((v) => v.code === "UI_CHANGE_WITHOUT_VISUAL_EVIDENCE_BINDING"));
  assert.ok(expired.violations.some((v) => v.code === "INVALID_OR_EXPIRED_VERIFIABILITY_WAIVER"));
});

test("loadBindings merges verification/bindings/*.yaml fragments (real fs)", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "verifiability-frag-"));
  fs.mkdirSync(path.join(root, "verification/bindings"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "verification/verification.yaml"),
    "schema: tide-verification/1\nbindings:\n  - id: root-a\n    tests:\n      - kind: node\n        file: a.test.mjs\n",
  );
  fs.writeFileSync(
    path.join(root, "verification/bindings/live-stage.yaml"),
    "schema: tide-verification-bindings/1\nbindings:\n  - id: frag-b\n    tests:\n      - kind: node\n        file: b.test.mjs\n",
  );
  fs.writeFileSync(path.join(root, "a.test.mjs"), "// a\n");
  fs.writeFileSync(path.join(root, "b.test.mjs"), "// b\n");
  const bindings = loadBindings(path.join(root, "verification/verification.yaml"));
  assert.deepEqual(
    bindings.map((b) => b.id),
    ["root-a", "frag-b"],
  );
  const result = evaluateVerifiability({
    changedFiles: ["b.test.mjs"],
    bindings,
    root,
  });
  assert.equal(result.ok, true);
});
