import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  catalogCoverage,
  listMaestroFlowNames,
  parseTakeScreenshotCommands,
  reconcileEvidence,
  validateCatalog,
} from "../e2e/mobile-checkpoints.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(REPO, "e2e/mobile-checkpoints.mjs");

function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mobile-checkpoints-"));
  fs.mkdirSync(path.join(root, "e2e"), { recursive: true });
  fs.mkdirSync(path.join(root, "app/.maestro"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "app/.maestro/a.yaml"),
    [
      "appId: com.example",
      "---",
      "- launchApp",
      "- takeScreenshot:",
      "    path: a-01-entry",
      "    label: Entry",
      "- takeScreenshot:",
      "    path: a-02-detail",
      "    label: Detail",
      "",
    ].join("\n"),
  );
  fs.writeFileSync(
    path.join(root, "e2e/mobile-checkpoints.json"),
    JSON.stringify({
      schema: "mobile-e2e-checkpoints/1",
      version: 1,
      platforms: ["android", "ios"],
      flows: {
        a: {
          capability: "demo",
          title: "Demo",
          checkpoints: [
            { id: "a-01-entry", title: "Entry", description: "Entry visible", story: null },
            { id: "a-02-detail", title: "Detail", description: "Detail visible", story: null },
          ],
        },
      },
    }),
  );
  return root;
}

test("real mobile checkpoint catalog validates and covers every Maestro flow", () => {
  const result = validateCatalog({ root: REPO });
  assert.equal(result.ok, true, result.errors.join("\n"));
  assert.ok(result.coverage.flows >= 8);
  assert.equal(result.coverage.flows, listMaestroFlowNames(path.join(REPO, "app/.maestro")).length);
  assert.ok(result.coverage.checkpoints >= 29, `expected >= 29 checkpoints, got ${result.coverage.checkpoints}`);
  for (const [flow, count] of Object.entries(result.coverage.byFlow)) {
    assert.ok(count >= 1, `flow ${flow} must declare at least one checkpoint`);
  }
});

test("capture flow keeps its seven stable legacy checkpoint ids", () => {
  const yaml = fs.readFileSync(path.join(REPO, "app/.maestro/capture.yaml"), "utf8");
  const ids = parseTakeScreenshotCommands(yaml).map((c) => c.path);
  assert.deepEqual(ids, [
    "01-capture-entry",
    "02-recording",
    "03-paused-live-caption",
    "04-resumed",
    "05-ai-minutes",
    "06-topic-selected",
    "07-topic-room",
  ]);
});

test("every flow screenshot has a label and no screenshot is undeclared", () => {
  const catalog = validateCatalog({ root: REPO }).catalog;
  for (const [flow, entry] of Object.entries(catalog.flows)) {
    const yaml = fs.readFileSync(path.join(REPO, "app/.maestro", `${flow}.yaml`), "utf8");
    const commands = parseTakeScreenshotCommands(yaml);
    assert.equal(commands.length, entry.checkpoints.length, flow);
    for (const command of commands) {
      assert.ok(command.label.trim(), `${flow}:${command.path} is missing a Maestro label`);
    }
  }
});

test("parseTakeScreenshotCommands rejects a screenshot without a path", () => {
  assert.throws(
    () => parseTakeScreenshotCommands("- takeScreenshot:\n    label: oops\n"),
    /missing a path/,
  );
});

test("validateCatalog passes a clean fixture", () => {
  const root = makeFixture();
  try {
    const result = validateCatalog({ root });
    assert.equal(result.ok, true, result.errors.join("\n"));
    assert.deepEqual(catalogCoverage(result.catalog).byFlow, { a: 2 });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("validateCatalog names undeclared, missing, reordered and duplicate checkpoints", () => {
  const root = makeFixture();
  try {
    const yamlPath = path.join(root, "app/.maestro/a.yaml");
    const catalogPath = path.join(root, "e2e/mobile-checkpoints.json");
    const originalYaml = fs.readFileSync(yamlPath, "utf8");
    const originalCatalog = JSON.parse(fs.readFileSync(catalogPath, "utf8"));

    fs.writeFileSync(
      yamlPath,
      originalYaml.replace("- launchApp", "- launchApp\n- takeScreenshot:\n    path: a-99-extra\n    label: Extra"),
    );
    let result = validateCatalog({ root });
    assert.equal(result.ok, false);
    assert.match(result.errors.join("\n"), /undeclared takeScreenshot "a-99-extra"/);

    fs.writeFileSync(yamlPath, originalYaml.replace(/    path: a-02-detail\n/, "    path: a-01-entry\n"));
    result = validateCatalog({ root });
    assert.equal(result.ok, false);
    assert.match(result.errors.join("\n"), /declares checkpoint "a-02-detail"/);

    fs.writeFileSync(yamlPath, originalYaml);
    const mutated = structuredClone(originalCatalog);
    mutated.flows.a.checkpoints.reverse();
    fs.writeFileSync(catalogPath, JSON.stringify(mutated));
    result = validateCatalog({ root });
    assert.equal(result.ok, false);
    assert.match(result.errors.join("\n"), /checkpoint order differs/);

    fs.writeFileSync(catalogPath, JSON.stringify(originalCatalog));
    fs.writeFileSync(
      path.join(root, "app/.maestro/b.yaml"),
      "appId: com.example\n---\n- takeScreenshot:\n    path: a-01-entry\n    label: Dup\n",
    );
    result = validateCatalog({ root });
    assert.equal(result.ok, false);
    assert.match(result.errors.join("\n"), /flow "b" has a Maestro YAML but is not registered/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("validateCatalog catches duplicate ids across registered flows", () => {
  const root = makeFixture();
  try {
    const catalogPath = path.join(root, "e2e/mobile-checkpoints.json");
    fs.writeFileSync(
      path.join(root, "app/.maestro/b.yaml"),
      "appId: com.example\n---\n- takeScreenshot:\n    path: a-01-entry\n    label: Dup\n",
    );
    const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
    catalog.flows.b = {
      capability: "demo",
      title: "Demo B",
      checkpoints: [{ id: "a-01-entry", title: "Dup", description: "Dup id", story: null }],
    };
    fs.writeFileSync(catalogPath, JSON.stringify(catalog));
    const result = validateCatalog({ root });
    assert.equal(result.ok, false);
    assert.match(result.errors.join("\n"), /checkpoint id "a-01-entry" is declared twice/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("reconcileEvidence requires every declared flow and checkpoint, with no extras", () => {
  const catalog = {
    flows: {
      a: { capability: "demo", title: "A", checkpoints: [{ id: "a-01-entry" }, { id: "a-02-detail" }] },
      b: { capability: "demo", title: "B", checkpoints: [{ id: "b-01" }] },
    },
  };
  const full = reconcileEvidence(catalog, {
    flows: ["a", "b"],
    checkpoints: [
      { flow: "a", id: "a-01-entry" },
      { flow: "a", id: "a-02-detail" },
      { flow: "b", id: "b-01" },
    ],
  });
  assert.equal(full.ok, true);

  const broken = reconcileEvidence(catalog, {
    flows: ["a"],
    checkpoints: [
      { flow: "a", id: "a-01-entry" },
      { flow: "a", id: "a-01-entry" },
      { flow: "a", id: "a-99-extra" },
    ],
  });
  assert.equal(broken.ok, false);
  assert.deepEqual(broken.missingFlows, ["b"]);
  assert.deepEqual(broken.missingCheckpoints, [{ flow: "a", id: "a-02-detail" }]);
  assert.deepEqual(broken.unexpectedCheckpoints, [{ flow: "a", id: "a-99-extra" }]);
  assert.deepEqual(broken.duplicateCheckpoints, [{ flow: "a", id: "a-01-entry" }]);
});

test("CLI validate and snippet are directly runnable by an AI or human", () => {
  const validate = spawnSync(process.execPath, [CLI, "validate"], { cwd: REPO, encoding: "utf8" });
  assert.equal(validate.status, 0, validate.stderr);
  assert.match(validate.stdout, /mobile checkpoint catalog OK/);
  assert.match(validate.stdout, /TOTAL\s+\d+ checkpoint\(s\) across \d+ flow\(s\)/);

  const snippet = spawnSync(process.execPath, [CLI, "snippet", "a-01-entry", "Entry visible"], {
    cwd: REPO,
    encoding: "utf8",
  });
  assert.equal(snippet.status, 0, snippet.stderr);
  assert.equal(
    snippet.stdout.trim(),
    "- takeScreenshot:\n    path: a-01-entry\n    label: Entry visible",
  );

  const invalid = spawnSync(process.execPath, [CLI, "snippet", "Bad_Id", "x"], { cwd: REPO, encoding: "utf8" });
  assert.equal(invalid.status, 2);
});

test("mobile-evidence-index enforces the catalog at runtime and carries metadata", () => {
  const catalog = validateCatalog({ root: REPO }).catalog;
  const expectedCount = Object.values(catalog.flows).reduce((sum, flow) => sum + flow.checkpoints.length, 0);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mobile-evidence-index-"));
  try {
    for (const [flow, entry] of Object.entries(catalog.flows)) {
      const dir = path.join(root, flow, "run", "takeScreenshot");
      fs.mkdirSync(dir, { recursive: true });
      for (const cp of entry.checkpoints) {
        fs.writeFileSync(path.join(dir, `${cp.id}.png`), "fake png");
      }
    }
    const indexScript = path.join(REPO, "e2e/mobile-evidence-index.mjs");
    const ok = spawnSync(process.execPath, [indexScript, root, "android"], { cwd: REPO, encoding: "utf8" });
    assert.equal(ok.status, 0, ok.stderr);
    const written = JSON.parse(fs.readFileSync(path.join(root, "index.json"), "utf8"));
    assert.equal(written.checkpointCatalog.ok, true);
    assert.equal(written.checkpoints.length, expectedCount);
    assert.equal(written.checkpoints.find((cp) => cp.id === "charts-01-bar").capability, "charts");
    assert.equal(written.checkpoints.find((cp) => cp.id === "03-paused-live-caption").story, null);

    fs.rmSync(path.join(root, "capture", "run", "takeScreenshot", "03-paused-live-caption.png"));
    const broken = spawnSync(process.execPath, [indexScript, root, "android"], { cwd: REPO, encoding: "utf8" });
    assert.equal(broken.status, 1);
    assert.match(broken.stderr, /missing checkpoint: capture\/03-paused-live-caption/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});